// Makes a late door command impossible. Herdsman sends one request per device at a time (its adapter queue for
// Z-Stack and Ember, keyed by network address; deCONZ's driver sends its APS queue in order), and below that Z-Stack
// and Ember write every frame under one stick-wide lock (`znp.queue`, `ezsp.queue`) that a request waiting for its
// reply holds for seconds. So a door command can wait behind a long interview, a retried request or another device's
// request. Whombat stops waiting after 10 seconds and answers; from that moment the command must never go out. Each
// door command carries a gate through its async calls, checked where it waits and where the frame is written: open,
// the frame goes and the gate notes it was sent; closed, the frame is dropped unsent. This relies on herdsman's
// internals, which is why apps/house/package.json pins zigbee-herdsman exactly.
import { AsyncLocalStorage } from 'node:async_hooks';
import { apsQueue as herdsmanDeconzApsQueue } from 'zigbee-herdsman/dist/adapter/deconz/driver/driver.js';
import type { ZigbeeAdapterKind } from './types.js';

/** One door command's permission to send: `open` until its deadline, `sent` once a frame of it went to the stick. */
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
