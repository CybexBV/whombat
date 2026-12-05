/** What every part of the trust service shares: its state, principals, the appliance state row and the client floor. */

import { isMemberAccountEmail } from '@whombat/core/domain';
import type { ClaimMethod } from '@whombat/protocol/claim';
import { type DirectRoute, HOSTED_APP_ORIGIN, MEMBERS_MINOR } from '@whombat/protocol/session';
import { ClientFloor } from '@whombat/release';
import { and, asc, eq } from 'drizzle-orm';
import { readingBack } from '../commit/scope';
import { managedAppOrigin, managedPasskeyRelyingParty } from '../config';
import type { Tx } from '../db/client';
import {
  accounts,
  applianceEndpoints,
  applianceState,
  applianceStateColumns,
  type EndpointPlatform,
  housePresenceKeys,
  houseRoomScreens,
  houses,
  principals,
  screens,
} from '../db/schema/index';
import { dbWrite, dbWriteNow } from '../db/writes';
import { ApiError, forbidden } from '../lib/errors';
import { isMemberRow, memberSessionOf } from '../members/session';
import type { Services } from '../services';
import { appendApplianceEvent, localId } from './audit';
import { BoxPasskeyService } from './box-passkeys';
import { ClaimCeremony } from './claim';
import { DisplayRequests } from './display-requests';
import { registeredAtControl } from './link/origin';
import type { OwnAddressService } from './own-address/state';
import { PasskeyService } from './passkeys';
import { PersonalPasskeyService } from './personal-passkeys';
import type { ManagerPort } from './ports';
import type { ControlPush } from './push';
import { DbScreenSignInStore, ScreenSignInService } from './screen-signin';
import {
  type AccountRow,
  type EndpointRow,
  type Identity,
  isMemberSession,
  isScreenEndpoint,
  type MemberSession,
  type PasskeyRelyingParty,
  type SessionPrincipal,
  VERDICT_WAIT_MS,
} from './trust';
import type { TrustService } from './trust-service';

/**
 * A wrong try counted in memory. `late`: the try's own write still runs after its verdict stopped waiting for it; it
 * settles once that write ended, and the try is then gone from memory when the write was kept, so it is never written
 * twice.
 */
export interface UncountedTry {
  method: ClaimMethod;
  peerId: string;
  at: Date;
  late?: Promise<void>;
}

export const STATE_ID = 1;

/** A trust error: the session error code, and the application code in `details.code` (CT-21, APP_ERROR_CODES). */
export const trustError = (
  code: 'forbidden' | 'conflict' | 'rate_limited' | 'expired' | 'not_found' | 'unauthorized',
  message: string,
  app?: string,
) => new ApiError(code, message, app ? { details: { code: app } } : {});

export abstract class TrustBase {
  /** The console letters, lookup lease and console file (CC-01, CC-03, CC-08). */
  readonly ceremony: ClaimCeremony;
  /** Called once a claim committed. */
  onClaimed: (() => Promise<void>) | null = null;
  /** Passkeys that open this Whombat (docs/decisions/passkeys.md). */
  readonly passkeys: PasskeyService;
  /** Passkeys for the box's own host (own-address.md). */
  readonly boxPasskeys: BoxPasskeyService;
  /** Your passkey, under the own-address zone, for every Whombat you're in (one-passkey.md). */
  readonly personalPasskeys: PersonalPasskeyService;
  /** Sign in at the box: six letters on its screen let a device in (signin-at-box BX-02…BX-07). */
  readonly screen: ScreenSignInService;
  /** Devices waiting to become a screen, with the letters they show (desk-display.md DK-146): memory only. */
  readonly display = new DisplayRequests();
  /**
   * A box claimed on its own pages (hermes-engine.md HE-58; whombat-link.md LNK-01): every box but one control registered
   * before Link. Claimed on its own page (`enroll.claim.local*`), nothing reported to control, no hosted app.
   */
  readonly community: boolean;
  /** The box's direct ways, best first (the boot sets them; links need one, HE-S212). */
  ways: () => readonly DirectRoute[] = () => [];
  /**
   * Where passkeys are verified (PK-02): the hosted UI's name on a commercial box; on a community box its Tailscale name
   * while that has HTTPS, else none (the boot sets it, HE-S230).
   */
  relyingParty: () => PasskeyRelyingParty | null;
  /** The box's own address (own-address.md): the A3 flag and the claim link; null on a community box. */
  ownAddress: OwnAddressService | null = null;
  /** Configured hosted app origin (`WHOMBAT_APP_URL`), defaulting to `https://app.whombat.com`. */
  hostedAppOrigin(): string {
    const url = this.services.config.WHOMBAT_APP_URL;
    return url ? new URL(url).origin : HOSTED_APP_ORIGIN;
  }

  /** The last verdict on a claim's proof still being given: the next one waits for it (`oneVerdict`). */
  protected verdicts: Promise<unknown> = Promise.resolve();
  /** How long a verdict waits for the database (`VERDICT_WAIT_MS`; tests shorten it). */
  verdictWaitMs = VERDICT_WAIT_MS;
  /** Wrong tries the database didn't take: they count toward the wait all the same, and are written when it works again. */
  protected uncounted: UncountedTry[] = [];
  /** The last-seen write still running for each endpoint (`markSeen`). */
  private readonly seenWrites = new Map<string, Promise<void>>();
  /**
   * New letters were asked for at the box (the runtime closes the sessions of devices nobody let in, so what held
   * their places before the person came holds none).
   */
  onNewLetters: (() => void) | null = null;

  constructor(
    protected readonly services: Services,
    protected readonly manager: ManagerPort,
    /** The appliance content PeerId (recovery statements and kit confirmations are bound to it). */
    readonly appliancePeerId: string,
    /** Push to the person's endpoints (security notices). */
    readonly push: Pick<ControlPush, 'forAccounts' | 'security'> | null = null,
  ) {
    this.community = !registeredAtControl(services.config);
    // A community box has none until the boot knows its Tailscale name (HE-S219).
    this.relyingParty = this.community ? () => null : () => managedPasskeyRelyingParty(services.config);
    this.ceremony = new ClaimCeremony(services);
    // Only the whole service is ever made (its parts are abstract), so this is one.
    const service = this as unknown as TrustService;
    this.passkeys = new PasskeyService(services, service);
    this.boxPasskeys = new BoxPasskeyService(services, service, manager);
    this.personalPasskeys = new PersonalPasskeyService(services, service, manager);
    this.screen = new ScreenSignInService(new DbScreenSignInStore(services, service), this.ceremony, {
      appliancePeerId,
      clock: () => services.clock(),
      log: services.log,
    });
  }

  protected get db() {
    return this.services.db;
  }

  protected now(): Date {
    return this.services.clock();
  }

  /* Principals ---------------------------------------------------------------------------------- */

  /** Resolves whether a `display` endpoint belongs to a House room screen, a personal desk screen, or neither (fail closed). */
  private async resolveScreenKind(endpointId: string): Promise<'desk' | 'room' | null> {
    const [roomRow] = await this.db
      .select({ id: houseRoomScreens.id })
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.endpointId, endpointId))
      .limit(1);
    if (roomRow) return 'room';
    const [deskRow] = await this.db
      .select({ id: screens.id })
      .from(screens)
      .where(and(eq(screens.endpointId, endpointId), eq(screens.kind, 'device')))
      .limit(1);
    if (deskRow) return 'desk';
    return null;
  }

  /**
   * The endpoint and account behind a Noise identity (revoked endpoints count as unknown: MA-04). `client`, the build a
   * session's hello named, is kept on the endpoint with when it was last seen.
   */
  async identify(
    peerId: string,
    publicKey: string,
    client?: { build: string },
    options?: { recordSeen?: boolean },
  ): Promise<SessionPrincipal & { revoked: boolean }> {
    const none = { peerId, publicKey, endpoint: null, account: null, authzGeneration: 0 };
    const [endpoint] = await this.db
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.peerId, peerId));
    if (!endpoint) {
      const presenceReporter = await this.presenceReporterOf(peerId, publicKey);
      return presenceReporter ? { ...none, presenceReporter, revoked: false } : { ...none, revoked: false };
    }
    if (endpoint.publicKey !== publicKey) return { ...none, revoked: false };
    if (endpoint.revokedAt) return { ...none, revoked: true };
    const [account] = await this.db.select().from(accounts).where(eq(accounts.id, endpoint.accountId));
    if (!account) return { ...none, revoked: true };
    const screen = isScreenEndpoint(endpoint);
    // A removed member's devices were revoked with the removal; one that somehow wasn't is refused all the same.
    const member = screen ? null : await memberSessionOf(this.db, account.id);
    if (member === 'removed') return { ...none, revoked: true };
    const screenKind = screen ? await this.resolveScreenKind(endpoint.id) : undefined;
    if (options?.recordSeen !== false) this.markSeen(endpoint.id, this.now(), client?.build);
    return {
      peerId,
      publicKey,
      endpoint,
      // A screen acts for nobody: whatever reads the session's account to act for the person finds none, so a way in
      // that forgot to check the channel still refuses it.
      account: screen ? null : account,
      authzGeneration: account.authzGeneration,
      member,
      ...(screen ? { screenKind } : {}),
      revoked: false,
    };
  }

  /**
   * The house a phone's presence-only key reports for, while the device that registered it is still the person's (not
   * revoked, not a screen, the member not removed). Anything else is an unknown key: the phone's session then lands on
   * the enrolment channel, which tells it the key is gone, and its report waits until the phone is unlocked.
   */
  private async presenceReporterOf(
    peerId: string,
    publicKey: string,
  ): Promise<SessionPrincipal['presenceReporter'] | null> {
    const [row] = await this.db
      .select({
        publicKey: housePresenceKeys.publicKey,
        houseId: housePresenceKeys.houseId,
        burrowId: houses.burrowId,
        principalId: housePresenceKeys.principalId,
        parentEndpointId: housePresenceKeys.parentEndpointId,
        parentAccountId: applianceEndpoints.accountId,
        parentRevokedAt: applianceEndpoints.revokedAt,
        parentVia: applianceEndpoints.enrolledVia,
        personAccountId: principals.accountId,
        personBurrowId: principals.burrowId,
        personRevokedAt: principals.revokedAt,
        personRemovedAt: principals.memberRemovedAt,
      })
      .from(housePresenceKeys)
      .innerJoin(houses, eq(houses.id, housePresenceKeys.houseId))
      .innerJoin(applianceEndpoints, eq(applianceEndpoints.id, housePresenceKeys.parentEndpointId))
      .innerJoin(principals, eq(principals.id, housePresenceKeys.principalId))
      .where(eq(housePresenceKeys.peerId, peerId));
    if (!row || row.publicKey !== publicKey) return null;
    if (row.parentRevokedAt || isScreenEndpoint({ enrolledVia: row.parentVia })) return null;
    if (
      row.personAccountId !== row.parentAccountId ||
      row.personBurrowId !== row.burrowId ||
      row.personRevokedAt ||
      row.personRemovedAt
    )
      return null;
    return {
      houseId: row.houseId,
      burrowId: row.burrowId,
      principalId: row.principalId,
      parentEndpointId: row.parentEndpointId,
    };
  }

  /**
   * Keeps when an endpoint was last seen (and its app build) in the background: a backup's hold of writes can outlast
   * the app's handshake timeout, and a session must not fail to open over a bookkeeping row. One endpoint's writes run
   * in turn, so an older hello never overwrites a newer one; a write that fails is logged and dropped.
   */
  private markSeen(endpointId: string, at: Date, build: string | undefined): void {
    const before = this.seenWrites.get(endpointId) ?? Promise.resolve();
    const write = before
      .then(() =>
        dbWrite(this.db, (w) =>
          w
            .update(applianceEndpoints)
            .set({ lastSeenAt: at, ...(build !== undefined ? { appBuild: build } : {}) })
            .where(eq(applianceEndpoints.id, endpointId)),
        ),
      )
      .then(
        () => undefined,
        (err: unknown) =>
          this.services.log.warn({ err, endpointId }, 'could not keep when a device was last seen'),
      )
      .finally(() => {
        if (this.seenWrites.get(endpointId) === write) this.seenWrites.delete(endpointId);
      });
    this.seenWrites.set(endpointId, write);
  }

  /** Resolves once every last-seen write asked for so far ended (tests, shutdown). */
  async seenWritten(): Promise<void> {
    while (this.seenWrites.size > 0) await Promise.all(this.seenWrites.values());
  }

  /**
   * Re-checks a session's principal before each request (permission recheck at execution): the endpoint was
   * revoked, or the account's authorization generation moved.
   */
  async recheck(
    principal: SessionPrincipal,
  ): Promise<
    | { ok: true; member?: MemberSession; screenKind?: 'desk' | 'room' | null }
    | { ok: false; reason: 'revoked' | 'authz_changed'; generation: number }
  > {
    // A presence-only key is read again: a revocation or stopped sharing may have taken it since the hello.
    if (principal.presenceReporter) {
      const again = await this.presenceReporterOf(principal.peerId, principal.publicKey);
      return again ? { ok: true } : { ok: false, reason: 'revoked', generation: 0 };
    }
    // Every enrolled endpoint, a screen's (which has no account on its session) too.
    if (!principal.endpoint) return { ok: true };
    const [row] = await this.db
      .select({ revokedAt: applianceEndpoints.revokedAt, gen: accounts.authzGeneration })
      .from(applianceEndpoints)
      .innerJoin(accounts, eq(accounts.id, applianceEndpoints.accountId))
      .where(eq(applianceEndpoints.id, principal.endpoint.id));
    if (!row || row.revokedAt) return { ok: false, reason: 'revoked', generation: row?.gen ?? 0 };
    if (row.gen !== principal.authzGeneration)
      return { ok: false, reason: 'authz_changed', generation: row.gen };
    // If a room screen's binding row disappeared while its session was open, drop its room-screen scope at once.
    if (principal.screenKind === 'room') {
      const [roomRow] = await this.db
        .select({ id: houseRoomScreens.id })
        .from(houseRoomScreens)
        .where(eq(houseRoomScreens.endpointId, principal.endpoint.id))
        .limit(1);
      if (!roomRow) return { ok: true, screenKind: null };
    }
    // A member's access is read again (the owner may have changed it since the last request), and a removal ends the
    // session even before its revocation reached it.
    if (isMemberSession(principal)) {
      const member = await memberSessionOf(this.db, principal.endpoint.accountId);
      if (member === null || member === 'removed')
        return { ok: false, reason: 'revoked', generation: row.gen };
      return { ok: true, member };
    }
    return { ok: true };
  }

  /** The account as the protocol's `PrincipalSummary` names it (CT-16): the account and its burrow principals. */
  async principalSummary(account: AccountRow, protocolMinor?: number) {
    const rows = await this.db
      .select({
        burrowId: principals.burrowId,
        principalId: principals.id,
        memberAccess: principals.memberAccess,
        memberRole: principals.memberRole,
      })
      .from(principals)
      .where(and(eq(principals.accountId, account.id), eq(principals.kind, 'person')))
      .orderBy(asc(principals.createdAt))
      .limit(256);
    // Whether it is the owner or a member: only an app that knows members reads it.
    const roles = protocolMinor === undefined || protocolMinor >= MEMBERS_MINOR;
    return {
      accountId: account.id,
      // A member's made-up address is never shown, not even as a name.
      name: (account.name || (isMemberAccountEmail(account.email) ? 'Member' : account.email)).slice(0, 120),
      principals: rows.map((r) => ({
        burrowId: r.burrowId,
        principalId: r.principalId,
        ...(roles ? { role: isMemberRow(r) ? ('member' as const) : ('owner' as const) } : {}),
        // An admin's session also resolves the admin's ops: their app offers them.
        ...(roles && isMemberRow(r) && r.memberRole === 'admin' ? { admin: true } : {}),
      })),
    };
  }

  /** @internal (re-enrollment) */
  endpointSummary(row: EndpointRow, current: string | null) {
    return {
      endpointId: row.id,
      peerId: row.peerId,
      label: row.label,
      platform: row.platform,
      accountId: row.accountId,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      current: row.id === current,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      // A community box has no control to tell: the box refusing the key is all there is (HE-S232).
      revocation: !row.revokedAt
        ? ('none' as const)
        : row.revocationReportedAt || this.community
          ? ('applied' as const)
          : ('pending' as const),
    };
  }

  /** `EnrolledOutput` for an endpoint that was just enrolled (the session's own). */
  /** @internal (re-enrollment) */
  async enrolledOutput(endpointId: string) {
    // The enrollment committed: this only reads it back (command-safety.md CS-12).
    readingBack();
    const [row] = await this.db
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, endpointId));
    if (!row) throw new Error('enrolled endpoint missing');
    const [account] = await this.db.select().from(accounts).where(eq(accounts.id, row.accountId));
    if (!account) throw new Error('enrolled account missing');
    return {
      ...(await this.principalSummary(account)),
      endpoint: this.endpointSummary(row, row.id),
      authzGeneration: account.authzGeneration,
    };
  }

  /* Appliance state ----------------------------------------------------------------------------- */

  protected async state(tx: Tx | Services['db'] = this.db) {
    const read = async () =>
      (await tx.select(applianceStateColumns).from(applianceState).where(eq(applianceState.id, STATE_ID)))[0];
    // The row is made once, on a box's first start; every other call only reads it. A claim's verdict reads it and
    // never waits for the database, so making it doesn't wait for a backup's hold either: it touches no files.
    let row = await read();
    if (!row) {
      await dbWriteNow(tx, (w) => w.insert(applianceState).values({ id: STATE_ID }).onConflictDoNothing());
      row = await read();
    }
    if (!row) throw new Error('appliance state missing');
    return row;
  }

  /**
   * A backup restored onto another box (a reinstall gets a new device id from control): the database is claimed but
   * names the old box's device id. The box takes its own id, so links name its page, and the claim time becomes now.
   * Returns the old device id when it changed, else null. `beforeAdopt` runs first, each time the id is about
   * to change: what belonged to the old box goes before this one takes its id, so a stop in between does it again.
   */
  async adoptDeviceId(
    record: { deviceId: string; secretHash: string | null },
    options: { beforeAdopt?: (old: string) => Promise<void> } = {},
  ): Promise<string | null> {
    const state = await this.state();
    if (!state.claimConsumedAt || !state.claimDeviceId || state.claimDeviceId === record.deviceId)
      return null;
    await options.beforeAdopt?.(state.claimDeviceId);
    const now = this.now();
    await dbWrite(this.db, (w) =>
      w
        .update(applianceState)
        .set({
          claimDeviceId: record.deviceId,
          claimSecretHash: record.secretHash,
          claimConsumedAt: now,
          updatedAt: now,
        })
        .where(eq(applianceState.id, STATE_ID)),
    );
    return state.claimDeviceId;
  }

  /* Client security floor (CT-53, MR-41) ------------------------------------------------------------- */

  /** The running release's client floor (null: none), as the manager last reported it. */
  clientFloor: ClientFloor | null = null;

  /** Reads the floor kept across restarts (before the first `hello`). */
  async loadClientFloor(): Promise<ClientFloor | null> {
    const parsed = ClientFloor.safeParse((await this.state()).clientFloor);
    this.clientFloor = parsed.success ? parsed.data : null;
    return this.clientFloor;
  }

  /**
   * The manager's facts (`POST /facts`): `update` present → its `clientFloor` (absent = the running tuple has none);
   * `update` null → no update facts, the last floor stays.
   */
  async setClientFloor(floor: ClientFloor | null | undefined): Promise<void> {
    if (floor === undefined) return;
    if (JSON.stringify(floor) === JSON.stringify(this.clientFloor)) return;
    this.clientFloor = floor;
    await this.state();
    await dbWrite(this.db, (w) =>
      w
        .update(applianceState)
        .set({ clientFloor: floor, updatedAt: this.now() })
        .where(eq(applianceState.id, STATE_ID)),
    );
  }

  /** The manager's physical claim window (MA-04 §3): required or not, and open until when. */
  async setClaimWindow(input: { required: boolean; openUntil: Date | null }): Promise<void> {
    await this.state();
    await dbWrite(this.db, (w) =>
      w
        .update(applianceState)
        .set({
          claimWindowRequired: input.required ? 1 : 0,
          claimWindowUntil: input.openUntil,
          updatedAt: this.now(),
        })
        .where(eq(applianceState.id, STATE_ID)),
    );
  }

  /**
   * Where the server's links point on this appliance (parity G-10, MR-45): the hosted UI at
   * `/appliances/<device id>` (provisioning's device id); the hosted UI's origin alone until provisioning names
   * the device. `WHOMBAT_APP_URL` is required (the server refuses to boot without it); there are no relative links.
   */
  async refreshLinks(): Promise<string | null> {
    const deviceId = (await this.state()).claimDeviceId;
    let app: string;
    try {
      app = managedAppOrigin(this.services.config);
    } catch (err) {
      // A community box before it knows its own page (HE-S202): no links yet; the boot reads them again.
      if (!this.community) throw err;
      this.services.links.managedBase = null;
      return null;
    }
    this.services.links.managedBase =
      deviceId && !this.community ? `${app}/appliances/${encodeURIComponent(deviceId)}` : app;
    return this.services.links.managedBase;
  }

  async isClaimed(): Promise<boolean> {
    return (await this.state()).claimConsumedAt !== null;
  }

  /** @internal (re-enrollment) */
  async insertEndpoint(
    tx: Tx,
    input: {
      identity: Identity;
      accountId: string;
      endpoint: { label: string; platform: EndpointPlatform };
      via: EndpointRow['enrolledVia'];
      by: string | null;
      at: Date;
      /** The passkey that enrolls it (`via: 'passkey'`, PK-05): stored, and named in `endpoint.enrolled`. */
      passkeyId?: string;
    },
  ): Promise<string> {
    const [existing] = await tx
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.peerId, input.identity.peerId));
    if (existing?.revokedAt)
      throw forbidden(
        'This device key was revoked on this appliance. Reset the app’s storage to get a new key.',
      );
    if (existing) throw trustError('conflict', 'This device is already enrolled.', 'endpoint_enrolled');
    const id = localId('ep');
    await tx.insert(applianceEndpoints).values({
      id,
      peerId: input.identity.peerId,
      publicKey: input.identity.publicKey,
      accountId: input.accountId,
      label: input.endpoint.label,
      platform: input.endpoint.platform,
      enrolledVia: input.via,
      enrolledByEndpointId: input.by,
      createdAt: input.at,
      lastSeenAt: input.at,
      enrolledPasskeyId: input.passkeyId ?? null,
    });
    await appendApplianceEvent(tx, this.services.custody, {
      type: 'endpoint.enrolled',
      actorAccountId: input.accountId,
      endpointId: id,
      payload: {
        endpointId: id,
        accountId: input.accountId,
        peerId: input.identity.peerId,
        via: input.via,
        by: input.by,
        platform: input.endpoint.platform,
        // `PasskeyEnrolledAuditDetail` (CT-282).
        ...(input.passkeyId ? { credentialId: input.passkeyId } : {}),
      },
      at: input.at,
    });
    return id;
  }
}
