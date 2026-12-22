/**
 * The owner's alarm setup part by part (Home API 2.34, `docs/contracts/home-alarm.md`): what a zone, a partition and a
 * siren may be changed to here, and a lock or gate built from scratch or changed, each field the alarm's own. Pure and
 * shared by the web and the phone; `alarm.ts` hands these on with the rest of the alarm.
 *
 * Every change makes a copy and touches only the field it names, so whatever the owner leaves alone stays exactly as
 * saved. Nothing here gives anyone a right: a new lock or gate can be released by nobody until the owner says who. A
 * lock or gate is offered only the release and secure commands its value takes (switched on and off, or a position
 * from 0, open, to 100, closed), never a partial position or a guess; a command that was saved another way stays as it
 * was until the owner chooses again. Home still reviews every draft against its own equipment and people.
 */
import {
  ALARM_FEEDBACK_MAX_AGE_SECONDS,
  ALARM_MODES,
  type AlarmAccessCommand,
  type AlarmAccessKind,
  type AlarmAccessSetup,
  type AlarmBinding,
  type AlarmMode,
  type AlarmSensedBinding,
  type AlarmSetup,
  type AlarmZoneSense,
  type DeviceRow,
  type HomeRole,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_ALARM_WORDS } from '../i18n/messages/homeAlarm';
import { fillWords } from './words';

const wordsOf = (locale: string | null | undefined) => clientTree(locale, HOME_ALARM_WORDS);
type O = { readonly locale?: string | null };

/** A setup the owner changes here before Home reviews it: the contract's own setup, field for field. */
export type HomeAlarmDraft = AlarmSetup;

/** A copy to change, never the saved one itself. */
export function homeAlarmDraftOf(setup: AlarmSetup): HomeAlarmDraft {
  return JSON.parse(JSON.stringify(setup)) as HomeAlarmDraft;
}

/** Every id the draft uses: the alarm names one thing by one id, whatever its kind. */
export function homeAlarmIds(
  d: Pick<HomeAlarmDraft, 'partitions' | 'zones' | 'sirens' | 'access' | 'sounders'>,
): Set<string> {
  return new Set(
    [...d.partitions, ...d.zones, ...d.sirens, ...d.access, ...(d.sounders ?? [])].map((x) => x.id),
  );
}

/**
 * A new id from a name: lower-case letters, digits and `_`, starting with a letter, unique across every part of the
 * setup (the alarm names one thing by one id).
 */
export function homeAlarmNewId(name: string, taken: ReadonlySet<string>, prefix: string): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || prefix;
  const start = /^[a-z]/.test(base) ? base : `${prefix}_${base}`.slice(0, 24);
  if (!taken.has(start)) return start;
  for (let n = 2; ; n++) {
    const next = `${start}_${n}`;
    if (!taken.has(next)) return next;
  }
}

/** A whole number the owner typed (up to six digits), or null when it isn't one. Home's bounds are checked later. */
export function homeAlarmWhole(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  return Number(t);
}

/* Values the draft already gives a role -------------------------------------------------------------------------- */

/** What the draft leaves out of the reckoning: the part being changed may keep or swap its own values. */
interface Except {
  zone?: string;
  access?: string;
}

/** Every value that has a role in the draft (one physical value has one role), but those of the part named in `except`. */
function takenValues(d: HomeAlarmDraft | null, except: Except = {}): Set<string> {
  const taken = new Set<string>();
  for (const z of d?.zones ?? []) {
    if (z.id === except.zone) continue;
    taken.add(z.input.valueId);
    if (z.tamper) taken.add(z.tamper.valueId);
  }
  for (const r of [...(d?.sirens ?? []), ...(d?.sounders ?? [])]) taken.add(r.output.valueId);
  for (const a of d?.access ?? []) {
    if (a.id === except.access) continue;
    taken.add(a.output.valueId);
    taken.add(a.feedback.valueId);
    if (a.obstruction) taken.add(a.obstruction.valueId);
  }
  return taken;
}

type DeviceValue = NonNullable<DeviceRow['main']>;

/** Each value of the Home box's devices once, with its device. */
function eachValue(rows: readonly DeviceRow[]): { row: DeviceRow; v: DeviceValue }[] {
  const seen = new Set<string>();
  const out: { row: DeviceRow; v: DeviceValue }[] = [];
  for (const row of rows)
    for (const v of [row.main, ...row.more]) {
      if (!v || seen.has(v.id)) continue;
      seen.add(v.id);
      out.push({ row, v });
    }
  return out;
}

/** What a value reports: its reading's kind, or before its first reading what it can hold. */
function kindOf(v: DeviceValue): string | null {
  return v.reading?.kind ?? v.range?.kind ?? null;
}

/** The words a state may read as, from what it can hold; empty when Home doesn't list them. */
export function homeAlarmStates(v: Pick<DeviceValue, 'reading' | 'range'>): readonly string[] {
  if (v.range?.kind === 'state') return v.range.states;
  return v.reading?.kind === 'state' ? [v.reading.state] : [];
}

const SENSES: readonly string[] = ['open', 'presence', 'on'];

/** The name a value goes by in a choice: its device's and its own. */
function valueLabel(row: DeviceRow, v: DeviceValue, o: O): string {
  return fillWords(wordsOf(o.locale).setup.pick.value, { device: row.name, value: v.name });
}

/** A value's name from the devices read, or its id when the devices don't name it. */
export function homeAlarmValueName(rows: readonly DeviceRow[] | null, valueId: string, o: O): string {
  const found = rows ? eachValue(rows).find((x) => x.v.id === valueId) : undefined;
  return found ? valueLabel(found.row, found.v, o) : valueId;
}

/* A zone --------------------------------------------------------------------------------------------------------- */

/** A sensor's tamper input: on means tampered, or from 2.59 one of the words of a state. */
export type HomeAlarmTamper = AlarmBinding & { readonly activeWhen?: readonly string[] };

export type HomeAlarmZoneChange =
  /** The modes it is watched in; only modes its partition has, and none for an always-watched zone. */
  | { modes: readonly AlarmMode[] }
  /** Its sensor's own tamper input (a value of the same device), or none. */
  | { tamper: HomeAlarmTamper | null }
  /** From 2.59: the words of a state that mean open or active. */
  | { activeWhen: readonly string[] }
  /** The longest silence before it counts as not reporting; null leaves it to the device's own health. */
  | { supervisionS: number | null };

/** A draft with one field of one zone changed, and nothing else. */
export function homeAlarmZoneEdit(
  draft: HomeAlarmDraft,
  id: string,
  change: HomeAlarmZoneChange,
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const z = d.zones.find((x) => x.id === id);
  if (!z) return d;
  if ('modes' in change) {
    if (z.type === 'day24') return d;
    const own = d.partitions.find((p) => p.id === z.partition)?.modes ?? [];
    z.modes = ALARM_MODES.filter((m) => change.modes.includes(m) && own.includes(m));
  } else if ('tamper' in change) {
    if (change.tamper && change.tamper.deviceId !== z.input.deviceId) return d;
    const t = change.tamper;
    z.tamper = t
      ? {
          deviceId: t.deviceId,
          valueId: t.valueId,
          ...(t.activeWhen && { activeWhen: [...t.activeWhen] }),
        }
      : null;
  } else if ('activeWhen' in change) {
    if (z.input.sense === 'state') z.input.activeWhen = [...change.activeWhen];
  } else z.supervisionS = change.supervisionS;
  return d;
}

export interface HomeAlarmTamperChoice {
  deviceId: string;
  valueId: string;
  label: string;
  /** From 2.59: a state's words, for a sensor that reports tampering as one. */
  states?: readonly string[];
}

/**
 * The tamper inputs a zone may have: on-and-off values of its own sensor, other than the one it watches, that no other
 * part of the draft uses. None when the sensor has no such value: Home can't watch tampering there.
 */
export function homeAlarmTamperChoices(
  rows: readonly DeviceRow[],
  draft: HomeAlarmDraft,
  zoneId: string,
  o: O,
  /** From 2.59: also states whose words may say so. */
  words = false,
): HomeAlarmTamperChoice[] {
  const z = draft.zones.find((x) => x.id === zoneId);
  if (!z) return [];
  const taken = takenValues(draft, { zone: zoneId });
  return eachValue(rows)
    .filter(
      ({ row, v }) =>
        row.id === z.input.deviceId &&
        v.id !== z.input.valueId &&
        !taken.has(v.id) &&
        (kindOf(v) === 'on' || (words && homeAlarmStates(v).length > 0)),
    )
    .map(({ row, v }) => ({
      deviceId: row.id,
      valueId: v.id,
      label: valueLabel(row, v, o),
      ...(kindOf(v) === 'on' ? {} : { states: homeAlarmStates(v) }),
    }));
}

/* A partition ---------------------------------------------------------------------------------------------------- */

export const HOME_ALARM_ROLES: readonly HomeRole[] = ['owner', 'admin', 'member'];

export type HomeAlarmPartitionChange =
  | { afterTrigger: 'rearm' | 'disarm' }
  | { swingerLimit: number }
  /** One role told of incidents, or no longer. */
  | { notifyRole: HomeRole; on: boolean }
  /** Nobody below this role is told, whatever the roles say. */
  | { minRole: HomeRole };

/** A draft with one more setting of one partition changed, and nothing else. */
export function homeAlarmPartitionEdit(
  draft: HomeAlarmDraft,
  id: string,
  change: HomeAlarmPartitionChange,
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const p = d.partitions.find((x) => x.id === id);
  if (!p) return d;
  if ('afterTrigger' in change) p.afterTrigger = change.afterTrigger;
  else if ('swingerLimit' in change) p.swingerLimit = change.swingerLimit;
  else if ('minRole' in change) p.notify.minRole = change.minRole;
  else {
    const roles = p.notify.roles.filter((r) => r !== change.notifyRole);
    p.notify.roles = change.on ? [...roles, change.notifyRole] : roles;
  }
  return d;
}

/** The roles told of a partition's incidents that its lowest role keeps from hearing anything. */
export function homeAlarmRolesBelow(notify: { roles: readonly HomeRole[]; minRole: HomeRole }): HomeRole[] {
  const rank = (r: HomeRole) => HOME_ALARM_ROLES.indexOf(r);
  return notify.roles.filter((r) => rank(r) > rank(notify.minRole));
}

/* A siren -------------------------------------------------------------------------------------------------------- */

/** A draft where a siren sounds, or no longer sounds, for one partition; the others it sounds for stay. */
export function homeAlarmSirenPartition(
  draft: HomeAlarmDraft,
  id: string,
  partition: string,
  on: boolean,
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const r = d.sirens.find((x) => x.id === id);
  if (!r || !d.partitions.some((p) => p.id === partition)) return d;
  const rest = r.partitions.filter((p) => p !== partition);
  r.partitions = on ? [...rest, partition] : rest;
  return d;
}

/* A lock or gate ------------------------------------------------------------------------------------------------- */

/** How a lock or gate is released and secured: a pair the alarm takes, never one of them alone. */
export interface HomeAlarmCommands {
  release: AlarmAccessCommand;
  secure: AlarmAccessCommand;
}

/**
 * A pair of commands the owner may choose: switched on secures it, switched off secures it, a position (100 closed, 0
 * open), or the pair saved before, kept as it was.
 */
export type HomeAlarmCommandKey = 'switch_on' | 'switch_off' | 'position' | 'saved';
export interface HomeAlarmCommandChoice extends HomeAlarmCommands {
  key: HomeAlarmCommandKey;
}

/** A value Home could switch for a lock or gate, with the command pairs it takes. */
export interface HomeAlarmOutputChoice {
  deviceId: string;
  valueId: string;
  label: string;
  room: string | null;
  commands: readonly HomeAlarmCommandChoice[];
}

/** A reading that could tell Home a lock or gate is secured, and which reading means so. */
export interface HomeAlarmFeedbackChoice {
  key: string;
  deviceId: string;
  valueId: string;
  label: string;
  room: string | null;
  sense: 'open' | 'on' | 'state';
  securedWhen: boolean | string;
}

/** A sensor a gate's safety beam could be: a reading of opening, movement or on and off. */
export interface HomeAlarmSensorChoice {
  deviceId: string;
  valueId: string;
  label: string;
  room: string | null;
  sense: AlarmZoneSense;
}

const SWITCH_ON: HomeAlarmCommandChoice = {
  key: 'switch_on',
  release: { kind: 'switch', on: false },
  secure: { kind: 'switch', on: true },
};
const SWITCH_OFF: HomeAlarmCommandChoice = {
  key: 'switch_off',
  release: { kind: 'switch', on: true },
  secure: { kind: 'switch', on: false },
};
const POSITION: HomeAlarmCommandChoice = {
  key: 'position',
  release: { kind: 'position', percent: 0 },
  secure: { kind: 'position', percent: 100 },
};
/** Every pair a value may offer, in the order a form lists them. */
export const HOME_ALARM_COMMAND_CHOICES: readonly HomeAlarmCommandChoice[] = [
  SWITCH_ON,
  SWITCH_OFF,
  POSITION,
];
/** Devices whose position runs from 0 open to 100 closed, as the operation catalogue counts it (a valve counts the other way). */
const POSITIONED: readonly string[] = ['blind', 'contact'];

/** The command pairs a value takes: only what it can be told, both ends of a full range, nothing in between. */
function commandsOf(row: DeviceRow, v: DeviceValue): HomeAlarmCommandChoice[] {
  if (v.writable !== true) return [];
  const range = v.range ?? null;
  if ((range?.kind ?? v.reading?.kind) === 'on') return [SWITCH_ON, SWITCH_OFF];
  if (
    range?.kind === 'number' &&
    range.unit === '%' &&
    range.min === 0 &&
    range.max === 100 &&
    Number.isInteger(100 / range.step) &&
    POSITIONED.includes(row.kind)
  )
    return [POSITION];
  return [];
}

function sameCommand(a: AlarmAccessCommand, b: AlarmAccessCommand): boolean {
  if (a.kind === 'switch' && b.kind === 'switch') return a.on === b.on;
  if (a.kind === 'move' && b.kind === 'move') return a.direction === b.direction;
  if (a.kind === 'position' && b.kind === 'position') return a.percent === b.percent;
  return false;
}

/** Which choice a saved pair is, or `saved` when it is none the value offers now. */
export function homeAlarmCommandKey(
  commands: HomeAlarmCommands,
  offered: readonly HomeAlarmCommandChoice[],
): HomeAlarmCommandKey {
  return (
    offered.find((c) => sameCommand(c.release, commands.release) && sameCommand(c.secure, commands.secure))
      ?.key ?? 'saved'
  );
}

/** What the owner chose so far for a lock or gate; nothing is chosen for them. */
export interface HomeAlarmAccessForm {
  name: string;
  kind: AlarmAccessKind | null;
  output: AlarmBinding | null;
  commands: HomeAlarmCommands | null;
  feedback: Pick<AlarmAccessSetup['feedback'], 'deviceId' | 'valueId' | 'sense' | 'securedWhen'> | null;
  /** How long a reading counts, in seconds; null while what was typed isn't a whole number. */
  maxAgeS: number | null;
  obstruction: AlarmSensedBinding | null;
  partition: string | null;
  armRequiresSecured: boolean;
  remoteRelease: boolean;
}

/** How long a feedback reading counts when the owner adds a lock or gate; they change it before they save. */
export const HOME_ALARM_DEFAULT_FEEDBACK_AGE_S = 120;

/** The form for a new lock or gate (nothing chosen), or for one saved, exactly as it is. */
export function homeAlarmAccessForm(existing: AlarmAccessSetup | null): HomeAlarmAccessForm {
  if (!existing)
    return {
      name: '',
      kind: null,
      output: null,
      commands: null,
      feedback: null,
      maxAgeS: HOME_ALARM_DEFAULT_FEEDBACK_AGE_S,
      obstruction: null,
      partition: null,
      armRequiresSecured: false,
      remoteRelease: false,
    };
  const { deviceId, valueId, sense, securedWhen, maxAgeS } = existing.feedback;
  return {
    name: existing.name,
    kind: existing.kind,
    output: { ...existing.output },
    commands: { release: { ...existing.release }, secure: { ...existing.secure } },
    feedback: { deviceId, valueId, sense, securedWhen },
    maxAgeS,
    obstruction: existing.obstruction ? { ...existing.obstruction } : null,
    partition: existing.partition,
    armRequiresSecured: existing.armRequiresSecured,
    remoteRelease: existing.remoteRelease,
  };
}

/**
 * The form with one change: another output drops the commands chosen for the one before (they were offered for it),
 * and a safety sensor never stays on a value that became the output or the feedback.
 */
export function homeAlarmAccessFormWith(
  form: HomeAlarmAccessForm,
  change: Partial<HomeAlarmAccessForm>,
): HomeAlarmAccessForm {
  const next = { ...form, ...change };
  if ('output' in change && change.output?.valueId !== form.output?.valueId && !('commands' in change))
    next.commands = null;
  const used = [next.output?.valueId, next.feedback?.valueId];
  if (next.obstruction && used.includes(next.obstruction.valueId)) next.obstruction = null;
  if (!next.partition) next.armRequiresSecured = false;
  return next;
}

export interface HomeAlarmAccessOptions {
  outputs: readonly HomeAlarmOutputChoice[];
  feedback: readonly HomeAlarmFeedbackChoice[];
  sensors: readonly HomeAlarmSensorChoice[];
  /** The pairs offered for the output chosen now, with the saved pair kept when it is none of them. */
  commands: readonly HomeAlarmCommandChoice[];
}

/**
 * What the owner may choose for a lock or gate (`id` when it is saved already, null for a new one) with the form as it
 * is: values Home can switch with a pair the alarm takes, readings that can say it is secured (its own output too, as a
 * lock may report on the value it is told by), and sensors for a safety beam. A value another part already uses is never
 * offered, and the output, the feedback and the safety sensor are always three roles.
 */
export function homeAlarmAccessOptions(
  rows: readonly DeviceRow[],
  draft: HomeAlarmDraft | null,
  id: string | null,
  form: HomeAlarmAccessForm,
  o: O,
): HomeAlarmAccessOptions {
  const taken = takenValues(draft, id ? { access: id } : {});
  const all = eachValue(rows).filter(({ v }) => !taken.has(v.id));
  const outputs = all
    .map(({ row, v }) => ({
      deviceId: row.id,
      valueId: v.id,
      label: valueLabel(row, v, o),
      room: row.roomName,
      commands: commandsOf(row, v),
    }))
    .filter((c) => c.commands.length > 0 && c.valueId !== form.obstruction?.valueId);
  const feedback: HomeAlarmFeedbackChoice[] = [];
  for (const { row, v } of all) {
    if (v.id === form.obstruction?.valueId) continue;
    const kind = kindOf(v);
    const base = { deviceId: row.id, valueId: v.id, label: valueLabel(row, v, o), room: row.roomName };
    const add = (sense: HomeAlarmFeedbackChoice['sense'], securedWhen: boolean | string) =>
      feedback.push({ ...base, key: `${v.id}#${String(securedWhen)}`, sense, securedWhen });
    if (kind === 'open') add('open', false);
    else if (kind === 'on') {
      add('on', true);
      add('on', false);
    } else if (kind === 'state' && v.range?.kind === 'state') for (const s of v.range.states) add('state', s);
  }
  const used = [form.output?.valueId, form.feedback?.valueId];
  const sensors = all
    .filter(({ v }) => SENSES.includes(kindOf(v) ?? '') && !used.includes(v.id))
    .map(({ row, v }) => ({
      deviceId: row.id,
      valueId: v.id,
      label: valueLabel(row, v, o),
      room: row.roomName,
      sense: kindOf(v) as AlarmZoneSense,
    }));
  const offered = outputs.find((c) => c.valueId === form.output?.valueId)?.commands ?? [];
  const commands =
    form.commands && homeAlarmCommandKey(form.commands, offered) === 'saved'
      ? [...offered, { key: 'saved' as const, ...form.commands }]
      : offered;
  return { outputs, feedback, sensors, commands };
}

export type HomeAlarmAccessMissing =
  | 'name'
  | 'kind'
  | 'output'
  | 'commands'
  | 'feedback'
  | 'maxAge'
  | 'obstruction';

/** What the form still lacks before the lock or gate can go into the draft, in the order the form asks. */
export function homeAlarmAccessMissing(form: HomeAlarmAccessForm): HomeAlarmAccessMissing[] {
  const missing: HomeAlarmAccessMissing[] = [];
  if (!form.name.trim()) missing.push('name');
  if (!form.kind) missing.push('kind');
  if (!form.output) missing.push('output');
  if (!form.commands) missing.push('commands');
  if (!form.feedback) missing.push('feedback');
  if (form.maxAgeS === null || form.maxAgeS < 1 || form.maxAgeS > ALARM_FEEDBACK_MAX_AGE_SECONDS)
    missing.push('maxAge');
  if (form.kind === 'gate' && !form.obstruction) missing.push('obstruction');
  return missing;
}

/**
 * A draft with the lock or gate from the form: a new one (`id` null) with its own id, or the saved one changed in
 * place. It never moves on its own from a rule, and nobody gains the right to release it here: that is the owner's
 * choice in each person's rights. Unchanged when the form still lacks something.
 */
export function homeAlarmAccessPut(
  draft: HomeAlarmDraft,
  id: string | null,
  form: HomeAlarmAccessForm,
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const was = id ? d.access.find((a) => a.id === id) : undefined;
  const { kind, output, commands, feedback, maxAgeS } = form;
  if (!kind || !output || !commands || !feedback || maxAgeS === null) return d;
  if ((id && !was) || homeAlarmAccessMissing(form).length) return d;
  const partition =
    form.partition && d.partitions.some((p) => p.id === form.partition) ? form.partition : null;
  const next: AlarmAccessSetup = {
    id: was?.id ?? homeAlarmNewId(form.name, homeAlarmIds(d), 'access'),
    name: form.name.trim(),
    kind,
    output: { deviceId: output.deviceId, valueId: output.valueId },
    release: { ...commands.release },
    secure: { ...commands.secure },
    feedback: {
      deviceId: feedback.deviceId,
      valueId: feedback.valueId,
      sense: feedback.sense,
      securedWhen: feedback.securedWhen,
      maxAgeS,
    },
    obstruction: form.obstruction
      ? {
          deviceId: form.obstruction.deviceId,
          valueId: form.obstruction.valueId,
          sense: form.obstruction.sense,
        }
      : null,
    partition,
    armRequiresSecured: form.armRequiresSecured && partition !== null,
    remoteRelease: form.remoteRelease,
    automationMaySecure: false,
  };
  if (was) d.access = d.access.map((a) => (a.id === was.id ? next : a));
  else d.access.push(next);
  return d;
}

/* Words for the parts -------------------------------------------------------------------------------------------- */

/** What a command does, in a few words (`on`, `down`, `40%`). */
export function homeAlarmCommandWords(c: AlarmAccessCommand, o: O): string {
  const w = wordsOf(o.locale).setup.door.command;
  if (c.kind === 'switch') return c.on ? w.on : w.off;
  if (c.kind === 'move') return w[c.direction];
  return fillWords(w.percent, { percent: String(c.percent) });
}

/** A pair of commands as the owner chooses it, for a lock or a gate. */
export function homeAlarmCommandText(c: HomeAlarmCommandChoice, kind: AlarmAccessKind, o: O): string {
  const w = wordsOf(o.locale).setup.door;
  if (c.key === 'saved')
    return fillWords(w.commandsKept, {
      release: homeAlarmCommandWords(c.release, o),
      secure: homeAlarmCommandWords(c.secure, o),
    });
  const words = kind === 'gate' ? w.gate : w.lock;
  return c.key === 'switch_on' ? words.switchOn : c.key === 'switch_off' ? words.switchOff : words.position;
}

/** Which reading means secured, for a lock or a gate. */
export function homeAlarmFeedbackText(
  f: Pick<HomeAlarmFeedbackChoice, 'sense' | 'securedWhen'>,
  kind: AlarmAccessKind,
  o: O,
): string {
  const w = wordsOf(o.locale).setup.door;
  const reading =
    f.sense === 'state'
      ? fillWords(w.readings.word, { word: String(f.securedWhen) })
      : f.sense === 'open'
        ? f.securedWhen
          ? w.readings.open
          : w.readings.closed
        : f.securedWhen
          ? w.readings.on
          : w.readings.off;
  return fillWords(kind === 'gate' ? w.closedWhen : w.lockedWhen, { reading });
}

/** Every value the draft already gives a role. */
export function homeAlarmTaken(draft: HomeAlarmDraft | null): ReadonlySet<string> {
  const taken = new Set<string>();
  for (const z of draft?.zones ?? []) {
    taken.add(z.input.valueId);
    if (z.tamper) taken.add(z.tamper.valueId);
  }
  for (const r of [...(draft?.sirens ?? []), ...(draft?.sounders ?? [])]) taken.add(r.output.valueId);
  for (const a of draft?.access ?? []) {
    taken.add(a.output.valueId);
    taken.add(a.feedback.valueId);
    if (a.obstruction) taken.add(a.obstruction.valueId);
  }
  return taken;
}
