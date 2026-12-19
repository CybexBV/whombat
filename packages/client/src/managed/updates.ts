/**
 * What the person is told about updates (AP-257, AP-258; updates.md UP-E4): This Whombat's UPDATES section —
 * an update waiting (for work to finish, a backup, the maintenance window, a hold, the owner's yes) and since when, one that failed and why (contracts' `describeUpdateFailure`) and that nothing changed, the last update and what it brought.
 * Pure and shared by the web and the phone. Plain, calm words; curly quotes and the middle dot as in the mocks.
 */

import { describeUpdateFailure } from '@whombat/control-contracts';
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type ApplianceUpdateCheckOutput,
  type ProtocolVersion,
  protocolAtLeast,
  UPDATE_CHECK_MINOR,
  UPDATE_WINDOW_MINOR,
  type UpdateWindowSetting,
} from '@whombat/protocol/session';
import { clientTranslator, EN } from '../i18n/catalog';
import type { ApplianceStatus } from '../session/managed-ops';
import { MANAGED_TEXT } from './status-copy';

/* Updates ------------------------------------------------------------------------------------------------- */

export type UpdateStatus = NonNullable<ApplianceStatus['update']>;
type Dot = 'ok' | 'warn' | 'bad' | 'mut';

export const UPDATE_TEXT = {
  forwardRepair: EN['update.forwardRepair'],
  forwardRepairMeta: EN['update.forwardRepairMeta'],
  stillOn: (release: string) => `Your Whombat is still on ${release}.`,
  nothingChanged: EN['update.nothingChanged'],
  updatedTo: (release: string, day: string) => `Updated to ${release} on ${day}`,
  waitingFor: {
    boundary: EN['update.waitingFor.boundary'],
    checkpoint: EN['update.waitingFor.checkpoint'],
    checkpointNoDestination: EN['update.waitingFor.checkpointNoDestination'],
    window: EN['update.waitingFor.window'],
    hold: EN['update.waitingFor.hold'],
    lock: EN['update.waitingFor.lock'],
    metadata: EN['update.waitingFor.metadata'],
    owner: EN['update.waitingFor.owner'],
  } as Record<string, string>,
  waitingGeneric: EN['update.waitingGeneric'],
  since: (when: string) => `Waiting since ${when}`,
  blocker: (count: number, kind: string) => {
    const names: Record<string, [string, string]> = {
      run: ['run', 'runs'],
      turn: ['agent turn', 'agent turns'],
      task: ['task', 'tasks'],
      upload: ['upload', 'uploads'],
      export: ['export', 'exports'],
      backup: ['backup', 'backups'],
      session: ['session', 'sessions'],
    };
    const [one, many] = names[kind] ?? [kind.replace(/_/g, ' '), kind.replace(/_/g, ' ')];
    return `${count} ${count === 1 ? one : many} in progress`;
  },
  setUpBackups: EN['update.setUpBackups'],
  breakingWait: EN['update.breakingWait'],
  /* Ask before updating (Whombat ask-before-updating.md ABU-01, ABU-03). */
  install: EN['update.install'],
  failed: EN['update.failed'],
  installing: EN['update.installing'],
  ask: EN['update.ask'],
  askOn: EN['update.askOn'],
  askOff: EN['update.askOff'],
  askSwitched: (on: boolean) =>
    on ? 'Updates now wait for your yes.' : 'Updates install by themselves again.',
  paused: EN['update.paused'],
  /* Check for updates (Whombat check-for-updates.md). */
  check: EN['update.check'],
  checking: EN['update.checking'],
  checked: {
    found: EN['update.checked.found'],
    foundAsk: EN['update.checked.foundAsk'],
    upToDate: EN['update.checked.upToDate'],
    nothingNewer: EN['update.checked.nothingNewer'],
    refused: EN['update.checked.refused'],
  },
  /* When to update (Whombat update-window.md). */
  installsAt: {
    today: (time: string) => `It installs today at ${time}.`,
    tonight: (time: string) => `It installs tonight at ${time}.`,
    tomorrow: (time: string) => `It installs tomorrow at ${time}.`,
    day: (day: string, time: string) => `It installs on ${day} at ${time}.`,
  },
  window: EN['update.window'],
  windowLabel: EN['update.windowLabel'],
  windowAnyTime: EN['update.windowAnyTime'],
  windowHours: EN['update.windowHours'],
  windowAnyTimeMeta: EN['update.windowAnyTimeMeta'],
  windowHoursMeta: EN['update.windowHoursMeta'],
  windowBetween: (start: string, end: string) => `Between ${start} and ${end}`,
  windowStart: EN['update.windowStart'],
  windowEnd: EN['update.windowEnd'],
  windowZone: (zone: string) => `${zone} time`,
  windowSameHour: EN['update.windowSameHour'],
  windowSaved: (w: Pick<UpdateWindowSetting, 'anyTime' | 'start' | 'end'>) =>
    w.anyTime ? EN['update.windowSavedAnyTime'] : `Updates now install between ${w.start} and ${w.end}.`,
} as const;

function hasUpdateBlockerKey(key: string): key is Extract<keyof typeof EN, `update.blockers.${string}`> {
  return Object.hasOwn(EN, key);
}

export function updateText(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return UPDATE_TEXT;
  return {
    forwardRepair: tr.t('update.forwardRepair'),
    forwardRepairMeta: tr.t('update.forwardRepairMeta'),
    stillOn: (release: string) => tr.t('update.stillOn', { release }),
    nothingChanged: tr.t('update.nothingChanged'),
    updatedTo: (release: string, day: string) => tr.t('update.updatedTo', { release, day }),
    waitingFor: {
      boundary: tr.t('update.waitingFor.boundary'),
      checkpoint: tr.t('update.waitingFor.checkpoint'),
      checkpointNoDestination: tr.t('update.waitingFor.checkpointNoDestination'),
      window: tr.t('update.waitingFor.window'),
      hold: tr.t('update.waitingFor.hold'),
      lock: tr.t('update.waitingFor.lock'),
      metadata: tr.t('update.waitingFor.metadata'),
      owner: tr.t('update.waitingFor.owner'),
    },
    waitingGeneric: tr.t('update.waitingGeneric'),
    since: (when: string) => tr.t('update.since', { when }),
    blocker: (count: number, kind: string) => {
      const key = `update.blockers.${kind}`;
      return hasUpdateBlockerKey(key)
        ? tr.tp(key, count)
        : tr.t('update.blocker', { count, name: kind.replace(/_/g, ' ') });
    },
    setUpBackups: tr.t('update.setUpBackups'),
    breakingWait: tr.t('update.breakingWait'),
    install: tr.t('update.install'),
    failed: tr.t('update.failed'),
    installing: tr.t('update.installing'),
    ask: tr.t('update.ask'),
    askOn: tr.t('update.askOn'),
    askOff: tr.t('update.askOff'),
    askSwitched: (on: boolean) => tr.t(on ? 'update.askEnabled' : 'update.askDisabled'),
    paused: tr.t('update.paused'),
    check: tr.t('update.check'),
    checking: tr.t('update.checking'),
    checked: {
      found: tr.t('update.checked.found'),
      foundAsk: tr.t('update.checked.foundAsk'),
      upToDate: tr.t('update.checked.upToDate'),
      nothingNewer: tr.t('update.checked.nothingNewer'),
      refused: tr.t('update.checked.refused'),
    },
    installsAt: {
      today: (time: string) => tr.t('update.installsAt.today', { time }),
      tonight: (time: string) => tr.t('update.installsAt.tonight', { time }),
      tomorrow: (time: string) => tr.t('update.installsAt.tomorrow', { time }),
      day: (day: string, time: string) => tr.t('update.installsAt.day', { day, time }),
    },
    window: tr.t('update.window'),
    windowLabel: tr.t('update.windowLabel'),
    windowAnyTime: tr.t('update.windowAnyTime'),
    windowHours: tr.t('update.windowHours'),
    windowAnyTimeMeta: tr.t('update.windowAnyTimeMeta'),
    windowHoursMeta: tr.t('update.windowHoursMeta'),
    windowBetween: (start: string, end: string) => tr.t('update.windowBetween', { start, end }),
    windowStart: tr.t('update.windowStart'),
    windowEnd: tr.t('update.windowEnd'),
    windowZone: (zone: string) => tr.t('update.windowZone', { zone }),
    windowSameHour: tr.t('update.windowSameHour'),
    windowSaved: (w: Pick<UpdateWindowSetting, 'anyTime' | 'start' | 'end'>) =>
      w.anyTime
        ? tr.t('update.windowSavedAnyTime')
        : tr.t('update.windowSavedHours', { start: w.start, end: w.end }),
  };
}

/** Whether this Whombat checks for updates when asked (`appliance.update.check`; an older one looks only each hour). */
export function hasUpdateCheck(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, UPDATE_CHECK_MINOR);
}

/**
 * “It installs tonight at 03:00.”: when an update waiting for a window installs, on the clock of `timeZone` (the
 * Whombat's, so it reads like the hours chosen). Tonight is this evening, or the small hours after it.
 */
export function installsAtText(
  until: string,
  options: { now?: Date; timeZone?: string; locale?: string | null } = {},
): string {
  const words = updateText(options.locale);
  const now = options.now ?? new Date();
  const at = new Date(until);
  const zone = options.timeZone ? { timeZone: options.timeZone } : {};
  const parts = (d: Date) => {
    const p = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      ...zone,
    }).formatToParts(d);
    const n = (type: string) => Number(p.find((x) => x.type === type)?.value ?? 0);
    return { day: Date.UTC(n('year'), n('month') - 1, n('day')) / 86_400_000, hour: n('hour') };
  };
  const time = new Intl.DateTimeFormat(formatLocaleOf(options.locale), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...zone,
  }).format(at);
  const a = parts(at);
  const n = parts(now);
  const days = a.day - n.day;
  if ((days === 0 && a.hour >= 18) || (days === 1 && a.hour < 6 && n.hour >= 12))
    return words.installsAt.tonight(time);
  if (days === 0) return words.installsAt.today(time);
  if (days === 1) return words.installsAt.tomorrow(time);
  const day = new Intl.DateTimeFormat(formatLocaleOf(options.locale), {
    day: 'numeric',
    month: 'long',
    ...zone,
  }).format(at);
  return words.installsAt.day(day, time);
}

/** Whether this Whombat keeps hours for updates (`appliance.update.window`; minor 23 and a manager that keeps them). */
export function hasUpdateWindow(
  protocol: ProtocolVersion | null | undefined,
  status: Pick<ApplianceStatus, 'update'> | null | undefined,
): boolean {
  return protocolAtLeast(protocol, UPDATE_WINDOW_MINOR) && status?.update?.window !== undefined;
}

/** The hours a window can start or end at: 00:00 to 23:00. */
export const UPDATE_WINDOW_HOURS: readonly string[] = Array.from(
  { length: 24 },
  (_, h) => `${String(h).padStart(2, '0')}:00`,
);

/** What someone who turns hours on for the first time is offered: the quiet of the night. */
export const UPDATE_WINDOW_SUGGESTED = { start: '03:00', end: '06:00' } as const;

/** The city of a time zone, as people say it: `America/New_York` → “New York”. */
function zoneName(timeZone: string): string {
  return (timeZone.split('/').pop() ?? timeZone).replace(/_/g, ' ');
}

/**
 * “When to update” (update-window.md): null where the box can't keep hours. `value` is what it is set to (“Any time”,
 * “Between 03:00 and 06:00”); `zone` names the Whombat's time zone only when it isn't the device's.
 */
export function updateWindowView(
  status: Pick<ApplianceStatus, 'update'>,
  protocol: ProtocolVersion | null | undefined,
  options: { deviceTimeZone?: string; locale?: string | null } = {},
): {
  anyTime: boolean;
  start: string;
  end: string;
  title: string;
  value: string;
  meta: string;
  zone: string | null;
} | null {
  const w = status.update?.window;
  if (!w || !hasUpdateWindow(protocol, status)) return null;
  const words = updateText(options.locale);
  const device = options.deviceTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start = w.start === w.end ? UPDATE_WINDOW_SUGGESTED.start : w.start;
  const end = w.start === w.end ? UPDATE_WINDOW_SUGGESTED.end : w.end;
  return {
    anyTime: w.anyTime,
    start,
    end,
    title: words.window,
    value: w.anyTime ? words.windowAnyTime : words.windowBetween(start, end),
    meta: w.anyTime ? words.windowAnyTimeMeta : words.windowHoursMeta,
    zone: sameZone(w.timeZone, device) ? null : words.windowZone(zoneName(w.timeZone)),
  };
}

/** Whether two time zone names keep the same clock now (`UTC` and `Etc/UTC` do). */
function sameZone(a: string, b: string, now: Date = new Date()): boolean {
  if (a === b) return true;
  try {
    const f = (timeZone: string) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
      }).format(now);
    return f(a) === f(b);
  } catch {
    return false;
  }
}

/** What the person is told after “Check for updates”: a version found waits for their yes where they asked for that. */
export function updateCheckNotice(
  outcome: ApplianceUpdateCheckOutput['outcome'],
  askFirst: boolean | undefined,
  locale?: string | null,
): string {
  const words = updateText(locale);
  if (outcome === 'found') return askFirst ? words.checked.foundAsk : words.checked.found;
  return words.checked[outcome];
}

/** States in which an update is on its way (the status is asked again every few seconds). */
const MOVING: ReadonlySet<string> = new Set([
  'Assigned',
  'Downloading',
  'Verified',
  'Staged',
  'Activating',
  'Verifying',
]);
/** States after an attempt that didn't go through. */
const NOT_THROUGH: ReadonlySet<string> = new Set(['Failed', 'RolledBack', 'Quarantined']);

/** How often This Whombat asks again: while an update moves, every 5 s; while one waits, every 15 s; else not. */
export function updatePollMs(update: UpdateStatus | null | undefined): number | null {
  if (!update) return null;
  if (update.paused && update.state !== 'Activating' && update.state !== 'Verifying') return null;
  if (MOVING.has(update.state)) return 5_000;
  if (update.state === 'WaitingForSafeBoundary' || update.waiting) return 15_000;
  return null;
}

/* Update progress ---------------------------------------------------------------------------------------- */

/** The steps an update goes through, as the person sees them under its progress. */
export const UPDATE_STEPS = ['download', 'prepare', 'install', 'check'] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];

/** Waits that end by themselves in a little while: the update still counts as on its way. */
const SHORT_WAITS: ReadonlySet<string> = new Set(['boundary', 'lock']);

/**
 * The step an update is at, from the manager's journal state, or null when none is on its way: also while it waits for
 * something that can take long (the owner's yes, their hours, a backup, a hold), which the update rows say instead.
 */
export function updateStep(update: UpdateStatus | null | undefined): UpdateStep | null {
  if (!update) return null;
  const late = update.state === 'Activating' || update.state === 'Verifying';
  if (update.paused && !late) return null;
  if (update.waiting && !SHORT_WAITS.has(update.waiting.reason) && !late) return null;
  switch (update.state) {
    case 'Assigned':
    case 'Downloading':
      return 'download';
    case 'Verified':
    case 'Staged':
    case 'WaitingForSafeBoundary':
      return 'prepare';
    case 'Activating':
      return 'install';
    case 'Verifying':
      return 'check';
    default:
      return null;
  }
}

/**
 * An update the screen follows: its step, `restart` while the box is away during the install (an update restarts it),
 * then `done` once it runs the release it followed.
 */
export interface UpdateFollow {
  release: string;
  step: UpdateStep | 'restart' | 'done';
}

/**
 * The next state of the update a screen follows, from the box's latest status and whether its session is open now.
 * Starts when an update is on its way; ends (null) when it failed, stopped to wait for something long, or ended
 * without the release it followed: the update rows say why. `done` stays for as long as the screen is open.
 */
export function followUpdate(
  prev: UpdateFollow | null,
  update: UpdateStatus | null | undefined,
  reachable: boolean,
): UpdateFollow | null {
  if (prev?.step === 'done') return prev;
  if (!reachable) {
    // Away while installing or checking: the restart. Away before that: a blip, nothing to say about it.
    if (prev && (prev.step === 'install' || prev.step === 'check' || prev.step === 'restart'))
      return prev.step === 'restart' ? prev : { ...prev, step: 'restart' };
    return prev;
  }
  if (!update) return prev;
  const step = updateStep(update);
  if (step) {
    const release = update.candidate ?? prev?.release ?? null;
    if (!release) return prev;
    // Back after the restart, the status from before it (still installing) may come in once more: not a step back.
    if (prev?.release === release && prev.step === 'restart' && step === 'install') return prev;
    return prev?.release === release && prev.step === step ? prev : { release, step };
  }
  if (!prev) return null;
  // A failed update, and one that installed but can't go back to the release before it: the update rows say what
  // happened and what to do, so the progress makes way for them.
  if (NOT_THROUGH.has(update.state) || update.state === 'ForwardRepairRequired') return null;
  if (
    update.state === 'Healthy' &&
    (update.current === prev.release || update.lastUpdate?.release === prev.release)
  )
    return { release: prev.release, step: 'done' };
  // Back from the restart but the box hasn't said it runs the new release yet: still restarting.
  if (prev.step === 'restart' && update.state !== 'Healthy') return prev;
  return null;
}

/** How often a screen asks after the owner started an update (Check found one, Install) until it shows it moving. */
export const UPDATE_EXPECT_POLL_MS = 3_000;
/** How long a screen keeps asking for an update the owner started that hasn't shown up yet. */
export const UPDATE_EXPECT_MS = 60_000;

/** What the progress card says for each step, the stepper's labels and how it is read out. */
export interface UpdateProgressView {
  title: string;
  meta: string;
  /** The stepper's dots: done, at, or still to come. */
  steps: { label: string; state: 'done' | 'at' | 'todo' }[];
  /** “Step 2 of 4”, for screen readers; empty once done. */
  stepLabel: string;
  done: boolean;
}

export function updateProgressView(follow: UpdateFollow, locale?: string | null): UpdateProgressView {
  const tr = clientTranslator(locale);
  const at =
    follow.step === 'done'
      ? UPDATE_STEPS.length
      : follow.step === 'restart'
        ? UPDATE_STEPS.indexOf('install')
        : UPDATE_STEPS.indexOf(follow.step);
  const key = follow.step;
  return {
    title: tr.t(`update.progress.${key}.title`),
    meta: tr.t(`update.progress.${key}.meta`),
    steps: UPDATE_STEPS.map((s, i) => ({
      label: tr.t(`update.progress.step.${s}`),
      state: i < at ? 'done' : i === at ? 'at' : 'todo',
    })),
    stepLabel:
      follow.step === 'done'
        ? ''
        : tr.t('update.progress.stepOf', { n: String(at + 1), total: String(UPDATE_STEPS.length) }),
    done: follow.step === 'done',
  };
}

/** “14:02” today, else “27 September”, in the device's time zone. */
export function sinceText(
  iso: string,
  now: Date = new Date(),
  timeZone?: string,
  locale?: string | null,
): string {
  const at = new Date(iso);
  const day = (d: Date) =>
    new Intl.DateTimeFormat(formatLocaleOf(locale), {
      day: 'numeric',
      month: 'long',
      ...(timeZone && { timeZone }),
    }).format(d);
  if (day(at) === day(now))
    return new Intl.DateTimeFormat(formatLocaleOf(locale), {
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone && { timeZone }),
    }).format(at);
  return day(at);
}

/** “29 September 2026”. */
function dayText(iso: string, timeZone?: string, locale?: string | null): string {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(timeZone && { timeZone }),
  }).format(new Date(iso));
}

export interface UpdateRow {
  dot?: Dot;
  title: string;
  meta?: string;
  /**
   * The step that unblocks it: set up a backup destination, or Update now for `release` (the owner's yes, or installing
   * it outside the hours they chose).
   */
  action?: 'backup' | 'install';
  /** The release Update now approves. */
  release?: string;
  /** The last update's row: control's summary of what it brought goes in its meta (`summaryOf`). */
  lastUpdate?: true;
}

export interface UpdateView {
  rows: UpdateRow[];
  /** The release whose summary to show under “Updated to …” (control's `releases/:release/summary`). */
  summaryOf: string | null;
  pollMs: number | null;
}

/**
 * This Whombat's UPDATES section from `appliance.status` (`update`, and `backup` for what a missing destination
 * blocks). Runtimes before contracts 0.22 have no `waiting`, `failureDetail` or `lastUpdate`: the section then reads
 * as it did (state, version, `deferredReason`).
 */
export function updateView(
  status: Pick<ApplianceStatus, 'update' | 'backup'>,
  options: { now?: Date; timeZone?: string; locale?: string | null } = {},
): UpdateView {
  const u = status.update;
  const rows: UpdateRow[] = [];
  const noDestination = status.backup.state === 'unprotected';
  if (!u) return { rows, summaryOf: null, pollMs: null };
  const words = updateText(options.locale);
  const tr = clientTranslator(options.locale);
  const versionText = (release: string) => tr.t('managed.status.version', { v: release });
  const stateText = (state: string) => {
    const key = `managed.status.update.${state}` as Extract<
      keyof typeof EN,
      `managed.status.update.${string}`
    >;
    return Object.hasOwn(EN, key) ? tr.t(key) : state;
  };
  const waitingFor: Readonly<Record<string, string>> = words.waitingFor;
  const now = options.now ?? new Date();
  const version = versionText(u.current);

  if (u.state === 'ForwardRepairRequired') {
    rows.push({
      dot: 'warn',
      title: words.forwardRepair,
      meta: [
        version,
        u.failureDetail ? describeUpdateFailure(u.failureDetail) : words.forwardRepairMeta,
      ].join(' · '),
    });
    if (u.paused) rows.push({ dot: 'mut', title: words.paused });
  } else if (NOT_THROUGH.has(u.state)) {
    const why = u.failureDetail ? describeUpdateFailure(u.failureDetail) : null;
    const settled = why && /Nothing was changed\.|went back to the release it ran before\./.test(why);
    rows.push({
      dot: 'bad',
      title: stateText(u.state),
      meta: [why, words.stillOn(u.current), settled ? null : words.nothingChanged].filter(Boolean).join(' '),
    });
    if (u.paused) rows.push({ dot: 'mut', title: words.paused });
  } else if (u.paused && u.state !== 'Activating' && u.state !== 'Verifying') {
    // A paused channel stops offering and holding back updates before activation without changing anything else.
    rows.push({
      dot: 'mut',
      title: words.paused,
      meta: version,
    });
  } else {
    const waiting = u.waiting ?? null;
    const reason =
      waiting?.reason === 'checkpoint' &&
      (noDestination || waiting.blockers.some((b) => b.kind === 'no_destination'))
        ? words.waitingFor.checkpointNoDestination
        : waiting
          ? (waitingFor[waiting.reason] ?? words.waitingGeneric)
          : null;
    const blockers = (waiting?.blockers ?? [])
      .filter((b) => b.count > 0 && b.kind !== 'no_destination')
      .map((b) => words.blocker(b.count, b.kind));
    // Waiting for the owner's yes is the update being ready, whatever step the manager is at.
    const forOwner = waiting?.reason === 'owner' && u.candidate ? u.candidate : null;
    // Waiting for the owner's hours: it says when it installs, and Update now installs it sooner. Not for the
    // rollout's start, which Update now can't skip.
    const forWindow =
      waiting?.reason === 'window' && !waiting.rollout && u.window && u.candidate ? u.candidate : null;
    rows.push({
      dot: u.state === 'Healthy' && !waiting ? 'ok' : waiting ? 'warn' : 'mut',
      title: stateText(forOwner ? 'Staged' : u.state),
      meta: [version, !waiting && u.deferredReason ? (MANAGED_TEXT.deferred[u.deferredReason] ?? null) : null]
        .filter(Boolean)
        .join(' · '),
    });
    if (waiting && reason)
      rows.push({
        dot: 'warn',
        title: waiting.until
          ? installsAtText(waiting.until, {
              now,
              ...(u.window
                ? { timeZone: u.window.timeZone }
                : options.timeZone
                  ? { timeZone: options.timeZone }
                  : {}),
              locale: options.locale,
            })
          : reason,
        meta: [
          ...(forOwner ? [versionText(forOwner)] : []),
          ...(forWindow ? [versionText(forWindow)] : []),
          ...blockers,
          words.since(sinceText(waiting.since, now, options.timeZone, options.locale)),
        ].join(' · '),
        ...(waiting.reason === 'checkpoint' && noDestination ? { action: 'backup' as const } : {}),
        ...(forOwner ? { action: 'install' as const, release: forOwner } : {}),
        ...(forWindow ? { action: 'install' as const, release: forWindow } : {}),
      });
  }

  // What it brought is control's to say (`releaseSummary`): the screen puts it under this row.
  if (u.lastUpdate && u.state !== 'ForwardRepairRequired')
    rows.push({
      dot: 'ok',
      title: words.updatedTo(
        u.lastUpdate.release,
        dayText(u.lastUpdate.at, options.timeZone, options.locale),
      ),
      lastUpdate: true,
    });

  return {
    rows,
    summaryOf: u.lastUpdate?.release ?? null,
    pollMs: updatePollMs(u),
  };
}

/**
 * Whether an update waits for the owner's yes (“Ask before updating” is on and a release is ready), the release it
 * would install, else null: the account menu's and the phone's Settings line say “Update ready” then.
 */
export function updateReady(status: Pick<ApplianceStatus, 'update'> | null | undefined): string | null {
  const u = status?.update;
  if (!u || u.paused) return null;
  return u.waiting?.reason === 'owner' && u.candidate ? u.candidate : null;
}

/** The short words for whether this Whombat is up to date, beside its version. */
export const UPDATE_STATE_WORDS = {
  upToDate: EN['update.state.upToDate'],
  ready: EN['update.state.ready'],
} as const;

export function updateStateWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return UPDATE_STATE_WORDS;
  return {
    upToDate: tr.t('update.state.upToDate'),
    ready: tr.t('update.state.ready'),
  };
}

/** The “Ask before updating” switch (ABU-01): null where the box's manager can't hold updates for the owner. */
export function askFirstView(
  status: Pick<ApplianceStatus, 'update'>,
  locale?: string | null,
): { on: boolean; title: string; meta: string } | null {
  const on = status.update?.askFirst;
  if (on === undefined) return null;
  const words = updateText(locale);
  return { on, title: words.ask, meta: on ? words.askOn : words.askOff };
}

/** Until a backup destination exists: what that blocks (This Whombat, BACKUPS). */
export function backupBlocksText(
  status: Pick<ApplianceStatus, 'backup'>,
  locale?: string | null,
): string | null {
  return status.backup.state === 'unprotected' ? updateText(locale).breakingWait : null;
}

/* What's new ---------------------------------------------------------------------------------------------- */

/**
 * The web app's “What’s new” page: `docs/changelog.md` in plain words, served by the app itself. On the hosted app it
 * opens without signing in, so the phone opens it in the browser.
 */
import { WHATS_NEW_PATH } from './links';

export { WHATS_NEW_PATH };

export const WHATS_NEW_TEXT = {
  link: EN['whatsNew.link'],
  linkMeta: EN['whatsNew.linkMeta'],
  open: EN['whatsNew.open'],
  notice: EN['whatsNew.notice'],
  see: EN['whatsNew.see'],
  dismiss: EN['whatsNew.dismiss'],
} as const;

export function whatsNewText(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return WHATS_NEW_TEXT;
  return {
    link: tr.t('whatsNew.link'),
    linkMeta: tr.t('whatsNew.linkMeta'),
    open: tr.t('whatsNew.open'),
    notice: tr.t('whatsNew.notice'),
    see: tr.t('whatsNew.see'),
    dismiss: tr.t('whatsNew.dismiss'),
  };
}

/**
 * What a device remembers before this Whombat's first update: it has looked, and there was no update yet. The first
 * update after it then gets the notice, as any later one does.
 */
export const WHATS_NEW_NO_UPDATE = 'none';

/** The release the last update installed, null when there is none to tell about (none yet, or one that went wrong). */
export function lastUpdatedRelease(
  status: Pick<ApplianceStatus, 'update'> | null | undefined,
): string | null {
  const u = status?.update;
  if (!u?.lastUpdate || u.state === 'ForwardRepairRequired') return null;
  return u.lastUpdate.release;
}

/**
 * What a device keeps as seen: the release and when it was installed (null before the first update), and `told: false`
 * while the notice for it was kept but not shown yet (the phone keeps it before it shows, and may be closed between).
 */
interface SeenRelease {
  release: string;
  at: string | null;
  told?: false;
}

/** What is kept, read back; a bare release (kept without its time) still counts, as told. */
function readSeenRelease(seen: string): SeenRelease {
  try {
    const v = JSON.parse(seen) as Partial<SeenRelease> | null;
    if (v && typeof v.release === 'string')
      return {
        release: v.release,
        at: typeof v.at === 'string' ? v.at : null,
        ...(v.told === false && { told: false as const }),
      };
  } catch {
    // A bare release.
  }
  return { release: seen, at: null };
}

/** What to keep once the notice for `release` has shown, or null when what is kept says nothing is waiting for it. */
export function whatsNewTold(seen: string | null, release: string): string | null {
  if (seen === null) return null;
  const kept = readSeenRelease(seen);
  if (kept.release !== release || kept.told !== false) return null;
  return JSON.stringify({ release: kept.release, at: kept.at } satisfies SeenRelease);
}

/**
 * The one-time “Whombat updated · See what’s new” notice, from the Whombat's status and what this device saw last
 * (`seen`, as `value` was kept; null when it never looked): `show` once the last update is another release installed
 * after the one seen; `remember` (quietly keep `value`) the first time a device looks, since it has nothing to compare
 * with; else `none`, also for an answer older than what is kept (a page that hasn't asked again yet), so nothing goes
 * back to an older release. Each app keeps `value` as soon as it shows the notice, so it shows once even when nobody
 * taps it; one that keeps the release before it shows keeps `untold`, then `whatsNewTold`'s value once it showed.
 */
export function whatsNewNotice(
  status: Pick<ApplianceStatus, 'update'> | null | undefined,
  seen: string | null,
): { action: 'show' | 'remember' | 'none'; release: string; value: string; untold: string } {
  const release = lastUpdatedRelease(status) ?? WHATS_NEW_NO_UPDATE;
  const at = release === WHATS_NEW_NO_UPDATE ? null : (status?.update?.lastUpdate?.at ?? null);
  const value = JSON.stringify({ release, at } satisfies SeenRelease);
  const untold = JSON.stringify({ release, at, told: false } satisfies SeenRelease);
  // A status without update facts (an unmanaged box, or none read yet) says nothing either way.
  if (!status?.update) return { action: 'none', release, value, untold };
  if (seen === null) {
    // While a repair is needed there is nothing to tell, but the last update is still the one to compare with later:
    // remembered as `none`, the repair starting would bring back the notice for that old release.
    const last = status.update.lastUpdate;
    if (release === WHATS_NEW_NO_UPDATE && last) {
      const known = { release: last.release, at: last.at ?? null } satisfies SeenRelease;
      return { action: 'remember', release: known.release, value: JSON.stringify(known), untold };
    }
    return { action: 'remember', release, value, untold };
  }
  const kept = readSeenRelease(seen);
  if (release === WHATS_NEW_NO_UPDATE) return { action: 'none', release, value, untold };
  // Kept before it could be shown: it still shows, until it is marked told.
  if (release === kept.release)
    return { action: kept.told === false ? 'show' : 'none', release, value, untold };
  if (kept.at && at && Date.parse(at) <= Date.parse(kept.at))
    return { action: 'none', release, value, untold };
  return { action: 'show', release, value, untold };
}

/** How long after the box's session opens again a status without update facts is asked for again. */
export const WHATS_NEW_BACK_MS = 60_000;

/**
 * How often the notice asks for the status again: every 5 s while an update is being installed (its last update
 * changes once it is done, after the box is back), as About does, through its last checks even while updates are
 * paused; and for a short while after the box is back (`justBack`) while it hasn't said how its updates stand yet or
 * a read failed (`failed`). Never while an update waits (for the owner's yes, a backup, the maintenance window: that can take days).
 */
export function whatsNewPollMs(
  status: Pick<ApplianceStatus, 'update'> | null | undefined,
  { justBack = false, failed = false }: { justBack?: boolean; failed?: boolean } = {},
): number | false {
  // A read that failed just after the box is back (it may still be starting): ask again soon.
  if (justBack && failed) return 5_000;
  if (!status) return false;
  const u = status.update;
  if (!u) return justBack ? 5_000 : false;
  if (u.waiting) return false;
  if (u.paused && u.state !== 'Activating' && u.state !== 'Verifying') return false;
  return MOVING.has(u.state) ? 5_000 : false;
}

/**
 * The notice's `refetchInterval` for a status query: `whatsNewPollMs` with the box just back (`backAt`, when the
 * session last opened again) and whether the last read failed.
 */
export function whatsNewRefetchInterval(
  backAt: () => number,
  now: () => number = Date.now,
): (query: { state: { data?: Pick<ApplianceStatus, 'update'> | null; status: string } }) => number | false {
  return (query) =>
    whatsNewPollMs(query.state.data, {
      justBack: now() - backAt() < WHATS_NEW_BACK_MS,
      failed: query.state.status === 'error',
    });
}

/** What `onSessionReopen` needs of the box's session. */
interface SessionStates {
  state(): { status: string };
  onState(listener: (state: { status: string }) => void): () => void;
}

/**
 * Runs `run` each time the box's session opens again after a drop (an update restarts the box), never for the session
 * already open. Returns the way to stop.
 */
export function onSessionReopen(session: SessionStates, run: () => void): () => void {
  let wasOpen = session.state().status === 'open';
  return session.onState((s) => {
    const open = s.status === 'open';
    if (open && !wasOpen) run();
    wasOpen = open;
  });
}

/** Where a device keeps what it saw, one per Whombat (letters a phone's secure store takes). */
export function whatsNewSeenKey(whombat: string): string {
  return `whombat.whatsNew.seen.${whombat.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}
