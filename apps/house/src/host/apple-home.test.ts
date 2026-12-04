import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EMPTY_APPLE_HOME_PICKS,
  type HouseAppleHomeSnapshot,
  type HouseCapability,
  type HouseDevice,
  type HouseServicePush,
  type HouseServiceResponse,
} from '@whombat/core';
import { Characteristic, type HAPConnection, Service } from 'hap-nodejs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as homekit from '../homekit/index.js';
import { HouseSocketServer } from '../socket/server.js';
import type { ServiceKv } from '../store/store.js';
import { HouseStore } from '../store/store.js';
import { AppleHomeHost, type AppleHomeHostOptions } from './apple-home.js';
import { HouseHost } from './host.js';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

const HAP_CONNECTION = { sessionID: 'test-session' } as unknown as HAPConnection;
const SILENT = { info() {}, warn() {}, error() {} };

function memoryKv(): ServiceKv & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: (key) => map.get(key) ?? null,
    set: (key, value) => {
      map.set(key, value);
    },
    delete: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
}

function cap(deviceId: string, id: string, kind: HouseCapability['kind'], state: Record<string, unknown>) {
  return {
    id,
    deviceId,
    kind,
    name: kind,
    available: true,
    readOnly: false,
    seenWith: kind === 'lock' ? 'doors' : 'see',
    actedWith: kind === 'lock' ? 'doors' : 'use',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
    source: {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: id,
      deviceExternalId: deviceId,
      entityId: null,
      unregistered: false,
      ambiguous: false,
    },
    state: { available: true, stale: false, lastChanged: '2026-12-01T09:00:00.000Z', ...state },
  } as HouseCapability;
}

function device(
  id: string,
  name: string,
  capabilities: HouseCapability[],
  deviceClass = 'everyday',
): HouseDevice {
  return {
    id,
    placement: 'room',
    roomId: 'hrm_kitchen',
    name,
    deviceClass,
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: id,
      deviceExternalId: id,
      entityId: null,
      unregistered: false,
      ambiguous: false,
    },
    capabilities,
  } as HouseDevice;
}

const SWITCH = device('hdv_switch', 'Kettle', [cap('hdv_switch', 'hcp_switch', 'switch', { on: false })]);
const LOCK = device(
  'hdv_lock',
  'Front door',
  [cap('hdv_lock', 'hcp_lock', 'lock', { locked: true })],
  'door',
);

function house(devices: HouseDevice[] = [SWITCH]): HouseAppleHomeSnapshot {
  return {
    houseName: 'Elm Street',
    temperatureUnit: 'C',
    climateLimits: null,
    rooms: [
      {
        id: 'hrm_kitchen',
        groupId: 'hgp_down',
        name: 'Kitchen',
        icon: null,
        position: 0,
        externalAreaId: null,
      },
    ],
    devices,
  } as HouseAppleHomeSnapshot;
}

const PICKS = { ...EMPTY_APPLE_HOME_PICKS, exposedDeviceIds: ['hdv_switch'] };

/** The real bridge module, keeping hold of each bridge and in-memory transport it makes. */
function trackedHomeKit() {
  const bridges: ReturnType<typeof homekit.createHomeKitBridge>[] = [];
  const transports: homekit.MemoryHomeKitTransport[] = [];
  const load = vi.fn(async () => ({
    ...homekit,
    createHomeKitBridge: (options: Parameters<typeof homekit.createHomeKitBridge>[0]) => {
      const bridge = homekit.createHomeKitBridge(options);
      bridges.push(bridge);
      return bridge;
    },
  }));
  const transport = () => {
    const t = homekit.createMemoryTransport();
    transports.push(t);
    return t;
  };
  return { load, transport, bridges, transports };
}

function makeHost(overrides: Partial<AppleHomeHostOptions> = {}) {
  const tracked = trackedHomeKit();
  const pushes: Parameters<AppleHomeHostOptions['emit']>[0][] = [];
  const storage = memoryKv();
  const host = new AppleHomeHost({
    storage,
    allocatePort: () => 21_010,
    homeAddress: () => '192.0.2.10',
    emit: (push) => pushes.push(push),
    log: SILENT,
    load: tracked.load,
    transport: tracked.transport,
    retryTiming: { firstMs: 5, maxMs: 20 },
    answerTimeoutMs: 200,
    ...overrides,
  });
  cleanups.push(() => host.close());
  return { host, pushes, storage, ...tracked };
}

function switchOn(bridge: ReturnType<typeof homekit.createHomeKitBridge> | undefined) {
  const svc = bridge?.bridgedAccessory('hdv_switch')?.getServiceById(Service.Switch, 'hcp_switch');
  return svc?.getCharacteristic(Characteristic.On).handleSetRequest(true, HAP_CONNECTION);
}

describe('Apple Home host', () => {
  it('loads nothing while Apple Home is off and starts the bridge once turned on', async () => {
    const { host, load, transports, pushes } = makeHost();
    const off = await host.configure({ enabled: false, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(off.state).toBe('off');
    expect(load).not.toHaveBeenCalled();

    const on = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(on).toMatchObject({
      state: 'running',
      problem: null,
      port: 21_010,
      bridgedCount: 1,
      paired: false,
    });
    expect(on.pairing).toBeNull();
    expect(transports[0]?.bind).toEqual(['192.0.2.10']);
    expect(pushes.map((p) => p.event === 'homekit_status' && p.status.state)).toContain('running');

    const withCode = host.status(true);
    expect(withCode.pairing?.setupCode).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    expect(withCode.pairing?.setupUri).toMatch(/^X-HM:\/\//);

    const stopped = await host.configure({ enabled: false, houseId: 'hse_1', picks: PICKS, snapshot: null });
    expect(stopped.state).toBe('off');
    expect(transports[0]?.published).toBe(false);
  });

  it('waits for the house before starting and follows newer houses and states', async () => {
    const { host, bridges } = makeHost();
    const waiting = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: null });
    expect(waiting.state).toBe('waiting');
    expect(host.update({ houseId: 'hse_other', snapshot: house() }).accepted).toBe(false);

    expect(host.update({ houseId: 'hse_1', snapshot: house() }).accepted).toBe(true);
    await vi.waitFor(() => expect(host.status(false).state).toBe('running'));

    const state = { available: true, stale: false, lastChanged: '2026-12-01T09:01:00.000Z', on: true };
    host.update({
      houseId: 'hse_1',
      states: [{ deviceId: 'hdv_switch', capabilityId: 'hcp_switch', state }],
    });
    const svc = bridges[0]?.bridgedAccessory('hdv_switch')?.getServiceById(Service.Switch, 'hcp_switch');
    expect(svc?.getCharacteristic(Characteristic.On).value).toBe(true);
  });

  it('sends each write from Apple Home to the server and answers Apple Home with its outcome', async () => {
    const now = Date.parse('2026-12-01T09:00:00.000Z');
    const { host, bridges, pushes } = makeHost({ now: () => now });
    host.setServerConnected(true);
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });

    const done = switchOn(bridges[0]);
    const act = pushes.find((p) => p.event === 'homekit_act');
    expect(act).toMatchObject({
      houseId: 'hse_1',
      deviceId: 'hdv_switch',
      capabilityId: 'hcp_switch',
      action: { kind: 'turn_on' },
      // Too late to send well before the Home app itself gives up on the write (9 s).
      notAfter: '2026-12-01T09:00:08.000Z',
    });
    if (act?.event !== 'homekit_act') throw new Error('no write');
    expect(host.answer({ requestId: act.requestId, outcome: 'done', errorCode: null, detail: null })).toEqual(
      {
        delivered: true,
      },
    );
    await expect(done).resolves.toBeUndefined();
    // A second answer to the same write goes nowhere.
    expect(
      host.answer({ requestId: act.requestId, outcome: 'done', errorCode: null, detail: null }).delivered,
    ).toBe(false);

    const refused = switchOn(bridges[0]);
    const second = pushes.filter((p) => p.event === 'homekit_act')[1];
    if (second?.event !== 'homekit_act') throw new Error('no second write');
    host.answer({ requestId: second.requestId, outcome: 'failed', errorCode: 'not_allowed', detail: null });
    await expect(refused).rejects.toBe(homekit.HAP_STATUS.INSUFFICIENT_PRIVILEGES);
  });

  it('keeps a picked lock read-only by default and asks the server only for what the owner allowed', async () => {
    const { host, bridges, pushes } = makeHost();
    host.setServerConnected(true);
    const doors = { exposedDeviceIds: ['hdv_lock'], actionPolicy: 'read_only' as const, devicePolicies: {} };
    await host.configure({
      enabled: true,
      houseId: 'hse_1',
      picks: { exposedDeviceIds: [], doors },
      snapshot: house([SWITCH, LOCK]),
    });
    expect(bridges[0]?.exposedDeviceIds()).toEqual(['hdv_lock']);
    const target = () =>
      bridges[0]
        ?.bridgedAccessory('hdv_lock')
        ?.getServiceById(Service.LockMechanism, 'hcp_lock')
        ?.getCharacteristic(Characteristic.LockTargetState);
    await expect(
      target()?.handleSetRequest(Characteristic.LockTargetState.UNSECURED, HAP_CONNECTION),
    ).rejects.toBe(homekit.HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    expect(pushes.some((p) => p.event === 'homekit_act')).toBe(false);

    await host.configure({
      enabled: true,
      houseId: 'hse_1',
      picks: { exposedDeviceIds: [], doors: { ...doors, actionPolicy: 'safe_only' } },
      snapshot: null,
    });
    const locked = target()?.handleSetRequest(Characteristic.LockTargetState.SECURED, HAP_CONNECTION);
    const act = pushes.find((p) => p.event === 'homekit_act');
    expect(act).toMatchObject({ deviceId: 'hdv_lock', action: { kind: 'door', command: 'lock' } });
    if (act?.event !== 'homekit_act') throw new Error('no write');
    host.answer({ requestId: act.requestId, outcome: 'done', errorCode: null, detail: null });
    await expect(locked).resolves.toBeUndefined();
  });

  it('fails a write at once without the server, and as unconfirmed when no answer comes', async () => {
    const { host, bridges, pushes } = makeHost({ answerTimeoutMs: 20 });
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });

    await expect(switchOn(bridges[0])).rejects.toBe(homekit.HAP_STATUS.SERVICE_COMMUNICATION_FAILURE);
    expect(pushes.some((p) => p.event === 'homekit_act')).toBe(false);

    host.setServerConnected(true);
    await expect(switchOn(bridges[0])).rejects.toBe(homekit.HAP_STATUS.OPERATION_TIMED_OUT);
  });

  it('answers an unanswered write before the Home app gives up on it', async () => {
    const { host, bridges } = makeHost({ answerTimeoutMs: undefined });
    host.setServerConnected(true);
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    cleanups.push(() => {
      vi.useRealTimers();
    });
    const write = switchOn(bridges[0]);
    const settled = vi.fn();
    write?.catch(settled);
    await vi.advanceTimersByTimeAsync(8_999);
    expect(settled).toHaveBeenCalledWith(homekit.HAP_STATUS.OPERATION_TIMED_OUT);
  });

  it('shows the devices as not responding once the server has been gone a while', async () => {
    const { host, bridges } = makeHost({ serverGoneGraceMs: 10 });
    host.setServerConnected(true);
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    host.setServerConnected(false);
    const on = () =>
      bridges[0]
        ?.bridgedAccessory('hdv_switch')
        ?.getServiceById(Service.Switch, 'hcp_switch')
        ?.getCharacteristic(Characteristic.On)
        .handleGetRequest();
    await vi.waitFor(() => expect(on()).rejects.toBe(homekit.HAP_STATUS.SERVICE_COMMUNICATION_FAILURE));
  });

  it('stops while the box is paused and starts again when released', async () => {
    const { host, transports } = makeHost({ initialPaused: true });
    const paused = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(paused.state).toBe('paused');
    expect(transports).toHaveLength(0);

    await host.setPaused(false);
    expect(host.status(false).state).toBe('running');
    await host.setPaused(true);
    expect(host.status(false).state).toBe('paused');
    expect(transports[0]?.published).toBe(false);
  });

  it('reports a failed start as a problem and tries again by itself', async () => {
    let free = false;
    const { host } = makeHost({
      allocatePort: () => {
        if (!free) throw new Error('block full');
        return 21_011;
      },
    });
    const failed = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(failed).toMatchObject({ state: 'failed', problem: 'no_port' });
    free = true;
    await vi.waitFor(() => expect(host.status(false)).toMatchObject({ state: 'running', port: 21_011 }));
  });

  it('reports a bridge that cannot load instead of throwing', async () => {
    const { host } = makeHost({
      load: async () => {
        throw new Error('missing module');
      },
    });
    const status = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(status).toMatchObject({ state: 'failed', problem: 'start_failed' });
  });

  it('needs a home network address to announce the bridge', async () => {
    const { host } = makeHost({ homeAddress: () => null, transport: undefined });
    const status = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(status).toMatchObject({ state: 'failed', problem: 'no_home_network' });
  });

  it('tells the owner about pairings, unpairs and resets to a new code', async () => {
    const { host, bridges, transports, pushes, storage } = makeHost();
    await expect(host.unpair()).rejects.toMatchObject({ code: 'not_supported' });

    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    const before = host.status(true).pairing;
    const hap = bridges[0]?.hapBridge();
    if (!hap) throw new Error('no bridge');
    transports[0]?.simulatePair(hap, 'controller-a', randomBytes(32));
    const pairedPush = pushes.findLast((p) => p.event === 'homekit_status');
    expect(pairedPush?.event === 'homekit_status' && pairedPush.status.paired).toBe(true);
    expect(host.status(false).controllers).toEqual([{ id: 'controller-a', isAdmin: true }]);

    const unpaired = await host.unpair('controller-a');
    expect(unpaired).toMatchObject({ paired: false, controllers: [], state: 'running' });

    const reset = await host.reset();
    expect(reset.pairing).not.toBeNull();
    expect(reset.pairing?.setupUri).not.toBe(before?.setupUri);

    await host.configure({ enabled: false, houseId: 'hse_1', picks: PICKS, snapshot: null });
    expect(storage.keys().length).toBeGreaterThan(0);
    const offReset = await host.reset();
    expect(offReset.pairing).toBeNull();
    // Only which house the store belongs to is left.
    expect(storage.keys()).toEqual(['whombat.houseId']);
  });

  it('keeps pairings for the same house and starts a new bridge for another house', async () => {
    const { host, bridges, transports } = makeHost();
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    const first = host.status(true).pairing?.setupUri;
    const hap = bridges[0]?.hapBridge();
    if (!hap) throw new Error('no bridge');
    transports[0]?.simulatePair(hap, 'controller-a', randomBytes(32));

    await host.configure({ enabled: false, houseId: null, picks: PICKS, snapshot: null });
    const again = await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    expect(again.paired).toBe(true);
    expect(host.status(true).pairing?.setupUri).toBe(first);

    await host.configure({ enabled: false, houseId: null, picks: PICKS, snapshot: null });
    const other = await host.configure({ enabled: true, houseId: 'hse_2', picks: PICKS, snapshot: house() });
    expect(other).toMatchObject({ state: 'running', paired: false, controllers: [] });
    expect(host.status(true).pairing?.setupUri).not.toBe(first);
  });

  it('keeps the bridge tied to its house after a reset while it was off', async () => {
    const { host, bridges, transports } = makeHost();
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    await host.configure({ enabled: false, houseId: 'hse_1', picks: PICKS, snapshot: null });
    await host.reset();

    // A new identity for the same house, paired again…
    await host.configure({ enabled: true, houseId: 'hse_1', picks: PICKS, snapshot: house() });
    const hap = bridges.at(-1)?.hapBridge();
    if (!hap) throw new Error('no bridge');
    transports.at(-1)?.simulatePair(hap, 'controller-b', randomBytes(32));
    const paired = host.status(true).pairing?.setupUri;

    // …never reaches another house.
    await host.configure({ enabled: false, houseId: null, picks: PICKS, snapshot: null });
    const other = await host.configure({ enabled: true, houseId: 'hse_2', picks: PICKS, snapshot: house() });
    expect(other).toMatchObject({ paired: false, controllers: [] });
    expect(host.status(true).pairing?.setupUri).not.toBe(paired);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Through the house service's socket, as the server talks to it
// ---------------------------------------------------------------------------------------------------------------

interface Client {
  call(method: string, params?: unknown): Promise<HouseServiceResponse>;
  waitForPush(pred: (p: HouseServicePush) => boolean): Promise<HouseServicePush>;
}

async function connect(path: string): Promise<Client> {
  const socket: Socket = createConnection(path);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  cleanups.push(() => {
    socket.destroy();
  });
  const pending = new Map<string, (res: HouseServiceResponse) => void>();
  const pushes: HouseServicePush[] = [];
  const waiters: { pred: (p: HouseServicePush) => boolean; resolve: (p: HouseServicePush) => void }[] = [];
  let buf = '';
  let seq = 0;
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const msg = JSON.parse(buf.slice(0, nl)) as HouseServiceResponse | HouseServicePush;
      buf = buf.slice(nl + 1);
      if (msg.kind === 'res') {
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
      } else {
        pushes.push(msg);
        for (const w of waiters.filter((x) => x.pred(msg))) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
    }
  });
  return {
    call(method, params = {}) {
      const id = `r-${++seq}`;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        socket.write(`${JSON.stringify({ kind: 'req', id, v: 1, method, params })}\n`);
      });
    },
    waitForPush(pred) {
      const hit = pushes.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve) => waiters.push({ pred, resolve }));
    },
  };
}

describe('Apple Home through the house service', () => {
  it('runs the bridge on its own listener port, kept across restarts, and routes writes to the server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-apple-home-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const key = randomBytes(32);
    const tracked = trackedHomeKit();

    const open = async (name: string) => {
      const store = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
      const host = new HouseHost({
        store,
        integrations: [],
        backupDir: null,
        listenPorts: { first: 21_000, last: 21_049 },
        localAddress: '192.0.2.10',
        log: SILENT,
        appleHome: { load: tracked.load, transport: tracked.transport },
      });
      const server = new HouseSocketServer({ host });
      const sock = join(dir, `${name}.sock`);
      await server.listen(sock);
      host.setReady(true);
      await host.start();
      const stop = async () => {
        await server.close();
        await host.stop();
        store.close();
      };
      cleanups.push(stop);
      const client = await connect(sock);
      const hello = await client.call('hello', { token: `whh_${'x'.repeat(40)}`, quarantined: false });
      expect(hello.ok).toBe(true);
      return { client, stop };
    };

    const first = await open('first');
    const configured = await first.client.call('homekit.configure', {
      enabled: true,
      houseId: 'hse_1',
      picks: PICKS,
      snapshot: house(),
    });
    expect(configured.ok && configured.result).toMatchObject({ state: 'running', port: 21_001 });

    const write = switchOn(tracked.bridges[0]);
    const act = await first.client.waitForPush((p) => p.event === 'homekit_act');
    if (act.event !== 'homekit_act') throw new Error('no write');
    const answered = await first.client.call('homekit.answer', {
      requestId: act.requestId,
      outcome: 'done',
      errorCode: null,
      detail: null,
    });
    expect(answered.ok && answered.result).toEqual({ delivered: true });
    await expect(write).resolves.toBeUndefined();

    const code = await first.client.call('homekit.status', { withPairing: true });
    const setupUri = code.ok ? (code.result as { pairing: { setupUri: string } }).pairing.setupUri : null;
    expect(setupUri).toMatch(/^X-HM:\/\//);
    await first.stop();

    // After a restart the same port and the same bridge identity come back.
    const second = await open('second');
    const again = await second.client.call('homekit.configure', {
      enabled: true,
      houseId: 'hse_1',
      picks: PICKS,
      snapshot: house(),
    });
    expect(again.ok && again.result).toMatchObject({ state: 'running', port: 21_001 });
    const codeAgain = await second.client.call('homekit.status', { withPairing: true });
    expect(codeAgain.ok && (codeAgain.result as { pairing: { setupUri: string } }).pairing.setupUri).toBe(
      setupUri,
    );

    const bad = await second.client.call('homekit.unpair', { controllerId: '' });
    expect(bad.ok).toBe(false);
  });
});
