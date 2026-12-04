import { describe, expect, it } from 'vitest';
import {
  type InclusionGrant,
  type InclusionUserCallbacks,
  SecurityBootstrapFailure,
  ZWaveError,
  ZWaveErrorCodes,
} from 'zwave-js';
import type { InstanceSetupResult } from '../integration.js';
import { fakeContext, recordEvents } from '../testing.js';
import {
  DEFAULT_JOIN_WAIT_MS,
  DEFAULT_PAIRING_WINDOW_MS,
  DEFAULT_SHUTDOWN_STOP_TIMEOUT_MS,
  InstancePairingCoordinator,
  JOINED_WITHOUT_SECURITY_DETAIL,
  ZWAVE_INCLUSION_STATE,
  type ZwavePairingController,
} from './inclusion.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY } from './keys.js';

/** The state of a step answer (the test fails when the turn didn't answer with a step). */
function stepState(result: InstanceSetupResult): unknown {
  if (result.kind !== 'step') throw new Error(`expected a step, got ${JSON.stringify(result)}`);
  return result.state;
}

/** One turn of the event loop: zwave-js does a serial round trip between most of its steps. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const DSK_TAIL = '-12345-23456-34567-45678-56789-67890-11111';

/**
 * A stand-in for zwave-js's controller that emits its events in the order Controller.js (15.32.4) does:
 * - inclusion: "inclusion stopped" (state still Including) → Busy → "node found" → S2 grant → PIN → Idle →
 *   "node added" (same turn as Idle);
 * - a failed inclusion: "inclusion failed" → "inclusion stopped" → Idle; a protocol-step failure: "inclusion
 *   stopped" → Idle;
 * - a failed secure pairing: the device is still added, "node added" says `lowSecurity` and why; the
 *   application's `abort` is called (on setImmediate) only when the owner said no or a question timed out;
 * - exclusion: "exclusion stopped" → "node removed" → Idle; a failed one: "exclusion failed" → "exclusion
 *   stopped" → Idle; a device of another network: "exclusion stopped" → Idle, no "node removed";
 * - `stopInclusion` / `stopExclusion` only act while the controller is in that state (else they return false).
 */
interface StandInNode {
  dead?: boolean;
  failed?: boolean;
  title?: string;
  /** The device answers when zwave-js tries to forget it: its ping, or the stick's own check. */
  answers?: 'ping' | 'stick';
}

function createZwaveJsStandIn(opts?: { nodes?: Map<number, StandInNode>; holdBegin?: boolean }) {
  const nodes = opts?.nodes ?? new Map<number, StandInNode>();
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
      const answers = nodes.get(id)?.answers;
      if (answers === 'ping') {
        throw new ZWaveError(
          'The node removal process could not be started because the node responded to a ping.',
          ZWaveErrorCodes.RemoveFailedNode_Failed,
        );
      }
      if (answers === 'stick') {
        throw new ZWaveError(
          'The node could not be removed because it has responded',
          ZWaveErrorCodes.RemoveFailedNode_NodeOK,
        );
      }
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
      s2?: {
        classes: number[];
        dsk?: string;
        /** The PIN typed doesn't match the device: its key exchange fails (no application abort). */
        wrongPin?: boolean;
        /** The device stops answering after the grant: an S2 timer runs out (no application abort). */
        timesOut?: boolean;
      };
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
        if (out.grant !== false && authenticated && device.s2.dsk && !device.s2.timesOut) {
          await tick(); // public key exchange
          out.pin = await callbacks.validateDSKAndEnterPIN(device.s2.dsk);
        }
        let failure: SecurityBootstrapFailure | undefined;
        if (out.grant === false || out.pin === false) {
          // abortUser(): the application's abort comes on setImmediate; the node is added without security.
          const cb = callbacks;
          setImmediate(() => cb.abort());
          failure = SecurityBootstrapFailure.UserCanceled;
        } else if (device.s2.timesOut) {
          failure = SecurityBootstrapFailure.Timeout;
        } else if (device.s2.wrongPin) {
          failure = SecurityBootstrapFailure.S2IncorrectPIN;
        }
        await tick(); // KEX Fail to the device
        await tick();
        setState(ZWAVE_INCLUSION_STATE.Idle);
        emit(
          'node_added',
          failure === undefined
            ? { nodeId: device.nodeId, title: device.title }
            : { nodeId: device.nodeId, title: device.title, lowSecurity: true, lowSecurityReason: failure },
        );
        return out;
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
    /** The stick reports that removing failed: "exclusion failed", then it stops the exclusion. */
    async exclusionEndsWithoutDevice() {
      await tick();
      emit('exclusion_failed');
      await tick();
      emit('exclusion_stopped');
      setState(ZWAVE_INCLUSION_STATE.Idle);
    },
    /** A device of another network is reset: zwave-js stops the exclusion and goes Idle, without "node removed". */
    async foreignDeviceResets() {
      await tick();
      emit('exclusion_stopped'); // stopExclusionNoCallback
      await tick();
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
    expect(zwave.calls[0]).toBe('beginInclusion');
    expect(new Set(zwave.calls.slice(1))).toEqual(new Set(['stopInclusion']));
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    expect(coord.isPairingOpen).toBe(false);
  });

  it('stops a window that opens after the cancel stopped waiting for it, and any window nobody opened', async () => {
    // Not attached: no "inclusion started" reaches the coordinator, so only the late begin can trigger the stop.
    const ctx = fakeContext();
    const zwave = createZwaveJsStandIn({ holdBegin: true });
    const coord = new InstancePairingCoordinator(ctx, recordEvents(), () => zwave.controller);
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
    // The stick takes longer to start than the cancel waits for it.
    ctx.advance(DEFAULT_SHUTDOWN_STOP_TIMEOUT_MS);
    expect(await opening).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
    expect(zwave.calls).toEqual(['beginInclusion']);

    zwave.releaseBegin();
    for (let i = 0; i < 5; i++) await tick();
    expect(zwave.calls).toContain('stopInclusion');
    expect(zwave.state).toBe(ZWAVE_INCLUSION_STATE.Idle);
    expect(coord.isPairingOpen).toBe(false);

    // An "inclusion started" or "exclusion started" without a session is stopped as well.
    const stops: string[] = [];
    const bare = new InstancePairingCoordinator(fakeContext(), recordEvents(), () => ({
      ...zwave.controller,
      stopInclusion: async () => {
        stops.push('inclusion');
        return true;
      },
      stopExclusion: async () => {
        stops.push('exclusion');
        return true;
      },
    }));
    bare.onControllerEvent('inclusion_started');
    bare.onControllerEvent('exclusion_started');
    await tick();
    expect(stops).toEqual(['inclusion', 'exclusion']);
    expect(bare.isPairingOpen).toBe(false);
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

  it('a wrong PIN: zwave-js adds the lock without security, so setup says wrong code and offers to remove it', async () => {
    const { zwave, coord } = setUp({ nodes: new Map([[12, { title: 'Front Door Lock' }]]) });
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'include', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    const joined = zwave.deviceJoins({
      nodeId: 12,
      title: 'Front Door Lock',
      s2: { classes: [1], dsk: DSK_TAIL, wrongPin: true },
    });
    const grantStep = await turn;
    if (grantStep.kind !== 'step') throw new Error('expected the classes step');
    const pinStep = await coord.continueSetup(
      grantStep.state,
      { kind: 'choose', keys: ['s2_authenticated'] },
      ac.signal,
      true,
    );
    if (pinStep.kind !== 'step') throw new Error('expected the PIN step');
    const result = await coord.continueSetup(pinStep.state, { kind: 'pin', pin: '99999' }, ac.signal, true);
    expect(await joined).toEqual({ grant: { securityClasses: [1], clientSideAuth: false }, pin: '99999' });

    expect(result).toMatchObject({
      kind: 'error',
      errorCode: 'wrong_code',
      detail: JOINED_WITHOUT_SECURITY_DETAIL,
      step: { kind: 'form', stepKey: 'zwave.step.joined_without_security' },
    });
    if (result.kind !== 'error' || result.step?.kind !== 'form') return;
    expect(result.step.fields[0]).toMatchObject({ key: 'action', value: 'exclude' });

    // The step removes it right away.
    const removal = await coord.continueSetup(
      result.state,
      { kind: 'form', values: { action: 'exclude' } },
      ac.signal,
      true,
    );
    expect(removal).toMatchObject({ kind: 'step', step: { kind: 'pairing_window' } });
    if (removal.kind !== 'step') return;
    const leaving = coord.continueSetup(removal.state, { kind: 'pairing_open' }, ac.signal, true);
    await zwave.deviceLeaves(12, 'Front Door Lock');
    expect(await leaving).toEqual({ kind: 'done', config: null, title: 'Front Door Lock' });
  });

  it('no classes granted: zwave-js gets "no", the device joins without security, setup says refused', async () => {
    const { zwave, coord } = setUp();
    const ac = new AbortController();
    const windowState = await openWindow(coord, 'include', ac.signal);
    const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
    const joined = zwave.deviceJoins({
      nodeId: 10,
      title: 'Garage door',
      s2: { classes: [2], dsk: DSK_TAIL },
    });
    const grantStep = await turn;
    if (grantStep.kind !== 'step') throw new Error('expected the classes step');
    const result = await coord.continueSetup(grantStep.state, { kind: 'choose', keys: [] }, ac.signal, true);
    expect(await joined).toEqual({ grant: false });
    expect(result).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      detail: JOINED_WITHOUT_SECURITY_DETAIL,
      step: { stepKey: 'zwave.step.joined_without_security' },
    });
    // The window had closed by itself; nothing needed stopping.
    expect(zwave.calls).toEqual(['beginInclusion']);
    expect((await coord.beginSetup({ found: null, host: null }, ac.signal, true)).kind).toBe('step');
  });

  it('timeouts: the lock stops answering after the grant, or the owner doesn’t answer within the window', async () => {
    // The lock's own S2 timer runs out after the grant.
    {
      const { zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      const joined = zwave.deviceJoins({
        nodeId: 11,
        title: 'Back door lock',
        s2: { classes: [2], dsk: DSK_TAIL, timesOut: true },
      });
      const grantStep = await turn;
      if (grantStep.kind !== 'step') throw new Error('expected the classes step');
      const result = await coord.continueSetup(
        grantStep.state,
        { kind: 'choose', keys: ['s2_access_control'] },
        ac.signal,
        true,
      );
      await joined;
      expect(result).toMatchObject({
        kind: 'error',
        errorCode: 'timed_out',
        detail: JOINED_WITHOUT_SECURITY_DETAIL,
      });
    }
    // The owner leaves the classes question open: at the window's end zwave-js gets "no", and the late answer
    // hears that the device joined without security.
    {
      const { ctx, zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      const joined = zwave.deviceJoins({
        nodeId: 13,
        title: 'Side door lock',
        s2: { classes: [2], dsk: DSK_TAIL },
      });
      const grantStep = await turn;
      if (grantStep.kind !== 'step') throw new Error('expected the classes step');
      ctx.advance(DEFAULT_PAIRING_WINDOW_MS);
      expect(await joined).toEqual({ grant: false });
      const late = await coord.continueSetup(
        grantStep.state,
        { kind: 'choose', keys: ['s2_access_control'] },
        ac.signal,
        true,
      );
      expect(late).toMatchObject({
        kind: 'error',
        errorCode: 'timed_out',
        detail: JOINED_WITHOUT_SECURITY_DETAIL,
      });
    }
  });

  it('a late S2 answer still hears that the device joined without security (PIN and classes questions)', async () => {
    // The owner looks for the lock's PIN under the battery cover and types it 80 s after the question.
    {
      const { ctx, zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      const joined = zwave.deviceJoins({
        nodeId: 12,
        title: 'Front door lock',
        s2: { classes: [2], dsk: DSK_TAIL },
      });
      const pinStep = await coord.continueSetup(
        stepState(await turn),
        { kind: 'choose', keys: ['s2_access_control'] },
        ac.signal,
        true,
      );
      ctx.advance(DEFAULT_PAIRING_WINDOW_MS); // zwave-js gets "no" and adds the lock without security
      expect(await joined).toEqual({ grant: { securityClasses: [2], clientSideAuth: false }, pin: false });
      ctx.advance(20_000); // the session's short wait for it is long over
      const late = await coord.continueSetup(
        stepState(pinStep),
        { kind: 'pin', pin: '54321' },
        ac.signal,
        true,
      );
      expect(late).toMatchObject({
        kind: 'error',
        errorCode: 'timed_out',
        detail: JOINED_WITHOUT_SECURITY_DETAIL,
        step: { stepKey: 'zwave.step.joined_without_security' },
      });
      // The answer was given once; the stick wasn't asked to stop anything.
      expect(
        await coord.continueSetup(stepState(pinStep), { kind: 'pin', pin: '54321' }, ac.signal, true),
      ).toMatchObject({
        kind: 'error',
        errorCode: 'timed_out',
        detail: 'This Z-Wave pairing session is no longer active',
      });
      expect(zwave.calls).toEqual(['beginInclusion']);
    }
    // The classes question, answered 80 s later.
    {
      const { ctx, zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      const joined = zwave.deviceJoins({
        nodeId: 13,
        title: 'Garage door',
        s2: { classes: [2], dsk: DSK_TAIL },
      });
      const grantStep = await turn;
      ctx.advance(DEFAULT_PAIRING_WINDOW_MS);
      expect(await joined).toEqual({ grant: false });
      ctx.advance(20_000);
      const late = await coord.continueSetup(
        stepState(grantStep),
        { kind: 'choose', keys: ['s2_access_control'] },
        ac.signal,
        true,
      );
      expect(late).toMatchObject({
        kind: 'error',
        errorCode: 'timed_out',
        detail: JOINED_WITHOUT_SECURITY_DETAIL,
      });
    }
  });

  it('a late answer waits for "node added" when it hasn’t come yet, and a new session drops the old result', async () => {
    const run = async () => {
      const ctx = fakeContext();
      const zwave = createZwaveJsStandIn();
      const coord = new InstancePairingCoordinator(ctx, recordEvents(), () => zwave.controller);
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Including);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      await tick();
      coord.onControllerEvent('inclusion_stopped');
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Busy);
      coord.onControllerEvent('node_found');
      const grant = coord.userCallbacks.grantSecurityClasses({ securityClasses: [2], clientSideAuth: false });
      const grantStep = await turn;
      // The owner's time runs out, zwave-js is told "no", and the session's short wait passes too.
      ctx.advance(DEFAULT_PAIRING_WINDOW_MS);
      expect(await grant).toBe(false);
      ctx.advance(DEFAULT_JOIN_WAIT_MS);
      return { ctx, coord, grantStep, signal: ac.signal };
    };

    // zwave-js is still busy with the device when the owner answers: the turn waits for it.
    {
      const { coord, grantStep, signal } = await run();
      const late = coord.continueSetup(
        stepState(grantStep),
        { kind: 'choose', keys: ['s2_access_control'] },
        signal,
        true,
      );
      await tick();
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Idle);
      coord.onControllerEvent('node_added', {
        nodeId: 14,
        title: 'Back door lock',
        lowSecurity: true,
        lowSecurityReason: SecurityBootstrapFailure.UserCanceled,
      });
      expect(await late).toMatchObject({
        kind: 'error',
        errorCode: 'timed_out',
        detail: JOINED_WITHOUT_SECURITY_DETAIL,
      });
    }
    // The owner started something new instead: the old session's answer is gone.
    {
      const { coord, grantStep, signal } = await run();
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Idle);
      coord.onControllerEvent('node_added', {
        nodeId: 15,
        title: 'Side door lock',
        lowSecurity: true,
        lowSecurityReason: 0,
      });
      const choose = await coord.beginSetup({ found: null, host: null }, signal, true);
      await coord.continueSetup(
        stepState(choose),
        { kind: 'form', values: { action: 'exclude' } },
        signal,
        true,
      );
      const late = await coord.continueSetup(
        stepState(grantStep),
        { kind: 'choose', keys: [] },
        signal,
        true,
      );
      expect(late).toMatchObject({ detail: 'This Z-Wave pairing session is no longer active' });
    }
  });

  it('replays the review’s S2 failures and an S2 cancel at the PIN step', async () => {
    const run = async (
      script: (c: InstancePairingCoordinator, turn: Promise<InstanceSetupResult>) => Promise<void>,
    ) => {
      const ctx = fakeContext();
      const zwave = createZwaveJsStandIn();
      const coord = new InstancePairingCoordinator(ctx, recordEvents(), () => zwave.controller);
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'include', ac.signal);
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Including);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      await tick();
      coord.onControllerEvent('inclusion_stopped');
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Busy);
      coord.onControllerEvent('node_found');
      await script(coord, turn);
      return { ctx, signal: ac.signal };
    };
    const signal = new AbortController().signal;
    const outcomes: string[] = [];
    const last: { result?: Promise<InstanceSetupResult> } = {};

    // Wrong PIN: zwave-js finishes with S2IncorrectPIN and never calls abort.
    await run(async (coord, turn) => {
      const grant = coord.userCallbacks.grantSecurityClasses({
        securityClasses: [1, 0],
        clientSideAuth: false,
      });
      const t1 = await turn;
      const t2p = coord.continueSetup(
        stepState(t1),
        { kind: 'choose', keys: ['s2_authenticated'] },
        signal,
        true,
      );
      await grant;
      const pin = coord.userCallbacks.validateDSKAndEnterPIN(DSK_TAIL);
      const t2 = await t2p;
      const t3p = coord.continueSetup(stepState(t2), { kind: 'pin', pin: '99999' }, signal, true);
      await pin;
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Idle);
      coord.onControllerEvent('node_added', {
        nodeId: 9,
        title: 'Front door lock',
        lowSecurity: true,
        lowSecurityReason: SecurityBootstrapFailure.S2IncorrectPIN,
      });
      const t3 = await t3p;
      outcomes.push(t3.kind === 'error' ? t3.errorCode : t3.kind);
    });

    // zwave-js's own timer cancels at the PIN step: that is a timeout, never a wrong PIN.
    await run(async (coord, turn) => {
      const grant = coord.userCallbacks.grantSecurityClasses({ securityClasses: [1], clientSideAuth: false });
      const t1 = await turn;
      const t2p = coord.continueSetup(
        stepState(t1),
        { kind: 'choose', keys: ['s2_authenticated'] },
        signal,
        true,
      );
      await grant;
      const pin = coord.userCallbacks.validateDSKAndEnterPIN(DSK_TAIL);
      const t2 = await t2p;
      coord.userCallbacks.abort();
      expect(await pin).toBe(false);
      coord.onInclusionStateChanged(ZWAVE_INCLUSION_STATE.Idle);
      coord.onControllerEvent('node_added', {
        nodeId: 10,
        title: 'Back door lock',
        lowSecurity: true,
        lowSecurityReason: SecurityBootstrapFailure.UserCanceled,
      });
      const t3 = await coord.continueSetup(stepState(t2), { kind: 'pin', pin: '54321' }, signal, true);
      outcomes.push(t3.kind === 'error' ? t3.errorCode : t3.kind);
    });

    // A cancel but no "node added" within the short wait: the answer says it may have joined without security.
    const lastRun = await run(async (coord, turn) => {
      const grant = coord.userCallbacks.grantSecurityClasses({ securityClasses: [2], clientSideAuth: false });
      const t1 = await turn;
      last.result = coord.continueSetup(stepState(t1), { kind: 'choose', keys: [] }, signal, true);
      expect(await grant).toBe(false);
      coord.userCallbacks.abort();
      await tick();
    });
    lastRun.ctx.advance(DEFAULT_JOIN_WAIT_MS);
    const unanswered = await last.result;
    expect(unanswered).toMatchObject({ kind: 'error', errorCode: 'refused' });
    if (unanswered?.kind === 'error') expect(unanswered.detail).toMatch(/may have joined without security/);

    expect(outcomes).toEqual(['wrong_code', 'timed_out']);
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

  it('resetting a device from another network is a plain success, and doesn’t count as removing ours', async () => {
    {
      const { zwave, coord } = setUp();
      const ac = new AbortController();
      const windowState = await openWindow(coord, 'exclude', ac.signal);
      const turn = coord.continueSetup(windowState, { kind: 'pairing_open' }, ac.signal, true);
      await zwave.foreignDeviceResets();
      // zwave-js doesn't say which device it was: the answer names none and offers to add it now.
      const reset = await turn;
      expect(reset).toMatchObject({
        kind: 'step',
        step: { kind: 'form', stepKey: 'zwave.step.device_reset' },
        state: { phase: 'choose_action' },
      });
      if (reset.kind === 'step' && reset.step.kind === 'form') {
        expect(reset.step.fields[0]).toMatchObject({ key: 'action', value: 'include' });
      }
      expect(zwave.calls).toEqual(['beginExclusion']);
    }
    {
      const { zwave, coord } = setUp({ nodes: new Map([[6, { title: 'Kitchen Dimmer' }]]) });
      const removing = coord.removeDevice('node:6', new AbortController().signal, true);
      await tick();
      await tick();
      await zwave.foreignDeviceResets();
      const res = await removing;
      expect(res.outcome).toBe('refused');
      if (res.outcome === 'refused') expect(res.detail).toMatch(/didn’t leave/);
    }
  });

  it('removeDevice: a device marked dead that answers leaves through the normal removal window', async () => {
    for (const answers of ['ping', 'stick'] as const) {
      const { zwave, coord } = setUp({
        nodes: new Map([[4, { dead: true, title: 'Porch Sensor', answers }]]),
      });
      const removing = coord.removeDevice('node:4', new AbortController().signal, true);
      for (let i = 0; i < 4; i++) await tick();
      expect(zwave.calls).toEqual(['removeFailedNode:4', 'beginExclusion']);
      await zwave.deviceLeaves(4, 'Porch Sensor');
      expect(await removing).toEqual({ outcome: 'unpaired' });
    }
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
