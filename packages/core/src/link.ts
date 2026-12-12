/**
 * What Whombat Link lets a box do in each Link state, the same on Whombat and Whombat Home. Control is the authority:
 * it refuses what the box's state doesn't allow (`link_off`). A box checks the same rules first, so it doesn't ask for
 * what would only be refused, and sends nothing once the owner turned Link off. Who gets a push, who may turn remote
 * help on and what a backup holds stay with each box: these rules grant nothing, they only hold back.
 *
 * Home uses these rules at startup. Keep this file free of imports, including the push transport and schemas.
 */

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

/* Phones' tokens ------------------------------------------------------------------------------------------------ */

/**
 * A phone's or browser's push token as a box keeps it: the protocol's `NativePushToken` (Whombat) or Home's
 * `HomePushToken`, the same flat shape the box hands control in `push.register`.
 */
export interface PushTokenLike {
  readonly platform: string;
  readonly token: string;
  readonly appId: string;
  readonly webPush?:
    | { readonly p256dh: string; readonly auth: string; readonly expirationTime: number | null }
    | undefined;
}

/** Whether two tokens are the same registration: control answers the same handle for the same token. */
export function samePushToken(a: PushTokenLike, b: PushTokenLike): boolean {
  if (a.platform !== b.platform || a.token !== b.token || a.appId !== b.appId) return false;
  if (!a.webPush && !b.webPush) return true;
  if (!a.webPush || !b.webPush) return false;
  return (
    a.webPush.p256dh === b.webPush.p256dh &&
    a.webPush.auth === b.webPush.auth &&
    a.webPush.expirationTime === b.webPush.expirationTime
  );
}

/**
 * What to do with the handle control answered for a token (`push.register`):
 * - `store`: the device still has that token and no handle: keep this one;
 * - `held`: it already has a handle for that token (two registrations at once): keep that one;
 * - `stale`: the device is gone (removed, revoked, its person removed) or gave another token meanwhile.
 * `unregister` is the handle that belongs to nobody now, for `push.unregister` while control knows the box: the new one
 * unless the device keeps that very handle (control answers the same handle for the same token).
 */
export type PushHandleSettlement =
  | { readonly kind: 'store'; readonly unregister: null }
  | { readonly kind: 'held'; readonly unregister: string | null }
  | { readonly kind: 'stale'; readonly unregister: string | null };

/**
 * Settles a registration against the device as the box has it now, read after control answered (in the same
 * transaction as the write, where the box has one): `current` null when the device is gone.
 */
export function settlePushHandle(
  current: { readonly token: PushTokenLike | null; readonly handle: string | null } | null,
  registered: PushTokenLike,
  handle: string,
): PushHandleSettlement {
  if (!current?.token || !samePushToken(current.token, registered)) {
    return { kind: 'stale', unregister: current?.handle === handle ? null : handle };
  }
  if (current.handle) return { kind: 'held', unregister: current.handle === handle ? null : handle };
  return { kind: 'store', unregister: null };
}
