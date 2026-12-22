/**
 * The alarm up to and past its release gate (Home API 2.59): what a live alarm's card says beside `alarm.ts`, the steps
 * an owner takes before it can be live, a person's own codes, panic, how far a sensor is trusted and what happened. Pure
 * and shared by the web and the phone; `alarmLiveReact.ts` reads and asks.
 *
 * While the release keeps the outputs shut the alarm only rehearses, and every view here says so instead of looking like
 * protection. A green tag needs a fresh answer, a home that isn't paused and a phone that can be reached. Nothing here
 * says that a message arrived, shows a code, or tells a shared screen that a duress code was used.
 */
import { formatLocaleList } from '@whombat/core/i18n';
import {
  ALARM_FINDINGS,
  ALARM_LIVE_TERMS,
  ALARM_STEPS,
  type AlarmCheckState,
  type AlarmChecks,
  type AlarmEvidenceRefusal,
  type AlarmFinding,
  type AlarmLatchRow,
  type AlarmLiveRefusal,
  type AlarmLogRow,
  type AlarmMode,
  type AlarmPanicOutput,
  type AlarmPartitionRow,
  type AlarmStatus,
  type AlarmStep,
  type AlarmZoneRow,
  alarmCodeWeak,
  alarmStepsLeft,
  HOME_ALARM_LIVE_MINOR,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ALARM_WORDS } from '../i18n/messages/homeAlarm';
import { HOME_ALARM_LIVE_WORDS } from '../i18n/messages/homeAlarmLive';
import type { HomeAlarmAccess, HomeAlarmRequest } from './alarm';
import { homeSafetyWhen } from './safety';
import { fillWords } from './words';

export type {
  AlarmChecks,
  AlarmEvidenceInput,
  AlarmFinding,
  AlarmLogRow,
  AlarmPanicOutput,
  AlarmProof,
  AlarmStep,
} from '@whombat/home-api/v2';
export { ALARM_LIVE_TERMS, HOME_ALARM_LIVE_MINOR } from '@whombat/home-api/v2';

export function homeAlarmLiveWords(locale?: string | null) {
  return clientTree(locale, HOME_ALARM_LIVE_WORDS);
}
export type HomeAlarmLiveWords = ReturnType<typeof homeAlarmLiveWords>;
const alarmWords = (locale?: string | null) => clientTree(locale, HOME_ALARM_WORDS);

/** Whether the Home box speaks 2.59's alarm. Below it the alarm looks and works exactly as before. */
export function homeAlarmLiveSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ALARM_LIVE_MINOR;
}

/** Names the alarm's answer leaves to the home: its locks and gates by device, and people. */
export interface HomeAlarmNames {
  door?(device: string): string | null | undefined;
  person?(person: string): string | null | undefined;
}

/* The card ------------------------------------------------------------------------------------------------------- */

export interface HomeAlarmTag {
  text: string;
  /** `sage`: on guard. `bad`: on, but it couldn't do its work. Null: neutral. */
  tone: 'sage' | 'lilac' | 'bad' | null;
}

/** What stands at the right of the card's title: a rehearsal, or how a live alarm really is. */
export function homeAlarmTag(s: AlarmStatus, current: boolean, o: HomeViewOptions): HomeAlarmTag {
  const w = homeAlarmLiveWords(o.locale).tag;
  if (s.operation !== 'live') return { text: alarmWords(o.locale).rehearsal.tag, tone: 'lilac' };
  if (!current || s.fenced) return { text: w.unknown, tone: 'bad' };
  const phases = homeAlarmLiveWords(o.locale).phases;
  for (const phase of ['triggered', 'entry', 'fault'] as const)
    if (s.partitions.some((p) => p.phase === phase)) return { text: phases[phase], tone: 'bad' };
  const on = s.partitions.filter((p) => p.phase !== 'disarmed').length;
  if (s.partitions.some((p) => p.blocking.some((b) => b.kind === 'home' && b.id === 'paused')))
    return { text: w.paused, tone: 'bad' };
  if (s.reach && (!s.reach.link || s.reach.people === 0)) return { text: w.unreached, tone: 'bad' };
  if (on === 0) return { text: w.off, tone: null };
  // Green says the whole home is watched, never a part of it.
  return on === s.partitions.length ? { text: w.on, tone: 'sage' } : { text: w.partly, tone: null };
}

/** A partition that counts down or goes off: how often the page reads it again follows it. */
export function homeAlarmHurries(s: AlarmStatus | null | undefined): boolean {
  return !!s?.partitions.some((p) => p.phase === 'exit' || p.phase === 'entry' || p.phase === 'triggered');
}

/**
 * The seconds left of an exit or entry delay. Counted from Home's own clock at the answer and the time since it came,
 * so a phone whose clock is wrong counts right; null when nothing counts down.
 */
export function homeAlarmSecondsLeft(
  p: Pick<AlarmPartitionRow, 'phase' | 'deadline'>,
  checked: string,
  readAt: number,
  now: number,
): number | null {
  if ((p.phase !== 'exit' && p.phase !== 'entry') || !p.deadline) return null;
  const left = Date.parse(p.deadline) - Date.parse(checked) - Math.max(0, now - readAt);
  return Number.isFinite(left) ? Math.max(0, Math.ceil(left / 1000)) : null;
}

export function homeAlarmCountdownText(
  phase: 'exit' | 'entry',
  seconds: number,
  live: boolean,
  o: HomeViewOptions,
): string {
  const w = homeAlarmLiveWords(o.locale);
  return fillWords((live ? w : w.rehearse).countdown[phase], { seconds: String(seconds) });
}

/** What a live alarm says while it goes off: since when, and until when the siren sounds. */
export function homeAlarmTriggeredText(p: AlarmPartitionRow, o: HomeViewOptions): string {
  const w = homeAlarmLiveWords(o.locale);
  const time = homeSafetyWhen(p.since, o);
  return p.audible && p.sirenUntil
    ? fillWords(w.triggered, { time, until: homeSafetyWhen(p.sirenUntil, o) })
    : fillWords(w.silent, { time });
}

/** What set an incident off when it was no zone opening. */
export function homeAlarmCauseText(l: Pick<AlarmLatchRow, 'cause'>, o: HomeViewOptions): string | null {
  return l.cause ? homeAlarmLiveWords(o.locale).cause[l.cause] : null;
}

export interface HomeAlarmSensorView {
  id: string;
  name: string;
  partition: string;
  detail: string;
  /** `lost`: it isn't watching. */
  kind: 'lost' | 'unconfirmed' | 'battery';
}

/** Sensors that aren't watching, that nobody heard since a restart, or whose battery runs low. */
export function homeAlarmSensors(s: AlarmStatus, o: HomeViewOptions): HomeAlarmSensorView[] {
  const w = homeAlarmLiveWords(o.locale).sensors;
  const heard = (z: AlarmZoneRow) =>
    z.heard ? fillWords(w.heard, { time: homeSafetyWhen(z.heard, o) }) : w.never;
  return s.zones.flatMap((z): HomeAlarmSensorView[] => {
    const base = { id: z.id, name: z.name, partition: z.partition };
    const low = z.battery === 'low';
    if (z.confirmed === false)
      return [
        {
          ...base,
          kind: 'unconfirmed',
          detail: [w.unconfirmed, low ? w.battery : null].filter(Boolean).join(' · '),
        },
      ];
    if (z.now === 'unknown')
      return [
        {
          ...base,
          kind: 'lost',
          detail: [w.lost, heard(z), low ? w.battery : null].filter(Boolean).join(' · '),
        },
      ];
    return low ? [{ ...base, kind: 'battery', detail: w.battery }] : [];
  });
}

/** The zones watched in `mode` that nobody heard since a restart: the person looks at each before arming. */
export function homeAlarmUnconfirmed(
  s: AlarmStatus,
  partition: string,
  mode: AlarmMode | null,
  bypass: readonly string[],
): AlarmZoneRow[] {
  return s.zones.filter(
    (z) =>
      z.partition === partition &&
      z.confirmed === false &&
      !bypass.includes(z.id) &&
      (z.type === 'day24' || (mode !== null && z.modes.includes(mode))),
  );
}

/** How far Home trusts a sensor, and why not further; null below 2.59 or while Home hasn't judged it. */
export function homeAlarmFitText(z: Pick<AlarmZoneRow, 'fit' | 'fitWhy'>, o: HomeViewOptions): string | null {
  if (!z.fit) return null;
  const w = homeAlarmLiveWords(o.locale);
  const why = (z.fitWhy ?? []).map((x) => w.fitWhy[x]);
  const fit = fillWords(w.setup.fit, { fit: w.fits[z.fit] });
  return `${fit}${why.length ? ` (${formatLocaleList(why, o.locale)})` : ''}${z.fit === 'extra' ? `. ${w.extraLine}` : ''}`;
}

/* Codes ---------------------------------------------------------------------------------------------------------- */

export const HOME_ALARM_CODE_MIN = 6;
export const HOME_ALARM_CODE_MAX = 8;

/** Only digits, and never more than a code has. */
export function homeAlarmDigits(text: string): string {
  return text.replace(/\D/g, '').slice(0, HOME_ALARM_CODE_MAX);
}

export function homeAlarmCodeComplete(code: string): boolean {
  return code.length >= HOME_ALARM_CODE_MIN && code.length <= HOME_ALARM_CODE_MAX && /^\d+$/.test(code);
}

/** What is wrong with a new code before it is sent; null when Home may judge it. */
export function homeAlarmCodeProblem(code: string, again: string, o: HomeViewOptions): string | null {
  const w = homeAlarmLiveWords(o.locale).codes;
  if (!homeAlarmCodeComplete(code)) return w.length;
  if (alarmCodeWeak(code)) return w.weak;
  return code === again ? null : w.differ;
}

/* Panic ---------------------------------------------------------------------------------------------------------- */

/** How long the panic button is held. */
export const HOME_ALARM_PANIC_HOLD_MS = 2_000;

/** What came of a panic. It always leaves the person knowing that they should call for help themselves. */
export function homeAlarmPanicText(
  out: AlarmPanicOutput | null,
  o: HomeViewOptions,
): { bad: boolean; text: string } {
  const w = homeAlarmLiveWords(o.locale);
  if (!out) return { bad: true, text: w.panic.lost };
  if (out.status === 'withheld') return { bad: true, text: w.panic.withheld };
  if (out.status === 'refused') return { bad: true, text: w.panicRefused[out.why] };
  return out.alerted > 0
    ? { bad: false, text: w.panic.raised(out.alerted, { count: String(out.alerted) }) }
    : { bad: true, text: w.panic.nobody };
}

/* The steps ------------------------------------------------------------------------------------------------------ */

export type HomeAlarmStepId = AlarmStep | 'enable';
export const HOME_ALARM_STEP_IDS: readonly HomeAlarmStepId[] = [...ALARM_STEPS, 'enable'];

/** Which part of the setup a finding is about, so “Fix it” opens it. */
export type HomeAlarmFindingPart =
  | { kind: 'partition' | 'zone' | 'siren' | 'access' | 'sounder'; id: string }
  | { kind: 'person'; id: string }
  | null;

export interface HomeAlarmFindingView {
  key: string;
  text: string;
  part: HomeAlarmFindingPart;
}

/** The names a finding or a step needs, from the setup and the people read beside it. */
export interface HomeAlarmStepNames {
  item(kind: string, id: string): string | null | undefined;
  person(id: string): string | null | undefined;
}

export function homeAlarmFindingText(f: AlarmFinding, names: HomeAlarmStepNames, o: HomeViewOptions): string {
  const w = homeAlarmLiveWords(o.locale);
  const name = f.item
    ? (names.item(f.item.kind, f.item.id) ?? f.item.id)
    : f.person
      ? (names.person(f.person) ?? alarmWords(o.locale).setup.rights.gone)
      : alarmWords(o.locale).setup.theSetup;
  return fillWords(w.findings[f.code], { name });
}

export interface HomeAlarmStepView {
  id: HomeAlarmStepId;
  n: number;
  title: string;
  state: AlarmCheckState;
  stateText: string;
}

export interface HomeAlarmStepsView {
  /** Live since then; null while it rehearses. */
  live: string | null;
  /** Live, but not as it was checked: which steps opened again shows in the list. */
  drifted: string | null;
  /** “3 steps left”; null when none is. */
  left: string | null;
  steps: readonly HomeAlarmStepView[];
  /** The first step the owner can do something about, else the first that isn't done. */
  at: HomeAlarmStepId;
  stops: readonly HomeAlarmFindingView[];
  warns: readonly HomeAlarmFindingView[];
  walk: {
    running: string | null;
    count: string;
    zones: readonly { id: string; name: string; seen: 'seen' | 'now' | 'todo'; line: string }[];
    done: boolean;
  };
  alerts: {
    sent: string | null;
    people: readonly { person: string; line: string; state: 'opened' | 'waiting' | 'cannot' }[];
  };
  handback: {
    stage: 'choose' | 'away' | 'done';
    before: AlarmChecks['handback']['before'];
    /** While Home's alarm is off: when the owner may answer, or null once they may. */
    from: string | null;
    line: string | null;
    failed: boolean;
  };
  sirens: readonly { id: string; name: string; line: string; heard: boolean }[];
  review: string;
  release: string;
  /** Every step before the last is done, and this version of Home may be a real alarm. */
  mayEnable: boolean;
  /** Why it can't be turned on now: this version of Home, whatever is done here, or steps still to take. */
  notYet: string | null;
  /** This version of Home may be a real alarm. */
  released: boolean;
}

/** A handback of under a minute proves nothing: Home refuses the answer until then. */
export const HOME_ALARM_HANDBACK_MS = 60_000;

/**
 * What the card says to the owner about a real alarm while it only rehearses, or once it is live and no longer as it was
 * checked; else null. While this version of Home can't
 * be one, it says so and never asks to turn it on; the steps can still be taken.
 */
export function homeAlarmStepsNote(
  s: AlarmStatus,
  access: HomeAlarmAccess,
  o: HomeViewOptions,
): string | null {
  if (access.view !== 'shown' || !access.more || access.role !== 'owner') return null;
  if (s.operation === 'off' || !s.gaps) return null;
  const w = homeAlarmLiveWords(o.locale);
  const need = s.needed.find((n) => n.need === 'steps');
  // Live, a step opens again when something changed since: a replaced sensor, a phone that can't be reached.
  if (s.operation === 'live') return need ? w.steps.drifted : null;
  const left = need?.need === 'steps' ? need.left : 0;
  const count = left ? w.steps.left(left, { count: String(left) }) : null;
  const shut = s.gaps.missing.some((g) => g === 'release_not_cleared' || g === 'outputs_disconnected');
  if (shut) return count ? `${w.shut} ${count}.` : w.waits;
  return count ? `${w.steps.title}: ${count}.` : w.steps.allDone;
}

/** The steps as the pages draw them, at `now`. */
export function homeAlarmStepsView(
  c: AlarmChecks,
  names: HomeAlarmStepNames,
  o: HomeViewOptions,
): HomeAlarmStepsView {
  const w = homeAlarmLiveWords(o.locale);
  const now = (o.now ?? new Date()).getTime();
  const when = (iso: string) => homeSafetyWhen(iso, o);
  const left = alarmStepsLeft(c);
  const released = c.release.state === 'done';
  const steps = HOME_ALARM_STEP_IDS.map((id, i): HomeAlarmStepView => {
    const state = c[id].state;
    return { id, n: i + 1, title: w.steps[id], state, stateText: w.steps.states[state] };
  });
  const can = steps.find((s) => s.state === 'todo' || s.state === 'failed');
  const finding = (f: AlarmFinding, i: number): HomeAlarmFindingView => ({
    key: `${i}:${f.code}:${f.item?.id ?? f.person ?? ''}`,
    text: homeAlarmFindingText(f, names, o),
    part: f.item ? { kind: f.item.kind, id: f.item.id } : f.person ? { kind: 'person', id: f.person } : null,
  });
  const zones = c.walk.zones.map((z) => {
    const seen = z.active && z.clear ? ('seen' as const) : z.active ? ('now' as const) : ('todo' as const);
    const line = [
      seen === 'seen' ? w.walk.seen : seen === 'now' ? w.walk.now : w.walk.todo,
      seen === 'todo' || z.tamper === 'none'
        ? null
        : z.tamper === 'seen'
          ? w.walk.tamperSeen
          : w.walk.tamperTodo,
    ]
      .filter(Boolean)
      .join(' · ');
    return { id: z.id, name: names.item('zone', z.id) ?? z.id, seen, line };
  });
  const from = c.handback.since ? Date.parse(c.handback.since) + HOME_ALARM_HANDBACK_MS : null;
  return {
    live: c.operation === 'live' && c.enable.at ? fillWords(w.isLive, { time: when(c.enable.at) }) : null,
    drifted: c.operation === 'live' && left.length ? w.steps.drifted : null,
    left: left.length ? w.steps.left(left.length, { count: String(left.length) }) : null,
    steps,
    at: can?.id ?? steps.find((s) => s.state !== 'done')?.id ?? 'enable',
    stops: c.setup.findings.filter((f) => ALARM_FINDINGS[f.code] === 'stop').map(finding),
    warns: c.setup.findings.filter((f) => ALARM_FINDINGS[f.code] === 'warn').map(finding),
    walk: {
      running:
        c.walk.until && Date.parse(c.walk.until) > now
          ? fillWords(w.walk.running, { time: when(c.walk.until) })
          : null,
      count: fillWords(w.walk.count, {
        seen: String(zones.filter((z) => z.seen === 'seen').length),
        total: String(zones.length),
      }),
      zones,
      done: c.walk.state === 'done',
    },
    alerts: {
      sent: c.alerts.sentAt ? fillWords(w.alerts.sent, { time: when(c.alerts.sentAt) }) : null,
      people: c.alerts.people.map((p) => {
        const name = names.person(p.person) ?? alarmWords(o.locale).setup.rights.gone;
        // Someone who muted the alarm or lost their phone since can't be warned now, whatever they opened before.
        const state = p.reach !== 'yes' ? 'cannot' : p.opened ? 'opened' : 'waiting';
        const text = p.reach !== 'yes' ? w.alerts[p.reach] : p.opened ? w.alerts.opened : w.alerts.waiting;
        return {
          person: p.person,
          state,
          line: fillWords(text, { name, ...(p.opened && { time: when(p.opened) }) }),
        };
      }),
    },
    handback: {
      stage: c.handback.since ? 'away' : c.handback.state === 'done' ? 'done' : 'choose',
      before: c.handback.before,
      from:
        from !== null && from > now
          ? fillWords(w.handback.wait, { time: when(new Date(from).toISOString()) })
          : null,
      line:
        c.handback.state === 'done' && c.handback.at
          ? fillWords(w.handback.done, { date: when(c.handback.at) })
          : null,
      failed: c.handback.state === 'failed',
    },
    sirens: c.sirens.sirens.map((s) => ({
      id: s.id,
      name: names.item('siren', s.id) ?? s.id,
      line: s.heardAt ? fillWords(w.siren.at, { date: when(s.heardAt) }) : w.siren.notYet,
      heard: s.heardAt !== null,
    })),
    review:
      c.review.state === 'done' && c.review.reviewer && c.review.at
        ? fillWords(w.review.release, { reviewer: c.review.reviewer, date: when(c.review.at) })
        : w.review.none,
    release: released ? w.ready : left.length ? w.release : w.waits,
    mayEnable: released && left.length === 0,
    notYet: released ? (left.length ? w.steps.first : null) : left.length ? w.shut : w.waits,
    released,
  };
}

/** Why a step or going live didn't happen, in words. */
export function homeAlarmStepRefusal(
  why: AlarmEvidenceRefusal | AlarmLiveRefusal,
  o: HomeViewOptions,
): string {
  return homeAlarmLiveWords(o.locale).evidence[why];
}

/** The pad's button: what the code is for. A rehearsal is started and ended, never turned on or off. */
export function homeAlarmPadText(
  kind: 'arm' | 'disarm' | 'acknowledge' | 'reset',
  live: boolean,
  o: HomeViewOptions,
): string {
  const w = homeAlarmLiveWords(o.locale);
  if (kind === 'acknowledge' || kind === 'reset') return alarmWords(o.locale).act[kind];
  return live ? (kind === 'arm' ? w.proof.goArm : w.proof.go) : w.rehearse.act[kind];
}

/** What the pad asks a code for: the button's words and, for a lock or gate, which one the code opens. */
export function homeAlarmPadAsks(
  request: HomeAlarmRequest,
  s: AlarmStatus,
  o: HomeViewOptions,
): { go: string; line: string | null } {
  if (request.kind === 'release' || request.kind === 'secure') {
    const row = s.access.find((a) => a.id === request.access);
    const { act } = alarmWords(o.locale);
    const gate = row?.kind === 'gate';
    if (request.kind === 'secure') return { go: gate ? act.close : act.lock, line: null };
    return {
      go: gate ? act.open : act.unlock,
      line: fillWords(homeAlarmLiveWords(o.locale).proof.open, { name: row?.name ?? request.access }),
    };
  }
  return { go: homeAlarmPadText(request.kind, s.operation === 'live', o), line: null };
}

/**
 * On a device more people use a code stands in for the touch at home only. Away from it the partition asks the touch, and
 * a person who knows the pad there has to hear why it doesn't come.
 */
export function homeAlarmAwayNote(s: AlarmStatus, partition: string, o: HomeViewOptions): string | null {
  const row = s.partitions.find((p) => p.id === partition);
  if (s.mine?.shared !== true || row?.proof !== 'passkey') return null;
  return homeAlarmLiveWords(o.locale).proof.away;
}

/** What the owner agrees to, each on its own. */
export function homeAlarmTerms(
  o: HomeViewOptions,
): { id: (typeof ALARM_LIVE_TERMS)[number]; text: string }[] {
  const w = homeAlarmLiveWords(o.locale).agree;
  return ALARM_LIVE_TERMS.map((id) => ({ id, text: w[id] }));
}

/* What happened -------------------------------------------------------------------------------------------------- */

export interface HomeAlarmLogLine {
  key: string;
  time: string;
  text: string;
  detail: string | null;
  loud: boolean;
}

const LOUD: ReadonlySet<AlarmLogRow['what']> = new Set([
  'triggered',
  'panic',
  'duress',
  'sensor_lost',
  'radio_lost',
  'home_off',
  'siren_failed',
]);

/**
 * What happened, newest first, as Home answered it. On a device more people use (`shared`) a duress code is left out
 * without a trace: whoever forced it may be the one looking.
 */
export function homeAlarmLogLines(
  rows: readonly AlarmLogRow[],
  names: HomeAlarmStepNames,
  o: HomeViewOptions,
  shared: boolean,
): HomeAlarmLogLine[] {
  const w = homeAlarmLiveWords(o.locale);
  return rows.flatMap((r, i): HomeAlarmLogLine[] => {
    if (shared && r.what === 'duress') return [];
    const time = homeSafetyWhen(r.at, o);
    const key = `${r.at}:${r.what}:${i}`;
    if (r.what === 'home_off' && r.until)
      return [
        {
          key,
          time,
          text: fillWords(w.log.offline, { from: time, until: homeSafetyWhen(r.until, o) }),
          detail: null,
          loud: true,
        },
      ];
    const item = r.item ? (names.item(r.item.kind, r.item.id) ?? r.item.id) : null;
    const partition = r.partition ? (names.item('partition', r.partition) ?? r.partition) : null;
    // What only a rehearsal did guarded nothing and warned nobody, and reads so.
    const rehearsed: string | undefined =
      r.why === 'rehearsal'
        ? (w.rehearse.logs as Partial<Record<AlarmLogRow['what'], string>>)[r.what]
        : undefined;
    const text = fillWords(rehearsed ?? w.logs[r.what], {
      name: item ?? partition ?? alarmWords(o.locale).title,
    });
    const person = r.person ? names.person(r.person) : null;
    const by =
      r.by === 'alarm' || r.by === 'rule'
        ? w.by[r.by]
        : person
          ? fillWords(w.by[r.by], { name: person })
          : w.by.gone;
    return [{ key, time, text, detail: by, loud: !rehearsed && LOUD.has(r.what) }];
  });
}
