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
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allOffSceneId,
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
  backupRestoreMap,
  burrows,
  events,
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

/** Sends a data folders' file to a house service in pieces, as the restore does. */
async function sendPieces(svc: HouseService, copyId: string, data: Buffer): Promise<void> {
  const piece = 512 * 1024;
  for (let at = 0; at < data.length; at += piece) {
    await svc.native.copyWrite(copyId, at, data.subarray(at, at + piece).toString('base64'));
  }
}

/** A house service of this server's: at `sock`, or none set up on this Whombat (`null`). */
function houseServiceAt(sock: string | null, opts: { start?: boolean } = {}): HouseService {
  const svc = new HouseService(m.t.services, {
    frameThrottleMs: 15,
    nativeSocketPath: sock,
    nativeReconnectFirstMs: 30,
    nativeReconnectMaxMs: 100,
  });
  setHouseServiceForTest(m.t.services, svc);
  bindHouseService(m.t.services);
  // On no home network: Apple Home's bridge can't be put on the network the test runs on, whatever a house asks.
  void svc.native.setLocalAddress(null);
  if (sock && opts.start !== false) svc.native.start();
  return svc;
}

/** Makes a file of `burrow`'s house and returns its bytes. */
async function makeFile(burrow: {
  id: string;
  slug: string;
  owner: string;
}): Promise<{ bytes: Buffer; file: BackupFileView }> {
  const created = out<{ file: BackupFileView }>(
    await owner.request('backups.create', {
      params: { burrow: burrow.slug },
      body: { categories: ['house'], password: PASSWORD },
    }),
  );
  await backupsFor(m.t.services).settle();
  const ready = out<{ file: BackupFileView }>(
    await owner.request('backups.get', { params: { burrow: burrow.slug, backupFileId: created.file.id } }),
  );
  expect(ready.file.status).toBe('ready');
  const [ownerRow] = await m.t.services.db.select().from(principals).where(eq(principals.id, burrow.owner));
  const { path } = await backupsFor(m.t.services).downloadable(burrow.id, ownerRow as never, ready.file.id);
  return { bytes: await readFile(path), file: ready.file };
}

/** A new Whombat of the owner's beside this one, with the file restored into it. */
async function restoreIntoNew(name: string, fileBytes: Buffer) {
  const target = await createBurrow(m.t.services, accountId, name, { besideOwn: true });
  const [targetRow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, target.burrowId));
  const slug = targetRow?.slug as string;
  const restore = await restoreInto({ ...target, slug }, fileBytes);
  return { target, slug, restore };
}

/** The file restored into a Whombat of the owner's, keeping (`keep`) or replacing what differs. */
async function restoreInto(
  target: { burrowId: string; principalId: string; slug: string },
  fileBytes: Buffer,
  onDifferent: 'keep' | 'replace' = 'keep',
) {
  const services = m.t.services;
  const slug = target.slug;
  const staged = out<{ upload: BackupUploadView }>(
    await owner.request('backups.stage', {
      params: { burrow: slug },
      body: { fileName: 'house.wbk', size: fileBytes.length },
    }),
  );
  const [targetPerson] = await services.db
    .select()
    .from(principals)
    .where(eq(principals.id, target.principalId));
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
      params: { burrow: slug, stagedBackupId: staged.upload.id },
      body: { password: PASSWORD, categories: ['house'], onDifferent },
    }),
  );
  await backupsFor(services).settle();
  const done = out<{ restore: BackupRestoreView }>(
    await owner.request('backups.getRestore', { params: { burrow: slug, restoreId: started.restore.id } }),
  );
  expect(done.restore.status).toBe('done');
  return done.restore;
}

/** The house's devices, capabilities and rooms by their names on the integration. */
async function houseOf(burrowId: string) {
  const db = m.t.services.db;
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) throw new Error('no house');
  const devices = await db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id));
  const caps = await db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id));
  const rooms = await db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id));
  const sources = await db.select().from(houseSources).where(eq(houseSources.houseId, house.id));
  return {
    house,
    devices,
    caps,
    rooms,
    sources,
    dev: (key: string) => devices.find((d) => d.externalId === key) as (typeof devices)[number],
    cap: (key: string) => caps.find((c) => c.deviceExternalId === key) as (typeof caps)[number],
  };
}

/** Reads a house service's copy out and its data folders' file with it (so it doesn't wait there). */
async function serviceCopyOf(svc: HouseService) {
  const made = await svc.native.copyExport();
  if (made.data) {
    for (let offset = 0, end = false; !end; ) {
      const piece = await svc.native.copyRead(made.copyId, offset);
      offset += Buffer.from(piece.data, 'base64').length;
      end = piece.end;
    }
  }
  return made.copy;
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
/** The house the first test brought back, for the second to make a file of. */
let restored: { burrowId: string; slug: string; owner: string } | null = null;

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
    // Larger than one piece and not a whole number of them: the restore sends it on in pieces of its own.
    const big = randomBytes(1024 * 1024 + 512 * 1024 + 123);
    const dataTar = Buffer.concat([
      tarHeader({ name: `${INSTANCE}/certs/bridge.pem`, size: pem.length, mtime: 0 }),
      pem,
      tarPadding(pem.length),
      tarHeader({ name: `${INSTANCE}/big.bin`, size: big.length, mtime: 0 }),
      big,
      tarPadding(big.length),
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
    await sendPieces(oldSvc, 'hcpseed', dataTar);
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
    // Apple Home's bridge, paired with this house, its pairing kept in the house service.
    const pairing = [
      { scope: 'apple_home', key: 'whombat.houseId', value: house.id },
      { scope: 'apple_home', key: 'accessory', value: '{"pairing":"kept"}' },
    ];
    const paired = await oldSvc.native.copyImport({
      copyId: 'hcpseed2',
      copy: { ...seed, instances: [], service: pairing },
      data: null,
    });
    expect(paired.serviceScopes).toEqual(['apple_home']);
    await oldSvc.native.copyRelease();
    const spot = { lat: 52.1, lon: 5.1, radiusM: 150, label: 'Home' };
    const appleHome = {
      enabled: true,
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
          { kind: 'device', deviceId: 'hdv_alarmpanel1' },
        ],
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [houseForYou.houseId, houseForYou.principalId],
        set: {
          tiles: [
            { kind: 'scene', sceneId },
            { kind: 'device', deviceId: lamp.deviceId },
            { kind: 'device', deviceId: 'hdv_alarmpanel1' },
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
        // The room's own All off, and a check on a person: both come back as the ones here.
        { kind: 'scene' as const, sceneId: allOffSceneId(room?.id ?? ''), onError: 'continue' as const },
        {
          kind: 'condition' as const,
          conditions: [{ kind: 'presence' as const, match: 'person_home' as const, personId: IDS.mara }],
        },
      ],
    };
    // A sequence on a device the house no longer has: it can't come back whole, so it stays out.
    const broken = {
      id: 'hsq_broken01',
      name: 'Broken',
      revision: 1,
      mode: 'ignore' as const,
      maxRunsPerHour: 10,
      steps: [
        {
          kind: 'capability' as const,
          deviceId: 'hdv_gone01',
          capabilityId: 'hcp_gone01',
          command: { kind: 'turn_off' as const },
          onError: 'continue' as const,
        },
      ],
    };
    await db.insert(houseSequences).values(
      [sequence, broken].map((q) => ({
        id: q.id,
        burrowId: TEST_BURROW_ID,
        houseId: house.id,
        definition: q as never,
        updatedAt: now,
      })),
    );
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
    const made = await makeFile({ id: TEST_BURROW_ID, slug: B.burrow, owner: IDS.mara });
    // The house service's keys are in it: the file holds sign-ins.
    expect(made.file.includesSecrets).toBe(true);
    const fileBytes = made.bytes;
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
    // The alarm comes before For you, so a tile on its panel finds it.
    const at = (type: string) => lines.findIndex((l) => l.type === type);
    expect(at('house_alarm')).toBeLessThan(at('house_for_you'));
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

    // The fresh box: a new house service with nothing in it, first reached by the restore (as on a box set up from a
    // file). Every Apple Home state is kept: the bridge may only ever be off or paused until the owner starts it.
    const freshBox = startHouse(workDir, 'fresh', bundle);
    stops.push(() => freshBox.stop());
    await waitFor(() => freshBox.ready());
    const freshSvc = houseServiceAt(freshBox.sock, { start: false });
    const appleHomeStates: string[] = [];
    freshSvc.appleHome.onStatus((st) => appleHomeStates.push(st.state));
    expect(freshSvc.native.connected).toBe(false);

    const { target, slug, restore } = await restoreIntoNew('Fresh box', fileBytes);
    expect(freshSvc.native.connected).toBe(true);
    const T = { burrow: slug };
    expect(JSON.stringify(restore)).not.toContain('sign_in_left_out');
    // The sequence on a device that is gone stays out, and the restore says so.
    expect(restore.summary?.notes).toContainEqual(
      expect.objectContaining({ code: 'missing_reference', category: 'house' }),
    );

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
      { kind: 'device', deviceId: 'hdv_alarmpanel1' },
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
    // The sequence, its check on Mara now on Mara here; the broken one isn't there, nor remembered as restored.
    const seqs = await db.select().from(houseSequences).where(eq(houseSequences.houseId, house.id));
    expect(seqs.map((q) => q.id)).toEqual([sequence.id]);
    expect(seqs[0]?.definition).toEqual(
      JSON.parse(JSON.stringify(sequence).replaceAll(IDS.mara, target.principalId)),
    );
    const brokenMapped = await db
      .select()
      .from(backupRestoreMap)
      .where(and(eq(backupRestoreMap.burrowId, target.burrowId), eq(backupRestoreMap.sourceId, broken.id)));
    expect(brokenMapped).toEqual([]);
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
    expect(readFileSync(join(freshBox.state, 'data', INSTANCE, 'big.bin')).equals(big)).toBe(true);
    const instances = out<HouseNativeInstancesResponse>(
      await owner.request('house.native.instances', { params: T }),
    );
    expect(instances.heldSince).toEqual(expect.any(String));
    expect(instances.instances.find((i) => i.id === INSTANCE)?.sourceId).toBe(source.id);
    // Apple Home's bridge came back with its pairing, and waits with the rest: it was never asked to run before.
    await waitFor(() => freshSvc.appleHome.status.state === 'paused');
    expect(appleHomeStates).toContain('paused');
    expect(appleHomeStates.filter((st) => st !== 'off' && st !== 'paused')).toEqual([]);
    expect((await serviceCopyOf(freshSvc)).service).toEqual(expect.arrayContaining(pairing));

    // Syncing it again reads its devices from the copy: none goes missing.
    await syncAllNativeSources(services);
    const afterSync = await db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id));
    expect(afterSync.every((d) => d.missingSince === null)).toBe(true);

    // The owner starts it, and Apple Home with it. The house service has no home network here, so the bridge tries
    // to start and says so instead of going on the network.
    expect(out<{ released: boolean }>(await owner.request('house.native.release', { params: T }))).toEqual({
      released: true,
    });
    const released = await freshSvc.native.status();
    expect(released.heldSince ?? null).toBeNull();
    expect(released.paused).toBe(false);
    await waitFor(() => freshSvc.appleHome.status.state !== 'paused');
    expect(freshSvc.appleHome.status).toMatchObject({ state: 'failed', problem: 'no_home_network' });
    expect((await serviceCopyOf(freshSvc)).service).toEqual(expect.arrayContaining(pairing));
    // The owner's signed record of it.
    const startedEvents = await db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, target.burrowId), eq(events.type, 'house.native_released')));
    expect(startedEvents.map((e) => e.actorId)).toEqual([target.principalId]);
    expect(out<{ released: boolean }>(await owner.request('house.native.release', { params: T }))).toEqual({
      released: false,
    });
    restored = { burrowId: target.burrowId, slug, owner: target.principalId };
  }, 120_000);

  it('comes back beside that house under new ids, and names what to set up again without the house service’s part', async () => {
    const services = m.t.services;
    const db = services.db;
    if (!restored) throw new Error('the first test brought no house back');
    const from = restored;

    // No house service on this Whombat: the file is made without its part. Apple Home shows a device that is gone,
    // and a door with a rule of its own.
    closeHouseService(services);
    houseServiceAt(null);
    const before = await houseOf(from.burrowId);
    const lampBefore = before.dev('lamp-1');
    const doorBefore = before.dev('door-1');
    const fridgeBefore = before.dev('fridge-1');
    await db
      .update(houses)
      .set({
        appleHome: {
          enabled: true,
          picks: {
            exposedDeviceIds: [lampBefore.id, 'hdv_gone01'],
            doors: {
              exposedDeviceIds: [doorBefore.id],
              actionPolicy: 'read_only',
              // The fridge sensor has a rule of its own but isn't shown: its rule still comes along.
              devicePolicies: {
                [doorBefore.id]: 'allow_act',
                [fridgeBefore.id]: 'safe_only',
                hdv_gone02: 'allow_act',
              },
            },
          },
        },
      })
      .where(eq(houses.id, before.house.id));
    const sourceName = before.sources.find((s) => s.engine === 'native')?.name ?? '';
    expect(sourceName).not.toBe('');
    const leftOut = {
      code: 'sign_in_left_out',
      category: 'house',
      count: 2,
      names: [sourceName, 'Apple Home'],
    };
    const made = await makeFile({ id: from.burrowId, slug: from.slug, owner: from.owner });
    const unpacked = await unpack(made.bytes);
    expect(unpacked.names).not.toContain('house/service.tar');
    expect(unpacked.manifest.notes).toEqual([leftOut]);
    // A newer file once the fridge sensor is gone there: the file no longer has it, its door rule still names it.
    await db
      .update(houseDevices)
      .set({ goneAt: services.clock() })
      .where(eq(houseDevices.id, fridgeBefore.id));
    const newer = await makeFile({ id: from.burrowId, slug: from.slug, owner: from.owner });
    await db.update(houseDevices).set({ goneAt: null }).where(eq(houseDevices.id, fridgeBefore.id));

    // Another box with a house service of its own, empty: the source's instance isn't in it.
    closeHouseService(services);
    const box = startHouse(workDir, 'third', bundle);
    stops.push(() => box.stop());
    await waitFor(() => box.ready());
    const svc = houseServiceAt(box.sock);
    await waitFor(() => svc.native.connected);
    const { target, slug, restore } = await restoreIntoNew('Third box', made.bytes);
    expect(restore.summary?.notes).toContainEqual(leftOut);

    // Every id is taken by the house it came from, so each is new here.
    const after = await houseOf(target.burrowId);
    expect(after.house.id).not.toBe(before.house.id);
    const lamp = after.dev('lamp-1');
    const door = after.dev('door-1');
    expect(lamp.id).not.toBe(lampBefore.id);
    expect(door.id).not.toBe(doorBefore.id);
    // Apple Home shows the devices here; the gone one is no longer picked and the door keeps its own rule.
    expect(after.house.appleHome).toEqual({
      enabled: true,
      picks: {
        exposedDeviceIds: [lamp.id],
        doors: {
          exposedDeviceIds: [door.id],
          actionPolicy: 'read_only',
          devicePolicies: { [door.id]: 'allow_act', [after.dev('fridge-1').id]: 'safe_only' },
        },
      },
    });
    // The alarm's panel is new here, and the For you tile on it follows.
    const [alarm] = await db.select().from(houseAlarms).where(eq(houseAlarms.houseId, after.house.id));
    expect(alarm?.deviceId).toMatch(/^hdv_/);
    expect(alarm?.deviceId).not.toBe('hdv_alarmpanel1');
    const [forYou] = await db
      .select()
      .from(houseForYou)
      .where(and(eq(houseForYou.houseId, after.house.id), eq(houseForYou.principalId, target.principalId)));
    expect(forYou?.tiles).toContainEqual({ kind: 'device', deviceId: alarm?.deviceId });
    // The sequence's All off is its room's here.
    const [seq] = await db.select().from(houseSequences).where(eq(houseSequences.houseId, after.house.id));
    const room = after.rooms[0];
    expect(seq?.id).not.toBe('hsq_night01');
    expect(JSON.stringify(seq?.definition)).toContain(`"${allOffSceneId(room?.id ?? '')}"`);
    expect(JSON.stringify(seq?.definition)).not.toContain(before.rooms[0]?.id ?? 'none');

    // Its instance isn't here: the source says it doesn't answer, and its devices aren't marked gone.
    const native = after.sources.find((s) => s.engine === 'native');
    if (!native) throw new Error('no native source');
    await waitFor(() => svc.native.health(native.id)?.answering === false);
    await syncAllNativeSources(services);
    const devices = await db.select().from(houseDevices).where(eq(houseDevices.houseId, after.house.id));
    expect(devices.length).toBeGreaterThan(0);
    expect(devices.every((d) => d.missingSince === null)).toBe(true);
    expect(svc.native.health(native.id)?.answering).toBe(false);

    // The newer file into the same box, replacing what differs: the fridge sensor isn't in it, but the door rule that
    // names it finds it through what the first restore remembered.
    await restoreInto({ ...target, slug }, newer.bytes, 'replace');
    const [again] = await db.select().from(houses).where(eq(houses.id, after.house.id));
    expect(again?.appleHome?.picks.doors.devicePolicies).toEqual({
      [door.id]: 'allow_act',
      [after.dev('fridge-1').id]: 'safe_only',
    });

    // Starting a house needs its house service: one that doesn't answer says so, never “started”.
    closeHouseService(services);
    houseServiceAt(join(workDir, 'nobody.sock'));
    const notStarted = await owner.request('house.native.release', { params: { burrow: slug } });
    expect(notStarted).toMatchObject({ t: 'error', code: 'conflict' });
    expect(JSON.stringify(notStarted)).toContain('house_service_unavailable');
  }, 120_000);
});
