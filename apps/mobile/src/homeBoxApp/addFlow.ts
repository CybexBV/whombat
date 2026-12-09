/**
 * The choices on Add a Whombat Home that don't need a screen, so they are unit-tested: which way looks and joins first,
 * the order the ways are offered in, who is offered the Home box's own Link once they are in, and which Home box on the
 * Wi-Fi the person's passkey may sign in at. A Home box works on its own, so this phone is the way whenever it can look
 * and join itself; the person's Whombats are a choice after it.
 */
import { homeBoxHandleOf } from '@whombat/client/home-box-app';
import { fingerprint } from '@whombat/secure-channel';
import type { HomeRole } from './here';

/** The way “This phone” among the Whombats that may look. */
export const PHONE_SOURCE = 'phone';

/**
 * Who looks and joins: the one the person picked while it is still a way, else this phone when it can, else the first
 * of their Whombats that may carry a join; null when there is no way at all.
 */
export function addSourceOf(input: {
  picked: string | null;
  /** This phone looks on its own Wi-Fi and joins straight. */
  phone: boolean;
  /** The devices of the person's Whombats that may carry a join, in the list's order. */
  whombats: readonly string[];
}): string | null {
  const { picked, phone, whombats } = input;
  if (picked === PHONE_SOURCE ? phone : picked !== null && whombats.includes(picked)) return picked;
  if (phone) return PHONE_SOURCE;
  return whombats[0] ?? null;
}

/** The ways offered, this phone first; none to choose between when there is only one. */
export function addSourceOrder(input: { phone: boolean; whombats: readonly string[] }): string[] {
  return [...(input.phone ? [PHONE_SOURCE] : []), ...input.whombats];
}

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
