/**
 * The magic link (AP-20): control mails `<hosted UI>/auth/verify#token=…&next=…` — the token in the fragment, so
 * it never reaches a server log. The web reads it from its own address; the phone app receives the same URL
 * through its app link (or `whombat://auth/verify#token=…`). A token is exchanged exactly once.
 *
 * A link asked for with `app: 'home'` opens Home's own page, `/home/auth/verify#…` (the Home app's own scheme:
 * `whombat-home://home/auth/verify#…`). Each app reads only its own, so a link always comes back to the app that
 * asked for it.
 */
import { isSafeNext } from '@whombat/control-contracts';
import { APP_IDENTITIES, type AppProduct, magicLinkPath } from '@whombat/protocol/session';
import { type ControlApi, type ControlAppOptions, ControlError, type ControlSession } from './control';
import { COPY } from './copy';

export interface MagicLink {
  token: string;
  /** A path of this app to continue to (never another origin). */
  next: string;
}

/**
 * The fragment of `app`'s sign-in link page (`/auth/verify#token=…&next=…`, Home's `/home/auth/verify`); null for any
 * other path or without a token.
 */
export function readVerifyFragment(
  loc: { pathname: string; hash: string },
  app: AppProduct = 'whombat',
): MagicLink | null {
  if (loc.pathname.replace(/\/+$/, '') !== magicLinkPath(app)) return null;
  const params = new URLSearchParams(loc.hash.replace(/^#/, ''));
  const token = params.get('token');
  if (!token) return null;
  const next = params.get('next');
  // Only paths of this app (the contract's same-origin check, CT-48); else the home, the person's Whombats.
  return { token, next: next && isSafeNext(next) ? next : '/' };
}

/**
 * A magic link of `app` as a URL string: `https://<ui>/auth/verify#token=…`, or the app's own `whombat://auth/verify#…`
 * (Home: `…/home/auth/verify#…` and `whombat-home://home/auth/verify#…`). `uiOrigins` limits the https links accepted
 * to the hosted UI's origins. The other app's link is null.
 */
export function parseMagicLinkUrl(
  url: string,
  uiOrigins: readonly string[],
  app: AppProduct = 'whombat',
): MagicLink | null {
  const hashAt = url.indexOf('#');
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const path = magicLinkPath(app);
  const scheme = `${APP_IDENTITIES[app].scheme}://`;
  if (beforeHash.startsWith(scheme)) {
    const rest = beforeHash.slice(scheme.length).replace(/\?.*$/, '').replace(/\/+$/, '');
    return `/${rest.replace(/^\/+/, '')}` === path ? readVerifyFragment({ pathname: path, hash }, app) : null;
  }
  const m = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?/.exec(beforeHash);
  if (!m?.[1]) return null;
  const origin = m[1].toLowerCase();
  if (!uiOrigins.some((o) => o.replace(/\/+$/, '').toLowerCase() === origin)) return null;
  return readVerifyFragment({ pathname: m[2] ?? '/', hash }, app);
}

/**
 * Why asking for a sign-in link failed, in words: control refusing it (a malformed address, the per-email or
 * per-network limit) is never worded as “couldn’t reach” (AP-34; rc 0.5.2 device run).
 */
export function signInErrorText(error: unknown): string {
  if (!(error instanceof ControlError)) return COPY.signIn.unreachable;
  if (error.code === 'rate_limited') return COPY.signIn.tooMany;
  if (error.code === 'invalid_link') return COPY.signIn.badEmail;
  if (error.code === 'unavailable') return COPY.signIn.unreachable;
  return COPY.signIn.failed;
}

type Verifier = Pick<ControlApi, 'verifySignIn'>;
const verifications = new WeakMap<Verifier, Map<string, Promise<ControlSession>>>();

/**
 * Exchanges a magic-link token once; a second caller gets the same answer. The Home app passes `app: 'home'`: control
 * exchanges a link only in the app it was asked for.
 */
export function verifyOnce(env: { control: Verifier }, token: string, options?: ControlAppOptions) {
  // A refusal by one app leaves the link usable in the other, even in the same browser tab.
  const key = `${options?.app ?? 'whombat'}:${token}`;
  let tokens = verifications.get(env.control);
  if (!tokens) {
    tokens = new Map();
    verifications.set(env.control, tokens);
  }
  let p = tokens.get(key);
  if (!p) {
    p = options?.app ? env.control.verifySignIn(token, options) : env.control.verifySignIn(token);
    tokens.set(key, p);
  }
  return p;
}
