import { HomeBoxCallOutput } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, ERROR_EXAMPLES, TARGET_FIXTURES as fixtures } from '../src/v2/examples.js';
import {
  answerForMinor,
  errorForMinor,
  HeldError,
  HOME_API,
  HOME_NATIVE_CONTROL_MINOR,
  HomeError,
  heldNeedsReview,
  heldReviewRequest,
  LogicalTarget,
  TargetChoiceResult,
  TargetDecision,
  TargetRequest,
  TargetsPage,
  targetRequestFits,
  targetView,
} from '../src/v2/index.js';

const page = TargetsPage.parse(CALL_EXAMPLES.targets.output);
const blind = LogicalTarget.parse(fixtures.blind);
const now = Date.parse(page.at);

describe('Home API 2.46: native control', () => {
  it('is this version’s newest minor', () => {
    expect(HOME_NATIVE_CONTROL_MINOR).toBe(46);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_NATIVE_CONTROL_MINOR);
  });

  it('reads a page without a policy and says whether Home’s clock is trusted', () => {
    expect(page.permissions.policy).toBeUndefined();
    expect(page.clock).toBe('trusted');
    expect(TargetsPage.safeParse({ ...page, clock: 'untrusted' }).success).toBe(true);
    expect(TargetsPage.safeParse({ ...page, clock: 'unknown' }).success).toBe(false);
    // A 2.13 page from an older box still reads, policy and all.
    const older = { ...page, clock: undefined, permissions: { ...page.permissions, policy: 'existing' } };
    expect(TargetsPage.safeParse(older).success).toBe(true);
  });

  it('offers a blind held by another resident only through a reviewed choice', () => {
    const p = TargetsPage.parse({ ...page, targets: [blind] });
    const view = targetView(HOME_API.minor, p, now);
    expect(view.view).toBe('targets');
    const set: TargetRequest = {
      target: blind.target,
      revision: blind.revision,
      request: 'preflight-only',
      choice: { kind: 'set', intent: { action: 'position', value: 80 } },
    };
    expect(targetRequestFits(blind, set, now)).toBe(true);
    const held = HeldError.parse(fixtures.held);
    expect(heldNeedsReview(held)).toBe(true);
    expect(TargetRequest.parse(heldReviewRequest(held, 'review-blind-1'))).toEqual({
      target: blind.target,
      revision: 7,
      request: 'review-blind-1',
      choice: { kind: 'set', intent: { action: 'position', value: 80 } },
    });
    expect(heldNeedsReview({ problem: 'protection' })).toBe(false);
  });

  it('never says held for what 1.2 already answers', () => {
    for (const problem of [
      'paused',
      'restore',
      'not_allowed',
      'unsupported',
      'offline',
      'missing',
      'expired',
    ])
      expect(HeldError.safeParse({ ...fixtures.held, problem }).success, problem).toBe(false);
    expect(HomeError.safeParse(fixtures.held).success).toBe(true);
    expect(ERROR_EXAMPLES.held).toEqual(fixtures.held);
  });

  it('carries held through Whombat’s session, for a screen’s control', () => {
    expect(HomeBoxCallOutput.safeParse({ ok: false, api: HOME_API, error: fixtures.held }).success).toBe(
      true,
    );
  });

  it('carries a blocked setting without offering an override, and asks earlier apps to update', () => {
    const error = HomeError.parse({ code: 'not_controllable', why: 'held', value: 'lamp.colour-temp' });
    expect(HomeBoxCallOutput.parse({ ok: false, api: HOME_API, error })).toMatchObject({ error });
    expect(errorForMinor(error, 46, HOME_API)).toEqual(error);
    for (const minor of [13, 45])
      expect(errorForMinor(error, minor, HOME_API)).toEqual({
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: 'whombat',
      });
  });

  it('tells an older asker unsupported_version for held, so its app changes nothing', () => {
    const held = HomeError.parse(fixtures.held);
    expect(errorForMinor(held, HOME_NATIVE_CONTROL_MINOR, HOME_API)).toEqual(held);
    for (const minor of [13, 44, 45])
      expect(errorForMinor(held, minor, HOME_API)).toEqual({
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: 'whombat',
      });
  });

  it('gives an older asker the pilot policy, no clock and no new feedback', () => {
    const decision = TargetDecision.parse(fixtures.noFeedback);
    const lamp = page.targets[0] as LogicalTarget;
    const current = TargetsPage.parse({ ...page, targets: [{ ...lamp, decision }] });
    const older = answerForMinor('targets', current, 45);
    expect(older.permissions.policy).toBe('pilot');
    expect(older.clock).toBeUndefined();
    expect(older.targets[0]?.decision?.result).toMatchObject({ feedback: { status: 'unknown' } });
    expect(TargetsPage.safeParse(older).success).toBe(true);
    // At 2.46 nothing of the older shape comes back, even from a page that still had a policy.
    const withPolicy = { ...current, permissions: { ...current.permissions, policy: 'existing' as const } };
    expect(answerForMinor('targets', withPolicy, 46).permissions.policy).toBeUndefined();
    expect(answerForMinor('targets', current, 46)).toEqual(current);
  });

  it('says a timed end isn’t known to an older asker while Home’s clock is untrusted', () => {
    const untrusted = TargetsPage.parse({ ...page, clock: 'untrusted', targets: [blind] });
    const older = answerForMinor('targets', untrusted, 45);
    expect(older.targets[0]?.hold).toMatchObject({ end: { kind: 'unknown' }, extend: false, resume: true });
    expect(TargetsPage.safeParse(older).success).toBe(true);
    // From 2.46 the end stays in Home's own clock: the app shows the time left.
    expect(answerForMinor('targets', untrusted, 46).targets[0]?.hold?.end).toEqual(blind.hold?.end);
  });

  it('maps no_feedback in a choice’s answer for an older asker', () => {
    const decision = TargetDecision.parse(fixtures.noFeedback);
    const accepted = TargetChoiceResult.parse({
      ...CALL_EXAMPLES['targets.choose'].output,
      decision,
    });
    expect(answerForMinor('targets.choose', accepted, 46)).toEqual(accepted);
    const older = answerForMinor('targets.choose', accepted, 45);
    expect(older).toMatchObject({ decision: { result: { feedback: { status: 'unknown' } } } });
    expect(TargetChoiceResult.safeParse(older).success).toBe(true);
  });
});
