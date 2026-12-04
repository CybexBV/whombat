import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOUSE_STORE_FLOOR,
  HOUSE_STORE_VERSION,
  IncompatibleStoreError,
  STORE_MIGRATIONS,
} from './migrations.js';
import { loadSealingKey, parseSealingKey, sealJson, unsealJson } from './seal.js';
import { HouseStore, sha256OfFileInPieces } from './store.js';

const tempDirs: string[] = [];

function makeDir(prefix = 'house-store-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('sealing (AES-256-GCM)', () => {
  it('seals with a fresh nonce each time and binds ciphertext to its AAD', () => {
    const key = randomBytes(32);
    const payload = { host: '192.0.2.10', appKey: 'secret-hue-key-123' };
    const first = sealJson(key, 'aad-a', payload);
    const second = sealJson(key, 'aad-a', payload);
    expect(first).not.toBe(second);
    expect(first).not.toContain('secret-hue-key-123');
    expect(unsealJson(key, 'aad-a', first)).toEqual(payload);
    expect(unsealJson(key, 'aad-a', second)).toEqual(payload);

    // Wrong AAD or wrong key fails authentication.
    expect(() => unsealJson(key, 'aad-b', first)).toThrow();
    expect(() => unsealJson(randomBytes(32), 'aad-a', first)).toThrow();
  });

  it('loads raw, base64, and hex 32-byte keys and generates dev keys when asked', () => {
    const raw = randomBytes(32);
    expect(parseSealingKey(raw)).toEqual(raw);
    expect(parseSealingKey(Buffer.from(raw.toString('hex')))).toEqual(raw);
    expect(parseSealingKey(Buffer.from(raw.toString('base64')))).toEqual(raw);
    expect(() => parseSealingKey(Buffer.from('short'))).toThrow();

    const dir = makeDir();
    const keyPath = join(dir, 'keys', 'house.key');
    expect(() => loadSealingKey(keyPath)).toThrow(/not found/);
    const created = loadSealingKey(keyPath, { createIfMissing: true });
    expect(created.length).toBe(32);
    expect(loadSealingKey(keyPath)).toEqual(created);
  });
});

describe('HouseStore (node:sqlite)', () => {
  it('applies additive migrations, enforces the floor on downgrade, and persists instances + cached devices', () => {
    const dir = makeDir();
    const key = randomBytes(32);
    const store = new HouseStore({ stateDir: dir, sealingKey: key });
    expect(store.storeVersion).toBe(HOUSE_STORE_VERSION);
    expect(store.storeFloor).toBe(HOUSE_STORE_FLOOR);
    expect(store.appliedMigrations).toEqual(['0001_initial', '0002_service_kv', '0003_automations']);

    // Bind service token on first hello; keep only its SHA-256 hash.
    const token = `whh_${'a'.repeat(40)}`;
    expect(store.getServiceTokenHash()).toBeNull();
    expect(store.verifyOrBindServiceToken(token)).toEqual({ ok: true, bound: true });
    expect(store.getServiceTokenHash()).toBe(createHash('sha256').update(token).digest('hex'));
    expect(store.verifyOrBindServiceToken(token)).toEqual({ ok: true, bound: false });
    expect(store.verifyOrBindServiceToken(`whh_${'b'.repeat(40)}`)).toEqual({ ok: false, bound: false });

    // Create an instance with sealed config and cached devices/states.
    const inst = store.createInstance({
      id: 'hin_bridge1',
      integration: 'hue',
      configVersion: 1,
      config: { host: '192.0.2.10', apiKey: 'secret-token' },
      title: 'Hue Bridge',
      uniqueKey: '001788fffe010203',
    });
    expect(inst.enabled).toBe(true);
    expect(store.unsealInstanceConfig(inst.id)?.config).toEqual({
      host: '192.0.2.10',
      apiKey: 'secret-token',
    });

    // Verify plaintext secret is never stored in the SQLite file.
    store.saveInstanceDevices(inst.id, [
      {
        key: 'light-1',
        name: 'Table Lamp',
        manufacturer: 'Signify',
        model: 'LCT015',
        suggestedRoom: 'Living Room',
        capabilities: [
          {
            key: 'on',
            kind: 'light',
            name: 'Table Lamp',
            readOnly: false,
            meta: {
              deviceClass: null,
              unit: null,
              min: null,
              max: null,
              step: null,
              supportsBrightness: true,
            },
          },
        ],
      },
    ]);
    store.saveCapabilityState(inst.id, 'light-1', 'on', {
      available: true,
      stale: false,
      lastChanged: '2026-12-03T20:00:00.000Z',
      on: true,
      brightness: 75,
    });
    store.close();

    // Reopen: cached devices and states survive restarts before the hub answers.
    const reopened = new HouseStore({ stateDir: dir, sealingKey: key });
    expect(reopened.appliedMigrations).toEqual([]);
    expect(reopened.listInstances()).toHaveLength(1);
    expect(reopened.loadInstanceDevices(inst.id)).toHaveLength(1);
    expect(reopened.loadInstanceStates(inst.id).get('light-1')?.get('on')).toMatchObject({
      on: true,
      brightness: 75,
    });
    reopened.close();

    // Opening a store migrated with a higher floor than this binary refuses cleanly.
    const nextVersion = HOUSE_STORE_VERSION + 1;
    const futureStore = new HouseStore({
      stateDir: dir,
      sealingKey: key,
      migrations: [
        ...STORE_MIGRATIONS,
        { version: nextVersion, name: '0004_future_breaking', floor: nextVersion, sql: 'SELECT 1;' },
      ],
    });
    expect(futureStore.storeVersion).toBe(nextVersion);
    expect(futureStore.storeFloor).toBe(nextVersion);
    futureStore.close();

    expect(() => new HouseStore({ stateDir: dir, sealingKey: key })).toThrow(IncompatibleStoreError);
  });

  it('exports via VACUUM INTO with the sealing key and marks only the exported copy paused for restore', () => {
    const stateDir = makeDir('house-live-');
    const backupDir = makeDir('house-backup-');
    const restoreDir = makeDir('house-restored-');
    const key = randomBytes(32);
    const store = new HouseStore({ stateDir, sealingKey: key });

    const token = `whh_${'c'.repeat(40)}`;
    store.verifyOrBindServiceToken(token);
    store.createInstance({
      id: 'hin_shelly1',
      integration: 'shelly',
      configVersion: 1,
      config: { host: '192.0.2.20', password: 'pw' },
      title: 'Shelly Plug',
      uniqueKey: 'shelly-mac-1',
    });
    expect(store.isPaused()).toBe(false);

    const exported = store.exportBackup(backupDir, 'ck_store_1');
    expect(exported.dir).toMatch(/^[0-9a-f]{16}$/);
    const folder = join(backupDir, exported.dir);
    expect(readdirSync(backupDir).sort()).toEqual([exported.dir, 'manifest.json'].sort());
    expect(readdirSync(folder).sort()).toEqual(['house.db', 'house.key']);
    expect(readFileSync(join(folder, 'house.key'))).toEqual(key);
    expect(exported.dbSha256).toBe(
      createHash('sha256')
        .update(readFileSync(join(folder, 'house.db')))
        .digest('hex'),
    );
    expect(exported.keySha256).toBe(createHash('sha256').update(key).digest('hex'));
    expect(exported.checkpointId).toBe('ck_store_1');
    expect(exported.dataSha256).toBeUndefined();
    const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(manifest).toEqual({
      format: 'whombat.house-backup/1',
      dir: exported.dir,
      storeVersion: store.storeVersion,
      dbSha256: exported.dbSha256,
      keySha256: exported.keySha256,
      writtenAt: exported.writtenAt,
      checkpointId: 'ck_store_1',
    });
    // RFC 3339 in UTC, as the backup reads it.
    expect(manifest.writtenAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    // Live store stays unpaused!
    expect(store.isPaused()).toBe(false);
    store.close();

    // Restoring the exported DB + key onto a fresh state folder starts paused until cleared.
    copyFileSync(join(folder, 'house.db'), join(restoreDir, 'house.db'));
    const restoredKey = loadSealingKey(join(folder, 'house.key'));
    const restored = new HouseStore({ stateDir: restoreDir, sealingKey: restoredKey });
    expect(restored.isPaused()).toBe(true);
    expect(restored.verifyOrBindServiceToken(token)).toEqual({ ok: true, bound: false });
    expect(restored.unsealInstanceConfig('hin_shelly1')?.config).toEqual({
      host: '192.0.2.20',
      password: 'pw',
    });

    // Ensure the raw exported SQLite file does not contain the plaintext secret.
    const exportedRaw = readFileSync(join(folder, 'house.db'));
    expect(exportedRaw.includes(Buffer.from('"password":"pw"'))).toBe(false);
    // And verify schema_meta in exported DB has journal_mode DELETE (clean single file).
    const inspect = new DatabaseSync(join(folder, 'house.db'), { readOnly: true });
    const jm = inspect.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    expect(jm.journal_mode.toLowerCase()).toBe('delete');
    inspect.close();

    restored.setPaused(false);
    expect(restored.isPaused()).toBe(false);
    restored.close();
  });

  it('persists per-instance sealed KV entries, isolates instances, and cascades deletion', async () => {
    const stateDir = makeDir('house-kv-');
    const key = randomBytes(32);
    const store = new HouseStore({ stateDir, sealingKey: key });

    store.createInstance({
      id: 'hin_m1',
      integration: 'matter',
      configVersion: 1,
      config: { fabric: 'f1' },
      title: 'Matter 1',
      uniqueKey: 'matter-1',
    });
    store.createInstance({
      id: 'hin_h1',
      integration: 'hue',
      configVersion: 1,
      config: { host: '192.0.2.10' },
      title: 'Hue 1',
      uniqueKey: 'hue-1',
    });

    const mKv = store.instanceStore('hin_m1');
    const hKv = store.instanceStore('hin_h1');

    await mKv.set('fabric/noc', 'super-secret-matter-key-xyz');
    await mKv.set('fabric/root', 'root-cert-pem');
    await mKv.set('node/1', 'node-one');
    await hKv.set('fabric/noc', 'other-instance-val');

    expect(await mKv.get('fabric/noc')).toBe('super-secret-matter-key-xyz');
    expect(await hKv.get('fabric/noc')).toBe('other-instance-val');
    expect(await mKv.list()).toEqual(['fabric/noc', 'fabric/root', 'node/1']);
    expect(await mKv.list('fabric/')).toEqual(['fabric/noc', 'fabric/root']);

    await mKv.delete('fabric/root');
    expect(await mKv.get('fabric/root')).toBeNull();
    expect(await mKv.list('fabric/')).toEqual(['fabric/noc']);

    store.close();

    // Plaintext KV value never appears in the SQLite file.
    const rawDb = readFileSync(join(stateDir, 'house.db'));
    expect(rawDb.includes(Buffer.from('super-secret-matter-key-xyz'))).toBe(false);

    // Reopen: KV survives restarts, clear(prefix) works, and removeInstance cascades deletion.
    const reopened = new HouseStore({ stateDir, sealingKey: key });
    const mKv2 = reopened.instanceStore('hin_m1');
    expect(await mKv2.get('fabric/noc')).toBe('super-secret-matter-key-xyz');
    expect(await mKv2.get('node/1')).toBe('node-one');
    await mKv2.clear?.('fabric/');
    expect(await mKv2.list()).toEqual(['node/1']);

    reopened.removeInstance('hin_m1');
    expect(await mKv2.list()).toEqual([]);
    // Other instance's KV is untouched.
    expect(await reopened.instanceStore('hin_h1').get('fabric/noc')).toBe('other-instance-val');
    reopened.close();
  });

  it('creates 0700 per-instance dataDir under data/, archives files as POSIX data.tar with dataSha256, and deletes it with the instance', () => {
    const stateDir = makeDir('house-datadir-');
    const backupDir = makeDir('house-datadir-backup-');
    const unpackDir = makeDir('house-datadir-unpack-');
    const key = randomBytes(32);
    const store = new HouseStore({ stateDir, sealingKey: key });

    store.createInstance({
      id: 'hin_zig1',
      integration: 'zigbee',
      configVersion: 1,
      config: { port: '/dev/serial/by-id/usb-zigbee' },
      title: 'Zigbee',
      uniqueKey: 'zigbee-1',
    });

    const dataDir = store.ensureInstanceDataDir('hin_zig1');
    expect(dataDir).toBe(join(stateDir, 'data', 'hin_zig1'));
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);

    // An empty dataDir with no files produces no data.tar and omits dataSha256.
    const emptyExport = store.exportBackup(backupDir, null);
    expect(existsSync(join(backupDir, emptyExport.dir, 'data.tar'))).toBe(false);
    expect(emptyExport.dataSha256).toBeUndefined();
    const emptyManifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(emptyManifest.checkpointId).toBeNull();
    expect('dataSha256' in emptyManifest).toBe(false);

    // Write regular files (including a nested folder) and a symlink (which must be skipped).
    mkdirSync(join(dataDir, 'cache'), { recursive: true, mode: 0o700 });
    writeFileSync(join(dataDir, 'database.db'), 'zigbee-network-db-v1');
    writeFileSync(join(dataDir, 'cache', 'nodes.json'), '{"nodes":[1,2]}');
    symlinkSync('/etc/hostname', join(dataDir, 'skip-me-link'));

    const exported = store.exportBackup(backupDir, 'ck_data_2');
    const tarPath = join(backupDir, exported.dir, 'data.tar');
    // The older export's folder went once the manifest named the new one.
    expect(readdirSync(backupDir).sort()).toEqual([exported.dir, 'manifest.json'].sort());
    expect(existsSync(tarPath)).toBe(true);
    const tarSha = createHash('sha256').update(readFileSync(tarPath)).digest('hex');
    expect(exported.dataSha256).toBe(tarSha);

    const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(manifest).toEqual({
      format: 'whombat.house-backup/1',
      dir: exported.dir,
      storeVersion: store.storeVersion,
      dbSha256: exported.dbSha256,
      keySha256: exported.keySha256,
      dataSha256: tarSha,
      writtenAt: exported.writtenAt,
      checkpointId: 'ck_data_2',
    });

    // Unpack with real GNU `tar -x --no-same-owner` exactly as the appliance's ExecStartPre does.
    execFileSync('tar', ['-x', '--no-same-owner', '-f', tarPath, '-C', unpackDir]);
    expect(readFileSync(join(unpackDir, 'hin_zig1', 'database.db'), 'utf8')).toBe('zigbee-network-db-v1');
    expect(readFileSync(join(unpackDir, 'hin_zig1', 'cache', 'nodes.json'), 'utf8')).toBe('{"nodes":[1,2]}');
    expect(existsSync(join(unpackDir, 'hin_zig1', 'skip-me-link'))).toBe(false);

    // Removing the instance deletes its dataDir, and a fresh export drops the stale data.tar and omits dataSha256.
    expect(store.removeInstance('hin_zig1')).toBe(true);
    expect(existsSync(dataDir)).toBe(false);
    const afterRemove = store.exportBackup(backupDir, 'ck_data_3');
    expect(existsSync(tarPath)).toBe(false);
    expect(existsSync(join(backupDir, afterRemove.dir, 'data.tar'))).toBe(false);
    expect(afterRemove.dataSha256).toBeUndefined();
    const afterManifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect('dataSha256' in afterManifest).toBe(false);
    expect(afterManifest.checkpointId).toBe('ck_data_3');
    store.close();
  });

  it('keeps the previous export whole when the box loses power between the new folder and the manifest swap', () => {
    const stateDir = makeDir('house-crash-');
    const backupDir = makeDir('house-crash-backup-');
    const snapshotDir = makeDir('house-crash-snapshot-');
    const key = randomBytes(32);
    let crashAt: ((exportDir: string) => void) | undefined;
    const store = new HouseStore({
      stateDir,
      sealingKey: key,
      onExportFolderWritten: (dir) => crashAt?.(dir),
    });
    store.createInstance({
      id: 'hin_a',
      integration: 'hue',
      configVersion: 1,
      config: { host: '192.0.2.30' },
      title: 'Hue',
      uniqueKey: 'hue-a',
    });
    const first = store.exportBackup(backupDir, 'ck_first');

    // A filesystem snapshot taken at that moment (what the backup's checkpoint sees), then the power cut.
    let newFolder = '';
    crashAt = (dir) => {
      newFolder = dir;
      cpSync(backupDir, snapshotDir, { recursive: true });
      throw new Error('power cut');
    };
    expect(() => store.exportBackup(backupDir, 'ck_second')).toThrow('power cut');

    // The snapshot holds both folders and a manifest still naming the first export, whole and matching its sums.
    const seen = JSON.parse(readFileSync(join(snapshotDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(seen.dir).toBe(first.dir);
    expect(seen.checkpointId).toBe('ck_first');
    expect(readdirSync(snapshotDir)).toContain(basename(newFolder));
    const sum = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
    expect(sum(join(snapshotDir, first.dir, 'house.db'))).toBe(seen.dbSha256);
    expect(sum(join(snapshotDir, first.dir, 'house.key'))).toBe(seen.keySha256);

    // A real crash leaves the half-made folder behind; the next export clears it once its own manifest is in.
    cpSync(join(snapshotDir, basename(newFolder)), newFolder, { recursive: true });
    writeFileSync(join(backupDir, '.manifest.json.tmp-leftover'), '{}');
    crashAt = undefined;
    const third = store.exportBackup(backupDir, 'ck_third');
    expect(readdirSync(backupDir).sort()).toEqual([third.dir, 'manifest.json'].sort());
    const now = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    expect(now.dir).toBe(third.dir);
    expect(now.checkpointId).toBe('ck_third');
    store.close();
  });

  it('persists integration_ports permanently per integration and never reuses a port another integration had', () => {
    const stateDir = makeDir('house-int-ports-');
    const key = randomBytes(32);
    const range = { first: 21001, last: 21004 };
    const store = new HouseStore({ stateDir, sealingKey: key });

    expect(store.ensureIntegrationPorts('shelly', 1, range)).toEqual([21001]);
    expect(store.ensureIntegrationPorts('doorbird', 2, range)).toEqual([21002, 21003]);
    // Lowering doorbird's count to 1 keeps 21003 permanently reserved so no other integration steals it.
    expect(store.ensureIntegrationPorts('doorbird', 1, range)).toEqual([21002]);
    expect(store.ensureIntegrationPorts('sonos', 1, range)).toEqual([21004]);
    // Growing doorbird back to 2 returns its original [21002, 21003] without needing a free port.
    expect(store.ensureIntegrationPorts('doorbird', 2, range)).toEqual([21002, 21003]);
    // Range is now exhausted for a fourth integration.
    expect(() => store.ensureIntegrationPorts('hue', 1, range)).toThrow(/Not enough free listener ports/);
    store.close();
  });

  it('writes config and keys on disk before returning and the cache of readings without an fsync each', async () => {
    const store = new HouseStore({ stateDir: makeDir(), sealingKey: randomBytes(32) });
    const recorded: string[] = [];
    const original = DatabaseSync.prototype.exec;
    const watch = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      recorded.push(sql.trim());
      original.call(this, sql);
    });
    const durableAround = (write: () => unknown) => {
      recorded.length = 0;
      write();
      return [recorded[0], recorded[recorded.length - 1]];
    };
    try {
      expect(
        durableAround(() =>
          store.createInstance({
            id: 'hin_sync',
            integration: 'hue',
            configVersion: 1,
            config: { host: '192.0.2.10' },
            title: 'Hall bridge',
            uniqueKey: 'hue:sync',
          }),
        ),
      ).toEqual(['PRAGMA synchronous = FULL', 'PRAGMA synchronous = NORMAL']);
      expect(durableAround(() => store.updateInstanceConfig('hin_sync', 1, { host: '192.0.2.11' }))).toEqual([
        'PRAGMA synchronous = FULL',
        'PRAGMA synchronous = NORMAL',
      ]);
      recorded.length = 0;
      await store.instanceStore('hin_sync').set('pairing', 'k');
      expect(recorded).toEqual(['PRAGMA synchronous = FULL', 'PRAGMA synchronous = NORMAL']);

      // A reading is cached without switching to FULL.
      recorded.length = 0;
      store.saveCapabilityState('hin_sync', 'lamp', 'light', {
        available: true,
        stale: false,
        lastChanged: null,
      });
      expect(recorded).toEqual([]);
    } finally {
      watch.mockRestore();
    }
    store.close();
  });

  it('keeps the service’s own values sealed per scope and key, and its port apart from the integrations’', () => {
    const stateDir = makeDir('house-service-kv-');
    const key = randomBytes(32);
    const store = new HouseStore({ stateDir, sealingKey: key });
    const bridge = store.serviceStore('apple_home');
    const other = store.serviceStore('other_part');

    bridge.set('identity', '{"pincode":"031-45-154"}');
    bridge.set('accessoryInfo', '{"signSk":"secret"}');
    expect(bridge.get('identity')).toBe('{"pincode":"031-45-154"}');
    expect(bridge.keys()).toEqual(['accessoryInfo', 'identity']);
    expect(other.get('identity')).toBeNull();

    // Nothing readable on disk, and a value moved to another scope or key no longer opens.
    const raw = new DatabaseSync(join(stateDir, 'house.db'));
    const rows = raw.prepare('SELECT scope, key, sealed_value FROM service_kv').all() as {
      scope: string;
      key: string;
      sealed_value: string;
    }[];
    expect(
      rows.every((r) => !r.sealed_value.includes('031-45-154') && !r.sealed_value.includes('secret')),
    ).toBe(true);
    const sealedIdentity = rows.find((r) => r.key === 'identity')?.sealed_value ?? '';
    raw.prepare("UPDATE service_kv SET key = 'moved' WHERE key = 'identity'").run();
    raw.close();
    expect(() => bridge.get('moved')).toThrow();
    expect(sealedIdentity.length).toBeGreaterThan(0);

    bridge.delete('accessoryInfo');
    expect(bridge.keys()).toEqual(['moved']);
    expect(() => store.serviceStore('Bad Scope')).toThrow(/Invalid service store scope/);

    const range = { first: 21001, last: 21003 };
    expect(store.ensureIntegrationPorts('shelly', 1, range)).toEqual([21001]);
    expect(store.ensureIntegrationPorts('service:apple_home', 1, range)).toEqual([21002]);
    expect(store.ensureIntegrationPorts('service:apple_home', 1, range)).toEqual([21002]);
    store.close();
  });
});

describe('export hash', () => {
  it('hashes a file in pieces to the same sum as the whole file', () => {
    const dir = makeDir();
    const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    // Empty, one piece exactly, and pieces with a short last one.
    for (const size of [0, 4096, 3 * 4096 + 17]) {
      const bytes = randomBytes(size);
      const path = join(dir, `db-${size}`);
      writeFileSync(path, bytes);
      expect(sha256OfFileInPieces(path, 4096)).toBe(sum(bytes));
    }
  });
});
