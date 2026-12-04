import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSttyArgs, DEFAULT_SERIAL_BRIDGE_PORTS, listSerialDevices, openSerialBridge } from './serial.js';

const cleanups: (() => Promise<void> | void)[] = [];

function makeTempDir(prefix = 'house-serial-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function connectTcp(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    sock.once('connect', () => resolve(sock));
    sock.once('error', reject);
  });
}

function readNextChunk(socket: Socket, timeoutMs = 2000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for TCP chunk'));
    }, timeoutMs);
    const onData = (buf: Buffer) => {
      cleanup();
      resolve(buf);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Socket closed before receiving chunk'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('close', onClose);
      socket.off('error', onClose);
    };
    socket.on('data', onData);
    socket.on('close', onClose);
    socket.on('error', onClose);
  });
}

describe('listSerialDevices', () => {
  it('lists /dev/serial/by-id entries and reads USB metadata from sysfs ancestors', async () => {
    const root = makeTempDir();
    const devDir = join(root, 'dev');
    const byIdDir = join(devDir, 'serial', 'by-id');
    const sysTtyDir = join(root, 'sys', 'class', 'tty');
    mkdirSync(byIdDir, { recursive: true });
    mkdirSync(sysTtyDir, { recursive: true });

    // Fake tty device nodes (regular files stand in for /dev/ttyUSB0 and /dev/ttyACM0).
    writeFileSync(join(devDir, 'ttyUSB0'), '');
    writeFileSync(join(devDir, 'ttyACM0'), '');
    symlinkSync('../../ttyUSB0', join(byIdDir, 'usb-Sonoff_Zigbee_3.0_Dongle-if00-port0'));
    symlinkSync('../../ttyACM0', join(byIdDir, 'usb-Zooz_ZST39_ZWave-if00'));

    // USB serial hierarchy: usb-device -> interface -> ttyUSB0
    const usb1 = join(root, 'sys', 'devices', 'usb1', '1-1');
    const usb1If = join(usb1, '1-1:1.0', 'ttyUSB0');
    mkdirSync(usb1If, { recursive: true });
    writeFileSync(join(usb1, 'idVendor'), '10C4\n');
    writeFileSync(join(usb1, 'idProduct'), 'ea60\n');
    writeFileSync(join(usb1, 'manufacturer'), 'Silicon Labs\n');
    writeFileSync(join(usb1, 'product'), 'Sonoff Zigbee 3.0 USB Dongle Plus\n');
    writeFileSync(join(usb1, 'serial'), '0001A2B3\n');
    mkdirSync(join(sysTtyDir, 'ttyUSB0'), { recursive: true });
    symlinkSync(usb1If, join(sysTtyDir, 'ttyUSB0', 'device'));

    // CDC ACM stick without manufacturer/serial attributes.
    const usb2 = join(root, 'sys', 'devices', 'usb1', '1-2');
    const usb2If = join(usb2, '1-2:1.0');
    mkdirSync(usb2If, { recursive: true });
    writeFileSync(join(usb2, 'idVendor'), '1a86\n');
    writeFileSync(join(usb2, 'idProduct'), '55d4\n');
    writeFileSync(join(usb2, 'product'), 'ZST39 LR\n');
    mkdirSync(join(sysTtyDir, 'ttyACM0'), { recursive: true });
    symlinkSync(usb2If, join(sysTtyDir, 'ttyACM0', 'device'));

    const devices = await listSerialDevices({ byIdDir, sysClassTtyDir: sysTtyDir });
    expect(devices).toEqual([
      {
        path: join(byIdDir, 'usb-Sonoff_Zigbee_3.0_Dongle-if00-port0'),
        vendorId: '10c4',
        productId: 'ea60',
        manufacturer: 'Silicon Labs',
        product: 'Sonoff Zigbee 3.0 USB Dongle Plus',
        serialNumber: '0001A2B3',
      },
      {
        path: join(byIdDir, 'usb-Zooz_ZST39_ZWave-if00'),
        vendorId: '1a86',
        productId: '55d4',
        manufacturer: null,
        product: 'ZST39 LR',
        serialNumber: null,
      },
    ]);

    // Missing /dev/serial/by-id returns empty list cleanly.
    expect(await listSerialDevices({ byIdDir: join(root, 'missing') })).toEqual([]);
  });
});

describe('openSerialBridge', () => {
  it('builds coreutils stty raw-mode arguments with optional crtscts flow control', () => {
    expect(buildSttyArgs('/dev/serial/by-id/usb-test', { baudRate: 115200 })).toEqual([
      '-F',
      '/dev/serial/by-id/usb-test',
      '115200',
      'raw',
      '-echo',
      'cs8',
      '-cstopb',
      '-parenb',
      'clocal',
      'cread',
      '-hupcl',
      '-crtscts',
    ]);
    expect(buildSttyArgs('/dev/serial/by-id/usb-test', { baudRate: 57600, flowControl: true })).toContain(
      'crtscts',
    );
  });

  it('rejects non-/dev paths and invalid baud rates', async () => {
    const ac = new AbortController();
    await expect(openSerialBridge('/etc/passwd', { baudRate: 115200 }, ac.signal)).rejects.toThrow(
      /must be under \/dev\//,
    );
    await expect(
      openSerialBridge('/dev/serial/by-id/../tty0', { baudRate: 115200 }, ac.signal),
    ).rejects.toThrow(/Invalid serial device path/);
    await expect(openSerialBridge('/dev/ttyUSB0', { baudRate: 0 }, ac.signal)).rejects.toThrow(
      /Invalid serial baud rate/,
    );
  });

  it('bridges raw binary bytes to a single 127.0.0.1 TCP client, rejects concurrent second clients, and closes on abort', async () => {
    const ac = new AbortController();
    const sttyCalls: { path: string; args: string[] }[] = [];
    const fromStick = new PassThrough();
    const toStick = new PassThrough();
    let deviceClosed = false;

    const bridge = await openSerialBridge(
      '/dev/serial/by-id/usb-fake-stick',
      { baudRate: 115200, flowControl: true },
      ac.signal,
      {
        configureTty: async (path, args) => {
          sttyCalls.push({ path, args });
        },
        openDevice: () => ({
          readable: fromStick,
          writable: toStick,
          close: () => {
            deviceClosed = true;
            fromStick.destroy();
            toStick.destroy();
          },
        }),
      },
    );
    cleanups.push(() => bridge.close());

    expect(sttyCalls).toHaveLength(1);
    expect(sttyCalls[0]?.args).toContain('115200');
    expect(sttyCalls[0]?.args).toContain('raw');
    expect(sttyCalls[0]?.args).toContain('-echo');
    expect(sttyCalls[0]?.args).toContain('crtscts');
    expect(bridge.port).toBeGreaterThanOrEqual(DEFAULT_SERIAL_BRIDGE_PORTS.first);
    expect(bridge.port).toBeLessThanOrEqual(DEFAULT_SERIAL_BRIDGE_PORTS.last);

    // Bytes buffered by the stick before the client connects are delivered once client 1 connects.
    const stickBanner = Buffer.from([0x00, 0x01, 0x03, 0x04, 0x11, 0x13, 0x0d, 0x0a, 0xfe]);
    fromStick.write(stickBanner);

    const c1 = await connectTcp(bridge.port);
    cleanups.push(() => {
      c1.destroy();
    });
    expect(await readNextChunk(c1)).toEqual(stickBanner);

    // Client -> stick bytes arrive verbatim.
    const toStickWait = new Promise<Buffer>((resolve) => toStick.once('data', resolve));
    const cmdFrame = Buffer.from([0x01, 0x03, 0x00, 0x20, 0xdc]);
    c1.write(cmdFrame);
    expect(await toStickWait).toEqual(cmdFrame);

    // A concurrent second client is immediately closed by the bridge while client 1 stays open.
    const c2 = await connectTcp(bridge.port);
    const c2Closed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1000);
      c2.once('close', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    expect(c2Closed).toBe(true);
    expect(c1.destroyed).toBe(false);

    // After client 1 disconnects, a fresh client can reconnect to the same bridge port.
    c1.destroy();
    await new Promise((r) => setTimeout(r, 20));
    const c3 = await connectTcp(bridge.port);
    cleanups.push(() => {
      c3.destroy();
    });
    const ping = Buffer.from([0xaa, 0x55]);
    fromStick.write(ping);
    expect(await readNextChunk(c3)).toEqual(ping);

    // Aborting the instance signal tears down both the client and the serial device cleanly.
    const c3Closed = new Promise<void>((resolve) => c3.once('close', () => resolve()));
    ac.abort();
    await c3Closed;
    expect(deviceClosed).toBe(true);
  });

  it('allocates from the fixed 21100-21131 block, skips EADDRINUSE ports, refuses cleanly when full, and reuses freed ports', async () => {
    const portRange = { first: 21129, last: 21131 };
    const reservedPorts = new Set<number>();

    // Occupy the first port in the small test slice externally to exercise real EADDRINUSE skipping.
    const occupier = createServer();
    await new Promise<void>((resolve, reject) => {
      occupier.once('error', reject);
      occupier.listen(portRange.first, '127.0.0.1', () => resolve());
    });
    cleanups.push(() => new Promise<void>((resolve) => occupier.close(() => resolve())));

    const openFake = (ac: AbortController) => {
      const pt = new PassThrough();
      return openSerialBridge('/dev/serial/by-id/usb-stick', { baudRate: 115200 }, ac.signal, {
        portRange,
        reservedPorts,
        configureTty: async () => undefined,
        openDevice: () => ({ readable: pt, writable: pt, close: () => pt.destroy() }),
      });
    };

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const ac3 = new AbortController();
    const b1 = await openFake(ac1);
    cleanups.push(() => b1.close());
    expect(b1.port).toBe(21130);

    const b2 = await openFake(ac2);
    cleanups.push(() => b2.close());
    expect(b2.port).toBe(21131);

    // Block is now exhausted (21129 occupied externally, 21130 & 21131 held by b1/b2): refuse cleanly.
    await expect(openFake(ac3)).rejects.toThrow(/No free serial bridge ports in 21129-21131/);

    // Closing b1 returns 21130 to the pool so a fresh bridge can claim it.
    await b1.close();
    const b3 = await openFake(ac3);
    cleanups.push(() => b3.close());
    expect(b3.port).toBe(21130);
  });
});

describe('serialport stand-ins', () => {
  const bridgeOnly = /only through its serial bridge \(host\.serial\)/;

  /** The stand-in as the install has it: zigbee-herdsman imports `@serialport/bindings-cpp` at start. */
  const installedBinding = () => {
    const herdsman = realpathSync(createRequire(import.meta.url).resolve('zigbee-herdsman/package.json'));
    return createRequire(herdsman)('@serialport/bindings-cpp') as {
      autoDetect(): { list(): Promise<unknown[]>; open(options: unknown): Promise<unknown> };
    };
  };

  it('lists no ports in the install and refuses to open one, naming the serial bridge', async () => {
    const binding = installedBinding().autoDetect();
    expect(await binding.list()).toEqual([]);
    await expect(binding.open({ path: '/dev/ttyUSB0', baudRate: 115200 })).rejects.toThrow(bridgeOnly);
  });

  it('aliases serialport and @serialport/bindings-cpp in the esbuild bundle to the same stand-in', async () => {
    const dir = makeTempDir('house-serialport-stub-');
    const entry = join(dir, 'entry.ts');
    const out = join(dir, 'bundle.mjs');
    writeFileSync(
      entry,
      [
        "import DefaultSerialPort, { SerialPort, list } from 'serialport';",
        "import { autoDetect, LinuxBinding } from '@serialport/bindings-cpp';",
        'export { DefaultSerialPort, SerialPort, list, autoDetect, LinuxBinding };',
      ].join('\n'),
    );

    const buildScriptUrl = pathToFileURL(resolve(import.meta.dirname, '../../scripts/build.mjs')).href;
    const buildMod = (await import(buildScriptUrl)) as {
      buildHouseBundle: (opts: {
        absWorkingDir: string;
        entryPoints: string[];
        outfile: string;
      }) => Promise<void>;
    };
    await buildMod.buildHouseBundle({
      absWorkingDir: dir,
      entryPoints: [entry],
      outfile: out,
    });

    const loaded = (await import(pathToFileURL(out).href)) as {
      DefaultSerialPort: new (opts?: unknown) => unknown;
      SerialPort: { new (opts?: unknown): unknown; list(): Promise<unknown[]> };
      list: () => Promise<unknown[]>;
      autoDetect: () => { list(): Promise<unknown[]>; open(): Promise<unknown> };
      LinuxBinding: { list(): Promise<unknown[]>; open(): Promise<unknown> };
    };

    expect(() => new loaded.SerialPort({ path: '/dev/ttyUSB0', baudRate: 115200 })).toThrow(bridgeOnly);
    expect(() => new loaded.DefaultSerialPort({ path: '/dev/ttyUSB0' })).toThrow(bridgeOnly);
    expect(await loaded.SerialPort.list()).toEqual([]);
    expect(await loaded.list()).toEqual([]);
    expect(await loaded.autoDetect().list()).toEqual([]);
    expect(await loaded.LinuxBinding.list()).toEqual([]);

    // The bundle and the install refuse with the very same words.
    const bundled = await loaded
      .autoDetect()
      .open()
      .catch((err: Error) => err.message);
    const installed = await installedBinding()
      .autoDetect()
      .open({ path: '/dev/ttyUSB0' })
      .catch((err: Error) => err.message);
    expect(bundled).toMatch(bridgeOnly);
    expect(bundled).toBe(installed);
  });
});
