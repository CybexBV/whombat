import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HouseCapabilityState, HouseServicePush, HouseServiceResponse } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  type AnyIntegration,
  defineIntegration,
  type InstanceEvents,
  type IntegrationInstance,
  type NativeActionRequest,
  type NativeDevice,
} from '../integrations/integration.js';
import { fakeContext } from '../integrations/testing.js';
import { HouseSocketServer } from '../socket/server.js';
import { loadSealingKey } from '../store/seal.js';
import { HouseStore } from '../store/store.js';
import { HouseHost } from './host.js';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function makeTempDir(prefix = 'house-host-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface TestClient {
  call(method: string, params?: unknown, v?: number): Promise<HouseServiceResponse>;
  pushes: HouseServicePush[];
  waitForPush(predicate: (p: HouseServicePush) => boolean, timeoutMs?: number): Promise<HouseServicePush>;
  close(): Promise<void>;
}

async function connectSocket(socketPath: string): Promise<TestClient> {
  const socket: Socket = createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });

  const pending = new Map<string, (res: HouseServiceResponse) => void>();
  const pushes: HouseServicePush[] = [];
  const pushWaiters: Array<{
    pred: (p: HouseServicePush) => boolean;
    resolve: (p: HouseServicePush) => void;
  }> = [];

  let buf = '';
  let seq = 0;

  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as HouseServiceResponse | HouseServicePush;
        if (msg.kind === 'res') {
          const r = pending.get(msg.id);
          if (r) {
            pending.delete(msg.id);
            r(msg);
          }
        } else if (msg.kind === 'push') {
          pushes.push(msg);
          for (let i = pushWaiters.length - 1; i >= 0; i -= 1) {
            const w = pushWaiters[i];
            if (w?.pred(msg)) {
              pushWaiters.splice(i, 1);
              w.resolve(msg);
            }
          }
        }
      }
      nl = buf.indexOf('\n');
    }
  });

  const client: TestClient = {
    pushes,
    call(method, params = {}, v = 1) {
      const id = `r-${++seq}`;
      return new Promise<HouseServiceResponse>((resolve, reject) => {
        const onClose = () => {
          pending.delete(id);
          reject(new Error('socket closed'));
        };
        socket.once('close', onClose);
        pending.set(id, (res) => {
          socket.off('close', onClose);
          resolve(res);
        });
        socket.write(`${JSON.stringify({ kind: 'req', id, v, method, params })}\n`);
      });
    },
    waitForPush(pred, timeoutMs = 2_000) {
      const hit = pushes.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise<HouseServicePush>((resolve, reject) => {
        const entry = {
          pred,
          resolve: (p: HouseServicePush) => {
            clearTimeout(t);
            resolve(p);
          },
        };
        const t = setTimeout(() => {
          const i = pushWaiters.indexOf(entry);
          if (i >= 0) pushWaiters.splice(i, 1);
          reject(new Error('timed out waiting for push'));
        }, timeoutMs);
        pushWaiters.push(entry);
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        if (socket.destroyed) return resolve();
        socket.once('close', () => resolve());
        socket.end();
      });
    },
  };
  cleanups.push(() => client.close());
  return client;
}

function makeFakeHueIntegration(
  hooks: {
    onStart?: (config: { host: string; appKey: string }, events: InstanceEvents) => void;
    onAct?: (req: NativeActionRequest) => void;
    failStart?: () => boolean;
  } = {},
): {
  integration: AnyIntegration;
  emitters: InstanceEvents[];
  actions: NativeActionRequest[];
  stopped: number[];
} {
  const emitters: InstanceEvents[] = [];
  const actions: NativeActionRequest[] = [];
  const stopped: number[] = [];

  const devices: NativeDevice[] = [
    {
      key: 'lamp-1',
      name: 'Reading Lamp',
      manufacturer: 'Signify',
      model: 'LCT015',
      suggestedRoom: 'Living Room',
      capabilities: [
        {
          key: 'light',
          kind: 'light',
          name: 'Reading Lamp',
          readOnly: false,
          meta: { supportsBrightness: true },
        },
        {
          key: 'cam',
          kind: 'camera',
          name: 'Porch Camera',
          readOnly: true,
          meta: {},
        },
      ],
    },
  ];
  const stateMap = new Map<string, HouseCapabilityState>([
    [
      'lamp-1:light',
      { available: true, stale: false, lastChanged: '2026-12-03T20:00:00.000Z', on: false, brightness: 50 },
    ],
  ]);

  const integration = defineIntegration({
    id: 'hue',
    configVersion: 2,
    sharing: 'shared',
    network: { mdns: ['_hue._tcp'], homePorts: [443] },
    configSchema: z.object({ host: z.string(), appKey: z.string() }),
    migrateConfig(fromVersion, raw) {
      if (fromVersion === 1 && raw && typeof raw === 'object') {
        const old = raw as { host: string; token: string };
        return { host: old.host, appKey: old.token };
      }
      return raw as { host: string; appKey: string };
    },
    async discover() {
      return [
        {
          integration: 'hue',
          key: 'bridge-1',
          name: 'Hue Bridge 1',
          model: 'BSB002',
          host: '192.0.2.10',
          port: 443,
          alreadySetUp: false,
        },
      ];
    },
    async beginSetup(_ctx, from) {
      const host = from.found?.host ?? from.host;
      if (!host) {
        return {
          kind: 'error',
          errorCode: 'not_found',
          detail: 'Host address required.',
          step: null,
          state: null,
        };
      }
      return {
        kind: 'step',
        step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
        state: { host, uniqueKey: from.found?.key ?? `host:${host}` },
      };
    },
    async continueSetup(_ctx, state, answer) {
      const s = state as { host: string; uniqueKey: string };
      if (answer.kind !== 'pressed') {
        return {
          kind: 'error',
          errorCode: 'button_not_pressed',
          detail: 'Press the link button first.',
          step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
          state,
        };
      }
      return {
        kind: 'done',
        config: { host: s.host, appKey: 'hue-app-secret-key' },
        title: 'Hue Bridge 1',
        uniqueKey: s.uniqueKey,
      };
    },
    async start(_ctx, config, events): Promise<IntegrationInstance> {
      if (hooks.failStart?.()) throw new Error('bridge unreachable');
      emitters.push(events);
      const idx = emitters.length - 1;
      hooks.onStart?.(config, events);
      return {
        devices: () => devices,
        stateOf: (d, c) => stateMap.get(`${d}:${c}`) ?? null,
        async act(req) {
          actions.push(req);
          hooks.onAct?.(req);
          if (req.action.kind === 'turn_on') {
            const next: HouseCapabilityState = {
              available: true,
              stale: false,
              lastChanged: '2026-12-03T20:05:00.000Z',
              on: true,
              brightness: req.action.brightness ?? 100,
            };
            stateMap.set(`${req.deviceKey}:${req.capabilityKey}`, next);
            events.state(req.deviceKey, req.capabilityKey, next);
          }
          return { outcome: 'done', errorCode: null, detail: null };
        },
        async still(d, c) {
          if (d === 'lamp-1' && c === 'cam') {
            return { contentType: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) };
          }
          return null;
        },
        async stop() {
          stopped.push(idx);
        },
      };
    },
    textKeys: ['hue.press_link'],
  });

  return { integration, emitters, actions, stopped };
}

describe('HouseHost and HouseSocketServer', () => {
  it('binds service token on first hello, rejects wrong/missing auth, accepts previous protocol version, and runs full setup + live pushes + act + still', async () => {
    const dir = makeTempDir();
    const stateDir = join(dir, 'state');
    const backupDir = join(dir, 'backup');
    const sock = join(dir, 'api.sock');
    const key = randomBytes(32);

    const fake = makeFakeHueIntegration();
    const store = new HouseStore({ stateDir, sealingKey: key });
    const host = new HouseHost({
      store,
      integrations: [fake.integration],
      backupDir,
      createContext: () => fakeContext(),
    });
    // Pretend server speaks v2 so we prove it accepts both v2 and v1 (previous version).
    const server = new HouseSocketServer({ host, protocolVersion: 2 });
    await server.listen(sock);
    host.setReady(true);
    await host.start();
    cleanups.push(async () => {
      await server.close();
      await host.stop();
      store.close();
    });

    const token = `whh_${'x'.repeat(40)}`;

    // 1. Unauthenticated request before hello is refused.
    const cUnauth = await connectSocket(sock);
    const noAuth = await cUnauth.call('status', {}, 2);
    expect(noAuth.ok).toBe(false);
    if (!noAuth.ok) expect(noAuth.error.code).toBe('unauthorized');

    // 2. Unsupported version is refused.
    const cBadVer = await connectSocket(sock);
    const badVer = await cBadVer.call('hello', { token, quarantined: false }, 99);
    expect(badVer.ok).toBe(false);
    if (!badVer.ok) expect(badVer.error.code).toBe('unsupported_version');

    // 3. First hello on fresh store binds the token hash and accepts v1 (previous version of v2).
    const client = await connectSocket(sock);
    const hello = await client.call('hello', { token, quarantined: false }, 1);
    expect(hello.ok).toBe(true);
    if (hello.ok) {
      expect(hello.result).toMatchObject({
        v: 1,
        ready: true,
        paused: false,
        storeVersion: 1,
        storeFloor: 1,
      });
    }

    // 4. Wrong token on another connection is refused.
    const cWrong = await connectSocket(sock);
    const wrong = await cWrong.call('hello', { token: `whh_${'y'.repeat(40)}`, quarantined: false }, 2);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error.code).toBe('unauthorized');

    // 5. Discover returns found bridge with alreadySetUp: false.
    const disc1 = await client.call('discover', {}, 1);
    expect(disc1.ok).toBe(true);
    if (disc1.ok) {
      const found = (disc1.result as { found: { key: string; alreadySetUp: boolean }[] }).found;
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ key: 'bridge-1', alreadySetUp: false });
    }

    // 6. Setup begin -> error retry -> continue done.
    const begin = await client.call(
      'setup.begin',
      {
        integration: 'hue',
        found: {
          integration: 'hue',
          key: 'bridge-1',
          name: 'Hue Bridge 1',
          model: 'BSB002',
          host: '192.0.2.10',
          port: 443,
          alreadySetUp: false,
        },
        host: null,
      },
      1,
    );
    expect(begin.ok).toBe(true);
    const setupId = (begin as { ok: true; result: { setupId: string } }).result.setupId;

    // Cancel a separate setup session cleanly.
    const beginCancel = await client.call(
      'setup.begin',
      { integration: 'hue', found: null, host: '192.0.2.11' },
      1,
    );
    expect(beginCancel.ok).toBe(true);
    const cancelId = (beginCancel as { ok: true; result: { setupId: string } }).result.setupId;
    const cancelled = await client.call('setup.cancel', { setupId: cancelId }, 1);
    expect(cancelled).toMatchObject({ ok: true, result: { cancelled: true } });

    // Retryable error keeps setup alive.
    const retryErr = await client.call(
      'setup.continue',
      { setupId, answer: { kind: 'pin', pin: '1234' } },
      1,
    );
    expect(retryErr.ok).toBe(true);
    if (retryErr.ok)
      expect(retryErr.result).toMatchObject({ kind: 'error', errorCode: 'button_not_pressed' });

    // Finish setup.
    const done = await client.call('setup.continue', { setupId, answer: { kind: 'pressed' } }, 1);
    expect(done.ok).toBe(true);
    const instanceId = (done as { ok: true; result: { kind: string; instanceId: string } }).result.instanceId;
    expect(instanceId).toMatch(/^hin_/);

    // Discovery now marks bridge-1 as alreadySetUp: true.
    const disc2 = await client.call('discover', {}, 1);
    expect(disc2.ok).toBe(true);
    if (disc2.ok) {
      expect((disc2.result as { found: { alreadySetUp: boolean }[] }).found[0]?.alreadySetUp).toBe(true);
    }

    // Devices RPC returns the live device and state.
    const devs = await client.call('devices', {}, 1);
    expect(devs.ok).toBe(true);
    if (devs.ok) {
      const insts = (
        devs.result as { instances: { instanceId: string; answering: boolean; devices: unknown[] }[] }
      ).instances;
      expect(insts).toHaveLength(1);
      expect(insts[0]).toMatchObject({ instanceId, answering: true });
      expect(insts[0]?.devices).toHaveLength(1);
    }

    // Act triggers the integration and pushes state_changed.
    const actRes = await client.call(
      'act',
      {
        instanceId,
        deviceKey: 'lamp-1',
        capabilityKey: 'light',
        kind: 'light',
        action: { kind: 'turn_on', brightness: 80 },
      },
      1,
    );
    expect(actRes).toMatchObject({ ok: true, result: { outcome: 'done', errorCode: null } });
    const statePush = await client.waitForPush(
      (p) => p.event === 'state_changed' && p.instanceId === instanceId && p.state.on === true,
    );
    expect(statePush.event).toBe('state_changed');

    // Event push & health push propagate over the socket.
    fake.emitters[0]?.event?.('lamp-1', 'light', { kind: 'pressed', at: 1_700_000_000_000 });
    const evPush = await client.waitForPush((p) => p.event === 'event' && p.instanceId === instanceId);
    expect(evPush).toMatchObject({ deviceKey: 'lamp-1', deviceEvent: { kind: 'pressed' } });

    // Still picture returns base64 bytes.
    const stillRes = await client.call('still', { instanceId, deviceKey: 'lamp-1', capabilityKey: 'cam' }, 1);
    expect(stillRes).toMatchObject({
      ok: true,
      result: {
        still: {
          contentType: 'image/jpeg',
          bytesBase64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
        },
      },
    });

    // Disable & enable instance.
    const disabled = await client.call('instance.disable', { instanceId }, 1);
    expect(disabled).toMatchObject({ ok: true, result: { instance: { enabled: false, answering: false } } });
    const actWhileDisabled = await client.call(
      'act',
      {
        instanceId,
        deviceKey: 'lamp-1',
        capabilityKey: 'light',
        kind: 'light',
        action: { kind: 'turn_off' },
      },
      1,
    );
    expect(actWhileDisabled).toMatchObject({
      ok: true,
      result: { outcome: 'failed', errorCode: 'not_answering' },
    });

    const enabled = await client.call('instance.enable', { instanceId }, 1);
    expect(enabled).toMatchObject({ ok: true, result: { instance: { enabled: true, answering: true } } });

    // Remove instance.
    const removed = await client.call('instance.remove', { instanceId }, 1);
    expect(removed).toMatchObject({ ok: true, result: { removed: true } });
    const statusAfter = await client.call('status', {}, 1);
    expect(statusAfter).toMatchObject({ ok: true, result: { instances: [] } });
  });

  it('migrates older instance configs on start, keeps cached devices before hub answers, and enforces restore pause until server clears quarantine', async () => {
    const dir = makeTempDir();
    const liveState = join(dir, 'live');
    const backupDir = join(dir, 'backup');
    const restoredState = join(dir, 'restored');
    const sock = join(dir, 'restored.sock');
    const key = randomBytes(32);
    const token = `whh_${'z'.repeat(40)}`;

    // Seed a store with a v1 config and cached device, then export it for restore.
    const seedStore = new HouseStore({ stateDir: liveState, sealingKey: key });
    seedStore.verifyOrBindServiceToken(token);
    seedStore.createInstance({
      id: 'hin_old',
      integration: 'hue',
      configVersion: 1,
      config: { host: '192.0.2.15', token: 'legacy-token' },
      title: 'Old Bridge',
      uniqueKey: 'bridge-old',
    });
    seedStore.saveInstanceDevices('hin_old', [
      {
        key: 'lamp-1',
        name: 'Cached Lamp',
        manufacturer: 'Signify',
        model: 'LCT015',
        suggestedRoom: 'Hall',
        capabilities: [
          {
            key: 'light',
            kind: 'light',
            name: 'Cached Lamp',
            readOnly: false,
            meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
          },
        ],
      },
    ]);
    seedStore.exportBackup(backupDir);
    seedStore.close();

    // Restore exported house.db + house.key onto a new state folder.
    mkdtempSync(join(dir, 'pad-'));
    const restoredKey = loadSealingKey(join(backupDir, 'house.key'));
    const migratedConfigs: { host: string; appKey: string }[] = [];
    const fake = makeFakeHueIntegration({
      onStart: (cfg) => migratedConfigs.push(cfg),
    });

    const restoredStore = new HouseStore({ stateDir: restoredState, sealingKey: restoredKey });
    restoredStore.close();
    copyFileSync(join(backupDir, 'house.db'), join(restoredState, 'house.db'));

    const store2 = new HouseStore({ stateDir: restoredState, sealingKey: restoredKey });
    const host = new HouseHost({
      store: store2,
      integrations: [fake.integration],
      backupDir: null,
      createContext: () => fakeContext(),
    });
    const server = new HouseSocketServer({ host });
    await server.listen(sock);
    host.setReady(true);
    await host.start();
    cleanups.push(async () => {
      await server.close();
      await host.stop();
      store2.close();
    });

    // Starts paused after restore: integration did NOT start yet!
    expect(host.paused).toBe(true);
    expect(migratedConfigs).toHaveLength(0);

    // Server connects while still quarantined: house service stays paused, shows cached devices, refuses act.
    const client = await connectSocket(sock);
    const helloQ = await client.call('hello', { token, quarantined: true });
    expect(helloQ).toMatchObject({ ok: true, result: { paused: true } });
    expect(migratedConfigs).toHaveLength(0);

    const devsWhilePaused = await client.call('devices', {});
    expect(devsWhilePaused.ok).toBe(true);
    if (devsWhilePaused.ok) {
      const insts = (
        devsWhilePaused.result as { instances: { answering: boolean; devices: { name: string }[] }[] }
      ).instances;
      expect(insts[0]?.answering).toBe(false);
      expect(insts[0]?.devices[0]?.name).toBe('Cached Lamp');
    }

    const actPaused = await client.call('act', {
      instanceId: 'hin_old',
      deviceKey: 'lamp-1',
      capabilityKey: 'light',
      kind: 'light',
      action: { kind: 'turn_on' },
    });
    expect(actPaused).toMatchObject({ ok: true, result: { outcome: 'failed', errorCode: 'not_allowed' } });
    expect(fake.actions).toHaveLength(0);

    // Server tells house service quarantine is released -> migrates v1 config to v2, starts instance, allows act!
    const unpaused = await client.call('quarantine', { paused: false });
    expect(unpaused).toMatchObject({ ok: true, result: { paused: false } });
    expect(migratedConfigs).toEqual([{ host: '192.0.2.15', appKey: 'legacy-token' }]);
    expect(store2.getInstance('hin_old')?.configVersion).toBe(2);

    const actLive = await client.call('act', {
      instanceId: 'hin_old',
      deviceKey: 'lamp-1',
      capabilityKey: 'light',
      kind: 'light',
      action: { kind: 'turn_on' },
    });
    expect(actLive).toMatchObject({ ok: true, result: { outcome: 'done', errorCode: null } });
  });

  it('assigns stable listenerPorts across restarts, forwards localAddress updates, and calls remove() only on instance removal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-host-hooks-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const key = randomBytes(32);

    const startedContexts: {
      host: string;
      listenerPorts: readonly number[] | undefined;
      localAddress: string | null | undefined;
    }[] = [];
    const stoppedCount = { n: 0 };
    const removedCalls: {
      config: { host: string };
      listenerPorts: readonly number[] | undefined;
      localAddress: string | null | undefined;
    }[] = [];

    const hookDef = defineIntegration({
      id: 'doorbird',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [80], listenerPorts: 2 },
      configSchema: z.object({ host: z.string() }),
      textKeys: ['doorbird.host'],
      async beginSetup(_ctx, from) {
        return {
          kind: 'done',
          config: { host: from.host ?? '192.0.2.50' },
          title: `DoorBird (${from.host ?? '192.0.2.50'})`,
          uniqueKey: from.host ?? '192.0.2.50',
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      async start(ctx, config, events) {
        startedContexts.push({
          host: config.host,
          listenerPorts: ctx.listenerPorts,
          localAddress: ctx.localAddress,
        });
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => {
            stoppedCount.n += 1;
          },
        };
      },
      async remove(ctx, config) {
        removedCalls.push({
          config,
          listenerPorts: ctx.listenerPorts,
          localAddress: ctx.localAddress,
        });
      },
    });

    const listenPorts = { first: 21000, last: 21049 };
    const sock1 = join(dir, 'house1.sock');
    const store1 = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
    const host1 = new HouseHost({
      store: store1,
      integrations: [hookDef],
      backupDir: null,
      listenPorts,
      localAddress: '192.0.2.5',
      createContext: () => fakeContext(),
    });
    expect(host1.ssdpLocalPort).toBe(21000);
    expect(host1.instanceListenPorts).toEqual({ first: 21001, last: 21049 });
    const server1 = new HouseSocketServer({ host: host1 });
    await server1.listen(sock1);
    host1.setReady(true);
    await host1.start();

    const token = `whh_${'p'.repeat(40)}`;
    const client1 = await connectSocket(sock1);
    await client1.call('hello', { token, quarantined: false, localAddress: '192.0.2.10' });

    const r1 = await client1.call('setup.begin', {
      integration: 'doorbird',
      found: null,
      host: '192.0.2.51',
    });
    const r2 = await client1.call('setup.begin', {
      integration: 'doorbird',
      found: null,
      host: '192.0.2.52',
    });
    const id1 = (r1 as { ok: true; result: { instanceId: string } }).result.instanceId;
    const id2 = (r2 as { ok: true; result: { instanceId: string } }).result.instanceId;

    // Port 21000 is reserved for SSDP searches; integrations receive 21001+.
    expect(startedContexts[0]).toEqual({
      host: '192.0.2.51',
      listenerPorts: [21001, 21002],
      localAddress: '192.0.2.10',
    });
    expect(startedContexts[1]).toEqual({
      host: '192.0.2.52',
      listenerPorts: [21003, 21004],
      localAddress: '192.0.2.10',
    });

    // Moving the network updates localAddress and restarts running instances with the same ports + new IP.
    const moved = await client1.call('network', { localAddress: '192.0.2.99' });
    expect(moved).toMatchObject({ ok: true, result: { localAddress: '192.0.2.99' } });
    expect(startedContexts.slice(2)).toEqual([
      { host: '192.0.2.51', listenerPorts: [21001, 21002], localAddress: '192.0.2.99' },
      { host: '192.0.2.52', listenerPorts: [21003, 21004], localAddress: '192.0.2.99' },
    ]);

    // Stopping the host for a restart calls stop() (NOT remove()), keeping ports persisted in SQLite.
    client1.close();
    await server1.close();
    await host1.stop();
    store1.close();
    expect(stoppedCount.n).toBeGreaterThanOrEqual(4);
    expect(removedCalls).toHaveLength(0);

    // Booting a fresh host on the same store reuses the exact same ports per instance.
    const sock2 = join(dir, 'house2.sock');
    const store2 = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
    const host2 = new HouseHost({
      store: store2,
      integrations: [hookDef],
      backupDir: null,
      listenPorts,
      localAddress: '192.0.2.99',
      createContext: () => fakeContext(),
    });
    const server2 = new HouseSocketServer({ host: host2 });
    await server2.listen(sock2);
    host2.setReady(true);
    await host2.start();
    cleanups.push(async () => {
      await server2.close();
      await host2.stop();
      store2.close();
    });

    expect(startedContexts.slice(4)).toEqual([
      { host: '192.0.2.51', listenerPorts: [21001, 21002], localAddress: '192.0.2.99' },
      { host: '192.0.2.52', listenerPorts: [21003, 21004], localAddress: '192.0.2.99' },
    ]);

    // Removing instance 1 calls def.remove(ctx, config) with its ports & config before deleting from SQLite.
    const client2 = await connectSocket(sock2);
    await client2.call('hello', { token, quarantined: false });
    const removed = await client2.call('instance.remove', { instanceId: id1 });
    expect(removed).toMatchObject({ ok: true, result: { removed: true } });
    expect(removedCalls).toEqual([
      {
        config: { host: '192.0.2.51' },
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.99',
      },
    ]);
    expect(store2.getInstance(id1)).toBeNull();
    expect(store2.getInstancePorts(id1)).toEqual([]);
    // Ports 21001-21002 are now freed while instance 2 keeps 21003-21004.
    expect(store2.getInstancePorts(id2)).toEqual([21003, 21004]);
    client2.close();
  });

  it('backs ctx.store with sealed SQLite KV, enforces remove timeout, and limits Matter to one instance per box', async () => {
    const dir = makeTempDir();
    const key = randomBytes(32);
    const kvSnapshots: string[] = [];
    let removeAborted = false;

    const matterDef = defineIntegration({
      id: 'matter',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [5540], udpListen: [{ port: 5541 }] },
      configSchema: z.object({ fabricLabel: z.string() }),
      async discover() {
        return [
          {
            integration: 'matter',
            key: 'fabric-a',
            name: 'Matter Fabric',
            model: null,
            host: null,
            port: 5540,
            alreadySetUp: false,
          },
        ];
      },
      async beginSetup(ctx, from) {
        // Persist operational state during setup to verify staging flush into sealed SQLite.
        await ctx.store?.set('fabric/seed', 'commissioned-during-setup');
        return {
          kind: 'done',
          config: { fabricLabel: from.host ?? 'home-fabric' },
          title: 'Matter',
          uniqueKey: `matter:${from.host ?? 'primary'}`,
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      async start(ctx, _config, events) {
        const seed = await ctx.store?.get('fabric/seed');
        const counter = Number((await ctx.store?.get('starts')) ?? '0') + 1;
        await ctx.store?.set('starts', String(counter));
        kvSnapshots.push(`${seed ?? 'none'}:${counter}`);
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => undefined,
        };
      },
      async remove(ctx) {
        // Deliberately hang until the host's remove timeout aborts ctx.signal.
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener(
            'abort',
            () => {
              removeAborted = true;
              resolve();
            },
            { once: true },
          );
        });
      },
      textKeys: [],
    });

    const store1 = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
    const host1 = new HouseHost({
      store: store1,
      integrations: [matterDef],
      backupDir: null,
      removeTimeoutMs: 40,
      createContext: () => fakeContext(),
    });
    await host1.start();

    // First Matter instance succeeds and flushes staged KV into sealed SQLite.
    const first = await host1.beginSetup({ integration: 'matter', found: null, host: 'fabric-1' });
    expect(first.kind).toBe('done');
    const id1 = (first as { kind: 'done'; instanceId: string }).instanceId;
    expect(kvSnapshots).toEqual(['commissioned-during-setup:1']);

    // Second Matter instance is refused immediately with already_set_up (even with a different uniqueKey).
    const second = await host1.beginSetup({ integration: 'matter', found: null, host: 'fabric-2' });
    expect(second).toMatchObject({ kind: 'error', errorCode: 'already_set_up', step: null });

    // Discovery also reports Matter as alreadySetUp.
    const disc = await host1.discover({ integration: 'matter' });
    expect(disc.found[0]?.alreadySetUp).toBe(true);

    // Restarting host preserves ctx.store KV across restarts.
    await host1.stop();
    store1.close();

    const store2 = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
    const host2 = new HouseHost({
      store: store2,
      integrations: [matterDef],
      backupDir: null,
      removeTimeoutMs: 40,
      createContext: () => fakeContext(),
    });
    await host2.start();
    cleanups.push(async () => {
      await host2.stop();
      store2.close();
    });
    expect(kvSnapshots).toEqual(['commissioned-during-setup:1', 'commissioned-during-setup:2']);

    // Removing with a hanging remove() hits the time limit, aborts ctx.signal, deletes config & KV.
    const removed = await host2.removeInstance(id1);
    expect(removed).toEqual({ removed: true });
    expect(removeAborted).toBe(true);
    expect(store2.getInstance(id1)).toBeNull();
    expect(await store2.instanceStore(id1).list()).toEqual([]);

    // Once removed, a fresh Matter instance can be set up again.
    const third = await host2.beginSetup({ integration: 'matter', found: null, host: 'fabric-3' });
    expect(third.kind).toBe('done');
  });

  it('gives network.serial integrations serialDevices, serialBridge, and a 0700 dataDir kept in backup and removed with the instance', async () => {
    const dir = makeTempDir();
    const stateDir = join(dir, 'state');
    const backupDir = join(dir, 'backup');
    const key = randomBytes(32);

    const seenStartDataDirs: (string | undefined)[] = [];
    const seenRemoveDataDirs: (string | undefined)[] = [];
    let nonSerialHadSerialHelpers = false;
    let bridgePortUsed = 0;

    const zigbeeDef = defineIntegration({
      id: 'zigbee',
      configVersion: 1,
      sharing: 'takeover',
      network: { homePorts: [], serial: true },
      configSchema: z.object({ port: z.string() }),
      async discover(ctx) {
        const sticks = (await ctx.serialDevices?.()) ?? [];
        return sticks.map((s) => ({
          integration: 'zigbee',
          key: s.path,
          name: s.product ?? 'Zigbee stick',
          model: s.product,
          host: null,
          port: null,
          alreadySetUp: false,
        }));
      },
      async beginSetup(ctx, from) {
        expect(typeof ctx.serialDevices).toBe('function');
        expect(typeof ctx.serialBridge).toBe('function');
        expect(ctx.dataDir).toBeTruthy();
        if (ctx.dataDir) {
          writeFileSync(join(ctx.dataDir, 'coordinator_backup.json'), '{"panId":1234}');
        }
        return {
          kind: 'done',
          config: { port: from.host ?? '/dev/serial/by-id/usb-fake-zigbee' },
          title: 'Zigbee',
          uniqueKey: 'zigbee-stick-1',
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      async start(ctx, config, events) {
        seenStartDataDirs.push(ctx.dataDir);
        const bridge = await ctx.serialBridge?.(config.port, { baudRate: 115200 });
        bridgePortUsed = bridge?.port ?? 0;
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => {
            await bridge?.close();
          },
        };
      },
      async remove(ctx) {
        seenRemoveDataDirs.push(ctx.dataDir);
      },
      textKeys: [],
    });

    const hueDef = defineIntegration({
      id: 'hue',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [443] },
      configSchema: z.object({ host: z.string() }),
      async beginSetup() {
        return {
          kind: 'done',
          config: { host: '192.0.2.10' },
          title: 'Hue',
          uniqueKey: 'hue-non-serial',
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      async start(ctx, _config, events) {
        if (ctx.serialDevices || ctx.serialBridge || ctx.dataDir) {
          nonSerialHadSerialHelpers = true;
        }
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => undefined,
        };
      },
      textKeys: [],
    });

    const { PassThrough } = await import('node:stream');
    const store = new HouseStore({ stateDir, sealingKey: key });
    const host = new HouseHost({
      store,
      integrations: [zigbeeDef, hueDef],
      backupDir,
      serial: {
        list: { byIdDir: join(dir, 'empty-by-id') },
        bridge: {
          configureTty: async () => undefined,
          openDevice: () => {
            const pt = new PassThrough();
            return { readable: pt, writable: pt, close: () => pt.destroy() };
          },
        },
      },
      createContext: () => fakeContext(),
    });
    await host.start();
    cleanups.push(async () => {
      await host.stop();
      store.close();
    });

    // Non-serial integration gets neither serial helpers nor a dataDir.
    const hueTurn = await host.beginSetup({ integration: 'hue', found: null, host: null });
    expect(hueTurn.kind).toBe('done');
    expect(nonSerialHadSerialHelpers).toBe(false);

    // Serial integration gets a 0700 dataDir carrying files staged during setup, plus serialBridge.
    const zigTurn = await host.beginSetup({ integration: 'zigbee', found: null, host: null });
    expect(zigTurn.kind).toBe('done');
    const zigId = (zigTurn as { kind: 'done'; instanceId: string }).instanceId;

    const expectedDir = join(stateDir, 'data', zigId);
    expect(seenStartDataDirs).toEqual([expectedDir]);
    expect(statSync(expectedDir).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(expectedDir, 'coordinator_backup.json'), 'utf8')).toBe('{"panId":1234}');
    expect(bridgePortUsed).toBeGreaterThanOrEqual(21100);
    expect(bridgePortUsed).toBeLessThanOrEqual(21131);

    // Export backup writes `data.tar` with `dataSha256` and `checkpointId` in `manifest.json`.
    const exported = host.exportBackup('ck_host_1');
    expect(existsSync(join(backupDir, 'data.tar'))).toBe(true);
    expect(exported.dataSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(exported.checkpointId).toBe('ck_host_1');
    const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(manifest).toMatchObject({
      format: 'whombat.house-backup/1',
      dataSha256: exported.dataSha256,
      checkpointId: 'ck_host_1',
    });

    // Removal calls remove(ctx, config) with dataDir still present, then deletes dataDir.
    await host.removeInstance(zigId);
    expect(seenRemoveDataDirs).toEqual([expectedDir]);
    expect(existsSync(expectedDir)).toBe(false);
  });

  it('validates, enforces identity invariance, never logs secrets, re-seals, and rate-limits live events.config updates without restarting the instance', async () => {
    const dir = makeTempDir();
    const stateDir = join(dir, 'state');
    const key = randomBytes(32);
    let clock = Date.UTC(2026, 11, 3, 20, 0, 0);
    let starts = 0;
    let stops = 0;
    const liveEvents: InstanceEvents[] = [];
    const seenStartHosts: string[] = [];
    const loggedEntries: { msg: string; fields?: Record<string, unknown> }[] = [];

    const motionDef = defineIntegration({
      id: 'motionblinds',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [32100], udpListen: [{ port: 32101, multicast: '238.0.0.18' }] },
      configSchema: z.object({
        host: z.string().min(1),
        gatewayMac: z.string().min(1),
        key: z.string().min(1),
      }),
      async beginSetup() {
        return {
          kind: 'done',
          config: { host: '192.0.2.40', gatewayMac: 'aa:bb:cc:dd:ee:ff', key: 'mb-secret-key-xyz' },
          title: 'Motion Blinds Gateway',
          uniqueKey: 'aabbccddeeff',
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      async start(_ctx, config, events) {
        starts += 1;
        seenStartHosts.push(config.host);
        liveEvents.push(events);
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => {
            stops += 1;
          },
        };
      },
      textKeys: [],
    });

    const store1 = new HouseStore({ stateDir, sealingKey: key, now: () => clock });
    const host1 = new HouseHost({
      store: store1,
      integrations: [motionDef],
      backupDir: null,
      now: () => clock,
      log: {
        info(msg, fields) {
          loggedEntries.push({ msg, fields });
        },
        warn(msg, fields) {
          loggedEntries.push({ msg, fields });
        },
        error(msg, fields) {
          loggedEntries.push({ msg, fields });
        },
      },
      createContext: () => fakeContext(),
    });
    await host1.start();

    const turn = await host1.beginSetup({ integration: 'motionblinds', found: null, host: null });
    expect(turn.kind).toBe('done');
    const instId = (turn as { kind: 'done'; instanceId: string }).instanceId;
    expect(starts).toBe(1);
    expect(stops).toBe(0);

    // Invalid config is dropped without altering stored config or consuming the rate limit.
    liveEvents[0]?.config?.({ host: '', gatewayMac: 'aa:bb:cc:dd:ee:ff', key: 123 });
    expect(store1.unsealInstanceConfig(instId)?.config).toEqual({
      host: '192.0.2.40',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(loggedEntries.some((e) => e.msg.includes('failed validation'))).toBe(true);

    // Attempting to alter gatewayMac or secret key is refused as an identity change (does not consume rate limit).
    liveEvents[0]?.config?.({
      host: '192.0.2.41',
      gatewayMac: '11:22:33:44:55:66',
      key: 'mb-secret-key-xyz',
    });
    liveEvents[0]?.config?.({ host: '192.0.2.41', gatewayMac: 'aa:bb:cc:dd:ee:ff', key: 'hijacked-key' });
    expect(store1.unsealInstanceConfig(instId)?.config).toEqual({
      host: '192.0.2.40',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(loggedEntries.some((e) => e.msg.includes('alter instance identity'))).toBe(true);

    // First valid DHCP host change (same gatewayMac & key) is re-sealed and persisted without restarting.
    liveEvents[0]?.config?.({
      host: '192.0.2.41',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(store1.unsealInstanceConfig(instId)?.config).toEqual({
      host: '192.0.2.41',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(starts).toBe(1);
    expect(stops).toBe(0);

    // A second update within 60 s is rate-limited and dropped.
    clock += 30_000;
    liveEvents[0]?.config?.({
      host: '192.0.2.42',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(store1.unsealInstanceConfig(instId)?.config).toEqual({
      host: '192.0.2.41',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(loggedEntries.some((e) => e.msg.includes('rate-limited'))).toBe(true);

    // After 60 s elapses, the next valid update is stored cleanly without restarting.
    clock += 30_000;
    liveEvents[0]?.config?.({
      host: '192.0.2.43',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(store1.unsealInstanceConfig(instId)?.config).toEqual({
      host: '192.0.2.43',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'mb-secret-key-xyz',
    });
    expect(starts).toBe(1);
    expect(stops).toBe(0);

    // No config secret or field value was ever written to logs.
    const serializedLogs = JSON.stringify(loggedEntries);
    expect(serializedLogs).not.toContain('mb-secret-key-xyz');
    expect(serializedLogs).not.toContain('hijacked-key');
    expect(serializedLogs).not.toContain('aa:bb:cc:dd:ee:ff');
    expect(serializedLogs).not.toContain('192.0.2.41');

    // Restarting the host boots the instance with the persisted updated config.
    await host1.stop();
    store1.close();

    const store2 = new HouseStore({ stateDir, sealingKey: key, now: () => clock });
    const host2 = new HouseHost({
      store: store2,
      integrations: [motionDef],
      backupDir: null,
      now: () => clock,
      createContext: () => fakeContext(),
    });
    await host2.start();
    cleanups.push(async () => {
      await host2.stop();
      store2.close();
    });
    expect(seenStartHosts).toEqual(['192.0.2.40', '192.0.2.43']);
  });

  it('routes setups for a single integration to its running instance, passes meta nameKey/haDomain unchanged, and calls removeDevice on device.remove', async () => {
    const dir = makeTempDir();
    const stateDir = join(dir, 'state');
    const sock = join(dir, 'single.sock');
    const key = randomBytes(32);

    const pairedNodes: NativeDevice[] = [];
    const removedDeviceKeys: string[] = [];
    let instanceSetupBegins = 0;
    let instanceSetupContinues = 0;

    const matterSingleDef = defineIntegration({
      id: 'matter',
      configVersion: 1,
      sharing: 'shared',
      single: true,
      network: { homePorts: [5540], udpListen: [{ port: 5541 }] },
      configSchema: z.object({ fabricName: z.string() }),
      async discover() {
        return [
          {
            integration: 'matter',
            key: 'commissionable-node-2',
            name: 'Kitchen Plug',
            model: 'Matter Plug',
            host: null,
            port: 5540,
            alreadySetUp: false,
          },
        ];
      },
      async beginSetup() {
        return {
          kind: 'done',
          config: { fabricName: 'home' },
          title: 'Matter',
          uniqueKey: 'matter-fabric',
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      async start(_ctx, _config, events) {
        events.health(true);
        return {
          devices: () => [...pairedNodes],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          async beginSetup(from) {
            instanceSetupBegins += 1;
            return {
              kind: 'step',
              step: { kind: 'pin', stepKey: 'matter.pairing_code', length: 6 },
              state: { host: from.host, key: from.found?.key ?? 'node-2' },
            };
          },
          async continueSetup(state, answer) {
            instanceSetupContinues += 1;
            const s = state as { key: string };
            if (answer.kind !== 'pin' || answer.pin !== '123456') {
              return {
                kind: 'error',
                errorCode: 'failed',
                detail: null,
                step: { kind: 'pin', stepKey: 'matter.pairing_code', length: 6 },
                state,
              };
            }
            pairedNodes.push({
              key: s.key,
              name: 'Kitchen Plug',
              manufacturer: 'Example',
              model: 'P1',
              suggestedRoom: 'Kitchen',
              capabilities: [
                {
                  key: 'power',
                  kind: 'sensor',
                  name: 'Power',
                  readOnly: true,
                  meta: {
                    deviceClass: 'power',
                    unit: 'W',
                    nameKey: 'power',
                    nameNumber: 1,
                    phase: 'L1',
                  },
                },
                {
                  key: 'led_mode',
                  kind: 'switch',
                  name: 'LED mode',
                  readOnly: false,
                  meta: { haDomain: 'select', options: ['on', 'off'] },
                },
              ],
            });
            events.devices([...pairedNodes]);
            return {
              kind: 'done',
              config: {},
              title: 'Matter',
              uniqueKey: 'matter-fabric',
            };
          },
          async removeDevice(deviceKey) {
            removedDeviceKeys.push(deviceKey);
            const idx = pairedNodes.findIndex((d) => d.key === deviceKey);
            if (idx >= 0) pairedNodes.splice(idx, 1);
            events.devices([...pairedNodes]);
          },
          stop: async () => undefined,
        };
      },
      textKeys: ['matter.pairing_code'],
    });

    const store = new HouseStore({ stateDir, sealingKey: key });
    const host = new HouseHost({
      store,
      integrations: [matterSingleDef],
      backupDir: null,
      createContext: () => fakeContext(),
    });
    const server = new HouseSocketServer({ host });
    await server.listen(sock);
    host.setReady(true);
    await host.start();
    cleanups.push(async () => {
      await server.close();
      await host.stop();
      store.close();
    });

    const client = await connectSocket(sock);
    cleanups.push(() => client.close());
    await client.call('hello', { token: `whh_${'m'.repeat(40)}`, quarantined: false });

    // First setup creates the single Matter instance.
    const first = await client.call('setup.begin', { integration: 'matter', found: null, host: null });
    expect(first).toMatchObject({ ok: true, result: { kind: 'done' } });
    const instanceId = (first as { ok: true; result: { instanceId: string } }).result.instanceId;
    expect(host.status().instances).toHaveLength(1);

    // Discovery keeps new uncommissioned Matter devices alreadySetUp: false because the running instance handles setup.
    const disc = await client.call('discover', { integration: 'matter' });
    expect(disc).toMatchObject({
      ok: true,
      result: { found: [{ key: 'commissionable-node-2', alreadySetUp: false }] },
    });

    // Second setup routes through the running instance's beginSetup + continueSetup and does NOT create a second instance.
    const step = await client.call('setup.begin', {
      integration: 'matter',
      found: {
        integration: 'matter',
        key: 'commissionable-node-2',
        name: 'Kitchen Plug',
        model: 'Matter Plug',
        host: null,
        port: 5540,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(step).toMatchObject({ ok: true, result: { kind: 'step', step: { kind: 'pin' } } });
    const setupId = (step as { ok: true; result: { setupId: string } }).result.setupId;

    const paired = await client.call('setup.continue', {
      setupId,
      answer: { kind: 'pin', pin: '123456' },
    });
    expect(paired).toMatchObject({ ok: true, result: { kind: 'done', instanceId } });
    expect(instanceSetupBegins).toBe(1);
    expect(instanceSetupContinues).toBe(1);
    expect(host.status().instances).toHaveLength(1);

    // Capability meta (nameKey, nameNumber, phase, haDomain, options) passes through unchanged.
    const devs = host.devices(instanceId).instances[0]?.devices ?? [];
    expect(devs).toHaveLength(1);
    expect(devs[0]?.capabilities[0]?.meta).toMatchObject({
      deviceClass: 'power',
      unit: 'W',
      nameKey: 'power',
      nameNumber: 1,
      phase: 'L1',
    });
    expect(devs[0]?.capabilities[1]?.meta).toMatchObject({
      haDomain: 'select',
      options: ['on', 'off'],
    });

    // Removing one device calls instance.removeDevice(deviceKey) and prunes it from the host.
    const removedDev = await client.call('device.remove', {
      instanceId,
      deviceKey: 'commissionable-node-2',
    });
    expect(removedDev).toMatchObject({
      ok: true,
      result: { removed: true, outcome: 'unpaired', detail: null },
    });
    expect(removedDeviceKeys).toEqual(['commissionable-node-2']);
    expect(host.devices(instanceId).instances[0]?.devices).toEqual([]);
  });

  it('repairs an existing instance in place, forwards hintKey on errors, aborts single-instance setup on cancel, and distinguishes unpaired/forgotten/refused on device.remove', async () => {
    const dir = makeTempDir('whombat-house-repair-');
    const store = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: randomBytes(32) });

    let starts = 0;
    let lastStartedKey: string | null = null;
    let instanceSetupSignalAborted = false;
    const devices: NativeDevice[] = [
      {
        key: 'node-1',
        name: 'Hall Plug',
        manufacturer: null,
        model: null,
        suggestedRoom: null,
        capabilities: [],
      },
      {
        key: 'node-2',
        name: 'Silent Sensor',
        manufacturer: null,
        model: null,
        suggestedRoom: null,
        capabilities: [],
      },
      {
        key: 'node-3',
        name: 'Locked Valve',
        manufacturer: null,
        model: null,
        suggestedRoom: null,
        capabilities: [],
      },
    ];

    const integ = defineIntegration({
      id: 'hue',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [443] },
      configSchema: z.object({ host: z.string(), key: z.string() }),
      textKeys: ['hue.enter_host', 'hue.press_link', 'hue.hint.press_first'],
      async beginSetup(_ctx, from) {
        return {
          kind: 'step',
          step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
          state: { host: from.host ?? '192.0.2.50' },
        };
      },
      async continueSetup(_ctx, state, answer) {
        const s = state as { host: string };
        if (answer.kind === 'pin' && answer.pin === '0000') {
          return {
            kind: 'error',
            errorCode: 'wrong_code',
            hintKey: 'hue.hint.press_first',
            detail: 'Bridge rejected code',
            step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
            state: s,
          };
        }
        return {
          kind: 'done',
          config: { host: s.host, key: `key-${starts + 1}` },
          title: 'Hue Bridge',
          uniqueKey: 'bridge-repair-1',
        };
      },
      async start(_ctx, config, events) {
        starts += 1;
        lastStartedKey = config.key;
        if (starts === 1) {
          events.health(false, 'auth_revoked');
        } else {
          events.health(true);
        }
        return {
          devices: () => [...devices],
          stateOf: () => null,
          async act() {
            return { outcome: 'done', errorCode: null, detail: null };
          },
          async beginSetup(_from, signal) {
            signal?.addEventListener('abort', () => {
              instanceSetupSignalAborted = true;
            });
            return {
              kind: 'step',
              step: { kind: 'pairing_window', stepKey: 'hue.press_link', seconds: 60 },
              state: {},
            };
          },
          async continueSetup() {
            return { kind: 'done', config: {}, title: 'Hue Bridge', uniqueKey: 'bridge-repair-1' };
          },
          async removeDevice(deviceKey) {
            if (deviceKey === 'node-1') {
              const idx = devices.findIndex((d) => d.key === deviceKey);
              if (idx >= 0) devices.splice(idx, 1);
              return { outcome: 'unpaired' };
            }
            if (deviceKey === 'node-2') {
              const idx = devices.findIndex((d) => d.key === deviceKey);
              if (idx >= 0) devices.splice(idx, 1);
              return { outcome: 'forgotten' };
            }
            return { outcome: 'refused', detail: 'Device is busy updating firmware.' };
          },
          async stop() {},
        };
      },
    });

    const singleInteg = defineIntegration({
      id: 'zigbee',
      single: true,
      configVersion: 1,
      sharing: 'takeover',
      network: { homePorts: [] },
      configSchema: z.object({ port: z.string() }),
      textKeys: ['zigbee.pairing'],
      async beginSetup() {
        return { kind: 'done', config: { port: '/dev/null' }, title: 'Zigbee', uniqueKey: 'zb-1' };
      },
      async continueSetup() {
        return { kind: 'done', config: { port: '/dev/null' }, title: 'Zigbee', uniqueKey: 'zb-1' };
      },
      async start() {
        return {
          devices: () => [],
          stateOf: () => null,
          async act() {
            return { outcome: 'done', errorCode: null, detail: null };
          },
          async beginSetup(_from, signal) {
            signal?.addEventListener('abort', () => {
              instanceSetupSignalAborted = true;
            });
            return {
              kind: 'step',
              step: { kind: 'pairing_window', stepKey: 'zigbee.pairing', seconds: 60 },
              state: {},
            };
          },
          async continueSetup() {
            return { kind: 'done', config: {}, title: 'Zigbee', uniqueKey: 'zb-1' };
          },
          async stop() {},
        };
      },
    });

    const host = new HouseHost({ store, integrations: [integ, singleInteg], backupDir: null });
    await host.start();
    try {
      // Initial setup starts with auth_revoked health reason.
      const first = await host.beginSetup({ integration: 'hue', found: null, host: '192.0.2.50' });
      expect(first.kind).toBe('step');
      const errTurn = await host.continueSetup({
        setupId: first.setupId,
        answer: { kind: 'pin', pin: '0000' },
      });
      expect(errTurn).toMatchObject({
        kind: 'error',
        errorCode: 'wrong_code',
        hintKey: 'hue.hint.press_first',
        detail: 'Bridge rejected code',
      });
      const done = await host.continueSetup({ setupId: first.setupId, answer: { kind: 'pressed' } });
      expect(done.kind).toBe('done');
      const instanceId = (done as { kind: 'done'; instanceId: string }).instanceId;

      expect(host.status().instances[0]).toMatchObject({
        id: instanceId,
        answering: false,
        reason: 'auth_revoked',
        canRemoveDevice: true,
      });

      // Repair re-uses the same instanceId, updates sealed config in place, and clears auth_revoked.
      const repairBegin = await host.beginSetup({
        integration: 'hue',
        found: null,
        host: '192.0.2.50',
        repairInstanceId: instanceId,
      });
      expect(repairBegin.kind).toBe('step');
      const repairDone = await host.continueSetup({
        setupId: repairBegin.setupId,
        answer: { kind: 'pressed' },
      });
      expect(repairDone).toMatchObject({ kind: 'done', instanceId });
      expect(host.status().instances).toHaveLength(1);
      expect(lastStartedKey).toBe('key-2');
      expect(host.status().instances[0]).toMatchObject({ id: instanceId, answering: true });
      expect(host.status().instances[0]?.reason).toBeUndefined();

      // Device removal outcomes: refused leaves device intact; forgotten and unpaired prune it.
      const refused = await host.removeDevice(instanceId, 'node-3');
      expect(refused).toEqual({
        removed: false,
        outcome: 'refused',
        detail: 'Device is busy updating firmware.',
      });
      expect(host.devices(instanceId).instances[0]?.devices.map((d) => d.key)).toContain('node-3');

      const forgotten = await host.removeDevice(instanceId, 'node-2');
      expect(forgotten).toEqual({ removed: true, outcome: 'forgotten', detail: null });
      expect(host.devices(instanceId).instances[0]?.devices.map((d) => d.key)).not.toContain('node-2');

      const unpaired = await host.removeDevice(instanceId, 'node-1');
      expect(unpaired).toEqual({ removed: true, outcome: 'unpaired', detail: null });
      expect(host.devices(instanceId).instances[0]?.devices.map((d) => d.key)).toEqual(['node-3']);

      // Cancelling an add-device setup on a single integration aborts its AbortSignal.
      await host.beginSetup({ integration: 'zigbee', found: null, host: null });
      const addDev = await host.beginSetup({ integration: 'zigbee', found: null, host: null });
      expect(addDev.kind).toBe('step');
      expect(instanceSetupSignalAborted).toBe(false);
      expect(host.cancelSetup(addDev.setupId)).toEqual({ cancelled: true });
      expect(instanceSetupSignalAborted).toBe(true);
    } finally {
      await host.stop();
      store.close();
    }
  });
});
