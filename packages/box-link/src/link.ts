/**
 * What Whombat Link lets a box do in each Link state, the same on Whombat and Whombat Home. Control is the authority:
 * it refuses what the box's state doesn't allow (`link_off`). A box checks the same rules first, so it doesn't ask for
 * what would only be refused, and sends nothing once the owner turned Link off. Who gets a push, who may turn remote
 * help on and what a backup holds stay with each box: these rules grant nothing, they only hold back.
 *
 * It imports nothing at run time, so Home copies it as it is.
 */
import type { PushKind } from '@whombat/control-contracts/device';

/**
 * Where a box stands with Link, as its manager (Whombat) or its own Link (Home) last heard it from control: the
 * protocol's `LinkState`. A box whose owner can't have Link at all counts as `off`.
 */
export type BoxLinkState = 'off' | 'starting' | 'on' | 'grace' | 'ended';

/**
 * Link features run on the box: starting, on or in its week of grace. The box keeps its relay connection and its own
 * address, and hands control the phones' push tokens (control may still turn one down while Link starts: the token
 * waits for the next try).
 */
export function linkActive(state: BoxLinkState): boolean {
  return state === 'starting' || state === 'on' || state === 'grace';
}

/**
 * Link runs: on, or in grace. Control's own gate for what Link pays for: ordinary pushes, remote help's switches and
 * heartbeat, new Link Backup copies and email that waits for the person.
 */
export function linkRuns(state: BoxLinkState): boolean {
  return state === 'on' || state === 'grace';
}

/**
 * Control knows the box: any state but `off`. Forgetting a phone's handle, `security` pushes, notices by email and
 * reading Link Backup copies still work after Link ended; safety never depends on paying. Once the owner turned Link
 * off the box sends nothing.
 */
export function controlKnowsBox(state: BoxLinkState): boolean {
  return state !== 'off';
}

/** Whether a push of `kind` may go through control now: a `security` one while control knows the box, others while Link runs. */
export function linkSendsPush(state: BoxLinkState, kind: PushKind): boolean {
  return kind === 'security' ? controlKnowsBox(state) : linkRuns(state);
}

/* Link Backup --------------------------------------------------------------------------------------------------- */

/**
 * What the box may do with its copies at Link Backup now:
 * - `write`: send new copies, remove older ones and switch Link Backup off;
 * - `read`: list and bring back what is there until it is deleted (Link Backup turned off or ended, or the box's own
 *   Link ended or still starts);
 * - `none`: nothing is kept for the box, or control doesn't know it.
 */
export type LinkBackupUse = 'write' | 'read' | 'none';

/**
 * Link Backup as the box's Link status carries it (control's `DeviceLinkBackup`, or the manager's copy with an RFC 3339
 * time): only whether it is on and whether its copies count down to their deletion matter here.
 */
export interface LinkBackupFacts {
  readonly on: boolean;
  /** Present: Link Backup or Link ended, the copies are read-only and deleted at this time. */
  readonly deleteAt?: number | string | null | undefined;
}

/**
 * What the box may do with Link Backup: writing needs the account's Link Backup on without a delete date and the box's
 * own Link running, since control refuses new copies from a box whose Link ended even while the account's continues.
 * The status the box keeps can be old, so its own Link state counts as well.
 */
export function linkBackupUse(
  state: BoxLinkState,
  backup: LinkBackupFacts | null | undefined,
): LinkBackupUse {
  if (!backup || !controlKnowsBox(state)) return 'none';
  const counting = backup.deleteAt !== undefined && backup.deleteAt !== null;
  if (!backup.on && !counting) return 'none';
  return backup.on && !counting && linkRuns(state) ? 'write' : 'read';
}
