/**
 * Each box's health where the person's boxes are listed together (Manage your boxes, All Whombats' Inbox): a
 * Whombat's backups and updates, and a Whombat Home's devices, waiting joins and pause. Read over the person's own
 * session to that box, never through control, and only while a page that shows it is open
 * (docs/decisions/multi-box.md). Pure readers: the web and the phone bring their own sessions and hooks.
 */
import type { HomeBoxSettings } from '@whombat/home-api';
import type { BackupOffsite, BackupState } from '@whombat/protocol/session';
import { type HomeAppApi, homeAppError } from '../homeBoxApp/api';
import { type ApplianceStatus, sessionOps } from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';

/** Default bound on how long a health read waits before giving up quietly. */
const DEFAULT_DEADLINE_MS = 8_000;

/** Update journal states after an attempt did not go through: nothing waits for the person to install. */
const NOT_WAITING_UPDATE_STATES: ReadonlySet<string> = new Set([
  'Failed',
  'RolledBack',
  'Quarantined',
  'ForwardRepairRequired',
]);

type TimedResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs one async read bounded by a wall-clock deadline; never throws and never leaves an unhandled rejection. */
async function withDeadline<T>(fn: () => Promise<T>, deadlineMs: number): Promise<TimedResult<T>> {
  if (deadlineMs <= 0) return { ok: false, error: new Error('timeout') };
  let work: Promise<T>;
  try {
    work = fn();
  } catch (error) {
    return { ok: false, error };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<TimedResult<T>>([
      work.then(
        (value): TimedResult<T> => ({ ok: true, value }),
        (error): TimedResult<T> => ({ ok: false, error }),
      ),
      new Promise<TimedResult<T>>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: new Error('timeout') }), deadlineMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

/** How a Whombat's backups are doing: on time, later than they should be, the last one failed, or none are set up. */
export type BackupHealth = 'ok' | 'late' | 'failing' | 'off';

/** A Whombat's health for the list: its backups and whether an update waits. */
export interface WhombatHealth {
  backup: {
    state: BackupHealth;
    /** When the newest good backup was made (ISO time), or null when there is none. */
    lastGoodAt: string | null;
    /** The copy away from home (Link Backup or another away place) failed or is held; false when there is none. */
    awayFailing: boolean;
  };
  update: {
    /** An update is ready and waits for the person (or for its update window). */
    waiting: boolean;
    /** The version that waits, when known. */
    version: string | null;
  };
}

function backupHealthState(state: BackupState): BackupHealth {
  switch (state) {
    case 'protected':
    case 'pending':
      return 'ok';
    case 'stale':
      return 'late';
    case 'failing':
      return 'failing';
    case 'unprotected':
      return 'off';
  }
}

/** True when the copy away from home is failing, read-only (Link Backup ended) or held by Link. */
function isAwayFailing(offsite: BackupOffsite | null | undefined): boolean {
  if (!offsite) return false;
  if (offsite.state === 'failing') return true;
  if (offsite.link?.readOnly === true) return true;
  if (offsite.link?.heldUntil != null) return true;
  return false;
}

/** True when a release is staged and waiting for the owner's yes or the owner's update hours (not a rollout hold). */
function updateHealth(update: ApplianceStatus['update']): WhombatHealth['update'] {
  if (!update || update.paused || NOT_WAITING_UPDATE_STATES.has(update.state)) {
    return { waiting: false, version: null };
  }
  const reason = update.waiting?.reason;
  const waitingForOwner = reason === 'owner';
  const waitingForWindow = reason === 'window' && update.waiting?.rollout !== true;
  if (!waitingForOwner && !waitingForWindow) {
    return { waiting: false, version: null };
  }
  return {
    waiting: true,
    version: update.candidate ?? null,
  };
}

/**
 * Reads a Whombat's health over its open session. Null when the box can't say (an older box, a refused or timed-out
 * read): the list then says nothing rather than something wrong.
 */
export async function readWhombatHealth(
  session: ApplianceSession,
  options: { deadlineMs?: number } = {},
): Promise<WhombatHealth | null> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const result = await withDeadline(() => sessionOps.applianceStatus(session, { deadlineMs }), deadlineMs);
  if (!result.ok) return null;
  const status = result.value;
  return {
    backup: {
      state: backupHealthState(status.backup.state),
      lastGoodAt: status.backup.lastSuccessAt,
      awayFailing: isAwayFailing(status.backup.offsite),
    },
    update: updateHealth(status.update),
  };
}

/** How a home's nightly backup is doing: one made in the last night or so, late, or none made yet. */
export type HomeBackupHealth = 'ok' | 'late' | 'none';

/**
 * A home's nightly backup counts as late once the newest one is more than two days old: a night missed and a whole
 * day of tries after it (the home backs up at about 03:10 and tries again every 15 minutes while one is due).
 */
export const HOME_BACKUP_LATE_MS = 48 * 3_600_000;

/** What a home says of itself to its owner: its nightly backup and whether its last update went back. */
export interface HomeBoxHealth {
  backup: {
    state: HomeBackupHealth;
    /** When the newest backup was made (ISO time), or null when there is none. */
    lastAt: string | null;
  };
  /** The last update didn't start well, and the home went back to the version before it. */
  updateWentBack: boolean;
}

/** A Whombat Home's health for the list and for All Whombats' Inbox. */
export interface HomeHealth {
  /** Devices needing a look, from the overview's health counts; null for a Home box below Home API 2.8. */
  devices: { notResponding: number; batteryLow: number } | null;
  /** People waiting for the owner's yes to join; 0 for anyone but the owner. */
  joinsWaiting: number;
  /** Control paused by hand (or by the box), with since when; null while control is on. */
  paused: { since: string | null; by: string | null } | null;
  /**
   * The home's backups and updates, for its owner only, as a Whombat's are for its owner; absent for anyone else, null
   * when the home didn't say.
   */
  box?: HomeBoxHealth | null;
}

/**
 * A home's backups and updates from what its `settings` say, as of `now`. The home's next backup time is never more
 * than a day ahead of its own clock, so a `next` already behind `now` means the home's clock is behind this app's (a
 * demo world's, or a home that lost its time): its backups are judged by its own clock then, never late by ours.
 */
export function homeBoxHealthOf(
  settings: Pick<HomeBoxSettings, 'backups' | 'updates'>,
  now: number = Date.now(),
): HomeBoxHealth {
  const last = settings.backups.last;
  const lastMs = last ? Date.parse(last.at) : Number.NaN;
  const nextMs = Date.parse(settings.backups.next);
  const asOf = Number.isFinite(nextMs) ? Math.min(now, nextMs) : now;
  const state: HomeBackupHealth = !last
    ? 'none'
    : Number.isFinite(lastMs) && asOf - lastMs > HOME_BACKUP_LATE_MS
      ? 'late'
      : 'ok';
  return {
    backup: { state, lastAt: last?.at ?? null },
    updateWentBack: settings.updates.state === 'went_back',
  };
}

/**
 * Reads a Whombat Home's health over the person's own sealed session to it. Null when it can't say (unreachable, a
 * refused or timed-out read). The owner's read also asks for the joins waiting and the home's own backups and updates
 * (`settings`), together; a home that doesn't say the latter keeps the rest.
 */
export async function readHomeHealth(
  api: HomeAppApi,
  options: { deadlineMs?: number; owner?: boolean; now?: () => number } = {},
): Promise<HomeHealth | null> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const deadlineAt = Date.now() + deadlineMs;

  const overview = await withDeadline(() => api.call('overview', {}), deadlineMs);
  if (!overview.ok) return null;

  const health = overview.value.health;
  const devices = health ? { notResponding: health.notResponding, batteryLow: health.batteryLow } : null;
  const pause = overview.value.pause;
  const paused = pause?.paused ? { since: pause.since ?? null, by: pause.by ?? null } : null;

  if (options.owner !== true) return { devices, joinsWaiting: 0, paused };

  const remaining = deadlineAt - Date.now();
  const [joins, settings] = await Promise.all([
    withDeadline(() => api.call('joins', {}), remaining),
    withDeadline(() => api.call('settings', {}), remaining),
  ]);
  let joinsWaiting = 0;
  if (!joins.ok) {
    const code = homeAppError(joins.error)?.code;
    // A non-owner refusal means this session cannot approve joins; keep the overview health with 0 joins.
    if (code !== 'not_allowed' && code !== 'only_owner') return null;
  } else {
    joinsWaiting = joins.value.joins.length;
  }
  // The backups and updates are a quiet extra: a refusal or no answer says nothing about them.
  const box = settings.ok ? homeBoxHealthOf(settings.value, options.now?.() ?? Date.now()) : null;
  return { devices, joinsWaiting, paused, box };
}
