/**
 * A touch before a person's passkeys change (docs/decisions/passkeys.md PK-15; contracts `session/passkey-change.ts`): the one
 * place that says whether a passkey may be added, and what a removal without a touch costs.
 *
 * - **Adding.** An account with a passkey for the hosted app (app.whombat.com) here confirms with one it already has before
 *   another is added, whatever kind it is and whichever way it comes: `passkey.register`, `passkey.link`,
 *   `personalPasskey.register`, `personalPasskey.link` and `boxPasskey.register` all ask `allowNew` in the transaction that
 *   saves the passkey. Linking one that is here already adds nothing and asks nothing.
 * - **Removing** is always possible, at once: someone who lost a passkey must be able to. When the account's last one for the
 *   hosted app goes without a touch, the next can be added a day later, and the person's devices hear of it. A removal
 *   confirmed with a touch leaves no wait. Nor does one in the account's first day here, while the person is setting up.
 * - **The touch** (`passkey.confirm.begin`, `passkey.confirm`): any live passkey of the account that works where the session is.
 *   Its challenge names the nonce, this Whombat, the device and the exact change. It counts once, for that change, in that
 *   session, for five minutes, and only while the passkey touched is still the account's.
 *
 * Both are decided under the account's passkeys lock (`lockForNew`), so two changes at once can't each go by what the other
 * is about to undo. The wait is the account's, not a passkey's: a removed passkey's row can be taken over (OPK-S04).
 */
import { randomBytes } from 'node:crypto';
import { buildStepUpOptions } from '@whombat/box-link/passkeys';
import {
  HOSTED_APP_RP_ID,
  PASSKEY_CONFIRM_TTL_S,
  PASSKEY_WAIT_S,
  type PasskeyChange,
  type PasskeyConfirmBeginOutput,
  PERSONAL_PASSKEY_RP_ID,
  passkeyChangeChallengeBase64url,
  type WebAuthnAuthenticationResponse,
} from '@whombat/protocol/session';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { accounts, appliancePasskeys } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import type { SessionScope } from './claim';
import { arrivalHost, type SessionTransport } from './direct/transport';
import {
  logPasskeyRefusal,
  markPasskeyRefusalLogged,
  type PasskeyRefusalReason,
} from './passkey-refusal-log';
import { type PasskeyRow, passkeyInvalid } from './passkeys';
import { requireEnrolled, type SessionPrincipal } from './trust';
import type { TrustService } from './trust-service';

const CONFIRM_TTL_MS = PASSKEY_CONFIRM_TTL_S * 1000;
export const PASSKEY_WAIT_MS = PASSKEY_WAIT_S * 1000;
/** How long the browser or the phone may wait for the person's touch. */
const TOUCH_TIMEOUT_MS = 120_000;
/** A yes not used yet still answers a begin while this much of its time is left: enough to make a passkey. */
const YES_LEFT_MS = TOUCH_TIMEOUT_MS + 30_000;
/** A wait that ends further ahead than this was written while the clock was wrong: it holds nobody up. */
const WAIT_SANE_MS = 7 * 24 * 60 * 60 * 1000;

/** The live `passkey.confirm.begin` of one session: what its touch must say yes to. */
export interface PasskeyConfirmBegin {
  nonce: string;
  change: PasskeyChange;
  accountId: string;
  endpointId: string;
  /** Who checks the touch: the hosted app's passkeys, or the ones for this Whombat's own page. */
  verify: 'hosted' | 'box';
  expiresAt: Date;
}

/** A touch that counts, for one change in this session. */
export interface PasskeyConfirmed {
  change: PasskeyChange;
  accountId: string;
  endpointId: string;
  /** The passkey touched: once it is removed, its yes is gone too. */
  credentialId: string;
  expiresAt: Date;
}

const sameChange = (a: PasskeyChange, b: PasskeyChange) =>
  a.do === 'add' ? b.do === 'add' : b.do === 'remove' && a.id === b.id;

/** A new passkey without the touch it needs (`passkey_required`). */
export const passkeyRequired = () =>
  new ApiError('forbidden', 'Confirm with a passkey you already have first.', {
    details: { code: 'passkey_required' },
  });
/** A new passkey while the last one's removal still holds it up (`passkey_wait`). */
export const passkeyWait = (until: Date) =>
  new ApiError(
    'not_allowed',
    'Your last passkey was removed without using it. A new one can be added a day after that.',
    { details: { code: 'passkey_wait', until: until.toISOString() } },
  );

/** One RP ID a touch can be asked under where a session is, and who checks it. */
interface Way {
  verify: 'hosted' | 'box';
  rpId: string;
}

type Db = Tx | Services['db'];

export class PasskeyChangeService {
  constructor(
    private readonly services: Services,
    private readonly trust: TrustService,
  ) {}

  private get db() {
    return this.services.db;
  }

  private now(): Date {
    return this.services.clock();
  }

  /* Which passkeys count, and which work where ------------------------------------------------------------------- */

  /**
   * Whether a passkey is one for the hosted app: under its RP ID, or an older one without one, whose RP is this
   * Whombat's own (on a commercial Whombat the hosted app's, on a community one its Tailscale name).
   */
  private isHosted(row: Pick<PasskeyRow, 'rpId'>): boolean {
    return row.rpId === HOSTED_APP_RP_ID || (row.rpId === null && !this.trust.community);
  }

  /** The account's live passkeys for the hosted app. */
  private async hostedLive(db: Db, accountId: string): Promise<string[]> {
    const rows = await db
      .select({ id: appliancePasskeys.id, rpId: appliancePasskeys.rpId })
      .from(appliancePasskeys)
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)));
    return rows.filter((r) => this.isHosted(r)).map((r) => r.id);
  }

  /**
   * The RP IDs a touch can be asked under in this session, best first. A page asks only for passkeys of its own site: the
   * hosted app's, a community Whombat's Tailscale name, or on this Whombat's own page `whombat.app` and then its host. The
   * phone apps, and a page through the relay, use the hosted app's.
   */
  private ways(transport: SessionTransport | undefined): Way[] {
    const party = this.trust.relyingParty();
    const page = transport?.via === 'direct' ? transport.page : null;
    if (page && !page.secureContext) return [];
    // A community Whombat's Tailscale name works on its page there, never in the apps.
    const partyHere =
      party && (page ? party.origins.includes(page.origin) : !this.trust.community) ? [party.rpId] : [];
    if (!page || this.trust.personalPasskeys.isHostedOrigin(page.origin))
      return [...new Set([HOSTED_APP_RP_ID, ...partyHere])].map((rpId) => ({ verify: 'hosted', rpId }));
    if (partyHere.length) return partyHere.map((rpId) => ({ verify: 'hosted', rpId }));
    // An open stream arrived at no host: a page of the box's own never opened it, whatever its origin says.
    const host = arrivalHost(transport) ?? this.trust.ownAddress?.host();
    const open = transport?.via === 'direct' && transport.door === 'open';
    if (!host || open || page.origin !== `https://${host}`) return [];
    return [
      { verify: 'box', rpId: PERSONAL_PASSKEY_RP_ID },
      { verify: 'box', rpId: host },
    ];
  }

  /** The account's live passkeys that can be touched in this session, under one RP ID; null where none can. */
  private async usableHere(accountId: string, transport: SessionTransport | undefined) {
    const party = this.trust.relyingParty()?.rpId;
    for (const way of this.ways(transport)) {
      const under = eq(appliancePasskeys.rpId, way.rpId);
      const rows = await this.db
        .select({ id: appliancePasskeys.id, transports: appliancePasskeys.transports })
        .from(appliancePasskeys)
        .where(
          and(
            eq(appliancePasskeys.accountId, accountId),
            isNull(appliancePasskeys.removedAt),
            // An older one without an RP ID is under this Whombat's relying party.
            way.verify === 'hosted' && way.rpId === party ? or(under, isNull(appliancePasskeys.rpId)) : under,
          ),
        )
        .orderBy(desc(appliancePasskeys.createdAt));
      if (rows.length) return { ...way, rows };
    }
    return null;
  }

  /* The wait after a removal without a touch ---------------------------------------------------------------------- */

  private async account(db: Db, accountId: string) {
    const [row] = await db
      .select({ createdAt: accounts.createdAt, waitUntil: accounts.passkeyWaitUntil })
      .from(accounts)
      .where(eq(accounts.id, accountId));
    return row ?? null;
  }

  private waitOf(row: { waitUntil: Date | null } | null, now: Date): Date | null {
    const ahead = (row?.waitUntil?.getTime() ?? 0) - now.getTime();
    return row?.waitUntil && ahead > 0 && ahead <= WAIT_SANE_MS ? row.waitUntil : null;
  }

  /** From when the account can add a passkey again, while it has none to confirm with; null: now. */
  async addFrom(accountId: string): Promise<Date | null> {
    const wait = this.waitOf(await this.account(this.db, accountId), this.now());
    return wait && !(await this.hostedLive(this.db, accountId)).length ? wait : null;
  }

  /** Whether removing this passkey without a touch makes the next one wait. */
  private async removalWaits(db: Db, accountId: string, row: Pick<PasskeyRow, 'id' | 'rpId'>, now: Date) {
    if (!this.isHosted(row)) return false;
    if ((await this.hostedLive(db, accountId)).some((id) => id !== row.id)) return false;
    const account = await this.account(db, accountId);
    // The account's first day: still setting up, and nothing yet to protect the way later days have.
    return !account || now.getTime() - account.createdAt.getTime() >= PASSKEY_WAIT_MS;
  }

  /* The touch ---------------------------------------------------------------------------------------------------- */

  /**
   * `passkey.confirm.begin {change}`: what comes before the change; for a touch, this session's nonce and its options. A
   * touch given a moment ago for the same change and not used yet (making the passkey was dismissed, say) still counts.
   */
  async begin(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: { change: PasskeyChange },
  ): Promise<PasskeyConfirmBeginOutput> {
    const { account, endpoint } = requireEnrolled(viewer);
    if (!session) throw new ApiError('bad_request', 'Confirm with a passkey over a session.');
    const { change } = input;
    const now = this.now();
    const by = { accountId: account.id, endpointId: endpoint.id };
    const yes = session.passkeyConfirmed ?? null;
    session.passkeyConfirmBegin = null;
    if (
      yes &&
      sameChange(yes.change, change) &&
      (await this.stands(this.db, yes, { ...by, at: new Date(now.getTime() + YES_LEFT_MS) }))
    )
      return { ask: 'nothing', nonce: null, options: null, until: null };
    session.passkeyConfirmed = null;
    let until: Date | null = null;
    if (change.do === 'remove') {
      const [row] = await this.db
        .select()
        .from(appliancePasskeys)
        .where(and(eq(appliancePasskeys.id, change.id), isNull(appliancePasskeys.removedAt)));
      if (!row || row.accountId !== account.id || !(await this.removalWaits(this.db, account.id, row, now)))
        return { ask: 'nothing', nonce: null, options: null, until: null };
    } else if (!(await this.hostedLive(this.db, account.id)).length) {
      until = this.waitOf(await this.account(this.db, account.id), now);
      if (!until) return { ask: 'nothing', nonce: null, options: null, until: null };
    }
    const here = await this.usableHere(account.id, session.transport);
    const nonce = randomBytes(32).toString('hex');
    const options =
      here &&
      buildStepUpOptions({
        challenge: passkeyChangeChallengeBase64url({
          nonce,
          appliance: this.trust.appliancePeerId,
          endpoint: viewer.peerId,
          change,
        }),
        rpId: here.rpId,
        credentials: here.rows,
        timeout: TOUCH_TIMEOUT_MS,
      });
    if (!here || !options)
      return until
        ? { ask: 'wait', nonce: null, options: null, until: until.toISOString() }
        : { ask: 'elsewhere', nonce: null, options: null, until: null };
    session.passkeyConfirmBegin = {
      nonce,
      change,
      ...by,
      verify: here.verify,
      expiresAt: new Date(now.getTime() + CONFIRM_TTL_MS),
    };
    return { ask: 'touch', nonce, options, until: null };
  }

  /**
   * `passkey.confirm {nonce, response}`: uses up the begin whatever happens, checks the touch as a step-up (a live passkey
   * of this account, its RP ID, origin, user verification, signature and counter) against this session's challenge, and
   * keeps the yes for the one change it names. “Only passkeys that stay on one device” doesn't count here: a passkey
   * that may no longer sign in still says who is asking, and leaving it out would let the setting lift the question.
   */
  async confirm(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: { nonce: string; response: WebAuthnAuthenticationResponse },
  ): Promise<{ ok: true }> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = session?.passkeyConfirmBegin ?? null;
    if (session) session.passkeyConfirmBegin = null;
    const now = this.now();
    if (
      !session ||
      !begin ||
      begin.nonce !== input.nonce ||
      begin.expiresAt <= now ||
      begin.accountId !== account.id ||
      begin.endpointId !== endpoint.id
    )
      throw this.refuse(
        !begin
          ? 'begin_invalid'
          : begin.nonce !== input.nonce
            ? 'nonce_mismatch'
            : begin.expiresAt <= now
              ? 'begin_expired'
              : 'begin_invalid',
        viewer,
        session,
        input.response,
      );
    const challenge = () =>
      passkeyChangeChallengeBase64url({
        nonce: begin.nonce,
        appliance: this.trust.appliancePeerId,
        endpoint: viewer.peerId,
        change: begin.change,
      });
    const { transport } = session;
    const passkeys = begin.verify === 'box' ? this.trust.boxPasskeys : this.trust.passkeys;
    const ok = await passkeys.confirmChange(account.id, input.response, challenge, transport);
    // The check logged its own reason.
    if (!ok) throw markPasskeyRefusalLogged(passkeyInvalid());
    session.passkeyConfirmed = {
      change: begin.change,
      accountId: account.id,
      endpointId: endpoint.id,
      credentialId: input.response.id,
      expiresAt: new Date(this.now().getTime() + CONFIRM_TTL_MS),
    };
    return { ok: true };
  }

  private refuse(
    reason: PasskeyRefusalReason,
    viewer: SessionPrincipal,
    session: SessionScope | null,
    response: WebAuthnAuthenticationResponse,
  ): ApiError {
    logPasskeyRefusal(this.services.log, {
      op: 'passkey.confirm',
      reason,
      transport: session?.transport,
      response,
      platform: viewer.endpoint?.platform,
      ownHosts: this.trust.ownAddress?.hosts(),
      hostedOrigins: this.trust.personalPasskeys.hostedOrigins(),
      relyingPartyRpId: this.trust.relyingParty()?.rpId,
    });
    return markPasskeyRefusalLogged(passkeyInvalid());
  }

  /* Making the change --------------------------------------------------------------------------------------------- */

  /**
   * The session's yes, taken by the operation that is about to make a change: one yes, one change, whatever comes of it.
   * Null when there is none, or it is for another change.
   */
  take(session: SessionScope | null, change: PasskeyChange): PasskeyConfirmed | null {
    const yes = session?.passkeyConfirmed ?? null;
    if (session) session.passkeyConfirmed = null;
    return yes && sameChange(yes.change, change) ? yes : null;
  }

  /** Whether a yes still stands: this account and device, in time, and the passkey touched still the account's. */
  private async stands(
    db: Db,
    yes: PasskeyConfirmed | null,
    by: { accountId: string; endpointId: string; at: Date },
  ): Promise<boolean> {
    if (!yes || yes.accountId !== by.accountId || yes.endpointId !== by.endpointId || yes.expiresAt <= by.at)
      return false;
    const [row] = await db
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(
        and(
          eq(appliancePasskeys.id, yes.credentialId),
          eq(appliancePasskeys.accountId, by.accountId),
          isNull(appliancePasskeys.removedAt),
        ),
      );
    return row !== undefined;
  }

  /**
   * Asked in the transaction that is about to save a passkey new to the account, its passkeys lock held: throws
   * `passkey_required` without a yes that stands while the account has a passkey for the hosted app, and `passkey_wait`
   * while the last one's removal holds it up. With a yes the wait is over too: whoever gave it has a passkey here.
   */
  async allowNew(
    tx: Tx,
    yes: PasskeyConfirmed | null,
    by: { accountId: string; endpointId: string; at: Date },
  ): Promise<void> {
    const account = await this.account(tx, by.accountId);
    if (await this.stands(tx, yes, by)) {
      if (account?.waitUntil)
        await tx.update(accounts).set({ passkeyWaitUntil: null }).where(eq(accounts.id, by.accountId));
      return;
    }
    if ((await this.hostedLive(tx, by.accountId)).length) throw passkeyRequired();
    const until = this.waitOf(account, by.at);
    if (until) throw passkeyWait(until);
  }

  /**
   * Asked in the transaction that is about to remove a passkey of the account, its passkeys lock held and the row still
   * live: from when a new one can be added when this removal makes the account wait, else null.
   */
  async beforeRemoval(
    tx: Tx,
    row: Pick<PasskeyRow, 'id' | 'rpId'>,
    yes: PasskeyConfirmed | null,
    by: { accountId: string; endpointId: string; at: Date },
  ): Promise<Date | null> {
    if (!(await this.removalWaits(tx, by.accountId, row, by.at))) return null;
    if (await this.stands(tx, yes, by)) return null;
    const until = new Date(by.at.getTime() + PASSKEY_WAIT_MS);
    await tx.update(accounts).set({ passkeyWaitUntil: until }).where(eq(accounts.id, by.accountId));
    return until;
  }
}

/** The session ops (`passkey.confirm.*`). */
type Context = { trust: TrustService; session: SessionScope | null; principal: SessionPrincipal };
export const PASSKEY_CHANGE_SESSION_HANDLERS = {
  'passkey.confirm.begin': (c: Context, input: { change: PasskeyChange }) =>
    c.trust.passkeyChanges.begin(c.principal, c.session, input),
  'passkey.confirm': (c: Context, input: { nonce: string; response: WebAuthnAuthenticationResponse }) =>
    c.trust.passkeyChanges.confirm(c.principal, c.session, input),
} as const;
