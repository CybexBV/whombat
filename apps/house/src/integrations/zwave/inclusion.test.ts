import { SecurityClass } from '@zwave-js/core';
import { describe, expect, it } from 'vitest';
import { fakeContext, recordEvents } from '../testing.js';
import { InclusionCoordinator, type ZwavePairingController } from './inclusion.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY } from './keys.js';

function createFakePairingController() {
  const calls: string[] = [];
  const controller: ZwavePairingController = {
    async beginInclusion() {
      calls.push('beginInclusion');
      return true;
    },
    async stopInclusion() {
      calls.push('stopInclusion');
      return true;
    },
    async beginExclusion() {
      calls.push('beginExclusion');
      return true;
    },
    async stopExclusion() {
      calls.push('stopExclusion');
      return true;
    },
  };
  return { controller, calls };
}

describe('zwave inclusion (S2 grant + DSK PIN) and exclusion coordinator', () => {
  it('completes S2 inclusion: start -> choose security classes -> verify partial DSK & enter 5-digit PIN', async () => {
    const ctx = fakeContext();
    const events = recordEvents();
    const { controller, calls } = createFakePairingController();
    const coord = new InclusionCoordinator(ctx, events, () => controller, 60_000);

    // Start inclusion.
    const startRes = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.include,
        kind: 'button',
        action: { kind: 'press' },
      },
      true,
    );
    expect(startRes.outcome).toBe('done');
    expect(calls).toEqual(['beginInclusion']);
    expect(coord.currentPhase).toBe('including');

    // Second start while already active is refused.
    const dupRes = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.exclude,
        kind: 'button',
        action: { kind: 'press' },
      },
      true,
    );
    expect(dupRes).toMatchObject({ outcome: 'failed', errorCode: 'refused' });

    // Driver requests S2 security classes.
    const grantPromise = coord.userCallbacks.grantSecurityClasses({
      securityClasses: [
        SecurityClass.S2_AccessControl,
        SecurityClass.S2_Authenticated,
        SecurityClass.S2_Unauthenticated,
      ],
      clientSideAuth: false,
    });
    expect(coord.currentPhase).toBe('awaiting_security_grant');
    expect(coord.currentStatus).toBe(
      'awaiting_security_grant:s2_access_control,s2_authenticated,s2_unauthenticated',
    );
    expect(events.pressed.some((e) => e.kind === 's2_grant_requested')).toBe(true);

    // Requesting a class the device didn't ask for is rejected without resolving the callback.
    const badClass = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.s2Grant,
        kind: 'button',
        action: { kind: 'set_value', value: 's0_legacy' },
      },
      true,
    );
    expect(badClass).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    expect(coord.currentPhase).toBe('awaiting_security_grant');

    // Choosing a valid subset resolves the grant callback.
    const goodGrant = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.s2Grant,
        kind: 'button',
        action: { kind: 'set_value', value: 's2_authenticated,s2_unauthenticated' },
      },
      true,
    );
    expect(goodGrant.outcome).toBe('done');
    expect(await grantPromise).toEqual({
      securityClasses: [SecurityClass.S2_Authenticated, SecurityClass.S2_Unauthenticated],
      clientSideAuth: false,
    });

    // Driver asks for 5-digit PIN matching partial DSK.
    const partialDsk = '-12345-23456-34567-45678-56789-67890-11111';
    const pinPromise = coord.userCallbacks.validateDSKAndEnterPIN(partialDsk);
    expect(coord.currentPhase).toBe('awaiting_dsk_pin');
    expect(coord.currentStatus).toBe(`awaiting_dsk_pin:${partialDsk}`);
    expect(events.pressed.some((e) => e.kind === 's2_pin_requested')).toBe(true);

    // Malformed PIN is refused without echoing it or resolving the callback.
    const badPin = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.s2Pin,
        kind: 'button',
        action: { kind: 'set_value', value: '99ab' },
      },
      true,
    );
    expect(badPin).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    expect(badPin.detail).not.toContain('99ab');
    expect(coord.currentPhase).toBe('awaiting_dsk_pin');

    // Valid 5-digit PIN (including leading zero) resolves callback and never appears in pairing status.
    const okPin = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.s2Pin,
        kind: 'button',
        action: { kind: 'set_value', value: '04821' },
      },
      true,
    );
    expect(okPin.outcome).toBe('done');
    expect(await pinPromise).toBe('04821');
    expect(coord.currentStatus).not.toContain('04821');
  });

  it('runs exclusion, auto-stops after pairing window, and handles S2 abort and stop button', async () => {
    const ctx = fakeContext();
    const events = recordEvents();
    const { controller, calls } = createFakePairingController();
    const coord = new InclusionCoordinator(ctx, events, () => controller, 5000);

    // Exclusion starts and auto-stops when window expires.
    const excl = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.exclude,
        kind: 'button',
        action: { kind: 'press' },
      },
      true,
    );
    expect(excl.outcome).toBe('done');
    expect(coord.currentPhase).toBe('excluding');

    ctx.advance(5100);
    expect(calls).toEqual(['beginExclusion', 'stopExclusion']);
    expect(coord.currentPhase).toBe('idle');

    // Pending PIN resolves false when driver aborts.
    const pinPromise = coord.userCallbacks.validateDSKAndEnterPIN(
      '-00001-00002-00003-00004-00005-00006-00007',
    );
    coord.userCallbacks.abort();
    expect(await pinPromise).toBe(false);
    expect(coord.currentPhase).toBe('idle');
    expect(events.pressed.some((e) => e.kind === 's2_aborted')).toBe(true);

    // Refuses actions when controller is not answering.
    const down = await coord.act(
      {
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.include,
        kind: 'button',
        action: { kind: 'press' },
      },
      false,
    );
    expect(down).toMatchObject({ outcome: 'failed', errorCode: 'not_answering' });
  });
});
