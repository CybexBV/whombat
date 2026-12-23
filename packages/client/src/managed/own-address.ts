/**
 * The box's own address in both apps (Whombat docs/decisions/own-address.md; the app's own-address.md): which page this
 * is, the setup at the address (claim with the claim link → link to the account → the box's own passkey), linking codes,
 * reading the address, and the words people see (design §7.5, verbatim).
 *
 * Whether a box is set up at its own address (the A3 flag, `shared_route_off`) isn't in any answer the apps read. The
 * page learns it the only safe way: an unclaimed commercial box that takes `enroll.claim.local.start` is one, because a
 * box with the shared route refuses it (`claim_local_unavailable`). The start keeps nothing but a claim id in the box's
 * memory, so asking costs nothing (`probeOwnClaim`).
 */
import { interpolate } from '@whombat/core/i18n';
import { DEFAULT_PUBLIC_URL } from '@whombat/core/text';
import {
  OWN_ADDRESS_CLAIM_PATH,
  OwnAddressClaimSecret,
  OwnAddressHost,
  ownAddressLabelOf,
} from '@whombat/protocol';
import { DIRECT_PATH } from '@whombat/protocol/direct';
import { AccountLinkCode, type DirectRoute } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { OWN_ADDRESS_WORDS } from '../i18n/messages/hostManaged/ownAddress';
import {
  OperationError,
  type OwnAddressSummary,
  bootSessionOps as sessionOps,
} from '../session/managed-ops-boot';
import type { ApplianceSession } from '../session/types';
import { operationReason, type PasskeyErrorCode, passkeyErrorOf, passkeyErrorText } from './passkeys';

/** The own-address host this page is on (`<name>.whombat.app`, `<label>.box.whombat.app`, `<name>.dev.whombat.app`), or null. */
export function ownAddressOfPage(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return ownAddressLabelOf(host) === null ? null : host;
}

/** The claim link's secret in a path (`/c/<6 letters>`, the link on the box's screen), or null. */
export function claimSecretOfPath(pathname: string): string | null {
  if (!pathname.startsWith(OWN_ADDRESS_CLAIM_PATH)) return null;
  const secret = pathname.slice(OWN_ADDRESS_CLAIM_PATH.length).replace(/\/$/, '').toLowerCase();
  return OwnAddressClaimSecret.safeParse(secret).success ? secret : null;
}

/**
 * The claim link's secret as typed on the page at the address: the six letters after `/c/` on the box's screen, or the
 * whole address pasted (upper case, spaces and anything around them don't matter). Null when it isn't one.
 */
export function claimSecretOfTyped(typed: string): string | null {
  const text = typed.trim().toLowerCase();
  const at = text.lastIndexOf(OWN_ADDRESS_CLAIM_PATH);
  const letters = (at < 0 ? text : text.slice(at + OWN_ADDRESS_CLAIM_PATH.length)).replace(/[^a-z]/g, '');
  return OwnAddressClaimSecret.safeParse(letters).success ? letters : null;
}

/** The name and email the account site already has, carried to the box's claim so the person needn't type them. */
export interface OwnClaimPrefill {
  name: string;
  email: string;
  /**
   * Opened from the account site's link page right after linking: the setup carries on that page's count (its first
   * step, Link your Whombat, is done).
   */
  fromLink?: boolean;
}

/** Longer than the box takes: anything past it isn't something the account site sent. */
const PREFILL_MAX = 320;

/**
 * The fragment that carries them (`#name=…&email=…`): a fragment never reaches a server, not the door's and not the
 * box's, and the box's page takes it out of the address as soon as it read it.
 */
export function ownClaimPrefillHash(prefill: Partial<OwnClaimPrefill>): string {
  const params = new URLSearchParams();
  const name = prefill.name?.trim();
  const email = prefill.email?.trim();
  if (name) params.set('name', name.slice(0, PREFILL_MAX));
  if (email) params.set('email', email.slice(0, PREFILL_MAX));
  if (prefill.fromLink && (name || email)) params.set('from', 'link');
  const text = params.toString();
  return text ? `#${text}` : '';
}

/** The name and email in a claim page's fragment, or null; only on the page's root and its claim link. */
export function readOwnClaimPrefill(loc: { pathname: string; hash: string }): OwnClaimPrefill | null {
  if (loc.pathname !== '/' && !claimSecretOfPath(loc.pathname)) return null;
  if (!loc.hash || loc.hash.length > PREFILL_MAX * 4) return null;
  const params = new URLSearchParams(loc.hash.replace(/^#/, ''));
  const name = (params.get('name') ?? '').trim().slice(0, PREFILL_MAX);
  const email = (params.get('email') ?? '').trim().slice(0, PREFILL_MAX);
  if (!name && !email) return null;
  return params.get('from') === 'link' ? { name, email, fromLink: true } : { name, email };
}

/** The address as people read it: the host, without `https://` or a trailing slash. */
export function ownAddressText(urlOrHost: string): string {
  return urlOrHost.replace(/^https:\/\//, '').replace(/\/$/, '');
}

/**
 * The box's own address as a route the direct connector dials first (`wss://<host>/v1/direct`, the page's own socket
 * through the door). The own address isn't a `DirectWay` (today's apps would refuse one), so it goes as a TLS way; the
 * connector reads only the socket. Null for anything but `https://<own-address host>/`.
 */
export function ownAddressRoute(url: string | null | undefined): DirectRoute | null {
  const m = url ? /^https:\/\/([a-z0-9.-]+)\/$/.exec(url) : null;
  if (!m?.[1] || !isOwnAddressHost(m[1])) return null;
  return { way: 'tailscale', socket: `wss://${m[1]}${DIRECT_PATH}`, web: `https://${m[1]}/` };
}

/**
 * Whether `host` is an own-address host (the box's RP ID for its own passkeys). A zone itself (`box.whombat.app`,
 * `dev.whombat.app`) has a name's shape under `whombat.app` but is never a box's.
 */
export function isOwnAddressHost(host: string): boolean {
  return OwnAddressHost.safeParse(host).success && ownAddressLabelOf(host) !== null;
}

/**
 * What an unclaimed commercial box says when asked to start a claim on this page:
 * - `claim`: it is claimed here (a box set up at its own address);
 * - `new_letters`: it is claimed here, but this device used its tries on the letters showing, or too many claims were
 *   begun: the setup opens on the letters and says to choose New letters on the box's screen;
 * - `needs_link`: it is, but at the address only with the claim link from its screen (the page had none, or a wrong one);
 * - `elsewhere`: it is claimed through the Whombat app (a box with the shared route), or not here (`claim_here_unavailable`);
 * - `claimed`: someone claimed it meanwhile;
 * - `failed`: anything else (not reachable, not showing its letters yet): the claim screen says why when tried.
 */
export type OwnClaimProbe = 'claim' | 'new_letters' | 'needs_link' | 'elsewhere' | 'claimed' | 'failed';

/** Whether the probe says this page claims the box: the setup opens. */
export function ownClaimHere(probe: OwnClaimProbe | null): boolean {
  return probe === 'claim' || probe === 'new_letters';
}

export async function probeOwnClaim(session: ApplianceSession, link: string | null): Promise<OwnClaimProbe> {
  try {
    await sessionOps.claimLocalStart(session, link ? { link } : {});
    return 'claim';
  } catch (error) {
    return ownClaimProbeOf(error);
  }
}

/** A refused start as `OwnClaimProbe`. */
export function ownClaimProbeOf(error: unknown): OwnClaimProbe {
  if (!(error instanceof OperationError)) return 'failed';
  const reason = (error.details as { code?: unknown } | undefined)?.code ?? error.code;
  switch (reason) {
    case 'claim_link':
      return 'needs_link';
    case 'claim_local_unavailable':
    case 'claim_here_unavailable':
    case 'not_allowed':
      return 'elsewhere';
    case 'claim_used':
      return 'claimed';
    // Not showing letters yet, or waiting after wrong guesses: still this page's claim, which says so when tried.
    case 'claim_not_ready':
    case 'claim_backoff':
      return 'claim';
    // Too many tries: still this page's claim. A reload must not end in the page for a Whombat that is set up.
    case 'claim_rate_limited':
    case 'claim_window_closed':
      return 'new_letters';
    default:
      return 'failed';
  }
}

/* Linking to the account ------------------------------------------------------------------------------------------- */

/** A typed link code as the box takes it (`ABCD-EFGH`: spaces, dashes and case don't matter), or null. */
export function normalizeLinkCode(typed: string): string | null {
  const letters = typed.toUpperCase().replace(/[^A-Z]/g, '');
  if (letters.length !== 8) return null;
  const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
  return AccountLinkCode.safeParse(code).success ? code : null;
}

/** Minutes and seconds left on a link code (`9:59`), or null once it ran out. */
export function linkCodeTimeLeft(expiresAt: string, now: number = Date.now()): string | null {
  const ms = Date.parse(expiresAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* The address ------------------------------------------------------------------------------------------------------ */

/** The box's own address, or null when it has none or is older than 4.3 (`unknown_op`). */
export async function readOwnAddress(session: ApplianceSession): Promise<OwnAddressSummary | null> {
  try {
    return (await sessionOps.ownAddressStatus(session)).ownAddress;
  } catch (error) {
    if (error instanceof OperationError && error.code === 'unknown_op') return null;
    throw error;
  }
}

/* Words ------------------------------------------------------------------------------------------------------------ */

/** The privacy page the passkey words point to until the claim exists (design §7.5). */
export const PRIVACY_PAGE_PATH = '/legal/privacy-policy';
export const PRIVACY_PAGE_URL = `${DEFAULT_PUBLIC_URL}${PRIVACY_PAGE_PATH}`;

/**
 * The words of the setup at the address, joining there, the box's passkeys in Settings and app.whombat.com's link
 * codes, in the person's language. The passkey words follow design §7.5.
 */
export function ownAddressWords(locale?: string | null) {
  const w = clientTree(locale, OWN_ADDRESS_WORDS);
  const s = w.settings;
  return {
    /** An unclaimed box opened at its address without the claim link; its form takes the six letters after `/c/`. */
    openOnScreen: w.openOnScreen,
    steps: w.steps,
    stepLabel: (i: number, of: number) => interpolate(w.stepLabel, { n: i + 1, of }),
    claim: w.claim,
    account: w.account,
    link: w.link,
    // The passkey step asks twice on purpose: the second checks that the key the passkey gave when it was made is the
    // one it gives when it is used, so the backups really open with it later.
    passkey: w.passkey,
    /** Joining at the address with a box passkey (design §7.3). */
    join: w.join,
    /** Device links and screen sign-in at a box with its own address (design §7.3). */
    onlyContinue: (address: string) => interpolate(w.onlyContinue, { address }),
    /** Devices → PASSKEYS on a box with its own address. */
    settings: {
      failed: s.failed,
      passkeys: s.passkeys,
      passkeyNone: s.passkeyNone,
      passkeyReady: s.passkeyReady,
      passkeyElsewhere: s.passkeyElsewhere,
      passkeyAdd: s.passkeyAdd,
      passkeyAdding: s.passkeyAdding,
      passkeyNoWebAuthn: s.passkeyNoWebAuthn,
    },
    /** At app.whombat.com: linking a Whombat set up at its own address with a code. */
    hosted: { ...w.hosted, left: (time: string) => interpolate(w.hosted.left, { time }) },
  } as const;
}

/**
 * What the setup's passkey step says when the passkey wasn't made; null for a dismissed prompt. Each says the way on,
 * because the setup goes on without it (Later) and the passkey can be made in Settings → Sign-in and security.
 */
export function boxPasskeySetupProblem(error: unknown, locale?: string | null): string | null {
  const t = ownAddressWords(locale).passkey;
  if (error instanceof OperationError && operationReason(error) === 'address_moved') return t.moved;
  const code = passkeyErrorOf(error);
  if (!code) return null;
  if (code === 'unsupported') return t.unsupported;
  // These say what happened and what to do already; the rest (“didn’t open your Whombat”, …) are about signing in.
  const says: readonly PasskeyErrorCode[] = [
    'exists',
    'limit',
    'rate_limited',
    'unreachable',
    'required',
    'elsewhere',
    'wait',
  ];
  if (says.includes(code)) return passkeyErrorText(error, locale);
  return t.failed;
}

/** What the page says once the box's passkey is made, by what came of its backup key. */
export function boxPasskeyOutcome(made: { backups: string }, locale?: string | null): string {
  const t = ownAddressWords(locale).passkey;
  switch (made.backups) {
    case 'verified':
      return t.done;
    case 'unsupported':
      return t.madeNoBackups;
    case 'no_backups':
      return t.noBackups;
    case 'not_armed':
      return t.notArmed;
    default:
      return t.saving;
  }
}
