// Makes a late command impossible. Herdsman sends one request per device at a time (its adapter queue for Z-Stack
// and Ember, keyed by network address; deCONZ's driver sends its APS queue in order), and below that Z-Stack and Ember
// write every frame under one stick-wide lock (`znp.queue`, `ezsp.queue`) that a request waiting for its reply holds
// for seconds. So a command can wait behind a long interview, a retried request or another device's request. Whombat
// stops waiting at the action's deadline (and a door command after 10 seconds) and answers; from that moment the
// command must never go out (except an everyday command to a sleeping device, which herdsman keeps until it wakes). Each action carries a gate through its async calls, checked where it waits and where the
// frame is written: open, the frame goes and the gate notes it was sent; closed, the frame is dropped unsent. This
// relies on herdsman's internals, which is why apps/house/package.json pins zigbee-herdsman exactly.
import { AsyncLocalStorage } from 'node:async_hooks';
import { apsQueue as herdsmanDeconzApsQueue } from 'zigbee-herdsman/dist/adapter/deconz/driver/driver.js';
import { type ActionDeadline, msLeft, notSent } from '../deadline.js';
import type { IntegrationContext, NativeActionResult } from '../integration.js';
import type { CapabilityBinding } from './exposes.js';
import { ZIGBEE_DOOR_COMMAND_TIMEOUT_MS, type ZigbeeAdapterKind } from './types.js';

/** One action's permission to send: `open` until its deadline, `sent` once a frame of it went to the stick. */
export interface DoorSendGate {
  open: boolean;
  sent: boolean;
}

export class DoorSendStoppedError extends Error {
  constructor() {
    super('Door command was not sent: its deadline passed while it waited for the device.');
    this.name = 'DoorSendStoppedError';
  }
}

const doorScope = new AsyncLocalStorage<DoorSendGate>();

/** Runs a door command's sends under `gate`: every frame they produce checks it where it leaves. */
export function runUnderDoorGate<T>(gate: DoorSendGate, fn: () => T): T {
  return doorScope.run(gate, fn);
}

function stopIfClosed(gate: DoorSendGate): void {
  if (!gate.open) throw new DoorSendStoppedError();
}

/** Where the frame is written: the last point it can be stopped, and the point it counts as sent. */
function pass(gate: DoorSendGate): void {
  stopIfClosed(gate);
  gate.sent = true;
}

/** Herdsman's `Queue` as the Z-Stack and Ember adapters use it: one running job per key (the network address). */
export interface SendQueueLike {
  execute<T>(func: () => Promise<T>, key?: string | number): Promise<T>;
}

/**
 * Wraps an adapter queue so a door command's job checks its gate when the queue gives it its turn (it isn't sent yet:
 * the stick lock below decides that).
 */
export function guardSendQueue(queue: SendQueueLike): void {
  const execute = queue.execute.bind(queue);
  queue.execute = <T>(func: () => Promise<T>, key?: string | number): Promise<T> => {
    const gate = doorScope.getStore();
    if (!gate) return execute(func, key);
    return execute(async () => {
      stopIfClosed(gate);
      return await func();
    }, key);
  };
}

/** Herdsman's `AsyncMutex`: the stick-wide lock Z-Stack (`znp.queue`) and Ember (`ezsp.queue`) write every frame under. */
export interface StickLockLike {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/** Wraps a stick lock so a door command's frame checks its gate once it holds the lock, right before it is written. */
export function guardStickLock(lock: StickLockLike): void {
  const run = lock.run.bind(lock);
  lock.run = <T>(fn: () => Promise<T>): Promise<T> => {
    const gate = doorScope.getStore();
    if (!gate) return run(fn);
    return run(async () => {
      pass(gate);
      return await fn();
    });
  };
}

/** The parts of herdsman's deCONZ driver that queue and send APS data requests. */
export interface DeconzDriverLike {
  enqueueApsDataRequest(request: object): Promise<unknown>;
  processApsQueue(): void;
}

/** An entry of herdsman's deCONZ APS queue (driver.js `enqueueApsDataRequest`). */
export interface DeconzApsQueueEntry {
  request?: object;
  reject: (err: Error) => void;
}

/**
 * Wraps herdsman's deCONZ driver: a door request remembers its gate when queued, and when the driver is about to send
 * the head of its queue, a door request whose gate closed is taken off unsent (its promise rejects).
 */
export function guardDeconzDriver(driver: DeconzDriverLike, apsQueue: DeconzApsQueueEntry[]): void {
  const gates = new WeakMap<object, DoorSendGate>();
  const gateOf = (entry: DeconzApsQueueEntry | undefined) =>
    entry?.request ? gates.get(entry.request) : undefined;
  const enqueue = driver.enqueueApsDataRequest.bind(driver);
  driver.enqueueApsDataRequest = (request: object) => {
    const gate = doorScope.getStore();
    if (gate) gates.set(request, gate);
    return enqueue(request);
  };
  const processApsQueue = driver.processApsQueue.bind(driver);
  driver.processApsQueue = () => {
    for (;;) {
      const stale = apsQueue[0];
      const gate = gateOf(stale);
      if (!stale || !gate || gate.open) break;
      apsQueue.shift();
      stale.reject(new DoorSendStoppedError());
    }
    const head = apsQueue[0];
    processApsQueue();
    // The driver took the head off its queue: it went to the stick (a failed write puts it back first).
    if (head && apsQueue[0] !== head) {
      const gate = gateOf(head);
      if (gate) gate.sent = true;
    }
  };
}

/**
 * Installs the guard on a started herdsman controller's adapter. False when the adapter doesn't have the shape this
 * herdsman version has: door commands are then refused, since nothing could stop a late one.
 */
export function installDoorSendGuard(controller: unknown, adapter: ZigbeeAdapterKind): boolean {
  const herdsmanAdapter = (controller as { adapter?: unknown } | null)?.adapter as
    | { queue?: unknown; driver?: unknown; znp?: { queue?: unknown }; ezsp?: { queue?: unknown } }
    | undefined;
  if (!herdsmanAdapter) return false;
  if (adapter === 'deconz') {
    const driver = herdsmanAdapter.driver as Partial<DeconzDriverLike> | undefined;
    if (typeof driver?.enqueueApsDataRequest !== 'function' || typeof driver.processApsQueue !== 'function') {
      return false;
    }
    if (!Array.isArray(herdsmanDeconzApsQueue)) return false;
    guardDeconzDriver(driver as DeconzDriverLike, herdsmanDeconzApsQueue as DeconzApsQueueEntry[]);
    return true;
  }
  const queue = herdsmanAdapter.queue as Partial<SendQueueLike> | undefined;
  const stickLock = (adapter === 'zstack' ? herdsmanAdapter.znp?.queue : herdsmanAdapter.ezsp?.queue) as
    | Partial<StickLockLike>
    | undefined;
  if (typeof queue?.execute !== 'function' || typeof stickLock?.run !== 'function') return false;
  guardSendQueue(queue as SendQueueLike);
  guardStickLock(stickLock as StickLockLike);
  return true;
}

const DOOR_TIMED_OUT: NativeActionResult = {
  outcome: 'not_confirmed',
  errorCode: 'not_confirmed',
  detail: 'Door command timed out after 10 seconds and was not queued.',
};
const DOOR_BUSY: NativeActionResult = {
  outcome: 'failed',
  errorCode: 'busy',
  detail: 'The Zigbee stick or the device stayed busy for 10 seconds; the door command was not sent.',
};
const NOT_CONFIRMED: NativeActionResult = {
  outcome: 'not_confirmed',
  errorCode: 'not_confirmed',
  detail: null,
};
const AWAITS_WAKE: NativeActionResult = {
  outcome: 'not_confirmed',
  errorCode: 'not_confirmed',
  detail: 'The device sleeps between check-ins; it takes the command when it next wakes.',
};

/**
 * How an action's sends are held to its deadline:
 * - `door`: a door, lock, gate or garage door; sent at once, within its own 10 s at most, its gate closed once it ends.
 * - `strict`: a valve, siren or alarm; sent at once, never kept for a sleeping device, its gate closed at the deadline.
 * - `gated`: an everyday command to a device that is always listening; its gate closes at the deadline.
 * - `until_wake`: an everyday command to a sleeping device; herdsman keeps it until the device wakes, as it always did.
 */
export type ZigbeeSendRule = 'door' | 'strict' | 'gated' | 'until_wake';

/** The rule for one action: `pendingRequestTimeout` is herdsman's sign of a device it keeps requests for until it wakes. */
export function zigbeeSendRule(
  binding: Pick<CapabilityBinding, 'capability'>,
  isDoorCommand: boolean,
  device: { pendingRequestTimeout?: number },
): ZigbeeSendRule {
  if (isDoorCommand) return 'door';
  const { kind, meta } = binding.capability;
  if (kind === 'lock' || kind === 'valve' || kind === 'alarm' || meta.haDomain === 'siren') return 'strict';
  return (device.pendingRequestTimeout ?? 0) > 0 ? 'until_wake' : 'gated';
}

/**
 * Runs an action's sends (`run`, given the gate to run them under, or none for `until_wake`) until the action's deadline
 * or signal, and a door command also until its own 10 s. Then the gate closes, so a frame still waiting in herdsman's
 * queues is dropped unsent, and the answer says whether a frame of it had gone out; an `until_wake` command stays with
 * herdsman, and the answer says the device takes it when it wakes. A door command's gate also closes once the run ends;
 * another command's stays open then, since a converter may still send a follow-up (a read) it doesn't wait for.
 */
export function runWithinDeadline(
  ctx: Pick<IntegrationContext, 'now' | 'setTimeout'>,
  req: ActionDeadline,
  rule: ZigbeeSendRule,
  run: (gate: DoorSendGate | null) => Promise<NativeActionResult>,
): Promise<NativeActionResult> {
  const left = msLeft(req, ctx.now());
  if (left <= 0) return Promise.resolve(notSent());
  const door = rule === 'door';
  const ownLimitFirst = door && ZIGBEE_DOOR_COMMAND_TIMEOUT_MS < left;
  const gate: DoorSendGate = { open: true, sent: false };
  return new Promise<NativeActionResult>((resolve, reject) => {
    let settled = false;
    const finish = (closeGate: boolean, settle: () => void) => {
      if (settled) return;
      settled = true;
      timer.cancel();
      req.signal.removeEventListener('abort', onAbort);
      if (closeGate) gate.open = false;
      settle();
    };
    const stop = (byOwnLimit: boolean) =>
      finish(true, () => {
        if (rule === 'until_wake') resolve(AWAITS_WAKE);
        else if (byOwnLimit) resolve(gate.sent ? DOOR_TIMED_OUT : DOOR_BUSY);
        else resolve(gate.sent ? NOT_CONFIRMED : notSent());
      });
    const onAbort = () => stop(false);
    const timer = ctx.setTimeout(
      () => stop(ownLimitFirst),
      ownLimitFirst ? ZIGBEE_DOOR_COMMAND_TIMEOUT_MS : left,
    );
    req.signal.addEventListener('abort', onAbort, { once: true });
    run(rule === 'until_wake' ? null : gate).then(
      (res) => finish(door, () => resolve(res)),
      (err) => finish(door, () => reject(err)),
    );
  });
}
