/**
 * In-memory tickets and passkey step-up confirmation for `bring.begin` and `bring.handOver`.
 *
 * A login never leaves a Whombat without a passkey touch. Because a Whombat cannot tell a real Home box from one
 * somebody made up, `bring.begin` requires a passkey that works for this session (`passkey_required` otherwise, with
 * no ticket) and has been known to this Whombat for at least 24 hours — or was added within the first 24 hours of the
 * account's life here so a new owner is not blocked (`passkey_new` when only newer passkeys exist). Eligibility is
 * checked both when building `allowCredentials` and again when verifying the touch, and a passkey that is removed ends
 * what it confirmed.
 *
 * Security properties and the facts they rely on:
 * - Session-scoped ticket: each ticket lives in memory (`WeakMap<SessionScope, BringTicketState>`), is bound to the
 *   owner's account, session endpoint, Home box PeerId and ordered connection list, and expires after
 *   `BRING_TICKET_SECONDS` (5 minutes). Closing the session destroys it automatically.
 * - Single-use WebAuthn touch: the first `bring.handOver` verifies one touch over `passkeyBringChallenge` covering the
 *   exact ticket, caller endpoint, box and connections. A wrong touch burns only that unconfirmed ticket (never a newer
 *   ticket that replaced it). Once confirmed, subsequent calls on the same ticket finish the remaining connections
 *   without another touch; replaying a touch returns `passkey_failed` without burning the confirmed ticket so a lost
 *   answer retries cleanly.
 * - Owner visibility: every sealed handover writes a signed burrow audit event and pushes a fixed-word security notice
 *   to the owner's devices; adding a new passkey pushes a separate fixed-word security notice as well.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BRING_TICKET_SECONDS,
  type BringBeginInput,
  type BringBegun,
  type BringHandOverInput,
  type BringRefusal,
  type HOME_PASSKEY_RP_IDS,
  type HomeRemoteHelpRequestOptions,
} from '@whombat/home-api/v2';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  PERSONAL_PASSKEY_RP_ID,
  passkeyBringChallengeBase64url,
  type WebAuthnAuthenticationResponse,
} from '@whombat/protocol/session';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { accounts, appliancePasskeys } from '../db/schema/index';
import type { SessionScope } from '../managed/claim';
import type { SessionTransport } from '../managed/direct/transport';
import type { SessionPrincipal } from '../managed/trust';
import type { TrustService } from '../managed/trust-service';
import type { Services } from '../services';

export type BringRpId = (typeof HOME_PASSKEY_RP_IDS)[number];

/** How long a passkey must be known to this Whombat before it can approve a login handover (24 hours). */
export const BRING_PASSKEY_MATURITY_MS = 24 * 60 * 60 * 1_000;

const BRING_TICKET_TTL_MS = BRING_TICKET_SECONDS * 1_000;
/** An account and its first passkey are made together, not to the millisecond in that order. */
const FIRST_PASSKEY_SLACK_MS = 60_000;
/** What `allowCredentials` has room for; an account may have a few more. */
const ALLOW_CREDENTIALS_MAX = 16;
const STEP_UP_TIMEOUT_MS = 120_000;
const TRANSPORT_RE = /^[a-z][a-z-]{0,31}$/;

/**
 * Whether a passkey counts for bringing logins to Home: either this Whombat has known it for at least 24 hours, or it
 * was added within the first 24 hours of the account's own life on this Whombat. One from before its account says that a
 * clock was wrong, so it waits its day.
 */
export function isPasskeyMatureForBring(passkeyCreatedAt: Date, accountCreatedAt: Date, now: Date): boolean {
  if (now.getTime() - passkeyCreatedAt.getTime() >= BRING_PASSKEY_MATURITY_MS) return true;
  const intoAccount = passkeyCreatedAt.getTime() - accountCreatedAt.getTime();
  return intoAccount >= -FIRST_PASSKEY_SLACK_MS && intoAccount <= BRING_PASSKEY_MATURITY_MS;
}

export interface BringTicketState {
  readonly ticket: string;
  readonly accountId: string;
  readonly endpointId: string;
  readonly endpointPeerId: string;
  readonly box: string;
  readonly home: string;
  readonly connections: readonly string[];
  readonly connectionSet: ReadonlySet<string>;
  readonly expiresAt: Date;
  readonly verifyKind: 'hosted' | 'box';
  readonly allowedCredentialIds: ReadonlySet<string>;
  /** The passkey whose touch confirmed it. Null: not confirmed yet. */
  confirmedBy: string | null;
  confirming: boolean;
  /** The owner's devices heard that logins left with this yes: once each yes is enough. */
  noticed: boolean;
}

export type BringPasskeyOptionsResult =
  | {
      readonly kind: 'options';
      readonly options: HomeRemoteHelpRequestOptions;
      readonly rpId: BringRpId;
      readonly verifyKind: 'hosted' | 'box';
      readonly allowedIds: ReadonlySet<string>;
    }
  | { readonly kind: 'required' }
  | { readonly kind: 'new' };

/** Abstraction over Whombat's passkey step-up so unit tests can exercise every refusal path without WebAuthn DB rows. */
export interface BringPasskeyPort {
  optionsFor(input: {
    accountId: string;
    challenge: string;
    requestedRpId: BringRpId | undefined;
    transport: SessionTransport | undefined;
  }): Promise<BringPasskeyOptionsResult>;

  confirm(input: {
    accountId: string;
    verifyKind: 'hosted' | 'box';
    allowedIds: ReadonlySet<string>;
    response: WebAuthnAuthenticationResponse;
    challenge: () => string;
    transport: SessionTransport | undefined;
  }): Promise<boolean>;

  /** Whether that passkey is still the account's. */
  isThere(input: { accountId: string; credentialId: string }): Promise<boolean>;
}

/** Per-session active ticket map: automatically released when the session closes. */
const activeTickets = new WeakMap<SessionScope, BringTicketState>();

function newBringTicket(): string {
  return `bt_${randomBytes(32).toString('base64url')}`;
}

function sameTicket(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function isBringRpId(rpId: string | null | undefined): rpId is BringRpId {
  return rpId === HOSTED_APP_RP_ID || rpId === PERSONAL_PASSKEY_RP_ID;
}

function cleanTransports(transports: readonly string[]): string[] | undefined {
  const valid = transports.filter((t) => TRANSPORT_RE.test(t)).slice(0, 16);
  return valid.length > 0 ? valid : undefined;
}

/** Clears the session's ticket, or only when `expected` is still the active ticket on `session`. */
function clearTicket(session: SessionScope, expected?: BringTicketState): void {
  const existing = activeTickets.get(session);
  if (!existing) return;
  if (expected !== undefined && existing !== expected) return;
  activeTickets.delete(session);
}

/** Default passkey port backed by the runtime's `TrustService` (hosted, personal and box-page step-up). */
export function defaultBringPasskeyPort(services: Services, trust: TrustService): BringPasskeyPort {
  async function loadAccountCreatedAt(accountId: string): Promise<Date | null> {
    const [row] = await services.db
      .select({ createdAt: accounts.createdAt })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    return row?.createdAt ?? null;
  }

  async function loadLive(accountId: string, credentialId: string): Promise<{ createdAt: Date } | null> {
    const [row] = await services.db
      .select({ createdAt: appliancePasskeys.createdAt })
      .from(appliancePasskeys)
      .where(
        and(
          eq(appliancePasskeys.id, credentialId),
          eq(appliancePasskeys.accountId, accountId),
          isNull(appliancePasskeys.removedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async function loadAllRows(accountId: string, rpId: BringRpId) {
    const legacyMatchesHosted = rpId === HOSTED_APP_RP_ID && trust.relyingParty()?.rpId === HOSTED_APP_RP_ID;
    const rpCondition = legacyMatchesHosted
      ? or(eq(appliancePasskeys.rpId, HOSTED_APP_RP_ID), isNull(appliancePasskeys.rpId))
      : eq(appliancePasskeys.rpId, rpId);
    // All live rows: which of them count is decided after this, so freshly added ones can't push out the others.
    return services.db
      .select({
        id: appliancePasskeys.id,
        transports: appliancePasskeys.transports,
        createdAt: appliancePasskeys.createdAt,
      })
      .from(appliancePasskeys)
      .where(
        and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt), rpCondition),
      )
      .orderBy(desc(appliancePasskeys.createdAt));
  }

  function resolveSurface(
    requestedRpId: BringRpId | undefined,
    transport: SessionTransport | undefined,
  ): { kind: 'usable'; rpId: BringRpId; verifyKind: 'hosted' | 'box' } | { kind: 'required' } {
    const page = transport?.via === 'direct' ? transport.page : null;
    if (page !== null) {
      if (!page.secureContext) return { kind: 'required' };
      if (trust.personalPasskeys.isHostedOrigin(page.origin) || page.origin === HOSTED_APP_ORIGIN) {
        return { kind: 'usable', rpId: HOSTED_APP_RP_ID, verifyKind: 'hosted' };
      }
      const ownHosts = trust.ownAddress?.hosts() ?? [];
      const atOwnHost = transport?.via === 'direct' && transport.door !== 'open';
      if (atOwnHost && ownHosts.some((h) => page.origin === `https://${h}`)) {
        return { kind: 'usable', rpId: PERSONAL_PASSKEY_RP_ID, verifyKind: 'box' };
      }
      return { kind: 'required' };
    }

    // Relay or native app: honor the device's requested RP ID when given, otherwise fall back to the box's hosted/personal RP.
    const rpId: BringRpId =
      requestedRpId ??
      (isBringRpId(trust.relyingParty()?.rpId)
        ? (trust.relyingParty()?.rpId as BringRpId)
        : trust.personalPasskeys.rpIdHere() === PERSONAL_PASSKEY_RP_ID
          ? PERSONAL_PASSKEY_RP_ID
          : HOSTED_APP_RP_ID);
    return { kind: 'usable', rpId, verifyKind: 'hosted' };
  }

  return {
    async optionsFor({ accountId, challenge, requestedRpId, transport }) {
      const surface = resolveSurface(requestedRpId, transport);
      if (surface.kind !== 'usable') return { kind: 'required' };

      const [rows, accountCreatedAt] = await Promise.all([
        loadAllRows(accountId, surface.rpId),
        loadAccountCreatedAt(accountId),
      ]);
      if (rows.length === 0 || !accountCreatedAt) return { kind: 'required' };

      const now = services.clock();
      const eligible = rows.filter((r) => isPasskeyMatureForBring(r.createdAt, accountCreatedAt, now));
      if (eligible.length === 0) return { kind: 'new' };
      // With more than there is room for, the list stays empty: the device then offers whichever it has of this
      // Whombat, and only one of `allowedIds` counts.
      const listed = eligible.length <= ALLOW_CREDENTIALS_MAX ? eligible : [];

      const options: HomeRemoteHelpRequestOptions = {
        challenge,
        rpId: surface.rpId,
        allowCredentials: listed.map((r) => {
          const transports = cleanTransports(r.transports);
          return {
            id: r.id,
            type: 'public-key' as const,
            ...(transports ? { transports } : {}),
          };
        }),
        userVerification: 'required',
        timeout: STEP_UP_TIMEOUT_MS,
      };
      return {
        kind: 'options',
        options,
        rpId: surface.rpId,
        verifyKind: surface.verifyKind,
        allowedIds: new Set(eligible.map((r) => r.id)),
      };
    },

    async isThere({ accountId, credentialId }) {
      return (await loadLive(accountId, credentialId)) !== null;
    },

    async confirm({ accountId, verifyKind, allowedIds, response, challenge, transport }) {
      if (!allowedIds.has(response.id)) return false;
      // Re-check passkey liveness and 24-hour maturity at touch time too.
      const [row, accountCreatedAt] = await Promise.all([
        loadLive(accountId, response.id),
        loadAccountCreatedAt(accountId),
      ]);
      if (
        !row ||
        !accountCreatedAt ||
        !isPasskeyMatureForBring(row.createdAt, accountCreatedAt, services.clock())
      ) {
        return false;
      }
      if (verifyKind === 'box') {
        return trust.boxPasskeys.confirmFor(accountId, response, challenge, transport, 'bring.handOver');
      }
      return trust.passkeys.confirm(accountId, response, challenge, transport, 'bring.handOver');
    },
  };
}

/**
 * Starts one bring-along handover for this session: checks that the owner has a mature passkey that works here, then
 * mints a fresh single-purpose ticket bound to the session, owner account, caller endpoint, Home box and ordered
 * connection ids, replacing any previous ticket on this session. Answers `passkey_required` or `passkey_new` with no
 * ticket otherwise.
 */
export async function beginBring(
  services: Services,
  trust: TrustService,
  principal: SessionPrincipal,
  session: SessionScope | null,
  input: BringBeginInput,
  deps: { passkeys?: BringPasskeyPort } = {},
): Promise<
  { readonly ok: true; readonly output: BringBegun } | { readonly ok: false; readonly problem: BringRefusal }
> {
  if (!session || !principal.account || !principal.endpoint) {
    return { ok: false, problem: 'expired' };
  }
  clearTicket(session);

  const ticket = newBringTicket();
  const expiresAt = new Date(services.clock().getTime() + BRING_TICKET_TTL_MS);
  const challenge = passkeyBringChallengeBase64url({
    ticket,
    endpoint: principal.peerId,
    box: input.box,
    connections: input.connections,
  });

  const passkeys = deps.passkeys ?? defaultBringPasskeyPort(services, trust);
  const resolved = await passkeys.optionsFor({
    accountId: principal.account.id,
    challenge,
    requestedRpId: input.rpId,
    transport: session.transport,
  });
  if (resolved.kind === 'new') {
    return { ok: false, problem: 'passkey_new' };
  }
  if (resolved.kind !== 'options') {
    return { ok: false, problem: 'passkey_required' };
  }

  const state: BringTicketState = {
    ticket,
    accountId: principal.account.id,
    endpointId: principal.endpoint.id,
    endpointPeerId: principal.peerId,
    box: input.box,
    home: input.home,
    connections: [...input.connections],
    connectionSet: new Set(input.connections),
    expiresAt,
    verifyKind: resolved.verifyKind,
    allowedCredentialIds: resolved.allowedIds,
    confirmedBy: null,
    confirming: false,
    noticed: false,
  };
  activeTickets.set(session, state);

  return {
    ok: true,
    output: {
      ticket,
      until: expiresAt.toISOString(),
      passkey: resolved.options,
    },
  };
}

/**
 * Verifies the ticket binding, expiry, approved connections and (on the first call) the owner's single WebAuthn
 * passkey touch. Never leaks secrets or logs the ticket.
 */
export async function verifyBringTicketAndTouch(
  services: Services,
  trust: TrustService,
  principal: SessionPrincipal,
  session: SessionScope | null,
  input: BringHandOverInput,
  deps: { passkeys?: BringPasskeyPort } = {},
): Promise<
  | { readonly ok: true; readonly ticket: BringTicketState }
  | { readonly ok: false; readonly problem: BringRefusal }
> {
  if (!session || !principal.account || !principal.endpoint) {
    return { ok: false, problem: 'expired' };
  }
  const state = activeTickets.get(session);
  if (!state) return { ok: false, problem: 'expired' };

  const now = services.clock();
  if (state.expiresAt.getTime() <= now.getTime()) {
    clearTicket(session, state);
    return { ok: false, problem: 'expired' };
  }
  if (
    !sameTicket(state.ticket, input.ticket) ||
    state.accountId !== principal.account.id ||
    state.endpointId !== principal.endpoint.id ||
    state.endpointPeerId !== principal.peerId
  ) {
    return { ok: false, problem: 'expired' };
  }

  // Every connection named in `items` must have been approved in `bring.begin`.
  if (!input.items.every((item) => state.connectionSet.has(item.connection))) {
    return { ok: false, problem: 'expired' };
  }

  const passkeys = deps.passkeys ?? defaultBringPasskeyPort(services, trust);

  if (state.confirmedBy === null) {
    if (!input.touch) return { ok: false, problem: 'passkey_required' };
    if (state.confirming) return { ok: false, problem: 'passkey_failed' };
    state.confirming = true;
    let ok = false;
    try {
      ok = await passkeys.confirm({
        accountId: principal.account.id,
        verifyKind: state.verifyKind,
        allowedIds: state.allowedCredentialIds,
        response: input.touch as WebAuthnAuthenticationResponse,
        challenge: () =>
          passkeyBringChallengeBase64url({
            ticket: state.ticket,
            endpoint: principal.peerId,
            box: state.box,
            connections: state.connections,
          }),
        transport: session.transport,
      });
    } finally {
      state.confirming = false;
    }
    if (!ok) {
      // Burn only this unconfirmed ticket (never a newer ticket that replaced it while confirmation was in flight).
      clearTicket(session, state);
      return { ok: false, problem: 'passkey_failed' };
    }
    state.confirmedBy = input.touch.id;
  } else if (input.touch) {
    // The touch was already verified once; refuse any replayed touch without burning the confirmed ticket so a client
    // retrying after a lost answer can drop `touch` and finish cleanly.
    return { ok: false, problem: 'passkey_failed' };
  } else if (
    !(await passkeys.isThere({ accountId: principal.account.id, credentialId: state.confirmedBy }))
  ) {
    clearTicket(session, state);
    return { ok: false, problem: 'expired' };
  }

  return { ok: true, ticket: state };
}
