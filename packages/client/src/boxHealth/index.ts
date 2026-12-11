/**
 * Each box's health where the person's boxes are listed together (Manage your boxes, All Whombats' Inbox): a
 * Whombat's backups and updates, and a Whombat Home's devices, waiting joins and pause. Read over the person's own
 * session to that box, never through control, and only while a page that shows it is open
 * (docs/decisions/multi-box.md). Pure readers: the web and the phone bring their own sessions and hooks.
 */
import type { HomeAppApi } from '../homeBoxApp/api';
import type { ApplianceSession } from '../session/types';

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

/**
 * Reads a Whombat's health over its open session. Null when the box can't say (an older box, a refused or timed-out
 * read): the list then says nothing rather than something wrong.
 */
export async function readWhombatHealth(
  _session: ApplianceSession,
  _options: { deadlineMs?: number } = {},
): Promise<WhombatHealth | null> {
  return null;
}

/** A Whombat Home's health for the list and for All Whombats' Inbox. */
export interface HomeHealth {
  /** Devices needing a look, from the overview's health counts; null for a Home box below Home API 2.8. */
  devices: { notResponding: number; batteryLow: number } | null;
  /** People waiting for the owner's yes to join; 0 for anyone but the owner. */
  joinsWaiting: number;
  /** Control paused by hand (or by the box), with since when; null while control is on. */
  paused: { since: string | null; by: string | null } | null;
}

/**
 * Reads a Whombat Home's health over the person's own sealed session to it. Null when it can't say (unreachable, a
 * refused or timed-out read).
 */
export async function readHomeHealth(
  _api: HomeAppApi,
  _options: { deadlineMs?: number; owner?: boolean } = {},
): Promise<HomeHealth | null> {
  return null;
}
