/** The claim on the box's own pages (`enroll.claim.local*`): the box proves itself before the person is named. */

import { randomBytes } from 'node:crypto';
import { ClaimPakeError, claimConfirmEqual, localClaimPakeResponder } from '@whombat/protocol/claim';
import { LOCAL_CLAIM_PROVE_MINOR, LOCAL_CLAIM_TTL_S } from '@whombat/protocol/session';
import type { EndpointPlatform } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import { CLAIM_BEGIN_TTL_MS, type ClaimProof, type SessionScope } from './claim';
import type { SessionTransport } from './direct/transport';
import { SessionOpError } from './session-error';
import type { Identity } from './trust';
import { trustError } from './trust-base';
import { TrustClaim, updateAppError } from './trust-claim';

export abstract class TrustLocalClaim extends TrustClaim {
  /**
   * `enroll.claim.local*` (CT-1302) on a community box, and on a box inside A3 over a session that reached it directly
   * (its own address, its local network, Tailscale): a page it served. Through the relay an A3 box refuses it
   * (`claim_here_unavailable`); any other commercial box is claimed through control.
   */
  private requireLocalClaim(transport: SessionTransport | undefined): void {
    if (this.community) return;
    if (this.sharedRouteOff) {
      if (transport?.via === 'direct') return;
      throw new ApiError(
        'not_allowed',
        'Set up this Whombat on its own page: open the address on its screen.',
        { details: { code: 'claim_here_unavailable' } },
      );
    }
    throw new ApiError(
      'not_allowed',
      'This Whombat is claimed through the Whombat app, not on its own page.',
      {
        details: { code: 'claim_local_unavailable' },
      },
    );
  }

  /**
   * At the own address, an unclaimed box takes a claim only with its claim link's secret (own-address.md): a wrong or
   * missing one is refused as `claim_link`. A wrong one is a try of the visitor's own address, counted apart: never in
   * the claim's backoff, and never against the link itself, which stays as the screen shows it. Asked of the session's
   * own start and again of its begin, so a start allowed on another way in never opens the door's.
   */
  private requireClaimLink(session: SessionScope, link: string | undefined): void {
    const transport = session.transport;
    if (transport?.via !== 'direct' || transport.network !== 'door') return;
    if (this.ownAddress?.claimLink.check(link, session.doorPeer ?? '')) return;
    throw trustError('forbidden', 'Open the address on your Whombat’s screen to set it up.', 'claim_link');
  }

  /**
   * `enroll.claim.local.start {}`: the box's own claim id for this session, for
   * `LOCAL_CLAIM_TTL_S` (a new start on the session replaces it), and whether a claim can start now (`claim_used`,
   * `claim_not_ready`, `claim_backoff`). It stays on the session that asked, with the claim link's secret it carried:
   * only that session begins the exchange. Memory only; costs no guess.
   */
  async localClaimStart(
    identity: Identity,
    session: SessionScope | null,
    input: { link?: string | undefined } = {},
    protocolMinor?: number,
  ): Promise<{ claimId: string; expiresAt: string }> {
    this.requireLocalClaim(session?.transport);
    if (!session) throw new SessionOpError('unavailable', 'Claim this Whombat over a session.');
    // An app from before the proof round would name the person before this box proved itself: it updates first.
    if (protocolMinor !== undefined && protocolMinor < LOCAL_CLAIM_PROVE_MINOR) throw updateAppError();
    const now = this.now();
    if (await this.isClaimed()) throw trustError('conflict', 'This Whombat is already set up.', 'claim_used');
    this.requireClaimLink(session, input.link);
    if (!this.ceremony.codePassword(now))
      throw new SessionOpError(
        'unavailable',
        'This Whombat isn’t showing a code yet. Try again in a moment.',
        {
          code: 'claim_not_ready',
        },
      );
    await this.refuseInBackoff(identity.peerId, now);
    const claimId = `lcl_${randomBytes(16).toString('base64url')}`;
    const expiresAt = new Date(now.getTime() + LOCAL_CLAIM_TTL_S * 1000);
    session.localStart = { claimId, expiresAt, link: input.link };
    return { claimId, expiresAt: expiresAt.toISOString() };
  }

  /**
   * `enroll.claim.local.begin {claimId, share}`: only on the session that started that claim id, whose claim
   * link is checked again here; the CPace responder with the console letters bound to both Noise keys and the claim id
   * (`localClaimPakeResponder`), kept for this session like `enroll.claim.begin` (one attempt counted). Refused
   * when claimed, in backoff, outside a claim window the manager requires, without the start (`claim_start_missing`) or
   * for an invalid share (not counted).
   */
  async localClaimBegin(
    identity: Identity,
    session: SessionScope | null,
    input: { claimId: string; share: string },
  ): Promise<{ share: string }> {
    this.requireLocalClaim(session?.transport);
    if (!session) throw new SessionOpError('unavailable', 'Claim this Whombat over a session.');
    const now = this.now();
    const state = await this.state();
    if (state.claimConsumedAt) throw trustError('conflict', 'This Whombat is already set up.', 'claim_used');
    const start = session.localStart ?? null;
    if (!start || start.claimId !== input.claimId || start.expiresAt <= now)
      throw trustError(
        'conflict',
        'This claim ran out. Start again with the code on the screen.',
        'claim_start_missing',
      );
    // The exchange begins where its start was allowed: at the own address that takes the claim link, on this session.
    this.requireClaimLink(session, start.link);
    // The letters, the generation they belong to and the window they were asked for in, taken together before anything
    // waits (MR-51): the exchange is counted on that very window, whatever the clock said when it was asked. The window
    // first: one that just ran out takes its letters with it.
    const window = this.ceremony.liveWindow(now);
    const code = this.ceremony.codePassword(now);
    if (!code)
      throw new SessionOpError(
        'unavailable',
        'This Whombat isn’t showing a code yet. Try again in a moment.',
        {
          code: 'claim_not_ready',
        },
      );
    const windowOpen = this.claimWindowOpen(state, now);
    this.requireClaimWindow(state, windowOpen);
    await this.refuseInBackoff(identity.peerId, now);
    let pake: ReturnType<typeof localClaimPakeResponder>;
    try {
      pake = localClaimPakeResponder(
        {
          password: code.password,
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
    // New letters asked for at the box give every device its tries again, whatever it began before.
    const attemptId = await this.recordClaimAttempt(identity.peerId, now, windowOpen, window);
    session.claimProof = null;
    session.claimBegin = {
      claimId: input.claimId,
      method: 'code',
      local: true,
      tags: pake.tags,
      expiresAt: new Date(now.getTime() + CLAIM_BEGIN_TTL_MS),
      generation: code.generation,
      attemptId,
    };
    return { share: pake.share };
  }

  /**
   * `enroll.claim.local.prove {claimId, confirm}`: the proofs alone, before the person is named. The session's live
   * local begin is used up whatever happens and `confirm` checked against it in constant time, one verdict at a time
   * across all sessions. A device that used its wrong tries on the letters showing is refused here too, untried,
   * however many exchanges it began before its first wrong one. A mismatch is one wrong guess (the letters rotate, the
   * backoff counts). A match answers the box's own tag and lets this session claim once (`enroll.claim.local`), with
   * the letters it proved and within the time its exchange had: a proof gets no time of its own.
   */
  async localClaimProve(
    identity: Identity,
    session: SessionScope | null,
    input: { claimId: string; confirm: string },
  ): Promise<{ confirm: string }> {
    this.requireLocalClaim(session?.transport);
    if (!session) throw new SessionOpError('unavailable', 'Claim this Whombat over a session.');
    return this.oneVerdict(async () => {
      const begin = session.claimBegin ?? null;
      session.claimBegin = null;
      session.claimProof = null;
      const now = this.now();
      // Letters asked for at the box that ran out a moment ago are gone before this proof is looked at.
      this.ceremony.liveWindow(now);
      if (
        !begin?.local ||
        begin.claimId !== input.claimId ||
        begin.expiresAt <= now ||
        // The letters changed since this begin: it can't be proved any more.
        begin.generation !== this.ceremony.generation
      )
        throw trustError(
          'conflict',
          'This claim wasn’t started on this connection, or it ran out. Enter the code again.',
          'claim_begin_missing',
        );
      const state = await this.bounded(this.state(), 'read the claim');
      if (state.claimConsumedAt)
        throw trustError('conflict', 'This Whombat is already set up.', 'claim_used');
      this.requireClaimWindow(state, this.claimWindowOpen(state, now));
      // Asked here again, in line with every other verdict: exchanges this device began before its first wrong try
      // don't give it more tries than a device has.
      if (this.ceremony.windowSpent(identity.peerId, now)) throw this.triesSpentError();
      if (!claimConfirmEqual(begin.tags.client, input.confirm)) {
        await this.recordClaimFailure(identity.peerId, 'code', now);
        throw trustError(
          'forbidden',
          'That code isn’t right. Check your Whombat’s screen and try again.',
          'claim_invalid',
        );
      }
      // Where a claim needs a window, the proof ends with the one it was made in: it never finishes in the next.
      const windowEnd = state.claimWindowRequired ? this.claimWindowEnd(state, now) : null;
      session.localStart = null;
      session.claimProof = {
        claimId: begin.claimId,
        expiresAt: windowEnd && windowEnd < begin.expiresAt ? windowEnd : begin.expiresAt,
        generation: begin.generation,
        attemptId: begin.attemptId,
      };
      return { confirm: begin.tags.appliance };
    });
  }

  /**
   * `enroll.claim.local {claimId, account, endpoint}`: once, on the session that proved it knows the
   * letters and was shown the box's proof (`claim_proof_missing` otherwise). It makes `account` the person's, with this
   * device (`via: 'claim'`, a signed `appliance.claimed` with method `local`), as `enroll.claim` does. The proof must
   * still stand: within the time of its exchange, and for the letters showing now. It is checked and the claim written
   * in line with the verdicts and with new letters asked for at the box, so letters the person retired never finish a
   * claim. The form that came with the client's tag and the account together is refused unread (`claim_update_app`).
   */
  async localClaim(
    identity: Identity,
    session: SessionScope | null,
    input: {
      claimId: string;
      confirm?: string | undefined;
      account: { name: string; email: string };
      endpoint: { label: string; platform: EndpointPlatform };
      locale?: string | undefined;
    },
  ) {
    this.requireLocalClaim(session?.transport);
    if (input.confirm !== undefined) {
      if (session) session.claimBegin = null;
      throw updateAppError();
    }
    const done = await this.oneVerdict(async () => {
      const proof = session?.claimProof ?? null;
      if (session) session.claimProof = null;
      const now = this.now();
      // Letters asked for at the box that ran out a moment ago take their proofs with them.
      this.ceremony.liveWindow(now);
      if (!this.proofStands(proof, input.claimId, now))
        throw trustError(
          'conflict',
          'This claim ran out. Enter the code on the screen again.',
          'claim_proof_missing',
        );
      // The wait for the write ends before the next verdict is due. Past it nothing is claimed behind the device's
      // back: the transaction asks last whether anyone still waits. Should it have ended already, the box is claimed
      // all the same, and says so when the write comes back.
      let gaveUp = false;
      const written = this.commitClaim(identity, input, 'local', () => gaveUp).then((claimed) => {
        this.ceremony.markClaimed();
        return claimed;
      });
      try {
        return {
          ...(await this.bounded(written, 'write the claim', () => {
            gaveUp = true;
          })),
          attemptId: proof.attemptId,
        };
      } catch (err) {
        if (gaveUp)
          void written
            .then(({ endpointId, accountId, locale }) =>
              this.afterClaim(endpointId, proof.attemptId, accountId, locale),
            )
            .catch(() => undefined);
        throw err;
      }
    });
    return this.afterClaim(done.endpointId, done.attemptId, done.accountId, done.locale);
  }

  /** Whether a session's proof is the one for `claimId`, in time, and for the letters showing now. */
  private proofStands(proof: ClaimProof | null, claimId: string, now: Date): proof is ClaimProof {
    return (
      proof !== null &&
      proof.claimId === claimId &&
      proof.expiresAt > now &&
      proof.generation === this.ceremony.generation
    );
  }
}
