/**
 * Home's review of a held control (Home API 2.46): shown only when Home answered exactly the review asked for, for the
 * change the person made, with Home's own ends, as time left while Home's clock isn't set, and never sent once it
 * expired. A setting is named exactly as Home reviewed it, the way the product's own controls say it.
 */
import type { HeldError, TargetIntent } from '@whombat/home-api/v2';
import { TARGET_FIXTURES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeBlindText } from '../homeBox/control';
import {
  type HeldControl,
  type HeldReviewed,
  heldHomeNow,
  heldReviewAnswer,
  heldReviewAsk,
  heldReviewView,
} from './heldReview';
import { homeRoomWords } from './roomPilot';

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

/** The review's title for a held change of the garden blind to `intent`, reviewed by Home as it was asked. */
function titleOf(intent: TargetIntent, locale = 'en'): string | undefined {
  const changed: HeldControl = { ...control, held: { ...held, intent } };
  const review = reviewed({ request: { ...reviewed().request, choice: { kind: 'set', intent } } });
  return heldReviewView(changed, review, { ...o, locale }, LOCAL)?.title;
}

describe('heldReviewView', () => {
  it('shows Home’s ends for the blind the person moved, on Home’s clock', () => {
    expect(heldHomeNow(control, LOCAL + 30_000)).toBe(Date.parse(held.at) + 30_000);
    expect(heldReviewView(control, reviewed(), o, LOCAL + 30_000)).toEqual({
      title: 'Change · Garden blind · 80 % closed',
      sub: 'Another choice stands. Check when it ends before you replace it.',
      current: '15:02',
      proposed: '15:32',
      hint: 'Your choice pauses routines for it until 15:32.',
      confirm: 'Change',
      expired: false,
      action: 'position',
    });
  });

  it('asks for confirmation without inventing a previous choice on an Ask me control', () => {
    const review = reviewed({ current: null });
    expect(heldReviewView(control, review, o, LOCAL)).toMatchObject({
      sub: 'It needs a confirmation first.',
      current: 'No pause',
      proposed: '15:32',
    });
    expect(heldReviewView(control, review, { ...o, locale: 'nl' }, LOCAL)?.sub).toBe(
      'Er is eerst een bevestiging nodig.',
    );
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
    // A switch's own word says what it does: no setting after it.
    expect(titleOf({ action: 'power', value: true })).toBe('Turn on · Garden blind');
    expect(titleOf({ action: 'power', value: false }, 'nl')).toBe('Uitzetten · Garden blind');
  });

  it('names the exact setting Home reviewed, as the controls say it, in Dutch too', () => {
    const cases: [TargetIntent, string, string][] = [
      [{ action: 'position', value: 0 }, 'Open', 'Open'],
      [{ action: 'position', value: 100 }, 'Closed', 'Dicht'],
      [{ action: 'position', value: 80 }, '80 % closed', '80 % dicht'],
      [{ action: 'position', value: 0.5 }, '0.5 % closed', '0,5 % dicht'],
      [{ action: 'position', value: 99.5 }, '99.5 % closed', '99,5 % dicht'],
      [{ action: 'brightness', value: 60 }, 'Brightness 60 %', 'Helderheid 60 %'],
      [{ action: 'speed', value: 40.25 }, 'Speed 40.25 %', 'Snelheid 40,25 %'],
      [{ action: 'setpoint', value: 21 }, 'Temperature 21.0 °C', 'Temperatuur 21,0 °C'],
      [{ action: 'setpoint', value: 21.25 }, 'Temperature 21.25 °C', 'Temperatuur 21,25 °C'],
      [{ action: 'setpoint', value: -1.5 }, 'Temperature −1.5 °C', 'Temperatuur −1,5 °C'],
      [{ action: 'current', value: 16 }, 'Charging current 16 A', 'Laadstroom 16 A'],
      [{ action: 'current', value: 6.5 }, 'Charging current 6.5 A', 'Laadstroom 6,5 A'],
    ];
    for (const [intent, en, nl] of cases) {
      expect(titleOf(intent), `${intent.action} ${intent.value}`).toBe(`Change · Garden blind · ${en}`);
      expect(titleOf(intent, 'nl'), `${intent.action} ${intent.value}`).toBe(
        `Wijzigen · Garden blind · ${nl}`,
      );
    }
  });

  it('counts a blind the way its own slider does: 0 open, 100 closed', () => {
    for (const value of [0, 1, 10, 80, 99, 100])
      for (const locale of ['en', 'nl'])
        expect(titleOf({ action: 'position', value }, locale)).toBe(
          `${homeRoomWords(locale).act.change} · Garden blind · ${homeBlindText(value, { locale })}`,
        );
  });

  it('never says two settings alike: nothing is rounded', () => {
    const values = [0, 1e-7, 0.4, 0.5, 1, 79.6, 80, 80.4, 99.5, 99.99999999999999, 100];
    for (const action of ['position', 'brightness', 'speed', 'setpoint', 'current'] as const) {
      const titles = values.map((value) => titleOf({ action, value } as TargetIntent));
      expect(new Set(titles).size, action).toBe(values.length);
    }
    expect(titleOf({ action: 'position', value: 1e-7 })).toBe('Change · Garden blind · 0.0000001 % closed');
    expect(titleOf({ action: 'setpoint', value: 5e-324 })).toBe(
      'Change · Garden blind · Temperature 5e-324 °C',
    );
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
