/**
 * Gates, garage doors and locks as the apps draw them (Home API 2.55): what a door's card says, which buttons it has,
 * the confirmation before one moves and what happened before. Pure, so the web and the phone say and show the same.
 *
 * Nothing here is optimistic. A card says Closed, Locked or Opening only when Home's own answer says so and that answer
 * is recent; an old one, or none, is Unknown, with what was last known beside it in words. Unknown never looks closed.
 */
import {
  ACCESS_WARNINGS,
  type AccessAction,
  type AccessActOutput,
  type AccessBy,
  type AccessEvent,
  type AccessKind,
  type AccessOffer,
  type AccessPoint,
  type AccessState,
  type AccessWhy,
  accessOffers,
  accessOpens,
  type HomeCallOutput,
} from '@whombat/home-api/v2';
import { formatHomePercent, type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ACCESS_WORDS } from '../i18n/messages/homeAccess';
import { fillWords } from './words';
import { homeWorkflowDuration } from './workflows';

export type {
  AccessActInput,
  AccessAction,
  AccessEvent,
  AccessKind,
  AccessOffer,
  AccessPoint,
  AccessState,
  AccessWarning,
  AccessWhy,
} from '@whombat/home-api/v2';

export { ACCESS_HOLD_MS } from '@whombat/home-api/v2';

export type AccessAnswer = HomeCallOutput<'access'>;
export type AccessConfirm = Extract<AccessActOutput, { status: 'confirm' }>;

export function homeAccessWords(locale?: string | null) {
  return clientTree(locale, HOME_ACCESS_WORDS);
}
export type HomeAccessWords = ReturnType<typeof homeAccessWords>;

/** An answer older than this no longer says what a door does now. Reads on screen come every 20 seconds. */
export const ACCESS_STATE_OLD_MS = 90_000;

/** `calm`: closed or locked. `open`: anything else a person should see at a glance. Grey is only for unknown. */
export type AccessTone = 'calm' | 'open' | 'bad' | 'unknown';
/** `none`: a mark that says nothing about how the door stands. */
export type AccessMarkTone = AccessTone | 'none';
export type AccessIcon = 'gate' | 'garage' | 'lock' | 'lockOpen';

export interface AccessLine {
  text: string;
  tone: 'plain' | 'warn' | 'bad';
}

export interface AccessButtonView {
  action: AccessAction;
  label: string;
  /** With the door's name, for a screen reader. */
  spoken: string;
  primary: boolean;
  /** Lets someone in. */
  opens: boolean;
  /** Home asks a confirmation first. */
  confirm: boolean;
  /** Held for `ACCESS_HOLD_MS`; a keyboard or a screen reader gets the confirmation instead. */
  hold: boolean;
  /** Why it can't be asked now, under the buttons. */
  why: string | null;
}

export interface AccessCardView {
  device: string;
  kind: AccessKind;
  name: string;
  kindName: string;
  room: string | null;
  /** The state as Home knows it now: `unknown` once its answer is old. */
  state: AccessState;
  word: string;
  tone: AccessTone;
  icon: AccessIcon;
  /** Small under the state. */
  line: AccessLine | null;
  /** How far open, for the drawing: 0 closed, 100 open; null while Home can't tell. */
  open: number | null;
  moving: boolean;
  /** Said apart from the state, whatever it is: a rehearsal, or a test that is still to do. */
  standing: string | null;
  buttons: AccessButtonView[];
  /** Why buttons are grey, each reason once. */
  whys: string[];
  battery: string | null;
  beam: AccessLine | null;
  last: string | null;
  /** The whole card in a sentence, for a screen reader. */
  spoken: string;
}

export interface AccessContext extends HomeViewOptions {
  /** Time since the answer arrived, on this device's steady clock. Infinity for one that was saved. */
  elapsedMs: number;
  /** The session with Home is open. */
  connected: boolean;
  owner?: boolean;
  /** A press is on its way: nothing else may be asked meanwhile but Stop. */
  asking?: AccessAction | null;
  /** The last press may have acted and nothing was read since: no opening until something is. */
  unsure?: boolean;
}

const MOVING: ReadonlySet<AccessState> = new Set(['opening', 'closing', 'locking', 'unlocking']);
const SAFE: ReadonlySet<AccessState> = new Set(['closed', 'locked']);

export function accessMoving(p: Pick<AccessPoint, 'state' | 'moving'>): boolean {
  return p.moving !== null || MOVING.has(p.state);
}

export function accessWho(by: AccessBy, w: HomeAccessWords): string {
  switch (by.who) {
    case 'person':
      return by.name;
    case 'screen':
      return by.name ? fillWords(w.history.who.screen, { name: by.name }) : w.history.who.aScreen;
    case 'rule':
      return fillWords(w.history.who.rule, { name: by.name });
    default:
      return w.history.who[by.who];
  }
}

/** `Closed by Home, by itself, 08:12`; a lock worked by hand says with what: `Locked with the key, 17:02`. */
export function accessEventText(e: AccessEvent, o: HomeViewOptions, when = homeSince(e.at, o)): string {
  const w = homeAccessWords(o.locale);
  const what = w.history.what[e.what];
  if (e.how) return fillWords(w.lastHow, { what, how: w.history.how[e.how], when });
  if (e.by) return fillWords(w.lastLine, { what, who: accessWho(e.by, w), when });
  return fillWords(w.lastPlain, { what, when });
}

export function accessWhyText(
  why: AccessWhy,
  o: HomeViewOptions,
  until: string | null = null,
  clock: AccessAnswer['clock'] = 'trusted',
): string {
  const w = homeAccessWords(o.locale).why;
  // Without a time to name, or without a clock to trust, only that it is a matter of waiting.
  if (why === 'locked_out' && (!until || clock !== 'trusted')) return w.lockedOutNow;
  if (why === 'waiting' && (!until || clock !== 'trusted')) return w.waitingNow;
  return fillWords(w[why], until ? { time: homeClock(until, o) } : {});
}

function iconOf(kind: AccessKind, state: AccessState): AccessIcon {
  if (kind !== 'lock') return kind;
  return state === 'unlocked' || state === 'unlocking' ? 'lockOpen' : 'lock';
}

function openOf(p: AccessPoint, state: AccessState): number | null {
  if (p.openPercent !== null && state !== 'unknown') return p.openPercent;
  switch (state) {
    case 'closed':
    case 'locked':
      return 0;
    case 'open':
    case 'unlocked':
      return 100;
    case 'unknown':
    case 'jammed':
      return null;
    default:
      return 50;
  }
}

function lineOf(
  p: AccessPoint,
  state: AccessState,
  answer: Pick<AccessAnswer, 'at' | 'clock'>,
  c: AccessContext,
): AccessLine | null {
  const w = homeAccessWords(c.locale);
  if (state === 'unknown' && p.state !== 'unknown')
    return { text: fillWords(w.line.old, { state: w.states[p.state] }), tone: 'plain' };
  if (p.problem) {
    // Nothing to hear is unknown, not broken.
    return { text: w.problem[p.problem], tone: p.problem === 'no_report' ? 'warn' : 'bad' };
  }
  if (p.moving) return { text: fillWords(w.line.asked, { who: accessWho(p.moving.by, w) }), tone: 'plain' };
  if (p.beam === 'blocked') return { text: w.line.beamBlocked, tone: 'warn' };
  if (p.beam === 'silent') return { text: w.line.beamSilent, tone: 'warn' };
  if (p.closesAt) {
    const left = Date.parse(p.closesAt) - Date.parse(answer.at) - c.elapsedMs;
    if (left > 0)
      return {
        text: fillWords(w.line.closesIn, { time: homeWorkflowDuration(left / 1000, c) }),
        tone: 'plain',
      };
  }
  const parts = [
    p.door ? w.door[p.door] : null,
    p.openPercent !== null && p.openPercent > 0 && p.openPercent < 100
      ? fillWords(w.openPercent, { percent: formatHomePercent(p.openPercent, c.locale) })
      : null,
    p.since && answer.clock === 'trusted' ? fillWords(w.since, { when: homeSince(p.since, c) }) : null,
  ].filter((x): x is string => x !== null);
  if (parts.length) return { text: parts.join(' · '), tone: p.door === 'open' ? 'warn' : 'plain' };
  return state === 'unknown' ? { text: w.why.unknown_state, tone: 'plain' } : null;
}

const holdLabel = (action: AccessAction, w: HomeAccessWords) =>
  action === 'unlock' ? w.act.holdUnlock : w.act.holdOpen;

/** The buttons of a door, the one to draw first in front. What is already so has no button at all. */
function buttonsOf(
  p: AccessPoint,
  offers: readonly AccessOffer[],
  answer: Pick<AccessAnswer, 'clock'>,
  c: AccessContext,
): AccessButtonView[] {
  const w = homeAccessWords(c.locale);
  const list = offers
    .filter((a) => a.blocked !== 'already')
    // After a press nobody heard back from, opening waits until Home has said how the door stands.
    .filter((a) => !(c.unsure && accessOpens(a.action)));
  const first = list.find((a) => a.blocked === null);
  // What only waits for the movement to end is noise beside a button that works now.
  const rest = list.filter((a) => a !== first && !(first && a.blocked === 'moving'));
  return [...(first ? [first] : []), ...rest].map((a) => {
    const opens = accessOpens(a.action);
    const hold = opens && !a.confirm && a.blocked === null;
    return {
      action: a.action,
      label: hold ? holdLabel(a.action, w) : w.act[a.action],
      spoken: fillWords(w.act.spoken, { action: w.act[a.action], name: p.name }),
      primary: a === first,
      opens,
      confirm: a.confirm,
      hold,
      why: a.blocked ? accessWhyText(a.blocked, c, null, answer.clock) : null,
    };
  });
}

export function accessCard(
  p: AccessPoint,
  answer: Pick<AccessAnswer, 'at' | 'clock'>,
  c: AccessContext,
): AccessCardView {
  const w = homeAccessWords(c.locale);
  const current = c.connected && c.elapsedMs <= ACCESS_STATE_OLD_MS;
  const state: AccessState = current ? p.state : 'unknown';
  const buttons = current ? buttonsOf(p, accessOffers(p, c.elapsedMs), answer, c) : [];
  const line = lineOf(p, state, answer, c);
  const tone: AccessTone =
    state === 'unknown'
      ? 'unknown'
      : p.problem && p.problem !== 'no_report'
        ? 'bad'
        : SAFE.has(state) && p.door !== 'open'
          ? 'calm'
          : 'open';
  const standing = !p.live ? w.line.rehearsal : !p.ready ? (c.owner ? w.line.testOwner : w.line.test) : null;
  const word = w.states[state];
  return {
    device: p.device,
    kind: p.kind,
    name: p.name,
    kindName: w.kinds[p.kind],
    room: p.roomName,
    state,
    word,
    tone,
    icon: iconOf(p.kind, state),
    line,
    open: openOf(p, state),
    moving: current && accessMoving(p),
    standing,
    buttons,
    // What the small line or the standing already says isn't said twice.
    whys: [...new Set(buttons.flatMap((b) => (b.why ? [b.why] : [])))].filter(
      (t) => t !== standing && t !== line?.text && t !== `${line?.text}.`,
    ),
    battery:
      p.battery === null
        ? null
        : fillWords(w.line.battery, { percent: formatHomePercent(p.battery, c.locale) }),
    beam:
      p.beam === 'blocked'
        ? { text: w.line.beamBlocked, tone: 'warn' }
        : p.beam === 'silent'
          ? { text: w.line.beamSilent, tone: 'warn' }
          : null,
    last: p.last ? accessEventText(p.last, c) : null,
    spoken: [p.name, word, line?.text].filter(Boolean).join(', '),
  };
}

/** Which points a card shows: all of them, one room's, or the ones picked, in the order picked. */
export function accessPick(
  points: readonly AccessPoint[],
  want: { devices?: readonly string[] | null; room?: string | null },
): AccessPoint[] {
  if (want.devices)
    return want.devices.flatMap((d) => {
      const p = points.find((x) => x.device === d);
      return p ? [p] : [];
    });
  if (want.room !== undefined && want.room !== null) return points.filter((p) => p.room === want.room);
  return [...points];
}

/* What came of a press ------------------------------------------------------------------------------------------ */

/** How the last press on a door ended, as far as this app knows. */
export type AccessResult =
  | { kind: 'no_report' | 'rehearsed' | 'uncertain' | 'lost' | 'not_sent' }
  | { kind: 'refused'; why: AccessWhy; until: string | null }
  | { kind: 'failed'; text: string };

export function accessResultLine(r: AccessResult, name: string, o: HomeViewOptions): AccessLine {
  const w = homeAccessWords(o.locale).line;
  switch (r.kind) {
    case 'no_report':
      return { text: w.noReport, tone: 'plain' };
    case 'rehearsed':
      return { text: w.rehearsed, tone: 'plain' };
    case 'uncertain':
      return { text: fillWords(w.uncertain, { name }), tone: 'warn' };
    case 'lost':
      return { text: fillWords(w.lost, { name }), tone: 'warn' };
    case 'not_sent':
      return { text: w.notSent, tone: 'warn' };
    case 'refused':
      return { text: accessWhyText(r.why, o, r.until), tone: 'warn' };
    case 'failed':
      return { text: r.text, tone: 'warn' };
  }
}

/* The confirmation --------------------------------------------------------------------------------------------- */

export interface AccessConfirmView {
  device: string;
  action: AccessAction;
  kind: AccessKind;
  title: string;
  /** “Now: Closed, since 08:12”. */
  rows: readonly (readonly [string, string])[];
  /** One line each, the way in first. */
  warnings: string[];
  confirm: string;
  /** The button's name for a screen reader: what, and which door. */
  spoken: string;
  cancel: string;
}

/**
 * What the person says yes to. `answer` null: Home asks nothing and this app does, for a press nobody could hold (a
 * keyboard, a screen reader). It says the same as Home would: that anyone can come in.
 */
export function accessConfirmView(
  p: AccessPoint,
  action: AccessAction,
  answer: AccessConfirm | null,
  o: HomeViewOptions,
): AccessConfirmView {
  const w = homeAccessWords(o.locale);
  const point = answer?.point ?? p;
  const warnings = answer ? answer.warnings : accessOpens(action) ? (['opens'] as const) : [];
  const since = point.since ? fillWords(w.since, { when: homeSince(point.since, o) }) : null;
  return {
    device: point.device,
    action,
    kind: point.kind,
    title: fillWords(w.confirm[action === 'stop' ? 'press' : action], { name: point.name }),
    rows: [[w.confirm.now, [w.states[point.state], since].filter(Boolean).join(' · ')]],
    warnings: ACCESS_WARNINGS.filter((x) => (warnings as readonly string[]).includes(x)).map(
      (x) => w.confirm[x],
    ),
    confirm: w.act[action],
    spoken: fillWords(w.act.spoken, { action: w.act[action], name: point.name }),
    cancel: w.act.cancel,
  };
}

/** Whether a confirmation still counts: Home's own time when it answered, plus what passed here since. */
export function accessConfirmHolds(answer: AccessConfirm, elapsedMs: number): boolean {
  return elapsedMs >= 0 && Date.parse(answer.at) + elapsedMs < Date.parse(answer.expires);
}

/* What happened ------------------------------------------------------------------------------------------------ */

export interface AccessHistoryRow {
  key: string;
  text: string;
  /** The day and time, and “from outside” where it was asked away. */
  when: string;
  why: string | null;
  tone: 'plain' | 'warn' | 'bad';
}

const BAD: ReadonlySet<AccessEvent['what']> = new Set(['jammed', 'did_not_open', 'did_not_close']);
const WARN: ReadonlySet<AccessEvent['what']> = new Set(['left_open', 'refused']);

export function accessHistoryView(events: readonly AccessEvent[], o: HomeViewOptions): AccessHistoryRow[] {
  const w = homeAccessWords(o.locale);
  return events.map((e, i) => {
    const day = homeSince(e.at, o);
    const time = homeClock(e.at, o);
    const what = w.history.what[e.what];
    const text = e.how
      ? `${what} ${w.history.how[e.how]}`
      : e.by
        ? fillWords(w.history.line, { what, who: accessWho(e.by, w) })
        : what;
    return {
      key: `${e.at}-${i}`,
      text,
      when: [day === time ? time : `${day} ${time}`, e.away ? w.history.away : null]
        .filter(Boolean)
        .join(' · '),
      // About whoever tried, not about the owner who reads it.
      why:
        e.why === 'no_right'
          ? w.history.noRight
          : e.why === 'right_ended'
            ? w.history.rightEnded
            : e.why
              ? accessWhyText(e.why, o)
              : null,
      tone: BAD.has(e.what) ? 'bad' : WARN.has(e.what) ? 'warn' : 'plain',
    };
  });
}

/** The doors that ask for a look on Home: left open and still so, or something went wrong. In no other case any. */
export function accessNeedsLook(points: readonly AccessPoint[]): string[] {
  return points
    .filter(
      (p) =>
        (p.last?.what === 'left_open' && !SAFE.has(p.state) && p.state !== 'unknown') ||
        (p.problem !== null && p.problem !== 'no_report'),
    )
    .map((p) => p.device);
}
