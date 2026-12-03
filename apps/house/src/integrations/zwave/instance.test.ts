import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandClasses } from '@zwave-js/core';
import { SerialAPIParser, ZWaveSerialFrameType } from '@zwave-js/serial';
import { MockPort } from '@zwave-js/serial/mock';
import {
  ccCaps,
  MockController,
  MockNode,
  type MockNodeBehavior,
  MockZWaveFrameType,
} from '@zwave-js/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BinarySwitchCCReport,
  CentralSceneCCNotification,
  CentralSceneCCSupportedGet,
  CentralSceneCCSupportedReport,
  CentralSceneKeys,
  DoorLockMode,
} from 'zwave-js';
import { createDefaultMockControllerBehaviors, createDefaultMockNodeBehaviors } from 'zwave-js/Testing';
import type { IntegrationContext } from '../integration.js';
import { fakeContext, recordEvents } from '../testing.js';
import { generateSecurityKeys, type ZwaveConfig } from './config.js';
import { createTcpOnlySerialBinding, probeZwaveController } from './driver.js';
import { zwave } from './index.js';
import { startZwaveInstance } from './instance.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY } from './keys.js';

interface FakeZwaveBridge {
  port: number;
  mockController: MockController;
  mockNodes: Map<number, MockNode>;
  dropClient(): void;
  close(): Promise<void>;
}

const respondToCentralSceneSupportedGet: MockNodeBehavior = {
  handleCC(controller, _self, receivedCC) {
    if (receivedCC instanceof CentralSceneCCSupportedGet) {
      const cc = new CentralSceneCCSupportedReport({
        nodeId: controller.ownNodeId,
        sceneCount: 1,
        supportsSlowRefresh: false,
        supportedKeyAttributes: {
          1: [CentralSceneKeys.KeyPressed, CentralSceneKeys.KeyPressed2x],
        },
      });
      return { action: 'sendCC', cc };
    }
  },
};

/**
 * Serves a `@zwave-js/testing` `MockController` + `MockNode`s over a loopback TCP port (127.0.0.1:0),
 * re-chunking incoming TCP bytes into complete Z-Wave Serial API frames so the real `zwave-js` Driver
 * talks genuine Z-Wave frames over TCP without touching `serialport`.
 */
async function createFakeZwaveTcpBridge(opts: {
  homeId?: number;
  nodes?: Array<{
    id: number;
    capabilities: Parameters<typeof MockNode.create>[0]['capabilities'];
    behaviors?: MockNodeBehavior[];
  }>;
}): Promise<FakeZwaveBridge> {
  const mockPort = new MockPort();
  const binding = await mockPort.factory()();
  const dummySerial = new SerialAPIParser();
  const mockController = await MockController.create({
    homeId: opts.homeId ?? 0xc0ffee01,
    ownNodeId: 1,
    mockPort,
    serial: {
      readable: dummySerial.readable,
      writeAsync: async () => {},
      close: async () => {},
      isOpen: true,
    } as never,
  });

  mockController.defineBehavior(...createDefaultMockControllerBehaviors());

  const mockNodes = new Map<number, MockNode>();
  for (const n of opts.nodes ?? []) {
    const node = await MockNode.create({
      id: n.id,
      controller: mockController,
      capabilities: n.capabilities,
    });
    node.defineBehavior(...createDefaultMockNodeBehaviors());
    if (n.behaviors) node.defineBehavior(...n.behaviors);
    mockController.addNode(node);
    mockNodes.set(n.id, node);
  }

  const clients = new Set<net.Socket>();
  const sinkWriter = new WritableStream(binding.sink).getWriter();

  void new ReadableStream(binding.source)
    .pipeTo(
      new WritableStream({
        write(chunk: Uint8Array) {
          for (const sock of clients) {
            if (!sock.destroyed) sock.write(chunk);
          }
        },
      }),
    )
    .catch(() => {});

  const server = net.createServer((sock) => {
    clients.add(sock);
    const parser = new SerialAPIParser();
    const parserWriter = parser.writable.getWriter();
    void parser.readable
      .pipeTo(
        new WritableStream({
          write(frame) {
            if (frame.type !== ZWaveSerialFrameType.SerialAPI) return;
            const data = typeof frame.data === 'number' ? Uint8Array.from([frame.data]) : frame.data;
            void sinkWriter.write(data).catch(() => {});
          },
        }),
      )
      .catch(() => {});

    sock.on('data', (chunk: Buffer) => {
      void parserWriter
        .write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        .catch(() => {});
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      clients.delete(sock);
      void parserWriter.abort().catch(() => {});
      // If the host disconnected mid-exchange while MockController is waiting for a host ACK,
      // resolve any orphaned ACK expectations so MockController's un-awaited serialOnData does
      // not turn a simulated disconnect into an unhandled rejection 1s later.
      if (clients.size === 0) {
        const pendingAcks = (mockController as unknown as { expectedHostACKs?: Array<{ resolve(): void }> })
          .expectedHostACKs;
        if (pendingAcks && pendingAcks.length > 0) {
          for (const ack of pendingAcks.splice(0)) ack.resolve();
        }
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind fake Z-Wave TCP bridge');
  }

  return {
    port: addr.port,
    mockController,
    mockNodes,
    dropClient() {
      for (const sock of [...clients]) {
        sock.destroy();
      }
    },
    async close() {
      for (const sock of [...clients]) {
        sock.destroy();
      }
      mockController.destroy();
      mockPort.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Polls an in-memory condition until it becomes true (fails fast on timeout). */
async function waitUntil(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn().catch(() => {});
  }
});

function makeTempCacheDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whombat-zwave-test-'));
  cleanups.push(async () => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

describe('zwave instance over real zwave-js Driver and loopback TCP fake bridge', () => {
  it('probes a controller over a fake serialBridge and reads its 32-bit Home ID', async () => {
    const bridge = await createFakeZwaveTcpBridge({ homeId: 0xab12cd34 });
    cleanups.push(() => bridge.close());

    const cacheDir = makeTempCacheDir();
    let bridgeClosed = false;
    const base = fakeContext();
    const ctx: IntegrationContext = {
      ...base,
      dataDir: cacheDir,
      serialBridge: async (_path, opts) => {
        expect(opts).toEqual({ baudRate: 115_200, flowControl: false });
        return {
          port: bridge.port,
          close: async () => {
            bridgeClosed = true;
          },
        };
      },
    };

    const probe = await probeZwaveController(ctx, {
      transport: {
        kind: 'usb',
        path: '/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_0001-if00',
        model: 'Connect ZWA-2',
      },
      securityKeys: generateSecurityKeys(),
    });

    expect(probe).toMatchObject({
      ok: true,
      homeId: 'ab12cd34',
      ownNodeId: 1,
    });
    expect(bridgeClosed).toBe(true);
  }, 15_000);

  it('runs full lifecycle over serialBridge: interview, Supervision lock, push & Central Scene events, sleeping node, disconnect/reconnect, stop', async () => {
    const bridge = await createFakeZwaveTcpBridge({
      homeId: 0x01020304,
      nodes: [
        {
          id: 2,
          capabilities: {
            genericDeviceClass: 0x10,
            specificDeviceClass: 0x01,
            commandClasses: [
              CommandClasses.Version,
              CommandClasses.Supervision,
              ccCaps({
                ccId: CommandClasses['Binary Switch'],
                isSupported: true,
                defaultValue: false,
              }),
              {
                ccId: CommandClasses['Central Scene'],
                isSupported: true,
                version: 3,
              },
            ],
          },
          behaviors: [respondToCentralSceneSupportedGet],
        },
        {
          id: 3,
          capabilities: {
            genericDeviceClass: 0x40,
            specificDeviceClass: 0x01,
            commandClasses: [
              CommandClasses.Version,
              CommandClasses.Supervision,
              ccCaps({
                ccId: CommandClasses['Door Lock'],
                isSupported: true,
                version: 4,
              }),
            ],
          },
        },
        {
          id: 4,
          capabilities: {
            isListening: false,
            isFrequentListening: false,
            genericDeviceClass: 0x07,
            specificDeviceClass: 0x01,
            commandClasses: [CommandClasses.Version, CommandClasses['Wake Up'], CommandClasses.Battery],
          },
        },
      ],
    });
    cleanups.push(() => bridge.close());

    const cacheDir = makeTempCacheDir();
    let bridgeOpenCount = 0;
    let bridgeCloseCount = 0;

    const base = fakeContext();
    const ctx: IntegrationContext = {
      ...base,
      dataDir: cacheDir,
      serialBridge: async () => {
        bridgeOpenCount++;
        return {
          port: bridge.port,
          close: async () => {
            bridgeCloseCount++;
          },
        };
      },
    };
    const events = recordEvents();

    const config: ZwaveConfig = {
      transport: {
        kind: 'usb',
        path: '/dev/serial/by-id/usb-Aeotec_Z-Stick_7-if00',
        model: 'Z-Stick 7',
      },
      securityKeys: generateSecurityKeys(),
      homeId: '01020304',
    };

    const instance = await startZwaveInstance(ctx, config, events, {
      driverOptions: {
        testingHooks: {
          skipFirmwareIdentification: true,
          loadConfiguration: false,
        },
      },
      confirmTimeoutMs: 3000,
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });
    cleanups.push(() => instance.stop());

    expect(events.healths).toEqual([true]);

    // Wait for mock node interviews to populate node:2 (Binary Switch + Central Scene) and node:3 (Door Lock).
    await waitUntil(() => {
      const devs = instance.devices();
      const n2 = devs.find((d) => d.key === 'node:2');
      const n3 = devs.find((d) => d.key === 'node:3');
      return Boolean(
        n2?.capabilities.some((c) => c.key === 'node:2:cc37:ep0:currentValue') &&
          n2?.capabilities.some((c) => c.key === 'node:2:cc91:ep0:scene:001') &&
          n3?.capabilities.some((c) => c.key === 'node:3:cc98:ep0:currentMode'),
      );
    });

    const devices = instance.devices();
    expect(devices.some((d) => d.key === CONTROLLER_DEVICE_KEY)).toBe(true);
    // Sleeping battery node 4 does NOT mark controller unhealthy!
    expect(events.healths).toEqual([true]);

    // Execute a Binary Switch action (Supervision-confirmed over real Z-Wave Serial API frames).
    const swRes = await instance.act({
      deviceKey: 'node:2',
      capabilityKey: 'node:2:cc37:ep0:currentValue',
      kind: 'switch',
      action: { kind: 'turn_on' },
    });
    expect(swRes).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Execute a Door Lock command (Supervision-confirmed over real Z-Wave Serial API frames).
    const lockRes = await instance.act({
      deviceKey: 'node:3',
      capabilityKey: 'node:3:cc98:ep0:currentMode',
      kind: 'lock',
      action: { kind: 'door', command: 'lock' },
    });
    expect(lockRes).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Unsolicited Binary Switch Report pushed by node 2 updates live state.
    const mockNode2 = bridge.mockNodes.get(2);
    if (!mockNode2) throw new Error('expected mock node 2');
    await mockNode2.sendToController({
      type: MockZWaveFrameType.Request,
      repeaters: [],
      ackRequested: true,
      payload: new BinarySwitchCCReport({
        nodeId: 2,
        currentValue: true,
      }),
    });
    await waitUntil(() => instance.stateOf('node:2', 'node:2:cc37:ep0:currentValue')?.on === true);

    await mockNode2.sendToController({
      type: MockZWaveFrameType.Request,
      repeaters: [],
      ackRequested: true,
      payload: new BinarySwitchCCReport({
        nodeId: 2,
        currentValue: false,
      }),
    });
    await waitUntil(() => instance.stateOf('node:2', 'node:2:cc37:ep0:currentValue')?.on === false);

    // Unsolicited Central Scene Notification pushed by node 2 emits `events.event`.
    await mockNode2.sendToController({
      type: MockZWaveFrameType.Request,
      repeaters: [],
      ackRequested: true,
      payload: new CentralSceneCCNotification({
        nodeId: 2,
        sequenceNumber: 1,
        sceneNumber: 1,
        keyAttribute: CentralSceneKeys.KeyPressed2x,
        slowRefresh: false,
      }),
    });
    await waitUntil(() =>
      events.pressed.some(
        (e) =>
          e.deviceKey === 'node:2' &&
          e.capabilityKey === 'node:2:cc91:ep0:scene:001' &&
          e.kind === 'double_pressed',
      ),
    );

    // Controller exposes only read-only pairing_open (no pairing buttons a member or automation could press).
    expect(zwave.single).toBe(true);
    const ctrlDev = devices.find((d) => d.key === CONTROLLER_DEVICE_KEY);
    expect(ctrlDev?.capabilities).toHaveLength(1);
    expect(ctrlDev?.capabilities[0]?.key).toBe(CONTROLLER_CAP_KEYS.pairingOpen);
    expect(ctrlDev?.capabilities[0]?.readOnly).toBe(true);
    expect(ctrlDev?.capabilities[0]?.meta.nameKey).toBe('pairing_open');
    expect(instance.stateOf(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.pairingOpen)?.value).toBe(false);
    expect(
      await instance.act({
        deviceKey: CONTROLLER_DEVICE_KEY,
        capabilityKey: CONTROLLER_CAP_KEYS.pairingOpen,
        kind: 'binary',
        action: { kind: 'press' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    // Instance removeDevice refuses removing the controller itself.
    expect(await instance.removeDevice?.(CONTROLLER_DEVICE_KEY, new AbortController().signal)).toMatchObject({
      outcome: 'refused',
    });

    // Instance beginSetup/continueSetup opens inclusion and abort stops it cleanly on real Driver.
    const pairAc = new AbortController();
    const p1 = await instance.beginSetup?.({ found: null, host: null }, pairAc.signal);
    expect(p1?.kind).toBe('step');
    if (p1?.kind === 'step') {
      const p2 = await instance.continueSetup?.(
        p1.state,
        { kind: 'form', values: { action: 'include' } },
        pairAc.signal,
      );
      expect(p2?.kind).toBe('step');
      expect(instance.stateOf(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.pairingOpen)?.value).toBe(true);
      pairAc.abort();
      await waitUntil(
        () => instance.stateOf(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.pairingOpen)?.value === false,
      );
    }

    // Verify door lock capability has doorKind: 'lock' for server door classification.
    const lockCap = devices.find((d) => d.key === 'node:3')?.capabilities.find((c) => c.kind === 'lock');
    expect(lockCap?.meta.doorKind).toBe('lock');
    expect(DoorLockMode.Secured).toBe(255);

    // Drop TCP bridge -> health drops to false, old serialBridge closes, actions fail not_answering ->
    // backoff timer reconnects -> health returns to true!
    bridge.dropClient();
    await waitUntil(() => events.healths.at(-1) === false && bridgeCloseCount >= 1);
    await new Promise((r) => setImmediate(r));

    const downAct = await instance.act({
      deviceKey: 'node:2',
      capabilityKey: 'node:2:cc37:ep0:currentValue',
      kind: 'switch',
      action: { kind: 'turn_off' },
    });
    expect(downAct).toMatchObject({ outcome: 'failed', errorCode: 'not_answering' });

    base.advance(100);
    await waitUntil(() => events.healths.at(-1) === true);
    expect(bridgeOpenCount).toBeGreaterThanOrEqual(2);

    // Stop tears down driver and closes serial bridge cleanly.
    await instance.stop();
    expect(bridgeCloseCount).toBe(bridgeOpenCount);

    // Security keys must never be written into zwave-js's cache files in ctx.dataDir.
    const cacheFiles = readdirSync(cacheDir);
    expect(cacheFiles.length).toBeGreaterThan(0);
    for (const file of cacheFiles) {
      const content = readFileSync(join(cacheDir, file), 'utf8').toLowerCase();
      for (const key of Object.values(config.securityKeys)) {
        if (key) expect(content).not.toContain(key.toLowerCase());
      }
    }

    const afterStop = await instance.act({
      deviceKey: 'node:2',
      capabilityKey: 'node:2:cc37:ep0:currentValue',
      kind: 'switch',
      action: { kind: 'turn_on' },
    });
    expect(afterStop).toMatchObject({ outcome: 'failed', errorCode: 'not_answering' });
  }, 20_000);

  it('connects to a typed TCP host:port without serialBridge and refuses non-tcp paths in the TCP-only binding', async () => {
    const tcpBinding = createTcpOnlySerialBinding();
    await expect(tcpBinding.createFactoryByPath('/dev/ttyUSB0')).rejects.toThrow('tcp://');
    expect(await tcpBinding.list()).toEqual([]);

    const bridge = await createFakeZwaveTcpBridge({ homeId: 0x55667788 });
    cleanups.push(() => bridge.close());

    const cacheDir = makeTempCacheDir();
    const base = fakeContext();
    const ctx: IntegrationContext = { ...base, dataDir: cacheDir }; // no serialBridge
    const events = recordEvents();

    const instance = await startZwaveInstance(
      ctx,
      {
        transport: { kind: 'tcp', host: '127.0.0.1', port: bridge.port },
        securityKeys: generateSecurityKeys(),
      },
      events,
      {
        driverOptions: {
          testingHooks: {
            skipFirmwareIdentification: true,
            skipNodeInterview: true,
            loadConfiguration: false,
          },
        },
      },
    );
    cleanups.push(() => instance.stop());

    expect(events.healths).toEqual([true]);
    expect(instance.devices().some((d) => d.key === CONTROLLER_DEVICE_KEY)).toBe(true);
    await instance.stop();
  }, 15_000);

  it('starts unhealthy when bridge is unreachable and recovers via backoff once reachable', async () => {
    // Pick a free port that is closed during initial start, then start the bridge? Even simpler:
    // use a serialBridge stub that fails on the first open and succeeds on the second.
    const bridge = await createFakeZwaveTcpBridge({ homeId: 0x99aabbcc });
    cleanups.push(() => bridge.close());

    const cacheDir = makeTempCacheDir();
    let attempt = 0;
    const base = fakeContext();
    const ctx: IntegrationContext = {
      ...base,
      dataDir: cacheDir,
      serialBridge: async () => {
        attempt++;
        if (attempt === 1) throw new Error('USB stick temporarily absent');
        return { port: bridge.port, close: async () => {} };
      },
    };
    const events = recordEvents();
    const instance = await startZwaveInstance(
      ctx,
      {
        transport: { kind: 'usb', path: '/dev/serial/by-id/usb-0658_0200-if00' },
        securityKeys: generateSecurityKeys(),
      },
      events,
      {
        driverOptions: {
          testingHooks: {
            skipFirmwareIdentification: true,
            skipNodeInterview: true,
            loadConfiguration: false,
          },
        },
        reconnectBaseMs: 50,
        reconnectMaxMs: 200,
      },
    );
    cleanups.push(() => instance.stop());

    expect(events.healths).toEqual([false]);
    base.advance(60);
    await waitUntil(() => events.healths.at(-1) === true);
    expect(attempt).toBe(2);
    await instance.stop();
  }, 15_000);

  it('closes driver and serialBridge when ctx.signal aborts', async () => {
    const bridge = await createFakeZwaveTcpBridge({ homeId: 0x11223344 });
    cleanups.push(() => bridge.close());

    const cacheDir = makeTempCacheDir();
    let bridgeClosed = false;
    const base = fakeContext();
    const ctx: IntegrationContext = {
      ...base,
      dataDir: cacheDir,
      serialBridge: async () => ({
        port: bridge.port,
        close: async () => {
          bridgeClosed = true;
        },
      }),
    };
    const events = recordEvents();
    await startZwaveInstance(
      ctx,
      {
        transport: { kind: 'usb', path: '/dev/serial/by-id/usb-0658_0200-if00' },
        securityKeys: generateSecurityKeys(),
      },
      events,
      {
        driverOptions: {
          testingHooks: {
            skipFirmwareIdentification: true,
            skipNodeInterview: true,
            loadConfiguration: false,
          },
        },
      },
    );
    expect(events.healths).toEqual([true]);

    base.abort();
    await waitUntil(() => bridgeClosed);
    expect(bridgeClosed).toBe(true);
  }, 15_000);
});
