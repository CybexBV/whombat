// Whombat House native integration for Matter (`id: 'matter'`) as a Matter controller using `@matter/main`
// (matter.js 0.18+ `ServerNode` + `ControllerBehavior` + `ClientNode` API, no BLE or native addons).
import { randomBytes } from 'node:crypto';
import type { HouseCapabilityState, HouseNativeFound, HouseSetupStep } from '@whombat/core';
import {
  type AnyIntegration,
  defineIntegration,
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
  matterJsBackend,
} from './controller.js';
import {
  classifyCommissionError,
  isIpv4Address,
  isLikelyThreadTarget,
  matchesPairingCode,
  parseCommissionableMdns,
  parseMatterPairingCode,
} from './pairing.js';

const MDNS_DISCOVER_WAIT_MS = 3000;
const MDNS_THREAD_PROBE_WAIT_MS = 600;
const COMMISSION_TIMEOUT_MS = 90_000;
const RECONNECT_INITIAL_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;

export const MATTER_TEXT_KEYS = ['matter.pairing_code'] as const;

const PAIRING_CODE_STEP: HouseSetupStep = {
  kind: 'pin',
  stepKey: 'matter.pairing_code',
  length: 64,
};

const MATTER_DEVICE_TYPE_LABELS: Record<number, string> = {
  10: 'Matter lock',
  15: 'Matter button',
  19: 'Matter bridge',
  21: 'Matter contact sensor',
  43: 'Matter fan',
  44: 'Matter air quality sensor',
  66: 'Matter water valve',
  67: 'Matter water leak detector',
  118: 'Matter smoke & CO alarm',
  256: 'Matter light',
  257: 'Matter dimmable light',
  266: 'Matter plug',
  267: 'Matter dimmable plug',
  268: 'Matter light',
  269: 'Matter color light',
  271: 'Matter switch',
  514: 'Matter blind',
  769: 'Matter thermostat',
  770: 'Matter temperature sensor',
  773: 'Matter pressure sensor',
  775: 'Matter humidity sensor',
  262: 'Matter light sensor',
  263: 'Matter occupancy sensor',
};

interface MatterSetupState {
  found: HouseNativeFound | null;
  host: string | null;
}

function preferredAddress(addresses: readonly string[]): string | null {
  const ipv4 = addresses.find(isIpv4Address);
  return ipv4 ?? addresses[0] ?? null;
}

function stableFoundKey(record: ReturnType<typeof parseCommissionableMdns>): string {
  if (record.rotatingId) return `matter:ri:${record.rotatingId}`;
  if (record.vendorId !== null && record.discriminator !== null) {
    return `matter:vp:${record.vendorId}:${record.productId ?? 0}:d:${record.discriminator}`;
  }
  return `matter:mdns:${record.instanceName}`;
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

/**
 * Creates the Matter `IntegrationDefinition` bound to `backend`. Production exports `matter` using
 * `matterJsBackend`; tests pass a recorded-reply backend so no real sockets or devices are touched.
 */
export function createMatterIntegration(backend: MatterControllerBackend): AnyIntegration {
  return defineIntegration<MatterConfig>({
    id: 'matter',
    configVersion: MATTER_CONFIG_VERSION,
    sharing: 'shared',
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
        const model = rec.deviceType !== null ? (MATTER_DEVICE_TYPE_LABELS[rec.deviceType] ?? null) : null;
        byKey.set(key, {
          integration: 'matter',
          key,
          name: (rec.deviceName ?? rec.instanceName).slice(0, 120),
          model,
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

      if (answer.kind !== 'pin') {
        return {
          kind: 'error',
          errorCode: 'wrong_code',
          detail: null,
          step: PAIRING_CODE_STEP,
          state,
        };
      }

      const parsed = parseMatterPairingCode(answer.pin);
      if (!parsed.ok) {
        return {
          kind: 'error',
          errorCode: 'wrong_code',
          detail: parsed.detail,
          step: PAIRING_CODE_STEP,
          state,
        };
      }

      // Probe mDNS to identify matching commissionable devices and Thread border routers so an unreachable
      // Thread device reports `thread_not_reached` instead of a generic failure.
      let matchingRecords: ReturnType<typeof parseCommissionableMdns>[] = [];
      let hasThreadBorderRouter = false;
      try {
        const [commissionable, borderRouters] = await Promise.all([
          ctx.mdns('_matterc._udp', MDNS_DISCOVER_WAIT_MS).catch(() => []),
          ctx.mdns('_meshcop._udp', MDNS_THREAD_PROBE_WAIT_MS).catch(() => []),
        ]);
        hasThreadBorderRouter = borderRouters.length > 0;
        matchingRecords = commissionable
          .map(parseCommissionableMdns)
          .filter((r) => r.commissioningMode > 0 && matchesPairingCode(r, parsed.parsed));
      } catch {
        // Discovery probe is advisory; commissioning itself handles missing mDNS.
      }

      const directHost = state.host ?? state.found?.host ?? null;
      const directPort = state.host ? null : (state.found?.port ?? null);

      const candidateAddresses: string[] = [];
      if (directHost) candidateAddresses.push(directHost);
      for (const rec of matchingRecords) {
        candidateAddresses.push(...rec.addresses);
      }

      const likelyThread = isLikelyThreadTarget({
        addresses: candidateAddresses,
        hasThreadBorderRouter,
      });
      const foundCandidate = Boolean(directHost) || matchingRecords.length > 0;

      const controllerId = `ctrl-${randomBytes(6).toString('hex')}`;
      try {
        const outcome = await backend.commission(ctx, {
          controllerId,
          adminFabricLabel: DEFAULT_FABRIC_LABEL,
          pairing: parsed.parsed,
          directHost,
          directPort,
          timeoutMs: COMMISSION_TIMEOUT_MS,
          signal: ctx.signal,
        });
        return {
          kind: 'done',
          config: outcome.config,
          title: outcome.title,
          uniqueKey: outcome.uniqueKey,
        };
      } catch (err) {
        const classified = classifyCommissionError(err, { likelyThread, foundCandidate });
        ctx.log.warn('Matter commissioning failed', {
          errorCode: classified.errorCode,
          likelyThread,
          foundCandidate,
          detail: classified.detail,
        });
        return {
          kind: 'error',
          errorCode: classified.errorCode,
          detail: classified.detail,
          step: PAIRING_CODE_STEP,
          state,
        };
      }
    },

    async start(ctx, config, events): Promise<IntegrationInstance> {
      let stopped = false;
      let lastHealth: boolean | null = null;
      let lastDeviceSig = '';

      const nodeSnapshots = new Map<string, MatterNodeSnapshot>();
      let currentDevices: NativeDevice[] = [];
      const bindings = new Map<string, MappedCapabilityBinding>();
      const states = new Map<string, HouseCapabilityState>();
      const bindingToNodeId = new Map<string, string>();
      const reconnectTimers = new Map<string, { timer: { cancel(): void }; delayMs: number }>();

      let session: Awaited<ReturnType<MatterControllerBackend['start']>> | null = null;

      const cancelReconnect = (nodeId: string): void => {
        const entry = reconnectTimers.get(nodeId);
        if (entry) {
          entry.timer.cancel();
          reconnectTimers.delete(nodeId);
        }
      };

      const scheduleReconnect = (nodeId: string): void => {
        if (stopped || ctx.signal.aborted || reconnectTimers.has(nodeId)) return;
        const scheduleAttempt = (delayMs: number): void => {
          if (stopped || ctx.signal.aborted) return;
          const timer = ctx.setTimeout(() => {
            reconnectTimers.delete(nodeId);
            if (stopped || ctx.signal.aborted) return;
            const current = nodeSnapshots.get(nodeId);
            if (current?.connected) return;
            void session
              ?.reconnect(nodeId)
              .catch((err) => {
                ctx.log.warn('Matter peer resubscribe attempt failed', {
                  nodeId,
                  error: err instanceof Error ? err.message : String(err),
                });
              })
              .finally(() => {
                if (!stopped && !ctx.signal.aborted && !nodeSnapshots.get(nodeId)?.connected) {
                  scheduleAttempt(Math.min(RECONNECT_MAX_MS, delayMs * 2));
                }
              });
          }, delayMs);
          reconnectTimers.set(nodeId, { timer, delayMs });
        };
        scheduleAttempt(RECONNECT_INITIAL_MS);
      };

      const updateHealth = (): void => {
        if (stopped) return;
        const anyConnected = [...nodeSnapshots.values()].some((n) => n.connected);
        if (lastHealth !== anyConnected) {
          lastHealth = anyConnected;
          events.health(anyConnected);
        }
      };

      const rebuildFromSnapshots = (emitChanges: boolean): void => {
        if (stopped) return;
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

        // Prune removed capability states.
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
          if (stopped) return;
          nodeSnapshots.set(snapshot.nodeId, snapshot);
          if (snapshot.connected) cancelReconnect(snapshot.nodeId);
          else scheduleReconnect(snapshot.nodeId);
          rebuildFromSnapshots(true);
        },

        onConnectionChange(nodeId: string, connected: boolean): void {
          if (stopped) return;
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
          timestampMs: number;
        }): void {
          if (stopped || ev.cluster !== 'switch') return;
          for (const [id, binding] of bindings) {
            if (
              bindingToNodeId.get(id) === ev.nodeId &&
              binding.endpointNumber === ev.endpointNumber &&
              binding.driver.type === 'button'
            ) {
              const kind = mapSwitchEvent(ev.eventName, ev.payload, binding.driver);
              if (!kind) continue;
              const at = ev.timestampMs || ctx.now();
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
      };

      session = await backend.start(ctx, config, callbacks);

      for (const snap of session.snapshots()) {
        nodeSnapshots.set(snap.nodeId, snap);
        if (!snap.connected) scheduleReconnect(snap.nodeId);
      }
      if (nodeSnapshots.size === 0) {
        nodeSnapshots.set(config.peerNodeId, {
          nodeId: config.peerNodeId,
          connected: false,
          endpoints: [],
        });
        scheduleReconnect(config.peerNodeId);
      }
      rebuildFromSnapshots(true);

      const stop = async (): Promise<void> => {
        if (stopped) return;
        stopped = true;
        for (const id of [...reconnectTimers.keys()]) cancelReconnect(id);
        const s = session;
        session = null;
        if (s) {
          await s.close().catch((err) => {
            ctx.log.warn('Error closing Matter controller session', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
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

        async act(req: NativeActionRequest): Promise<NativeActionResult> {
          if (stopped || !session) {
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

          // Never resend commands automatically (especially door/lock commands).
          try {
            for (const op of plan.operations) {
              await session.execute(nodeId, op);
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
