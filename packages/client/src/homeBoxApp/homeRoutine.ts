/**
 * A routine for the home from the person's own sentence (docs/decisions/product-apps.md). The app lists what a routine
 * may set here by kind and limits, numbered c1, c2, …; device names stay in the app, room names only when the person
 * shares them. The assistant's answer names steps by number and is never more than a suggestion: this app maps it back
 * to the controls it listed, Home drafts a new automation and the person saves it switched off. What a routine can't
 * do is listed for the person, never left out quietly.
 */
import { HOME_ROUTINE_MISSING, type HomeRoutine, type HomeRoutineMissing } from '@whombat/core';
import {
  type ControlValue,
  controlValueFits,
  type DeviceKind,
  type DevicePage,
  type DeviceRow,
} from '@whombat/home-api';
import { HOME_RULES_PEOPLE_MINOR, PLACE_MODES, type PlaceMode } from '@whombat/home-api/v2';
import { formatHomeKind, formatHomeReading } from '../homeBox/format';
import type { HomeDoForm, HomeRuleForm, HomeWhenForm } from '../homeBox/ruleForm';
import type { HomeAppSession } from '../homeBox/v2/session';
import {
  checkHomeQuestion,
  type HomeAskOption,
  type HomeSnapshot,
  type HomeTarget,
  homeQuestionWords,
  homeTarget,
} from './homeSnapshot';
import { homeModesWords } from './modes';
import { fillWords } from './words';

/**
 * What a routine may set from here. Sockets and chargers stay out (a socket may feed a fridge or a medical device, and
 * the energy manager owns charging), and so do the alarm and its locks and gates, which no automation operates.
 */
export const HOME_ROUTINE_KINDS: readonly DeviceKind[] = [
  'light',
  'climate',
  'valve',
  'blind',
  'ventilation',
];
/** How many controls one question lists: the routine's numbers run c1 to c32. */
export const HOME_ROUTINE_CONTROLS_MAX = 32;
/** Device pages read for one list, a few at a time, so a large home is narrowed by room instead of read whole. */
const DEVICES_READ_MAX = 40;
const READ_AT_ONCE = 8;
/** The room picker's choice for the whole home. */
export const HOME_ROUTINE_WHOLE_HOME = '*';

async function routineDevices(session: HomeAppSession) {
  const rows: DeviceRow[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  do {
    const page = await session.call('devices', { limit: 200, ...(after ? { after } : {}) });
    rows.push(...page.rows);
    after = page.next ?? undefined;
    if (after) {
      checkHomeQuestion(!seen.has(after) && page.rows.length && rows.length <= page.total);
      seen.add(after);
    }
  } while (after);
  return rows.filter((d) => HOME_ROUTINE_KINDS.includes(d.kind) && d.maker !== 'connector');
}

/** Where a routine may act: the whole home, or one room that has something a routine may set. */
export async function homeRoutineRooms(
  session: HomeAppSession,
  locale?: string | null,
): Promise<HomeAskOption[]> {
  const rooms = new Map<string, string>();
  for (const d of await routineDevices(session)) if (d.room && d.roomName) rooms.set(d.room, d.roomName);
  return [
    { id: HOME_ROUTINE_WHOLE_HOME, name: homeQuestionWords(locale).wholeHome },
    ...[...rooms].map(([id, name]) => ({ id, name })),
  ];
}

// Home reports a valve's opening as a percentage, including KNX heating positions on climate devices
// and numbered valve channels. A blind's percentage runs the other way. Never infer safety from the
// current reading, which may change between the review and the time the automation runs.
function closedOnly(target: HomeTarget) {
  if (target.range.kind === 'open') return false;
  if (
    target.kind === 'valve' ||
    /^(valve|heating)(-|$)/.test(target.word) ||
    (target.kind === 'climate' && /^(position|closed)(-|$)/.test(target.word))
  )
    return target.range.kind === 'number' ? 0 : false;
  return undefined;
}

/** Applies to both a single scheduled action and a step of a larger routine. */
export function homeRuleWouldOpen(target: HomeTarget, value: boolean | number) {
  const closed = closedOnly(target);
  return closed !== undefined && value !== closed;
}

/**
 * The controls a routine may use in `room` (or the whole home), numbered in the order of `targets`. `info` says each by
 * kind, limits and reading; `extra` adds its room's name. Both say what a routine can't do from here.
 */
export async function homeRoutineSnapshot(
  session: HomeAppSession,
  room: string,
  locale?: string | null,
): Promise<HomeSnapshot> {
  const w = homeQuestionWords(locale);
  const whole = room === HOME_ROUTINE_WHOLE_HOME;
  const rows = (await routineDevices(session)).filter((d) => whole || d.room === room);
  const pages: DevicePage[] = [];
  for (let i = 0; i < Math.min(rows.length, DEVICES_READ_MAX); i += READ_AT_ONCE) {
    const batch = rows.slice(i, Math.min(i + READ_AT_ONCE, DEVICES_READ_MAX));
    pages.push(...(await Promise.all(batch.map((row) => session.call('device', { device: row.id })))));
  }
  pages.forEach((page, i) => {
    const row = rows[i];
    checkHomeQuestion(row && page.device.id === row.id && page.device.kind === row.kind);
  });
  // Each device keeps one label for all its controls, numbered by kind in the home's own order.
  const count = new Map<DeviceKind, number>();
  const found = pages.flatMap((page) => {
    const own = page.values.flatMap((v) => homeTarget(page, v, locale) ?? []);
    if (!own.length) return [];
    const n = (count.get(page.device.kind) ?? 0) + 1;
    count.set(page.device.kind, n);
    const label = `${formatHomeKind(page.device.kind, locale)} ${n}`;
    return own.map((t) => ({ t, label, room: page.device.roomName }));
  });
  // Switching lights comes first, so “turn off the lights” finds them all; then heating, blinds, the rest, dimming.
  const order = (t: HomeTarget) =>
    t.kind === 'light'
      ? t.range.kind === 'on'
        ? 0
        : 5
      : t.kind === 'climate'
        ? 1
        : t.kind === 'blind'
          ? 2
          : 3;
  const listed = found
    .map((f, i) => ({ ...f, i }))
    .sort((a, b) => order(a.t) - order(b.t) || a.i - b.i)
    .slice(0, HOME_ROUTINE_CONTROLS_MAX);
  const more = rows.length > DEVICES_READ_MAX || found.length > listed.length;
  const targets = listed.map((f) => f.t);
  const line = (f: (typeof listed)[number], n: number, rooms: boolean) => {
    const closed = closedOnly(f.t);
    let limits = f.t.allowed;
    if (closed !== undefined) {
      const reading =
        f.t.range.kind === 'number'
          ? `${closed} ${f.t.range.unit}`
          : formatHomeReading(
              f.t.range.kind === 'on' ? { kind: 'on', on: false } : { kind: 'open', open: false },
              locale,
            );
      limits = `${reading} (${w.routine.closedOnly})`;
    }
    return [`c${n + 1}`, f.label, ...(rooms ? [f.room ?? '–'] : []), limits, `${w.current} ${f.t.now}`].join(
      ' · ',
    );
  };
  const plain = listed.map((f, n) => line(f, n, false));
  const named = listed.map((f, n) => line(f, n, true));
  const modes = homeModesWords(locale).mode.modes;
  const after = [
    ...(more ? [fillWords(w.routine.more, { count: String(HOME_ROUTINE_CONTROLS_MAX) })] : []),
    `${w.routine.modes} · ${PLACE_MODES.map((m) => `${modes[m]} (${m})`).join(', ')}`,
    w.routine.starts,
    w.routine.notHere,
  ];
  const title = whole ? w.wholeHome : (rows[0]?.roomName ?? w.wholeHome);
  return {
    title,
    info: [w.routine.listed, ...plain, ...after].join('\n'),
    extra: [w.routine.listed, ...named, ...after].join('\n'),
    targets,
    routine: true,
  };
}

/** A routine's step on a control the app listed, with the value checked against that control's limits. */
export type HomeRoutineStep =
  | { do: 'set'; target: HomeTarget; value: boolean | number }
  | { do: 'mode'; to: PlaceMode };
export interface HomeRoutinePlan {
  steps: HomeRoutineStep[];
  missing: HomeRoutineMissing[];
}

/**
 * The suggestion on the controls listed, or null when it names one that wasn't listed or a value outside its limits.
 * Opening a door, gate, window or valve never becomes a step: it is listed as missing instead.
 */
export function homeRoutinePlan(routine: HomeRoutine, listed: readonly HomeTarget[]): HomeRoutinePlan | null {
  const missing = new Set<HomeRoutineMissing>(routine.missing ?? []);
  const steps: HomeRoutineStep[] = [];
  for (const s of routine.steps) {
    if (s.do === 'mode') {
      steps.push({ do: 'mode', to: s.to });
      continue;
    }
    const target = listed[Number(s.control.slice(1)) - 1];
    if (!target) return null;
    if (homeRuleWouldOpen(target, s.value)) {
      missing.add('open');
      continue;
    }
    if (!controlValueFits(target.range, s.value as ControlValue)) return null;
    steps.push({ do: 'set', target, value: s.value });
  }
  if (!steps.length) return null;
  return { steps, missing: HOME_ROUTINE_MISSING.filter((m) => missing.has(m)) };
}

/** Whether the routine needs Home API 2.8's presence, modes or guests. */
export function homeRoutineNeedsPeople(routine: HomeRoutine) {
  return (
    routine.when.on === 'presence' ||
    routine.when.on === 'mode' ||
    !!routine.unlessGuests ||
    routine.steps.some((s) => s.do === 'mode')
  );
}
export function homeRoutineFits(routine: HomeRoutine, minor: number) {
  return minor >= HOME_RULES_PEOPLE_MINOR || !homeRoutineNeedsPeople(routine);
}

function whenForm(when: HomeRoutine['when']): HomeWhenForm {
  switch (when.on) {
    case 'time':
      return { on: 'time', at: when.at, days: [...(when.days ?? [])] };
    case 'sun':
      return { on: 'sun', event: when.event, offset: when.offset, days: [...(when.days ?? [])] };
    case 'presence':
      return { on: 'presence', who: when.who, change: when.change };
    case 'mode':
      return { on: 'mode', to: when.to };
  }
}

/** The automation editor's form of the routine: Home checks it again when it drafts it. */
export function homeRoutineForm(routine: HomeRoutine, plan: HomeRoutinePlan): HomeRuleForm {
  return {
    name: routine.name,
    when: [whenForm(routine.when)],
    onlyIf: routine.unlessGuests ? [{ if: 'mode', is: [...PLACE_MODES], guests: false }] : [],
    do: plan.steps.map(
      (s): HomeDoForm =>
        s.do === 'mode'
          ? { do: 'mode', to: s.to }
          : { do: 'set', device: s.target.device, control: s.target.word, value: s.value },
    ),
    until: null,
    takesOver: [],
  };
}

function dayNames(days: readonly string[] | undefined, locale?: string | null) {
  if (!days?.length) return '';
  const format = new Intl.DateTimeFormat(locale ?? 'en', { weekday: 'short', timeZone: 'UTC' });
  // 14 December 2026 is a Monday.
  const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  return days.map((d) => format.format(Date.UTC(2026, 11, 14 + order.indexOf(d)))).join(', ');
}

/** What the person reads before saving: the start, each step with the names only this app knows, and what is left out. */
export function homeRoutineLines(routine: HomeRoutine, plan: HomeRoutinePlan, locale?: string | null) {
  const w = homeQuestionWords(locale).routine;
  const modes = homeModesWords(locale).mode.modes;
  const when = routine.when;
  const days = 'days' in when ? dayNames(when.days, locale) : '';
  const start =
    when.on === 'time'
      ? fillWords(w.when.time, { at: when.at })
      : when.on === 'sun'
        ? `${w.when.sun[when.event]}${when.offset ? ` ${when.offset > 0 ? '+' : '−'}${fillWords(w.when.offset, { minutes: String(Math.abs(when.offset)) })}` : ''}`
        : when.on === 'mode'
          ? fillWords(w.when.mode, { mode: modes[when.to] })
          : w.when[
              `${when.who}${when.change === 'leaves' ? 'Leaves' : 'Arrives'}` as
                | 'everyoneLeaves'
                | 'everyoneArrives'
                | 'anyoneLeaves'
                | 'anyoneArrives'
            ];
  const steps = plan.steps.map((s) => {
    if (s.do === 'mode') return fillWords(w.mode, { mode: modes[s.to] });
    const t = s.target;
    const value =
      t.range.kind === 'number'
        ? `${s.value} ${t.range.unit}`
        : formatHomeReading(
            t.range.kind === 'open' ? { kind: 'open', open: !!s.value } : { kind: 'on', on: !!s.value },
            locale,
          );
    return fillWords(w.set, { control: [t.room, t.deviceName, t.name].filter(Boolean).join(' · '), value });
  });
  return {
    when: days ? `${start} ${fillWords(w.when.days, { days })}` : start,
    steps,
    guests: routine.unlessGuests ? w.guests : null,
    missing: plan.missing.map((m) => w.missing[m]),
  };
}
