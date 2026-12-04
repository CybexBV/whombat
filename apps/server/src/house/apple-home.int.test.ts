/**
 * Postgres integration tests for Whombat's Apple Home bridge on the server: migration `0090_house_apple_home`
 * (`houses.apple_home`), `house.appleHome.set` through the commit pipeline, and every write from Apple Home running as
 * the Apple Home signer through `house.act` / `house.door` with its deadline, the picks and door rules checked again
 * inside the commit. The house service is a fake on a socket (the bridge's own wiring is tested in `apps/house`).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APPLE_HOME_MAX_BRIDGED,
  encodeNativeCapabilityId,
  HOUSE_SERVICE_PROTOCOL_VERSION,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomeDevicesResponse,
  type HouseAppleHomeResponse,
  type HouseAppleHomeSetResponse,
  type HouseRoomsSetResponse,
  type HouseServiceDeviceWithStates,
  type HouseServiceRequest,
  HouseServiceRequest as HouseServiceRequestSchema,
} from '@whombat/core';
import { HOUSE_APPLE_HOME_MINOR } from '@whombat/protocol/session';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { houseActions, houseDevices, houseSources, houses, principals } from '../db/schema/index';
import type { ApiError } from '../lib/errors';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { AppleHomeFeeder } from './apple-home-feeder';
import { appleHomePrincipal, SYSTEM_APPLE_HOME } from './apple-home-principal';
import { bindHouseService, closeHouseService } from './index';
import type { NativeHouseEngine } from './native-engine';
import { useHouseManager } from './native-marker';
import { HouseService, setHouseServiceForTest } from './service';
import { loadHouseSnapshot } from './snapshot';

const B = { burrow: 'burrow-hq' };
const INSTANCE = 'hinst_apple_1';

function okOut<T>(msg: unknown): T {
  const m = msg as { t?: string; output?: T };
  if (m.t !== 'result') throw new Error(`Expected result, got: ${JSON.stringify(msg)}`);
  return m.output as T;
}

const at = '2026-12-01T09:00:00.000Z';
const DEVICES: HouseServiceDeviceWithStates[] = [
  {
    key: 'lamp-1',
    name: 'Reading lamp',
    manufacturer: 'Example',
    model: 'L1',
    suggestedRoom: 'Living room',
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Reading lamp',
        readOnly: false,
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
      },
    ],
    states: { light: { available: true, stale: false, on: false, lastChanged: at } },
  },
  {
    key: 'lock-1',
    name: 'Front door lock',
    manufacturer: 'Example',
    model: 'K1',
    suggestedRoom: 'Living room',
    capabilities: [
      {
        key: 'lock',
        kind: 'lock',
        name: 'Front door lock',
        readOnly: false,
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
      },
    ],
    states: { lock: { available: true, stale: false, lockState: 'locked', lastChanged: at } },
  },
] as HouseServiceDeviceWithStates[];

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/** The house service as the server sees it: native devices, actions, and the Apple Home methods. */
class FakeHouseService {
  server: Server | null = null;
  peers = new Set<Socket>();
  tokenHash: string | null = null;
  calls: Call[] = [];
  /** How many `homekit.configure` calls to refuse next, as a house service that can't set the bridge up yet. */
  failConfigure = 0;
  #waiters: { pred: (c: Call) => boolean; resolve: (c: Call) => void }[] = [];
  bridge: HouseAppleHomeBridgeStatus = {
    state: 'off',
    problem: null,
    since: null,
    port: null,
    paired: false,
    controllers: [],
    bridgedCount: 0,
    houseId: null,
    pairing: null,
  };

  async listen(path: string): Promise<void> {
    if (existsSync(path)) rmSync(path, { force: true });
    const server = createServer((socket) => {
      this.peers.add(socket);
      let buf = '';
      let authed = false;
      socket.setEncoding('utf8');
      socket.on('close', () => this.peers.delete(socket));
      socket.on('data', (chunk: string) => {
        buf += chunk;
        for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const req = HouseServiceRequestSchema.parse(JSON.parse(line)) as HouseServiceRequest;
          if (!authed) {
            if (req.method !== 'hello') continue;
            const digest = createHash('sha256').update(req.params.token, 'utf8').digest('hex');
            this.tokenHash ??= digest;
            authed = true;
            this.#ok(socket, req.id, {
              v: req.v,
              ready: true,
              paused: false,
              storeVersion: 2,
              storeFloor: 1,
              integrations: [],
            });
            continue;
          }
          this.#handle(socket, req);
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });
    this.server = server;
  }

  async close(): Promise<void> {
    for (const s of this.peers) s.destroy();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** Drops the server's connection, as a restarting house service would; the server connects again by itself. */
  drop(): void {
    for (const s of this.peers) s.destroy();
  }

  push(push: Record<string, unknown>): void {
    const line = `${JSON.stringify({ kind: 'push', v: HOUSE_SERVICE_PROTOCOL_VERSION, ...push })}\n`;
    for (const s of this.peers) s.write(line);
  }

  /** Resolves with the first call from call number `from` on (made already or still to come) that matches. */
  next(
    method: string,
    pred: (params: Record<string, unknown>) => boolean = () => true,
    from = 0,
  ): Promise<Call> {
    const match = (c: Call) => c.method === method && pred(c.params);
    const hit = this.calls.slice(from).find(match);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => this.#waiters.push({ pred: match, resolve }));
  }

  #ok(socket: Socket, id: string, result: unknown): void {
    socket.write(
      `${JSON.stringify({ kind: 'res', id, v: HOUSE_SERVICE_PROTOCOL_VERSION, ok: true, result })}\n`,
    );
  }

  #handle(socket: Socket, req: HouseServiceRequest): void {
    const call = { method: req.method, params: req.params as Record<string, unknown> };
    this.calls.push(call);
    for (const w of this.#waiters.filter((x) => x.pred(call))) {
      this.#waiters.splice(this.#waiters.indexOf(w), 1);
      w.resolve(call);
    }
    const refused = req.method === 'homekit.configure' && this.failConfigure > 0;
    if (refused) this.failConfigure--;
    const result = refused ? undefined : this.#result(req);
    if (result !== undefined) {
      this.#ok(socket, req.id, result);
      return;
    }
    socket.write(
      `${JSON.stringify({
        kind: 'res',
        id: req.id,
        v: HOUSE_SERVICE_PROTOCOL_VERSION,
        ok: false,
        error: refused
          ? { code: 'internal', message: 'The bridge could not be set up yet.' }
          : { code: 'not_supported', message: 'Not in this fake.' },
      })}\n`,
    );
  }

  /** The fake's answer to one request, or undefined for a method it doesn't know. */
  #result(req: HouseServiceRequest): unknown {
    switch (req.method) {
      case 'status':
        return {
          ready: true,
          paused: false,
          storeVersion: 2,
          storeFloor: 1,
          integrations: [],
          instances: [
            {
              id: INSTANCE,
              integration: 'hue',
              title: 'Hue Bridge (Test)',
              uniqueKey: 'hue-apple-1',
              enabled: true,
              answering: true,
              downSince: null,
              deviceCount: DEVICES.length,
            },
          ],
        };
      case 'devices':
        return {
          instances: [
            {
              instanceId: INSTANCE,
              integration: 'hue',
              title: 'Hue Bridge (Test)',
              enabled: true,
              answering: true,
              downSince: null,
              devices: DEVICES,
            },
          ],
        };
      case 'act':
        return { outcome: 'done', errorCode: null, detail: null };
      case 'homekit.configure':
        this.bridge = {
          ...this.bridge,
          state: req.params.enabled ? 'running' : 'off',
          port: req.params.enabled ? 21_001 : null,
          houseId: req.params.houseId,
          bridgedCount: req.params.snapshot?.devices.length ?? 0,
        };
        return this.bridge;
      case 'homekit.update':
        return { accepted: true };
      case 'homekit.status':
        return {
          ...this.bridge,
          pairing: req.params.withPairing
            ? { setupCode: '123-45-678', setupUri: 'X-HM://0012345ABCDE' }
            : null,
        };
      case 'homekit.unpair':
        this.bridge = { ...this.bridge, paired: false, controllers: [] };
        return this.bridge;
      case 'homekit.reset':
        this.bridge = { ...this.bridge, paired: false, controllers: [] };
        return {
          ...this.bridge,
          pairing: { setupCode: '876-54-321', setupUri: 'X-HM://00ABCDE54321' },
        };
      case 'homekit.answer':
        return { delivered: true };
      default:
        return undefined;
    }
  }
}

const m = useManagedRuntime({ seed: true });
let workDir: string;
let fake: FakeHouseService;
let svc: HouseService;
let owner: TestSessionClient;
let oldApp: TestSessionClient;
let admin: TestSessionClient;
let member: TestSessionClient;

let houseId = '';
let lamp = { deviceId: '', capabilityId: '' };
let lock = { deviceId: '', capabilityId: '' };
let seq = 0;

/** Someone the owner invited, signed in on a new device with an app that knows Apple Home. */
async function invited(name: string, role: 'admin' | 'member'): Promise<TestSessionClient> {
  const made = await owner.request('members.invite', { name, access: 'ask', role });
  const secret = okOut<{ secret: string }>(made).secret;
  const client = await m.client(testIdentity(), { minor: HOUSE_APPLE_HOME_MINOR });
  okOut(
    await client.request('enroll.invite.accept', {
      secret,
      name,
      endpoint: { label: `${name}’s phone`, platform: 'web' },
    }),
  );
  return client;
}

/** A write committed straight as the Apple Home signer: what its details say when refused. */
async function signerCommits(
  op: 'house.act' | 'house.door',
  target: { deviceId: string; capabilityId: string },
  action: Record<string, unknown>,
): Promise<unknown> {
  const actorId = await appleHomePrincipal.ensure(m.t.services, TEST_BURROW_ID);
  try {
    await m.t.services.pipeline.commit(op, { ...target, action }, { burrowId: TEST_BURROW_ID, actorId });
    return 'went through';
  } catch (err) {
    return (err as ApiError).extra?.details;
  }
}

/** Apple Home writes once, as the bridge would; resolves with the server's answer. */
async function appleHomeWrites(
  target: { deviceId: string; capabilityId: string },
  action: Record<string, unknown>,
  notAfter = new Date(Date.now() + 10_000).toISOString(),
): Promise<Record<string, unknown>> {
  const requestId = `hka_test_${++seq}`;
  const answer = fake.next('homekit.answer', (p) => p.requestId === requestId);
  fake.push({ event: 'homekit_act', requestId, houseId, ...target, action, notAfter });
  return (await answer).params;
}

async function appleHomeActions() {
  const [signer] = await m.t.services.db
    .select({ id: principals.id })
    .from(principals)
    .where(eq(principals.system, SYSTEM_APPLE_HOME));
  if (!signer) return [];
  return m.t.services.db.select().from(houseActions).where(eq(houseActions.actorId, signer.id));
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'house-apple-home-int-'));
  const socketPath = join(workDir, 'house.sock');
  fake = new FakeHouseService();
  await fake.listen(socketPath);

  useHouseManager(m.t.services, m.manager);
  svc = new HouseService(m.t.services, {
    frameThrottleMs: 15,
    nativeSocketPath: socketPath,
    nativeReconnectFirstMs: 30,
    nativeReconnectMaxMs: 100,
    appleHomeThrottleMs: 5,
    appleHomeRetryTiming: { firstMs: 20, maxMs: 50 },
  });
  setHouseServiceForTest(m.t.services, svc);
  bindHouseService(m.t.services);
  svc.native.start();

  const ownerId = await m.enroll(IDS.mara);
  owner = await m.client(ownerId, { minor: HOUSE_APPLE_HOME_MINOR });
  oldApp = await m.client(ownerId, { minor: HOUSE_APPLE_HOME_MINOR - 1 });
  // Inviting needs an address for the invitation's link.
  m.runtime.trust.ways = () => TEST_WAYS;
  admin = await invited('Pia', 'admin');
  member = await invited('Sam', 'member');

  // A house with the native lamp and lock in the living room.
  const setup = okOut<{ revision: number }>(
    await owner.request('house.setup', { params: B, body: { name: 'Home', connectionIds: [] } }),
  );
  const settings = okOut<{ groups: { id: string; name: string; kind: string; position: number }[] }>(
    await owner.request('house.settings', { params: B }),
  );
  const groups = settings.groups
    .filter((g) => g.kind === 'rooms')
    .map((g) => ({ id: g.id, name: g.name, position: g.position }));
  const joined = await owner.request('house.rooms.set', {
    params: B,
    body: {
      revision: setup.revision,
      groups,
      rooms: [{ name: 'Living room', position: 0, externalAreaId: 'native_room:living room' }],
      addNativeInstanceIds: [INSTANCE],
    },
  });
  okOut<HouseRoomsSetResponse>(joined);

  const [row] = await m.t.services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, TEST_BURROW_ID));
  if (!row) throw new Error('The house was not made.');
  houseId = row.id;
});

afterAll(async () => {
  closeHouseService(m.t.services);
  await fake?.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('Whombat House Apple Home on the server', () => {
  it('keeps Apple Home for the owner on apps that know it', async () => {
    expect(await oldApp.request('house.appleHome', { params: B })).toMatchObject({
      t: 'error',
      code: 'not_found',
    });

    const page = okOut<HouseAppleHomeResponse>(await owner.request('house.appleHome', { params: B }));
    expect(page).toMatchObject({ available: true, enabled: false, bridge: { state: 'off', pairing: null } });
    // The page carries the setup code: an admin or a member never reads it (their apps don't even get the op).
    for (const other of [admin, member]) {
      const refused = (await other.request('house.appleHome', { params: B })) as { t: string; code?: string };
      expect(refused.t).toBe('error');
      expect(['unknown_op', 'not_allowed']).toContain(refused.code);
    }

    const devices = okOut<HouseAppleHomeDevicesResponse>(
      await owner.request('house.appleHome.devices', { params: B, query: {} }),
    );
    const byName = new Map(devices.devices.map((d) => [d.name, d]));
    expect(byName.get('Reading lamp')).toMatchObject({ everyday: true, door: null });
    expect(byName.get('Front door lock')).toMatchObject({ everyday: false, door: { kind: 'lock' } });
    lamp = {
      deviceId: byName.get('Reading lamp')?.id as string,
      capabilityId: '',
    };
    lock = { deviceId: byName.get('Front door lock')?.id as string, capabilityId: '' };
  });

  it('turns the bridge on with the picks and hands it the picked devices', async () => {
    const set = okOut<HouseAppleHomeSetResponse>(
      await owner.request('house.appleHome.set', {
        params: B,
        body: {
          enabled: true,
          picks: {
            exposedDeviceIds: [lamp.deviceId, 'hdv_not_in_this_house'],
            doors: { exposedDeviceIds: [lock.deviceId], actionPolicy: 'read_only', devicePolicies: {} },
          },
        },
      }),
    );
    expect(set.enabled).toBe(true);
    expect(set.picks.exposedDeviceIds).toEqual([lamp.deviceId]);
    expect(set.bridge).toMatchObject({ state: 'running', pairing: null });
    expect(m.manager.houseNativeEnabled).toBe(true);

    const configure = await fake.next('homekit.configure', (p) => p.enabled === true);
    const handed = (
      configure.params.snapshot as { devices: { id: string; capabilities: { id: string }[] }[] }
    ).devices;
    expect(handed.map((d) => d.id).sort()).toEqual([lamp.deviceId, lock.deviceId].sort());
    lamp.capabilityId = handed.find((d) => d.id === lamp.deviceId)?.capabilities[0]?.id as string;
    lock.capabilityId = handed.find((d) => d.id === lock.deviceId)?.capabilities[0]?.id as string;

    // An ordinary read never asks the bridge for the setup code; only showing the code does.
    const statusReads = () => fake.calls.filter((c) => c.method === 'homekit.status');
    const before = statusReads().length;
    const plain = okOut<HouseAppleHomeResponse>(await owner.request('house.appleHome', { params: B }));
    expect(plain.bridge.pairing).toBeNull();
    expect(
      statusReads()
        .slice(before)
        .map((c) => c.params.withPairing),
    ).toEqual([false]);
    const page = okOut<HouseAppleHomeResponse>(
      await owner.request('house.appleHome', { params: B, query: { code: true } }),
    );
    expect(page.bridge.pairing?.setupCode).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    expect(page.bridge.pairing?.setupUri).toMatch(/^X-HM:\/\//);
    expect(statusReads().at(-1)?.params.withPairing).toBe(true);
  });

  it('runs a write from Apple Home as the Apple Home signer through house.act', async () => {
    const answer = await appleHomeWrites(lamp, { kind: 'turn_on' });
    expect(answer).toMatchObject({ outcome: 'done', errorCode: null });
    const act = await fake.next('act', (p) => (p.action as { kind: string }).kind === 'turn_on');
    expect(act.params).toMatchObject({ instanceId: INSTANCE, kind: 'light' });

    const rows = await appleHomeActions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ op: 'house.act', deviceId: lamp.deviceId, state: 'done' });
  });

  it('refuses a door write the owner didn’t allow, a late write, and a device not picked', async () => {
    const before = fake.calls.filter((c) => c.method === 'act').length;
    expect(await appleHomeWrites(lock, { kind: 'door', command: 'unlock' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'not_allowed',
    });
    expect(await appleHomeWrites(lock, { kind: 'toggle' })).toMatchObject({ outcome: 'failed' });
    expect(
      await appleHomeWrites(lamp, { kind: 'turn_off' }, new Date(Date.now() - 1_000).toISOString()),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_reached' });
    expect(fake.calls.filter((c) => c.method === 'act')).toHaveLength(before);
    expect(await appleHomeActions()).toHaveLength(1);
  });

  it('lets a picked lock lock under the safe rule, as house.door', async () => {
    const res = await owner.request('house.appleHome.set', {
      params: B,
      body: {
        picks: {
          exposedDeviceIds: [lamp.deviceId],
          doors: { exposedDeviceIds: [lock.deviceId], actionPolicy: 'safe_only', devicePolicies: {} },
        },
      },
    });
    okOut<HouseAppleHomeSetResponse>(res);
    expect(await appleHomeWrites(lock, { kind: 'door', command: 'lock' })).toMatchObject({ outcome: 'done' });
    expect(await appleHomeWrites(lock, { kind: 'door', command: 'unlock' })).toMatchObject({
      errorCode: 'not_allowed',
    });
    const doors = (await appleHomeActions()).filter((r) => r.op === 'house.door');
    expect(doors).toHaveLength(1);
    expect(doors[0]).toMatchObject({ deviceId: lock.deviceId, action: { kind: 'door', command: 'lock' } });
  });

  it('checks the picks again inside the commit, as they are when the write runs', async () => {
    // The owner takes the lamp out of Apple Home; the lock stays, under the safe rule.
    okOut(
      await owner.request('house.appleHome.set', {
        params: B,
        body: {
          picks: {
            exposedDeviceIds: [],
            doors: { exposedDeviceIds: [lock.deviceId], actionPolicy: 'safe_only', devicePolicies: {} },
          },
        },
      }),
    );
    // Writes that passed the bridge's check before the change and commit after it.
    expect(await signerCommits('house.act', lamp, { kind: 'turn_on' })).toMatchObject({
      code: 'not_allowed',
    });
    expect(await signerCommits('house.door', lock, { kind: 'door', command: 'unlock' })).toMatchObject({
      code: 'not_allowed',
    });
    expect(await signerCommits('house.door', lock, { kind: 'door', command: 'lock' })).toBe('went through');
  });

  it('refuses more devices than one bridge can show', async () => {
    const [row] = await m.t.services.db.select().from(houseDevices).where(eq(houseDevices.id, lamp.deviceId));
    if (!row) throw new Error('no lamp');
    const extra = Array.from({ length: APPLE_HOME_MAX_BRIDGED }, (_, i) => `hdv_extra${i}`);
    await m.t.services.db
      .insert(houseDevices)
      .values(extra.map((id, i) => ({ ...row, id, externalId: `extra-${i}`, name: `Extra lamp ${i}` })));
    const picks = (everyday: string[]) => ({
      exposedDeviceIds: everyday,
      doors: { exposedDeviceIds: [lock.deviceId], actionPolicy: 'read_only', devicePolicies: {} },
    });
    try {
      const tooMany = await owner.request('house.appleHome.set', {
        params: B,
        body: { picks: picks([lamp.deviceId, ...extra]) },
      });
      expect(tooMany).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'too_many_devices', max: APPLE_HOME_MAX_BRIDGED },
      });
      expect(String((tooMany as { message?: string }).message)).toContain(String(APPLE_HOME_MAX_BRIDGED));
      // Exactly as many as fit, the lock among them, is fine.
      okOut(
        await owner.request('house.appleHome.set', { params: B, body: { picks: picks(extra.slice(1)) } }),
      );
    } finally {
      await m.t.services.db.delete(houseDevices).where(like(houseDevices.id, 'hdv_extra%'));
      okOut(
        await owner.request('house.appleHome.set', {
          params: B,
          body: {
            picks: {
              exposedDeviceIds: [lamp.deviceId],
              doors: { exposedDeviceIds: [lock.deviceId], actionPolicy: 'read_only', devicePolicies: {} },
            },
          },
        }),
      );
    }
  });

  it('follows only changes to picked devices, and loads only those', async () => {
    const [source] = await m.t.services.db
      .select({ id: houseSources.id })
      .from(houseSources)
      .where(eq(houseSources.nativeInstanceId, INSTANCE));
    if (!source) throw new Error('no native source');
    const loads: (readonly string[] | undefined)[] = [];
    const native = {
      connected: true,
      isConfigured: true,
      request: async (method: string) => {
        if (method === 'homekit.update') return { accepted: true };
        if (method === 'homekit.answer') return { delivered: true };
        return { ...fake.bridge, state: 'running' };
      },
    } as unknown as NativeHouseEngine;
    const feeder = new AppleHomeFeeder(m.t.services, native, {
      loadSnapshot: (burrowId, deviceIds) => {
        loads.push(deviceIds);
        return loadHouseSnapshot(m.t.services, burrowId, { deviceIds });
      },
      throttleMs: 0,
    });
    // A zero-delay timer set after the feeder's own fires after it: by then any feed it scheduled has started.
    const afterFeeds = () => new Promise((resolve) => setTimeout(resolve, 0));
    try {
      okOut(
        await owner.request('house.appleHome.set', {
          params: B,
          body: {
            picks: {
              exposedDeviceIds: [lamp.deviceId],
              doors: { exposedDeviceIds: [], actionPolicy: 'read_only', devicePolicies: {} },
            },
          },
        }),
      );
      await feeder.resync();
      expect(loads).toEqual([[lamp.deviceId]]);

      // Another source, or a device of this source nobody picked: nothing loads.
      feeder.sourceChanged('hsr_somewhere_else');
      feeder.sourceChanged(source.id, [encodeNativeCapabilityId('lock-1', 'lock')]);
      await afterFeeds();
      expect(loads).toHaveLength(1);

      feeder.sourceChanged(source.id, [encodeNativeCapabilityId('lamp-1', 'light')]);
      await afterFeeds();
      expect(loads).toEqual([[lamp.deviceId], [lamp.deviceId]]);

      // A write loads only the device it is for.
      const before = fake.calls.length;
      feeder.act({
        kind: 'push',
        v: HOUSE_SERVICE_PROTOCOL_VERSION,
        event: 'homekit_act',
        requestId: 'hka_loads_1',
        houseId,
        ...lamp,
        action: { kind: 'turn_off' },
        notAfter: new Date(Date.now() + 8_000).toISOString(),
      } as Parameters<AppleHomeFeeder['act']>[0]);
      await fake.next('act', (p) => (p.action as { kind: string }).kind === 'turn_off', before);
      expect(loads).toEqual([[lamp.deviceId], [lamp.deviceId], [lamp.deviceId]]);
    } finally {
      feeder.close();
      okOut(
        await owner.request('house.appleHome.set', {
          params: B,
          body: {
            picks: {
              exposedDeviceIds: [lamp.deviceId],
              doors: { exposedDeviceIds: [lock.deviceId], actionPolicy: 'read_only', devicePolicies: {} },
            },
          },
        }),
      );
    }
  });

  it('tries again by itself when the house service couldn’t set the bridge up', async () => {
    const from = fake.calls.length;
    okOut(await owner.request('house.appleHome.set', { params: B, body: { enabled: false } }));
    fake.failConfigure = 1;
    okOut(await owner.request('house.appleHome.set', { params: B, body: { enabled: true } }));
    // The first try is refused; the server tries again a moment later by itself.
    const first = await fake.next('homekit.configure', (p) => p.enabled === true, from);
    const retried = await fake.next(
      'homekit.configure',
      (p) => p.enabled === true,
      fake.calls.indexOf(first) + 1,
    );
    expect(retried.params.houseId).toBe(houseId);
    expect(fake.failConfigure).toBe(0);
  });

  it('sets Apple Home up again when the house service comes back', async () => {
    const from = fake.calls.length;
    fake.drop();
    const again = await fake.next('homekit.configure', (p) => p.enabled === true, from);
    expect(again.params).toMatchObject({ houseId });
    expect((again.params.snapshot as { devices: unknown[] }).devices.length).toBeGreaterThan(0);
  });

  it('hands the bridge changed states of picked devices', async () => {
    fake.push({
      event: 'state_changed',
      instanceId: INSTANCE,
      deviceKey: 'lamp-1',
      capabilityKey: 'light',
      state: { available: true, stale: false, on: true, lastChanged: new Date().toISOString() },
    });
    const update = await fake.next(
      'homekit.update',
      (p) =>
        Array.isArray(p.states) &&
        (p.states as { deviceId: string; state: { on?: boolean } }[]).some(
          (s) => s.deviceId === lamp.deviceId && s.state.on === true,
        ),
    );
    expect(update.params.houseId).toBe(houseId);
  });

  it('unpairs, makes a new bridge, and turns off', async () => {
    expect(
      await owner.request('house.appleHome.unpair', { params: B, body: { controllerId: 'controller-a' } }),
    ).toMatchObject({ t: 'result', output: { bridge: { paired: false, pairing: null } } });
    await fake.next('homekit.unpair', (p) => p.controllerId === 'controller-a');

    const reset = okOut<{ bridge: HouseAppleHomeBridgeStatus; pairing: { setupCode: string } | null }>(
      await owner.request('house.appleHome.reset', { params: B, body: {} }),
    );
    expect(reset.pairing?.setupCode).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    expect(reset.bridge.pairing).toBeNull();

    const before = fake.calls.length;
    okOut(await owner.request('house.appleHome.set', { params: B, body: { enabled: false } }));
    await fake.next('homekit.configure', (p) => p.enabled === false, before);
    expect(await appleHomeWrites(lamp, { kind: 'turn_on' })).toMatchObject({ outcome: 'failed' });

    // A house service that comes back is told Apple Home is off, in case its bridge was left on.
    const reconnect = fake.calls.length;
    fake.drop();
    await fake.next('homekit.configure', (p) => p.enabled === false, reconnect);
    const [row] = await m.t.services.db
      .select({ appleHome: houses.appleHome })
      .from(houses)
      .where(and(eq(houses.id, houseId)));
    expect(row?.appleHome).toMatchObject({ enabled: false });
  });
});
