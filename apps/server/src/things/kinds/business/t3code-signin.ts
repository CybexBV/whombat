/**
 * How T3 Code refuses Whombat's sign-in (docs/decisions/t3code.md), in the page's and buttons' words.
 */
import { LINKS_OFF_TEXT, LinksOffError } from '../../../connections/t3code-links';
import { VaultCallError } from '../../../vault/net';

export { LINKS_OFF_TEXT };

/** Whombat's sign-in there was refused or ended (ended in Sharing & access, or 30 days unused). */
export const signedOut = (err: unknown) =>
  err instanceof VaultCallError &&
  (err.status === 401 || err.status === 403 || err.message === 'needs_reauth');

/** T3 Code refused a link's call because Linked environments is off: the sign-in itself is still good. */
export const linksOff = (err: unknown) => err instanceof LinksOffError;

export const SIGNED_OUT = 'Whombat’s sign-in to T3 Code has ended. Sign in again with a new pairing code.';
