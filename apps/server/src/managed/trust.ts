/**
 * Enrollment and trust on the appliance (MA-04; docs/decisions/managed-runtime.md MR-09 … MR-12). The op inputs
 * and outputs are `@whombat/protocol/session`'s enrollment schemas; the appliance extensions (`endpoints.rename`,
 * `push.handles.*`, `appliance.status`) became contract ops in 0.3.0 (CT-17; MR-08).
 *
 * Every session's client end is an Ed25519 endpoint key (the Noise static identity, a libp2p PeerId). An
 * endpoint is either unenrolled (only the `enroll` channel ops) or enrolled to exactly one local account.
 * The box's owner is the account that claimed it; the people the owner invites are members, each with an account and
 * devices of their own (Whombat members-channels.md). A member's session is deny by default (`isMemberSession`).
 *
 * - Claim (MA-22, CC-06/CC-07, MR-49…MR-53): a CPace exchange bound to both Noise static keys (`enroll.claim.begin`),
 *   whose password is the console letters (`code`, `claim.ts`) or the card's `claimSecretHash` from `claim.json`
 *   (`card`, CT-66); then `enroll.claim` with the client's confirmation tag, checked in constant time first. A wrong
 *   tag is one failed guess (letters rotate under `code`; rolling-24 h backoff in the database). A match consumes the
 *   claim atomically in the transaction that creates the person's account, enrolls the claiming endpoint and
 *   signs `appliance.claimed`. Begins are rate limited per endpoint and overall (atomically), the overall limit
 *   lifted while a claim window is open (the manager's, or new letters asked for at the box's own screen); optionally
 *   only while one is open. One verdict at a time across all sessions (`oneVerdict`), none waiting on the database
 *   longer than `VERDICT_WAIT_MS`; a wrong try retires its letters before it is counted. On the box's own pages the
 *   proofs come first (`enroll.claim.local.prove`): the person is named only to a box that proved itself, and the
 *   proof is good only for the letters and the time of its exchange.
 *   `claimed` is then reported through the manager (retried until it succeeds). The claim no longer asks for a recovery
 *   kit (`recoveryKitRequired: false`, signin-at-box BX-01).
 * - Sign in at the box (signin-at-box BX-02…BX-07, `screen-signin.ts`): the box's screen shows six letters for a device,
 *   and the same CPace exchange bound to both Noise keys lets it in to the person's account (`enrolled_via 'screen'`).
 * - Pairing: a new endpoint shows a short code; an enrolled endpoint approves it for its own account.
 * - A new device joins an account only from one of its devices (pairing, a device link), at the box's screen, with a
 *   passkey or the recovery kit. A new person joins only by the owner's invitation (`members/service.ts`): a new
 *   account, a member of the burrow, enrolled `via: 'invite'`.
 * - Recovery (MA-19a, CT-45): the person's recovery key (public half registered while none exists, or rotated with the
 *   current key's signature; pending until the kit is confirmed by a signature; the person's devices are told) signs a
 *   statement bound to this appliance and the new endpoint's PeerId that enrolls it into the kit owner's account (the
 *   account that registered or last rotated it).
 * - Revocation: marks the endpoint revoked, bumps the account's `authz_generation`, closes its sessions (bus
 *   `endpoint.revoked`, `authz.changed`) and is reported to control as metadata ("pending" until reported).
 * - Last-device protection (MA-19c): revoking an endpoint never leaves the person without a live one. Removing a member
 *   revokes all of theirs at once: that protection is for the owner, who can't be removed.
 * - Screens elsewhere (desk-display.md DK-146; `display.ts`): a tablet or computer the person made a screen is enrolled
 *   as a `display`. Its sessions act for no account (`identify`), see only the `screen` channel, never count as one of
 *   the person's devices, never get push and aren't listed with them; revoking one takes its screen with it.
 * Every change is a signed appliance audit event in the same transaction.
 *
 * This file holds who is at the other end of a session and revocation. `TrustService` (`trust-service.ts`) is built
 * in layers, one file each: `trust-base.ts` (state, principals, the appliance state row), `trust-claim.ts`,
 * `trust-local-claim.ts`, `trust-pairing.ts` (with device links), `trust-recovery.ts`, then `endpoints.*` on top.
 */

import { randomInt } from 'node:crypto';
import type { MemberAccess } from '@whombat/core/domain';
import { claimSecretHash, type DirectRoute, normalizeClaimSecret } from '@whombat/protocol/session';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import {
  accounts,
  applianceEndpoints,
  housePresenceKeys,
  houseRoomScreens,
  principals,
  screens,
} from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { appendApplianceEvent } from './audit';
import { SessionOpError } from './session-error';

export type AccountRow = typeof accounts.$inferSelect;
export type EndpointRow = typeof applianceEndpoints.$inferSelect;

/** Who is at the other end of a session. */
export interface SessionPrincipal {
  peerId: string;
  /** Raw Ed25519 public key, hex. */
  publicKey: string;
  endpoint: EndpointRow | null;
  /** The person's account; null unenrolled, and for a screen's endpoint, which acts for nobody (`isScreenEndpoint`). */
  account: AccountRow | null;
  /** The account's `authz_generation` when the session was opened (0 unenrolled). */
  authzGeneration: number;
  /**
   * The session protocol's minor this session speaks (the lower of the app's and the box's); absent outside a session.
   * What an older app can't read is left out of its answers (desk-display.md DK-161).
   */
  protocolMinor?: number;
  /**
   * The assistant acting for `account` in a turn for them (docs/decisions/assistant-settings.md): no device and no
   * session of its own, so `endpoint` is null; ops that need a device refuse it (`requireEnrolled`), the settings it
   * may change take it (`requirePerson`).
   */
  assistant?: { agentId: string };
  /**
   * A member the owner invited (Whombat members-channels.md): their person principal, its burrow and what they may do
   * with the assistant. Absent or null for the owner. A member's session resolves only the member allowlist, each op
   * checked again on its input (`member-guard.ts`), and follows only its own and the channels' topics.
   */
  member?: MemberSession | null;
  /**
   * Which screen binding a `display` endpoint has, resolved from the database (`house_room_screens` or `screens`):
   * `'room'` for a House room screen, `'desk'` for a personal desk screen, or `null` when neither row exists
   * (fails closed). Absent for non-display sessions.
   */
  screenKind?: 'desk' | 'room' | null;
  /**
   * The session's own key (its presence key), for what lasts only as long as the session: a native House setup left
   * open is cancelled when it closes. Absent outside a session.
   */
  sessionKey?: string;
  /**
   * A phone's presence-only key for one house (`house_presence_keys`): the session acts for nobody (`endpoint` and
   * `account` are null, so every way in that reads them refuses it) and may only report its person's Home or Away in
   * that house. Absent for every other session.
   */
  presenceReporter?: PresenceReporter;
}

/** What a presence-only key is bound to: one person in one house, through the device that registered it. */
export interface PresenceReporter {
  houseId: string;
  burrowId: string;
  principalId: string;
  /** The device whose session registered the key: revoking it takes the key with it. */
  parentEndpointId: string;
}

/** A session of a phone's presence-only key. */
export function isPresenceSession(
  p: Pick<SessionPrincipal, 'presenceReporter'>,
): p is { presenceReporter: PresenceReporter } {
  return p.presenceReporter !== undefined;
}

/**
 * Who a member's session is: read at the hello and again before each request, so a changed access or role holds at
 * once.
 */
export interface MemberSession {
  principalId: string;
  burrowId: string;
  access: MemberAccess;
  /** An admin: sees every channel, and the session also resolves the admin's ops (from an app that knows them). */
  admin: boolean;
}

/** A session of someone the owner invited. */
export function isMemberSession(p: Pick<SessionPrincipal, 'member'>): p is { member: MemberSession } {
  return p.member !== undefined && p.member !== null;
}

/** The principal the assistant's settings tools run an op as: the person's account, no device of its own. */
export function assistantPrincipal(account: AccountRow, agentId: string): SessionPrincipal {
  return {
    peerId: `assistant:${agentId}`,
    publicKey: '',
    endpoint: null,
    account,
    authzGeneration: account.authzGeneration,
    assistant: { agentId },
  };
}

export interface Identity {
  peerId: string;
  publicKey: string;
}

/** How a development enrolment is recorded (`enroll.dev`, HE-S187). */
export const DEVELOPMENT_ENROLLED_VIA: EndpointRow['enrolledVia'] = 'dev';

/** How a tablet or computer that became a screen (desk screen or House room screen) is enrolled. */
export const SCREEN_ENROLLED_VIA: EndpointRow['enrolledVia'] = 'display';

/** Any display endpoint (desk screen or House room screen): acts for no account and is never a person's device. */
export function isScreenEndpoint(row: Pick<EndpointRow, 'enrolledVia'> | null | undefined): boolean {
  return row?.enrolledVia === SCREEN_ENROLLED_VIA;
}

/** A session of any display endpoint (desk screen, House room screen, or an orphaned display key). */
export function isScreenSession(p: Pick<SessionPrincipal, 'endpoint'>): boolean {
  return isScreenEndpoint(p.endpoint);
}

/** A session of a personal desk screen (a `display` endpoint backed by a `screens` row). */
export function isDeskScreenSession(p: Pick<SessionPrincipal, 'endpoint' | 'screenKind'>): boolean {
  return isScreenEndpoint(p.endpoint) && p.screenKind === 'desk';
}

/** A session of a Whombat House room screen (a `display` endpoint backed by a `house_room_screens` row). */
export function isRoomScreenSession(p: Pick<SessionPrincipal, 'endpoint' | 'screenKind'>): boolean {
  return isScreenEndpoint(p.endpoint) && p.screenKind === 'room';
}

export const PAIRING_TTL_MS = 10 * 60_000;
export const KIT_CHALLENGE_TTL_MS = 30 * 60_000;
/** A recovery statement's `issuedAt` may be this far from the appliance's clock. */
export const RECOVERY_SKEW_MS = 5 * 60_000;
/** Claim attempts: per endpoint and overall, per hour. */
export const CLAIM_ATTEMPTS_PER_PEER = 5;
export const CLAIM_ATTEMPTS_TOTAL = 30;
/**
 * The longest a verdict on a claim's proof waits for the database. Verdicts run one after the other, and asking for
 * new letters at the box waits its turn among them: nothing there may wait for ever.
 */
export const VERDICT_WAIT_MS = 10_000;

/** A verdict's database work took longer than a verdict waits. */
export class VerdictWaitError extends SessionOpError {
  constructor(readonly what: string) {
    super('unavailable', 'This Whombat is busy. Try again in a moment.', { code: 'claim_busy' });
  }
}
/** Pairing codes an account may look up or approve per window (review L-4, MR-32). */
export const PAIRING_TRIES_PER_ACCOUNT = 10;
export const PAIRING_TRIES_WINDOW_MS = 10 * 60_000;
/** Pending pairing codes appliance-wide. */
export const MAX_PENDING_PAIRINGS = 256;
/** The next authorization generation: appliance-wide, so no two accounts share one (review I-3, MR-36). */
const nextGeneration = sql<number>`nextval('authz_generation_seq')`;

/** The claim code's normalization and hash are the contracts' (CT-29, provisioning NX-24). */
export { claimSecretHash, normalizeClaimSecret };

/**
 * The page a box names among its ways in: an HTTPS one first (its Tailscale name with HTTPS), else the first (its address
 * on the local network), null without any. One choice for every box, so a screen never points at the local network
 * while a secure address already opens.
 */
export function bestWayPage(ways: readonly DirectRoute[]): string | null {
  return ways.find((w) => w.web?.startsWith('https://'))?.web ?? ways[0]?.web ?? null;
}

/** A pairing code as the protocol shows it: `1234-5678`. */
export function pairingCode(): string {
  const digits = Array.from({ length: 8 }, () => String(randomInt(0, 10))).join('');
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

/** The WebAuthn relying party passkeys are verified for, or null where none can run (HE-S230). */
export interface PasskeyRelyingParty {
  rpId: string;
  origins: string[];
}

/** A revocation that committed: what its sessions and the person's other sessions are told. */
export interface Revocation {
  row: EndpointRow;
  generation: number;
  changed: boolean;
}

/**
 * Revokes `row` in `tx` (the caller holds the `whombat/endpoints` lock and checked who may): marked revoked without a
 * push handle, the account's generation moved, a signed `endpoint.revoked`. A revoked key keeps its row (the box refuses
 * the key by it), so the screen a `display` endpoint is doesn't go by the foreign key: it goes here, in the same commit,
 * so there is never a screen without its key nor a live screen key without its screen.
 */
export async function revokeEndpointIn(
  tx: Tx,
  services: Services,
  input: { row: EndpointRow; by: { accountId: string; endpointId: string | null }; now: Date },
): Promise<Revocation> {
  const { row, now } = input;
  const [revoked] = await tx
    .update(applianceEndpoints)
    .set({ revokedAt: now, revokedByAccountId: input.by.accountId, pushHandle: null })
    .where(eq(applianceEndpoints.id, row.id))
    .returning();
  await tx.delete(screens).where(eq(screens.endpointId, row.id));
  // The presence-only keys the device registered go with it.
  await tx.delete(housePresenceKeys).where(eq(housePresenceKeys.parentEndpointId, row.id));
  const [roomScreen] = await tx
    .select({ id: houseRoomScreens.id, principalId: houseRoomScreens.principalId })
    .from(houseRoomScreens)
    .where(eq(houseRoomScreens.endpointId, row.id));
  if (roomScreen) {
    await tx
      .update(principals)
      .set({ revokedAt: now })
      .where(and(eq(principals.id, roomScreen.principalId), isNull(principals.revokedAt)));
    await tx.delete(houseRoomScreens).where(eq(houseRoomScreens.id, roomScreen.id));
  }
  const [bumped] = await tx
    .update(accounts)
    .set({ authzGeneration: nextGeneration })
    .where(eq(accounts.id, row.accountId))
    .returning({ generation: accounts.authzGeneration });
  await appendApplianceEvent(tx, services.custody, {
    type: 'endpoint.revoked',
    actorAccountId: input.by.accountId,
    endpointId: input.by.endpointId,
    payload: { endpointId: row.id, accountId: row.accountId, peerId: row.peerId },
    at: now,
  });
  return { row: revoked ?? row, generation: bumped?.generation ?? 0, changed: true };
}

/**
 * After a revocation committed: the endpoint's sessions close at once, the person's other sessions learn their
 * generation moved, and the runtime reports it to control.
 */
export function announceRevocation(services: Services, r: Revocation): void {
  services.bus.control({
    type: 'endpoint.revoked',
    endpointId: r.row.id,
    accountId: r.row.accountId,
    generation: r.generation,
  });
  services.bus.control({ type: 'authz.changed', accountId: r.row.accountId, generation: r.generation });
}

/**
 * The person an op runs for: an enrolled device's account, or the assistant acting for them (`assistantPrincipal`).
 * For ops the assistant may run (assistant-settings.md); `agentId` names it in the signed event.
 */
export function requirePerson(p: SessionPrincipal): {
  account: AccountRow;
  endpointId: string | null;
  agentId: string | null;
} {
  if (isScreenSession(p)) throw new ApiError('forbidden', 'A screen shows its own screen and nothing else.');
  if (!p.account || (!p.endpoint && !p.assistant))
    throw new ApiError('unauthorized', 'Enroll this device first.');
  return { account: p.account, endpointId: p.endpoint?.id ?? null, agentId: p.assistant?.agentId ?? null };
}

export function requireEnrolled(p: SessionPrincipal): { endpoint: EndpointRow; account: AccountRow } {
  // Never reached through the session (a screen resolves only `screen` ops): a second wall all the same.
  if (isScreenSession(p)) throw new ApiError('forbidden', 'A screen shows its own screen and nothing else.');
  if (!p.endpoint || !p.account) throw new ApiError('unauthorized', 'Enroll this device first.');
  return { endpoint: p.endpoint, account: p.account };
}
