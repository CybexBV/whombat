import { describe, expect, it } from 'vitest';
import { fakeContext, recordEvents } from '../testing.js';
import { InstancePairingCoordinator, type ZwavePairingController } from './inclusion.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY } from './keys.js';

function createFakePairingController(opts?: {
  nodes?: Map<number, { dead?: boolean; failed?: boolean; title?: string }>;
}) {
  const nodes = opts?.nodes ?? new Map<number, { dead?: boolean; failed?: boolean; title?: string }>();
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
    hasNode: (id) => nodes.has(id),
    isNodeDead: (id) => Boolean(nodes.get(id)?.dead),
    getNodeTitle: (id) => nodes.get(id)?.title ?? `Z-Wave node ${id}`,
    async isFailedNode(id) {
      calls.push(`isFailedNode:${id}`);
      return Boolean(nodes.get(id)?.failed);
    },
    async removeFailedNode(id) {
      calls.push(`removeFailedNode:${id}`);
      nodes.delete(id);
    },
  };
  return { controller, calls, nodes };
}

describe('zwave running-instance inclusion, exclusion, and removeDevice', () => {
  it('runs S2 inclusion via beginSetup/continueSetup (class choice + 5-digit DSK PIN without echoing PIN)', async () => {
    const ctx = fakeContext();
    const events = recordEvents();
    const fake = createFakePairingController();
    const coord = new InstancePairingCoordinator(ctx, events, () => fake.controller);

    expect(coord.stateOf(CONTROLLER_CAP_KEYS.pairingOpen, true)?.value).toBe(false);

    const ac = new AbortController();
    const step1 = await coord.beginSetup({ found: null, host: null }, ac.signal, true);
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.kind).toBe('form');
    expect(step1.step.stepKey).toBe('zwave.step.device_action');

    const step2 = await coord.continueSetup(
      step1.state,
      { kind: 'form', values: { action: 'include' } },
      ac.signal,
      true,
    );
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step') return;
    expect(step2.step.kind).toBe('pairing_window');
    expect(coord.isPairingOpen).toBe(true);
    expect(coord.stateOf(CONTROLLER_CAP_KEYS.pairingOpen, true)?.value).toBe(true);

    // zwave-js asks for S2 security classes (S2 Access Control = 2, S2 Authenticated = 1, S2 Unauthenticated = 0).
    const grantPromise = coord.userCallbacks.grantSecurityClasses({
      securityClasses: [2, 1, 0],
      clientSideAuth: false,
    });

    const step3 = await coord.continueSetup(step2.state, { kind: 'pairing_open' }, ac.signal, true);
    expect(step3.kind).toBe('step');
    if (step3.kind !== 'step') return;
    expect(step3.step.kind).toBe('choose');
    if (step3.step.kind !== 'choose') return;
    expect(step3.step.choices.map((c) => c.key)).toEqual([
      's2_access_control',
      's2_authenticated',
      's2_unauthenticated',
    ]);

    // Reject unrequested security class (S0 Legacy) and keep the choose step.
    const badClass = await coord.continueSetup(
      step3.state,
      { kind: 'choose', keys: ['s0_legacy'] },
      ac.signal,
      true,
    );
    expect(badClass.kind).toBe('error');
    if (badClass.kind === 'error') {
      expect(badClass.errorCode).toBe('refused');
      expect(badClass.step?.kind).toBe('choose');
    }

    // Grant S2 Access Control + S2 Authenticated -> zwave-js next prompts for the 5-digit DSK PIN.
    const nextPinTurn = coord.continueSetup(
      step3.state,
      { kind: 'choose', keys: ['s2_access_control', 's2_authenticated'] },
      ac.signal,
      true,
    );
    expect(await grantPromise).toEqual({ securityClasses: [2, 1], clientSideAuth: false });

    const pinPromise = coord.userCallbacks.validateDSKAndEnterPIN(
      '-12345-23456-34567-45678-56789-67890-11111',
    );
    const step4 = await nextPinTurn;
    expect(step4.kind).toBe('step');
    if (step4.kind !== 'step') return;
    expect(step4.step).toEqual({ kind: 'pin', stepKey: 'zwave.step.s2_pin', length: 5 });

    // Invalid PIN format rejected as wrong_code without echoing the typed secret.
    const badPin = await coord.continueSetup(step4.state, { kind: 'pin', pin: '9999X' }, ac.signal, true);
    expect(badPin.kind).toBe('error');
    if (badPin.kind === 'error') {
      expect(badPin.errorCode).toBe('wrong_code');
      expect(badPin.detail).not.toContain('9999X');
      expect(badPin.step?.kind).toBe('pin');
    }

    // Valid 5-digit PIN -> node joins -> done!
    const doneTurn = coord.continueSetup(step4.state, { kind: 'pin', pin: '54321' }, ac.signal, true);
    expect(await pinPromise).toBe('54321');
    coord.onControllerEvent('node_added', { nodeId: 12, title: 'Front Door Lock' });

    const done = await doneTurn;
    expect(done).toEqual({ kind: 'done', config: null, title: 'Front Door Lock' });
    expect(coord.isPairingOpen).toBe(false);
    expect(fake.calls).toContain('beginInclusion');
  });

  it('stops inclusion and cancels pending S2 callbacks immediately when abort signal fires', async () => {
    const ctx = fakeContext();
    const events = recordEvents();
    const fake = createFakePairingController();
    const coord = new InstancePairingCoordinator(ctx, events, () => fake.controller);

    const ac = new AbortController();
    const s1 = await coord.beginSetup({ found: null, host: null }, ac.signal, true);
    if (s1.kind !== 'step') throw new Error('expected step');
    const s2 = await coord.continueSetup(
      s1.state,
      { kind: 'form', values: { action: 'include' } },
      ac.signal,
      true,
    );
    if (s2.kind !== 'step') throw new Error('expected step');

    const grantPromise = coord.userCallbacks.grantSecurityClasses({
      securityClasses: [1],
      clientSideAuth: false,
    });
    const waitTurn = coord.continueSetup(s2.state, { kind: 'pairing_open' }, ac.signal, true);
    const s3 = await waitTurn;
    expect(s3.kind).toBe('step');

    // Person cancels / leaves the setup card -> abort signal stops inclusion and resolves S2 grant as false.
    ac.abort();
    await new Promise((r) => setImmediate(r));
    expect(await grantPromise).toBe(false);
    expect(fake.calls).toContain('stopInclusion');
    expect(coord.isPairingOpen).toBe(false);
  });

  it('runs exclusion via beginSetup/continueSetup and stops exclusion on abort', async () => {
    const ctx = fakeContext();
    const events = recordEvents();
    const fake = createFakePairingController();
    const coord = new InstancePairingCoordinator(ctx, events, () => fake.controller);

    const ac = new AbortController();
    const s1 = await coord.beginSetup({ found: null, host: null }, ac.signal, true);
    if (s1.kind !== 'step') throw new Error('expected step');
    const s2 = await coord.continueSetup(
      s1.state,
      { kind: 'form', values: { action: 'exclude' } },
      ac.signal,
      true,
    );
    expect(s2.kind).toBe('step');
    if (s2.kind !== 'step') return;
    expect(s2.step.stepKey).toBe('zwave.step.exclude_window');

    const doneTurn = coord.continueSetup(s2.state, { kind: 'pairing_open' }, ac.signal, true);
    await new Promise((r) => setImmediate(r));
    coord.onControllerEvent('node_removed', { nodeId: 8, title: 'Hall Plug' });
    expect(await doneTurn).toEqual({ kind: 'done', config: null, title: 'Hall Plug' });
    expect(coord.isPairingOpen).toBe(false);
  });

  it('removeDevice returns unpaired (excluded live node), forgotten (failed or absent node), and refused (controller or timed-out live node)', async () => {
    const ctx = fakeContext();
    const events = recordEvents();
    const fake = createFakePairingController({
      nodes: new Map([
        [4, { dead: true, failed: true, title: 'Dead Sensor' }],
        [5, { dead: false, failed: false, title: 'Living Plug' }],
        [6, { dead: false, failed: false, title: 'Kitchen Dimmer' }],
      ]),
    });
    const coord = new InstancePairingCoordinator(ctx, events, () => fake.controller);

    // 1. Controller itself -> refused.
    const ctrlRes = await coord.removeDevice(CONTROLLER_DEVICE_KEY, new AbortController().signal, true);
    expect(ctrlRes.outcome).toBe('refused');

    // 2. Failed/dead node -> removeFailedNode -> forgotten.
    const deadRes = await coord.removeDevice('node:4', new AbortController().signal, true);
    expect(deadRes).toEqual({ outcome: 'forgotten' });
    expect(fake.calls).toContain('removeFailedNode:4');

    // 3. Already absent node -> forgotten.
    const absentRes = await coord.removeDevice('node:99', new AbortController().signal, true);
    expect(absentRes).toEqual({ outcome: 'forgotten' });

    // 4. Live node excluded within signal -> unpaired.
    const liveAc = new AbortController();
    const livePromise = coord.removeDevice('node:5', liveAc.signal, true);
    await new Promise((r) => setImmediate(r));
    coord.onControllerEvent('node_removed', { nodeId: 5, title: 'Living Plug' });
    expect(await livePromise).toEqual({ outcome: 'unpaired' });
    expect(fake.calls).toContain('beginExclusion');

    // 5. Live node whose signal aborts before exclusion -> refused and stopExclusion called.
    const timeoutAc = new AbortController();
    const timeoutPromise = coord.removeDevice('node:6', timeoutAc.signal, true);
    await new Promise((r) => setImmediate(r));
    timeoutAc.abort();
    const timeoutRes = await timeoutPromise;
    expect(timeoutRes.outcome).toBe('refused');
    expect(fake.calls).toContain('stopExclusion');
    expect(coord.isPairingOpen).toBe(false);
  });
});
