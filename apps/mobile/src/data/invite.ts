/**
 * Joining a shared Whombat by its owner's invitation on the phone (Whombat members-channels.md; app
 * members-channels.md): an invitation is a link the box made (`/join#s=…&p=…`), read where a device link is read (a
 * scanned QR code, a pasted link, a link that opened the app); what the invitation says before joining; and the name
 * the person joins with (a refusal says itself in the members' words, `membersErrorText`). Pure.
 */
import type { LocalLinkParts } from '@whombat/client/managed';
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
