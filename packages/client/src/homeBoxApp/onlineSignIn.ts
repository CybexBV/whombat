/**
 * The owner signs an online account in with its provider in the apps (Home API 2.41, `online.signIn`,
 * `docs/contracts/home-online-services.md`): who is offered it and where, what the page says when it isn't, and the
 * sign-in itself as words. Pure and shared by the web and the phone; `onlineSignInReact.ts` starts, checks and cancels.
 *
 * Only the owner, at 2.41 or later, on the home network, for a provider the Home box offers (`signIn: 'device'`), ever
 * sees a Sign in button. The start's answer is the only one with the short code and the provider's page; the apps take
 * it only when it belongs to the start they sent (`onlineSignInAnswers`), names this account and its scopes, and names a
 * page the contract allows for that provider (`onlineVerificationAllowed`). Anything else is dropped with its code.
 * The page is shown as words and opened only by the owner's press; the code is never copied anywhere.
 */
import {
  HOME_ONLINE_SIGN_IN_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  ONLINE_OFFERED_SCOPES,
  ONLINE_SIGN_IN_SECONDS_MAX,
  type OnlineAccountRow,
  type OnlineOutput,
  type OnlineProvider,
  type OnlineReadScope,
  type OnlineSignIn,
  type OnlineSignInEnd,
  type OnlineSignInFailure,
  type OnlineSignInInput,
  type OnlineSignInOutput,
  type OnlineSignInRefusal,
  type OnlineSignInStarted,
  type OnlineSignInWait,
  onlineSignInAnswers,
  onlineSignInRouteAllowed,
  onlineSignInView,
  onlineVerificationAllowed,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ONLINE_SIGN_IN_WORDS } from '../i18n/messages/homeOnlineSignIn';
import { homeOnlineScopesText, homeOnlineStatusNow, homeOnlineWhen, homeOnlineWords } from './onlineAccounts';
import { fillWords } from './words';

export type {
  OnlineSignInEnd,
  OnlineSignInFailure,
  OnlineSignInOutput,
  OnlineSignInRefusal,
  OnlineSignInWait,
} from '@whombat/home-api/v2';
export { HOME_ONLINE_SIGN_IN_MINOR } from '@whombat/home-api/v2';

export function homeOnlineSignInWords(locale?: string | null) {
  return clientTree(locale, HOME_ONLINE_SIGN_IN_WORDS);
}
export type HomeOnlineSignInWords = ReturnType<typeof homeOnlineSignInWords>;

const words = (o: HomeViewOptions) => homeOnlineSignInWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const providerName = (provider: OnlineProvider, o: HomeViewOptions) =>
  homeOnlineWords(o.locale).providers[provider];

/* Who is offered it, and where ----------------------------------------------------------------------------------- */

/** Whether a Home box can sign accounts in at all: Home API 2.41 or later. */
export function homeOnlineSignInSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ONLINE_SIGN_IN_MINOR;
}

/** Who asks: the Home API the session speaks, their role and the route of the session open now. */
export interface HomeOnlineSignInAsker {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  route: HomeRoute | null | undefined;
}

type AccountsPage = Extract<OnlineOutput, { status: 'accounts' }>;

/** How the page stands on signing in: offered here, only at home, not set up, or (below 2.41) not there yet. */
export type HomeOnlineSignInPlace = 'older' | 'offered' | 'away' | 'missing';

/** Where the page stands on signing in, for this asker, from the providers `online` answered. */
export function homeOnlineSignInPlace(
  page: AccountsPage,
  asker: HomeOnlineSignInAsker,
): HomeOnlineSignInPlace {
  if (!homeOnlineSignInSpoken(asker.version)) return 'older';
  if (page.providers.some((p) => p.signIn === 'device')) return 'offered';
  // Through the box's own Link a 2.41 Home box says `not_offered` for every provider: it may be offered at home.
  return asker.route && onlineSignInRouteAllowed(asker.route) ? 'missing' : 'away';
}

/** The page's own line about signing in, by where it stands; null when an account can be signed in here. */
export function homeOnlineSignInNotice(
  place: HomeOnlineSignInPlace,
  o: HomeViewOptions = {},
): { title: string; line: string } | null {
  if (place === 'offered') return null;
  if (place === 'older') {
    const w = homeOnlineWords(o.locale).signIn;
    return { title: w.title, line: w.line };
  }
  const w = words(o).notice;
  return place === 'away' ? w.away : w.missing;
}

/**
 * What an account row offers for signing in: a button (`shown`, `again` when it was signed in before), why it can't be
 * signed in yet (`blocked`: consent ended or the box-wide switch is off), or nothing (another provider's, revoked, not
 * the owner, not here). The Home box checks everything again: this only spares the owner a refusal they could foresee.
 */
export type HomeOnlineSignInOffer =
  | { offer: 'none' }
  | { offer: 'blocked'; why: 'expired' | 'off'; text: string }
  | { offer: 'shown'; again: boolean; label: string; provider: OnlineProvider; scopes: OnlineReadScope[] };

/** The read scopes a start asks for: exactly the account's own. */
export function homeOnlineSignInScopes(row: Pick<OnlineAccountRow, 'requested'>): OnlineReadScope[] {
  return ONLINE_OFFERED_SCOPES.filter((s) => row.requested.includes(s));
}

export function homeOnlineSignInOffer(
  page: AccountsPage,
  row: OnlineAccountRow,
  asker: HomeOnlineSignInAsker,
  now: number,
  o: HomeViewOptions = {},
): HomeOnlineSignInOffer {
  const signIn: OnlineSignIn =
    page.providers.find((p) => p.provider === row.provider)?.signIn ?? 'not_offered';
  const minor = asker.version?.major === 2 ? asker.version.minor : -1;
  if (!asker.role || !asker.route) return { offer: 'none' };
  if (onlineSignInView(minor, { role: asker.role, route: asker.route }, signIn) !== 'shown')
    return { offer: 'none' };
  const status = homeOnlineStatusNow(row, now);
  if (row.revoked !== null || status === 'revoked') return { offer: 'none' };
  const w = words(o);
  if (status === 'expired') return { offer: 'blocked', why: 'expired', text: w.blocked.expired };
  if (!page.on) return { offer: 'blocked', why: 'off', text: w.blocked.off };
  const again = row.signedIn !== null;
  return {
    offer: 'shown',
    again,
    label: again ? w.act.signInAgain : w.act.signIn,
    provider: row.provider,
    scopes: homeOnlineSignInScopes(row),
  };
}

/** An account's status line while it waits for a sign-in, as the page stands; null keeps the 2.35 line. */
export function homeOnlineSignInStatusLine(
  status: OnlineAccountRow['status'],
  place: HomeOnlineSignInPlace,
  o: HomeViewOptions = {},
): string | null {
  if (status !== 'needs_sign_in' || place === 'older') return null;
  return words(o).statusLine[place];
}

/* The code, as the apps hold it ---------------------------------------------------------------------------------- */

/**
 * A started sign-in as the app holds it, in memory only: the handle for checks and cancelling, the code and page to
 * show, and when it may be checked and when it ends, by this device's clock.
 */
export interface HomeOnlineSignInCode {
  handle: string;
  account: string;
  provider: OnlineProvider;
  scopes: OnlineReadScope[];
  userCode: string;
  verification: string;
  /** Milliseconds since the epoch. */
  expires: number;
  checkAfter: number;
}

/**
 * A start's answer as the app may show it, or null to drop it: it must answer the start sent (`onlineSignInAnswers`),
 * for that account, of its provider, with a page the contract allows for that provider. The times are kept within what
 * the contract allows from when the answer came, so a Home box's clock that runs wrong can't keep a code up for longer.
 */
export function homeOnlineSignInCode(
  input: Extract<OnlineSignInInput, { action: 'start' }>,
  output: OnlineSignInOutput,
  expect: { account: string; provider: OnlineProvider },
  now: number,
): HomeOnlineSignInCode | null {
  if (output.status !== 'started' || !onlineSignInAnswers(input, output)) return null;
  const started: OnlineSignInStarted = output;
  if (started.account !== expect.account || started.provider !== expect.provider) return null;
  if (!onlineVerificationAllowed(started.provider, started.verification)) return null;
  const latest = now + ONLINE_SIGN_IN_SECONDS_MAX * 1000;
  const expires = Math.min(Date.parse(started.expires), latest);
  const checkAfter = Math.min(Date.parse(started.checkAfter), expires);
  if (!Number.isFinite(expires) || !Number.isFinite(checkAfter) || expires <= now) return null;
  return {
    handle: started.handle,
    account: started.account,
    provider: started.provider,
    scopes: [...started.scopes],
    userCode: started.userCode,
    verification: started.verification,
    expires,
    checkAfter,
  };
}

/** A check's `pending` answer applied to the code held: the same code and page, with the new times. */
export function homeOnlineSignInPending(
  code: HomeOnlineSignInCode,
  output: Extract<OnlineSignInOutput, { status: 'pending' }>,
  now: number,
): HomeOnlineSignInCode {
  const expires = Math.min(Date.parse(output.expires), code.expires);
  const checkAfter = Math.min(Date.parse(output.checkAfter), expires);
  return {
    ...code,
    expires: Number.isFinite(expires) ? expires : now,
    checkAfter: Number.isFinite(checkAfter) ? checkAfter : now,
  };
}

/** The page's host, for the button that opens it (`api.home-connect.com`). */
export function homeOnlineSignInHost(verification: string): string {
  try {
    return new URL(verification).host;
  } catch {
    return verification;
  }
}

/** The code letter by letter, for a screen reader: `K Q 7 D, M 4 T X`. */
export function homeOnlineSignInSpelled(userCode: string, o: HomeViewOptions = {}): string {
  const letters = userCode
    .split('-')
    .map((group) => [...group].join(' '))
    .join(', ');
  return fill(words(o).code.spelled, { letters });
}

/** `4:32` left. */
export function homeOnlineSignInLeft(until: number, now: number): string {
  const s = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Whole seconds until the code may be checked; 0 once it may. */
export function homeOnlineSignInCheckIn(code: Pick<HomeOnlineSignInCode, 'checkAfter'>, now: number): number {
  return Math.max(0, Math.ceil((code.checkAfter - now) / 1000));
}

/* What a sign-in says --------------------------------------------------------------------------------------------- */

/** The words for one account's sign-in, with its provider and the owner's name for it filled in. */
export interface HomeOnlineSignInText {
  title: string;
  intro: string;
  asks: string;
}

export function homeOnlineSignInText(
  account: { label: string; provider: OnlineProvider; scopes: readonly OnlineReadScope[] },
  o: HomeViewOptions = {},
): HomeOnlineSignInText {
  const w = words(o).sheet;
  const provider = providerName(account.provider, o);
  return {
    title: fill(w.title, { label: account.label }),
    intro: fill(w.intro, { provider }),
    asks: fill(w.asks, { scopes: homeOnlineScopesText(account.scopes, o) }),
  };
}

/** How a sign-in stands after the last answer, for what the sheet says. */
export type HomeOnlineSignInSaid =
  | { kind: 'signed_in' }
  | { kind: 'pending'; wait: OnlineSignInWait | null }
  | { kind: 'ended'; why: OnlineSignInEnd | 'unknown_handle' }
  | { kind: 'failed'; failure: OnlineSignInFailure; retryAt: string | null }
  | { kind: 'refused'; why: OnlineSignInRefusal }
  | { kind: 'cancelled' }
  | { kind: 'lost'; during: 'start' | 'check' | 'cancel' }
  | { kind: 'session' };

/** What the sheet says, and whether it is a problem (said as an alert) or not. */
export function homeOnlineSignInSaidText(
  said: HomeOnlineSignInSaid,
  account: { label: string; provider: OnlineProvider },
  now: number,
  o: HomeViewOptions = {},
): { alert: boolean; text: string } {
  const w = words(o);
  const vars = { provider: providerName(account.provider, o), label: account.label };
  switch (said.kind) {
    case 'signed_in':
      return { alert: false, text: fill(w.status.signedIn, vars) };
    case 'pending':
      return {
        alert: said.wait !== null,
        text: fill(said.wait ? w.wait[said.wait] : w.status.pending, vars),
      };
    case 'ended':
      return { alert: true, text: fill(w.ended[said.why], vars) };
    case 'failed': {
      if (said.failure !== 'rate_limited') return { alert: true, text: fill(w.failed[said.failure], vars) };
      const at = said.retryAt ? Date.parse(said.retryAt) : Number.NaN;
      return {
        alert: true,
        text:
          Number.isFinite(at) && at > now
            ? fill(w.failed.rate_limited, {
                ...vars,
                when: homeOnlineWhen(new Date(at).toISOString(), now, o),
              })
            : fill(w.failed.rateLimitedLater, vars),
      };
    }
    case 'refused':
      return { alert: true, text: fill(w.refused[said.why], vars) };
    case 'cancelled':
      return { alert: false, text: w.status.cancelled };
    case 'lost':
      return {
        alert: true,
        text:
          said.during === 'start'
            ? w.status.startLost
            : said.during === 'check'
              ? w.status.lostCheck
              : w.status.cancelLost,
      };
    case 'session':
      return { alert: true, text: w.status.session };
  }
}

/** Refusals and ends after which the accounts are read again: something about them changed on the Home box. */
export function homeOnlineSignInReadsAgain(said: HomeOnlineSignInSaid): boolean {
  switch (said.kind) {
    case 'signed_in':
      return true;
    case 'refused':
      return (
        said.why === 'stale' ||
        said.why === 'unknown_account' ||
        said.why === 'revoked' ||
        said.why === 'expired' ||
        said.why === 'scope_mismatch' ||
        said.why === 'off' ||
        said.why === 'not_offered' ||
        said.why === 'unreadable'
      );
    case 'ended':
      // A handle the box no longer holds may have been used up by a check that signed in: show what is true now.
      return said.why === 'account_changed' || said.why === 'not_offered' || said.why === 'unknown_handle';
    default:
      return false;
  }
}
