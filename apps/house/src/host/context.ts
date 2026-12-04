// IntegrationContext factory, discovery scan runner, staging dir helpers, and abort-deadline runner.
import {
  chmodSync,
  closeSync,
  existsSync,
  constants as fsConstants,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { type HouseIntegrationId, HouseNativeFound } from '@whombat/core';
import type {
  AnyIntegration,
  InstanceStore,
  IntegrationContext,
  IntegrationInstance,
} from '../integrations/integration.js';
import { createHouseFetch } from '../net/fetch.js';
import type { MdnsResponder } from '../net/mdns.js';
import {
  type ListSerialDevicesOptions,
  listSerialDevices,
  openSerialBridge,
  type SerialBridgeHooks,
} from '../net/serial.js';
import type { SsdpSearcher } from '../net/ssdp.js';
import type { HouseLogger } from './helpers.js';

export interface HostContextDeps {
  readonly log: HouseLogger;
  readonly now: () => number;
  readonly mdns: MdnsResponder;
  readonly ssdp: SsdpSearcher;
  readonly localAddress: string | null;
  readonly bridgePorts: { first: number; last: number };
  readonly bridgePortsInUse: Set<number>;
  readonly serialOptions?: { list?: ListSerialDevicesOptions; bridge?: SerialBridgeHooks };
  readonly createContext?: (signal: AbortSignal, scope: string) => IntegrationContext;
}

export interface BuildContextOptions {
  listenerPorts?: readonly number[];
  store?: InstanceStore;
  serial?: boolean;
  dataDir?: string;
  /** Told when one of the integration's timers throws, so only its own instance goes down. */
  onFault?: (err: unknown) => void;
}

export function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 300);
}

/** Thrown by {@link runWithAbortDeadline} when the hook didn't answer within its deadline and grace. */
export class DeadlinePassedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadlinePassedError';
  }
}

export const TIMED_OUT: unique symbol = Symbol('timed out');

/**
 * Waits for `work` at most `ms`. A later answer (or failure) is dropped: the caller has moved on, and the promise is
 * still handled so it never becomes an unhandled rejection.
 */
export async function settleWithin<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, ms));
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Builds an `IntegrationContext` for a running instance, setup turn, discovery scan, or removal hook. */
export function buildIntegrationContext(
  deps: HostContextDeps,
  signal: AbortSignal,
  scope: string,
  opts: BuildContextOptions = {},
): IntegrationContext {
  const listenerPorts = opts.listenerPorts ? Object.freeze([...opts.listenerPorts]) : undefined;
  const localAddress = deps.localAddress;
  const store = opts.store;
  const serialDevices = opts.serial ? () => listSerialDevices(deps.serialOptions?.list) : undefined;
  const serialBridge = opts.serial
    ? (path: string, options: { baudRate: number; flowControl?: boolean }) =>
        openSerialBridge(path, options, signal, {
          ...deps.serialOptions?.bridge,
          portRange: deps.serialOptions?.bridge?.portRange ?? deps.bridgePorts,
          reservedPorts: deps.serialOptions?.bridge?.reservedPorts ?? deps.bridgePortsInUse,
        })
    : undefined;
  const dataDir = opts.dataDir;

  // An integration's timer that throws (or an async one that rejects) must never reach the process: it is the
  // integration's fault, so only its own instance is restarted.
  const fault = (err: unknown) => {
    if (opts.onFault) opts.onFault(err);
    else deps.log.error('integration timer failed', { scope, err: errorText(err) });
  };
  const guarded = (fn: () => void) => (): void => {
    try {
      const out = fn() as unknown;
      if (out instanceof Promise) out.catch(fault);
    } catch (err) {
      fault(err);
    }
  };

  if (deps.createContext) {
    const base = deps.createContext(signal, scope);
    return {
      ...base,
      setTimeout: (fn, ms) => base.setTimeout(guarded(fn), ms),
      setInterval: (fn, ms) => base.setInterval(guarded(fn), ms),
      signal,
      ...(listenerPorts !== undefined ? { listenerPorts } : {}),
      ...(store !== undefined ? { store } : {}),
      ...(serialDevices !== undefined && base.serialDevices === undefined ? { serialDevices } : {}),
      ...(serialBridge !== undefined && base.serialBridge === undefined ? { serialBridge } : {}),
      ...(dataDir !== undefined ? { dataDir } : {}),
      localAddress,
    };
  }

  const timers = new Set<NodeJS.Timeout>();
  const clearAll = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };
  signal.addEventListener('abort', clearAll, { once: true });

  const fetchFn = createHouseFetch(signal);
  return {
    log: {
      info: (msg, fields) => deps.log.info(msg, { scope, ...fields }),
      warn: (msg, fields) => deps.log.warn(msg, { scope, ...fields }),
      error: (msg, fields) => deps.log.error(msg, { scope, ...fields }),
    },
    now: () => deps.now(),
    setTimeout: (fn, ms) => {
      if (signal.aborted) return { cancel() {} };
      const run = guarded(fn);
      const t = setTimeout(() => {
        timers.delete(t);
        if (!signal.aborted) run();
      }, ms);
      t.unref?.();
      timers.add(t);
      return {
        cancel: () => {
          timers.delete(t);
          clearTimeout(t);
        },
      };
    },
    setInterval: (fn, ms) => {
      if (signal.aborted) return { cancel() {} };
      const run = guarded(fn);
      const t = setInterval(() => {
        if (!signal.aborted) run();
      }, ms);
      t.unref?.();
      timers.add(t);
      return {
        cancel: () => {
          timers.delete(t);
          clearInterval(t);
        },
      };
    },
    fetch: fetchFn,
    signal,
    mdns: (serviceType, waitMs) => deps.mdns.browse(serviceType, waitMs, signal),
    ssdp: (searchTarget, waitMs) => deps.ssdp.search(searchTarget, waitMs, signal),
    ...(serialDevices !== undefined ? { serialDevices } : {}),
    ...(serialBridge !== undefined ? { serialBridge } : {}),
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(store !== undefined ? { store } : {}),
    ...(listenerPorts !== undefined ? { listenerPorts } : {}),
    localAddress,
  };
}

/**
 * Runs an async hook with a dedicated `AbortSignal` that aborts at `deadlineMs`, giving cooperative callers a
 * short `graceMs` window after abort to finish local cleanup and return (for example `{ outcome: 'forgotten' }`),
 * while still rejecting with `timeoutMessage` if the hook ignores the abort signal.
 */
export async function runWithAbortDeadline<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  deadlineMs: number,
  graceMs: number,
  timeoutMessage: string,
): Promise<T> {
  const controller = new AbortController();
  let deadlineTimer: NodeJS.Timeout | null = null;
  let graceTimer: NodeJS.Timeout | null = null;

  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      const done = (ok: boolean, val: unknown) => {
        if (settled) return;
        settled = true;
        if (deadlineTimer) clearTimeout(deadlineTimer);
        if (graceTimer) clearTimeout(graceTimer);
        if (ok) resolve(val as T);
        else reject(val);
      };

      deadlineTimer = setTimeout(() => {
        controller.abort();
        graceTimer = setTimeout(() => {
          done(false, new DeadlinePassedError(timeoutMessage));
        }, graceMs);
        graceTimer.unref?.();
      }, deadlineMs);
      deadlineTimer.unref?.();

      Promise.resolve()
        .then(() => fn(controller.signal))
        .then(
          (value) => done(true, value),
          (err) => done(false, err),
        );
    });
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (graceTimer) clearTimeout(graceTimer);
    controller.abort();
  }
}

export async function stopInstanceWithTimeout(
  instance: IntegrationInstance,
  timeoutMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      // A `stop()` that throws at once must not stop the host from restarting or removing the instance.
      Promise.resolve()
        .then(() => instance.stop())
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Makes a folder's entries (a rename into it) last through a power cut. */
function syncFolder(dirPath: string): void {
  const fd = openSync(dirPath, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** What setups of an earlier run left (a crash, a power cut): nobody finishes them, so they go at start. */
export function clearStagingDataDirs(stateDir: string): void {
  rmSync(join(stateDir, '.setup-staging'), { recursive: true, force: true });
}

export function createStagingDataDir(stateDir: string, setupId: string): string {
  const root = join(stateDir, '.setup-staging');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = join(root, setupId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

export function cleanupStagingDataDir(dir: string | null): void {
  if (!dir) return;
  rmSync(dir, { recursive: true, force: true });
}

export function promoteStagingDataDir(
  store: {
    instanceDataRoot(): string;
    instanceDataDir(id: string): string;
    ensureInstanceDataDir(id: string): string;
  },
  instanceId: string,
  stagingDataDir: string | null,
): void {
  if (!stagingDataDir || !existsSync(stagingDataDir)) return;
  if (readdirSync(stagingDataDir).length > 0) {
    const dataRoot = store.instanceDataRoot();
    mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
    chmodSync(dataRoot, 0o700);
    const targetDir = store.instanceDataDir(instanceId);
    renameSync(stagingDataDir, targetDir);
    chmodSync(targetDir, 0o700);
    // The instance is stored already: its folder must be there after a power cut too.
    syncFolder(targetDir);
    syncFolder(dataRoot);
  } else {
    cleanupStagingDataDir(stagingDataDir);
    store.ensureInstanceDataDir(instanceId);
  }
}

const DISCOVER_GRACE_MS = 500;

export async function runIntegrationDiscovery(opts: {
  targets: readonly AnyIntegration[];
  timeoutMs: number;
  buildContext: (signal: AbortSignal, scope: string, o: BuildContextOptions) => IntegrationContext;
  log: HouseLogger;
  isAlreadySetUp: (integration: HouseIntegrationId, key: string) => boolean;
}): Promise<HouseNativeFound[]> {
  const discoverable = opts.targets.filter((d) => typeof d.discover === 'function');
  const results = await Promise.all(
    discoverable.map(async (def) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
      timer.unref?.();
      try {
        const ctx = opts.buildContext(controller.signal, `discover:${def.id}`, {
          serial: Boolean(def.network.serial),
        });
        // A search that ignores its signal still ends on time: what it finds later is dropped.
        const found = await settleWithin(
          Promise.resolve().then(() => def.discover?.(ctx)),
          opts.timeoutMs + DISCOVER_GRACE_MS,
        );
        if (found === TIMED_OUT) {
          opts.log.warn('integration discovery ran past its time', { integration: def.id });
          return [];
        }
        return Array.isArray(found) ? found : [];
      } catch (err) {
        opts.log.warn('integration discovery failed', { integration: def.id, err: errorText(err) });
        return [];
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    }),
  );

  const dedup = new Map<string, HouseNativeFound>();
  for (const list of results) {
    for (const raw of list) {
      // Something an integration found that doesn't fit the contract is left out, not sent on.
      const parsed = HouseNativeFound.safeParse(raw);
      if (!parsed.success) continue;
      const item = parsed.data;
      const id = `${item.integration}:${item.key}`;
      if (dedup.has(id)) continue;
      dedup.set(id, { ...item, alreadySetUp: opts.isAlreadySetUp(item.integration, item.key) });
    }
  }
  return [...dedup.values()];
}
