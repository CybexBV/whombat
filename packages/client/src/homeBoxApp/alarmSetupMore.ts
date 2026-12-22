/**
 * The parts of the alarm's setup that came with Home API 2.59, each a change to the owner's draft and nothing else: the
 * home's own locks and gates the alarm looks at, buzzers for leaving and coming in, devices more people use, who hears of
 * a duress code, what turning it off takes, panic from the app and the modes an automation may turn it on in. Pure and
 * shared by the web and the phone. A part left empty goes from the draft, so a setup without them stays as it was.
 */

import { formatLocaleList } from '@whombat/core/i18n';
import {
  ALARM_DOORS_MAX,
  ALARM_DURESS_TO_MAX,
  ALARM_MODES,
  ALARM_SHARED_MAX,
  ALARM_SOUNDERS_MAX,
  ALARM_SOUNDS,
  type AlarmMode,
  type AlarmSensorRow,
  type AlarmSounderSetup,
  type DeviceRow,
  type HomeCallOutput,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ALARM_WORDS } from '../i18n/messages/homeAlarm';
import { HOME_ALARM_LIVE_WORDS } from '../i18n/messages/homeAlarmLive';
import { isAccessKind } from './accessKinds';
import type { HomeAlarmValueChoice } from './alarm';
import {
  type HomeAlarmDraft,
  homeAlarmDraftOf,
  homeAlarmIds,
  homeAlarmNewId,
  homeAlarmTaken,
} from './alarmSetupParts';
import { fillWords, homeBoxAppWords } from './words';

export { ALARM_SOUNDS } from '@whombat/home-api/v2';
export type HomeAlarmSound = AlarmSounderSetup['sounds'][number];
export const HOME_ALARM_MORE_BOUNDS = {
  doors: ALARM_DOORS_MAX,
  sounders: ALARM_SOUNDERS_MAX,
  shared: ALARM_SHARED_MAX,
  duressTo: ALARM_DURESS_TO_MAX,
} as const;

/** Leaves out the lists that hold nothing: the contract keeps none of them empty. */
function tidy(d: HomeAlarmDraft): HomeAlarmDraft {
  for (const key of ['doors', 'sounders', 'shared', 'duressTo'] as const) if (!d[key]?.length) delete d[key];
  return d;
}

/**
 * The draft as it goes to a Home box from 2.59: after the siren every partition guards on, whatever an older setup said.
 */
export function homeAlarmGuardsOn(draft: HomeAlarmDraft): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  for (const p of d.partitions) p.afterTrigger = 'rearm';
  return d;
}

/* A partition ---------------------------------------------------------------------------------------------------- */

export type HomeAlarmPartitionMoreChange =
  /** What turning it off takes besides the right: nothing, a passkey away from home, or always. */
  | { disarmProof: 'session' | 'away' | 'always' }
  | { panic: 'off' | 'silent' | 'audible' }
  /** A mode an automation may turn it on in. */
  | { routine: AlarmMode; on: boolean };

export function homeAlarmPartitionMore(
  draft: HomeAlarmDraft,
  id: string,
  change: HomeAlarmPartitionMoreChange,
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const p = d.partitions.find((x) => x.id === id);
  if (!p) return d;
  if ('disarmProof' in change) {
    if (change.disarmProof === 'session') delete p.disarmProof;
    else p.disarmProof = change.disarmProof;
  } else if ('panic' in change) {
    if (change.panic === 'off') delete p.panic;
    else p.panic = change.panic;
  } else
    p.automationMayArm = ALARM_MODES.filter(
      (m) => p.modes.includes(m) && (m === change.routine ? change.on : p.automationMayArm.includes(m)),
    );
  return d;
}

/* The home's own locks and gates ------------------------------------------------------------------------------------ */

export interface HomeAlarmDoorRow {
  device: string;
  name: string;
  /** The partition it belongs to; null while the alarm doesn't look at it. */
  partition: string | null;
  armRequiresSecured: boolean;
  /** Home doesn't list it any more. */
  gone: boolean;
}

/** Every lock, gate and garage door of the home, with what the draft does with each. */
export function homeAlarmDoorRows(
  rows: readonly Pick<DeviceRow, 'id' | 'name' | 'kind'>[] | null,
  draft: HomeAlarmDraft,
  o: HomeViewOptions,
): HomeAlarmDoorRow[] {
  const doors = draft.doors ?? [];
  const listed = (rows ?? []).filter((r) => isAccessKind(r.kind));
  const lost = doors.filter((d) => rows !== null && !listed.some((r) => r.id === d.device));
  const gone = clientTree(o.locale, HOME_ALARM_LIVE_WORDS).setup.gone;
  return [
    ...listed.map((r) => {
      const d = doors.find((x) => x.device === r.id);
      return {
        device: r.id,
        name: r.name,
        partition: d?.partition ?? null,
        armRequiresSecured: d?.armRequiresSecured ?? false,
        gone: false,
      };
    }),
    ...lost.map((d) => ({ ...d, name: `${d.device} · ${gone}`, gone: true })),
  ];
}

/** A draft where the alarm looks at this door for a partition, or (null) no longer. */
export function homeAlarmDoorSet(
  draft: HomeAlarmDraft,
  device: string,
  change: { partition: string | null } | { armRequiresSecured: boolean },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const doors = d.doors ?? [];
  const was = doors.find((x) => x.device === device);
  if ('armRequiresSecured' in change) {
    if (was) was.armRequiresSecured = change.armRequiresSecured;
  } else if (change.partition === null) d.doors = doors.filter((x) => x.device !== device);
  else if (was) was.partition = change.partition;
  else if (doors.length < ALARM_DOORS_MAX && d.partitions.some((p) => p.id === change.partition))
    d.doors = [...doors, { device, partition: change.partition, armRequiresSecured: true }];
  return tidy(d);
}

/**
 * A draft without the locks and gates the alarm drove itself before 2.59, and without the rights to them: a real alarm
 * uses the home's own, which the owner picks here. Nobody's right to a door moves along; access asks for that itself.
 */
export function homeAlarmDoorsMove(draft: HomeAlarmDraft): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  d.access = [];
  d.grants = d.grants
    .map((g) => ({ ...g, access: [] }))
    .filter((g) => g.arm.length > 0 || g.disarm.length > 0);
  return d;
}

/* Sensors for a zone ----------------------------------------------------------------------------------------------- */

/** A sensor no zone may watch, and why. */
export interface HomeAlarmSensorNever {
  valueId: string;
  label: string;
  why: string;
}

/**
 * The sensors Home judged, for the zone picker: the ones a zone may watch, each with what Home thinks of it, and the
 * ones it may not, with why. What the draft already uses stays out.
 */
export function homeAlarmSensorChoices(
  rows: readonly AlarmSensorRow[],
  draft: HomeAlarmDraft | null,
  o: HomeViewOptions,
): { choices: HomeAlarmValueChoice[]; never: HomeAlarmSensorNever[] } {
  const w = clientTree(o.locale, HOME_ALARM_LIVE_WORDS);
  const taken = homeAlarmTaken(draft);
  const choices: HomeAlarmValueChoice[] = [];
  const never: HomeAlarmSensorNever[] = [];
  for (const s of rows) {
    if (taken.has(s.valueId)) continue;
    const label = [s.name, s.roomName].filter(Boolean).join(' · ');
    if (s.fit === null) {
      const why = formatLocaleList(
        s.why.map((x) => w.fitWhy[x]),
        o.locale,
      );
      never.push({ valueId: s.valueId, label, why: fillWords(w.setup.never, { why }) });
      continue;
    }
    choices.push({
      deviceId: s.deviceId,
      valueId: s.valueId,
      label: s.name,
      room: s.roomName,
      sense: s.sense,
      sensor: s,
    });
  }
  return { choices, never };
}

/* Buzzers ---------------------------------------------------------------------------------------------------------- */

export function homeAlarmAddSounder(
  draft: HomeAlarmDraft,
  s: { name: string; value: { deviceId: string; valueId: string } },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  d.sounders = [
    ...(d.sounders ?? []),
    {
      id: homeAlarmNewId(s.name, homeAlarmIds(d), 'buzzer'),
      name: s.name.trim(),
      output: { deviceId: s.value.deviceId, valueId: s.value.valueId },
      partitions: d.partitions.map((p) => p.id),
      sounds: ['exit', 'entry'],
    },
  ];
  return d;
}

export function homeAlarmSounderSet(
  draft: HomeAlarmDraft,
  id: string,
  change: { partition: string; on: boolean } | { sound: HomeAlarmSound; on: boolean },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const s = d.sounders?.find((x) => x.id === id);
  if (!s) return d;
  if ('sound' in change)
    s.sounds = ALARM_SOUNDS.filter((x) => (x === change.sound ? change.on : s.sounds.includes(x)));
  else {
    const rest = s.partitions.filter((p) => p !== change.partition);
    s.partitions = change.on ? [...rest, change.partition] : rest;
  }
  return d;
}

export function homeAlarmSounderRemove(draft: HomeAlarmDraft, id: string): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  d.sounders = (d.sounders ?? []).filter((x) => x.id !== id);
  return tidy(d);
}

/* Shared devices and duress ---------------------------------------------------------------------------------------- */

export interface HomeAlarmWayRow {
  way: string;
  label: string;
  chosen: boolean;
}

/**
 * The phones and browsers that could be the tablet on the wall: the owner's own by name, everyone else's by its person
 * and kind, as Home tells the owner no more of them.
 */
export function homeAlarmWayRows(
  people: Pick<HomeCallOutput<'people'>, 'people'> | null,
  own: readonly { way: string; name: string; kind: string }[],
  draft: HomeAlarmDraft,
  o: HomeViewOptions,
): HomeAlarmWayRow[] {
  const chosen = draft.shared ?? [];
  const kinds = homeBoxAppWords(o.locale).kinds;
  const rows = new Map<string, string>();
  const screen = (kind: string) => kind === 'phone' || kind === 'browser';
  for (const w of own) if (screen(w.kind)) rows.set(w.way, w.name);
  for (const p of people?.people ?? [])
    for (const w of p.ways ?? [])
      if (screen(w.kind) && !rows.has(w.way)) rows.set(w.way, `${p.name} · ${kinds[w.kind]}`);
  const gone = clientTree(o.locale, HOME_ALARM_LIVE_WORDS).setup.gone;
  for (const w of chosen) if (!rows.has(w)) rows.set(w, gone);
  return [...rows].map(([way, label]) => ({ way, label, chosen: chosen.includes(way) }));
}

function toggled(list: readonly string[] | undefined, id: string, on: boolean, max: number): string[] {
  const rest = (list ?? []).filter((x) => x !== id);
  return on && rest.length < max ? [...rest, id] : rest;
}

export function homeAlarmSharedSet(draft: HomeAlarmDraft, way: string, on: boolean): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  d.shared = toggled(d.shared, way, on, ALARM_SHARED_MAX);
  return tidy(d);
}

export function homeAlarmDuressSet(draft: HomeAlarmDraft, person: string, on: boolean): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  d.duressTo = toggled(d.duressTo, person, on, ALARM_DURESS_TO_MAX);
  return tidy(d);
}

/** A draft without what named a partition or a person that went from it. */
export function homeAlarmMoreWithout(
  draft: HomeAlarmDraft,
  gone: { partition: string } | { person: string },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  if ('person' in gone) d.duressTo = (d.duressTo ?? []).filter((p) => p !== gone.person);
  else {
    d.doors = (d.doors ?? []).filter((x) => x.partition !== gone.partition);
    d.sounders = (d.sounders ?? [])
      .map((s) => ({ ...s, partitions: s.partitions.filter((p) => p !== gone.partition) }))
      .filter((s) => s.partitions.length > 0);
  }
  return tidy(d);
}

/* In words ----------------------------------------------------------------------------------------------------------- */

/** What a partition's card adds from 2.59; only what isn't as it was before. */
export function homeAlarmPartitionMoreText(
  p: HomeAlarmDraft['partitions'][number],
  o: HomeViewOptions,
): string[] {
  const w = clientTree(o.locale, HOME_ALARM_LIVE_WORDS).setup;
  const modes = clientTree(o.locale, HOME_ALARM_WORDS).modes;
  return [
    p.disarmProof && p.disarmProof !== 'session' ? `${w.proof}: ${w.proofs[p.disarmProof]}` : null,
    p.panic && p.panic !== 'off' ? `${w.panic}: ${w.panics[p.panic]}` : null,
    p.automationMayArm.length
      ? `${w.routines} ${formatLocaleList(
          p.automationMayArm.map((m) => modes[m]),
          o.locale,
        )}`
      : null,
  ].filter((t): t is string => t !== null);
}

export function homeAlarmSounderText(
  s: AlarmSounderSetup,
  draft: HomeAlarmDraft,
  o: HomeViewOptions,
): string {
  const w = clientTree(o.locale, HOME_ALARM_LIVE_WORDS).setup;
  const parts = s.partitions.map((id) => draft.partitions.find((p) => p.id === id)?.name ?? id);
  const sounds = s.sounds.map((x) => w.sound[x]);
  return [
    parts.length ? formatLocaleList(parts, o.locale) : null,
    sounds.length ? `${w.sounds} ${formatLocaleList(sounds, o.locale)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The words of a state a person marks as active, with one or none taken away. */
export function homeAlarmWordToggle(words: readonly string[], word: string, on: boolean): string[] {
  const rest = words.filter((x) => x !== word);
  return on && rest.length < 4 ? [...rest, word] : rest;
}

/** A state's words that say tampering or an alarm by themselves, so the likely ones start marked. */
export function homeAlarmLikelyWords(states: readonly string[], tamper: boolean): string[] {
  const likely = tamper ? ['tampered', 'tamper'] : ['open', 'alarm', 'active', 'triggered', 'vibration'];
  return states.filter((s) => likely.includes(s)).slice(0, 4);
}

/** “Zone · Kitchen window”. */
export function homeAlarmSensorTitle(name: string, o: HomeViewOptions): string {
  return fillWords(clientTree(o.locale, HOME_ALARM_LIVE_WORDS).setup.sensorTitle, { name });
}
