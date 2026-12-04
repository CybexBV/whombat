import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HouseServiceCopyExportResult,
  HouseServiceCopyImportResult,
  HouseServiceNativeDevice,
} from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AnyIntegration, defineIntegration, type NativeDevice } from '../integrations/integration.js';
import { fakeContext } from '../integrations/testing.js';
import { HouseStore } from '../store/store.js';
import { HouseHostError } from './helpers.js';
import { HouseHost } from './host.js';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const DEVICES: NativeDevice[] = [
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
        meta: { supportsBrightness: true },
      },
    ],
  },
];

function fakeHue(started: string[]): AnyIntegration {
  return defineIntegration({
    id: 'hue',
    configVersion: 2,
    sharing: 'shared',
    network: { mdns: ['_hue._tcp'], homePorts: [443] },
    configSchema: z.object({ host: z.string(), appKey: z.string() }),
    async beginSetup() {
      return { kind: 'error', errorCode: 'not_found', detail: null, step: null, state: null };
    },
    async continueSetup() {
      return { kind: 'error', errorCode: 'not_found', detail: null, step: null, state: null };
    },
    async start(_ctx, config) {
      started.push(config.appKey);
      return {
        devices: () => DEVICES,
        stateOf: () => null,
        async act() {
          return { outcome: 'done', errorCode: null, detail: null };
        },
        async stop() {},
      };
    },
    textKeys: [],
  });
}

function box(stateDir?: string, key = randomBytes(32)) {
  const dir = stateDir ?? mkdtempSync(join(tmpdir(), 'house-copy-'));
  if (!stateDir) cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const started: string[] = [];
  const store = new HouseStore({ stateDir: dir, sealingKey: key });
  const host = new HouseHost({
    store,
    integrations: [fakeHue(started)],
    backupDir: join(dir, 'backup'),
    localAddress: '10.100.0.20',
    createContext: () => fakeContext(),
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await host.stop();
    store.close();
  };
  cleanups.push(stop);
  return { dir, key, store, host, started, stop };
}

/** Reads the copy's data folders out the way the server does, piece by piece. */
function readAll(host: HouseHost, copyId: string): Buffer {
  const pieces: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const piece = host.readCopy({ copyId, offset });
    const bytes = Buffer.from(piece.data, 'base64');
    pieces.push(bytes);
    offset += bytes.length;
    if (piece.end) break;
  }
  return Buffer.concat(pieces);
}

function sendAll(host: HouseHost, copyId: string, data: Buffer): void {
  const piece = 256 * 1024;
  for (let offset = 0; offset < data.length; offset += piece) {
    host.writeCopy({ copyId, offset, data: data.subarray(offset, offset + piece).toString('base64') });
  }
}

/** The old box: one Hue bridge with a key, a file in its data folder, its devices, and the Apple Home pairing. */
async function oldBox() {
  const old = box();
  old.store.createInstance({
    id: 'inst_hue_1',
    integration: 'hue',
    configVersion: 2,
    config: { host: '10.100.0.30', appKey: 'old-app-key' },
    title: 'Hue Bridge',
    uniqueKey: 'bridge-1',
  });
  await old.store.instanceStore('inst_hue_1').set('session', 'kept-session');
  old.store.saveInstanceDevices('inst_hue_1', HouseServiceNativeDevice.array().parse(DEVICES));
  const data = old.store.ensureInstanceDataDir('inst_hue_1');
  mkdirSync(join(data, 'certs'), { recursive: true });
  writeFileSync(join(data, 'certs', 'bridge.pem'), 'certificate bytes');
  writeFileSync(join(data, 'big.bin'), randomBytes(1024 * 1024 + 123));
  old.store.serviceStore('apple_home').set('accessory', '{"pairing":"kept"}');
  return old;
}

describe('the house service’s copy for a backup file', () => {
  it('carries instances, keys, devices, data files and the Apple Home pairing to a fresh box, held until released', async () => {
    const old = await oldBox();
    const exported = HouseServiceCopyExportResult.parse(old.host.exportCopy());
    expect(exported.copy.instances).toHaveLength(1);
    const inst = exported.copy.instances[0];
    expect(inst?.config).toEqual({ host: '10.100.0.30', appKey: 'old-app-key' });
    expect(inst?.keys).toEqual([{ key: 'session', value: 'kept-session' }]);
    expect(inst?.devices.map((d) => d.key)).toEqual(['lamp-1']);
    expect(exported.copy.service).toEqual([
      { scope: 'apple_home', key: 'accessory', value: '{"pairing":"kept"}' },
    ]);
    expect(exported.data).not.toBeNull();
    const data = readAll(old.host, exported.copyId);
    expect(data.length).toBe(exported.data?.size);
    // The waiting file is gone once read out.
    expect(readdirSync(join(old.dir, 'copies'))).toEqual([]);

    // A fresh box with a key of its own.
    const fresh = box();
    await fresh.host.start();
    sendAll(fresh.host, 'hcp_restore_1', data);
    const result = HouseServiceCopyImportResult.parse(
      await fresh.host.importCopy({ copyId: 'hcp_restore_1', copy: exported.copy, data: exported.data }),
    );
    expect(result.instances).toEqual([{ id: 'inst_hue_1', outcome: 'added' }]);
    expect(result.serviceScopes).toEqual(['apple_home']);
    expect(result.heldSince).toEqual(expect.any(Number));

    // Sealed again under the fresh box's key, with the same id; nothing runs while held.
    expect(fresh.store.unsealInstanceConfig('inst_hue_1')?.config).toEqual({
      host: '10.100.0.30',
      appKey: 'old-app-key',
    });
    expect(await fresh.store.instanceStore('inst_hue_1').get('session')).toBe('kept-session');
    expect(fresh.store.serviceStore('apple_home').get('accessory')).toBe('{"pairing":"kept"}');
    expect(fresh.host.devices('inst_hue_1').instances[0]?.devices.map((d) => d.key)).toEqual(['lamp-1']);
    const file = join(fresh.dir, 'data', 'inst_hue_1', 'certs', 'bridge.pem');
    expect(readFileSync(file, 'utf8')).toBe('certificate bytes');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(fresh.dir, 'data', 'inst_hue_1', 'big.bin')).size).toBe(1024 * 1024 + 123);
    expect(fresh.host.paused).toBe(true);
    expect(fresh.started).toEqual([]);
    expect(readdirSync(join(fresh.dir, 'copies'))).toEqual([]);

    // The server's hello says “not quarantined”: the hold stays, also after a restart.
    await fresh.host.setPaused(false);
    expect(fresh.host.paused).toBe(true);
    expect(fresh.host.status().heldSince).toBe(result.heldSince);
    await fresh.stop();
    const again = box(fresh.dir, fresh.key);
    await again.host.start();
    expect(again.host.paused).toBe(true);
    expect(again.host.heldSince).toBe(result.heldSince);
    expect(again.started).toEqual([]);

    // Only the owner's release starts it.
    expect(again.host.releaseHold()).toEqual({ paused: false });
    await expect.poll(() => again.started).toEqual(['old-app-key']);
    expect(again.host.paused).toBe(false);
    expect(again.store.heldSince()).toBeNull();

    // The same copy again: the instance is here, nothing changes and no new hold.
    const twice = await again.host.importCopy({ copyId: 'hcp_restore_2', copy: exported.copy, data: null });
    expect(twice).toEqual({
      instances: [{ id: 'inst_hue_1', outcome: 'here' }],
      serviceScopes: [],
      heldSince: null,
    });
    expect(again.host.paused).toBe(false);
  });

  it('leaves a live box as it was, not held, when the copy’s files don’t unpack', async () => {
    const old = await oldBox();
    const exported = old.host.exportCopy();
    readAll(old.host, exported.copyId);

    const fresh = box();
    await fresh.host.start();
    // Data that arrived whole (its size and sum match) but isn't a folder's files.
    const garbled = Buffer.alloc(2048, 0x41);
    sendAll(fresh.host, 'hcp_garbled', garbled);
    const sum = { size: garbled.length, sha256: createHash('sha256').update(garbled).digest('hex') };
    await expect(
      fresh.host.importCopy({ copyId: 'hcp_garbled', copy: exported.copy, data: sum }),
    ).rejects.toBeInstanceOf(HouseHostError);
    expect(fresh.store.getInstance('inst_hue_1')).toBeNull();
    expect(fresh.host.heldSince).toBeNull();
    expect(fresh.store.heldSince()).toBeNull();
    expect(fresh.host.paused).toBe(false);
    expect(fresh.store.serviceStore('apple_home').keys()).toEqual([]);
  });

  it('leaves a device another instance here has, an unknown integration and a damaged copy alone', async () => {
    const old = await oldBox();
    const exported = old.host.exportCopy();
    const data = readAll(old.host, exported.copyId);

    const fresh = box();
    fresh.store.createInstance({
      id: 'inst_hue_here',
      integration: 'hue',
      configVersion: 2,
      config: { host: '10.100.0.30', appKey: 'own-key' },
      title: 'Hue Bridge',
      uniqueKey: 'bridge-1',
    });
    const damaged = Buffer.from(data);
    damaged[600] = (damaged[600] ?? 0) ^ 0xff;
    sendAll(fresh.host, 'hcp_bad', damaged);
    await expect(
      fresh.host.importCopy({ copyId: 'hcp_bad', copy: exported.copy, data: exported.data }),
    ).rejects.toBeInstanceOf(HouseHostError);
    expect(fresh.store.getInstance('inst_hue_1')).toBeNull();
    expect(fresh.host.heldSince).toBeNull();

    const copy = {
      ...exported.copy,
      service: [],
      instances: [
        ...exported.copy.instances,
        {
          ...(exported.copy.instances[0] as (typeof exported.copy.instances)[number]),
          id: 'inst_zz',
          integration: 'zwave' as const,
          uniqueKey: 'stick-1',
        },
      ],
    };
    const result = await fresh.host.importCopy({ copyId: 'hcp_none', copy, data: null });
    expect(result.instances).toEqual([
      { id: 'inst_hue_1', outcome: 'taken' },
      { id: 'inst_zz', outcome: 'unknown' },
    ]);
    expect(result.heldSince).toBeNull();
    expect(fresh.host.paused).toBe(false);
  });
});
