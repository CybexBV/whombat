// IntegrationContext factory, discovery scan runner, staging dir helpers, and abort-deadline runner.
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HouseIntegrationId, HouseNativeFound } from '@whombat/core';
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

  if (deps.createContext) {
    const base = deps.createContext(signal, scope);
    return {
      ...base,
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
      const t = setTimeout(() => {
        timers.delete(t);
        if (!signal.aborted) fn();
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
      const t = setInterval(() => {
        if (!signal.aborted) fn();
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
          done(false, new Error(timeoutMessage));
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
      instance.stop().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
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
  } else {
    cleanupStagingDataDir(stagingDataDir);
    store.ensureInstanceDataDir(instanceId);
  }
}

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
        const found = await def.discover?.(ctx);
        return found ?? [];
      } catch (err) {
        opts.log.warn('integration discovery failed', {
          integration: def.id,
          err: err instanceof Error ? err.message : String(err),
        });
        return [];
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    }),
  );

  const dedup = new Map<string, HouseNativeFound>();
  for (const list of results) {
    for (const item of list) {
      const id = `${item.integration}:${item.key}`;
      if (dedup.has(id)) continue;
      dedup.set(id, { ...item, alreadySetUp: opts.isAlreadySetUp(item.integration, item.key) });
    }
  }
  return [...dedup.values()];
}
