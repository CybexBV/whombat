/**
 * Pure helpers for Add a Whombat Home on the phone: who is offered the Home box's own Link once they are in, and which
 * Home box on the Wi-Fi the person's passkey may sign in at. Every Home box is added directly from this phone — never
 * through another Whombat.
 */
import { homeBoxHandleOf } from '@whombat/client/home-box-app';
import { fingerprint } from '@whombat/secure-channel';
import type { HomeRole } from './here';

/** Only the owner is offered the own Link once in: they may switch it on, and a joiner waits for their yes anyway. */
export function offersOwnLink(role: HomeRole | null | undefined): boolean {
  return role === 'owner';
}

/**
 * The PeerId behind a Home box this phone found on its Wi-Fi, when it is one the phone already knows (`known`: the boxes
 * your passkey's list names, the Home boxes this phone keeps): its announced handle is the start of that PeerId's
 * fingerprint. Only then may the person sign in there with their passkey, over a session pinned to that PeerId; a handle
 * matches no key on its own, so a box nobody knows, an address typed in, or a handle two known keys share gets null.
 */
export function knownNearbyPeer(
  found: { box: string; typed?: boolean } | null,
  known: readonly string[],
): string | null {
  if (!found || found.typed) return null;
  const peers = [...new Set(known)].filter((peer) => {
    try {
      return homeBoxHandleOf(fingerprint(peer)) === found.box.toLowerCase();
    } catch {
      return false;
    }
  });
  return peers.length === 1 ? (peers[0] ?? null) : null;
}
