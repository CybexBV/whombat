// A House setup turn's wait follows the step the previous turn answered.
import {
  HOUSE_CLIENT_MIN_TURN_WAIT_MS,
  houseClientSetupTurnWaitMs,
  houseSetupTurnLimitMs,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createHouseSetupWaits } from './house-setup-wait';

const BEGIN = 'house.native.setupBegin';
const CONTINUE = 'house.native.setupContinue';
const turn = (body: unknown) => ({ status: 200, body, requestId: 'req_x' });
const continueWire = (setupId: string) => ({ body: { setupId, answer: { kind: 'pairing_open' } } });

describe('house setup waits', () => {
  it('waits at least a pairing window’s own time and a minute, never less than usual', () => {
    const waits = createHouseSetupWaits();
    expect(waits.optionsFor(BEGIN, { body: {} }, {}).acceptedWaitMs).toBe(HOUSE_CLIENT_MIN_TURN_WAIT_MS);
    // Nothing known about the setup yet: the usual wait.
    expect(waits.optionsFor(CONTINUE, continueWire('hst_a'), {}).acceptedWaitMs).toBe(
      HOUSE_CLIENT_MIN_TURN_WAIT_MS,
    );

    const pairing = { kind: 'pairing_window', stepKey: 'zigbee.permit_join', seconds: 270 };
    waits.remember(BEGIN, turn({ kind: 'step', setupId: 'hst_a', step: pairing, state: null }));
    const longWait = waits.optionsFor(CONTINUE, continueWire('hst_a'), {}).acceptedWaitMs ?? 0;
    expect(longWait).toBe(houseClientSetupTurnWaitMs(pairing));
    expect(longWait).toBeGreaterThanOrEqual(houseSetupTurnLimitMs(pairing) + 60_000);

    // A short step keeps the usual wait; a finished setup is forgotten.
    waits.remember(
      CONTINUE,
      turn({ kind: 'step', setupId: 'hst_a', step: { kind: 'pin', stepKey: 'x', length: 6 } }),
    );
    expect(waits.optionsFor(CONTINUE, continueWire('hst_a'), {}).acceptedWaitMs).toBe(
      HOUSE_CLIENT_MIN_TURN_WAIT_MS,
    );
    waits.remember(BEGIN, turn({ kind: 'step', setupId: 'hst_b', step: pairing, state: null }));
    waits.remember(CONTINUE, turn({ kind: 'done', setupId: 'hst_b', instanceId: 'hin_b', title: 'Stick' }));
    expect(waits.optionsFor(CONTINUE, continueWire('hst_b'), {}).acceptedWaitMs).toBe(
      HOUSE_CLIENT_MIN_TURN_WAIT_MS,
    );
  });

  it('leaves other calls and a caller’s own wait alone', () => {
    const waits = createHouseSetupWaits();
    expect(waits.optionsFor('messages.send', { body: {} }, {})).toEqual({});
    expect(waits.optionsFor(CONTINUE, continueWire('hst_a'), { acceptedWaitMs: 5 }).acceptedWaitMs).toBe(5);
  });
});
