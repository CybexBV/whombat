// Running KNX integration instance: listens on the bus, runs paced GroupValue_Read requests at start
// (and after reconnect) for unknown status addresses, tracks live state, and executes actions cleanly.

import type { HouseCapabilityState } from '@whombat/core';
import { tooLate } from '../deadline.js';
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
  type KnxClimateShiftState,
  planKnxAction,
  readableAddressesOf,
  statusAddressForWrite,
  toNativeDevices,
} from './mapping.js';
import { ApciType, type KnxCemiTelegram } from './protocol.js';
import { DEFAULT_KNX_CLIENT_ADDRESS, type KnxConfig } from './setup.js';
import type { KnxTransportFactory } from './transport.js';

/** Delay between startup GroupValue_Read requests (~10 telegrams/sec, well under TP1 bus capacity). */
export const KNX_STARTUP_READ_PACE_MS = 100;
/** Grace window after the last routing startup read before marking routing not answering. */
export const KNX_ROUTING_ANSWER_TIMEOUT_MS = 2000;
/** Timeout waiting for a status group address confirmation after sending a multicast routing write. */
export const KNX_ROUTING_CONFIRM_TIMEOUT_MS = 2000;
export const KNX_ROUTING_PROBE_INTERVAL_MS = 30_000;

interface CapTarget {
  deviceKey: string;
  cap: KnxCapabilityConfig;
}

interface RoutingConfirmWaiter {
  ga: string;
  timer: { cancel(): void };
  resolve(confirmed: boolean): void;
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
    add((a.rgbwStatusGa ?? a.rgbwGa)?.ga);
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
    add((a.setpointShiftStatusGa ?? a.setpointShiftGa)?.ga);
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
  const climateShifts = new Map<string, KnxClimateShiftState>();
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
  let reportedHealth: boolean | null = null;
  let readQueueTimer: { cancel(): void } | null = null;
  let readQueueIndex = 0;

  // Routing liveness: multicast sockets bind even when no KNX router answers, so track remote bus replies.
  let sawRemoteBusTraffic = false;
  let routingAnswering = true;
  let routingSilenceTimer: { cancel(): void } | null = null;
  let routingProbeTimer: { cancel(): void } | null = null;
  let routingProbeIndex = 0;
  const routingConfirmWaiters = new Set<RoutingConfirmWaiter>();

  const emitHealth = (healthy: boolean) => {
    if (stopped || reportedHealth === healthy) return;
    reportedHealth = healthy;
    events.health(healthy);
  };

  const cancelReadQueue = () => {
    if (readQueueTimer) {
      readQueueTimer.cancel();
      readQueueTimer = null;
    }
  };

  const cancelRoutingTimers = () => {
    if (routingSilenceTimer) {
      routingSilenceTimer.cancel();
      routingSilenceTimer = null;
    }
    if (routingProbeTimer) {
      routingProbeTimer.cancel();
      routingProbeTimer = null;
    }
    routingProbeIndex = 0;
  };

  const cancelConfirmWaiters = () => {
    for (const w of [...routingConfirmWaiters]) {
      routingConfirmWaiters.delete(w);
      w.timer.cancel();
      w.resolve(false);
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

  const startRoutingSilenceCheck = () => {
    if (stopped || config.mode !== 'routing' || readableGas.length === 0 || sawRemoteBusTraffic) return;
    if (routingSilenceTimer) return;
    routingSilenceTimer = ctx.setTimeout(() => {
      routingSilenceTimer = null;
      if (stopped || !client.isConnected() || sawRemoteBusTraffic) return;
      routingAnswering = false;
      markStatesStale();
      emitHealth(false);
      // Periodically rotate probe reads through every readable status address so health recovers even if
      // the first group address does not answer GroupValue_Read.
      if (!routingProbeTimer) {
        routingProbeTimer = ctx.setInterval(() => {
          if (stopped || !client.isConnected() || sawRemoteBusTraffic || readableGas.length === 0) return;
          const probeGa = readableGas[routingProbeIndex % readableGas.length] as string;
          routingProbeIndex = (routingProbeIndex + 1) % readableGas.length;
          void client.sendGroupTelegram({
            destinationAddress: probeGa,
            apci: ApciType.GROUP_VALUE_READ,
            retry: false,
            expectConfirm: false,
          });
        }, KNX_ROUTING_PROBE_INTERVAL_MS);
      }
    }, KNX_ROUTING_ANSWER_TIMEOUT_MS);
  };

  const waitForRoutingStatusConfirm = (statusGa: string): { promise: Promise<boolean>; cancel(): void } => {
    let waiter: RoutingConfirmWaiter | null = null;
    const promise = new Promise<boolean>((resolve) => {
      const finish = (confirmed: boolean) => {
        if (!waiter || !routingConfirmWaiters.has(waiter)) return;
        routingConfirmWaiters.delete(waiter);
        waiter.timer.cancel();
        resolve(confirmed);
      };
      const timer = ctx.setTimeout(() => finish(false), KNX_ROUTING_CONFIRM_TIMEOUT_MS);
      waiter = { ga: statusGa, timer, resolve: finish };
      routingConfirmWaiters.add(waiter);
    });
    return {
      promise,
      cancel() {
        if (waiter && routingConfirmWaiters.has(waiter)) {
          routingConfirmWaiters.delete(waiter);
          waiter.timer.cancel();
          waiter.resolve(false);
        }
      },
    };
  };

  const handleTelegram = (telegram: KnxCemiTelegram, fromSelf: boolean) => {
    if (stopped) return;
    if (telegram.apci !== ApciType.GROUP_VALUE_WRITE && telegram.apci !== ApciType.GROUP_VALUE_RESPONSE) {
      return;
    }
    const ga = telegram.destinationAddress;

    if (!fromSelf) {
      sawRemoteBusTraffic = true;
      knownGas.add(ga);
      cancelRoutingTimers();
      if (config.mode === 'routing' && !routingAnswering) {
        routingAnswering = true;
        emitHealth(true);
        // Refresh other capabilities that went stale while routing was silent; each telegram clears its own stale flag.
        cancelReadQueue();
        readQueueIndex = 0;
        scheduleNextRead();
      }
      for (const w of [...routingConfirmWaiters]) {
        if (w.ga === ga) w.resolve(true);
      }
    }

    const targets = targetsByGa.get(ga);
    if (!targets) return;

    const nowMs = ctx.now();
    const timestampIso = new Date(nowMs).toISOString();

    for (const { deviceKey, cap } of targets) {
      const pairKey = `${deviceKey}\0${cap.key}`;
      const prev = states.get(pairKey) ?? null;
      const applied = applyTelegramToCapability(
        cap,
        prev,
        telegram,
        timestampIso,
        climateShifts.get(pairKey) ?? null,
      );
      if (!applied) continue;
      if (applied.climateShift) climateShifts.set(pairKey, applied.climateShift);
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
    if (readQueueIndex >= readableGas.length) {
      startRoutingSilenceCheck();
      return;
    }

    readQueueTimer = ctx.setTimeout(() => {
      readQueueTimer = null;
      if (stopped || !client.isConnected()) return;
      while (readQueueIndex < readableGas.length && knownGas.has(readableGas[readQueueIndex] as string)) {
        readQueueIndex++;
      }
      if (readQueueIndex >= readableGas.length) {
        startRoutingSilenceCheck();
        return;
      }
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
    // Always use Whombat's own clientAddress (default 15.15.250), never the router's individualAddress.
    sourceAddress: config.clientAddress || DEFAULT_KNX_CLIENT_ADDRESS,
    onTelegram: handleTelegram,
    onHealth(connected) {
      if (stopped) return;
      if (connected) {
        sawRemoteBusTraffic = false;
        routingAnswering = true;
        cancelRoutingTimers();
        // Keep stale flags on previously cached states until each capability hears a fresh bus telegram.
        emitHealth(true);
        // Query any status/sensor addresses whose state is still unknown, paced one at a time.
        cancelReadQueue();
        readQueueIndex = 0;
        scheduleNextRead();
      } else {
        cancelReadQueue();
        cancelRoutingTimers();
        cancelConfirmWaiters();
        knownGas.clear();
        markStatesStale();
        emitHealth(false);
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
    cancelRoutingTimers();
    cancelConfirmWaiters();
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
      if (stopped || !client.isConnected() || (config.mode === 'routing' && !routingAnswering)) {
        return { outcome: 'failed', errorCode: 'not_reached', detail: null };
      }
      const pairKey = `${req.deviceKey}\0${req.capabilityKey}`;
      const cap = capByPair.get(pairKey);
      if (!cap) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }

      const plan = planKnxAction(
        cap,
        states.get(pairKey) ?? null,
        req.action,
        climateShifts.get(pairKey) ?? null,
      );
      if (!plan.ok) {
        return { outcome: 'failed', errorCode: plan.errorCode, detail: null };
      }

      // Once one telegram of the action went out, a later one that can't is "not confirmed": part of it happened.
      let sentAny = false;
      const failed = (reason: 'not_reached' | 'refused', detail: string | null): NativeActionResult =>
        sentAny
          ? { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail }
          : { outcome: 'failed', errorCode: reason, detail };

      if (config.mode === 'routing') {
        let allConfirmed = true;
        for (const write of plan.writes) {
          // Checked before each telegram: the wait for the previous one's status may have taken the action past it.
          if (tooLate(req, ctx.now())) return failed('not_reached', null);
          const confirmGa = statusAddressForWrite(cap, write.ga);
          const waiter = confirmGa ? waitForRoutingStatusConfirm(confirmGa) : null;
          const res = await client.sendGroupTelegram({
            destinationAddress: write.ga,
            apci: ApciType.GROUP_VALUE_WRITE,
            shortData: write.shortData,
            payload: write.payload,
            retry: false,
            expectConfirm: false,
            deadline: req,
          });
          if (res.outcome === 'failed') {
            waiter?.cancel();
            return failed(res.reason, res.detail);
          }
          sentAny = true;
          if (!waiter) {
            allConfirmed = false;
          } else {
            const confirmed = await waiter.promise;
            if (!confirmed) allConfirmed = false;
          }
        }
        return allConfirmed
          ? { outcome: 'done', errorCode: null, detail: null }
          : { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null };
      }

      for (const write of plan.writes) {
        // The tunnel sends one telegram at a time; the client drops this one unsent if the action's deadline passes
        // while it waits for its turn.
        const res = await client.sendGroupTelegram({
          destinationAddress: write.ga,
          apci: ApciType.GROUP_VALUE_WRITE,
          shortData: write.shortData,
          payload: write.payload,
          retry: !plan.isDoor,
          expectConfirm: true,
          deadline: req,
        });
        if (res.outcome === 'not_confirmed') {
          return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: res.detail };
        }
        if (res.outcome === 'failed') {
          return failed(res.reason, res.detail);
        }
        sentAny = true;
      }

      return { outcome: 'done', errorCode: null, detail: null };
    },
    stop,
  };
}
