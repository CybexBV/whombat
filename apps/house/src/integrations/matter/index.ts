// Whombat House native integration for Matter (`id: 'matter'`) as a single Matter controller per box
// (`single: true`, one fabric, fixed UDP 5541) using `@matter/main` with no BLE or native addons.
import './bootstrap.js';
import { randomBytes } from 'node:crypto';
import { AbortedError, TimeoutError } from '@matter/main';
import type { HouseCapabilityState, HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { actionSignal, msLeft, notSent, tooLate } from '../deadline.js';
import {
  type AnyIntegration,
  defineIntegration,
  type InstanceSetupResult,
  type IntegrationContext,
  type IntegrationInstance,
  type NativeActionRequest,
  type NativeActionResult,
  type NativeDevice,
  type SetupResult,
} from '../integration.js';
import {
  bindingId,
  classifyActionError,
  type MappedCapabilityBinding,
  type MatterNodeSnapshot,
  mapNodeToDevices,
  mapSwitchEvent,
  planMatterAction,
} from './clusters.js';
import {
  DEFAULT_FABRIC_LABEL,
  MATTER_CONFIG_VERSION,
  MATTER_CONTROLLER_PORT,
  MATTER_MDNS_PORT,
  type MatterConfig,
  MatterConfigSchema,
  type MatterControllerBackend,
  type MatterEventTimestampKind,
  MatterFabricMismatchError,
  type MatterPeerRecord,
  type MatterRuntimeSession,
  matterJsBackend,
  SEALED_CONFIG_DEBOUNCE_MS,
} from './controller.js';
import {
  type CommissionableMdnsRecord,
  classifyCommissionError,
  isIpv4Address,
  isLikelyThreadTarget,
  matchesPairingCode,
  type ParsedPairingCode,
  parseCommissionableMdns,
  parseMatterPairingCode,
} from './pairing.js';
import { hasFabricStorageHeadroom } from './storage.js';

const MDNS_DISCOVER_WAIT_MS = 3000;
const MDNS_THREAD_PROBE_WAIT_MS = 600;
const COMMISSION_TIMEOUT_MS = 90_000;
const RECONNECT_INITIAL_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;
/** Short hard deadline for door/lock commands; past this we abort and answer `not_confirmed`. */
export const DOOR_ACTION_DEADLINE_MS = 10_000;
/** Epoch event timestamps skewed more than 30 s from `ctx.now()` are stamped with `ctx.now()` instead. */
export const MAX_EPOCH_EVENT_AGE_MS = 30_000;

export const MATTER_TEXT_KEYS = [
  'matter.pairing_code',
  'matter.pairing_code.label',
  'matter.pairing_code.hint',
] as const;

const PAIRING_CODE_STEP: HouseSetupStep = {
  kind: 'form',
  stepKey: 'matter.pairing_code',
  // Answering it pairs the device, which may take the whole commissioning time.
  seconds: COMMISSION_TIMEOUT_MS / 1000,
  fields: [
    {
      key: 'code',
      kind: 'text',
      labelKey: 'matter.pairing_code.label',
      hintKey: 'matter.pairing_code.hint',
      optional: false,
    },
  ],
};

interface MatterSetupState {
  found: HouseNativeFound | null;
  host: string | null;
}

const BRIDGED_DEVICE_KEY_RE = /^node:[^:]+:bridge:.+$/;
const STANDALONE_DEVICE_KEY_RE = /^node:([^:]+)$/;

function preferredAddress(addresses: readonly string[]): string | null {
  const ipv4 = addresses.find(isIpv4Address);
  return ipv4 ?? addresses[0] ?? null;
}

function stableFoundKey(record: CommissionableMdnsRecord): string {
  if (record.rotatingId) return `matter:ri:${record.rotatingId}`;
  if (record.vendorId !== null && record.discriminator !== null) {
    return `matter:vp:${record.vendorId}:${record.productId ?? 0}:d:${record.discriminator}`;
  }
  return `matter:mdns:${record.instanceName}`;
}

function parseTypedHostPort(rawHost: string | null): { host: string | null; port: number | null } {
  if (!rawHost) return { host: null, port: null };
  const trimmed = rawHost.trim();
  if (!trimmed) return { host: null, port: null };
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(trimmed);
  if (bracketed) {
    const port = bracketed[2] ? Number.parseInt(bracketed[2], 10) : null;
    return {
      host: bracketed[1] ?? null,
      port: port && port >= 1 && port <= 65535 ? port : null,
    };
  }
  const firstColon = trimmed.indexOf(':');
  if (firstColon >= 0 && firstColon === trimmed.lastIndexOf(':')) {
    const hostPart = trimmed.slice(0, firstColon).trim();
    const portPart = trimmed.slice(firstColon + 1).trim();
    if (/^\d+$/.test(portPart)) {
      const port = Number.parseInt(portPart, 10);
      if (hostPart && port >= 1 && port <= 65535) {
        return { host: hostPart, port };
      }
    }
  }
  return { host: trimmed, port: null };
}

function extractPairingCodeFromAnswer(answer: HouseSetupAnswer): string | null {
  if (answer.kind !== 'form') return null;
  const raw = answer.values.code;
  return typeof raw === 'string' ? raw : null;
}

function combineSignals(
  first: AbortSignal,
  second: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  if (first.aborted || second.aborted) {
    controller.abort(first.aborted ? first.reason : second.reason);
    return { signal: controller.signal, dispose: () => {} };
  }
  const onFirst = () => controller.abort(first.reason);
  const onSecond = () => controller.abort(second.reason);
  first.addEventListener('abort', onFirst, { once: true });
  second.addEventListener('abort', onSecond, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      first.removeEventListener('abort', onFirst);
      second.removeEventListener('abort', onSecond);
    },
  };
}

function racePromiseWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new AbortedError('Operation aborted.'),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason instanceof Error ? signal.reason : new AbortedError('Operation aborted.'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function stableDeviceKeySignature(devices: readonly NativeDevice[]): string {
  return JSON.stringify(
    devices.map((d) => ({
      key: d.key,
      name: d.name,
      manufacturer: d.manufacturer,
      model: d.model,
      caps: d.capabilities.map((c) => ({
        key: c.key,
        kind: c.kind,
        name: c.name,
        readOnly: c.readOnly,
        meta: c.meta,
      })),
    })),
  );
}

function capabilityStateChanged(prev: HouseCapabilityState | undefined, next: HouseCapabilityState): boolean {
  if (!prev) return true;
  const { lastChanged: _prevTs, ...prevRest } = prev;
  const { lastChanged: _nextTs, ...nextRest } = next;
  return JSON.stringify(prevRest) !== JSON.stringify(nextRest);
}

function canonicalStorageString(storage: MatterConfig['fabricStorage']): string {
  const ordered: Record<string, Record<string, string>> = {};
  for (const contextKey of Object.keys(storage).sort()) {
    const bucket = storage[contextKey];
    if (!bucket) continue;
    const sortedBucket: Record<string, string> = {};
    for (const key of Object.keys(bucket).sort()) {
      const value = bucket[key];
      if (value !== undefined) sortedBucket[key] = value;
    }
    ordered[contextKey] = sortedBucket;
  }
  return JSON.stringify(ordered);
}

function configFingerprint(cfg: MatterConfig): string {
  return JSON.stringify({
    controllerId: cfg.controllerId,
    adminFabricLabel: cfg.adminFabricLabel,
    controllerPort: cfg.controllerPort,
    fabricId: cfg.fabricId,
    adminNodeId: cfg.adminNodeId,
    peers: cfg.peers,
    fabricStorage: canonicalStorageString(cfg.fabricStorage),
  });
}

async function probeMdnsForPairing(
  ctx: IntegrationContext,
  parsed: ParsedPairingCode,
): Promise<{ matchingRecords: CommissionableMdnsRecord[]; hasThreadBorderRouter: boolean }> {
  try {
    const [commissionable, borderRouters] = await Promise.all([
      ctx.mdns('_matterc._udp', MDNS_DISCOVER_WAIT_MS).catch(() => []),
      ctx.mdns('_meshcop._udp', MDNS_THREAD_PROBE_WAIT_MS).catch(() => []),
    ]);
    const matchingRecords = commissionable
      .map(parseCommissionableMdns)
      .filter((r) => r.commissioningMode > 0 && matchesPairingCode(r, parsed));
    return { matchingRecords, hasThreadBorderRouter: borderRouters.length > 0 };
  } catch {
    return { matchingRecords: [], hasThreadBorderRouter: false };
  }
}

function isFoundAlreadyCommissioned(
  found: HouseNativeFound | null,
  peers: readonly MatterPeerRecord[],
): boolean {
  if (!found) return false;
  if (found.alreadySetUp) return true;
  return peers.some((p) => p.foundKey === found.key || p.uniqueKey === found.key);
}

/**
 * Resolves a live Matter event's timestamp (priming reports are already dropped before this runs):
 * - Uses `resolvedTimestamp` for epoch kinds (`'epoch' | 'epoch-delta'`) when it is within
 *   `MAX_EPOCH_EVENT_AGE_MS` (30 s) of `nowMs`.
 * - Falls back to `nowMs` (`ctx.now()`) when a device's epoch clock is skewed by more than 30 s
 *   (so a device whose clock runs behind still fires presses instead of being dropped), for
 *   system/uptime clocks (`'system' | 'system-delta'`, typical on battery buttons), or when
 *   `resolvedTimestamp` is unavailable.
 */
function resolveLiveEventTimestamp(
  timestampKind: MatterEventTimestampKind,
  resolvedTimestamp: number | undefined,
  nowMs: number,
): number {
  if (timestampKind === 'epoch' || timestampKind === 'epoch-delta') {
    if (
      typeof resolvedTimestamp === 'number' &&
      Number.isFinite(resolvedTimestamp) &&
      Math.abs(nowMs - resolvedTimestamp) <= MAX_EPOCH_EVENT_AGE_MS
    ) {
      return resolvedTimestamp;
    }
    return nowMs;
  }
  return nowMs;
}

/**
 * Creates the Matter `IntegrationDefinition` bound to `backend`. Production exports `matter` using
 * `matterJsBackend`; tests pass a recorded-reply backend so no real sockets or devices are touched.
 */
export function createMatterIntegration(backend: MatterControllerBackend): AnyIntegration {
  return defineIntegration<MatterConfig>({
    id: 'matter',
    configVersion: MATTER_CONFIG_VERSION,
    sharing: 'shared',
    single: true,
    network: {
      mdns: ['_matterc._udp', '_matter._tcp', '_meshcop._udp'],
      udpListen: [
        { port: MATTER_MDNS_PORT, multicast: '224.0.0.251' },
        { port: MATTER_MDNS_PORT, multicast: 'ff02::fb' },
        { port: MATTER_CONTROLLER_PORT },
      ],
      homePorts: [5540],
    },
    configSchema: MatterConfigSchema,
    textKeys: MATTER_TEXT_KEYS,

    async discover(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
      let services: Awaited<ReturnType<IntegrationContext['mdns']>>;
      try {
        services = await ctx.mdns('_matterc._udp', MDNS_DISCOVER_WAIT_MS);
      } catch (err) {
        ctx.log.warn('Matter mDNS discovery failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        return [];
      }

      const byKey = new Map<string, HouseNativeFound>();
      for (const svc of services) {
        const rec = parseCommissionableMdns(svc);
        // Only surface devices whose commissioning window is open (CM=1 basic or CM=2 enhanced/multi-admin).
        if (rec.commissioningMode <= 0) continue;
        const key = stableFoundKey(rec);
        if (byKey.has(key)) continue;
        byKey.set(key, {
          integration: 'matter',
          key,
          name: (rec.deviceName ?? rec.instanceName).slice(0, 120),
          // Commissionable mDNS TXT only carries numeric device-type codes, never a real model string.
          model: null,
          host: preferredAddress(rec.addresses),
          port: rec.port > 0 && rec.port <= 65535 ? rec.port : null,
          alreadySetUp: false,
        });
      }
      return [...byKey.values()];
    },

    async beginSetup(_ctx, from): Promise<SetupResult<MatterConfig>> {
      const host = from.host?.trim() ? from.host.trim() : null;
      const state: MatterSetupState = { found: from.found, host };
      if (from.found?.alreadySetUp) {
        return {
          kind: 'error',
          errorCode: 'already_set_up',
          detail: null,
          step: null,
          state,
        };
      }
      return {
        kind: 'step',
        step: PAIRING_CODE_STEP,
        state,
      };
    },

    async continueSetup(ctx, rawState, answer): Promise<SetupResult<MatterConfig>> {
      const state: MatterSetupState =
        rawState && typeof rawState === 'object'
          ? (rawState as MatterSetupState)
          : { found: null, host: null };

      const rawCode = extractPairingCodeFromAnswer(answer);
      if (rawCode === null) {
        return {
          kind: 'error',
          errorCode: 'wrong_code',
          detail: null,
          step: PAIRING_CODE_STEP,
          state,
        };
      }

      const parsed = parseMatterPairingCode(rawCode);
      if (!parsed.ok) {
        return {
          kind: 'error',
          errorCode: 'wrong_code',
          detail: parsed.detail,
          step: PAIRING_CODE_STEP,
          state,
        };
      }

      const { matchingRecords, hasThreadBorderRouter } = await probeMdnsForPairing(ctx, parsed.parsed);
      // Only pass a direct address when the person explicitly typed one; discovered devices commission via
      // matter.js's own mDNS discovery so every advertised IPv4 and IPv6 address is tried.
      const { host: directHost, port: directPort } = parseTypedHostPort(state.host);

      const candidateAddresses: string[] = [];
      if (directHost) candidateAddresses.push(directHost);
      if (state.found?.host) candidateAddresses.push(state.found.host);
      for (const rec of matchingRecords) candidateAddresses.push(...rec.addresses);

      const likelyThread = isLikelyThreadTarget({
        addresses: candidateAddresses,
        hasThreadBorderRouter,
      });
      const foundCandidate = Boolean(directHost) || Boolean(state.found?.host) || matchingRecords.length > 0;
      const foundKey = state.found?.key ?? (matchingRecords[0] ? stableFoundKey(matchingRecords[0]) : null);

      const controllerId = `matter-${randomBytes(6).toString('hex')}`;
      try {
        const outcome = await backend.commissionInitial(ctx, {
          controllerId,
          adminFabricLabel: DEFAULT_FABRIC_LABEL,
          pairing: parsed.parsed,
          directHost,
          directPort,
          foundKey,
          timeoutMs: COMMISSION_TIMEOUT_MS,
          signal: ctx.signal,
        });
        return {
          kind: 'done',
          config: outcome.config,
          title: 'Matter',
          uniqueKey: 'matter',
        };
      } catch (err) {
        const classified = classifyCommissionError(err, { likelyThread, foundCandidate });
        ctx.log.warn('Matter initial commissioning failed', {
          errorCode: classified.errorCode,
          likelyThread,
          foundCandidate,
          detail: classified.detail,
        });
        return {
          kind: 'error',
          errorCode: classified.errorCode,
          detail: classified.detail,
          step: classified.errorCode === 'already_set_up' ? null : PAIRING_CODE_STEP,
          state,
        };
      }
    },

    async remove(ctx, config): Promise<void> {
      await backend.removeAll(ctx, config);
    },

    async start(ctx, config, events): Promise<IntegrationInstance> {
      let stopped = false;
      let stopping = false;
      let stopPromise: Promise<void> | null = null;
      let lastHealth: boolean | null = null;
      let lastDeviceSig = '';
      let activeConfigOps = 0;
      let pendingConfigEmit = false;
      let configDebounceTimer: { cancel(): void } | null = null;
      let currentConfig: MatterConfig = {
        ...config,
        peers: config.peers.map((p) => ({ ...p })),
      };
      let lastEmittedStorage = canonicalStorageString(currentConfig.fabricStorage);
      let lastEmittedConfig = configFingerprint(currentConfig);

      const nodeSnapshots = new Map<string, MatterNodeSnapshot>();
      let currentDevices: NativeDevice[] = [];
      const bindings = new Map<string, MappedCapabilityBinding>();
      const states = new Map<string, HouseCapabilityState>();
      const bindingToNodeId = new Map<string, string>();
      const reconnectTimers = new Map<string, { timer: { cancel(): void }; delayMs: number }>();
      const inFlightReconnects = new Set<string>();

      let session: MatterRuntimeSession | null = null;

      const cancelConfigTimer = (): void => {
        if (configDebounceTimer) {
          configDebounceTimer.cancel();
          configDebounceTimer = null;
        }
      };

      const emitConfigNow = (): void => {
        cancelConfigTimer();
        pendingConfigEmit = false;
        lastEmittedStorage = canonicalStorageString(currentConfig.fabricStorage);
        lastEmittedConfig = configFingerprint(currentConfig);
        events.config?.(currentConfig);
      };

      const scheduleBackgroundConfigEmit = (): void => {
        if (stopped || !events.config) return;
        pendingConfigEmit = true;
        if (stopping || activeConfigOps > 0) return;
        cancelConfigTimer();
        configDebounceTimer = ctx.setTimeout(() => {
          configDebounceTimer = null;
          if (!stopped && !stopping && pendingConfigEmit && activeConfigOps === 0) {
            emitConfigNow();
          }
        }, SEALED_CONFIG_DEBOUNCE_MS);
      };

      const syncExportedStorage = (s: MatterRuntimeSession | null, context: string): void => {
        if (!s) return;
        try {
          const exported = s.exportFabricStorage();
          if (Object.keys(exported).length > 0 && canonicalStorageString(exported) !== lastEmittedStorage) {
            currentConfig = { ...currentConfig, fabricStorage: exported };
            pendingConfigEmit = true;
          }
        } catch (err) {
          ctx.log.warn(`Failed to export Matter fabric storage ${context}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      };

      const flushPendingAfterFailedOp = (s: MatterRuntimeSession | null): void => {
        if (stopped || stopping || activeConfigOps > 0) return;
        syncExportedStorage(s, 'after failed operation');
        if (pendingConfigEmit || configFingerprint(currentConfig) !== lastEmittedConfig) {
          emitConfigNow();
        }
      };

      const cancelReconnect = (nodeId: string): void => {
        const entry = reconnectTimers.get(nodeId);
        if (entry) {
          entry.timer.cancel();
          reconnectTimers.delete(nodeId);
        }
      };

      const scheduleReconnect = (nodeId: string): void => {
        if (
          stopped ||
          stopping ||
          ctx.signal.aborted ||
          reconnectTimers.has(nodeId) ||
          inFlightReconnects.has(nodeId)
        ) {
          return;
        }
        const scheduleAttempt = (delayMs: number): void => {
          if (
            stopped ||
            stopping ||
            ctx.signal.aborted ||
            reconnectTimers.has(nodeId) ||
            inFlightReconnects.has(nodeId)
          ) {
            return;
          }
          const timer = ctx.setTimeout(() => {
            reconnectTimers.delete(nodeId);
            if (stopped || stopping || ctx.signal.aborted || inFlightReconnects.has(nodeId)) return;
            const current = nodeSnapshots.get(nodeId);
            if (!current || current.connected) return;
            inFlightReconnects.add(nodeId);
            void session
              ?.reconnect(nodeId)
              .catch((err) => {
                ctx.log.warn('Matter peer resubscribe attempt failed', {
                  nodeId,
                  error: err instanceof Error ? err.message : String(err),
                });
              })
              .finally(() => {
                inFlightReconnects.delete(nodeId);
                if (
                  !stopped &&
                  !stopping &&
                  !ctx.signal.aborted &&
                  nodeSnapshots.has(nodeId) &&
                  !nodeSnapshots.get(nodeId)?.connected &&
                  !reconnectTimers.has(nodeId) &&
                  !inFlightReconnects.has(nodeId)
                ) {
                  scheduleAttempt(Math.min(RECONNECT_MAX_MS, delayMs * 2));
                }
              });
          }, delayMs);
          reconnectTimers.set(nodeId, { timer, delayMs });
        };
        scheduleAttempt(RECONNECT_INITIAL_MS);
      };

      const updateHealth = (): void => {
        if (stopped || stopping) return;
        const healthy =
          nodeSnapshots.size === 0 ? true : [...nodeSnapshots.values()].some((n) => n.connected);
        if (lastHealth !== healthy) {
          lastHealth = healthy;
          events.health(healthy, healthy ? undefined : 'unreachable');
        }
      };

      const rebuildFromSnapshots = (emitChanges: boolean): void => {
        if (stopped || stopping) return;
        const nowIso = new Date(ctx.now()).toISOString();
        const nextDevices: NativeDevice[] = [];
        const nextBindings = new Map<string, MappedCapabilityBinding>();
        const nextBindingToNode = new Map<string, string>();
        const changedStates: { deviceKey: string; capabilityKey: string; state: HouseCapabilityState }[] = [];

        for (const [nodeId, snapshot] of nodeSnapshots) {
          let mapped: ReturnType<typeof mapNodeToDevices>;
          try {
            mapped = mapNodeToDevices(snapshot, nowIso, states);
          } catch (err) {
            ctx.log.warn('Failed to map Matter node snapshot', {
              nodeId,
              error: err instanceof Error ? err.message : String(err),
            });
            continue;
          }
          nextDevices.push(...mapped.devices);
          for (const [id, binding] of mapped.bindings) {
            nextBindings.set(id, binding);
            nextBindingToNode.set(id, nodeId);
            const prev = states.get(id);
            const nextState = mapped.states.get(id);
            if (!nextState) continue;
            if (prev && !capabilityStateChanged(prev, nextState)) {
              nextState.lastChanged = prev.lastChanged;
            } else {
              nextState.lastChanged = nowIso;
              if (emitChanges) {
                changedStates.push({
                  deviceKey: binding.deviceKey,
                  capabilityKey: binding.capability.key,
                  state: nextState,
                });
              }
            }
            states.set(id, nextState);
          }
        }

        for (const oldId of [...states.keys()]) {
          if (!nextBindings.has(oldId)) states.delete(oldId);
        }

        bindings.clear();
        for (const [id, b] of nextBindings) bindings.set(id, b);
        bindingToNodeId.clear();
        for (const [id, nid] of nextBindingToNode) bindingToNodeId.set(id, nid);

        currentDevices = nextDevices;
        const sig = stableDeviceKeySignature(nextDevices);
        if (sig !== lastDeviceSig) {
          lastDeviceSig = sig;
          events.devices([...currentDevices]);
        }

        for (const change of changedStates) {
          events.state(change.deviceKey, change.capabilityKey, change.state);
        }
        updateHealth();
      };

      const callbacks = {
        onNodeSnapshot(snapshot: MatterNodeSnapshot): void {
          if (stopped || stopping) return;
          nodeSnapshots.set(snapshot.nodeId, snapshot);
          if (snapshot.connected) cancelReconnect(snapshot.nodeId);
          else scheduleReconnect(snapshot.nodeId);
          rebuildFromSnapshots(true);
        },

        onConnectionChange(nodeId: string, connected: boolean): void {
          if (stopped || stopping) return;
          const existing = nodeSnapshots.get(nodeId);
          if (existing) {
            nodeSnapshots.set(nodeId, { ...existing, connected });
          } else {
            nodeSnapshots.set(nodeId, { nodeId, connected, endpoints: [] });
          }
          if (connected) cancelReconnect(nodeId);
          else scheduleReconnect(nodeId);
          rebuildFromSnapshots(true);
        },

        onClusterEvent(ev: {
          nodeId: string;
          endpointNumber: number;
          cluster: string;
          eventName: string;
          payload: Record<string, unknown> | undefined;
          timestampKind: MatterEventTimestampKind;
          resolvedTimestamp?: number;
          subscriptionActive: boolean;
        }): void {
          if (stopped || stopping || ev.cluster !== 'switch') return;
          // Drop events arriving before the peer's subscription is live (first priming report / initial read).
          if (!ev.subscriptionActive || !nodeSnapshots.get(ev.nodeId)?.connected) return;
          const at = resolveLiveEventTimestamp(ev.timestampKind, ev.resolvedTimestamp, ctx.now());

          for (const [id, binding] of bindings) {
            if (
              bindingToNodeId.get(id) === ev.nodeId &&
              binding.endpointNumber === ev.endpointNumber &&
              binding.driver.type === 'button'
            ) {
              const kind = mapSwitchEvent(ev.eventName, ev.payload, binding.driver);
              if (!kind) continue;
              const iso = new Date(at).toISOString();
              const prev = states.get(id);
              const nextState: HouseCapabilityState = {
                available: prev?.available ?? true,
                stale: prev?.stale ?? false,
                lastChanged: iso,
                lastPressedAt: iso,
                value: kind,
              };
              states.set(id, nextState);
              events.state(binding.deviceKey, binding.capability.key, nextState);
              events.event?.(binding.deviceKey, binding.capability.key, { kind, at });
            }
          }
        },

        onFabricStorageChange(fabricStorage: MatterConfig['fabricStorage']): void {
          if (stopped) return;
          currentConfig = { ...currentConfig, fabricStorage };
          if (canonicalStorageString(fabricStorage) === lastEmittedStorage) {
            if (configFingerprint(currentConfig) === lastEmittedConfig) {
              pendingConfigEmit = false;
              cancelConfigTimer();
            }
            return;
          }
          if (stopping) {
            pendingConfigEmit = true;
            return;
          }
          scheduleBackgroundConfigEmit();
        },
      };

      const makeFabricMismatchInstance = (actualFabricId: string | null): IntegrationInstance => {
        ctx.log.error(
          'Matter fabric ID does not match sealed config; refusing to start or create a new fabric',
          {
            expectedFabricId: config.fabricId,
            actualFabricId,
          },
        );
        events.health(false, 'auth_revoked');
        return {
          devices: () => [],
          stateOf: () => null,
          async act(): Promise<NativeActionResult> {
            return {
              outcome: 'failed',
              errorCode: 'unavailable',
              detail: 'Matter fabric credentials do not match sealed configuration.',
            };
          },
          async beginSetup(from): Promise<InstanceSetupResult> {
            return {
              kind: 'error',
              errorCode: 'failed',
              detail: 'Matter fabric credentials do not match sealed configuration.',
              step: null,
              state: { found: from.found, host: from.host },
            };
          },
          async continueSetup(state): Promise<InstanceSetupResult> {
            return {
              kind: 'error',
              errorCode: 'failed',
              detail: 'Matter fabric credentials do not match sealed configuration.',
              step: null,
              state,
            };
          },
          async removeDevice(): Promise<{ outcome: 'unpaired' | 'forgotten' }> {
            return { outcome: 'forgotten' };
          },
          async stop(): Promise<void> {},
        };
      };

      try {
        session = await backend.start(ctx, currentConfig, callbacks);
      } catch (err) {
        if (err instanceof MatterFabricMismatchError) {
          return makeFabricMismatchInstance(err.loadedFabricIds[0] ?? null);
        }
        throw err;
      }

      if (session.fabricId !== currentConfig.fabricId) {
        const actualFabricId = session.fabricId;
        await session.close().catch(() => {});
        session = null;
        return makeFabricMismatchInstance(actualFabricId);
      }

      for (const snap of session.snapshots()) {
        nodeSnapshots.set(snap.nodeId, snap);
        if (!snap.connected) scheduleReconnect(snap.nodeId);
      }
      for (const peer of currentConfig.peers) {
        if (!nodeSnapshots.has(peer.nodeId)) {
          nodeSnapshots.set(peer.nodeId, {
            nodeId: peer.nodeId,
            connected: false,
            endpoints: [],
          });
          scheduleReconnect(peer.nodeId);
        }
      }
      rebuildFromSnapshots(true);

      const stop = (): Promise<void> => {
        if (stopPromise) return stopPromise;
        stopPromise = (async () => {
          if (stopped) return;
          stopping = true;
          cancelConfigTimer();
          for (const id of [...reconnectTimers.keys()]) cancelReconnect(id);
          inFlightReconnects.clear();
          const s = session;
          session = null;
          // Export fabric storage before closing so any sealed change still waiting in the controller
          // is sent once; also keep `onFabricStorageChange` open while `s.close()` flushes.
          syncExportedStorage(s, 'before stop');
          if (pendingConfigEmit || configFingerprint(currentConfig) !== lastEmittedConfig) {
            emitConfigNow();
          }
          if (s) {
            await s.close().catch((err) => {
              ctx.log.warn('Error closing Matter controller session', {
                error: err instanceof Error ? err.message : String(err),
              });
            });
          }
          if (pendingConfigEmit || configFingerprint(currentConfig) !== lastEmittedConfig) {
            emitConfigNow();
          }
          stopped = true;
        })();
        return stopPromise;
      };

      const onAbort = () => {
        void stop();
      };
      if (ctx.signal.aborted) {
        await stop();
      } else {
        ctx.signal.addEventListener('abort', onAbort, { once: true });
      }

      return {
        devices: () => [...currentDevices],

        stateOf: (deviceKey, capabilityKey) => states.get(bindingId(deviceKey, capabilityKey)) ?? null,

        async beginSetup(from, _signal): Promise<InstanceSetupResult> {
          const host = from.host?.trim() ? from.host.trim() : null;
          const state: MatterSetupState = { found: from.found, host };
          if (!events.config) {
            return {
              kind: 'error',
              errorCode: 'failed',
              detail: 'Controller cannot save new devices without config persistence.',
              step: null,
              state,
            };
          }
          if (!hasFabricStorageHeadroom(currentConfig.fabricStorage)) {
            return {
              kind: 'error',
              errorCode: 'refused',
              detail: 'Matter controller fabric storage is full.',
              step: null,
              state,
            };
          }
          if (isFoundAlreadyCommissioned(from.found, currentConfig.peers)) {
            return {
              kind: 'error',
              errorCode: 'already_set_up',
              detail: null,
              step: null,
              state,
            };
          }
          return {
            kind: 'step',
            step: PAIRING_CODE_STEP,
            state,
          };
        },

        async continueSetup(rawState, answer, signal): Promise<InstanceSetupResult> {
          const state: MatterSetupState =
            rawState && typeof rawState === 'object'
              ? (rawState as MatterSetupState)
              : { found: null, host: null };

          if (stopped || stopping || !session) {
            return {
              kind: 'error',
              errorCode: 'failed',
              detail: 'Matter controller is not running.',
              step: null,
              state,
            };
          }

          if (!events.config) {
            return {
              kind: 'error',
              errorCode: 'failed',
              detail: 'Controller cannot save new devices without config persistence.',
              step: null,
              state,
            };
          }

          if (!hasFabricStorageHeadroom(currentConfig.fabricStorage)) {
            return {
              kind: 'error',
              errorCode: 'refused',
              detail: 'Matter controller fabric storage is full.',
              step: null,
              state,
            };
          }

          if (isFoundAlreadyCommissioned(state.found, currentConfig.peers)) {
            return {
              kind: 'error',
              errorCode: 'already_set_up',
              detail: null,
              step: null,
              state,
            };
          }

          const rawCode = extractPairingCodeFromAnswer(answer);
          if (rawCode === null) {
            return {
              kind: 'error',
              errorCode: 'wrong_code',
              detail: null,
              step: PAIRING_CODE_STEP,
              state,
            };
          }

          const parsed = parseMatterPairingCode(rawCode);
          if (!parsed.ok) {
            return {
              kind: 'error',
              errorCode: 'wrong_code',
              detail: parsed.detail,
              step: PAIRING_CODE_STEP,
              state,
            };
          }

          const { matchingRecords, hasThreadBorderRouter } = await probeMdnsForPairing(ctx, parsed.parsed);
          const { host: directHost, port: directPort } = parseTypedHostPort(state.host);

          const candidateAddresses: string[] = [];
          if (directHost) candidateAddresses.push(directHost);
          if (state.found?.host) candidateAddresses.push(state.found.host);
          for (const rec of matchingRecords) candidateAddresses.push(...rec.addresses);

          const likelyThread = isLikelyThreadTarget({
            addresses: candidateAddresses,
            hasThreadBorderRouter,
          });
          const foundCandidate =
            Boolean(directHost) || Boolean(state.found?.host) || matchingRecords.length > 0;
          const foundKey =
            state.found?.key ?? (matchingRecords[0] ? stableFoundKey(matchingRecords[0]) : null);

          const combined = combineSignals(ctx.signal, signal);
          activeConfigOps += 1;
          cancelConfigTimer();
          let succeeded = false;
          try {
            const outcome = await session.commissionPeer(ctx, {
              pairing: parsed.parsed,
              directHost,
              directPort,
              foundKey,
              timeoutMs: COMMISSION_TIMEOUT_MS,
              signal: combined.signal,
            });

            const nextPeers = [
              ...currentConfig.peers.filter((p) => p.nodeId !== outcome.peer.nodeId),
              outcome.peer,
            ];
            currentConfig = {
              ...currentConfig,
              peers: nextPeers,
              fabricStorage: outcome.fabricStorage,
            };
            nodeSnapshots.set(outcome.snapshot.nodeId, outcome.snapshot);
            if (outcome.snapshot.connected) cancelReconnect(outcome.snapshot.nodeId);
            else scheduleReconnect(outcome.snapshot.nodeId);
            rebuildFromSnapshots(true);
            // Emit exactly ONE `events.config` for the completed pairing and also return the whole new
            // config in `done.config` so the host stores it before answering "done".
            emitConfigNow();
            succeeded = true;

            return {
              kind: 'done',
              config: currentConfig,
              title: outcome.peer.deviceName,
            };
          } catch (err) {
            const classified = classifyCommissionError(err, { likelyThread, foundCandidate });
            ctx.log.warn('Matter peer commissioning failed', {
              errorCode: classified.errorCode,
              likelyThread,
              foundCandidate,
              detail: classified.detail,
            });
            return {
              kind: 'error',
              errorCode: classified.errorCode,
              detail: classified.detail,
              step: classified.errorCode === 'already_set_up' ? null : PAIRING_CODE_STEP,
              state,
            };
          } finally {
            activeConfigOps -= 1;
            combined.dispose();
            if (!succeeded) {
              flushPendingAfterFailedOp(session);
            } else if (pendingConfigEmit && activeConfigOps === 0 && !stopped && !stopping) {
              scheduleBackgroundConfigEmit();
            }
          }
        },

        async removeDevice(
          deviceKey: string,
          signal: AbortSignal,
        ): Promise<{ outcome: 'unpaired' | 'forgotten' } | { outcome: 'refused'; detail: string | null }> {
          // A bridged device shares its Matter fabric with its bridge and cannot be unpaired on its own.
          if (BRIDGED_DEVICE_KEY_RE.test(deviceKey)) {
            return {
              outcome: 'refused',
              detail: 'Remove the bridge to unpair its bridged devices.',
            };
          }
          if (stopped || stopping || !session) return { outcome: 'forgotten' };
          const match = STANDALONE_DEVICE_KEY_RE.exec(deviceKey);
          const nodeId = match?.[1] ?? null;
          if (!nodeId) return { outcome: 'forgotten' };
          const exists = nodeSnapshots.has(nodeId) || currentConfig.peers.some((p) => p.nodeId === nodeId);
          if (!exists) return { outcome: 'forgotten' };

          cancelReconnect(nodeId);
          const combined = combineSignals(ctx.signal, signal);
          activeConfigOps += 1;
          cancelConfigTimer();
          let succeeded = false;
          try {
            const { outcome, fabricStorage } = await session.decommissionPeer(ctx, nodeId, combined.signal);
            nodeSnapshots.delete(nodeId);
            currentConfig = {
              ...currentConfig,
              peers: currentConfig.peers.filter((p) => p.nodeId !== nodeId),
              fabricStorage,
            };
            rebuildFromSnapshots(true);
            emitConfigNow();
            succeeded = true;
            return { outcome };
          } finally {
            activeConfigOps -= 1;
            combined.dispose();
            if (!succeeded) {
              flushPendingAfterFailedOp(session);
            } else if (pendingConfigEmit && activeConfigOps === 0 && !stopped && !stopping) {
              scheduleBackgroundConfigEmit();
            }
          }
        },

        async act(req: NativeActionRequest): Promise<NativeActionResult> {
          if (stopped || stopping || !session) {
            return { outcome: 'failed', errorCode: 'unavailable', detail: null };
          }
          const id = bindingId(req.deviceKey, req.capabilityKey);
          const binding = bindings.get(id);
          const nodeId = bindingToNodeId.get(id);
          if (!binding || !nodeId) {
            return { outcome: 'failed', errorCode: 'no_entity', detail: null };
          }
          const snapshot = nodeSnapshots.get(nodeId);
          if (!snapshot?.connected) {
            return { outcome: 'failed', errorCode: 'not_reached', detail: null };
          }
          const ep = snapshot.endpoints.find((e) => e.number === binding.endpointNumber);
          const plan = planMatterAction(req, binding, ep);
          if (!plan.ok) {
            return { outcome: 'failed', errorCode: plan.errorCode, detail: plan.detail ?? null };
          }

          // Each operation goes only before the action's deadline; once one went, a later one that can't is "not
          // confirmed": part of the action may have happened.
          let sentAny = false;
          const late = (): NativeActionResult =>
            sentAny ? { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null } : notSent();

          if (plan.isDoor) {
            // Door commands run under a hard abort deadline (~10 s, or the action's own when sooner), at most once,
            // on an existing session only — past the deadline we abort immediately and answer `not_confirmed`.
            const doorAbort = new AbortController();
            const onStop = () => doorAbort.abort(new AbortedError('Controller stopped.'));
            const onGivenUp = () => doorAbort.abort(new AbortedError('The action was given up.'));
            ctx.signal.addEventListener('abort', onStop, { once: true });
            req.signal.addEventListener('abort', onGivenUp, { once: true });
            const deadline = ctx.setTimeout(
              () => {
                doorAbort.abort(new TimeoutError('Door command deadline exceeded.'));
              },
              Math.min(DOOR_ACTION_DEADLINE_MS, msLeft(req, ctx.now())),
            );
            try {
              for (const op of plan.operations) {
                if (doorAbort.signal.aborted || tooLate(req, ctx.now())) return late();
                sentAny = true;
                await racePromiseWithAbort(
                  session.execute(nodeId, op, { isDoor: true, signal: doorAbort.signal }),
                  doorAbort.signal,
                );
              }
              return { outcome: 'done', errorCode: null, detail: null };
            } catch (err) {
              const classified = classifyActionError(err);
              return {
                outcome: classified.outcome,
                errorCode: classified.errorCode,
                detail: classified.detail,
              };
            } finally {
              deadline.cancel();
              ctx.signal.removeEventListener('abort', onStop);
              req.signal.removeEventListener('abort', onGivenUp);
            }
          }

          // Never resend commands automatically. The action's signal goes with each command, so one still waiting
          // for its session is abandoned unsent when the house service gives up on the action.
          const signal = actionSignal(req, ctx.signal);
          try {
            for (const op of plan.operations) {
              if (tooLate(req, ctx.now())) return late();
              sentAny = true;
              await session.execute(nodeId, op, { signal });
            }
            return { outcome: 'done', errorCode: null, detail: null };
          } catch (err) {
            const classified = classifyActionError(err);
            return {
              outcome: classified.outcome,
              errorCode: classified.errorCode,
              detail: classified.detail,
            };
          }
        },

        async stop(): Promise<void> {
          ctx.signal.removeEventListener('abort', onAbort);
          await stop();
        },
      };
    },
  });
}

export const matter: AnyIntegration = createMatterIntegration(matterJsBackend);
