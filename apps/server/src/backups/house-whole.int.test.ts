/**
 * Postgres integration test for a whole house in a backup file: a house that runs on Whombat's own integrations (a
 * native source in a real `@whombat/house` process), with scenes, the alarm, helpers, a sequence, hourly history, its
 * spot, Apple Home and a cold watch, goes into a file; the house's rows are then gone from the database (as on a fresh
 * box) and the file is restored into a new burrow with a second, fresh house service. The house reads the same: the
 * same ids, its devices not missing, the native source attached to its instance again, the alarm disarmed, the house
 * service held until its owner starts it.
 *
 * Needs Postgres: real backup encryption, the restore's commit pipeline and the house tables; and the house service's
 * bundle, built and run twice.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BACKUP_SCHEMA_VERSION,
  BackupFileReader,
  type BackupFileView,
  type BackupRestoreView,
  type BackupUploadView,
  decodeBackupFileManifest,
  HOUSE_SERVICE_COPY_FORMAT,
  type HouseNativeInstancesResponse,
  type HouseRoomsSetResponse,
  type HouseServiceCopy,
  type HouseServiceNativeDevice,
  TarReader,
  tarEnd,
  tarHeader,
  tarPadding,
} from '@whombat/core';
import { HOUSE_NATIVE_MINOR } from '@whombat/protocol/session';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBurrow } from '../commands/burrows';
import {
  burrows,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseHelpers,
  houseHistoryHourly,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { bindHouseService, closeHouseService, syncAllNativeSources } from '../house/index';
import { useHouseManager } from '../house/native-marker';
import { HouseService, setHouseServiceForTest } from '../house/service';
import type { TestSessionClient } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { backupsFor } from './service';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const houseBuildScript = join(repoRoot, 'apps/house/scripts/build.mjs');
const PASSWORD = 'correct horse battery';
const B = { burrow: 'burrow-hq' };
const INSTANCE = 'hinst_hue_whole';

async function waitFor(pred: () => boolean | Promise<boolean>, ms = 6_000): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

function out<T>(res: unknown): T {
  const r = res as { t?: string; output?: T };
  if (r.t !== 'result') throw new Error(`expected a result: ${JSON.stringify(res)}`);
  return r.output as T;
}

const meta = { deviceClass: null, unit: null, min: null, max: null, step: null };
const DEVICES: HouseServiceNativeDevice[] = [
  {
    key: 'lamp-1',
    name: 'Reading lamp',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Living room',
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Reading lamp',
        readOnly: false,
        meta: { ...meta, supportsBrightness: true },
      },
    ],
  },
  {
    key: 'door-1',
    name: 'Back door',
    manufacturer: 'Signify',
    model: 'SOC001',
    suggestedRoom: 'Living room',
    capabilities: [
      {
        key: 'contact',
        kind: 'binary',
        name: 'Back door',
        readOnly: true,
        meta: { ...meta, deviceClass: 'door' },
      },
    ],
  },
  {
    key: 'fridge-1',
    name: 'Fridge sensor',
    manufacturer: 'Signify',
    model: 'SML001',
    suggestedRoom: 'Living room',
    capabilities: [
      {
        key: 'temperature',
        kind: 'sensor',
        name: 'Fridge temperature',
        readOnly: true,
        meta: { ...meta, deviceClass: 'temperature', unit: '°C' },
      },
    ],
  },
];

/** One house service bundle process with its own state, socket and key. */
function startHouse(dir: string, name: string, bundle: string) {
  const notifyLog = join(dir, `${name}-notify.log`);
  const notify = join(dir, `${name}-notify.sh`);
  writeFileSync(notify, `#!/usr/bin/env bash\necho "$@" >> "${notifyLog}"\n`, { mode: 0o755 });
  const state = join(dir, `${name}-state`);
  const sock = join(dir, `${name}.sock`);
  const child = spawn(process.execPath, [bundle], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      WHOMBAT_HOUSE_STATE: state,
      WHOMBAT_HOUSE_SOCKET: sock,
      WHOMBAT_HOUSE_BACKUP: join(dir, `${name}-backup`),
      WHOMBAT_HOUSE_KEY_FILE: join(dir, `${name}.key`),
      NOTIFY_SOCKET: join(dir, `${name}-sd.sock`),
      WHOMBAT_SYSTEMD_NOTIFY: notify,
    },
    stdio: 'ignore',
  });
  return {
    state,
    sock,
    ready: () => existsSync(notifyLog) && readFileSync(notifyLog, 'utf8').includes('READY=1'),
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise<void>((r) => child.once('exit', () => r()));
    },
  };
}

function houseServiceAt(sock: string): HouseService {
  const svc = new HouseService(m.t.services, {
    frameThrottleMs: 15,
    nativeSocketPath: sock,
    nativeReconnectFirstMs: 30,
    nativeReconnectMaxMs: 100,
  });
  setHouseServiceForTest(m.t.services, svc);
  bindHouseService(m.t.services);
  svc.native.start();
  return svc;
}

async function unpack(bytes: Uint8Array) {
  const reader = new BackupFileReader();
  const chunks: Uint8Array[] = [...reader.push(bytes)];
  chunks.push(...(await reader.unlock(PASSWORD)));
  chunks.push(...reader.finish());
  const tar = new TarReader();
  const entries = new Map<string, Uint8Array[]>();
  let current: string | null = null;
  for (const piece of chunks) {
    for (const ev of tar.push(piece)) {
      if (ev.type === 'entry') {
        current = ev.entry.name;
        entries.set(current, []);
      } else if (ev.type === 'data' && current) entries.get(current)?.push(ev.data.slice());
      else if (ev.type === 'end') current = null;
    }
  }
  tar.finish();
  const bytesOf = (name: string) => Buffer.concat(entries.get(name) ?? []);
  return {
    manifest: decodeBackupFileManifest(bytesOf('manifest.json')),
    names: [...entries.keys()],
    bytesOf,
  };
}

const m = useManagedRuntime({ seed: true });
let workDir = '';
let bundle = '';
let owner: TestSessionClient;
let accountId = '';
const stops: (() => Promise<void>)[] = [];

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'hwhole-'));
  bundle = join(workDir, 'main.js');
  execFileSync(process.execPath, [houseBuildScript, bundle], { stdio: 'pipe' });
  useHouseManager(m.t.services, m.manager);
  const mara = await m.enroll(IDS.mara);
  accountId = mara.accountId;
  owner = await m.client(mara, { minor: Math.max(HOUSE_NATIVE_MINOR, 73) });
}, 120_000);

afterAll(async () => {
  closeHouseService(m.t.services);
  for (const stop of stops.splice(0).reverse()) await stop().catch(() => {});
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('a whole house in a backup file', () => {
  it('goes to a file and comes back on a fresh box the same, held until its owner starts it', async () => {
    const services = m.t.services;
    const db = services.db;

    // The old box: a real house service holding a Hue bridge, with its devices and a file of its own.
    const oldBox = startHouse(workDir, 'old', bundle);
    stops.push(() => oldBox.stop());
    await waitFor(() => oldBox.ready());
    const oldSvc = houseServiceAt(oldBox.sock);
    await waitFor(() => oldSvc.native.connected);
    const pem = Buffer.from('certificate bytes');
    const dataTar = Buffer.concat([
      tarHeader({ name: `${INSTANCE}/certs/bridge.pem`, size: pem.length, mtime: 0 }),
      pem,
      tarPadding(pem.length),
      tarEnd(),
    ]);
    const seed: HouseServiceCopy = {
      format: HOUSE_SERVICE_COPY_FORMAT,
      storeVersion: 1,
      madeAt: new Date().toISOString(),
      instances: [
        {
          id: INSTANCE,
          integration: 'hue',
          configVersion: 1,
          title: 'Hue Bridge',
          uniqueKey: '001788fffe000001',
          // Never started in this test: it would look for a bridge on the network.
          enabled: false,
          createdAt: Date.now(),
          config: {
            bridgeId: '001788fffe000001',
            host: '10.100.0.30',
            appKey: 'kept-app-key',
            name: 'Hue Bridge',
          },
          keys: [{ key: 'session', value: 'kept-session' }],
          devices: DEVICES,
        },
      ],
      service: [],
    };
    await oldSvc.native.copyWrite('hcpseed', 0, dataTar.toString('base64'));
    const seeded = await oldSvc.native.copyImport({
      copyId: 'hcpseed',
      copy: seed,
      data: { size: dataTar.length, sha256: createHash('sha256').update(dataTar).digest('hex') },
    });
    expect(seeded.instances).toEqual([{ id: INSTANCE, outcome: 'added' }]);
    await oldSvc.native.copyRelease();

    // The house: the bridge joined as a native source, its devices in the living room.
    const setup = out<{ revision: number }>(
      await owner.request('house.setup', { params: B, body: { name: 'Cedar House', connectionIds: [] } }),
    );
    const settings = out<{ groups: { id: string; name: string; kind: string; position: number }[] }>(
      await owner.request('house.settings', { params: B }),
    );
    const joined = out<HouseRoomsSetResponse>(
      await owner.request('house.rooms.set', {
        params: B,
        body: {
          revision: setup.revision,
          groups: settings.groups
            .filter((g) => g.kind === 'rooms')
            .map((g) => ({ id: g.id, name: g.name, position: g.position })),
          rooms: [{ name: 'Living room', position: 0, externalAreaId: 'native_room:living room' }],
          addNativeInstanceIds: [INSTANCE],
        },
      }),
    );
    const source = joined.sources.find((s) => s.engine === 'native');
    expect(source?.nativeInstanceId).toBe(INSTANCE);
    const [house] = await db.select().from(houses).where(eq(houses.burrowId, TEST_BURROW_ID));
    if (!house || !source) throw new Error('no house');
    await waitFor(
      async () =>
        (await db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id))).length === 3,
    );
    const devices = await db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id));
    const caps = await db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id));
    const [room] = await db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id));
    const capOf = (key: string) => caps.find((c) => c.deviceExternalId === key) as (typeof caps)[number];
    const devOf = (key: string) => devices.find((d) => d.externalId === key) as (typeof devices)[number];
    const lamp = capOf('lamp-1');
    const door = capOf('door-1');
    const fridge = capOf('fridge-1');

    // Everything else a house has: its spot, Apple Home, a cold watch, a scene on For you, the alarm, helpers, a
    // sequence and hourly history.
    const spot = { lat: 52.1, lon: 5.1, radiusM: 150, label: 'Home' };
    const appleHome = {
      enabled: false,
      picks: {
        exposedDeviceIds: [devOf('lamp-1').id],
        doors: { exposedDeviceIds: [] as string[], actionPolicy: 'read_only' as const, devicePolicies: {} },
      },
    };
    await db.update(houses).set({ spot, appleHome }).where(eq(houses.id, house.id));
    const coldWatch = { kind: 'fridge' as const, maxTemp: 7, unit: 'C' as const };
    await db.update(houseCapabilities).set({ coldWatch }).where(eq(houseCapabilities.id, fridge.id));
    const now = services.clock();
    const sceneId = 'hsc_evening01';
    await db.insert(houseScenes).values({
      id: sceneId,
      houseId: house.id,
      roomId: room?.id ?? null,
      name: 'Evening',
      icon: null,
      position: 0,
      actions: [
        { deviceId: lamp.deviceId, capabilityId: lamp.id, action: { kind: 'turn_on', brightness: 40 } },
      ],
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(houseForYou)
      .values({
        houseId: house.id,
        principalId: IDS.mara,
        tiles: [
          { kind: 'scene', sceneId },
          { kind: 'device', deviceId: lamp.deviceId },
        ],
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [houseForYou.houseId, houseForYou.principalId],
        set: {
          tiles: [
            { kind: 'scene', sceneId },
            { kind: 'device', deviceId: lamp.deviceId },
          ],
        },
      });
    const alarmConfig = {
      enabled: true,
      name: 'Alarm',
      sensors: [
        { deviceId: door.deviceId, capabilityId: door.id, modes: ['armed_away' as const], instant: false },
      ],
      exitDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
      entryDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
      triggerDurationSeconds: 120,
      disarmAfterTrigger: false,
      sirens: [],
      notifyPrincipalIds: null,
      safetySensors: {
        smoke: false,
        carbonMonoxide: false,
        waterLeak: false,
        extraSensorIds: [],
        excludedSensorIds: [],
      },
    };
    await db.insert(houseAlarms).values({
      houseId: house.id,
      burrowId: TEST_BURROW_ID,
      deviceId: 'hdv_alarmpanel1',
      capabilityId: 'hcp_alarmpanel1',
      sourceId: 'hsr_alarmpanel1',
      revision: 3,
      config: alarmConfig,
      state: 'armed_away',
      stateChangedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(houseHelpers).values([
      {
        id: 'hhp_guests01',
        burrowId: TEST_BURROW_ID,
        houseId: house.id,
        definition: { kind: 'mode', id: 'hhp_guests01', name: 'Guests', initial: false },
        state: { kind: 'mode', on: true, changedAt: 1_000 },
        changedAtMs: 1_000,
        updatedAt: now,
      },
      {
        id: 'hhp_oven01',
        burrowId: TEST_BURROW_ID,
        houseId: house.id,
        definition: { kind: 'timer', id: 'hhp_oven01', name: 'Oven', defaultDurationSeconds: 600 },
        state: {
          kind: 'timer',
          status: 'running',
          durationSeconds: 600,
          endsAt: now.getTime() + 300_000,
          remainingMs: null,
          changedAt: 2_000,
        },
        changedAtMs: 2_000,
        updatedAt: now,
      },
    ]);
    const sequence = {
      id: 'hsq_night01',
      name: 'Night',
      revision: 2,
      mode: 'ignore' as const,
      maxRunsPerHour: 10,
      steps: [
        { kind: 'scene' as const, sceneId, onError: 'continue' as const },
        {
          kind: 'capability' as const,
          deviceId: lamp.deviceId,
          capabilityId: lamp.id,
          command: { kind: 'turn_off' as const },
          onError: 'continue' as const,
        },
      ],
    };
    await db.insert(houseSequences).values({
      id: sequence.id,
      burrowId: TEST_BURROW_ID,
      houseId: house.id,
      definition: sequence as never,
      updatedAt: now,
    });
    const hour = 3_600_000;
    const first = Math.floor(now.getTime() / hour) * hour - 800 * hour;
    // 800 hours of the fridge's temperature (more than one record holds) and a few of the lamp's.
    const history = [
      ...Array.from({ length: 800 }, (_, i) => ({
        capabilityId: fridge.id,
        bucketStart: new Date(first + i * hour),
        statKind: 'measurement' as const,
        unit: '°C',
        mean: 4 + (i % 5) / 10,
        min: 3.5,
        max: 5,
        sum: null,
        state: null,
        change: null,
        samples: 12,
        coveredMs: hour,
        origin: 'whombat' as const,
        updatedAt: now,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        capabilityId: lamp.id,
        bucketStart: new Date(first + i * hour),
        statKind: 'measurement' as const,
        unit: '%',
        mean: 50,
        min: 0,
        max: 100,
        sum: null,
        state: null,
        change: null,
        samples: 4,
        coveredMs: hour / 2,
        origin: 'ha_import' as const,
        updatedAt: now,
      })),
    ];
    for (let i = 0; i < history.length; i += 400)
      await db.insert(houseHistoryHourly).values(history.slice(i, i + 400));

    // The file.
    const created = out<{ file: BackupFileView }>(
      await owner.request('backups.create', {
        params: B,
        body: { categories: ['house'], password: PASSWORD },
      }),
    );
    await backupsFor(services).settle();
    const ready = out<{ file: BackupFileView }>(
      await owner.request('backups.get', { params: { ...B, backupFileId: created.file.id } }),
    );
    expect(ready.file.status).toBe('ready');
    // The house service's keys are in it: the file holds sign-ins.
    expect(ready.file.includesSecrets).toBe(true);
    const [maraRow] = await db.select().from(principals).where(eq(principals.id, IDS.mara));
    const { path } = await backupsFor(services).downloadable(TEST_BURROW_ID, maraRow as never, ready.file.id);
    const fileBytes = await readFile(path);
    const unpacked = await unpack(fileBytes);
    expect(unpacked.manifest.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(unpacked.manifest.notes).toEqual([]);
    expect(unpacked.manifest.includesSecrets).toBe(true);
    expect(unpacked.names).toContain('house/service.tar');
    const lines = unpacked
      .bytesOf('house.jsonl')
      .toString('utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { type: string } & Record<string, unknown>);
    const types = new Set(lines.map((l) => l.type));
    for (const t of ['house_scene', 'house_alarm', 'house_helper', 'house_sequence', 'house_history'])
      expect(types.has(t), t).toBe(true);
    // The alarm's settings, never its state.
    expect(Object.keys(lines.find((l) => l.type === 'house_alarm') ?? {}).sort()).toEqual([
      'capability',
      'config',
      'createdAt',
      'device',
      'source',
      'type',
      'updatedAt',
    ]);
    // 800 hours of the fridge make two records (31 days at most in one).
    expect(lines.filter((l) => l.type === 'house_history' && l.capability === fridge.id)).toHaveLength(2);

    // As on a fresh box: the house's rows and history are gone, and the old house service with them.
    const capIds = caps.map((c) => c.id);
    await db.delete(houses).where(eq(houses.id, house.id));
    await db.delete(houseHistoryHourly).where(inArray(houseHistoryHourly.capabilityId, capIds));
    closeHouseService(services);
    await oldBox.stop();

    // The fresh box: a new house service with nothing in it.
    const freshBox = startHouse(workDir, 'fresh', bundle);
    stops.push(() => freshBox.stop());
    await waitFor(() => freshBox.ready());
    const freshSvc = houseServiceAt(freshBox.sock);
    await waitFor(() => freshSvc.native.connected);
    expect((await freshSvc.native.status()).instances).toEqual([]);

    const target = await createBurrow(services, accountId, 'Fresh box', { besideOwn: true });
    const [targetRow] = await db.select().from(burrows).where(eq(burrows.id, target.burrowId));
    const T = { burrow: targetRow?.slug as string };
    const staged = out<{ upload: BackupUploadView }>(
      await owner.request('backups.stage', {
        params: T,
        body: { fileName: 'house.wbk', size: fileBytes.length },
      }),
    );
    const [targetPerson] = await db.select().from(principals).where(eq(principals.id, target.principalId));
    const sha256 = createHash('sha256').update(fileBytes).digest('hex');
    const sink = await backupsFor(services).sessionTarget(
      target.burrowId,
      targetPerson as never,
      staged.upload.id,
      {
        size: fileBytes.length,
        sha256,
      },
    );
    await writeFile(sink.path, fileBytes);
    await sink.complete(sha256);
    const started = out<{ restore: BackupRestoreView }>(
      await owner.request('backups.restore', {
        params: { ...T, stagedBackupId: staged.upload.id },
        body: { password: PASSWORD, categories: ['house'], onDifferent: 'keep' },
      }),
    );
    await backupsFor(services).settle();
    const done = out<{ restore: BackupRestoreView }>(
      await owner.request('backups.getRestore', { params: { ...T, restoreId: started.restore.id } }),
    );
    expect(done.restore.status).toBe('done');
    expect(JSON.stringify(done.restore)).not.toContain('sign_in_left_out');

    // The same house, with the same ids.
    const [back] = await db.select().from(houses).where(eq(houses.burrowId, target.burrowId));
    expect(back?.id).toBe(house.id);
    expect(back?.spot).toEqual(spot);
    expect(back?.appleHome).toEqual(appleHome);
    const backSources = await db.select().from(houseSources).where(eq(houseSources.houseId, house.id));
    expect(backSources.map((s) => [s.id, s.engine, s.nativeInstanceId, s.nativeIntegration])).toEqual([
      [source.id, 'native', INSTANCE, 'hue'],
    ]);
    const backDevices = await db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id));
    expect(backDevices.map((d) => d.id).sort()).toEqual(devices.map((d) => d.id).sort());
    expect(backDevices.every((d) => d.missingSince === null && d.roomId === room?.id)).toBe(true);
    const backCaps = await db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id));
    expect(backCaps.map((c) => c.id).sort()).toEqual(capIds.sort());
    expect(backCaps.every((c) => c.missingSince === null)).toBe(true);
    expect(backCaps.find((c) => c.id === fridge.id)?.coldWatch).toEqual(coldWatch);
    const [backScene] = await db.select().from(houseScenes).where(eq(houseScenes.houseId, house.id));
    expect(backScene).toMatchObject({ id: sceneId, roomId: room?.id, name: 'Evening' });
    expect(backScene?.actions).toEqual([
      { deviceId: lamp.deviceId, capabilityId: lamp.id, action: { kind: 'turn_on', brightness: 40 } },
    ]);
    const [forYou] = await db
      .select()
      .from(houseForYou)
      .where(and(eq(houseForYou.houseId, house.id), eq(houseForYou.principalId, target.principalId)));
    expect(forYou?.tiles).toEqual([
      { kind: 'scene', sceneId },
      { kind: 'device', deviceId: lamp.deviceId },
    ]);
    const [alarm] = await db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id));
    expect(alarm).toMatchObject({
      deviceId: 'hdv_alarmpanel1',
      capabilityId: 'hcp_alarmpanel1',
      sourceId: 'hsr_alarmpanel1',
      state: 'disarmed',
      config: alarmConfig,
    });
    const helpers = await db.select().from(houseHelpers).where(eq(houseHelpers.houseId, house.id));
    expect(helpers.map((h) => h.id).sort()).toEqual(['hhp_guests01', 'hhp_oven01']);
    expect(helpers.find((h) => h.id === 'hhp_guests01')?.state).toEqual({
      kind: 'mode',
      on: true,
      changedAt: 1_000,
    });
    expect(helpers.find((h) => h.id === 'hhp_oven01')?.state).toMatchObject({ status: 'idle', endsAt: null });
    const [seq] = await db.select().from(houseSequences).where(eq(houseSequences.houseId, house.id));
    expect(seq?.definition).toEqual(sequence);
    const backHistory = await db
      .select()
      .from(houseHistoryHourly)
      .where(inArray(houseHistoryHourly.capabilityId, capIds));
    expect(backHistory).toHaveLength(803);
    const byKey = new Map(backHistory.map((h) => [`${h.capabilityId}@${h.bucketStart.getTime()}`, h]));
    for (const h of history) {
      const got = byKey.get(`${h.capabilityId}@${h.bucketStart.getTime()}`);
      expect(got, `${h.capabilityId}@${h.bucketStart.toISOString()}`).toMatchObject({
        statKind: h.statKind,
        unit: h.unit,
        mean: h.mean,
        min: h.min,
        max: h.max,
        samples: h.samples,
        coveredMs: h.coveredMs,
        origin: h.origin,
      });
    }

    // The house service took its bridge back, held: the restored house controls nothing until its owner starts it.
    const status = await freshSvc.native.status();
    expect(status.instances.map((i) => [i.id, i.deviceCount])).toEqual([[INSTANCE, 3]]);
    expect(status.paused).toBe(true);
    expect(status.heldSince).toEqual(expect.any(Number));
    expect(readFileSync(join(freshBox.state, 'data', INSTANCE, 'certs', 'bridge.pem'), 'utf8')).toBe(
      'certificate bytes',
    );
    const instances = out<HouseNativeInstancesResponse>(
      await owner.request('house.native.instances', { params: T }),
    );
    expect(instances.heldSince).toEqual(expect.any(String));
    expect(instances.instances.find((i) => i.id === INSTANCE)?.sourceId).toBe(source.id);

    // Syncing it again reads its devices from the copy: none goes missing.
    await syncAllNativeSources(services);
    const afterSync = await db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id));
    expect(afterSync.every((d) => d.missingSince === null)).toBe(true);

    // The owner starts it.
    expect(out<{ released: boolean }>(await owner.request('house.native.release', { params: T }))).toEqual({
      released: true,
    });
    const released = await freshSvc.native.status();
    expect(released.heldSince ?? null).toBeNull();
    expect(released.paused).toBe(false);
    expect(out<{ released: boolean }>(await owner.request('house.native.release', { params: T }))).toEqual({
      released: false,
    });
  }, 120_000);
});
