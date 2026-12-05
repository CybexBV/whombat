/**
 * How T3 Code refuses Whombat's sign-in (docs/decisions/t3code.md T3-05, T3-73), in the page's and buttons' words.
 */
import { LINKS_OFF_TEXT } from '../../../connections/checks';
import { VaultCallError } from '../../../vault/net';

export { LINKS_OFF_TEXT };

/** Whombat's sign-in there was refused or ended (ended in Sharing & access, or 30 days unused). */
export const signedOut = (err: unknown) =>
  err instanceof VaultCallError &&
  (err.status === 401 || err.status === 403 || err.message === 'needs_reauth');

/**
 * T3 Code answers 403 only to a link while its Linked environments setting is off: the sign-in itself is still good and
 * works again once the setting is back on.
 */
export const linksOff = (err: unknown) => err instanceof VaultCallError && err.status === 403;

export const SIGNED_OUT = 'Whombat’s sign-in to T3 Code has ended. Sign in again with a new pairing code.';
