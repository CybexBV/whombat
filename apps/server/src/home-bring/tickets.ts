/**
 * In-memory tickets and passkey step-up confirmation for `bring.begin` and `bring.handOver`.
 *
 * A login never leaves a Whombat without a passkey touch. Because a Whombat cannot tell a real Home box from one
 * somebody made up, `bring.begin` answers `passkey_required` and creates no ticket whenever no passkey of this owner's
 * account works for this session (no passkey on the Whombat, a plain-HTTP page, an unrecognized browser origin, or
 * only passkeys under another relying party).
 *
 * Each ticket lives in memory bound to one live session (`WeakMap<SessionScope, BringTicketState>`), so closing the
 * session destroys it automatically and no other device or session can ever present it. It is single-purpose: bound
 * to the owner's account, the session endpoint, the Home box PeerId and the ordered list of connection ids approved in
 * `bring.begin`, and expires after `BRING_TICKET_SECONDS` (5 minutes). The first `bring.handOver` verifies one
 * WebAuthn touch over `passkeyBringChallenge`; once confirmed, subsequent `bring.handOver` calls on the same ticket
 * finish the remaining connections without asking for another touch until the ticket ends.
 *
 * What an attacker with a stolen session can and cannot do:
 * - They cannot pass `bring.begin` or `bring.handOver` without a valid passkey touch bound to the exact ticket, caller
 *   session endpoint, Home box PeerId and connections — not even when the owner has no passkey here, connects over
 *   plain HTTP, sends a made-up browser Origin, or holds a passkey only under another relying party. A wrong touch
 *   burns the unconfirmed ticket immediately.
 * - Even with a touch, every login returned by `bring.handOver` is HPKE-sealed to a lock signed by the Home box's
 *   Ed25519 identity key (`crypto.ts`) and matched against the connection's live address and certificate.
 * - What a stolen enrolled session can still do today: read `bring.candidates` (never any secret or login), and add a
 *   passkey of its own through `passkey.register` or `personalPasskey.register` (which today require only an enrolled
 *   session, a fresh session nonce and a valid WebAuthn creation response, with no existing-passkey touch, while
 *   logging a signed `passkey.registered` appliance event) and then touch that passkey for a Home box of its own.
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
import { appliancePasskeys } from '../db/schema/index';
import type { SessionScope } from '../managed/claim';
import type { SessionTransport } from '../managed/direct/transport';
import type { SessionPrincipal } from '../managed/trust';
import type { TrustService } from '../managed/trust-service';
import type { Services } from '../services';
import type { CreatedFrigateAccount } from './logins';

export type BringRpId = (typeof HOME_PASSKEY_RP_IDS)[number];

const BRING_TICKET_TTL_MS = BRING_TICKET_SECONDS * 1_000;
const ALLOW_CREDENTIALS_MAX = 16;
const STEP_UP_TIMEOUT_MS = 120_000;
const TRANSPORT_RE = /^[a-z][a-z-]{0,31}$/;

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
  confirmed: boolean;
  confirming: boolean;
  /** In-memory cache of Frigate viewer accounts created during this ticket so a lost answer retries safely. */
  readonly frigateCreated: Map<string, CreatedFrigateAccount>;
}

export type BringPasskeyOptionsResult =
  | {
      readonly kind: 'options';
      readonly options: HomeRemoteHelpRequestOptions;
      readonly rpId: BringRpId;
      readonly verifyKind: 'hosted' | 'box';
      readonly allowedIds: ReadonlySet<string>;
    }
  | { readonly kind: 'required' };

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

function clearTicket(session: SessionScope): void {
  const existing = activeTickets.get(session);
  if (existing) existing.frigateCreated.clear();
  activeTickets.delete(session);
}

/** Default passkey port backed by the runtime's `TrustService` (hosted, personal and box-page step-up). */
export function defaultBringPasskeyPort(services: Services, trust: TrustService): BringPasskeyPort {
  async function loadRows(accountId: string, rpId: BringRpId) {
    const legacyMatchesHosted = rpId === HOSTED_APP_RP_ID && trust.relyingParty()?.rpId === HOSTED_APP_RP_ID;
    const rpCondition = legacyMatchesHosted
      ? or(eq(appliancePasskeys.rpId, HOSTED_APP_RP_ID), isNull(appliancePasskeys.rpId))
      : eq(appliancePasskeys.rpId, rpId);
    return services.db
      .select({ id: appliancePasskeys.id, transports: appliancePasskeys.transports })
      .from(appliancePasskeys)
      .where(
        and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt), rpCondition),
      )
      .orderBy(desc(appliancePasskeys.createdAt))
      .limit(ALLOW_CREDENTIALS_MAX);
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

      const rows = await loadRows(accountId, surface.rpId);
      if (rows.length === 0) return { kind: 'required' };

      const options: HomeRemoteHelpRequestOptions = {
        challenge,
        rpId: surface.rpId,
        allowCredentials: rows.map((r) => {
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
        allowedIds: new Set(rows.map((r) => r.id)),
      };
    },

    async confirm({ accountId, verifyKind, allowedIds, response, challenge, transport }) {
      if (!allowedIds.has(response.id)) return false;
      if (verifyKind === 'box') {
        return trust.boxPasskeys.at(transport).confirm(accountId, response, challenge, transport);
      }
      return trust.passkeys.confirm(accountId, response, challenge, transport);
    },
  };
}

/**
 * Starts one bring-along handover for this session: checks that the owner has a passkey that works here, then mints a
 * fresh single-purpose ticket bound to the session, owner account, caller endpoint, Home box and ordered connection
 * ids, replacing any previous ticket on this session. Answers `passkey_required` with no ticket otherwise.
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
    confirmed: false,
    confirming: false,
    frigateCreated: new Map(),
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
    clearTicket(session);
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

  if (!state.confirmed) {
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
      // Burn an unconfirmed ticket on a failed touch so an attacker cannot keep guessing assertions against it.
      clearTicket(session);
      return { ok: false, problem: 'passkey_failed' };
    }
    state.confirmed = true;
  } else if (input.touch) {
    // The touch was already verified once; refuse any replayed touch without burning the confirmed ticket so a client
    // retrying after a lost answer can drop `touch` and finish cleanly.
    return { ok: false, problem: 'passkey_failed' };
  }

  return { ok: true, ticket: state };
}
