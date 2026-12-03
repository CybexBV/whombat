// Running KNX integration instance: listens on the bus, runs paced GroupValue_Read requests at start
// (and after reconnect) for unknown status addresses, tracks live state, and executes actions cleanly.
import type { HouseCapabilityState } from '@whombat/core';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import { KnxBusClient } from './client.js';
import {
  applyTelegramToCapability,
  type KnxCapabilityConfig,
  planKnxAction,
  readableAddressesOf,
  toNativeDevices,
} from './mapping.js';
import { ApciType, type KnxCemiTelegram } from './protocol.js';
import type { KnxConfig } from './setup.js';
import type { KnxTransportFactory } from './transport.js';

/** Delay between startup GroupValue_Read requests (~10 telegrams/sec, well under TP1 bus capacity). */
export const KNX_STARTUP_READ_PACE_MS = 100;

interface CapTarget {
  deviceKey: string;
  cap: KnxCapabilityConfig;
}

function collectListeningAddresses(cap: KnxCapabilityConfig): string[] {
  const a = cap.addresses;
  const out = new Set<string>();
  const add = (ga: string | undefined) => {
    if (ga) out.add(ga);
  };
  if (cap.kind === 'light') {
    add((a.switchStatusGa ?? a.switchGa)?.ga);
    add((a.brightnessStatusGa ?? a.brightnessGa)?.ga);
    add((a.colorTempStatusGa ?? a.colorTempGa)?.ga);
    add((a.rgbStatusGa ?? a.rgbGa)?.ga);
  } else if (cap.kind === 'switch') {
    add((a.switchStatusGa ?? a.switchGa)?.ga);
  } else if (cap.kind === 'cover') {
    const pos = a.positionStatusGa ?? a.positionGa;
    add(pos?.ga);
    add((a.tiltStatusGa ?? a.tiltGa)?.ga);
    if (!pos) {
      add(a.moveGa?.ga);
      add(a.stopGa?.ga);
    }
  } else if (cap.kind === 'climate') {
    add(a.temperatureGa?.ga);
    add((a.setpointStatusGa ?? a.setpointGa)?.ga);
    add((a.modeStatusGa ?? a.modeGa)?.ga);
  } else if (
    cap.kind === 'sensor' ||
    cap.kind === 'binary' ||
    cap.kind === 'energy' ||
    cap.kind === 'button'
  ) {
    add(a.valueGa?.ga);
  }
  return [...out];
}

export async function startKnxInstance(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  config: KnxConfig,
  events: InstanceEvents,
): Promise<IntegrationInstance> {
  const nativeDevices: NativeDevice[] = toNativeDevices(config.devices);
  const capByPair = new Map<string, KnxCapabilityConfig>();
  const targetsByGa = new Map<string, CapTarget[]>();
  const states = new Map<string, HouseCapabilityState>();
  const knownGas = new Set<string>();
  const readableGas = readableAddressesOf(config.devices);

  for (const dev of config.devices) {
    for (const cap of dev.capabilities) {
      const pairKey = `${dev.key}\0${cap.key}`;
      capByPair.set(pairKey, cap);
      for (const ga of collectListeningAddresses(cap)) {
        const list = targetsByGa.get(ga);
        if (list) list.push({ deviceKey: dev.key, cap });
        else targetsByGa.set(ga, [{ deviceKey: dev.key, cap }]);
      }
    }
  }

  let stopped = false;
  let readQueueTimer: { cancel(): void } | null = null;
  let readQueueIndex = 0;

  const cancelReadQueue = () => {
    if (readQueueTimer) {
      readQueueTimer.cancel();
      readQueueTimer = null;
    }
  };

  const markStatesStale = () => {
    for (const [pairKey, st] of states) {
      if (st.stale) continue;
      const next: HouseCapabilityState = { ...st, stale: true };
      states.set(pairKey, next);
      const sep = pairKey.indexOf('\0');
      if (sep > 0) {
        events.state(pairKey.slice(0, sep), pairKey.slice(sep + 1), next);
      }
    }
  };

  const clearStatesStale = () => {
    for (const [pairKey, st] of states) {
      if (!st.stale) continue;
      const next: HouseCapabilityState = { ...st, stale: false };
      states.set(pairKey, next);
      const sep = pairKey.indexOf('\0');
      if (sep > 0) {
        events.state(pairKey.slice(0, sep), pairKey.slice(sep + 1), next);
      }
    }
  };

  const handleTelegram = (telegram: KnxCemiTelegram) => {
    if (stopped) return;
    if (telegram.apci !== ApciType.GROUP_VALUE_WRITE && telegram.apci !== ApciType.GROUP_VALUE_RESPONSE) {
      return;
    }
    const ga = telegram.destinationAddress;
    knownGas.add(ga);
    const targets = targetsByGa.get(ga);
    if (!targets) return;

    const nowMs = ctx.now();
    const timestampIso = new Date(nowMs).toISOString();

    for (const { deviceKey, cap } of targets) {
      const pairKey = `${deviceKey}\0${cap.key}`;
      const prev = states.get(pairKey) ?? null;
      const applied = applyTelegramToCapability(cap, prev, telegram, timestampIso);
      if (!applied) continue;
      states.set(pairKey, applied.state);
      events.state(deviceKey, cap.key, applied.state);
      if (applied.pressed) {
        events.event?.(deviceKey, cap.key, { kind: 'pressed', at: nowMs });
      }
    }
  };

  const scheduleNextRead = () => {
    if (stopped || !client.isConnected() || readQueueTimer) return;
    while (readQueueIndex < readableGas.length && knownGas.has(readableGas[readQueueIndex] as string)) {
      readQueueIndex++;
    }
    if (readQueueIndex >= readableGas.length) return;

    readQueueTimer = ctx.setTimeout(() => {
      readQueueTimer = null;
      if (stopped || !client.isConnected()) return;
      while (readQueueIndex < readableGas.length && knownGas.has(readableGas[readQueueIndex] as string)) {
        readQueueIndex++;
      }
      if (readQueueIndex >= readableGas.length) return;
      const ga = readableGas[readQueueIndex] as string;
      readQueueIndex++;
      void client
        .sendGroupTelegram({
          destinationAddress: ga,
          apci: ApciType.GROUP_VALUE_READ,
          retry: false,
          expectConfirm: false,
        })
        .finally(() => {
          scheduleNextRead();
        });
    }, KNX_STARTUP_READ_PACE_MS);
  };

  const client = new KnxBusClient(ctx, transport, {
    mode: config.mode,
    host: config.host,
    port: config.port,
    multicastAddress: config.multicastAddress,
    ...(config.individualAddress && config.individualAddress !== '0.0.0'
      ? { sourceAddress: config.individualAddress }
      : {}),
    onTelegram: handleTelegram,
    onHealth(connected) {
      if (stopped) return;
      if (connected) {
        clearStatesStale();
        events.health(true);
        // Query any status/sensor addresses whose state is still unknown, paced one at a time.
        cancelReadQueue();
        readQueueIndex = 0;
        scheduleNextRead();
      } else {
        cancelReadQueue();
        knownGas.clear();
        markStatesStale();
        events.health(false);
      }
    },
  });

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    cancelReadQueue();
    await client.stop();
  };

  events.devices(nativeDevices);
  await client.start();

  return {
    devices: () => nativeDevices,
    stateOf(deviceKey, capabilityKey) {
      return states.get(`${deviceKey}\0${capabilityKey}`) ?? null;
    },
    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped || !client.isConnected()) {
        return { outcome: 'failed', errorCode: 'not_reached', detail: null };
      }
      const pairKey = `${req.deviceKey}\0${req.capabilityKey}`;
      const cap = capByPair.get(pairKey);
      if (!cap) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }

      const plan = planKnxAction(cap, states.get(pairKey) ?? null, req.action);
      if (!plan.ok) {
        return { outcome: 'failed', errorCode: plan.errorCode, detail: null };
      }

      for (const write of plan.writes) {
        const res = await client.sendGroupTelegram({
          destinationAddress: write.ga,
          apci: ApciType.GROUP_VALUE_WRITE,
          shortData: write.shortData,
          payload: write.payload,
          retry: !plan.isDoor,
          expectConfirm: true,
        });
        if (res.outcome === 'not_confirmed') {
          return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: res.detail };
        }
        if (res.outcome === 'failed') {
          return { outcome: 'failed', errorCode: res.reason, detail: res.detail };
        }
      }

      return { outcome: 'done', errorCode: null, detail: null };
    },
    stop,
  };
}
