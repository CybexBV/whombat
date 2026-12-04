// Native-addon-free USB serial discovery (via `/dev/serial/by-id` + sysfs) and loopback TCP serial bridge
// (configuring raw mode via coreutils `stty` and streaming bytes over a single `O_RDWR | O_NOCTTY` fd).
import { execFile } from 'node:child_process';
import {
  createReadStream,
  createWriteStream,
  constants as fsConstants,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { basename, dirname, join } from 'node:path';
import type { Duplex, Readable, Writable } from 'node:stream';
import { isatty, ReadStream as TtyReadStream } from 'node:tty';
import { promisify } from 'node:util';
import type { SerialDeviceInfo } from '../integrations/integration.js';

const execFileAsync = promisify(execFile);

const DEFAULT_BY_ID_DIR = '/dev/serial/by-id';
const DEFAULT_SYS_CLASS_TTY_DIR = '/sys/class/tty';
const MIN_BAUD_RATE = 300;
const MAX_BAUD_RATE = 4_000_000;
const STTY_TIMEOUT_MS = 5_000;
const MAX_SYSFS_ASCENT = 10;

/**
 * Fixed loopback TCP port block reserved for serial bridges (`WHOMBAT_HOUSE_BRIDGE_PORTS`).
 * The appliance firewall allows only the house service's uid to reach `127.0.0.1:21100–21131`.
 */
export const DEFAULT_SERIAL_BRIDGE_PORTS = { first: 21100, last: 21131 } as const;

const defaultReservedBridgePorts = new Set<number>();

export interface ListSerialDevicesOptions {
  byIdDir?: string;
  sysClassTtyDir?: string;
}

function readSysfsText(dir: string, file: string): string | null {
  try {
    const text = readFileSync(join(dir, file), 'utf8').trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function normalizeUsbHexId(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/^0x/, '').padStart(4, '0');
  return /^[0-9a-f]{4}$/.test(cleaned) ? cleaned : null;
}

/** Walks up from `/sys/class/tty/<tty>/device` until a USB device folder exposing `idVendor` + `idProduct`. */
function findUsbSysfsDir(ttyDevicePath: string): string | null {
  let cur: string;
  try {
    cur = realpathSync(ttyDevicePath);
  } catch {
    return null;
  }
  for (let depth = 0; depth < MAX_SYSFS_ASCENT; depth += 1) {
    const vid = readSysfsText(cur, 'idVendor');
    const pid = readSysfsText(cur, 'idProduct');
    if (vid && pid) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/**
 * Lists USB serial sticks visible under `/dev/serial/by-id/*` with USB vendor/product ids, manufacturer,
 * product, and serial number read from Linux sysfs. Returns `[]` when no serial devices are plugged in.
 */
export async function listSerialDevices(options: ListSerialDevicesOptions = {}): Promise<SerialDeviceInfo[]> {
  const byIdDir = options.byIdDir ?? DEFAULT_BY_ID_DIR;
  const sysClassTtyDir = options.sysClassTtyDir ?? DEFAULT_SYS_CLASS_TTY_DIR;

  let entries: string[];
  try {
    entries = readdirSync(byIdDir).sort();
  } catch {
    return [];
  }

  const out: SerialDeviceInfo[] = [];
  for (const name of entries) {
    const stablePath = join(byIdDir, name);
    let realPath: string;
    try {
      realPath = realpathSync(stablePath);
    } catch {
      continue;
    }
    const ttyName = basename(realPath);
    const usbDir = findUsbSysfsDir(join(sysClassTtyDir, ttyName, 'device'));
    out.push({
      path: stablePath,
      vendorId: usbDir ? normalizeUsbHexId(readSysfsText(usbDir, 'idVendor')) : null,
      productId: usbDir ? normalizeUsbHexId(readSysfsText(usbDir, 'idProduct')) : null,
      manufacturer: usbDir ? readSysfsText(usbDir, 'manufacturer') : null,
      product: usbDir ? readSysfsText(usbDir, 'product') : null,
      serialNumber: usbDir ? readSysfsText(usbDir, 'serial') : null,
    });
  }
  return out;
}

export interface SerialBridgeOptions {
  baudRate: number;
  flowControl?: boolean;
}

export interface SerialBridgeHandle {
  port: number;
  close(): Promise<void>;
}

export interface SerialStreamPair {
  readable: Readable;
  writable: Writable;
  close(): void;
}

export interface SerialBridgeHooks {
  /** Overrides `stty` execution in unit tests. */
  configureTty?: (path: string, args: string[]) => Promise<void>;
  /** Overrides opening the device fd/streams in unit tests. */
  openDevice?: (path: string) => SerialStreamPair;
  /** Skips the `/dev/` prefix check when testing against a synthetic stream/PTY path. */
  allowNonDevPath?: boolean;
  /** Fixed loopback TCP port block to allocate from (defaults to `21100–21131`). */
  portRange?: { first: number; last: number };
  /** Shared set of ports currently held by active bridges within the same host. */
  reservedPorts?: Set<number>;
}

/** Builds the coreutils `stty` argument vector for raw 8N1 serial I/O. */
export function buildSttyArgs(path: string, options: SerialBridgeOptions): string[] {
  return [
    '-F',
    path,
    String(options.baudRate),
    'raw',
    '-echo',
    'cs8',
    '-cstopb',
    '-parenb',
    'clocal',
    'cread',
    '-hupcl',
    options.flowControl ? 'crtscts' : '-crtscts',
  ];
}

function validateSerialPath(path: string, allowNonDevPath: boolean): void {
  if (!path || path.includes('\0') || path.includes('..')) {
    throw new Error(`Invalid serial device path: "${path}".`);
  }
  if (!allowNonDevPath && !path.startsWith('/dev/')) {
    throw new Error(`Serial bridge path must be under /dev/ (got "${path}").`);
  }
}

function validateBaudRate(baudRate: number): void {
  if (!Number.isInteger(baudRate) || baudRate < MIN_BAUD_RATE || baudRate > MAX_BAUD_RATE) {
    throw new Error(`Invalid serial baud rate: ${String(baudRate)}.`);
  }
}

async function defaultConfigureTty(_path: string, args: string[]): Promise<void> {
  await execFileAsync('stty', args, { timeout: STTY_TIMEOUT_MS });
}

/**
 * Opens a Linux tty once (`O_RDWR | O_NOCTTY`) and wraps it in `tty.ReadStream` (full-duplex epoll stream
 * that does not block libuv's threadpool or alter termios flags). Falls back to `fs` streams for non-tty fds.
 */
function defaultOpenDevice(path: string): SerialStreamPair {
  const fd = openSync(path, fsConstants.O_RDWR | fsConstants.O_NOCTTY);
  if (isatty(fd)) {
    const duplex = new TtyReadStream(fd) as unknown as Duplex;
    return {
      readable: duplex,
      writable: duplex,
      close() {
        duplex.destroy();
      },
    };
  }
  // Fallback for non-tty streams (e.g. pipes/FIFOs): separate read/write handles on the same path.
  const readable = createReadStream('', { fd, autoClose: true });
  const writable = createWriteStream('', { fd, autoClose: false });
  return {
    readable,
    writable,
    close() {
      writable.destroy();
      readable.destroy();
    },
  };
}

async function listenOnFirstFreePort(
  server: Server,
  range: { first: number; last: number },
  reserved: Set<number>,
): Promise<number> {
  for (let port = range.first; port <= range.last; port += 1) {
    if (reserved.has(port)) continue;
    reserved.add(port);
    try {
      const bound = await new Promise<number>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          const addr = server.address();
          if (!addr || typeof addr === 'string') {
            reject(new Error('Serial bridge TCP server failed to bind an IPv4 port.'));
            return;
          }
          resolve(addr.port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
      });
      return bound;
    } catch (err) {
      reserved.delete(port);
      if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`No free serial bridge ports in ${range.first}-${range.last}.`);
}

/**
 * Configures a serial device with `stty` and bridges its bytes to a single local TCP client on
 * `127.0.0.1:<port>` chosen from `portRange` (`21100–21131` by default). Refuses cleanly when the
 * block is exhausted, and tears down automatically when `close()` is called or `signal` aborts.
 */
export async function openSerialBridge(
  path: string,
  options: SerialBridgeOptions,
  signal: AbortSignal,
  hooks: SerialBridgeHooks = {},
): Promise<SerialBridgeHandle> {
  if (signal.aborted) {
    throw new Error('Cannot open serial bridge: instance context is already aborted.');
  }
  validateSerialPath(path, Boolean(hooks.allowNonDevPath));
  validateBaudRate(options.baudRate);

  const portRange = hooks.portRange ?? DEFAULT_SERIAL_BRIDGE_PORTS;
  const reservedPorts = hooks.reservedPorts ?? defaultReservedBridgePorts;
  if (portRange.first < 1024 || portRange.last > 65535 || portRange.first > portRange.last) {
    throw new Error(`Invalid serial bridge port range: ${portRange.first}-${portRange.last}.`);
  }

  const sttyArgs = buildSttyArgs(path, options);
  const configureTty = hooks.configureTty ?? defaultConfigureTty;
  await configureTty(path, sttyArgs);
  if (signal.aborted) {
    throw new Error('Serial bridge setup aborted before opening device.');
  }

  const openDevice = hooks.openDevice ?? defaultOpenDevice;
  const device = openDevice(path);
  // Pause until the single client connects so early stick bytes are not dropped.
  device.readable.pause();

  let activeClient: Socket | null = null;
  let boundPort: number | null = null;
  let closed = false;
  let closePromise: Promise<void> | null = null;

  const releasePort = () => {
    if (boundPort !== null) {
      reservedPorts.delete(boundPort);
      boundPort = null;
    }
  };

  const detachClient = (socket: Socket) => {
    if (activeClient !== socket) return;
    activeClient = null;
    if (!closed) {
      device.readable.pause();
    }
  };

  const server: Server = createServer((socket) => {
    if (closed || activeClient !== null) {
      socket.destroy();
      return;
    }
    activeClient = socket;
    socket.setNoDelay(true);

    socket.on('data', (chunk: Buffer) => {
      if (closed || activeClient !== socket) return;
      if (!device.writable.write(chunk)) {
        socket.pause();
      }
    });

    socket.on('drain', () => {
      if (!closed && activeClient === socket) {
        device.readable.resume();
      }
    });

    socket.on('close', () => detachClient(socket));
    socket.on('error', () => detachClient(socket));

    device.readable.resume();
  });

  device.readable.on('data', (chunk: Buffer) => {
    if (closed || !activeClient || activeClient.destroyed) return;
    if (!activeClient.write(chunk)) {
      device.readable.pause();
    }
  });

  device.writable.on('drain', () => {
    if (!closed && activeClient && !activeClient.destroyed) {
      activeClient.resume();
    }
  });

  const onDeviceGone = () => {
    void close();
  };
  device.readable.on('error', onDeviceGone);
  device.readable.on('end', onDeviceGone);
  device.readable.on('close', onDeviceGone);
  if (device.writable !== (device.readable as unknown)) {
    device.writable.on('error', onDeviceGone);
  }

  const onAbort = () => {
    void close();
  };

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closed = true;
    signal.removeEventListener('abort', onAbort);

    const client = activeClient;
    activeClient = null;
    if (client && !client.destroyed) {
      client.destroy();
    }

    try {
      device.close();
    } catch {
      // Best-effort device cleanup.
    }

    closePromise = new Promise<void>((resolve) => {
      if (!server.listening) {
        releasePort();
        resolve();
        return;
      }
      server.close(() => {
        releasePort();
        resolve();
      });
    });
    return closePromise;
  };

  try {
    boundPort = await listenOnFirstFreePort(server, portRange, reservedPorts);

    if (signal.aborted) {
      await close();
      throw new Error('Serial bridge aborted while binding loopback socket.');
    }
    signal.addEventListener('abort', onAbort, { once: true });
    return { port: boundPort, close };
  } catch (err) {
    await close();
    throw err;
  }
}
