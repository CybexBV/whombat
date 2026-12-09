/**
 * Your passkey on a Home box in the web app (docs/decisions/home.md, “Your passkey on a Home box”): the one passkey that
 * opens the person's Whombats opens their Home boxes too. A page can only ask for passkeys of its own site's RP ID.
 */
import { HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID, personalPasskeyRpIdFor } from '@whombat/protocol/session';

/** The RP ID this page asks for your passkey under: `whombat.app` on a Whombat's own address, else the hosted app's. */
export function pageHomePasskeyRpId(
  host: string | null = typeof window === 'undefined' ? null : window.location.hostname,
): string {
  return personalPasskeyRpIdFor(host) === PERSONAL_PASSKEY_RP_ID ? PERSONAL_PASSKEY_RP_ID : HOSTED_APP_RP_ID;
}
