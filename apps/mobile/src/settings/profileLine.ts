/** The line under your name in Settings → Profile. */
import { isMemberAccountEmail, type Person } from '@whombat/core';

/**
 * Your email, or in the demo world your title (else email) and “demo”. A member's account has a made-up address that
 * is never shown, so a member gets no line at all.
 */
export function profileLine(me: Pick<Person, 'email' | 'title'>, demo: boolean): string | null {
  if (demo) return `${me.title ?? me.email} · demo`;
  return me.email && !isMemberAccountEmail(me.email) ? me.email : null;
}
