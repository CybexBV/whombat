// Z-Wave JS Driver construction over TCP only (no native serialport at run time), offline-only configuration
// (statistics off, no online device-config updates, logs disabled), and controller probe for setup.
import net from 'node:net';
import type { UnderlyingSink, UnderlyingSource } from 'node:stream/web';
import { Driver, type PartialZWaveOptions } from 'zwave-js';
import type { IntegrationContext } from '../integration.js';
import {
  formatHomeId,
  formatTcpUrl,
  maskHexKeys,
  sanitizeDetail,
  toDriverSecurityKeys,
  ZWAVE_SERIAL_BAUD_RATE,
  type ZwaveConfig,
  type ZwaveSecurityKeys,
  type ZwaveTransport,
} from './config.js';

const TCP_CONNECT_TIMEOUT_MS = 5000;
const PROBE_TIMEOUT_MS = 10_000;

/**
 * A TCP-only serial binding for zwave-js `options.host.serial` built purely on `node:net`.
 * Passing this prevents zwave-js from ever loading or invoking the native `serialport` addon at run time.
 */
export function createTcpOnlySerialBinding() {
  return {
    async createFactoryByPath(portPath: string) {
      if (!portPath.startsWith('tcp://')) {
        throw new Error('Z-Wave only opens tcp:// endpoints; USB sticks must use the serial bridge');
      }
      const url = new URL(portPath);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const port = Number.parseInt(url.port, 10);
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid Z-Wave TCP endpoint: ${portPath}`);
      }

      return async function openTcpStream() {
        const socket = new net.Socket();
        let isOpen = false;

        const clearListeners = () => {
          socket.removeAllListeners('close');
          socket.removeAllListeners('error');
          socket.removeAllListeners('timeout');
          socket.removeAllListeners('connect');
        };

        await new Promise<void>((resolve, reject) => {
          const onClose = () => {
            clearListeners();
            socket.destroy();
            reject(new Error('The TCP serial bridge socket closed before connecting'));
          };
          const onError = (err: Error) => {
            clearListeners();
            socket.destroy();
            reject(err);
          };
          const onTimeout = () => {
            clearListeners();
            socket.destroy();
            reject(new Error(`Connection timed out after ${TCP_CONNECT_TIMEOUT_MS}ms`));
          };
          const onConnect = () => {
            socket.setTimeout(0);
            socket.setKeepAlive(true, 1000);
            socket.setNoDelay(true);
            clearListeners();
            isOpen = true;
            resolve();
          };
          socket.setTimeout(TCP_CONNECT_TIMEOUT_MS);
          socket.once('close', onClose);
          socket.once('error', onError);
          socket.once('timeout', onTimeout);
          socket.once('connect', onConnect);
          socket.connect({ host, port });
        });

        let closePromise: Promise<void> | null = null;
        let dataListener: ((chunk: Buffer) => void) | null = null;
        let unexpectedCloseListener: (() => void) | null = null;
        let unexpectedErrorListener: ((err: Error) => void) | null = null;

        const detachStreamListeners = () => {
          if (dataListener) {
            socket.off('data', dataListener);
            dataListener = null;
          }
          if (unexpectedCloseListener) {
            socket.off('close', unexpectedCloseListener);
            unexpectedCloseListener = null;
          }
          if (unexpectedErrorListener) {
            socket.off('error', unexpectedErrorListener);
            unexpectedErrorListener = null;
          }
        };

        const close = (): Promise<void> => {
          if (closePromise) return closePromise;
          isOpen = false;
          detachStreamListeners();
          socket.on('error', () => {});
          closePromise = new Promise<void>((resolve) => {
            if (socket.destroyed || socket.closed) {
              resolve();
              return;
            }
            socket.once('close', () => resolve());
            socket.destroy();
          });
          return closePromise;
        };

        const sink: UnderlyingSink<Uint8Array<ArrayBuffer>> = {
          write(data, controller) {
            if (!isOpen) {
              controller.error(new Error('The Z-Wave TCP socket is not open'));
              return;
            }
            return new Promise<void>((resolve, reject) => {
              socket.write(data, (err) => {
                if (err) reject(err);
                else resolve();
              });
            });
          },
          close: () => close(),
          abort: () => close(),
        };

        const source: UnderlyingSource<Uint8Array<ArrayBuffer>> = {
          start(controller) {
            dataListener = (chunk: Buffer) => {
              const copy = new Uint8Array(new ArrayBuffer(chunk.byteLength));
              copy.set(chunk);
              controller.enqueue(copy);
            };
            unexpectedCloseListener = () => {
              isOpen = false;
              detachStreamListeners();
              // Plain Error (not Driver_SerialPortClosed) so zwave-js emits driver error right away
              // instead of retrying a dead ephemeral serialBridge port; instance.ts owns reconnect.
              controller.error(new Error('The Z-Wave TCP socket closed unexpectedly'));
            };
            unexpectedErrorListener = (err: Error) => {
              isOpen = false;
              detachStreamListeners();
              controller.error(err);
            };
            socket.on('data', dataListener);
            socket.on('close', unexpectedCloseListener);
            socket.on('error', unexpectedErrorListener);
          },
          cancel() {
            return close();
          },
        };

        return { source, sink };
      };
    },
    async list() {
      return [];
    },
  };
}

type ZwaveLogFactory = NonNullable<NonNullable<PartialZWaveOptions['host']>['log']>;
type ZwaveLogContainer = ReturnType<ZwaveLogFactory>;
type ZwaveLogConfig = ReturnType<ZwaveLogContainer['getConfiguration']>;

/**
 * Custom `host.log` factory for zwave-js that forwards only `warn` and `error` messages into
 * `ctx.log` after masking every 32-hex-digit run (and any configured key), and never writes
 * unredacted console or file logs.
 */
export function createRedactingLogFactory(
  log: IntegrationContext['log'],
  keys?: ZwaveSecurityKeys,
): ZwaveLogFactory {
  return (initialConfig) => {
    let config: ZwaveLogConfig = {
      enabled: initialConfig?.enabled ?? true,
      level: initialConfig?.level ?? 'warn',
      transports: [],
      logToFile: false,
      maxFiles: 0,
      filename: '',
      forceConsole: false,
    };

    const isLevelAllowed = (level: string): boolean => {
      if (!config.enabled) return false;
      const normalized = level.toLowerCase();
      return normalized === 'error' || normalized === 'warn';
    };

    return {
      getLogger(label) {
        return {
          log(info) {
            const level = String(info.level ?? '').toLowerCase();
            if (!isLevelAllowed(level)) return;
            const rawMessage = Array.isArray(info.message)
              ? info.message.join(' ')
              : String(info.message ?? '');
            const maskedMessage = maskHexKeys(rawMessage, keys).replace(/\s+/g, ' ').trim();
            if (!maskedMessage) return;
            const fields: Record<string, unknown> = { channel: label };
            if (typeof info.primaryTags === 'string' && info.primaryTags.trim()) {
              fields.tags = maskHexKeys(info.primaryTags, keys).trim();
            }
            if (level === 'error') {
              log.error(`zwave-js: ${maskedMessage}`, fields);
            } else {
              log.warn(`zwave-js: ${maskedMessage}`, fields);
            }
          },
        };
      },
      isLoglevelVisible(loglevel) {
        return isLevelAllowed(loglevel);
      },
      isNodeLoggingVisible() {
        return config.enabled;
      },
      updateConfiguration(next) {
        config = {
          ...config,
          ...next,
          transports: [],
          logToFile: false,
          forceConsole: false,
        };
      },
      getConfiguration() {
        return { ...config };
      },
      destroy() {
        config = { ...config, enabled: false };
      },
    };
  };
}

/** Builds offline-only, non-optimistic, redacting Driver options for a Z-Wave instance. */
export function buildDriverOptions(params: {
  cacheDir: string;
  securityKeys: ZwaveSecurityKeys;
  log?: IntegrationContext['log'];
  inclusionUserCallbacks?: PartialZWaveOptions['inclusionUserCallbacks'];
  extraOptions?: PartialZWaveOptions;
}): PartialZWaveOptions {
  const { securityKeys, securityKeysLongRange } = toDriverSecurityKeys(params.securityKeys);
  const redactingLog = params.log ? createRedactingLogFactory(params.log, params.securityKeys) : undefined;
  return {
    ...params.extraOptions,
    host: {
      ...params.extraOptions?.host,
      serial: params.extraOptions?.host?.serial ?? createTcpOnlySerialBinding(),
      ...(redactingLog && !params.extraOptions?.host?.log ? { log: redactingLog } : {}),
    },
    storage: {
      throttle: 'normal',
      ...params.extraOptions?.storage,
      cacheDir: params.cacheDir,
      // Explicitly unset external config dir so zwave-js never fetches device configs online.
      deviceConfigExternalDir: undefined,
    },
    // Route only warn/error through our redacting host.log (never console/file winston output);
    // stay silent when no logger is attached.
    logConfig: redactingLog
      ? {
          enabled: true,
          level: 'warn',
          logToFile: false,
          forceConsole: false,
        }
      : {
          enabled: false,
        },
    // Only mark current values changed when the device actually reports back (or confirms via Supervision).
    disableOptimisticValueUpdate: true,
    features: {
      ...params.extraOptions?.features,
      // A 500-series USB stick drops off USB and comes back after a soft reset, and the serial bridge can't
      // follow it there. zwave-js soft-resets 700/800-series sticks regardless; they stay on the bus.
      softReset: false,
    },
    timeouts: {
      refreshValue: 1500,
      ...params.extraOptions?.timeouts,
    },
    // Fail fast on refused TCP ports so the instance's own backoff loop (on ctx.setTimeout) handles retries.
    attempts: {
      openSerialPort: 1,
      ...params.extraOptions?.attempts,
    } as PartialZWaveOptions['attempts'],
    securityKeys,
    securityKeysLongRange,
    ...(params.inclusionUserCallbacks ? { inclusionUserCallbacks: params.inclusionUserCallbacks } : {}),
  };
}

/** Creates a `Driver` configured for offline, TCP-only operation with usage statistics disabled. */
export function createZwaveDriver(
  tcpUrl: string,
  params: {
    cacheDir: string;
    securityKeys: ZwaveSecurityKeys;
    log?: IntegrationContext['log'];
    inclusionUserCallbacks?: PartialZWaveOptions['inclusionUserCallbacks'];
    extraOptions?: PartialZWaveOptions;
  },
): Driver {
  const driver = new Driver(tcpUrl, buildDriverOptions(params));
  driver.disableStatistics();
  return driver;
}

export interface OpenedTransport {
  tcpUrl: string;
  close(): Promise<void>;
}

/** Opens the transport for a USB stick (via `ctx.serialBridge`) or returns the TCP URL for a network controller. */
export async function openZwaveTransport(
  ctx: IntegrationContext,
  transport: ZwaveTransport,
): Promise<OpenedTransport> {
  if (transport.kind === 'tcp') {
    return {
      tcpUrl: formatTcpUrl(transport.host, transport.port),
      close: async () => {},
    };
  }
  if (!ctx.serialBridge) {
    throw new Error('serialBridge is not available on this host');
  }
  const bridge = await ctx.serialBridge(transport.path, {
    baudRate: ZWAVE_SERIAL_BAUD_RATE,
    flowControl: false,
  });
  let closed = false;
  return {
    tcpUrl: formatTcpUrl('127.0.0.1', bridge.port),
    close: async () => {
      if (closed) return;
      closed = true;
      await bridge.close();
    },
  };
}

export interface ControllerProbeSuccess {
  ok: true;
  homeId: string;
  ownNodeId: number;
  /** Devices the stick already holds in its network, not counting itself. */
  nodeCount: number;
  firmwareVersion: string | null;
  chipType: string | null;
}

export interface ControllerProbeFailure {
  ok: false;
  reason: 'not_reached' | 'not_found' | 'timed_out' | 'failed';
  detail: string | null;
}

export type ControllerProbeResult = ControllerProbeSuccess | ControllerProbeFailure;

export type ZwaveProbeFn = (
  ctx: IntegrationContext,
  config: Pick<ZwaveConfig, 'transport' | 'securityKeys'>,
) => Promise<ControllerProbeResult>;

/**
 * Briefly connects to a Z-Wave stick or TCP bridge during setup (skipping node interviews) to prove
 * a Z-Wave Serial API controller answers and to read its 32-bit Home ID for `uniqueKey`.
 */
export async function probeZwaveController(
  ctx: IntegrationContext,
  config: Pick<ZwaveConfig, 'transport' | 'securityKeys'>,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<ControllerProbeResult> {
  if (!ctx.dataDir) {
    return { ok: false, reason: 'failed', detail: 'dataDir is not available on this host' };
  }
  if (config.transport.kind === 'usb' && !ctx.serialBridge) {
    return { ok: false, reason: 'failed', detail: 'serialBridge is not available on this host' };
  }

  let opened: OpenedTransport | null = null;
  let driver: Driver | null = null;
  try {
    try {
      opened = await openZwaveTransport(ctx, config.transport);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: 'not_reached', detail: sanitizeDetail(msg, config.securityKeys) };
    }

    const activeDriver = createZwaveDriver(opened.tcpUrl, {
      cacheDir: ctx.dataDir,
      securityKeys: config.securityKeys,
      log: ctx.log,
      extraOptions: {
        testingHooks: {
          skipNodeInterview: true,
          loadConfiguration: false,
        },
      },
    });
    driver = activeDriver;

    const result = await new Promise<ControllerProbeResult>((resolve) => {
      let settled = false;
      const finish = (res: ControllerProbeResult) => {
        if (settled) return;
        settled = true;
        timer.cancel();
        ctx.signal.removeEventListener('abort', onAbort);
        resolve(res);
      };

      const timer = ctx.setTimeout(() => {
        finish({ ok: false, reason: 'timed_out', detail: 'Controller did not answer in time' });
      }, timeoutMs);

      const onAbort = () => {
        finish({ ok: false, reason: 'timed_out', detail: 'Setup cancelled' });
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      activeDriver.once('driver ready', () => {
        const ctrl = activeDriver.controller;
        const homeIdNum = ctrl.homeId;
        if (typeof homeIdNum !== 'number' || !Number.isFinite(homeIdNum)) {
          finish({ ok: false, reason: 'not_found', detail: 'Controller did not report a Home ID' });
          return;
        }
        const ownNodeId = ctrl.ownNodeId ?? 1;
        finish({
          ok: true,
          homeId: formatHomeId(homeIdNum),
          ownNodeId,
          nodeCount: [...ctrl.nodes.keys()].filter((id) => id !== ownNodeId).length,
          firmwareVersion: ctrl.firmwareVersion ?? null,
          chipType: typeof ctrl.zwaveChipType === 'string' ? ctrl.zwaveChipType : null,
        });
      });

      activeDriver.on('error', (err) => {
        const msg = err.message ?? String(err);
        const detail = sanitizeDetail(msg, config.securityKeys);
        if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|timed out|closed/i.test(msg)) {
          finish({ ok: false, reason: 'not_reached', detail });
        } else if (/no response from the controller|Are you sure this is a Z-Wave controller/i.test(msg)) {
          finish({ ok: false, reason: 'not_found', detail });
        } else {
          finish({ ok: false, reason: 'failed', detail });
        }
      });

      activeDriver.start().catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        finish({
          ok: false,
          reason: /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|timed out|closed/i.test(msg)
            ? 'not_reached'
            : 'failed',
          detail: sanitizeDetail(msg, config.securityKeys),
        });
      });
    });

    return result;
  } finally {
    if (driver) {
      await driver.destroy().catch(() => {});
    }
    if (opened) {
      await opened.close().catch(() => {});
    }
  }
}
