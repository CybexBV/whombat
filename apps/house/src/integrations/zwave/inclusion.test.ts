import { describe, expect, it } from 'vitest';
import type { InclusionGrant, InclusionUserCallbacks } from 'zwave-js';
import { fakeContext, recordEvents } from '../testing.js';
import {
  DEFAULT_PAIRING_WINDOW_MS,
  InstancePairingCoordinator,
  ZWAVE_INCLUSION_STATE,
  type ZwavePairingController,
} from './inclusion.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY } from './keys.js';

/** One turn of the event loop: zwave-js does a serial round trip between most of its steps. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const DSK_TAIL = '-12345-23456-34567-45678-56789-67890-11111';

/**
 * A stand-in for zwave-js's controller that emits its events in the order Controller.js (15.32.4) does:
 * - inclusion: "inclusion stopped" (state still Including) → Busy → "node found" → S2 grant → PIN → Idle →
 *   "node added" (same turn as Idle);
 * - a failed inclusion: "inclusion failed" → "inclusion stopped" → Idle; a protocol-step failure: "inclusion
 *   stopped" → Idle;
 * - exclusion: "exclusion stopped" → "node removed" → Idle;
 * - `stopInclusion` / `stopExclusion` only act while the controller is in that state (else they return false).
 */
function createZwaveJsStandIn(opts?: {
  nodes?: Map<number, { dead?: boolean; failed?: boolean; title?: string }>;
  holdBegin?: boolean;
}) {
  const nodes = opts?.nodes ?? new Map<number, { dead?: boolean; failed?: boolean; title?: string }>();
  const calls: string[] = [];
  let coord: InstancePairingCoordinator | null = null;
  let state: number = ZWAVE_INCLUSION_STATE.Idle;
  let callbacks: InclusionUserCallbacks | undefined;
  let releaseBegin: (() => void) | null = null;
  const beginGate = opts?.holdBegin
    ? new Promise<void>((resolve) => {
        releaseBegin = resolve;
      })
    : null;

  const setState = (next: number) => {
    if (state === next) return;
    state = next;
    coord?.onInclusionStateChanged(next);
  };
  const emit = (...args: Parameters<InstancePairingCoordinator['onControllerEvent']>) =>
    coord?.onControllerEvent(...args);

  const controller: ZwavePairingController = {
    async beginInclusion(options) {
      calls.push('beginInclusion');
      if (state !== ZWAVE_INCLUSION_STATE.Idle) return false;
      callbacks = options && 'userCallbacks' in options ? options.userCallbacks : undefined;
      if (beginGate) await beginGate;
      setState(ZWAVE_INCLUSION_STATE.Including);
      await tick();
      emit('inclusion_started');
      return true;
    },
    async stopInclusion() {
      calls.push('stopInclusion');
      if (state !== ZWAVE_INCLUSION_STATE.Including) return false;
      await tick();
      emit('inclusion_stopped');
      setState(ZWAVE_INCLUSION_STATE.Idle);
      return true;
    },
    async beginExclusion() {
      calls.push('beginExclusion');
      if (state !== ZWAVE_INCLUSION_STATE.Idle) return false;
      setState(ZWAVE_INCLUSION_STATE.Excluding);
      await tick();
      emit('exclusion_started');
      return true;
    },
    async stopExclusion() {
      calls.push('stopExclusion');
      if (state !== ZWAVE_INCLUSION_STATE.Excluding) return false;
      await tick();
      emit('exclusion_stopped');
      setState(ZWAVE_INCLUSION_STATE.Idle);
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

  return {
    controller,
    calls,
    get state() {
      return state;
    },
    attach(c: InstancePairingCoordinator) {
      coord = c;
    },
    releaseBegin() {
      releaseBegin?.();
    },
    /** A device joins the open window and is bootstrapped (performInclusion steps 1–5). */
    async deviceJoins(device: {
      nodeId: number;
      title: string;
      s2?: { classes: number[]; dsk?: string };
    }): Promise<{ grant?: InclusionGrant | false; pin?: string | false }> {
      await tick(); // NodeFound, AddingSlave, ProtocolDone status reports
      await tick(); // finishInclusion
      emit('inclusion_stopped'); // stopInclusionNoCallback, still Including
      await tick();
      setState(ZWAVE_INCLUSION_STATE.Busy);
      emit('node_found');
      await tick(); // assignSUCReturnRoutes
      const out: { grant?: InclusionGrant | false; pin?: string | false } = {};
      if (device.s2 && callbacks) {
        await tick(); // KEX Get
        out.grant = await callbacks.grantSecurityClasses({
          securityClasses: device.s2.classes,
          clientSideAuth: false,
        });
        const authenticated =
          out.grant !== false && out.grant.securityClasses.some((c) => c === 1 || c === 2);
        if (out.grant !== false && authenticated && device.s2.dsk) {
          await tick(); // public key exchange
          out.pin = await callbacks.validateDSKAndEnterPIN(device.s2.dsk);
        }
        if (out.grant === false || out.pin === false) {
          // abortUser(): the application's abort comes on setImmediate; the node is added without security.
          const cb = callbacks;
          setImmediate(() => cb.abort());
        }
        await tick();
      }
      setState(ZWAVE_INCLUSION_STATE.Idle);
      emit('node_added', { nodeId: device.nodeId, title: device.title });
      return out;
    },
    /** The window ends without a device (zwave-js's step-4 failure, or "inclusion failed" first). */
    async inclusionEndsWithoutDevice(withFailedEvent: boolean) {
      await tick();
      if (withFailedEvent) emit('inclusion_failed');
      emit('inclusion_stopped');
      setState(ZWAVE_INCLUSION_STATE.Idle);
    },
    /** A device leaves the open exclusion window (performExclusion steps 1–4). */
    async deviceLeaves(nodeId: number, title: string) {
      await tick();
      emit('exclusion_stopped'); // stopExclusionNoCallback, still Excluding
      await tick();
      emit('node_removed', { nodeId, title });
      nodes.delete(nodeId);
      setState(ZWAVE_INCLUSION_STATE.Idle);
    },
    async exclusionEndsWithoutDevice() {
      await tick();
      emit('exclusion_stopped');
      setState(ZWAVE_INCLUSION_STATE.Idle);
    },
  };
}

function setUp(opts?: Parameters<typeof createZwaveJsStandIn>[0]) {
  const ctx = fakeContext();
  const events = recordEvents();
  const zwave = createZwaveJsStandIn(opts);
  const coord = new InstancePairingCoordinator(ctx, events, () => zwave.controller);
  zwave.attach(coord);
  const pairingOpenReadings = () =>
    events.states
      .filter(
        (s) => s.deviceKey === CONTROLLER_DEVICE_KEY && s.capabilityKey === CONTROLLER_CAP_KEYS.pairingOpen,
      )
      .map((s) => s.state.on);
  return { ctx, events, zwave, coord, pairingOpenReadings };
}

async function openWindow(
  coord: InstancePairingCoordinator,
  action: 'include' | 'exclude',
  signal: AbortSignal,
): Promise<unknown> {
  const s1 = await coord.beginSetup({ found: null, host: null }, signal, true);
  if (s1.kind !== 'step') throw new Error('expected the choose step');
  const s2 = await coord.continueSetup(s1.state, { kind: 'form', values: { action } }, signal, true);
  if (s2.kind !== 'step') throw new Error(`expected the window step, got ${JSON.stringify(s2)}`);
  expect(s2.step.kind).toBe('pairing_window');
  return s2.state;
}

describe('zwave inclusion in zwave-js event order', () => {
  it('adds an S2 lock: "inclusion stopped" comes first, then node found, the grant, the PIN and node added', async () => {
    const { zwave, coord, pairingOpenReadings } = setUp();
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'include', ac.signal);
    expect(coord.isPairingOpen).toBe(true);

    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    const joined = zwave.deviceJoins({
      nodeId: 12,
      title: 'Front Door Lock',
      s2: { classes: [2, 1, 0], dsk: DSK_TAIL },
    });

    const grantStep = await turn;
    if (grantStep.kind !== 'step' || grantStep.step.kind !== 'choose') {
      throw new Error(`expected the S2 classes step, got ${JSON.stringify(grantStep)}`);
    }
    expect(grantStep.step.choices.map((c) => c.key)).toEqual([
      's2_access_control',
      's2_authenticated',
      's2_unauthenticated',
    ]);

    // A class the device didn't ask for is refused and the question stays.
    const bad = await coord.continueSetup(
      grantStep.state,
      { kind: 'choose', keys: ['s0_legacy'] },
      ac.signal,
      true,
    );
    expect(bad).toMatchObject({ kind: 'error', errorCode: 'refused', step: { kind: 'choose' } });

    const pinStep = await coord.continueSetup(
      grantStep.state,
      { kind: 'choose', keys: ['s2_access_control', 's2_authenticated'] },
      ac.signal,
      true,
    );
    expect(pinStep).toMatchObject({
      kind: 'step',
      step: { kind: 'pin', stepKey: 'zwave.step.s2_pin', length: 5 },
    });
    if (pinStep.kind !== 'step') return;

    const badPin = await coord.continueSetup(pinStep.state, { kind: 'pin', pin: '9999X' }, ac.signal, true);
    expect(badPin).toMatchObject({ kind: 'error', errorCode: 'wrong_code', step: { kind: 'pin' } });
    if (badPin.kind === 'error') expect(badPin.detail).not.toContain('9999X');

    const done = await coord.continueSetup(pinStep.state, { kind: 'pin', pin: '54321' }, ac.signal, true);
    expect(done).toEqual({ kind: 'done', config: null, title: 'Front Door Lock' });

    // zwave-js got the owner's classes and PIN, not a refusal.
    expect(await joined).toEqual({ grant: { securityClasses: [2, 1], clientSideAuth: false }, pin: '54321' });
    expect(zwave.calls).toEqual(['beginInclusion']);
    expect(coord.isPairingOpen).toBe(false);
    expect(pairingOpenReadings()).toEqual([true, false]);

    // The session is over: a new pairing can start.
    expect((await coord.beginSetup({ found: null, host: null }, ac.signal, true)).kind).toBe('step');
  });

  it('replays the review: "inclusion stopped" before the grant, without state events, still asks for the classes', async () => {
    const ctx = fakeContext();
    const zwave = createZwaveJsStandIn();
    const coord = new InstancePairingCoordinator(ctx, recordEvents(), () => zwave.controller);
    // Not attached: only the two events the review replayed reach the coordinator.
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'include', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    await tick();
    coord.onControllerEvent('inclusion_stopped');
    await tick();
    const grant = coord.userCallbacks.grantSecurityClasses({
      securityClasses: [2, 1, 0],
      clientSideAuth: false,
    });

    const step = await turn;
    expect(step).toMatchObject({ kind: 'step', step: { kind: 'choose' } });
    if (step.kind !== 'step') return;
    const next = coord.continueSetup(
      step.state,
      { kind: 'choose', keys: ['s2_unauthenticated'] },
      ac.signal,
      true,
    );
    expect(await grant).toEqual({ securityClasses: [0], clientSideAuth: false });
    coord.onControllerEvent('node_added', { nodeId: 7, title: 'Lock' });
    expect(await next).toEqual({ kind: 'done', config: null, title: 'Lock' });
  });

  it('adds a device without security: "node added" after Idle ends the turn as done', async () => {
    const { zwave, coord } = setUp();
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'include', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    await zwave.deviceJoins({ nodeId: 9, title: 'Hall Plug' });
    expect(await turn).toEqual({ kind: 'done', config: null, title: 'Hall Plug' });
    expect(zwave.calls).toEqual(['beginInclusion']);
  });

  it('fails when the controller goes back to Idle without a device (with and without "inclusion failed")', async () => {
    for (const withFailedEvent of [false, true]) {
      const { zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      await zwave.inclusionEndsWithoutDevice(withFailedEvent);
      expect(await turn).toMatchObject({ kind: 'error', errorCode: 'failed' });
      expect(coord.isPairingOpen).toBe(false);
      expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    }
  });

  it('closes a window nobody answers when its time is up, so the next pairing can start', async () => {
    const { ctx, zwave, coord } = setUp();
    const ac = new AbortController();
    await openWindow(coord, 'include', ac.signal);
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Including);

    // No further turn comes (the person closed the app).
    ctx.advance(DEFAULT_PAIRING_WINDOW_MS);
    await tick();
    await tick();
    expect(zwave.calls).toEqual(['beginInclusion', 'stopInclusion']);
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    expect(coord.isPairingOpen).toBe(false);
    expect((await coord.beginSetup({ found: null, host: null }, ac.signal, true)).kind).toBe('step');

    // A waiting turn gets "timed out" when the window ends.
    const windowState = await openWindow(coord, 'include', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    await tick();
    ctx.advance(DEFAULT_PAIRING_WINDOW_MS);
    expect(await turn).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
  });

  it('cancelling while beginInclusion is still starting stops the window only once it is open', async () => {
    const { zwave, coord } = setUp({ holdBegin: true });
    const ac = new AbortController();
    const s1 = await coord.beginSetup({ found: null, host: null }, ac.signal, true);
    if (s1.kind !== 'step') throw new Error('expected step');
    const opening = coord.continueSetup(
      s1.state,
      { kind: 'form', values: { action: 'include' } },
      ac.signal,
      true,
    );
    await tick();
    ac.abort();
    await tick();
    // zwave-js isn't including yet: a stop now would do nothing and the window would open afterwards.
    expect(zwave.calls).toEqual(['beginInclusion']);

    zwave.releaseBegin();
    expect(await opening).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
    expect(zwave.calls).toEqual(['beginInclusion', 'stopInclusion']);
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    expect(coord.isPairingOpen).toBe(false);
  });

  it('answers pending S2 questions "no" at once when the person leaves or the session ends', async () => {
    // The person leaves while the grant question is open.
    {
      const { zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      const joined = zwave.deviceJoins({ nodeId: 3, title: 'Lock', s2: { classes: [2], dsk: DSK_TAIL } });
      expect(await turn).toMatchObject({ kind: 'step', step: { kind: 'choose' } });
      ac.abort();
      expect(await joined).toEqual({ grant: false });
      expect(coord.isPairingOpen).toBe(false);
    }
    // The PIN question is open when the bootstrapping time runs out.
    {
      const { ctx, zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      const joined = zwave.deviceJoins({ nodeId: 4, title: 'Lock', s2: { classes: [1], dsk: DSK_TAIL } });
      const grantStep = await turn;
      if (grantStep.kind !== 'step') throw new Error('expected step');
      const pinStep = await coord.continueSetup(
        grantStep.state,
        { kind: 'choose', keys: ['s2_authenticated'] },
        ac.signal,
        true,
      );
      expect(pinStep).toMatchObject({ kind: 'step', step: { kind: 'pin' } });
      ctx.advance(DEFAULT_PAIRING_WINDOW_MS);
      expect(await joined).toEqual({ grant: { securityClasses: [1], clientSideAuth: false }, pin: false });
    }
  });

  it('shutdown stops an open window on the stick and wakes the waiting turn', async () => {
    const { zwave, coord } = setUp();
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'include', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    await tick();
    await coord.shutdown();
    expect(zwave.calls).toEqual(['beginInclusion', 'stopInclusion']);
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    expect(await turn).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
  });
});

describe('zwave exclusion and removeDevice in zwave-js event order', () => {
  it('removes a device: "exclusion stopped" comes before "node removed"', async () => {
    const { zwave, coord } = setUp({ nodes: new Map([[8, { title: 'Hall Plug' }]]) });
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'exclude', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    await zwave.deviceLeaves(8, 'Hall Plug');
    expect(await turn).toEqual({ kind: 'done', config: null, title: 'Hall Plug' });
    expect(zwave.calls).toEqual(['beginExclusion']);
    expect(coord.isPairingOpen).toBe(false);
  });

  it('fails when exclusion ends without a device', async () => {
    const { zwave, coord } = setUp();
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'exclude', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    await zwave.exclusionEndsWithoutDevice();
    expect(await turn).toMatchObject({ kind: 'error', errorCode: 'failed' });
  });

  it('removeDevice: unpaired in real order, refused when another device left, forgotten when failed or gone', async () => {
    const { zwave, coord } = setUp({
      nodes: new Map([
        [4, { dead: true, failed: true, title: 'Dead Sensor' }],
        [5, { title: 'Living Plug' }],
        [6, { title: 'Kitchen Dimmer' }],
        [7, { title: 'Porch Light' }],
      ]),
    });

    expect(
      (await coord.removeDevice(CONTROLLER_DEVICE_KEY, new AbortController().signal, true)).outcome,
    ).toBe('refused');
    expect(await coord.removeDevice('node:4', new AbortController().signal, true)).toEqual({
      outcome: 'forgotten',
    });
    expect(zwave.calls).toContain('removeFailedNode:4');
    expect(await coord.removeDevice('node:99', new AbortController().signal, true)).toEqual({
      outcome: 'forgotten',
    });

    // A live device leaves: "exclusion stopped", then "node removed", then Idle.
    const live = coord.removeDevice('node:5', new AbortController().signal, true);
    await tick();
    await tick();
    await zwave.deviceLeaves(5, 'Living Plug');
    expect(await live).toEqual({ outcome: 'unpaired' });

    // Someone puts a different device in exclusion mode: that one leaves, this one stays.
    const other = coord.removeDevice('node:6', new AbortController().signal, true);
    await tick();
    await tick();
    await zwave.deviceLeaves(7, 'Porch Light');
    const otherRes = await other;
    expect(otherRes.outcome).toBe('refused');
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);

    // The host gives up: the window is stopped on the stick.
    const ac = new AbortController();
    const givenUp = coord.removeDevice('node:6', ac.signal, true);
    await tick();
    await tick();
    ac.abort();
    expect((await givenUp).outcome).toBe('refused');
    expect(zwave.calls.at(-1)).toBe('stopExclusion');
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    expect(coord.isPairingOpen).toBe(false);
  });
});
