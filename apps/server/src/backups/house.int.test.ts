/**
 * Postgres integration tests for the `house` backup file category:
 * - offered only where a house exists; omitted from backup lists/defaults/estimates for apps below `HOUSE_MEMBERS_MINOR`;
 * - manifest `schemaVersion` rises to 11 only for files that hold a house (stays <= 9 otherwise);
 * - holds rooms, groups, devices' rooms/classes/limits, inside sensors, paired contacts, For you, user mapping,
 *   and active members' permissions — never action records, removed members' permissions, or room screen credentials;
 * - restore matches sources by catalog connection (unmatched source's devices stay unavailable with `missingSince`);
 * - restore matches people by active member (unmatched or removed people get nothing);
 * - idempotent re-restore and `keep` vs `replace`.
 *
 * Needs Postgres: exercises real backup encryption/decryption, `BackupService`, `restoreBatch` commit pipeline,
 * `backup_restore_map`, protocol minor gating, and House read snapshots after restore.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import {
  BACKUP_SCHEMA_BEFORE_HOUSE,
  BACKUP_SCHEMA_VERSION,
  type BackupDefaults,
  type BackupEstimate,
  BackupFileReader,
  type BackupFileView,
  type BackupRestorePreview,
  type BackupRestoreView,
  type BackupUploadView,
  decodeBackupFileManifest,
  EMPTY_HOUSE_PERMISSIONS,
  type HouseOverview,
  type HouseSettingsResponse,
  type MemberAccess,
  newId,
  TarReader,
} from '@whombat/core';
import { HOUSE_MEMBERS_MINOR } from '@whombat/protocol/session';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { createBurrow } from '../commands/burrows';
import {
  accounts,
  burrows,
  houseActions,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseHistoryHourly,
  housePeopleMap,
  housePermissions,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { insertPerson } from '../domain/members';
import type {
  RawHaArea,
  RawHaDevice,
  RawHaEntity,
  RawHaExtendedEntity,
  RawHaFullState,
} from '../house/ha-mapper';
import { bindHouseService, closeHouseService } from '../house/index';
import { HouseService, houseServiceFor, setHouseServiceForTest } from '../house/service';
import type { TestSessionClient } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import { backupsFor } from './service';

const PASSWORD = 'correct horse battery';
const SRC_B = { burrow: 'burrow-hq' };

async function waitFor(pred: () => boolean, ms = 3_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function startFakeHaForBackup() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const nowSec = Math.floor(Date.now() / 1000);

  const floors = [{ floor_id: 'ground', name: 'Downstairs', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground', icon: 'mdi:silverware-fork-knife' },
    { area_id: 'hall', name: 'Hallway', floor_id: 'ground', icon: 'mdi:door' },
  ];
  const devices: RawHaDevice[] = [
    { id: 'ha_lamp', name: 'Kitchen lamp', area_id: 'kitchen' },
    { id: 'ha_thermo', name: 'Kitchen thermostat', area_id: 'kitchen' },
    { id: 'ha_temp', name: 'Kitchen temp', area_id: 'kitchen' },
    { id: 'ha_gate', name: 'Side gate', area_id: 'hall' },
  ];
  const entities: RawHaEntity[] = [
    {
      id: 'reg_lamp',
      entity_id: 'light.kitchen_lamp',
      device_id: 'ha_lamp',
      area_id: null,
      name: 'Kitchen lamp',
      platform: 'hue',
      unique_id: 'u_lamp',
    },
    {
      id: 'reg_thermo',
      entity_id: 'climate.kitchen_thermostat',
      device_id: 'ha_thermo',
      area_id: null,
      name: 'Thermostat',
      platform: 'tado',
      unique_id: 'u_thermo',
    },
    {
      id: 'reg_temp',
      entity_id: 'sensor.kitchen_temp',
      device_id: 'ha_temp',
      area_id: null,
      name: 'Temperature',
      platform: 'hue',
      unique_id: 'u_temp',
    },
    {
      id: 'reg_gate_btn',
      entity_id: 'button.side_gate',
      device_id: 'ha_gate',
      area_id: null,
      name: 'Side gate',
      platform: 'esphome',
      unique_id: 'u_gate_btn',
    },
    {
      id: 'reg_gate_contact',
      entity_id: 'binary_sensor.side_gate_contact',
      device_id: 'ha_gate',
      area_id: null,
      name: 'Side gate sensor',
      platform: 'esphome',
      unique_id: 'u_gate_contact',
    },
  ];
  const extended: Record<string, Partial<RawHaExtendedEntity>> = {
    'sensor.kitchen_temp': { device_class: 'temperature' },
    'binary_sensor.side_gate_contact': { device_class: 'door' },
  };
  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number }> = {
    'light.kitchen_lamp': { s: 'on', a: { friendly_name: 'Kitchen lamp' }, lc: nowSec },
    'climate.kitchen_thermostat': {
      s: 'heat',
      a: {
        friendly_name: 'Thermostat',
        current_temperature: 20.5,
        temperature: 20,
        min_temp: 10,
        max_temp: 30,
      },
      lc: nowSec,
    },
    'sensor.kitchen_temp': {
      s: '21.2',
      a: { friendly_name: 'Temperature', device_class: 'temperature', unit_of_measurement: '°C' },
      lc: nowSec,
    },
    'button.side_gate': { s: '2026-11-01T10:00:00Z', a: { friendly_name: 'Side gate' }, lc: nowSec },
    'binary_sensor.side_gate_contact': {
      s: 'off',
      a: { friendly_name: 'Side gate sensor', device_class: 'door' },
      lc: nowSec,
    },
    'person.mara': { s: 'home', a: { friendly_name: 'Mara', user_id: 'ha_u_mara' }, lc: nowSec },
    'person.noor': { s: 'home', a: { friendly_name: 'Noor', user_id: 'ha_u_noor' }, lc: nowSec },
  };
  const buildFullStates = (): RawHaFullState[] =>
    Object.entries(states).map(([entity_id, st]) => ({
      entity_id,
      state: st.s,
      attributes: st.a,
      last_changed: new Date(st.lc * 1000).toISOString(),
    }));

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
        return;
      }
      const id = msg.id as number;
      switch (msg.type) {
        case 'config/floor_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: floors }));
          return;
        case 'config/area_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: areas }));
          return;
        case 'config/device_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: devices }));
          return;
        case 'config/entity_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: entities }));
          return;
        case 'config/entity_registry/get_entries': {
          const req = (msg.entity_ids as string[]) ?? [];
          const result: Record<string, RawHaExtendedEntity | null> = {};
          for (const eid of req) {
            const base = entities.find((e) => e.entity_id === eid);
            result[eid] = base ? { ...base, ...(extended[eid] ?? {}) } : null;
          }
          ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
          return;
        }
        case 'get_states':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: buildFullStates() }));
          return;
        case 'get_config':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { state: 'RUNNING', unit_system: { temperature: '°C' } },
            }),
          );
          return;
        case 'subscribe_entities': {
          const eids = (msg.entity_ids as string[]) ?? [];
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) if (states[eid]) a[eid] = states[eid];
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        case 'subscribe_events':
        case 'unsubscribe_events':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        case 'call_service':
          ws.send(
            JSON.stringify({ id, type: 'result', success: true, result: { context: { id: 'ha_ctx_1' } } }),
          );
          return;
        case 'config/auth/list':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: [
                { id: 'ha_u_mara', name: 'Mara', is_owner: true, system_generated: false },
                { id: 'ha_u_noor', name: 'Noor', is_owner: false, system_generated: false },
              ],
            }),
          );
          return;
        default:
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    port,
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Decrypts a `.wbk` archive and returns its parsed manifest and entry texts by name. */
async function unpackBackup(bytes: Uint8Array, password: string) {
  const reader = new BackupFileReader();
  const chunks: Uint8Array[] = [...reader.push(bytes)];
  chunks.push(...(await reader.unlock(password)));
  chunks.push(...reader.finish());

  const tar = new TarReader();
  const entries = new Map<string, Uint8Array[]>();
  let current: string | null = null;
  for (const piece of chunks) {
    for (const ev of tar.push(piece)) {
      if (ev.type === 'entry') {
        current = ev.entry.name;
        entries.set(current, []);
      } else if (ev.type === 'data' && current) {
        entries.get(current)?.push(ev.data.slice());
      } else if (ev.type === 'end') {
        current = null;
      }
    }
  }
  tar.finish();

  const textOf = (name: string) => {
    const parts = entries.get(name);
    if (!parts) return null;
    return Buffer.concat(parts).toString('utf8');
  };
  const manifestRaw = entries.get('manifest.json');
  if (!manifestRaw) throw new Error('manifest.json missing');
  const manifest = decodeBackupFileManifest(Buffer.concat(manifestRaw));
  return { manifest, textOf, names: [...entries.keys()] };
}

const m = useManagedRuntime({ seed: true });
let fakeHa: Awaited<ReturnType<typeof startFakeHaForBackup>>;
let mara: Awaited<ReturnType<typeof m.enroll>>;
let owner: TestSessionClient;
let olderOwner: TestSessionClient;
let haUrl = '';
let haConnId = '';

let srcHouseId = '';
let srcKitchenRoomId = '';
let srcLampDeviceId = '';
let srcThermoDeviceId = '';
let srcTempCapId = '';
let srcGateDeviceId = '';
let srcGateContactCapId = '';
let srcNoorId = '';
let srcNoorAccountId = '';
const SRC_NOOR_EMAIL = 'noor@example.com';
let srcRemovedId = '';

let houseBackupBytes: Buffer = Buffer.alloc(0);
let multiBackupBytes: Buffer = Buffer.alloc(0);

async function insertMember(opts: {
  burrowId: string;
  invitedById: string;
  name: string;
  access: MemberAccess;
  email?: string;
  accountId?: string;
}): Promise<{ principalId: string; accountId: string; email: string }> {
  const accountId = opts.accountId ?? newId('account');
  const email = opts.email ?? `${accountId}@member.whombat.invalid`;
  if (!opts.accountId) {
    await m.t.services.db.insert(accounts).values({ id: accountId, email, name: opts.name });
  }
  const { result: principalId } = await m.t.services.pipeline.transact(opts.burrowId, async (session) =>
    insertPerson(session, {
      burrowId: opts.burrowId,
      name: opts.name,
      email,
      accountId,
      tone: '#a9c3d9',
      createdAt: m.t.services.clock(),
    }),
  );
  await m.t.services.db
    .update(principals)
    .set({ memberAccess: opts.access, invitedById: opts.invitedById })
    .where(eq(principals.id, principalId));
  return { principalId, accountId, email };
}

async function ok<T>(client: TestSessionClient, op: string, input: unknown): Promise<T> {
  const res = await client.request(op, input);
  if (res.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(res)}`);
  return res.output as T;
}

async function createAndDownload(
  client: TestSessionClient,
  categories: string[],
): Promise<{ file: BackupFileView; bytes: Buffer }> {
  const created = await ok<{ file: BackupFileView }>(client, 'backups.create', {
    params: SRC_B,
    body: { categories, password: PASSWORD },
  });
  await backupsFor(m.t.services).settle();
  const ready = await ok<{ file: BackupFileView }>(client, 'backups.get', {
    params: { ...SRC_B, backupFileId: created.file.id },
  });
  expect(ready.file.status).toBe('ready');
  const [ownerPrincipal] = await m.t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  const { path } = await backupsFor(m.t.services).downloadable(
    TEST_BURROW_ID,
    ownerPrincipal as never,
    ready.file.id,
  );
  return { file: ready.file, bytes: await readFile(path) };
}

async function uploadToBurrow(
  burrowId: string,
  slug: string,
  principalId: string,
  bytes: Buffer,
): Promise<BackupUploadView> {
  const staged = await ok<{ upload: BackupUploadView }>(owner, 'backups.stage', {
    params: { burrow: slug },
    body: { fileName: 'house.wbk', size: bytes.length },
  });
  const [p] = await m.t.services.db.select().from(principals).where(eq(principals.id, principalId));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const target = await backupsFor(m.t.services).sessionTarget(burrowId, p as never, staged.upload.id, {
    size: bytes.length,
    sha256,
  });
  await writeFile(target.path, bytes);
  await target.complete(sha256);
  const got = await ok<{ upload: BackupUploadView }>(owner, 'backups.getUpload', {
    params: { burrow: slug, stagedBackupId: staged.upload.id },
  });
  return got.upload;
}

beforeAll(async () => {
  fakeHa = await startFakeHaForBackup();
  haUrl = `http://10.100.0.12:${fakeHa.port}`;
  mara = await m.enroll(IDS.mara);
  owner = await m.client(mara, { minor: HOUSE_MEMBERS_MINOR });
  olderOwner = await m.client(mara, { minor: HOUSE_MEMBERS_MINOR - 1 });

  const pool = new HaLivePool(
    m.t.services,
    async (_s, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('fake ha open timeout')), deadlineMs);
        ws.once('open', () => {
          clearTimeout(timer);
          resolve();
        });
        ws.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      return haSession(q, 'fake-token', deadlineMs);
    },
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);

  const houseSvc = new HouseService(m.t.services, { debounceMs: 30, frameThrottleMs: 20 });
  setHouseServiceForTest(m.t.services, houseSvc);
  bindHouseService(m.t.services);

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Home Assistant',
    fields: { url: haUrl },
    secret: 'fake-token',
  });
});

afterAll(async () => {
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
  await fakeHa?.close();
});

describe('House backup files', () => {
  it('offers house only where a house exists, hides it from older apps, and raises schemaVersion to 11 only when a file holds a house', async () => {
    // 1. Before House is set up: not offered, not in defaults, create(['house']) refused.
    const estBefore = await ok<BackupEstimate>(owner, 'backups.estimate', { params: SRC_B });
    expect(estBefore.categories.find((c) => c.id === 'house')).toEqual({
      id: 'house',
      count: 0,
      bytes: 0,
      offered: false,
    });
    const defBefore = await ok<BackupDefaults>(owner, 'backups.defaults', { params: SRC_B });
    expect(defBefore.categories).not.toContain('house');

    const refusedCreate = await owner.request('backups.create', {
      params: SRC_B,
      body: { categories: ['house'], password: PASSWORD },
    });
    expect(refusedCreate.t).toBe('error');

    // 2. Add an active member (Noor) and a removed member (Ghost), then set up House.
    const noor = await insertMember({
      burrowId: TEST_BURROW_ID,
      invitedById: IDS.mara,
      name: 'Noor',
      access: 'ask',
      email: SRC_NOOR_EMAIL,
    });
    srcNoorId = noor.principalId;
    srcNoorAccountId = noor.accountId;
    const ghost = await insertMember({
      burrowId: TEST_BURROW_ID,
      invitedById: IDS.mara,
      name: 'Ghost',
      access: 'talk',
    });
    srcRemovedId = ghost.principalId;

    const setup = await ok<{
      houseId: string;
      sources: { id: string; engine: string }[];
      rooms: { id: string; name: string }[];
    }>(owner, 'house.setup', {
      params: SRC_B,
      body: { name: 'Cedar House', connectionIds: [haConnId] },
    });
    srcHouseId = setup.houseId;
    srcKitchenRoomId = setup.rooms.find((r) => r.name === 'Kitchen')?.id ?? '';
    const haSourceId = setup.sources[0]?.id ?? '';
    await waitFor(() => houseServiceFor(m.t.services).ha.health(haSourceId)?.answering === true);

    const caps = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, srcHouseId));
    const capBy = (eid: string) => caps.find((c) => c.entityId === eid) as (typeof caps)[number];
    srcLampDeviceId = capBy('light.kitchen_lamp').deviceId;
    srcThermoDeviceId = capBy('climate.kitchen_thermostat').deviceId;
    srcTempCapId = capBy('sensor.kitchen_temp').id;
    srcGateDeviceId = capBy('button.side_gate').deviceId;
    srcGateContactCapId = capBy('binary_sensor.side_gate_contact').id;

    // Configure house settings, device limits, class, paired contact, For you, people mapping, member permissions, and run an action.
    const settingsBefore = await ok<HouseSettingsResponse>(owner, 'house.settings', { params: SRC_B });
    await ok(owner, 'house.rooms.set', {
      params: SRC_B,
      body: {
        revision: settingsBefore.revision,
        name: 'Cedar House',
        temperatureUnit: 'C',
        insideSensorIds: [srcTempCapId],
        climateLimits: { minTemp: 16, maxTemp: 23, unit: 'C' },
        groups: settingsBefore.groups.map((g) => ({
          id: g.id,
          name: g.name,
          kind: g.kind,
          position: g.position,
        })),
        rooms: settingsBefore.rooms.map((r) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: r.position,
        })),
      },
    });
    await ok(owner, 'house.devices.set', {
      params: SRC_B,
      body: {
        deviceId: srcThermoDeviceId,
        climateLimits: { minTemp: 18, maxTemp: 22, unit: 'C' },
      },
    });
    await ok(owner, 'house.devices.set', {
      params: SRC_B,
      body: {
        deviceId: srcGateDeviceId,
        deviceClass: 'door',
        pairedContactId: srcGateContactCapId,
      },
    });
    await ok(owner, 'house.forYou.set', {
      params: SRC_B,
      body: {
        tiles: [
          { kind: 'room', roomId: srcKitchenRoomId },
          { kind: 'device', deviceId: srcLampDeviceId },
        ],
      },
    });
    const refreshedSettings = await ok<HouseSettingsResponse>(owner, 'house.settings', { params: SRC_B });
    const maraMap = refreshedSettings.peopleMapping.find((p) => p.haUserId === 'ha_u_mara');
    const noorMap = refreshedSettings.peopleMapping.find((p) => p.haUserId === 'ha_u_noor');
    expect(maraMap && noorMap).toBeTruthy();
    await ok(owner, 'house.people.set', {
      params: SRC_B,
      body: {
        mappings: [
          { id: maraMap?.id, principalId: IDS.mara, confirmed: true },
          { id: noorMap?.id, principalId: srcNoorId, confirmed: true },
        ],
      },
    });
    await ok(owner, 'house.permissions.set', {
      params: SRC_B,
      body: {
        principalId: srcNoorId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
        defaultForYou: [{ kind: 'room', roomId: srcKitchenRoomId }],
      },
    });
    // Also save Noor's own For you row, and Ghost's permissions before removing Ghost.
    await m.t.services.db.insert(houseForYou).values({
      houseId: srcHouseId,
      principalId: srcNoorId,
      tiles: [{ kind: 'device', deviceId: srcLampDeviceId }],
      updatedAt: m.t.services.clock(),
    });
    await ok(owner, 'house.permissions.set', {
      params: SRC_B,
      body: {
        principalId: srcRemovedId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
      },
    });
    await m.t.services.db
      .update(principals)
      .set({ memberRemovedAt: m.t.services.clock() })
      .where(eq(principals.id, srcRemovedId));

    // Record a real House action so we prove `house_actions` never enters the backup file.
    await ok(owner, 'house.act', {
      params: SRC_B,
      body: {
        deviceId: srcLampDeviceId,
        capabilityId: capBy('light.kitchen_lamp').id,
        action: { kind: 'turn_off' },
      },
    });
    const actionRows = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.houseId, srcHouseId));
    expect(actionRows.length).toBeGreaterThanOrEqual(1);

    // 3. Current app sees `house` offered & in defaults; older app (< minor 46) sees NO `house` anywhere!
    const estNow = await ok<BackupEstimate>(owner, 'backups.estimate', { params: SRC_B });
    expect(estNow.categories.find((c) => c.id === 'house')).toMatchObject({
      id: 'house',
      count: 1,
      offered: true,
    });
    const defNow = await ok<BackupDefaults>(owner, 'backups.defaults', { params: SRC_B });
    expect(defNow.categories).toContain('house');

    const estOld = await ok<BackupEstimate>(olderOwner, 'backups.estimate', { params: SRC_B });
    expect(estOld.categories.some((c) => c.id === 'house')).toBe(false);
    const defOld = await ok<BackupDefaults>(olderOwner, 'backups.defaults', { params: SRC_B });
    expect(defOld.categories).not.toContain('house');

    // 3b. Saving defaults from an older app (< minor 46) preserves `house` when it was already saved.
    const savedWithHouse = await ok<BackupDefaults>(owner, 'backups.setDefaults', {
      params: SRC_B,
      body: { categories: ['settings', 'house'] },
    });
    expect(savedWithHouse.categories).toEqual(['settings', 'house']);

    const savedFromOld = await ok<BackupDefaults>(olderOwner, 'backups.setDefaults', {
      params: SRC_B,
      body: { categories: ['settings', 'messages'] },
    });
    expect(savedFromOld.categories).toEqual(['settings', 'messages']);

    const defAfterOldSave = await ok<BackupDefaults>(owner, 'backups.defaults', { params: SRC_B });
    expect(defAfterOldSave.categories).toEqual(['settings', 'messages', 'house']);

    // 4. Backup WITHOUT `house` keeps schemaVersion <= 9 AND strips `house` from `settings.jsonl`'s `backupDefaults`
    //    so schema-9 servers can parse `settings.jsonl` even when the burrow has `house` in its saved defaults!
    const withoutHouse = await createAndDownload(owner, ['settings']);
    const unpackedNoHouse = await unpackBackup(withoutHouse.bytes, PASSWORD);
    expect(unpackedNoHouse.manifest.schemaVersion).toBeLessThanOrEqual(BACKUP_SCHEMA_BEFORE_HOUSE);
    expect(unpackedNoHouse.names).not.toContain('house.jsonl');
    const settingsNoHouse = (unpackedNoHouse.textOf('settings.jsonl') ?? '')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; backupDefaults?: string[] | null })
      .find((r) => r.type === 'settings');
    expect(settingsNoHouse?.backupDefaults).toEqual(['settings', 'messages']);

    // 4b. Multi-category backup WITH `settings`, `house`, and `messages` keeps `house` in `backupDefaults`
    //     (schemaVersion 11) and lets Test 2 verify `house.reset` + `house.changed` fire right after `house` commits.
    const withSettingsHouseMessages = await createAndDownload(owner, ['settings', 'house', 'messages']);
    multiBackupBytes = withSettingsHouseMessages.bytes;
    const unpackedMulti = await unpackBackup(multiBackupBytes, PASSWORD);
    expect(unpackedMulti.manifest.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    const settingsWithHouse = (unpackedMulti.textOf('settings.jsonl') ?? '')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; backupDefaults?: string[] | null })
      .find((r) => r.type === 'settings');
    expect(settingsWithHouse?.backupDefaults).toEqual(['settings', 'messages', 'house']);

    // 5. Backup WITH `house` alone rises schemaVersion to 11, holds no secrets, and excludes actions & removed members!
    // Clear the settings-only and multi files first so we stay under BACKUP_FILES_MAX (3).
    await ok(owner, 'backups.remove', {
      params: { ...SRC_B, backupFileId: withSettingsHouseMessages.file.id },
    });
    const withHouse = await createAndDownload(owner, ['house']);
    expect(withHouse.file.includesSecrets).toBe(false);
    houseBackupBytes = withHouse.bytes;

    const unpacked = await unpackBackup(houseBackupBytes, PASSWORD);
    expect(unpacked.manifest.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(unpacked.manifest.schemaVersion).toBe(11);
    expect(unpacked.manifest.includesSecrets).toBe(false);
    const houseJsonl = unpacked.textOf('house.jsonl') ?? '';
    const houseRecords = houseJsonl
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; principalId?: string });
    const recordTypes = new Set(houseRecords.map((r) => r.type));
    expect(recordTypes).toEqual(
      new Set([
        'house',
        'house_source',
        'house_group',
        'house_room',
        'house_device',
        'house_capability',
        'house_for_you',
        'house_person_map',
        'house_permission',
      ]),
    );
    // Never holds action records, removed members' permissions, or room screen credentials.
    expect(houseJsonl).not.toContain('house_action');
    expect(houseJsonl).not.toContain(actionRows[0]?.id ?? 'hac_');
    expect(houseJsonl).not.toContain(srcRemovedId);
    expect(houseJsonl).not.toContain('fake-token');
    expect(houseRecords.filter((r) => r.type === 'house_permission').map((r) => r.principalId)).toEqual([
      srcNoorId,
    ]);

    // Older app's `backups.list` omits the house-only file completely (while keeping the settings file!).
    const oldList = await ok<{ files: BackupFileView[] }>(olderOwner, 'backups.list', { params: SRC_B });
    expect(oldList.files.some((f) => f.id === withoutHouse.file.id)).toBe(true);
    expect(oldList.files.some((f) => f.id === withHouse.file.id)).toBe(false);

    // Older app inspecting an uploaded file that holds `house` is refused with `newer_format`.
    const stagedForOld = await uploadToBurrow(TEST_BURROW_ID, 'burrow-hq', IDS.mara, houseBackupBytes);
    const oldInspect = await olderOwner.request('backups.inspect', {
      params: { ...SRC_B, stagedBackupId: stagedForOld.id },
      body: { password: PASSWORD },
    });
    expect(oldInspect.t).toBe('error');
    if (oldInspect.t === 'error') {
      expect((oldInspect.details as { code?: string } | undefined)?.code).toBe('backup_file.newer_format');
    }
  });

  it('restores house onto a fresh Whombat WITH matching connection and active member, and stays idempotent on re-restore', async () => {
    const fresh = await createBurrow(m.t.services, mara.accountId, 'Matched Target', { besideOwn: true });
    const [bRow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, fresh.burrowId));
    const slug = bRow?.slug as string;

    // Fresh box has a matching HA connection (same catalogId + address) and an active member Noor matching by email.
    const targetHaConnId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: fresh.burrowId,
      label: 'Home Assistant',
      fields: { url: haUrl },
      secret: 'fake-token',
    });
    const targetNoor = await insertMember({
      burrowId: fresh.burrowId,
      invitedById: fresh.principalId,
      name: 'Noor',
      access: 'ask',
      email: SRC_NOOR_EMAIL,
      accountId: srcNoorAccountId,
    });

    const upload = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, multiBackupBytes);
    const preview = await ok<BackupRestorePreview>(owner, 'backups.inspect', {
      params: { burrow: slug, stagedBackupId: upload.id },
      body: { password: PASSWORD },
    });
    expect(preview.categories.find((c) => c.id === 'house')).toMatchObject({
      id: 'house',
      count: 1,
      new: 1,
      here: 0,
      different: 0,
    });

    // Record commit calls + bus frames to prove `house.reset` and `house.changed` fire right after `house` commits,
    // BEFORE later categories (`messages`) start and BEFORE `backup.restored` (never after every category).
    const restoreTrace: string[] = [];
    const origCommit = m.t.services.pipeline.commit.bind(m.t.services.pipeline);
    const commitSpy = vi.spyOn(m.t.services.pipeline, 'commit').mockImplementation((...args) => {
      const [cmd, input] = args;
      const cmdName = typeof cmd === 'string' ? cmd : cmd.name;
      if (cmdName === 'backup.restore_batch') {
        const cat = (input as { category?: string } | undefined)?.category ?? 'unknown';
        restoreTrace.push(`batch:${cat}`);
      } else if (cmdName === 'backup.restored') {
        restoreTrace.push('backup.restored');
      }
      return origCommit(...args);
    });
    const offTrace = m.t.services.bus.onFrame((frame) => {
      if (frame.event.type === 'house.reset' && frame.topic === `house:${fresh.burrowId}`) {
        restoreTrace.push('house.reset');
      } else if (frame.event.type === 'house.changed' && frame.topic === `me:${targetNoor.principalId}`) {
        restoreTrace.push('house.changed');
      }
    });

    try {
      const started = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
        params: { burrow: slug, stagedBackupId: upload.id },
        body: { password: PASSWORD, categories: ['house', 'messages'], onDifferent: 'keep' },
      });
      await backupsFor(m.t.services).settle();
      const done = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
        params: { burrow: slug, restoreId: started.restore.id },
      });
      expect(done.restore.status).toBe('done');
      expect(done.restore.summary?.categories).toContainEqual({
        id: 'house',
        added: 1,
        updated: 0,
        unchanged: 0,
        kept: 0,
        skipped: 0,
      });
    } finally {
      offTrace();
      commitSpy.mockRestore();
    }

    const lastHouseBatch = restoreTrace.lastIndexOf('batch:house');
    const resetIdx = restoreTrace.indexOf('house.reset');
    const changedIdx = restoreTrace.indexOf('house.changed');
    const firstMessagesBatch = restoreTrace.indexOf('batch:messages');
    const restoredIdx = restoreTrace.indexOf('backup.restored');
    expect(lastHouseBatch).toBeGreaterThanOrEqual(0);
    expect(resetIdx).toBeGreaterThan(lastHouseBatch);
    expect(changedIdx).toBeGreaterThan(lastHouseBatch);
    expect(firstMessagesBatch).toBeGreaterThan(resetIdx);
    expect(firstMessagesBatch).toBeGreaterThan(changedIdx);
    expect(restoredIdx).toBeGreaterThan(firstMessagesBatch);
    // Fired once (right after `house`), never repeated after later categories.
    expect(restoreTrace.filter((x) => x === 'house.reset')).toHaveLength(1);
    expect(restoreTrace.filter((x) => x === 'house.changed')).toHaveLength(1);

    // Verify restored DB rows: house, matched source, groups, rooms, devices/limits/classes, pairedContactId, insideSensorIds, For you, mappings, permissions!
    const [restoredHouse] = await m.t.services.db
      .select()
      .from(houses)
      .where(eq(houses.burrowId, fresh.burrowId));
    expect(restoredHouse).toMatchObject({
      name: 'Cedar House',
      temperatureUnit: 'C',
      climateLimits: { minTemp: 16, maxTemp: 23, unit: 'C' },
    });
    expect(restoredHouse?.insideSensorIds).toHaveLength(1);

    const restoredSources = await m.t.services.db
      .select()
      .from(houseSources)
      .where(eq(houseSources.houseId, restoredHouse?.id ?? ''));
    expect(restoredSources).toHaveLength(1);
    expect(restoredSources[0]?.connectionId).toBe(targetHaConnId);

    const restoredRooms = await m.t.services.db
      .select()
      .from(houseRooms)
      .where(eq(houseRooms.houseId, restoredHouse?.id ?? ''));
    expect(restoredRooms.map((r) => r.name).sort()).toEqual(['Hallway', 'Kitchen']);

    const restoredDevices = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.houseId, restoredHouse?.id ?? ''));
    const thermo = restoredDevices.find((d) => d.name === 'Kitchen thermostat');
    const gate = restoredDevices.find((d) => d.name === 'Side gate');
    expect(thermo?.climateLimits).toEqual({ minTemp: 18, maxTemp: 22, unit: 'C' });
    expect(thermo?.missingSince).toBeNull();
    expect(gate?.deviceClass).toBe('door');
    expect(gate?.ownerSetClass).toBe(true);

    const restoredCaps = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, restoredHouse?.id ?? ''));
    const restoredGateBtn = restoredCaps.find((c) => c.entityId === 'button.side_gate');
    const restoredGateContact = restoredCaps.find((c) => c.entityId === 'binary_sensor.side_gate_contact');
    const restoredTempCap = restoredCaps.find((c) => c.entityId === 'sensor.kitchen_temp');
    expect(restoredGateBtn?.pairedContactId).toBe(restoredGateContact?.id);
    expect(restoredHouse?.insideSensorIds).toEqual([restoredTempCap?.id]);

    // Owner and matched member Noor both got their For you rows, confirmed HA mappings, and Noor's permissions!
    const restoredForYou = await m.t.services.db
      .select()
      .from(houseForYou)
      .where(eq(houseForYou.houseId, restoredHouse?.id ?? ''));
    expect(restoredForYou.find((r) => r.principalId === fresh.principalId)?.tiles).toHaveLength(2);
    expect(restoredForYou.find((r) => r.principalId === targetNoor.principalId)?.tiles).toHaveLength(1);

    const restoredMaps = await m.t.services.db
      .select()
      .from(housePeopleMap)
      .where(eq(housePeopleMap.houseId, restoredHouse?.id ?? ''));
    expect(restoredMaps.find((r) => r.haUserId === 'ha_u_mara')).toMatchObject({
      principalId: fresh.principalId,
      confirmed: true,
    });
    expect(restoredMaps.find((r) => r.haUserId === 'ha_u_noor')).toMatchObject({
      principalId: targetNoor.principalId,
      confirmed: true,
    });

    const restoredPerms = await m.t.services.db
      .select()
      .from(housePermissions)
      .where(eq(housePermissions.houseId, restoredHouse?.id ?? ''));
    expect(restoredPerms).toHaveLength(1);
    expect(restoredPerms[0]).toMatchObject({
      principalId: targetNoor.principalId,
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
    });
    expect(restoredPerms[0]?.defaultForYou).toHaveLength(1);

    // Re-restoring the same file adds nothing and creates no duplicate rooms/devices.
    const upload2 = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, houseBackupBytes);
    const preview2 = await ok<BackupRestorePreview>(owner, 'backups.inspect', {
      params: { burrow: slug, stagedBackupId: upload2.id },
      body: { password: PASSWORD },
    });
    expect(preview2.categories.find((c) => c.id === 'house')).toMatchObject({
      id: 'house',
      count: 1,
      new: 0,
      here: 1,
      different: 0,
    });
    const started2 = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: upload2.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'keep' },
    });
    await backupsFor(m.t.services).settle();
    const done2 = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: started2.restore.id },
    });
    expect(done2.restore.status).toBe('done');
    expect(
      await m.t.services.db
        .select()
        .from(houseRooms)
        .where(eq(houseRooms.houseId, restoredHouse?.id ?? '')),
    ).toHaveLength(2);
    expect(
      await m.t.services.db
        .select()
        .from(houseDevices)
        .where(eq(houseDevices.houseId, restoredHouse?.id ?? '')),
    ).toHaveLength(restoredDevices.length);

    // Change house name on target, verify `keep` leaves it and `replace` restores the backup's name.
    await m.t.services.db
      .update(houses)
      .set({ name: 'Renamed Locally' })
      .where(eq(houses.id, restoredHouse?.id ?? ''));

    const uploadKeep = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, houseBackupBytes);
    const runKeep = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: uploadKeep.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'keep' },
    });
    await backupsFor(m.t.services).settle();
    const doneKeep = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: runKeep.restore.id },
    });
    expect(doneKeep.restore.summary?.categories[0]?.kept).toBe(1);
    const [afterKeep] = await m.t.services.db
      .select({ name: houses.name })
      .from(houses)
      .where(eq(houses.id, restoredHouse?.id ?? ''));
    expect(afterKeep?.name).toBe('Renamed Locally');

    const uploadRep = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, houseBackupBytes);
    const runRep = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: uploadRep.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'replace' },
    });
    await backupsFor(m.t.services).settle();
    const doneRep = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: runRep.restore.id },
    });
    expect(doneRep.restore.summary?.categories[0]?.updated).toBe(1);
    const [afterRep] = await m.t.services.db
      .select({ name: houses.name })
      .from(houses)
      .where(eq(houses.id, restoredHouse?.id ?? ''));
    expect(afterRep?.name).toBe('Cedar House');
  });

  it('keeps unmatched source devices unavailable and gives unmatched or removed people nothing on restore', async () => {
    const fresh = await createBurrow(m.t.services, mara.accountId, 'Unmatched Target', { besideOwn: true });
    const [bRow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, fresh.burrowId));
    const slug = bRow?.slug as string;

    // NO HA connection on target; add:
    // 1. an unrelated active member (Sam);
    // 2. an ACTIVE member with the SAME display name and handle ("Noor") but a DIFFERENT email (must get NOTHING!);
    // 3. a REMOVED member with Noor's email (must also get NOTHING!).
    await insertMember({
      burrowId: fresh.burrowId,
      invitedById: fresh.principalId,
      name: 'Sam',
      access: 'ask',
    });
    await insertMember({
      burrowId: fresh.burrowId,
      invitedById: fresh.principalId,
      name: 'Noor',
      access: 'ask',
      email: 'noor-other@example.com',
    });
    const removedNoor = await insertMember({
      burrowId: fresh.burrowId,
      invitedById: fresh.principalId,
      name: 'Noor (removed)',
      access: 'ask',
      email: SRC_NOOR_EMAIL,
      accountId: srcNoorAccountId,
    });
    await m.t.services.db
      .update(principals)
      .set({ memberRemovedAt: m.t.services.clock() })
      .where(eq(principals.id, removedNoor.principalId));

    const upload = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, houseBackupBytes);
    const started = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: upload.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'keep' },
    });
    await backupsFor(m.t.services).settle();
    const done = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: started.restore.id },
    });
    expect(done.restore.status).toBe('done');

    const [restoredHouse] = await m.t.services.db
      .select()
      .from(houses)
      .where(eq(houses.burrowId, fresh.burrowId));
    expect(restoredHouse?.name).toBe('Cedar House');

    // Unmatched source has connectionId: null, and ALL its devices and capabilities stay unavailable (`missingSince !== null`).
    const sources = await m.t.services.db
      .select()
      .from(houseSources)
      .where(eq(houseSources.houseId, restoredHouse?.id ?? ''));
    expect(sources).toHaveLength(1);
    expect(sources[0]?.connectionId).toBeNull();

    const devs = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.houseId, restoredHouse?.id ?? ''));
    expect(devs.length).toBeGreaterThan(0);
    expect(devs.every((d) => d.missingSince !== null)).toBe(true);

    const caps = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, restoredHouse?.id ?? ''));
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((c) => c.missingSince !== null)).toBe(true);

    // Overview reports the unmatched source as not answering, and room devices report `available: false`.
    const overview = await ok<HouseOverview>(owner, 'house.overview', { params: { burrow: slug } });
    expect(overview.sourcesNotAnswering).toHaveLength(1);
    expect(overview.sourcesNotAnswering[0]?.connectionId).toBeNull();

    const kitchen = await ok<{ devices: { available: boolean }[] }>(owner, 'house.room', {
      params: { burrow: slug, roomId: overview.groups[0]?.rooms.find((r) => r.name === 'Kitchen')?.id ?? '' },
      query: {},
    });
    expect(kitchen.devices.length).toBeGreaterThan(0);
    expect(kitchen.devices.every((d) => d.available === false)).toBe(true);

    // Unmatched/removed people get NOTHING: zero `house_permissions` rows, only owner's `house_for_you`,
    // and Noor's HA person mapping stays unlinked & unconfirmed!
    const perms = await m.t.services.db
      .select()
      .from(housePermissions)
      .where(eq(housePermissions.houseId, restoredHouse?.id ?? ''));
    expect(perms).toEqual([]);

    const forYouRows = await m.t.services.db
      .select()
      .from(houseForYou)
      .where(eq(houseForYou.houseId, restoredHouse?.id ?? ''));
    expect(forYouRows.map((r) => r.principalId)).toEqual([fresh.principalId]);

    const maps = await m.t.services.db
      .select()
      .from(housePeopleMap)
      .where(eq(housePeopleMap.houseId, restoredHouse?.id ?? ''));
    expect(maps.find((r) => r.haUserId === 'ha_u_mara')).toMatchObject({
      principalId: fresh.principalId,
      confirmed: true,
    });
    expect(maps.find((r) => r.haUserId === 'ha_u_noor')).toMatchObject({
      principalId: null,
      confirmed: false,
    });

    // No action records came back either.
    const restoredActions = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.houseId, restoredHouse?.id ?? ''));
    expect(restoredActions).toEqual([]);
  });

  it('carries a paused Home Assistant and a removed one’s kept devices, and brings them back that way', async () => {
    const db = m.t.services.db;
    const now = m.t.services.clock();
    const [haSource] = await db
      .select()
      .from(houseSources)
      .where(
        and(
          eq(houseSources.houseId, srcHouseId),
          eq(houseSources.engine, 'homeassistant'),
          isNull(houseSources.retiredAt),
        ),
      );
    if (!haSource) throw new Error('no Home Assistant source');
    const { bytes: liveBytes } = await createAndDownload(owner, ['house']);
    // The owner paused Home Assistant, and a Home Assistant removed before left a device that never moved, kept with
    // its history.
    const pausedAt = new Date(now.getTime() - 3_600_000);
    const retiredAt = new Date(now.getTime() - 86_400_000);
    await db.update(houseSources).set({ enabled: false, pausedAt }).where(eq(houseSources.id, haSource.id));
    const kept = {
      source: newId('houseSource'),
      device: newId('houseDevice'),
      cap: newId('houseCapability'),
    };
    const at = { createdAt: retiredAt, updatedAt: retiredAt };
    await db.insert(houseSources).values({
      id: kept.source,
      houseId: srcHouseId,
      burrowId: TEST_BURROW_ID,
      engine: 'homeassistant',
      connectionId: null,
      name: 'Old Home Assistant',
      readOnly: true,
      enabled: false,
      retiredAt,
      ...at,
    });
    await db.insert(houseDevices).values({
      id: kept.device,
      houseId: srcHouseId,
      sourceId: kept.source,
      engine: 'homeassistant',
      placement: 'room',
      roomId: srcKitchenRoomId,
      name: 'Pantry thermometer',
      deviceClass: 'everyday',
      hidden: true,
      externalId: 'ha-device-pantry',
      deviceExternalId: 'ha-device-pantry',
      missingSince: retiredAt,
      goneAt: retiredAt,
      ...at,
    });
    await db.insert(houseCapabilities).values({
      id: kept.cap,
      houseId: srcHouseId,
      deviceId: kept.device,
      sourceId: kept.source,
      kind: 'sensor',
      name: 'Temperature',
      externalId: 'sensor.pantry_temperature',
      deviceExternalId: 'ha-device-pantry',
      entityId: 'sensor.pantry_temperature',
      readOnly: true,
      meta: { deviceClass: 'temperature', unit: '°C', min: null, max: null, step: null },
      position: 0,
      ...at,
    });
    await db.insert(houseHistoryHourly).values(
      Array.from({ length: 3 }, (_, i) => ({
        capabilityId: kept.cap,
        bucketStart: new Date(Date.parse('2026-11-01T00:00:00.000Z') + i * 3_600_000),
        statKind: 'measurement' as const,
        unit: '°C',
        mean: 12 + i,
        min: 11,
        max: 15,
        sum: null,
        state: 12,
        change: null,
        samples: 12,
        coveredMs: 3_600_000,
        origin: 'ha_import' as const,
        updatedAt: retiredAt,
      })),
    );

    const { bytes } = await createAndDownload(owner, ['house']);
    const unpacked = await unpackBackup(bytes, PASSWORD);
    const lines = (unpacked.textOf('house.jsonl') ?? '')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; id?: string; pausedAt?: string; retiredAt?: string });
    expect(lines.find((l) => l.id === haSource.id)?.pausedAt).toBe(pausedAt.toISOString());
    expect(lines.find((l) => l.id === kept.source)?.retiredAt).toBe(retiredAt.toISOString());
    expect(lines.some((l) => l.type === 'house_device' && l.id === kept.device)).toBe(true);

    // A fresh box with the same Home Assistant connection.
    const fresh = await createBurrow(m.t.services, mara.accountId, 'Paused Target', { besideOwn: true });
    const [bRow] = await db.select().from(burrows).where(eq(burrows.id, fresh.burrowId));
    const slug = bRow?.slug as string;
    const targetHaConnId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: fresh.burrowId,
      label: 'Home Assistant',
      fields: { url: haUrl },
      secret: 'fake-token',
    });
    const upload = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, bytes);
    const started = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: upload.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'keep' },
    });
    await backupsFor(m.t.services).settle();
    const done = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: started.restore.id },
    });
    expect(done.restore.status).toBe('done');

    const [house] = await db.select().from(houses).where(eq(houses.burrowId, fresh.burrowId));
    const sources = await db
      .select()
      .from(houseSources)
      .where(eq(houseSources.houseId, house?.id ?? ''));
    // Paused stays paused: switched off, so this box doesn't start talking to that Home Assistant by itself.
    const paused = sources.find((s) => s.connectionId === targetHaConnId);
    expect(paused).toMatchObject({ enabled: false, retiredAt: null });
    expect(paused?.pausedAt?.toISOString()).toBe(pausedAt.toISOString());
    expect(houseServiceFor(m.t.services).ha.health(paused?.id ?? '')).toBeNull();
    // Removed stays removed: no connection, never on, its kept device gone and hidden, with its history.
    const restoredKept = sources.find((s) => s.retiredAt !== null);
    // (The file's ids are taken here: this box shares its database with the one the file came from.)
    expect(restoredKept).toMatchObject({
      name: 'Old Home Assistant',
      connectionId: null,
      enabled: false,
      readOnly: true,
      pausedAt: null,
    });
    const [device] = await db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.sourceId, restoredKept?.id ?? ''));
    expect(device).toMatchObject({ name: 'Pantry thermometer', hidden: true });
    expect(device?.goneAt?.toISOString()).toBe(retiredAt.toISOString());
    const [cap] = await db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.deviceId, device?.id ?? ''));
    expect(
      await db
        .select()
        .from(houseHistoryHourly)
        .where(eq(houseHistoryHourly.capabilityId, cap?.id ?? '')),
    ).toHaveLength(3);
    const settings = await ok<HouseSettingsResponse>(owner, 'house.settings', { params: { burrow: slug } });
    expect(settings.sources.find((s) => s.id === paused?.id)?.answering).toBe(true);

    // A file from before the pause, restored over it, leaves it paused: resuming is the owner's own switch.
    const liveUpload = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, liveBytes);
    const replaced = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: liveUpload.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'replace' },
    });
    await backupsFor(m.t.services).settle();
    const replacedDone = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: replaced.restore.id },
    });
    expect(replacedDone.restore.status).toBe('done');
    const [still] = await db
      .select()
      .from(houseSources)
      .where(eq(houseSources.id, paused?.id ?? ''));
    expect(still).toMatchObject({ enabled: false, connectionId: targetHaConnId });
    expect(still?.pausedAt?.toISOString()).toBe(pausedAt.toISOString());
  });

  it('carries the energy meter picks and puts them on the meters that came back', async () => {
    const db = m.t.services.db;
    // One picked meter came back; the other was gone before the file was made.
    const goneCapId = newId('houseCapability');
    await db
      .update(houses)
      .set({
        energyPicks: {
          picks: {
            gridIn: [srcTempCapId],
            gridOut: [],
            solar: [goneCapId],
            batteryIn: [],
            batteryOut: [],
            devices: [],
          },
          origin: 'owner',
        },
      })
      .where(eq(houses.id, srcHouseId));

    const { bytes } = await createAndDownload(owner, ['house']);
    const fresh = await createBurrow(m.t.services, mara.accountId, 'Energy Target', { besideOwn: true });
    const [bRow] = await db.select().from(burrows).where(eq(burrows.id, fresh.burrowId));
    const slug = bRow?.slug as string;
    const upload = await uploadToBurrow(fresh.burrowId, slug, fresh.principalId, bytes);
    const started = await ok<{ restore: BackupRestoreView }>(owner, 'backups.restore', {
      params: { burrow: slug, stagedBackupId: upload.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent: 'keep' },
    });
    await backupsFor(m.t.services).settle();
    const done = await ok<{ restore: BackupRestoreView }>(owner, 'backups.getRestore', {
      params: { burrow: slug, restoreId: started.restore.id },
    });
    expect(done.restore.status).toBe('done');

    const [house] = await db.select().from(houses).where(eq(houses.burrowId, fresh.burrowId));
    const [temp] = await db
      .select({ id: houseCapabilities.id })
      .from(houseCapabilities)
      .where(
        and(
          eq(houseCapabilities.houseId, house?.id ?? ''),
          eq(houseCapabilities.entityId, 'sensor.kitchen_temp'),
        ),
      );
    expect(temp).toBeDefined();
    expect(house?.energyPicks).toEqual({
      picks: { gridIn: [temp?.id], gridOut: [], solar: [], batteryIn: [], batteryOut: [], devices: [] },
      origin: 'owner',
    });
  });
});
