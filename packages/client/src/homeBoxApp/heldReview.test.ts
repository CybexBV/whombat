/**
 * Home's review of a held control (Home API 2.46): shown only when Home answered exactly the review asked for, for the
 * change the person made, with Home's own ends, as time left while Home's clock isn't set, and never sent once it
 * expired.
 */
import type { HeldError } from '@whombat/home-api/v2';
import { TARGET_FIXTURES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HeldControl,
  type HeldReviewed,
  heldHomeNow,
  heldReviewAnswer,
  heldReviewAsk,
  heldReviewView,
} from './heldReview';

const held = TARGET_FIXTURES.held as HeldError;
// This phone's clock is two hours behind Home's; what counts is the time passed since the answer came.
const LOCAL = Date.parse(held.at) - 2 * 3_600_000;
const control: HeldControl = { held, receivedAt: LOCAL };
const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };

function reviewed(over: Partial<HeldReviewed> = {}): HeldReviewed {
  return {
    status: 'review',
    review: 'rv-blind-1',
    request: {
      target: held.target,
      revision: held.revision,
      request: 'req-1',
      choice: { kind: 'set', intent: held.intent },
    },
    expires: '2026-12-12T14:42:00+01:00',
    current: { kind: 'timer', at: '2026-12-12T15:02:00+01:00' },
    proposed: { kind: 'timer', at: '2026-12-12T15:32:00+01:00' },
    confirm: true,
    ...over,
  };
}

describe('heldReviewAnswer', () => {
  const asked = heldReviewAsk(control, 'wReviewAsk001');
  const answer = (request: Record<string, unknown>) => ({ ...reviewed(), request });

  it('asks for the same target, revision and change, with a request id of its own and nothing more', () => {
    expect(asked).toEqual({
      target: held.target,
      revision: held.revision,
      request: 'wReviewAsk001',
      choice: { kind: 'set', intent: held.intent },
    });
  });

  it('takes Home’s review only when it is exactly the one asked for', () => {
    expect(heldReviewAnswer(asked, answer(asked))).toMatchObject({ status: 'review', request: asked });
    const others: Record<string, unknown>[] = [
      { ...asked, request: 'wReviewAsk002' },
      { ...asked, target: 'ht_kitchenlampaaaaa' },
      { ...asked, revision: held.revision + 1 },
      { ...asked, proposal: 'wProposal0001' },
      { ...asked, choice: { kind: 'set', intent: held.intent, seconds: 600 } },
      { ...asked, choice: { kind: 'set', intent: { action: 'position', value: 0 } } },
      { ...asked, choice: { kind: 'extend', seconds: 600 } },
      // An option the contract doesn't know is no review at all.
      { ...asked, choice: { kind: 'set', intent: held.intent, force: true } },
    ];
    for (const request of others) expect(heldReviewAnswer(asked, answer(request))).toBeNull();
  });

  it('takes no refusal and nothing that isn’t a review', () => {
    expect(heldReviewAnswer(asked, { status: 'refused', problem: 'changed' })).toBeNull();
    expect(heldReviewAnswer(asked, { ...answer(asked), expires: 'soon' })).toBeNull();
    expect(heldReviewAnswer(asked, null)).toBeNull();
  });
});

describe('heldReviewView', () => {
  it('shows Home’s ends for the blind the person moved, on Home’s clock', () => {
    expect(heldHomeNow(control, LOCAL + 30_000)).toBe(Date.parse(held.at) + 30_000);
    expect(heldReviewView(control, reviewed(), o, LOCAL + 30_000)).toEqual({
      title: 'Change · Garden blind',
      sub: 'Another choice stands. Check when it ends before you replace it.',
      current: '15:02',
      proposed: '15:32',
      hint: 'Your choice pauses routines for it until 15:32.',
      confirm: 'Change',
      expired: false,
      action: 'position',
    });
  });

  it('says how long is left while Home’s clock isn’t set', () => {
    const untrusted: HeldControl = { ...control, held: { ...held, clock: 'untrusted' } };
    const view = heldReviewView(untrusted, reviewed(), o, LOCAL);
    expect(view?.current).toBe('In 30 minutes');
    expect(view?.proposed).toBe('In 60 minutes');
    expect(view?.hint).toBe('Your choice pauses routines for it for 60 minutes.');
  });

  it('names Stop and the power actions as their buttons do, in Dutch too', () => {
    const stop: HeldControl = { ...control, held: { ...held, intent: { action: 'stop', value: 'stop' } } };
    const review = reviewed({
      request: { ...reviewed().request, choice: { kind: 'set', intent: { action: 'stop', value: 'stop' } } },
      proposed: null,
    });
    const view = heldReviewView(stop, review, { ...o, locale: 'nl' }, LOCAL);
    expect(view?.title).toBe('Stoppen · Garden blind');
    expect(view?.proposed).toBe('Nu');
    // The review's mark follows what was held: Stop's own, not the blind's position.
    expect(view?.action).toBe('stop');
  });

  it('shows no review of another target or another change than the one the person made', () => {
    const other = reviewed({ request: { ...reviewed().request, target: 'ht_kitchenlampaaaa' } });
    expect(heldReviewView(control, other, o, LOCAL)).toBeNull();
    const changed = reviewed({
      request: { ...reviewed().request, choice: { kind: 'set', intent: { action: 'position', value: 20 } } },
    });
    expect(heldReviewView(control, changed, o, LOCAL)).toBeNull();
    const resume = reviewed({ request: { ...reviewed().request, choice: { kind: 'resume' } } });
    expect(heldReviewView(control, resume, o, LOCAL)).toBeNull();
    const older = reviewed({ request: { ...reviewed().request, revision: held.revision - 1 } });
    expect(heldReviewView(control, older, o, LOCAL)).toBeNull();
    const longer = reviewed({
      request: { ...reviewed().request, choice: { kind: 'set', intent: held.intent, seconds: 3600 } },
    });
    expect(heldReviewView(control, longer, o, LOCAL)).toBeNull();
  });

  it('marks an expired review on Home’s clock, whatever this phone’s clock says', () => {
    expect(heldReviewView(control, reviewed(), o, LOCAL + 9 * 60_000)?.expired).toBe(false);
    expect(heldReviewView(control, reviewed(), o, LOCAL + 10 * 60_000)?.expired).toBe(true);
  });
});
