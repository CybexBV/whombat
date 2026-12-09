/**
 * The choices on Add a Whombat Home that don't need a screen, so they are unit-tested: which way looks and joins first,
 * the order the ways are offered in, and who is offered the Home box's own Link once they are in. A Home box works on
 * its own, so this phone is the way whenever it can look and join itself; the person's Whombats are a choice after it.
 */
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
