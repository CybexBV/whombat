/**
 * Boot-safe browser state for your personal passkey: the localStorage list, RP-ID capability checks,
 * and one-shot `#passkey` fragment handling. Kept separate from `personalPasskey.ts` so boot screens
 * do not pull passkey creation/linking code (`setUpPersonalPasskeyHere`) into initial load.
 */
import { createPersonalPasskeyListStore } from '@whombat/client/managed/boot';
import { HOSTED_APP_RP_ID, personalPasskeyRpIdFor } from '@whombat/protocol/session';
import { webAuthnExists } from './passkeyEnv';

/** The list of Whombats this browser keeps at this address (local storage, reached when used). */
export const PERSONAL_LIST = createPersonalPasskeyListStore(() => window.localStorage);

/** Whether your passkey can be used on a page at `host`: `app.whombat.com` or a Whombat's own address, with WebAuthn. */
export function personalPasskeyHere(host: string | null | undefined): boolean {
  return personalPasskeyRpIdFor(host) !== null && webAuthnExists();
}

/** Whether new personal passkeys may be created on this page: only on `app.whombat.com` (never on box subdomains). */
export function canCreatePersonalPasskeyHere(host: string | null | undefined): boolean {
  return personalPasskeyRpIdFor(host) === HOSTED_APP_RP_ID && webAuthnExists();
}

let asked: boolean | null = null;

/**
 * Whether this page was opened with `#passkey` (“Open” on the account site or in the Whombats menu), read once per page
 * load and taken out of the address at once.
 */
export function takePasskeyAsk(): boolean {
  if (asked === null) {
    asked = window.location.hash === '#passkey';
    if (asked) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
  return asked;
}

/** The ask is spent: a later sign-in screen on this page waits for the person's tap. */
export function spendPasskeyAsk(): boolean {
  const was = asked === true;
  asked = false;
  return was;
}
