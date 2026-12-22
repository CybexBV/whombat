/**
 * Setting up a gate, garage door or lock (Home API 2.55), for the owner: the form's draft, what can be chosen from the
 * home's own devices, what is still missing or wrong, and the guided test's step now. Pure, for the web and the phone.
 *
 * Nothing is chosen for the owner except in a suggestion Home made, which they check. A contact picked starts with the
 * reading it usually means; what it says now stands beside it, and the test proves it.
 */
import type { DeviceRow, Reading } from '@whombat/home-api';
import {
  ACCESS_AUTO_CLOSE_MAX_SECONDS,
  ACCESS_AUTO_CLOSE_MIN_SECONDS,
  ACCESS_PULSE_DEFAULT_MS,
  type AccessDrive,
  type AccessSense,
  AccessSetup,
  type AccessSetupField,
  type AccessSetupIssue,
  type AccessSuggestion,
  type AccessTestNeed,
  type AccessTestOutput,
  accessSetupProblems,
  deviceOfValue,
  type HomeCallOutput,
  type Lang,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import type { HomeViewOptions } from '../homeBox/when';
import { isAccessKind } from './accessKinds';
import { type AccessKind, type HomeAccessWords, homeAccessWords } from './accessView';
import { fillWords } from './words';
import { homeWorkflowDuration } from './workflows';

export type {
  AccessSense,
  AccessSetupField,
  AccessSetupIssue,
  AccessSetupRow,
  AccessSuggestion,
  AccessUser,
} from '@whombat/home-api/v2';

export type AccessSetupAnswer = Extract<HomeCallOutput<'access.setup'>, { status: 'setup' }>;
export type AccessDriveKind = AccessDrive['by'];
export const ACCESS_SENSES = ['closed', 'opened', 'door', 'beam'] as const;
export type AccessSenseAt = (typeof ACCESS_SENSES)[number];

/** Which drives fit what it is, in the order the form lists them. */
export function accessDrivesFor(kind: AccessKind | null): readonly AccessDriveKind[] {
  if (!kind) return [];
  return kind === 'lock' ? ['lock', 'release', 'switch'] : ['toggle', 'buttons', 'motor', 'switch'];
}
export function accessSensesFor(kind: AccessKind | null): readonly AccessSenseAt[] {
  if (!kind) return [];
  return kind === 'lock' ? ['closed', 'door'] : ['closed', 'opened', 'beam'];
}

/* The draft ---------------------------------------------------------------------------------------------------- */

export interface AccessDraft {
  name: string;
  room: string | null;
  kind: AccessKind | null;
  by: AccessDriveKind | null;
  /** The one output, or the button that opens. */
  output: string | null;
  close: string | null;
  stop: string | null;
  pulse: number;
  /** How long a door release lets the door open. */
  seconds: number;
  openWhen: boolean;
  closed: AccessSense | null;
  opened: AccessSense | null;
  door: AccessSense | null;
  beam: AccessSense | null;
  travelSeconds: number;
  confirm: 'always' | 'away';
  closing: 'everyone' | 'who_may_open';
  automationsMayClose: boolean;
  autoCloseSeconds: number | null;
  tell: AccessSetup['tell'];
  /** The suggestion it started from, which goes away once this is saved. */
  suggestion: string | null;
}

/** A new one: nothing is chosen, and an opening is always confirmed. */
export const ACCESS_NEW_DRAFT: AccessDraft = {
  name: '',
  room: null,
  kind: null,
  by: null,
  output: null,
  close: null,
  stop: null,
  pulse: ACCESS_PULSE_DEFAULT_MS,
  seconds: 5,
  openWhen: true,
  closed: null,
  opened: null,
  door: null,
  beam: null,
  // The longest there is until the test has measured it: Home waits long enough before it says that nothing happened.
  travelSeconds: 60,
  confirm: 'always',
  closing: 'everyone',
  automationsMayClose: false,
  autoCloseSeconds: null,
  tell: null,
  suggestion: null,
};

function driveDraft(drive: AccessDrive | null): Partial<AccessDraft> {
  if (!drive) return {};
  switch (drive.by) {
    case 'buttons':
      return { by: 'buttons', output: drive.open, close: drive.close, stop: drive.stop, pulse: drive.pulse };
    case 'toggle':
      return { by: 'toggle', output: drive.output, pulse: drive.pulse };
    case 'switch':
      return { by: 'switch', output: drive.output, openWhen: drive.openWhen };
    case 'release':
      return { by: 'release', output: drive.output, seconds: drive.seconds };
    default:
      return { by: drive.by, output: drive.output };
  }
}

export function accessDraftOf(setup: AccessSetup): AccessDraft {
  const { drive, lang: _own, ...rest } = setup;
  return { ...ACCESS_NEW_DRAFT, ...rest, ...driveDraft(drive) };
}

/** What Home guessed, to check: what it can't tell stays empty. */
export function accessDraftFrom(s: AccessSuggestion): AccessDraft {
  const { name, room, kind, closed, opened, door, beam } = s;
  return {
    ...ACCESS_NEW_DRAFT,
    name,
    room,
    kind,
    closed,
    opened,
    door,
    beam,
    ...driveDraft(s.drive),
    suggestion: s.id,
  };
}

/** The draft with one change. What no longer fits goes: another kind keeps no drive or contact it can't have. */
export function accessDraftWith(d: AccessDraft, change: Partial<AccessDraft>): AccessDraft {
  const next = { ...d, ...change };
  if (change.kind !== undefined && change.kind !== d.kind) {
    if (next.by && !accessDrivesFor(next.kind).includes(next.by)) next.by = null;
    const has = accessSensesFor(next.kind);
    for (const at of ACCESS_SENSES) if (!has.includes(at)) next[at] = null;
    if (next.kind === 'lock') next.autoCloseSeconds = null;
  }
  if (next.by !== d.by) {
    next.output = null;
    next.close = null;
    next.stop = null;
  }
  return next;
}

export type AccessMissing = 'name' | 'kind' | 'drive' | 'output';
export function accessMissing(d: AccessDraft): AccessMissing[] {
  return [
    ...(d.name.trim() ? [] : (['name'] as const)),
    ...(d.kind ? [] : (['kind'] as const)),
    ...(d.by ? (d.output ? [] : (['output'] as const)) : (['drive'] as const)),
  ];
}

function driveOf(d: AccessDraft): AccessDrive | null {
  const { by, output } = d;
  if (!by || !output) return null;
  switch (by) {
    case 'toggle':
      return { by, output, pulse: d.pulse };
    case 'buttons':
      return { by, open: output, close: d.close, stop: d.stop, pulse: d.pulse };
    case 'switch':
      return { by, output, openWhen: d.openWhen };
    case 'release':
      return { by, output, seconds: d.seconds };
    default:
      return { by, output };
  }
}

/** The setup the draft makes with its own mistakes, or null while something is missing. */
export function accessSetupOf(
  d: AccessDraft,
  lang: Lang,
): { setup: AccessSetup | null; issues: AccessSetupIssue[] } | null {
  const drive = driveOf(d);
  if (accessMissing(d).length > 0 || !drive || !d.kind) return null;
  const setup = {
    name: d.name.trim(),
    room: d.room,
    kind: d.kind,
    drive,
    closed: d.closed,
    opened: d.opened,
    door: d.door,
    beam: d.beam,
    travelSeconds: d.travelSeconds,
    confirm: d.confirm,
    closing: d.closing,
    automationsMayClose: d.automationsMayClose,
    autoCloseSeconds: d.autoCloseSeconds,
    tell: d.tell,
    lang,
  };
  const issues = accessSetupProblems(setup);
  const read = AccessSetup.safeParse(setup);
  return { setup: read.success ? read.data : null, issues };
}

/** Whether closing by itself can be chosen: with a contact, a safety sensor and, on one button, both ends. */
export function accessAutoCloseNeeds(d: AccessDraft, w: HomeAccessWords): string | null {
  if (!d.closed || !d.beam) return w.setup.autoCloseNeeds;
  if (d.by === 'toggle' && !d.opened) return w.setup.autoCloseNeedsBoth;
  if (d.by === 'buttons' && !d.close) return w.setup.issue.needs_close_button;
  return null;
}

/** The times the form offers. A saved time that is none of them stays among them. */
export const ACCESS_AUTO_CLOSE_TIMES = [60, 120, 300, 600, 1_800, 3_600].filter(
  (s) => s >= ACCESS_AUTO_CLOSE_MIN_SECONDS && s <= ACCESS_AUTO_CLOSE_MAX_SECONDS,
);
export const ACCESS_TELL_MINUTES = [5, 10, 15, 30, 60, 120] as const;
export const ACCESS_PULSES = [300, 500, 1_000, 2_000] as const;
export const ACCESS_RELEASES = [2, 3, 5, 8, 10] as const;
export function accessTimes(offered: readonly number[], now: number | null): number[] {
  return now === null || offered.includes(now) ? [...offered] : [...offered, now].sort((a, b) => a - b);
}

/* What can be chosen ------------------------------------------------------------------------------------------- */

export interface AccessChoice {
  value: string;
  label: string;
  room: string | null;
  /** What it says now, in words; null while Home hasn't read it. */
  now: string | null;
}

export interface AccessSenseChoice extends AccessChoice {
  /** What it can say, and the word for each. */
  readings: { when: boolean | string; label: string }[];
  reading: Reading | null;
}

const label = (row: DeviceRow, name: string) => (name === row.name ? row.name : `${row.name} · ${name}`);
const valuesOf = (row: DeviceRow) => [row.main, ...row.more].flatMap((v) => (v ? [v] : []));
/** The doors themselves are never what a door is made of. */
const usable = (rows: readonly DeviceRow[]) => rows.filter((r) => !isAccessKind(r.kind));
const LOCK_WORDS: readonly string[] = ['locked', 'unlocked', 'jammed'];

/**
 * The outputs that fit a drive: what can be switched now, and what `own` (the door being changed) has already. A lock's
 * own radio is never writable by itself, so it is told by what it says.
 */
export function accessOutputChoices(
  rows: readonly DeviceRow[],
  by: AccessDriveKind | null,
  own: string | null,
  o: HomeViewOptions,
): AccessChoice[] {
  if (!by) return [];
  return usable(rows).flatMap((row) => {
    if (row.partOf && row.partOf !== own) return [];
    return valuesOf(row).flatMap((v) => {
      const range = v.range ?? null;
      const kind = range?.kind ?? v.reading?.kind;
      const lock =
        v.id === `${row.id}.lock` || (v.reading?.kind === 'state' && LOCK_WORDS.includes(v.reading.state));
      const fits =
        by === 'lock'
          ? lock
          : by === 'motor'
            ? !lock &&
              (row.kind === 'blind' || row.kind === 'contact') &&
              ((range?.kind === 'number' && range.unit === '%') ||
                range?.kind === 'open' ||
                (range?.kind === 'state' &&
                  !!range.states?.includes('up') &&
                  range.states.includes('down')) ||
                (!!row.partOf && kind === 'number'))
            : kind === 'on' && row.kind !== 'light';
      if (!fits || (by !== 'lock' && !v.writable && row.partOf !== own)) return [];
      return [
        {
          value: v.id,
          label: label(row, v.name),
          room: row.roomName,
          now: v.reading ? formatHomeReading(v.reading, o.locale) : null,
        },
      ];
    });
  });
}

/** The readings that could tell where the door is, or that something is in the way. */
export function accessSenseChoices(
  rows: readonly DeviceRow[],
  at: AccessSenseAt,
  own: string | null,
  o: HomeViewOptions,
): AccessSenseChoice[] {
  return usable(rows).flatMap((row) => {
    if (row.partOf && row.partOf !== own) return [];
    return valuesOf(row).flatMap((v) => {
      const kind = v.reading?.kind ?? v.range?.kind;
      // Something in the way is told only by what nothing here can set.
      const switched = v.writable === true && (kind === 'on' || at === 'beam');
      if (switched || (kind !== 'open' && kind !== 'on' && !(kind === 'presence' && at === 'beam')))
        return [];
      const word = (on: boolean) =>
        formatHomeReading(
          kind === 'open'
            ? { kind, open: on }
            : kind === 'presence'
              ? { kind, present: on }
              : { kind: 'on', on },
          o.locale,
        );
      return [
        {
          value: v.id,
          label: label(row, v.name),
          room: row.roomName,
          now: v.reading ? formatHomeReading(v.reading, o.locale) : null,
          reading: v.reading,
          readings: [
            { when: true, label: word(true) },
            { when: false, label: word(false) },
          ],
        },
      ];
    });
  });
}

/**
 * A contact as just picked: with the reading it usually means. A magnet contact reads Closed at the end it hangs at;
 * anything that switches on, and a beam, says it by being on.
 */
export function accessSensePicked(c: AccessSenseChoice, at: AccessSenseAt): AccessSense {
  return { value: c.value, when: !(c.reading?.kind === 'open' && at !== 'beam') };
}

/** What a contact says now as the form means it: “Now: closed” is what `yes` stands for. Null while it says nothing. */
export function accessSenseSays(sense: AccessSense, rows: readonly DeviceRow[]): boolean | null {
  const row = rows.find((r) => r.id === deviceOfValue(sense.value));
  const r = row && valuesOf(row).find((v) => v.id === sense.value)?.reading;
  if (!r) return null;
  const now =
    r.kind === 'on'
      ? r.on
      : r.kind === 'open'
        ? r.open
        : r.kind === 'presence'
          ? r.present
          : r.kind === 'state'
            ? r.state
            : null;
  return now === null ? null : now === sense.when;
}

/* What Home says of it ------------------------------------------------------------------------------------------ */

export function accessIssueAt(
  issues: readonly AccessSetupIssue[],
  at: AccessSetupField,
  o: HomeViewOptions,
  by: AccessDriveKind | null = null,
): string | null {
  const issue = issues.find((i) => i.at === at);
  if (!issue) return null;
  const w = homeAccessWords(o.locale).setup;
  if (at === 'beam' && issue.code === 'wrong_reading') return w.beamSwitched;
  if (at === 'drive' && issue.code === 'not_writable' && by === 'motor') return w.motorNoStop;
  return w.issue[issue.code];
}

/** Under a contact or sensor left out: what Home can't do without it. */
export function accessSenseNote(d: AccessDraft, at: AccessSenseAt, w: HomeAccessWords): string | null {
  if (at === 'beam') return d.beam ? w.setup.beamLine : w.setup.noBeam;
  if (d[at]) return null;
  if (at === 'opened') return d.by === 'toggle' ? w.setup.noDirection : null;
  // A motor that measures and a lock that reports tell it themselves.
  return at === 'closed' && d.by !== 'motor' && d.by !== 'lock' ? w.setup.noClosed : null;
}

/** Beside “Automations may close it”, once it is on: what they still wait for. */
export function accessAutomationsNeed(
  d: Pick<AccessDraft, 'kind' | 'automationsMayClose' | 'beam'>,
  w: HomeAccessWords,
): string | null {
  return d.automationsMayClose && d.kind !== 'lock' && !d.beam ? w.setup.automationsNeedBeam : null;
}

/** Under an automation's step: what opening takes, or why Home won't close this one. `setup` only for the owner. */
export function accessStepNote(
  action: 'open' | 'close' | 'lock' | null,
  setup: AccessSetup | undefined,
  w: HomeAccessWords,
): string | null {
  if (action === 'open') return `${w.automation.openLine} ${w.automation.trigger}`;
  if (!setup || !action) return null;
  if (!setup.automationsMayClose) return w.automation.mayNotClose;
  const need = accessAutomationsNeed(setup, w);
  return need ?? (setup.drive.by === 'toggle' && !setup.opened ? w.setup.noDirection : null);
}

export interface AccessSetupListRow {
  device: string;
  name: string;
  kind: AccessKind;
  /** What it still needs, or that it is a rehearsal; null when it is ready. */
  needs: string | null;
  tone: 'plain' | 'warn';
  /** Its test can be done. */
  test: boolean;
}

export function accessSetupList(answer: AccessSetupAnswer, o: HomeViewOptions): AccessSetupListRow[] {
  const w = homeAccessWords(o.locale);
  return answer.points.map((p) => ({
    device: p.device,
    name: p.setup.name,
    kind: p.setup.kind,
    needs: !p.live ? w.line.rehearsal : p.needs ? w.setup.needs[p.needs] : null,
    tone: p.live && p.needs ? 'warn' : 'plain',
    test: p.needs !== 'equipment_gone',
  }));
}

/** What this version of Home doesn't move by itself yet, plainly; null when it moves everything. */
export function accessNotDriven(drives: AccessSetupAnswer['drives'], o: HomeViewOptions): string | null {
  const w = homeAccessWords(o.locale).setup.notDriven;
  if (!drives.gates && !drives.locks) return w.all;
  if (!drives.gates) return w.gates;
  return drives.locks ? null : w.locks;
}

/** The same for one kind, on its own form and test. */
export function accessKindDriven(drives: AccessSetupAnswer['drives'], kind: AccessKind | null): boolean {
  return kind === null || (kind === 'lock' ? drives.locks : drives.gates);
}

/* The guided test ------------------------------------------------------------------------------------------------ */

export type AccessTesting = Extract<AccessTestOutput, { status: 'testing' }>;
type Saw = 'opened' | 'closed' | 'stopped' | 'locked' | 'unlocked' | 'nothing' | 'other_way';

export type AccessTestStep =
  /** Do something at the door, and Home watches the contact. */
  | { step: 'see'; text: string; flip: AccessSenseAt | null }
  /** Let Home do it. */
  | { step: 'press'; text: string; actions: { action: AccessTesting['may'][number]; label: string }[] }
  /** What did it do? */
  | { step: 'saw'; text: string; answers: { saw: Saw; label: string }[] }
  /** Home doesn't move it in this version: the contacts are checked, and that is all there is to test. */
  | { step: 'no_press'; text: string }
  | { step: 'finish'; text: string };

export interface AccessTestView {
  now: AccessTestStep;
  /** What was seen already, with a check mark. */
  seen: { key: string; text: string }[];
  /** The last press: its contact says something else than the person. */
  disagrees: string | null;
  travel: string | null;
}

function seeText(n: Extract<AccessTestNeed, { need: 'see' }>, w: HomeAccessWords, kind: AccessKind): string {
  const key = `${n.at}${n.says ? 'Yes' : 'No'}` as keyof typeof w.testing.see;
  // A lock's own contact tells the bolt, not the door.
  if (kind === 'lock' && n.at === 'closed') return n.says ? w.testing.see.lockedYes : w.testing.see.lockedNo;
  return w.testing.see[key];
}

function sawFor(action: AccessTesting['may'][number]): readonly Saw[] {
  switch (action) {
    case 'press':
      return ['opened', 'closed', 'stopped', 'nothing'];
    case 'open':
      return ['opened', 'nothing', 'other_way'];
    case 'close':
      return ['closed', 'nothing', 'other_way'];
    case 'stop':
      return ['stopped', 'nothing', 'other_way'];
    case 'lock':
      return ['locked', 'nothing', 'other_way'];
    case 'unlock':
      return ['unlocked', 'nothing', 'other_way'];
  }
}

export function accessTestView(
  t: AccessTesting,
  setup: Pick<AccessSetup, 'kind' | 'closed' | 'opened' | 'door' | 'beam'>,
  live: boolean,
  o: HomeViewOptions,
): AccessTestView {
  const w = homeAccessWords(o.locale);
  const last = t.presses.at(-1) ?? null;
  const need = t.needs[0];
  const seen = t.senses.flatMap((s) =>
    ([true, false] as const).flatMap((says) =>
      (says ? s.seen.yes : s.seen.no)
        ? [{ key: `${s.at}-${says}`, text: seeText({ need: 'see', at: s.at, says }, w, setup.kind) }]
        : [],
    ),
  );
  const now = ((): AccessTestStep => {
    if (last?.state === 'waiting')
      return {
        step: 'saw',
        text: w.testing.whatHappened,
        answers: sawFor(last.action).map((saw) => ({ saw, label: w.testing.saw[saw] })),
      };
    if (need?.need === 'see') {
      const sense = setup[need.at];
      const says = t.senses.find((s) => s.at === need.at)?.says ?? null;
      return {
        step: 'see',
        text: seeText(need, w, setup.kind),
        // It says the other thing now. Only a contact with two readings can be turned around.
        flip: says !== null && says !== need.says && typeof sense?.when === 'boolean' ? need.at : null,
      };
    }
    if (need && !live) return { step: 'no_press', text: w.testing.noPress };
    if (need)
      return {
        step: 'press',
        text: w.testing.press,
        actions: t.may.map((action) => ({ action, label: w.act[action] })),
      };
    return { step: 'finish', text: w.testing.finishLine };
  })();
  return {
    now,
    seen,
    disagrees: last?.state === 'disagrees' ? w.testing.disagrees : null,
    travel:
      t.travelSeconds === null
        ? null
        : fillWords(w.testing.travel, { time: homeWorkflowDuration(t.travelSeconds, o) }),
  };
}

/** The setup with one contact read the other way round. */
export function accessFlipped(setup: AccessSetup, at: AccessSenseAt): AccessSetup | null {
  const sense = setup[at];
  return typeof sense?.when === 'boolean' ? { ...setup, [at]: { ...sense, when: !sense.when } } : null;
}

export function accessTestRefusal(
  why: Extract<AccessTestOutput, { status: 'refused' }>['why'],
  o: HomeViewOptions,
): string {
  const w = homeAccessWords(o.locale);
  switch (why) {
    case 'paused':
    case 'unreachable':
    case 'obstructed':
    case 'not_released':
      return w.why[why];
    case 'route':
    case 'away':
      return w.testing.away;
    case 'no_test':
    case 'stale':
      return w.testing.stopped;
    case 'not_now':
    case 'not_finished':
      return w.testing.notNow;
  }
}
