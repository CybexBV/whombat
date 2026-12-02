/**
 * Set up this device's Continue on the phone: what was pasted (`parsePastedSetupLink`) goes to its way in. “Add a
 * computer”'s link to the pairing (`pair`), the Phone app page's code to the phone sign-in (`phone`), and “Show QR
 * code”'s device link to the join a phone does from the first screen's “Add this phone with a link” (`join`,
 * `enroll.link.accept`). Pure: the screen's button calls it with the field's text.
 */
import { type PhoneSignInLink, parsePastedSetupLink, type SetupLink } from '@whombat/client/managed';
import type { CommunityRoute } from './CommunityApp';

export interface SetupLinkWays {
  pair: (link: SetupLink) => void;
  phone: (link: PhoneSignInLink) => void;
  join: (start: Extract<CommunityRoute, { name: 'link' }>) => void;
}

/** Follows the pasted link to its way in; false when it is no link that sets up this device (nothing opens). */
export function submitPastedSetupLink(
  text: string,
  uiOrigins: readonly string[],
  go: SetupLinkWays,
): boolean {
  const link = parsePastedSetupLink(text, uiOrigins);
  if (!link) return false;
  if (link.kind === 'add') go.pair(link);
  else if (link.kind === 'phone') go.phone(link.link);
  else go.join({ name: 'link', link: link.link });
  return true;
}
