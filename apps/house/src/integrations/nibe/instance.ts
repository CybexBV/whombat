// Running Nibe heat pump integration instances for NibeGW (UDP push + active poll) and Modbus TCP (paced poll).
import type { HouseCapabilityState } from '@whombat/core';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import { buildNibeDevice, rawToCapabilityState, validateSettingWrite } from './mapping.js';
import { ModbusError, ModbusTcpClient, type TcpConnector } from './modbus.js';
import {
  type HostResolver,
  type NibeDataEntry,
  NibeGwClient,
  NibeGwError,
  type UdpSocketFactory,
} from './nibegw.js';
import {
  MODBUS_DEFAULT_TIMEOUT_MS,
  NIBEGW_DEFAULT_REQUEST_GAP_MS,
  NIBEGW_DEFAULT_REQUEST_TIMEOUT_MS,
  type NibeConfig,
  type NibeGwConfig,
  type NibeModbusTcpConfig,
  type NibeRegister,
  registerKey,
} from './schema.js';
import {
  decodeModbusWords,
  decodeNibeGwRaw32,
  decodeRawUnsigned32,
  encodeModbusWords,
  wordsForSize,
} from './value.js';

export interface NibeRuntimeDeps {
  udpSocketFactory?: UdpSocketFactory;
  tcpConnector?: TcpConnector;
  resolveHost?: HostResolver;
  requestTimeoutMs?: number;
  requestGapMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Consecutive Modbus TCP read timeouts or transport failures before dropping the socket and health. */
  maxConsecutiveFailures?: number;
}

const DEFAULT_RECONNECT_BASE_MS = 2_000;
const DEFAULT_RECONNECT_MAX_MS = 30_000;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

interface CancellableSleeper {
  sleep(ms: number): Promise<boolean>;
  cancelAll(): void;
}

function createSleeper(ctx: Pick<IntegrationContext, 'setTimeout'>): CancellableSleeper {
  const waiters = new Set<{ cancel(): void }>();
  let cancelled = false;
  return {
    sleep(ms) {
      if (cancelled) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const entry = {
          cancel() {
            timer.cancel();
            waiters.delete(entry);
            resolve(false);
          },
        };
        const timer = ctx.setTimeout(() => {
          waiters.delete(entry);
          resolve(!cancelled);
        }, ms);
        waiters.add(entry);
      });
    },
    cancelAll() {
      cancelled = true;
      for (const w of [...waiters]) w.cancel();
    },
  };
}

function withStale(state: HouseCapabilityState, stale: boolean): HouseCapabilityState {
  return state.stale === stale ? state : { ...state, stale };
}

function modbusExceptionActionCode(
  code: number | null,
): 'out_of_range' | 'no_entity' | 'unsupported' | 'refused' {
  if (code === 3) return 'out_of_range';
  if (code === 2) return 'no_entity';
  if (code === 1) return 'unsupported';
  return 'refused';
}

/** Starts a live NibeGW UDP instance (F-series heat pumps). */
async function startNibeGwInstance(
  ctx: IntegrationContext,
  config: NibeGwConfig,
  events: InstanceEvents,
  deps: NibeRuntimeDeps,
): Promise<IntegrationInstance> {
  let device: NativeDevice = buildNibeDevice(config);
  const regByKey = new Map<string, NibeRegister>();
  const regById = new Map<number, NibeRegister>();
  for (const reg of config.registers) {
    regByKey.set(registerKey('nibegw', reg), reg);
    regById.set(reg.id, reg);
  }

  const states = new Map<string, HouseCapabilityState>();
  const pushedIds = new Set<number>();
  const startedAt = ctx.now();
  let answering = false;
  let hasReportedHealth = false;
  let lastFrameAt = 0;
  let stopped = false;
  let polling = false;

  const requestTimeoutMs = deps.requestTimeoutMs ?? NIBEGW_DEFAULT_REQUEST_TIMEOUT_MS;
  const requestGapMs = deps.requestGapMs ?? NIBEGW_DEFAULT_REQUEST_GAP_MS;
  const sleeper = createSleeper(ctx);

  const setHealth = (next: boolean) => {
    if (stopped) return;
    if (hasReportedHealth && answering === next) return;
    hasReportedHealth = true;
    answering = next;
    events.health(next);
  };

  const applyDecodedRaw = (reg: NibeRegister, raw: number) => {
    if (stopped) return;
    const key = registerKey('nibegw', reg);
    const state = rawToCapabilityState(reg, raw, ctx.now(), false);
    states.set(key, state);
    events.state(config.deviceKey, key, state);
  };

  const handleDataEntries = (entries: readonly NibeDataEntry[]) => {
    if (stopped) return;
    const byId = new Map<number, number>();
    for (const e of entries) {
      byId.set(e.id, e.raw16);
    }

    for (const e of entries) {
      const reg = regById.get(e.id);
      if (!reg) continue;
      if (reg.size === 's32' || reg.size === 'u32') {
        const nextWord = byId.get(reg.id + 1);
        // Only apply a 32-bit register from 0x68 when both consecutive words arrived; otherwise let 0x69 read all 4 bytes.
        if (nextWord === undefined) continue;
        pushedIds.add(reg.id);
        const combined = config.wordSwap
          ? (((e.raw16 & 0xffff) << 16) | (nextWord & 0xffff)) >>> 0
          : (((nextWord & 0xffff) << 16) | (e.raw16 & 0xffff)) >>> 0;
        applyDecodedRaw(reg, decodeRawUnsigned32(combined, reg.size));
      } else {
        pushedIds.add(reg.id);
        applyDecodedRaw(reg, decodeRawUnsigned32(e.raw16, reg.size));
      }
    }
  };

  const client = await NibeGwClient.open({
    host: config.host,
    listenPort: config.listenPort,
    readPort: config.readPort,
    writePort: config.writePort,
    ctx,
    socketFactory: deps.udpSocketFactory,
    resolveHost: deps.resolveHost,
    onValidFrame: () => {
      lastFrameAt = ctx.now();
      setHealth(true);
    },
    onData: handleDataEntries,
    onProductInfo: ({ model }) => {
      if (stopped || !model || device.model) return;
      device = { ...device, model };
      events.devices([device]);
    },
  });

  events.devices([device]);

  // Poll registers that aren't part of the heat pump's 0x68 push log, spaced gently over RS-485.
  const pollUnpushed = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const toPoll = config.registers.filter((r) => !pushedIds.has(r.id));
      for (let i = 0; i < toPoll.length; i++) {
        if (stopped) break;
        const reg = toPoll[i];
        if (!reg) continue;
        try {
          const raw32 = await client.readRegister(reg.id, requestTimeoutMs);
          if (stopped) break;
          applyDecodedRaw(reg, decodeNibeGwRaw32(raw32, reg.size, config.wordSwap));
        } catch (err) {
          if (stopped) break;
          ctx.log.warn('NibeGW register read failed', {
            register: reg.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        if (i + 1 < toPoll.length && !stopped) {
          const ok = await sleeper.sleep(requestGapMs);
          if (!ok) break;
        }
      }
    } finally {
      polling = false;
    }
  };

  const healthCheckIntervalMs = Math.max(1_000, Math.min(10_000, Math.floor(config.staleAfterMs / 3)));
  const healthTimer = ctx.setInterval(() => {
    if (stopped) return;
    if (answering && ctx.now() - lastFrameAt >= config.staleAfterMs) {
      setHealth(false);
    } else if (!hasReportedHealth && ctx.now() - startedAt >= config.staleAfterMs) {
      setHealth(false);
    }
  }, healthCheckIntervalMs);

  const pollTimer = ctx.setInterval(() => {
    void pollUnpushed();
  }, config.pollIntervalMs);

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    healthTimer.cancel();
    pollTimer.cancel();
    sleeper.cancelAll();
    await client.close();
  };

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  return {
    devices: () => [device],
    stateOf(deviceKey, capabilityKey) {
      if (deviceKey !== config.deviceKey) return null;
      const st = states.get(capabilityKey);
      return st ? withStale(st, !answering) : null;
    },
    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped) {
        return { outcome: 'failed', errorCode: 'unavailable', detail: null };
      }
      if (req.deviceKey !== config.deviceKey) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const reg = regByKey.get(req.capabilityKey);
      if (!reg) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const checked = validateSettingWrite(reg, req.action);
      if (!checked.ok) {
        return { outcome: 'failed', errorCode: checked.errorCode, detail: null };
      }
      if (!answering) {
        return { outcome: 'failed', errorCode: 'not_answering', detail: null };
      }

      try {
        const reply = await client.writeRegister(reg.id, checked.raw, reg.size, requestTimeoutMs);
        if (!reply.accepted) {
          return { outcome: 'failed', errorCode: 'refused', detail: null };
        }
        const updated = rawToCapabilityState(reg, checked.raw, ctx.now(), false);
        states.set(req.capabilityKey, updated);
        events.state(config.deviceKey, req.capabilityKey, updated);
        return { outcome: 'done', errorCode: null, detail: null };
      } catch (err) {
        if (err instanceof NibeGwError && err.reason === 'timeout') {
          return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null };
        }
        return {
          outcome: 'failed',
          errorCode: 'not_reached',
          detail: err instanceof NibeGwError && err.reason === 'send_failed' ? err.message || null : null,
        };
      }
    },
    stop,
  };
}

/** Starts a live Modbus TCP instance (S-series heat pumps and SMO S40). */
async function startModbusTcpInstance(
  ctx: IntegrationContext,
  config: NibeModbusTcpConfig,
  events: InstanceEvents,
  deps: NibeRuntimeDeps,
): Promise<IntegrationInstance> {
  const device: NativeDevice = buildNibeDevice(config);
  const regByKey = new Map<string, NibeRegister>();
  for (const reg of config.registers) {
    regByKey.set(registerKey('modbus_tcp', reg), reg);
  }

  const states = new Map<string, HouseCapabilityState>();
  const sleeper = createSleeper(ctx);
  const requestTimeoutMs = deps.requestTimeoutMs ?? MODBUS_DEFAULT_TIMEOUT_MS;
  const reconnectBaseMs = deps.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = deps.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const maxConsecutiveFailures = Math.max(1, deps.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES);

  let client: ModbusTcpClient | null = null;
  let answering = false;
  let hasReportedHealth = false;
  let stopped = false;
  let backoffMs = reconnectBaseMs;
  let consecutiveFailures = 0;

  const setHealth = (next: boolean) => {
    if (stopped) return;
    if (hasReportedHealth && answering === next) return;
    hasReportedHealth = true;
    answering = next;
    events.health(next);
  };

  const closeClient = () => {
    if (client) {
      client.close();
      client = null;
    }
  };

  const dropConnection = () => {
    closeClient();
    setHealth(false);
  };

  const connectOnce = async (): Promise<ModbusTcpClient | null> => {
    if (stopped) return null;
    if (client && !client.isClosed) return client;
    try {
      const opened = await ModbusTcpClient.connect({
        host: config.host,
        port: config.port,
        unitId: config.unitId,
        timeoutMs: requestTimeoutMs,
        connectTimeoutMs: requestTimeoutMs,
        ctx,
        connector: deps.tcpConnector,
      });
      if (stopped) {
        opened.close();
        return null;
      }
      client = opened;
      return opened;
    } catch (err) {
      if (!stopped) {
        ctx.log.warn('Nibe Modbus TCP connect failed', {
          host: config.host,
          port: config.port,
          error: err instanceof Error ? err.message : String(err),
        });
        setHealth(false);
      }
      return null;
    }
  };

  const readOneRegister = async (
    conn: ModbusTcpClient,
    reg: NibeRegister,
  ): Promise<'ok' | 'exception' | 'timeout' | 'closed'> => {
    const key = registerKey('modbus_tcp', reg);
    try {
      let raw: number;
      if (reg.registerType === 'coil' || reg.registerType === 'discrete') {
        const bits = await conn.read(reg.registerType, reg.id, 1);
        raw = bits[0] ? 1 : 0;
      } else {
        const words = await conn.read(reg.registerType, reg.id, wordsForSize(reg.size));
        raw = decodeModbusWords(words, reg.size, config.readWordOrder);
      }
      if (stopped) return 'ok';
      const state = rawToCapabilityState(reg, raw, ctx.now(), false);
      states.set(key, state);
      events.state(config.deviceKey, key, state);
      return 'ok';
    } catch (err) {
      if (stopped) return 'closed';
      if (err instanceof ModbusError && err.reason === 'exception') {
        // One unsupported or invalid register proves the pump is reachable; keep polling the rest.
        ctx.log.warn('Nibe Modbus register exception', {
          register: reg.id,
          table: reg.registerType,
          code: err.code,
        });
        const unavailable: HouseCapabilityState = {
          available: false,
          stale: false,
          lastChanged: new Date(ctx.now()).toISOString(),
          value: null,
        };
        states.set(key, unavailable);
        events.state(config.deviceKey, key, unavailable);
        return 'exception';
      }
      if (err instanceof ModbusError && err.reason === 'timeout') {
        ctx.log.warn('Nibe Modbus TCP register read timed out', {
          register: reg.id,
          table: reg.registerType,
        });
        return 'timeout';
      }
      ctx.log.warn('Nibe Modbus TCP poll failed', {
        register: reg.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return 'closed';
    }
  };

  const runPollLoop = async () => {
    while (!stopped) {
      const conn = await connectOnce();
      if (stopped) break;
      if (!conn) {
        const wait = backoffMs;
        backoffMs = Math.min(reconnectMaxMs, backoffMs * 2);
        const keepGoing = await sleeper.sleep(wait);
        if (!keepGoing) break;
        continue;
      }

      let dropped = false;
      let reconnectImmediately = false;

      for (let i = 0; i < config.registers.length; i++) {
        if (stopped) break;
        const reg = config.registers[i];
        if (!reg) continue;
        const res = await readOneRegister(conn, reg);
        if (stopped) break;

        if (res === 'ok' || res === 'exception') {
          consecutiveFailures = 0;
          setHealth(true);
          backoffMs = reconnectBaseMs;
        } else if (res === 'timeout') {
          consecutiveFailures++;
          if (consecutiveFailures >= maxConsecutiveFailures) {
            dropped = true;
            break;
          }
        } else {
          // Socket closed/broken: close our handle and reconnect (without flapping health unless connect fails or threshold hits).
          closeClient();
          consecutiveFailures++;
          if (consecutiveFailures >= maxConsecutiveFailures) {
            dropped = true;
          } else {
            reconnectImmediately = true;
          }
          break;
        }

        if (i + 1 < config.registers.length) {
          const keepGoing = await sleeper.sleep(config.registerDelayMs);
          if (!keepGoing) break;
        }
      }

      if (stopped) break;
      if (dropped) {
        dropConnection();
        const wait = backoffMs;
        backoffMs = Math.min(reconnectMaxMs, backoffMs * 2);
        const keepGoing = await sleeper.sleep(wait);
        if (!keepGoing) break;
        continue;
      }
      if (reconnectImmediately) {
        continue;
      }

      const keepGoing = await sleeper.sleep(config.pollIntervalMs);
      if (!keepGoing) break;
    }
  };

  events.devices([device]);
  void runPollLoop();

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    sleeper.cancelAll();
    closeClient();
  };

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  return {
    devices: () => [device],
    stateOf(deviceKey, capabilityKey) {
      if (deviceKey !== config.deviceKey) return null;
      const st = states.get(capabilityKey);
      return st ? withStale(st, !answering) : null;
    },
    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped) {
        return { outcome: 'failed', errorCode: 'unavailable', detail: null };
      }
      if (req.deviceKey !== config.deviceKey) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const reg = regByKey.get(req.capabilityKey);
      if (!reg) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const checked = validateSettingWrite(reg, req.action);
      if (!checked.ok) {
        return { outcome: 'failed', errorCode: checked.errorCode, detail: null };
      }

      if (!answering) {
        return { outcome: 'failed', errorCode: 'not_answering', detail: null };
      }

      const activeClient = client && !client.isClosed ? client : await connectOnce();
      if (!activeClient || activeClient.isClosed) {
        return { outcome: 'failed', errorCode: 'not_answering', detail: null };
      }

      try {
        if (reg.registerType === 'coil') {
          await activeClient.writeSingleCoil(reg.id, checked.raw !== 0);
        } else if (reg.registerType === 'holding') {
          const words = encodeModbusWords(checked.raw, reg.size, config.writeWordOrder);
          if (words.length === 1) {
            await activeClient.writeSingleRegister(reg.id, words[0] ?? 0);
          } else {
            await activeClient.writeMultipleRegisters(reg.id, words);
          }
        } else {
          return { outcome: 'failed', errorCode: 'read_only', detail: null };
        }

        const updated = rawToCapabilityState(reg, checked.raw, ctx.now(), false);
        states.set(req.capabilityKey, updated);
        events.state(config.deviceKey, req.capabilityKey, updated);
        return { outcome: 'done', errorCode: null, detail: null };
      } catch (err) {
        if (err instanceof ModbusError) {
          if (err.reason === 'exception') {
            return {
              outcome: 'failed',
              errorCode: modbusExceptionActionCode(err.code),
              detail: err.message || null,
            };
          }
          if (err.reason === 'timeout' || err.reason === 'closed') {
            dropConnection();
            return {
              outcome: 'not_confirmed',
              errorCode: 'not_confirmed',
              detail: null,
            };
          }
          return {
            outcome: 'failed',
            errorCode: 'not_reached',
            detail: err.reason === 'unreachable' ? err.message || null : null,
          };
        }
        return {
          outcome: 'failed',
          errorCode: 'failed',
          detail: null,
        };
      }
    },
    stop,
  };
}

/** Starts either a NibeGW or Modbus TCP integration instance based on sealed config. */
export async function startNibeInstance(
  ctx: IntegrationContext,
  config: NibeConfig,
  events: InstanceEvents,
  deps: NibeRuntimeDeps = {},
): Promise<IntegrationInstance> {
  if (config.transport === 'nibegw') {
    return startNibeGwInstance(ctx, config, events, deps);
  }
  return startModbusTcpInstance(ctx, config, events, deps);
}
