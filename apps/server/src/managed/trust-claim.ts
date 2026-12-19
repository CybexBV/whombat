/** The claim (`enroll.claim.*`, on the box's own pages too), its tries and backoff, and the reports to control. */

import { randomBytes } from 'node:crypto';
import { DEFAULT_PREFERENCES, newId, normalizeLocaleTag } from '@whombat/core';
import {
  CLAIM_FAILURE_WINDOW_S,
  CLAIM_WINDOW_WRONG_PER_KEY,
  type ClaimMethod,
  ClaimPakeError,
  claimBackoffSeconds,
  claimConfirmEqual,
  claimPakeResponder,
} from '@whombat/protocol/claim';
import { and, count, eq, gt, isNotNull, isNull, lte, max, ne, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import {
  accounts,
  applianceClaimAttempts,
  applianceClaimFailures,
  applianceEndpoints,
  applianceState,
  applianceStateColumns,
  type EndpointPlatform,
} from '../db/schema/index';
import { dbWrite, dbWriteNow } from '../db/writes';
import { configuredBoxLocale, notifyLocaleChanged } from '../i18n/locale';
import { errorForLog, withoutValues } from '../lib/db-errors';
import { ApiError } from '../lib/errors';
import { appendApplianceEvent } from './audit';
import { CLAIM_BEGIN_TTL_MS, type ClaimStatus, type ClaimWindow, type SessionScope } from './claim';
import { loadConsoleBurrows } from './console-burrows';
import { SCREEN_FAILURE_METHOD } from './screen-signin';
import { SessionOpError } from './session-error';
import { CLAIM_ATTEMPTS_PER_PEER, CLAIM_ATTEMPTS_TOTAL, type Identity, VerdictWaitError } from './trust';
import { STATE_ID, TrustBase, trustError, type UncountedTry } from './trust-base';

/** Wrong tries the database didn't take, kept in memory at most (older ones go first). */
const UNCOUNTED_FAILURES_MAX = 64;

/** An app from before the claim's proof round: it would name the person to a box that hasn't proved itself. */
export const updateAppError = () =>
  new SessionOpError('unavailable', 'Update the Whombat app, then try again.', { code: 'claim_update_app' });

const backoffError = (retryAt: Date, now: Date) =>
  new SessionOpError(
    'rate_limited',
    `Too many wrong codes. Try again in ${Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 60_000))} min.`,
    { code: 'claim_backoff', retryAt: retryAt.toISOString() },
  );

export abstract class TrustClaim extends TrustBase {
  /**
   * Provisioning's claim record (`/persist/identity/claim.json`, `WHOMBAT_CLAIM_FILE`): the device id and the
   * domain-separated hash of the card's one-use secret — the `card` method's PAKE password (CT-66) — or null for a
   * self-registered device without a card (CC-10: only `code` claims it). The runtime never sees the secret itself.
   */
  async provisionClaim(record: {
    deviceId: string;
    secretHash: string | null;
  }): Promise<'stored' | 'unchanged' | 'claimed'> {
    const state = await this.state();
    if (state.claimConsumedAt) return 'claimed';
    if (
      state.claimSecretHash === record.secretHash &&
      state.claimDeviceId === record.deviceId &&
      !state.ownAddressClosed &&
      state.ownAddressCloseDecided === null &&
      !this.ownAddress?.closed()
    ) {
      await this.refreshClaimConsole();
      return 'unchanged';
    }
    await dbWrite(this.db, (w) =>
      w
        .update(applianceState)
        .set({
          claimDeviceId: record.deviceId,
          claimSecretHash: record.secretHash,
          ownAddressClosed: false,
          ownAddressCloseDecided: null,
          updatedAt: this.now(),
        })
        .where(and(eq(applianceState.id, STATE_ID), isNull(applianceState.claimConsumedAt))),
    );
    await this.ownAddress?.reopenIfUnclaimed();
    await this.refreshLinks();
    await this.refreshClaimConsole();
    return 'stored';
  }

  /* enroll.claim.begin / enroll.claim (CC-06, CC-07, MR-49…MR-51) ------------------------------------ */

  /**
   * The claim state the console shows (at start, after the claim record loaded, after a failure or the claim):
   * claimed, whether provisioning named the device, and the backoff from the failure counters.
   */
  async refreshClaimConsole(): Promise<ClaimStatus> {
    const state = await this.state();
    if (
      !state.claimConsumedAt &&
      (state.ownAddressClosed || state.ownAddressCloseDecided !== null || this.ownAddress?.closed())
    ) {
      await this.ownAddress?.reopenIfUnclaimed();
    }
    const status: ClaimStatus = {
      claimed: state.claimConsumedAt !== null,
      deviceReady: state.claimDeviceId !== null,
      retryAt: state.claimConsumedAt ? null : await this.claimBackoff(this.now()),
    };
    // Claimed: the file carries the burrows and owner's language from its first `claimed` write on (CT-116).
    if (status.claimed) {
      await this.refreshConsoleBurrows();
      await this.refreshConsoleLocale();
    }
    this.ceremony.setStatus(status);
    return status;
  }

  /** Reads the owner's language preference and hands it to the console file. */
  async refreshConsoleLocale(): Promise<void> {
    const locale = await configuredBoxLocale(this.services);
    this.ceremony.setLocale(locale);
  }

  private burrowsGeneration = 0;

  /**
   * Reads the burrows the claimed console shows (MR-78) and hands them to the ceremony, which rewrites the file when
   * they changed. Called after every commit that creates, renames or removes a burrow (`ManagedRuntime.start`);
   * overlapping calls keep the latest read. Never reported anywhere else: the names stay on the box.
   */
  async refreshConsoleBurrows(): Promise<void> {
    const generation = ++this.burrowsGeneration;
    const burrows = await loadConsoleBurrows(this.db);
    if (generation === this.burrowsGeneration) this.ceremony.setBurrows(burrows);
  }

  /**
   * When `enroll.claim.begin` is accepted again (CC-07): the failures in the rolling 24 h window give
   * `claimBackoffSeconds` after the latest one; null when a begin is accepted now. The screen sign-in's failures
   * (method `screen`, BX-S02) are its own counter. The wrong tries kept in memory are written alongside, never waited
   * for: a write that hangs must not hold up every later begin, and the read counts them from memory meanwhile.
   */
  async claimBackoff(now: Date): Promise<Date | null> {
    void this.keepUncounted(now);
    return this.readBackoff(now, this.db);
  }

  /**
   * Writes the wrong tries kept in memory (`writeUncounted`); resolves once that write ended, and never fails (one that
   * can't be written stays in memory and is logged). A write already under way goes first: it writes only the tries
   * that were in memory when it started. The claim's backoff starts it without waiting; tests wait for it.
   */
  async keepUncounted(now: Date): Promise<void> {
    if (this.uncountedWrite) await this.uncountedWrite;
    await this.writeUncounted(new Date(now.getTime() - CLAIM_FAILURE_WINDOW_S * 1000));
  }

  /** The wait the database's wrong tries give, with the ones it didn't take yet (`backoffAfter`). */
  private async readBackoff(now: Date, db: Pick<Tx, 'select'>): Promise<Date | null> {
    const since = new Date(now.getTime() - CLAIM_FAILURE_WINDOW_S * 1000);
    const [row] = await db
      .select({ n: count(), latest: max(applianceClaimFailures.at) })
      .from(applianceClaimFailures)
      .where(
        and(gt(applianceClaimFailures.at, since), ne(applianceClaimFailures.method, SCREEN_FAILURE_METHOD)),
      );
    return this.backoffAfter(row?.n ?? 0, row?.latest ? new Date(row.latest) : null, now);
  }

  /** The wait after `n` wrong tries in the window, the latest at `latest`, with the ones the database didn't take. */
  private backoffAfter(n: number, latest: Date | null, now: Date): Date | null {
    const since = now.getTime() - CLAIM_FAILURE_WINDOW_S * 1000;
    const extra = this.uncounted.filter((f) => f.at.getTime() > since);
    const all = n + extra.length;
    const last = Math.max(latest?.getTime() ?? 0, ...extra.map((f) => f.at.getTime()));
    if (!all || !last) return null;
    const retryAt = new Date(last + claimBackoffSeconds(all) * 1000);
    return retryAt > now ? retryAt : null;
  }

  /** The write of wrong tries kept in memory that is under way, so two reads never write the same tries twice. */
  private uncountedWrite: Promise<void> | null = null;

  /**
   * Writes the wrong tries the database didn't take when they happened, on the pool and in a statement of its own (never
   * inside another transaction, which could still roll them back once they left memory). One that still can't be
   * written stays in memory and keeps counting (`backoffAfter`). It doesn't wait for a backup's hold: a count must
   * never wait. Between this write's commit and memory forgetting its tries, a read may count them twice for a moment:
   * the wait comes out longer, never shorter, and a try is never written twice.
   */
  private writeUncounted(since: Date): Promise<void> {
    if (this.uncountedWrite) return this.uncountedWrite;
    this.uncounted = this.uncounted.filter((f) => f.at > since);
    // A try whose own write still runs (its verdict stopped waiting for it) isn't written here: it stays counted in
    // memory, is forgotten once that write was kept, and is written by a later call once that write failed. Waiting for
    // it would hold up every later write of tries, and with them the begins that start one, should it hang.
    // A copy: a try counted in memory while this insert runs isn't written by it, and stays for the next write.
    const rows = this.uncounted.filter((f) => !f.late);
    if (!rows.length) return Promise.resolve();
    const write = (async () => {
      try {
        await dbWriteNow(this.db, (w) =>
          w
            .insert(applianceClaimFailures)
            .values(rows.map(({ method, peerId, at }) => ({ method, peerId, at }))),
        );
        this.uncounted = this.uncounted.filter((f) => !rows.includes(f));
      } catch (err) {
        this.services.log.warn(
          { ...errorForLog(err), kept: this.uncounted.length },
          'claim: wrong tries are still counted in memory only',
        );
      } finally {
        this.uncountedWrite = null;
      }
    })();
    this.uncountedWrite = write;
    return write;
  }

  /**
   * `enroll.claim.begin {claimId, method, share}` (CC-07): runs the CPace responder with the method's password and
   * keeps `{tags, claimId, method}` for this session for `ENROLL_CLAIM_BEGIN_TTL_S` (a new begin replaces it). Refused
   * when claimed, not ready, outside a required claim window, in backoff, over the MR-26 attempt limits, or for an
   * invalid share (not counted). A begin alone costs no guess: it reveals nothing about the password.
   */
  async claimBegin(
    identity: Identity,
    session: SessionScope | null,
    input: { claimId: string; method: ClaimMethod; share: string },
  ): Promise<{ share: string }> {
    if (!session) throw new SessionOpError('unavailable', 'Claim this appliance over a session.');
    this.refuseOnCommunity();
    this.refuseInsideA3();
    const now = this.now();
    const state = await this.state();
    if (state.claimConsumedAt)
      throw trustError('conflict', 'This appliance is already claimed.', 'claim_used');
    // The password and the generation it belongs to are taken together, before anything waits (MR-51).
    const code = input.method === 'code' ? this.ceremony.codePassword(now) : null;
    const password = input.method === 'code' ? code?.password : state.claimSecretHash;
    const generation = code?.generation ?? this.ceremony.generation;
    if (!state.claimDeviceId || !password)
      throw new SessionOpError(
        'unavailable',
        input.method === 'code'
          ? 'This Whombat isn’t showing a claim code yet. Wait until the code is on its screen.'
          : 'This Whombat has no claim card. Claim it with the code on its screen.',
        { code: 'claim_not_ready' },
      );
    const windowOpen = this.claimWindowOpen(state, now);
    this.requireClaimWindow(state, windowOpen);
    await this.refuseInBackoff(identity.peerId, now);
    let pake: ReturnType<typeof claimPakeResponder>;
    try {
      pake = claimPakeResponder(
        {
          method: input.method,
          password,
          deviceId: state.claimDeviceId,
          appliancePeerId: this.appliancePeerId,
          clientPeerId: identity.peerId,
          claimId: input.claimId,
        },
        input.share,
        (n) => new Uint8Array(randomBytes(n)),
      );
    } catch (err) {
      if (err instanceof ClaimPakeError && err.code === 'invalid_share')
        throw new SessionOpError('validation_failed', 'The claim share isn’t valid.', {
          code: 'claim_share_invalid',
        });
      throw err;
    }
    const attemptId = await this.recordClaimAttempt(identity.peerId, now, windowOpen, null);
    session.claimBegin = {
      claimId: input.claimId,
      method: input.method,
      tags: pake.tags,
      expiresAt: new Date(now.getTime() + CLAIM_BEGIN_TTL_MS),
      generation,
      attemptId,
    };
    return { share: pake.share };
  }

  /**
   * `enroll.claim {claimId, method, confirm, account, endpoint}` (CC-07). The session's live begin for the same claim
   * id and method is used up whatever happens; `confirm` is compared with its client tag in constant time before
   * anything else. A mismatch is one failed guess (`claim_invalid`, counted; the letters rotate under `code`). A match
   * consumes the claim in one transaction (the person's account, the claiming endpoint, `appliance.claimed`), answers
   * the appliance's tag, clears the failure counters and switches the console to `claimed`.
   */
  async claim(
    identity: Identity,
    session: SessionScope | null,
    input: {
      claimId: string;
      method: ClaimMethod;
      confirm: string;
      account: { name: string; email: string };
      endpoint: { label: string; platform: EndpointPlatform };
      locale?: string | undefined;
    },
  ) {
    this.refuseOnCommunity();
    this.refuseInsideA3();
    const begin = await this.oneVerdict(async () => {
      const begin = session?.claimBegin ?? null;
      if (session) session.claimBegin = null;
      const now = this.now();
      if (
        !begin ||
        begin.local ||
        begin.claimId !== input.claimId ||
        begin.method !== input.method ||
        begin.expiresAt <= now ||
        // The letters changed since this begin (a wrong try under `code`): it can't be confirmed any more.
        begin.generation !== this.ceremony.generation
      )
        throw trustError(
          'conflict',
          'This claim wasn’t started on this connection, or it ran out. Enter the code again.',
          'claim_begin_missing',
        );
      if (!claimConfirmEqual(begin.tags.client, input.confirm)) {
        await this.recordClaimFailure(identity.peerId, input.method, now);
        throw trustError(
          'forbidden',
          input.method === 'code'
            ? 'That code isn’t right. Your Whombat now shows a new one.'
            : 'That claim code isn’t right.',
          'claim_invalid',
        );
      }
      return begin;
    });
    const { endpointId, accountId, locale } = await this.commitClaim(identity, input, input.method);
    return {
      ...(await this.afterClaim(endpointId, begin.attemptId, accountId, locale)),
      confirm: begin.tags.appliance,
    };
  }

  /**
   * One verdict at a time, across every session: the check of a claim's proof, the count of a wrong one and the change
   * of letters that follows are one step, so two proofs can never both be tried against the same letters.
   */
  protected oneVerdict<T>(verdict: () => Promise<T>): Promise<T> {
    const next = this.verdicts.then(verdict, verdict);
    this.verdicts = next.catch(() => undefined);
    return next;
  }

  /**
   * Database work inside a verdict, waited for `verdictWaitMs` at most (`VerdictWaitError` after that), so a database
   * that doesn't answer never holds up the next verdict or the person asking for new letters. Whatever a verdict
   * decides about the letters is decided in memory before it waits here. `gaveUp` runs when the wait ended first: the
   * work may still finish later.
   */
  protected bounded<T>(work: Promise<T>, what: string, gaveUp?: () => void): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        gaveUp?.();
        reject(new VerdictWaitError(what));
      }, this.verdictWaitMs);
      timer.unref?.();
    });
    // Its own failure after the wait gave up was answered already.
    work.catch(() => undefined);
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  /** A transaction's own time limits for a verdict's statements: under the verdict's wait, so it ends first. */
  private verdictLimits(tx: Tx) {
    const limit = `${Math.max(1, Math.floor(this.verdictWaitMs / 2))}ms`;
    return tx.execute(
      sql`select set_config('statement_timeout', ${limit}, true), set_config('lock_timeout', ${limit}, true)`,
    );
  }

  /** A claim window is open: the manager's physical one, or new letters asked for at the box's own screen. */
  protected claimWindowOpen(state: { claimWindowUntil: Date | null }, now: Date): boolean {
    return Boolean(state.claimWindowUntil && state.claimWindowUntil > now) || !!this.ceremony.liveWindow(now);
  }

  /** When the claim window open now ends (the later of the manager's and the box's own), or null without one. */
  protected claimWindowEnd(state: { claimWindowUntil: Date | null }, now: Date): Date | null {
    const ends = [state.claimWindowUntil, this.ceremony.liveWindow(now)?.until ?? null].filter(
      (t): t is Date => t !== null && t > now,
    );
    return ends.length ? new Date(Math.max(...ends.map((t) => t.getTime()))) : null;
  }

  /** Where the manager says a claim needs a window, one must be open. */
  protected requireClaimWindow(state: { claimWindowRequired: number }, windowOpen: boolean): void {
    if (state.claimWindowRequired && !windowOpen)
      throw trustError('forbidden', `${this.windowHow()}, then try again.`, 'claim_window_closed');
  }

  /**
   * How the person at the box opens a claim window: new letters on its own screen where the box shows letters of its
   * own; the manager's claim button on a box claimed through control.
   */
  private windowHow(): string {
    return this.ceremony.local
      ? 'Ask for new letters on your Whombat’s own screen'
      : 'Press the claim button on the appliance';
  }

  /**
   * The wait after wrong tries (`claim_backoff`). New letters asked for at the box set it aside while they show; there
   * a device that used its wrong tries on them waits for the next ones instead.
   */
  protected async refuseInBackoff(peerId: string, now: Date): Promise<void> {
    if (this.ceremony.liveWindow(now)) {
      if (this.ceremony.windowSpent(peerId, now)) throw this.triesSpentError();
      return;
    }
    const retryAt = await this.claimBackoff(now);
    if (retryAt) throw backoffError(retryAt, now);
  }

  /** A device used its wrong tries on the letters asked for at the box: it waits for the next ones. */
  protected triesSpentError() {
    return trustError(
      'rate_limited',
      `This device tried ${CLAIM_WINDOW_WRONG_PER_KEY} wrong codes. Ask for new letters on your Whombat’s own screen, then try again.`,
      'claim_rate_limited',
    );
  }

  /**
   * New letters, asked for at the box's own screen (the desk socket, which only the console reaches): fresh letters that
   * stay for `CLAIM_WINDOW_S`, with the wait after wrong tries and the hourly count of begun claims set aside meanwhile,
   * so nobody else on the network can keep the person at the box from claiming it. Null when the box shows no letters
   * of its own. It waits for a verdict being given, so the letters never change in the middle of one.
   */
  openClaimWindow(): Promise<Date | null> {
    return this.oneVerdict(async () => {
      const until = this.ceremony.openWindow(this.now());
      if (until) {
        this.services.log.info({ until: until.toISOString() }, 'claim: new letters asked for at the box');
        this.onNewLetters?.();
      }
      return until;
    });
  }

  /**
   * A confirmed claim's write (`enroll.claim`, `enroll.claim.local`): one transaction makes the person's account, the
   * claiming endpoint and `appliance.claimed` with `method`, under the ownership row's lock, where a required claim
   * window is checked once more. Its statements have the verdict's time limits. `abandoned` is asked last, before the
   * transaction ends: the caller stopped waiting, so nothing is claimed behind its back.
   */
  protected async commitClaim(
    identity: Identity,
    input: {
      claimId: string;
      account: { name: string; email: string };
      endpoint: { label: string; platform: EndpointPlatform };
      locale?: string | undefined;
    },
    method: string,
    abandoned: () => boolean = () => false,
  ): Promise<{ endpointId: string; accountId: string; locale: string | null }> {
    const now = this.now();
    const initialLocale = normalizeLocaleTag(input.locale);
    return (
      this.services.pipeline
        .transactAccount(async (tx) => {
          await this.verdictLimits(tx);
          await this.state(tx);
          const [state] = await tx
            .select(applianceStateColumns)
            .from(applianceState)
            .where(eq(applianceState.id, STATE_ID))
            .for('update');
          if (!state) throw new Error('appliance state missing');
          if (state.claimConsumedAt)
            throw trustError('conflict', 'This appliance is already claimed.', 'claim_used');
          this.requireClaimWindow(state, this.claimWindowOpen(state, now));
          const email = input.account.email.trim().toLowerCase();
          const [account] = await tx
            .insert(accounts)
            .values({
              id: newId('account'),
              email,
              name: input.account.name,
              ...(initialLocale ? { preferences: { ...DEFAULT_PREFERENCES, locale: initialLocale } } : {}),
              createdAt: now,
            })
            .onConflictDoNothing({ target: accounts.email })
            .returning();
          if (!account)
            throw trustError(
              'conflict',
              'An account with that email already exists on this appliance.',
              'account_exists',
            );
          const consumed = await tx
            .update(applianceState)
            .set({
              claimConsumedAt: now,
              claimedByAccountId: account.id,
              claimId: input.claimId,
              updatedAt: now,
            })
            .where(and(eq(applianceState.id, STATE_ID), isNull(applianceState.claimConsumedAt)))
            .returning({ id: applianceState.id });
          if (!consumed.length)
            throw trustError('conflict', 'This appliance is already claimed.', 'claim_used');
          const endpointId = await this.insertEndpoint(tx, {
            identity,
            accountId: account.id,
            endpoint: input.endpoint,
            via: 'claim',
            by: null,
            at: now,
          });
          await appendApplianceEvent(tx, this.services.custody, {
            type: 'appliance.claimed',
            actorAccountId: account.id,
            endpointId,
            payload: { accountId: account.id, peerId: identity.peerId, method },
            at: now,
          });
          if (abandoned()) throw new VerdictWaitError('write the claim');
          return { endpointId, accountId: account.id, locale: initialLocale };
        })
        // A statement that fails here carries the person's name and email: they stop here, out of every log.
        .catch((err) => {
          throw withoutValues(err);
        })
    );
  }

  /**
   * After a claim was written: its attempt is marked, the failure counters go, the console says the appliance is set
   * up, the claim link is used up. A commercial box then reports the claim to control; a community box has none.
   */
  protected async afterClaim(
    endpointId: string,
    attemptId: number,
    accountId?: string,
    locale: string | null = null,
  ) {
    if (accountId && locale) notifyLocaleChanged(this.services, accountId, locale);
    await dbWrite(this.db, (w) =>
      w.update(applianceClaimAttempts).set({ ok: 1 }).where(eq(applianceClaimAttempts.id, attemptId)),
    );
    // Success clears the counters (CC-07); the console now says the appliance is set up.
    this.uncounted = [];
    await dbWrite(this.db, (w) =>
      w.delete(applianceClaimFailures).where(ne(applianceClaimFailures.method, SCREEN_FAILURE_METHOD)),
    );
    await this.refreshClaimConsole();
    await this.onClaimed?.();
    // Inside A3 the link carries the box to the account instead (`account.link`); the claim link is used up.
    this.ownAddress?.claimLink.rotate();
    if (!this.community && !this.sharedRouteOff) void this.reportPending();
    return {
      ...(await this.enrolledOutput(endpointId)),
      // No recovery kit at the claim any more (BX-01): the box's screen is the way back in (`enroll.screen`).
      recoveryKitRequired: false,
    };
  }

  /** A box inside A3 is never claimed through control (own-address.md): only on a page it served. */
  private refuseInsideA3(): void {
    if (this.sharedRouteOff)
      throw new ApiError(
        'not_allowed',
        'Set up this Whombat on its own page: open the address on its screen.',
        {
          details: { code: 'claim_here_unavailable' },
        },
      );
  }

  /** A commercial box's claim through control isn't a community box's (HE-S231): it is claimed on its own page. */
  private refuseOnCommunity(): void {
    if (this.community)
      throw new ApiError(
        'not_allowed',
        'This Whombat is set up on its own page: open its address and type the code on its screen.',
      );
  }

  /** Whether this box started with its own address only (A3, own-address.md): claimed and joined on its own pages. */
  get sharedRouteOff(): boolean {
    return this.ownAddress?.sharedRouteOff ?? false;
  }

  /**
   * One failed confirmation, inside `oneVerdict`. What it was tried against goes first, in memory, where nothing can
   * fail or wait: every live begin ends and the letters rotate under `code`; while new letters asked for at the box
   * show, the window counts the try and its letters and other devices' exchanges stay, until its last wrong try. Then
   * the try is counted in the database (so a restart keeps the backoff; rows past the 24 h window go), within the
   * verdict's wait, and the console shows the new code or the backoff. A try the database didn't take is counted in
   * memory until it does, and ends a window too: letters are never left usable on a count that isn't kept. Nothing
   * here names the letters.
   */
  protected async recordClaimFailure(peerId: string, method: ClaimMethod, now: Date): Promise<void> {
    let window = method === 'code' ? this.ceremony.windowFailed(peerId, now) : 'none';
    if (window !== 'open') this.ceremony.failed(method);
    let retryAt: Date | null;
    let counted = true;
    // Once the wait gave up, the try is counted in memory: the write, should it still get through, must not count it too.
    let gaveUp = false;
    const work = this.countClaimFailure(peerId, method, now, () => gaveUp);
    try {
      retryAt = await this.bounded(work, 'count a wrong try', () => {
        gaveUp = true;
      });
    } catch (err) {
      counted = false;
      const kept: UncountedTry = { method, peerId, at: now };
      // The wait gave up during the write's last step (its commit, say): the write may still be kept. Until it ends the
      // try counts in memory and isn't written again; once it was kept, memory forgets the try.
      if (gaveUp)
        kept.late = work.then(
          () => {
            this.uncounted = this.uncounted.filter((f) => f !== kept);
          },
          () => {
            delete kept.late;
          },
        );
      this.uncounted.push(kept);
      this.uncounted.splice(0, Math.max(0, this.uncounted.length - UNCOUNTED_FAILURES_MAX));
      if (window === 'open') {
        this.ceremony.endWindow();
        this.ceremony.failed(method);
        window = 'ended';
      }
      // The wait this try gives by what memory knows; the next begin reads the database again.
      retryAt = this.backoffAfter(0, null, now);
      this.services.log.warn(
        { ...errorForLog(err), method },
        'claim: a wrong confirmation could not be counted in the database; counted in memory, the letters changed',
      );
    }
    this.ceremony.setRetryAt(retryAt);
    this.services.log.warn(
      { method, backoffUntil: retryAt?.toISOString() ?? null, window, counted },
      'claim: a wrong confirmation (one failed guess)',
    );
  }

  /**
   * Counts one wrong try in the database and reads the wait it gives, in one short transaction with the verdict's own
   * time limits. A claimed box counts none. It doesn't wait for a backup's hold (a verdict never waits for the
   * database; the row touches no files); `abandoned` is asked last, before the transaction ends: the verdict stopped
   * waiting and counted the try in memory, so the row is not written as well. When the wait ends during the commit
   * itself, the try in memory waits for this write and is forgotten once it was kept (`recordClaimFailure`).
   */
  private countClaimFailure(
    peerId: string,
    method: ClaimMethod,
    now: Date,
    abandoned: () => boolean,
  ): Promise<Date | null> {
    return dbWriteNow(this.db, (w) =>
      w.transaction(async (tx) => {
        await this.verdictLimits(tx);
        const [state] = await tx
          .select({ consumed: applianceState.claimConsumedAt })
          .from(applianceState)
          .where(eq(applianceState.id, STATE_ID));
        if (state?.consumed) return null;
        await tx.insert(applianceClaimFailures).values({ method, peerId, at: now });
        await tx
          .delete(applianceClaimFailures)
          .where(lte(applianceClaimFailures.at, new Date(now.getTime() - CLAIM_FAILURE_WINDOW_S * 1000)));
        const retryAt = await this.readBackoff(now, tx);
        if (abandoned()) throw new VerdictWaitError('count a wrong try');
        return retryAt;
      }),
    );
  }

  /**
   * Claim attempts (review M-3/I-4, MR-26), counted at `enroll.claim.begin` since 0.7 (CC-07): at most
   * `CLAIM_ATTEMPTS_PER_PEER` per endpoint key and hour, and `CLAIM_ATTEMPTS_TOTAL` overall per hour — except while
   * a claim window is open (the manager's, or new letters asked for at the box's own screen), so strangers with
   * throwaway keys can't lock out the person at the appliance: every device keeps its own count there. Checked and
   * recorded atomically (one transaction under an advisory lock). An exchange begun with letters asked for at the box
   * is counted on that `window` itself, in memory with it, not by the clock: what a device began before those letters
   * doesn't count, and nothing begun with them is missed. It doesn't wait for a backup's hold: a begin must not hang on
   * one, and the row touches no files. Returns the attempt's id.
   */
  protected async recordClaimAttempt(
    peerId: string,
    now: Date,
    windowOpen: boolean,
    /** The letters of this exchange were asked for at the box: its window. */
    window: ClaimWindow | null,
  ): Promise<number> {
    const hourAgo = new Date(now.getTime() - 3600_000);
    if (window && !this.ceremony.windowBegin(window, peerId, CLAIM_ATTEMPTS_PER_PEER))
      throw this.attemptsError('peer');
    let refused: number | 'peer' | 'total';
    try {
      refused = await dbWriteNow(this.db, (w) =>
        w.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/claim-attempts'))`);
          if (!window) {
            const [peer] = await tx
              .select({ n: count() })
              .from(applianceClaimAttempts)
              .where(and(eq(applianceClaimAttempts.peerId, peerId), gt(applianceClaimAttempts.at, hourAgo)));
            if ((peer?.n ?? 0) >= CLAIM_ATTEMPTS_PER_PEER) return 'peer' as const;
          }
          if (!windowOpen) {
            const [all] = await tx
              .select({ n: count() })
              .from(applianceClaimAttempts)
              .where(gt(applianceClaimAttempts.at, hourAgo));
            if ((all?.n ?? 0) >= CLAIM_ATTEMPTS_TOTAL) return 'total' as const;
          }
          const [row] = await tx
            .insert(applianceClaimAttempts)
            .values({ peerId, at: now })
            .returning({ id: applianceClaimAttempts.id });
          if (!row) throw new Error('claim attempt not recorded');
          return row.id;
        }),
      );
    } catch (err) {
      if (window) this.ceremony.windowUnbegin(window, peerId);
      throw err;
    }
    if (typeof refused === 'number') return refused;
    if (window) this.ceremony.windowUnbegin(window, peerId);
    throw this.attemptsError(refused);
  }

  /** Too many claims begun: by this device, or on this box in the hour. */
  private attemptsError(which: 'peer' | 'total') {
    if (which === 'peer')
      return trustError(
        'rate_limited',
        this.ceremony.local
          ? `Too many claim attempts from this device. ${this.windowHow()}, or wait an hour.`
          : 'Too many claim attempts from this device. Wait an hour and try again.',
        this.ceremony.local ? 'claim_rate_limited' : undefined,
      );
    return trustError(
      'rate_limited',
      `Too many claim attempts on this appliance. ${this.windowHow()}, then try again.`,
      'claim_rate_limited',
    );
  }

  /* Status and reports ------------------------------------------------------------------------- */

  async applianceStatus() {
    const state = await this.state();
    const revoked = await this.db
      .select({ reported: applianceEndpoints.revocationReportedAt })
      .from(applianceEndpoints)
      .where(isNotNull(applianceEndpoints.revokedAt));
    return {
      clientFloor: this.clientFloor,
      claimed: state.claimConsumedAt !== null,
      claimReported: state.claimReportedAt !== null,
      recovery: {
        enrolled: state.recoveryPublicKey !== null || state.recoveryPendingPublicKey !== null,
        kitVerified: state.recoveryPublicKey !== null && state.recoveryKitVerifiedAt !== null,
        ownerAccountId: state.recoveryPublicKey ? state.recoveryOwnerAccountId : null,
        rotationPending: state.recoveryPublicKey !== null && state.recoveryPendingPublicKey !== null,
      },
      revocationsPending: this.community ? 0 : revoked.filter((r) => r.reported === null).length,
      revocationsApplied: this.community ? revoked.length : revoked.filter((r) => r.reported !== null).length,
    };
  }

  /** Reports `claimed` and revocations to control through the manager; what fails stays pending. */
  async reportPending(): Promise<{ claim: boolean; revocations: number }> {
    let claim = false;
    let revocations = 0;
    // A community box has no control to report to (HE-S232).
    if (this.community) return { claim, revocations };
    try {
      const state = await this.state();
      if (state.claimConsumedAt && !state.claimReportedAt && !this.sharedRouteOff) {
        await this.manager.reportClaimed({
          claimId: state.claimId ?? 'unknown-claim',
          claimedAt: state.claimConsumedAt.toISOString(),
        });
        await dbWrite(this.db, (w) =>
          w
            .update(applianceState)
            .set({ claimReportedAt: this.now() })
            .where(eq(applianceState.id, STATE_ID)),
        );
        claim = true;
      }
      const rows = await this.db
        .select()
        .from(applianceEndpoints)
        .where(and(isNotNull(applianceEndpoints.revokedAt), isNull(applianceEndpoints.revocationReportedAt)));
      for (const row of rows) {
        await this.manager.reportRevocation({
          peerId: row.peerId,
          revokedAt: (row.revokedAt as Date).toISOString(),
        });
        await dbWrite(this.db, (w) =>
          w
            .update(applianceEndpoints)
            .set({ revocationReportedAt: this.now() })
            .where(eq(applianceEndpoints.id, row.id)),
        );
        revocations++;
      }
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'appliance reports to control are pending');
    }
    return { claim, revocations };
  }
}
