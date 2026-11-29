/**
 * Joining a shared Whombat by its owner's invitation on the phone (Whombat members-channels.md MC-02; app
 * members-channels.md): an invitation is a link the box made (`/join#s=…&p=…`), read where a device link is read (a
 * scanned QR code, a pasted link, a link that opened the app); what the invitation says before joining; the name the
 * person joins with; and what a refusal says. Pure.
 */
import { membersErrorText } from '@whombat/client';
import { type LocalLinkParts, linkErrorText } from '@whombat/client/managed';
import { PersonName } from '@whombat/core';

/** Whether a link the box made is an invitation (joining as a member) rather than one more device of an account. */
export function isInviteLink(link: Pick<LocalLinkParts, 'kind'>): boolean {
  return link.kind === 'invite';
}

/** The name as it will be sent, or null while it isn't one a person can have (empty, too long). */
export function joinName(typed: string): string | null {
  const parsed = PersonName.safeParse(typed.trim());
  return parsed.success ? parsed.data : null;
}

/** The refusals only a link has (the phone added already, too many tries, the box can't make links now). */
const LINK_CODES = new Set(['endpoint_enrolled', 'rate_limited', 'link_unavailable']);

/**
 * What a refused invitation says: used or withdrawn, expired, not a working one, in the members' words; the refusals any
 * link has in the device link's words; anything else “That didn’t work”.
 */
export function joinErrorText(error: unknown, locale?: string | null): string {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : null;
  if (typeof code === 'string' && LINK_CODES.has(code)) return linkErrorText(error, locale);
  return membersErrorText(error, locale);
}
