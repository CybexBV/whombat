/**
 * What the phone drops of a Whombat as it leaves it. Switching to another Whombat drops only the one being left: its
 * cached reads, its live activities and any share waiting to be sent. The other Whombats' saved copies and their
 * notifications stay, so the switcher can still count what waits on them. Signing out, a removed phone or another
 * account drops everything: every notification and live activity, every saved copy and its key, the shares and the
 * push refs the app learned.
 */
import type { ApplianceSession, ClearReason, ScopedCache, ScopeGuard } from '@whombat/client/session';
import * as Notifications from 'expo-notifications';
import type { ActiveActivity } from '../../modules/whombat-live';
import { DRAFTS_NAME } from '../data/drafts';
import { OUTBOX_NAME } from '../data/outbox';
import { QUERY_CACHE_NAME } from '../data/queryPersist';
import type { SecureBox } from '../data/secureBox';
import { SYNC_LOG_NAME } from '../data/syncLog';
import { NAV_STATE_NAME } from '../navigation/persist';
import { resetPushSenders } from '../push/elsewhereStore';
import { clearWhombatIdentities } from '../ui/whombatIdentity';
import { clearBoxPush } from './push';

/** Unmount the screens and wipe their data at once. Only the request to stop pushes needs the session. */
export function watchSignOut(
  register: (task: () => Promise<void>) => () => void,
  session: ApplianceSession,
  via: 'box' | 'control',
  guard: Pick<ScopeGuard, 'clearAll'>,
) {
  let finishWipe: (() => void) | undefined;
  const off = register(async () => {
    const wiped = new Promise<void>((done) => {
      finishWipe = done;
    });
    await Promise.all([wiped, clearBoxPush(session, via).finally(() => session.close())]);
  });
  return () => {
    off();
    if (finishWipe) void guard.clearAll('signed_out').then(finishWipe, finishWipe);
    else {
      session.close();
      void guard.clearAll('scope_changed');
    }
  };
}

/** The storage scope of a Whombat's data on the device: the account isn't known before the session opens. */
export function storageScopeOf(orgId: string, device: string): string {
  return `managed:${orgId}/${device}`;
}

/** Everything a Whombat keeps in its own storage scope on the device. */
export const BOX_SCOPE_NAMES = [
  QUERY_CACHE_NAME,
  DRAFTS_NAME,
  SYNC_LOG_NAME,
  NAV_STATE_NAME,
  OUTBOX_NAME,
] as const;

/** A box switch leaves the others alone; every other reason (sign-out, revocation, a permission change) clears all. */
export function leavesOthers(reason: ClearReason): boolean {
  return reason === 'scope_changed';
}

export interface PhoneParts {
  box: Pick<SecureBox, 'remove' | 'wipe'>;
  notifications: { endAll(): Promise<void> };
  activities: {
    active(): Promise<ActiveActivity[]>;
    end(key: string, burrow: string): Promise<void>;
  };
  /** Drops a share waiting to be sent and its copies. */
  wipeShares(): void;
  pushRefs: { clear(): void };
  /** Removes leftover pictures made for uploads. */
  sweepUploads(): void | Promise<void>;
}

/** Everything of every Whombat on this phone: sign-out, a removed phone, another account. */
export async function wipePhone(parts: PhoneParts, reason: ClearReason = 'signed_out'): Promise<void> {
  parts.wipeShares();
  parts.pushRefs.clear();
  clearWhombatIdentities();
  await Promise.all([
    resetPushSenders(parts.notifications.endAll(), reason === 'signed_out').catch(() => {}),
    Notifications.setBadgeCountAsync(0).catch(() => {}),
    parts.box.wipe().catch(() => {}),
    Promise.resolve(parts.sweepUploads()).catch(() => {}),
  ]);
}

/** The one Whombat being left: its own scope's saved copies and the live activities of its burrows. */
export async function leaveBox(
  parts: PhoneParts,
  box: { scope: string; burrows: ReadonlySet<string>; keepPlace?: boolean },
): Promise<void> {
  // A share picked for the Whombat being left isn't carried to the next one.
  parts.wipeShares();
  const ending = parts.activities
    .active()
    .then((shown) =>
      Promise.all(
        shown
          .filter((a) => box.burrows.has(a.burrow))
          .map((a) => parts.activities.end(a.key, a.burrow).catch(() => {})),
      ),
    )
    .catch(() => {});
  await Promise.all([
    ending,
    ...BOX_SCOPE_NAMES.filter(
      (name) => !box.keepPlace || (name !== NAV_STATE_NAME && name !== DRAFTS_NAME),
    ).map((name) => parts.box.remove(box.scope, name).catch(() => {})),
  ]);
}

/**
 * The scope guard's part for what the phone keeps: on a switch only the Whombat being left, else everything.
 * `burrows` is read as the clear starts, before the Whombat's reads are dropped (keep this first in the guard's list).
 */
export function phoneCache(
  parts: PhoneParts,
  box: { scope: string; burrows: () => ReadonlySet<string>; keepPlace?: () => boolean },
): ScopedCache {
  return {
    clear(reason) {
      if (!leavesOthers(reason)) return wipePhone(parts, reason);
      return leaveBox(parts, {
        scope: box.scope,
        burrows: box.burrows(),
        keepPlace: box.keepPlace?.() ?? false,
      });
    },
  };
}
