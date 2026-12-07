/**
 * Whombat's side of Home 1.1 (docs/decisions/home.md): what the Home box asks Whombat over the link (`box_ask`), with
 * the bytes that come and go as chunks; the Home box's backups at a fake backup place; updates relayed from a fake
 * release channel; Home Assistant's states for Compare; the settings' Home Assistant; and Bring in's preview, its
 * summary sent to the Home box as the ask's chunks. Nothing here reaches a real service.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { crc32 } from 'node:zlib';
import { HOME_API, HOME_LINK_CHUNK_BYTES, HomeAssistantSummary, HomeBoxSettings } from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import { HOME_BACKUPS_KEPT, HOME_BACKUPS_MAX_AGE_DAYS, HomeBackupShelf } from './backups';
import { HaReadError } from './bring-in/index';
import { type FindHomeAssistant, HA_STATES_KEPT_MS, HomeAssistantReads, stateReading } from './ha';
import { HomeImportUploads } from './import-uploads';
import { bringInRefusal, HomeBoxService } from './service';
import { type FakeHomeBoxHandle, type FakeHomeBoxOptions, startFakeHomeBox } from './testing';
import { HomeReleases } from './updates';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const AT = Date.parse('2026-12-10T09:00:00.000Z');

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

/* A fake backup place: restic's REST server as Whombat's backup app runs it (append-only, private repositories) ---- */

interface FakePlace {
  origin: string;
  files: Map<string, Buffer>;
  requests: string[];
  close(): Promise<void>;
}

const PLACE_USER = 'box-test';
const PLACE_PASSWORD = 'place-password-fixture';

async function startFakePlace(): Promise<FakePlace> {
  const files = new Map<string, Buffer>();
  const requests: string[] = [];
  const made = new Set<string>();
  const read = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve, reject) => {
      const parts: Buffer[] = [];
      req.on('data', (p: Buffer) => parts.push(p));
      req.on('end', () => resolve(Buffer.concat(parts)));
      req.on('error', reject);
    });
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://place');
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    const auth = `Basic ${Buffer.from(`${PLACE_USER}:${PLACE_PASSWORD}`).toString('base64')}`;
    // Private repositories: the box's user reaches only its own path.
    if (req.headers.authorization !== auth || !url.pathname.startsWith(`/${PLACE_USER}/`)) {
      res.writeHead(401).end();
      return;
    }
    const m = url.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:(data|snapshots)\/([0-9a-f]{64})?)?$/);
    if (!m) {
      res.writeHead(404).end();
      return;
    }
    const repo = `${m[1]}/${m[2]}`;
    const [, , , type, name] = m;
    if (!type) {
      if (req.method === 'POST' && url.searchParams.get('create') === 'true') {
        made.add(repo);
        res.writeHead(200).end();
      } else res.writeHead(404).end();
      return;
    }
    if (!made.has(repo)) {
      res.writeHead(404).end();
      return;
    }
    const key = `${repo}/${type}/${name ?? ''}`;
    if (!name) {
      if (req.method !== 'GET') {
        res.writeHead(405).end();
        return;
      }
      const prefix = `${repo}/${type}/`;
      const listed = [...files.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => ({ name: k.slice(prefix.length), size: v.length }));
      res.writeHead(200, { 'content-type': 'application/vnd.x.restic.rest.v2' }).end(JSON.stringify(listed));
      return;
    }
    if (req.method === 'HEAD' || req.method === 'GET') {
      const file = files.get(key);
      if (!file) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-length': String(file.length) });
      res.end(req.method === 'GET' ? file : undefined);
      return;
    }
    if (req.method === 'POST') {
      const body = await read(req);
      // Append-only: what's there stays, and every file is named by the SHA-256 of its bytes.
      if (files.has(key)) res.writeHead(403).end();
      else if (sha(body) !== name) res.writeHead(400).end();
      else {
        files.set(key, body);
        res.writeHead(200).end();
      }
      return;
    }
    // DELETE (or anything else) isn't allowed in append-only mode.
    res.writeHead(403).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    files,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function shelfAt(place: FakePlace, clock: () => Date = () => new Date()): HomeBackupShelf {
  const { port } = new URL(place.origin);
  return new HomeBackupShelf({
    place: async () => ({
      target: { origin: place.origin, host: '127.0.0.1', port: Number(port), path: `/${PLACE_USER}/` },
      user: PLACE_USER,
      password: PLACE_PASSWORD,
    }),
    clock,
  });
}

/* A fake release channel laid out like Home's own ---------------------------------------------------------------- */

interface FakeChannel {
  baseUrl: string;
  file: Buffer;
  served: string[];
  /** Says the release file is smaller than it is. */
  lie: { size: boolean };
  close(): Promise<void>;
}

async function startFakeChannel(): Promise<FakeChannel> {
  const file = randomBytes(HOME_LINK_CHUNK_BYTES * 3 + 1234);
  const served: string[] = [];
  const lie = { size: false };
  const artifact = () => ({
    filename: 'whombat-home-1.2.0.raucb',
    bytes: lie.size ? file.length - 10 : file.length,
    sha256: sha(file),
    format: 'rauc',
  });
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://channel').pathname;
    served.push(path);
    const json = (body: unknown) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (path === '/home/stable/channel.json')
      json({
        signed: { latest: '1.2.0', releases: [{ version: '1.2.0', artifact: artifact() }] },
        signatures: [{ key: 'fixture-key', sig: 'fixture-signature' }],
      });
    else if (path === '/home/stable/releases/1.2.0/release.json')
      json({
        signed: { release: { version: '1.2.0', artifact: artifact() } },
        signatures: [{ key: 'fixture-key', sig: 'fixture-signature' }],
      });
    else if (path === '/home/stable/releases/1.2.0/whombat-home-1.2.0.raucb') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      // In pieces, as a large file comes.
      let at = 0;
      const next = () => {
        if (at >= file.length) {
          res.end();
          return;
        }
        res.write(file.subarray(at, at + 10_000), next);
        at += 10_000;
      };
      next();
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/home/`,
    file,
    served,
    lie,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/* A fake Home Assistant read as Whombat's connection --------------------------------------------------------------- */

const STATES = [
  {
    entity_id: 'light.kitchen',
    state: 'on',
    attributes: {
      brightness: 180,
      friendly_name: 'Kitchen',
      entity_picture: '/api/camera_proxy/camera.door?token=fixture-token-value',
      access_token: 'fixture-token-value',
    },
    last_changed: '2026-12-10T08:00:00+00:00',
    last_updated: '2026-12-10T08:00:01.123456+00:00',
  },
  {
    entity_id: 'climate.living',
    state: 'heat',
    attributes: { current_temperature: 20.5, hvac_action: 'heating', hvac_modes: ['heat', 'off'] },
    last_changed: '2026-12-10T07:00:00+00:00',
    last_updated: '2026-12-10T07:00:00+00:00',
  },
  { entity_id: 'sensor.other', state: '1', attributes: {}, last_changed: null, last_updated: null },
];

interface FakeHa {
  find: FindHomeAssistant;
  reads: string[];
  fail: { states: boolean; socket: HaReadError | null; probe: boolean };
  connected: { now: boolean };
}

function fakeHomeAssistant(): FakeHa {
  const reads: string[] = [];
  const fail = { states: false, socket: null as HaReadError | null, probe: false };
  const connected = { now: true };
  const find: FindHomeAssistant = async () =>
    connected.now
      ? {
          id: 'con_ha',
          url: 'http://10.100.20.5:8123',
          probe: async () => !fail.probe,
          access: {
            async getJson(path) {
              reads.push(path);
              if (path === '/api/states') {
                if (fail.states) throw new HaReadError('unreachable');
                return { status: 200, json: STATES };
              }
              return { status: 404, json: null };
            },
            async socket() {
              reads.push('socket');
              if (fail.socket) throw fail.socket;
              throw new HaReadError('unreachable');
            },
          },
        }
      : null;
  return { find, reads, fail, connected };
}

/* Zips of the Bring in fixture -------------------------------------------------------------------------------------- */

const FIXTURE = join(__dirname, 'bring-in', 'fixtures', 'ha-config');

function fixtureFiles(dir = FIXTURE): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? fixtureFiles(join(dir, e.name)) : [join(dir, e.name)],
  );
}

/** A stored (uncompressed) zip of the whole fixture, secrets and database included, in `my-home/`. */
function fixtureZip(): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const files = fixtureFiles();
  for (const path of files) {
    const data = readFileSync(path);
    const name = Buffer.from(`my-home/${relative(FIXTURE, path)}`, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const FIXTURE_SECRETS = [
  'fixture-secret-knxkeys-value',
  'fixture-secret-database-value',
  'fixture-entry-knxkeys-value',
  'fixture-auth-refresh-value',
  'fixture-auth-provider-value',
  'fixture-http-auth-value',
  'fixture-ssh-key-file',
  'fixture-database-not-real',
];

/* The service, paired with a fake Home box ------------------------------------------------------------------------ */

function principal(owner: boolean, minor = 104): SessionPrincipal {
  return {
    peerId: owner ? '12D3KooWOwnerPeer' : '12D3KooWMemberPeer',
    publicKey: new Uint8Array(32),
    endpoint: { id: owner ? 'end_owner' : 'end_member', accountId: 'acc', revokedAt: null },
    account: { id: owner ? 'acc_owner' : 'acc_member', name: owner ? 'Mara' : 'Bram' },
    ...(owner
      ? {}
      : { member: { principalId: 'prn_member', burrowId: 'bur_test_home', access: 'talk', admin: false } }),
    protocolMinor: minor,
  } as unknown as SessionPrincipal;
}
const owner = principal(true);
const member = principal(false);

function fakeServices(whombatHome: string): Services {
  const rows = [{ id: 'bur_test_home' }];
  return {
    config: { WHOMBAT_HOME: whombatHome },
    db: {
      select: () => ({
        from: () => Object.assign(Promise.resolve(rows), { where: () => Promise.resolve(rows) }),
      }),
    },
    bus: new RealtimeBus(),
    clock: () => new Date(),
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  } as unknown as Services;
}

describe('Whombat’s side of Home 1.1', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
  });

  function tempDir(): string {
    const d = mkdtempSync(join(tmpdir(), 'wb-home-server-'));
    cleanups.push(() => rmSync(d, { recursive: true, force: true }));
    return d;
  }

  async function paired(
    options: Omit<NonNullable<ConstructorParameters<typeof HomeBoxService>[1]>, 'discover' | 'link'> = {},
    onAsk?: FakeHomeBoxOptions['onAsk'],
  ): Promise<{ svc: HomeBoxService; box: FakeHomeBoxHandle; dir: string }> {
    const dir = tempDir();
    const box = await startFakeHomeBox({ initialLetters: 'KXQMTR', ...(onAsk ? { onAsk } : {}) });
    cleanups.push(() => box.close());
    const svc = new HomeBoxService(fakeServices(dir), {
      discover: async (opts) => {
        const want = opts?.state ?? 'waiting';
        const list = [box.discovered()];
        return want === 'any' ? list : list.filter((b) => b.state === want);
      },
      link: {
        connectTimeoutMs: 1_000,
        handshakeTimeoutMs: 2_000,
        pingIntervalMs: 5_000,
        pongTimeoutMs: 2_000,
        reconnectBaseMs: 80,
        reconnectMaxMs: 200,
        postPairWaitMs: 2_000,
      },
      ...options,
    });
    cleanups.push(() => svc.close());
    svc.start();
    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const proved = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: 'KXQMTR' },
    });
    expect(proved.ok).toBe(true);
    await waitFor(() => box.isLinkConnected());
    return { svc, box, dir };
  }

  const call = (svc: HomeBoxService, who: SessionPrincipal, name: string, input: unknown = {}, minor = 1) =>
    svc.handleCall(who, { api: { major: 1, minor }, lang: 'en', call: name, input });

  describe('the link’s chunks', () => {
    it('takes a backup as chunks after its ask and gives it back as chunks before its answer', async () => {
      const place = await startFakePlace();
      cleanups.push(() => place.close());
      const { box, dir } = await paired({ backups: shelfAt(place) });

      const backup = randomBytes(HOME_LINK_CHUNK_BYTES * 2 + 77);
      const name = 'home-20261210T030000Z.backup';
      const put = await box.sendBoxAskWithBytes(
        'backup.put',
        { name, bytes: backup.length, sha256: sha(backup) },
        backup,
        { chunkBytes: 20_000 },
      );
      expect(put.result).toMatchObject({ ok: true, output: { kept: true } });
      // Unread: the place holds the very bytes, under their SHA-256, in the Home box's own folder.
      expect(place.files.get(`${PLACE_USER}/home-box/data/${sha(backup)}`)?.equals(backup)).toBe(true);
      // The spool is empty once it is kept.
      expect(existsSync(join(dir, 'home-box-spool')) ? readdirSync(join(dir, 'home-box-spool')) : []).toEqual(
        [],
      );

      const listed = await box.sendBoxAsk('backup.list', {});
      expect(listed).toMatchObject({ ok: true, output: { backups: [{ name, bytes: backup.length }] } });

      const got = await box.sendBoxAskWithBytes('backup.get', { name });
      expect(got.result).toEqual({ ok: true, output: { name, bytes: backup.length, sha256: sha(backup) } });
      expect(Buffer.from(got.received).equals(backup)).toBe(true);
      expect(got.chunks).toBe(Math.ceil(backup.length / HOME_LINK_CHUNK_BYTES));

      expect(await box.sendBoxAsk('backup.get', { name: 'home-20260101T030000Z.backup' })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
    });

    it('refuses a backup whose chunks don’t match its size or sha256, or come out of order, and keeps nothing', async () => {
      const place = await startFakePlace();
      cleanups.push(() => place.close());
      const { box } = await paired({ backups: shelfAt(place) });
      const backup = randomBytes(50_000);
      const name = 'home-20261210T030000Z.backup';

      const wrongSha = await box.sendBoxAskWithBytes(
        'backup.put',
        { name, bytes: backup.length, sha256: sha('something else') },
        backup,
      );
      expect(wrongSha.result).toEqual({ ok: false, error: { code: 'invalid_input' } });
      const short = await box.sendBoxAskWithBytes(
        'backup.put',
        { name, bytes: backup.length + 1, sha256: sha(backup) },
        backup,
      );
      expect(short.result).toEqual({ ok: false, error: { code: 'invalid_input' } });
      const outOfOrder = await box.sendBoxAskWithBytes(
        'backup.put',
        { name, bytes: backup.length, sha256: sha(backup) },
        backup,
        { chunkBytes: 10_000, corruptSeq: true },
      );
      expect(outOfOrder.result.ok).toBe(false);
      expect([...place.files.keys()].filter((k) => k.includes('/data/'))).toEqual([]);
      // The link is still up for the next ask.
      expect(await box.sendBoxAsk('time', {})).toMatchObject({ ok: true });
    });

    it('answers no_backup_place only when Whombat has none, and checks every input', async () => {
      const { box } = await paired({ backups: new HomeBackupShelf({ place: async () => null }) });
      const backup = randomBytes(1000);
      const put = await box.sendBoxAskWithBytes(
        'backup.put',
        { name: 'home-20261210T030000Z.backup', bytes: backup.length, sha256: sha(backup) },
        backup,
      );
      expect(put.result).toEqual({ ok: false, error: { code: 'no_backup_place' } });
      expect(await box.sendBoxAsk('backup.list', {})).toEqual({
        ok: false,
        error: { code: 'no_backup_place' },
      });
      expect(await box.sendBoxAsk('backup.get', { name: '../../etc/passwd' })).toEqual({
        ok: false,
        error: { code: 'invalid_input' },
      });
      expect(await box.sendBoxAsk('ha.states', { entities: [] })).toEqual({
        ok: false,
        error: { code: 'invalid_input' },
      });
    });

    it('sends Bring in’s summary as chunks after the ask, checked by the Home box', async () => {
      const imports = new HomeImportUploads(join(tempDir(), 'imports'));
      let attached: Uint8Array | undefined;
      const { svc } = await paired({ imports }, (frame, bytes) => {
        if (frame.call !== 'import.preview')
          return { ok: false, error: { code: 'unknown_call', call: frame.call } };
        attached = bytes;
        return { ok: true, output: CALL_EXAMPLES['import.preview'].output };
      });
      const slot = imports.begin();
      if (!slot) throw new Error('no slot');
      writeFileSync(slot.path, fixtureZip());
      imports.finish(slot.id, slot.path);

      const answer = await call(svc, owner, 'import.preview', { from: { kind: 'upload', upload: slot.id } });
      expect(answer).toMatchObject({ ok: true, output: CALL_EXAMPLES['import.preview'].output });
      const summary = HomeAssistantSummary.parse(JSON.parse(Buffer.from(attached ?? []).toString('utf8')));
      expect(summary.from).toBe('upload');
      expect(summary.knx.interface).toBe('10.100.0.20');
      const text = Buffer.from(attached ?? []).toString('utf8');
      for (const secret of FIXTURE_SECRETS) expect(text).not.toContain(secret);
      // Read once, then gone.
      expect(existsSync(slot.path)).toBe(false);
      expect(imports.ids()).toEqual([]);
      expect(await call(svc, owner, 'import.preview', { from: { kind: 'upload', upload: slot.id } })).toEqual(
        {
          ok: false,
          api: HOME_API,
          error: { code: 'import_source', source: 'upload', problem: 'not_found' },
        },
      );
    });
  });

  describe('the Home box’s backups', () => {
    it('keeps at most 60, prunes the oldest and those past the age limit, never the newest', async () => {
      const place = await startFakePlace();
      cleanups.push(() => place.close());
      let now = AT;
      const shelf = shelfAt(place, () => new Date(now));
      const file = join(tempDir(), 'backup');
      const putOne = async (i: number) => {
        const bytes = Buffer.from(`backup ${i}`);
        writeFileSync(file, bytes);
        const stamp = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15);
        await shelf.put(`home-${stamp}Z.backup`, file, bytes.length, sha(bytes));
      };
      for (let i = 0; i < HOME_BACKUPS_KEPT + 2; i++) {
        await putOne(i);
        now += 3600_000;
      }
      const listed = (await shelf.list()) ?? [];
      expect(listed).toHaveLength(HOME_BACKUPS_KEPT);
      expect(listed[0]?.at).toBe(new Date(AT + 2 * 3600_000).toISOString());
      // A new reader sees the same: it all lives at the place, nothing in Whombat.
      expect(await shelfAt(place, () => new Date(now)).list()).toEqual(listed);

      // A Home box that stopped backing up keeps its last backups however old.
      now += (HOME_BACKUPS_MAX_AGE_DAYS + 30) * 86_400_000;
      expect(await shelf.list()).toHaveLength(HOME_BACKUPS_KEPT);
      // The next one prunes everything past the age limit.
      await putOne(5);
      const after = (await shelf.list()) ?? [];
      expect(after).toHaveLength(1);
      expect(after[0]?.at).toBe(new Date(now).toISOString());
      // Nothing was ever deleted at the place: it only adds.
      expect(place.requests.some((r) => r.startsWith('DELETE'))).toBe(false);
    });

    it('lists and deletes for owners only, paired or not, and keeps them after unpairing', async () => {
      const place = await startFakePlace();
      cleanups.push(() => place.close());
      const { svc, box } = await paired({ backups: shelfAt(place) });
      const backup = randomBytes(5000);
      for (const name of ['home-20261209T030000Z.backup', 'home-20261210T030000Z.backup']) {
        const put = await box.sendBoxAskWithBytes(
          'backup.put',
          { name, bytes: backup.length, sha256: sha(backup) },
          backup,
        );
        expect(put.result.ok).toBe(true);
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(await call(svc, member, 'backups')).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'owners_only' },
      });
      expect(
        await call(svc, member, 'backups.delete', { name: 'home-20261209T030000Z.backup' }),
      ).toMatchObject({
        ok: false,
        error: { code: 'owners_only' },
      });
      // An app on minor 0 doesn't know these calls.
      expect((await call(svc, owner, 'backups', {}, 0)).ok).toBe(false);

      expect(await call(svc, owner, 'unpair', {})).toMatchObject({ ok: true });
      expect(await call(svc, owner, 'box.status', {})).toMatchObject({ ok: true, output: { paired: false } });

      const listed = await call(svc, owner, 'backups');
      expect(listed).toMatchObject({
        ok: true,
        output: {
          place: true,
          backups: [
            { name: 'home-20261209T030000Z.backup', bytes: 5000 },
            { name: 'home-20261210T030000Z.backup', bytes: 5000 },
          ],
        },
      });
      expect(await call(svc, owner, 'backups.delete', { name: 'home-20261209T030000Z.backup' })).toEqual({
        ok: true,
        api: HOME_API,
        output: { deleted: true },
      });
      expect(await call(svc, owner, 'backups.delete', { name: 'home-20261209T030000Z.backup' })).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'not_found', what: 'backup' },
      });
      expect(await call(svc, owner, 'backups')).toMatchObject({
        ok: true,
        output: { backups: [{ name: 'home-20261210T030000Z.backup' }] },
      });
    });

    it('says there is no place when Whombat has none', async () => {
      const { svc } = await paired({ backups: new HomeBackupShelf({ place: async () => null }) });
      expect(await call(svc, owner, 'backups')).toEqual({
        ok: true,
        api: HOME_API,
        output: { backups: [], place: false },
      });
    });
  });

  describe('updates through Whombat', () => {
    it('relays the channel’s signed papers and streams the release as chunks', async () => {
      const channel = await startFakeChannel();
      cleanups.push(() => channel.close());
      const releases = new HomeReleases({ baseUrl: channel.baseUrl, policy: { allowPrivate: true } });
      const { box } = await paired({ releases });

      expect(await box.sendBoxAsk('update.check', { channel: 'stable', current: '1.1.0' })).toEqual({
        ok: true,
        output: { available: { version: '1.2.0', bytes: channel.file.length, sha256: sha(channel.file) } },
      });
      expect(await box.sendBoxAsk('update.check', { channel: 'stable', current: '1.2.0' })).toEqual({
        ok: true,
        output: { available: null },
      });
      const signed = await box.sendBoxAsk('update.signed', { channel: 'stable', version: '1.2.0' });
      expect(signed).toMatchObject({
        ok: true,
        output: {
          channel: { signed: { latest: '1.2.0' }, signatures: [{ sig: 'fixture-signature' }] },
          release: { signed: { release: { version: '1.2.0' } } },
        },
      });

      const got = await box.sendBoxAskWithBytes('update.get', { channel: 'stable', version: '1.2.0' });
      expect(got.result).toEqual({
        ok: true,
        output: { version: '1.2.0', bytes: channel.file.length, sha256: sha(channel.file) },
      });
      expect(Buffer.from(got.received).equals(channel.file)).toBe(true);
      expect(got.chunks).toBe(Math.ceil(channel.file.length / HOME_LINK_CHUNK_BYTES));
      expect(channel.served).toContain('/home/stable/releases/1.2.0/whombat-home-1.2.0.raucb');

      expect(await box.sendBoxAsk('update.signed', { channel: 'beta', version: null })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      // A file bigger than its manifest says is cut off.
      channel.lie.size = true;
      const lied = await box.sendBoxAskWithBytes('update.get', { channel: 'stable', version: '1.2.0' });
      expect(lied.result).toEqual({ ok: false, error: { code: 'too_big' } });
    });

    it('answers no_channel when no release channel is set', async () => {
      const { box } = await paired({ releases: new HomeReleases({ baseUrl: undefined }) });
      for (const [ask, input] of [
        ['update.check', { channel: 'stable', current: '1.1.0' }],
        ['update.signed', { channel: 'stable', version: null }],
        ['update.get', { channel: 'stable', version: '1.2.0' }],
      ] as const)
        expect(await box.sendBoxAsk(ask, input)).toEqual({ ok: false, error: { code: 'no_channel' } });
    });
  });

  describe('Home Assistant through Whombat', () => {
    it('answers only the entities asked for, with only Compare’s attributes, from one read kept two seconds', async () => {
      const ha = fakeHomeAssistant();
      let now = AT;
      const reads = new HomeAssistantReads(ha.find, () => new Date(now));
      const first = await reads.states(['light.kitchen', 'climate.living', 'light.missing']);
      expect(first).toEqual({
        readAt: new Date(AT).toISOString(),
        states: [
          {
            entity: 'light.kitchen',
            state: 'on',
            attributes: { brightness: 180, friendly_name: 'Kitchen' },
            changedAt: '2026-12-10T08:00:00+00:00',
            updatedAt: '2026-12-10T08:00:01.123456+00:00',
          },
          {
            entity: 'climate.living',
            state: 'heat',
            attributes: { current_temperature: 20.5, hvac_action: 'heating' },
            changedAt: '2026-12-10T07:00:00+00:00',
            updatedAt: '2026-12-10T07:00:00+00:00',
          },
        ],
      });
      expect(JSON.stringify(first)).not.toContain('fixture-token-value');
      now += HA_STATES_KEPT_MS - 1;
      await reads.states(['sensor.other']);
      expect(ha.reads.filter((r) => r === '/api/states')).toHaveLength(1);
      now += 2;
      await reads.states(['sensor.other']);
      expect(ha.reads.filter((r) => r === '/api/states')).toHaveLength(2);

      // A failed read isn't kept.
      now += HA_STATES_KEPT_MS + 1;
      ha.fail.states = true;
      await expect(reads.states(['light.kitchen'])).rejects.toMatchObject({ code: 'home_assistant' });
      ha.fail.states = false;
      expect((await reads.states(['light.kitchen'])).states).toHaveLength(1);
      ha.connected.now = false;
      await expect(reads.states(['light.kitchen'])).rejects.toMatchObject({ code: 'no_home_assistant' });
      expect(stateReading({ nope: true })).toBeNull();
    });

    it('answers ha.states over the link, and says when there is no Home Assistant', async () => {
      const ha = fakeHomeAssistant();
      const { box } = await paired({ homeAssistant: ha.find });
      expect(await box.sendBoxAsk('ha.states', { entities: ['light.kitchen'] })).toMatchObject({
        ok: true,
        output: {
          states: [{ entity: 'light.kitchen', attributes: { brightness: 180, friendly_name: 'Kitchen' } }],
        },
      });
      ha.connected.now = false;
      expect(await box.sendBoxAsk('ha.states', { entities: ['light.kitchen'] })).toEqual({
        ok: false,
        error: { code: 'no_home_assistant' },
      });
    });

    it('fills the settings’ Home Assistant from Whombat’s connection', async () => {
      const ha = fakeHomeAssistant();
      const sent = { ...CALL_EXAMPLES.settings.output, homeAssistant: null };
      const { svc } = await paired({ homeAssistant: ha.find }, (frame) =>
        frame.call === 'settings'
          ? { ok: true, output: sent }
          : { ok: false, error: { code: 'unknown_call', call: frame.call } },
      );
      const settings = await call(svc, owner, 'settings');
      expect(settings).toMatchObject({
        ok: true,
        output: { homeAssistant: { url: 'http://10.100.20.5:8123', reachable: true } },
      });
      if (settings.ok) expect(HomeBoxSettings.safeParse(settings.output).success).toBe(true);
      ha.connected.now = false;
      expect(await call(svc, owner, 'settings')).toMatchObject({ ok: true, output: { homeAssistant: null } });
    });
  });

  describe('Bring in’s errors', () => {
    it('answers before asking the Home box when Home Assistant or the source can’t be read', async () => {
      const ha = fakeHomeAssistant();
      let asked = 0;
      const { svc } = await paired({ homeAssistant: ha.find, github: async () => null }, () => {
        asked++;
        return { ok: true, output: CALL_EXAMPLES['import.preview'].output };
      });
      const preview = (from: unknown, minor = 1) => call(svc, owner, 'import.preview', { from }, minor);

      ha.fail.socket = new HaReadError('not_admin');
      expect(await preview({ kind: 'home_assistant' })).toMatchObject({
        ok: false,
        error: { code: 'home_assistant', problem: 'not_admin' },
      });
      // An app on minor 0 knows neither not_admin nor no_knx: it hears refused.
      expect(await preview({ kind: 'home_assistant' }, 0)).toMatchObject({
        ok: false,
        error: { code: 'home_assistant', problem: 'refused' },
      });
      ha.fail.socket = new HaReadError('no_knx');
      expect(await preview({ kind: 'home_assistant' })).toMatchObject({
        error: { code: 'home_assistant', problem: 'no_knx' },
      });
      expect(await preview({ kind: 'home_assistant' }, 0)).toMatchObject({
        error: { code: 'home_assistant', problem: 'refused' },
      });
      ha.fail.socket = new HaReadError('unreachable');
      expect(await preview({ kind: 'home_assistant' }, 0)).toMatchObject({
        error: { code: 'home_assistant', problem: 'unreachable' },
      });
      ha.connected.now = false;
      expect(await preview({ kind: 'home_assistant' })).toMatchObject({
        error: { code: 'home_assistant', problem: 'not_connected' },
      });
      expect(await preview({ kind: 'github', repo: 'example/home-config' })).toMatchObject({
        error: { code: 'import_source', source: 'github', problem: 'not_found' },
      });
      expect(await preview({ kind: 'upload', upload: 'aaaaaaaaaaaaaaaaaaaaaaaa' })).toMatchObject({
        error: { code: 'import_source', source: 'upload', problem: 'not_found' },
      });
      // Members can't bring in.
      expect(await call(svc, member, 'import.preview', { from: { kind: 'home_assistant' } })).toMatchObject({
        error: { code: 'owners_only' },
      });
      expect(asked).toBe(0);
    });

    it('maps each reading problem for old and new apps', () => {
      for (const problem of ['not_admin', 'no_knx'] as const) {
        expect(bringInRefusal(new HaReadError(problem), 0)).toEqual({
          code: 'home_assistant',
          problem: 'refused',
        });
        expect(bringInRefusal(new HaReadError(problem), 1)).toEqual({ code: 'home_assistant', problem });
      }
      for (const problem of ['refused', 'unreachable'] as const)
        expect(bringInRefusal(new HaReadError(problem), 0)).toEqual({ code: 'home_assistant', problem });
    });
  });

  it('keeps uploaded zips half an hour, at most four at once, and none past a restart', () => {
    const dir = join(tempDir(), 'imports');
    let now = AT;
    const store = new HomeImportUploads(dir, () => new Date(now));
    const slots = [0, 1, 2, 3].map(() => store.begin());
    expect(store.begin()).toBeNull();
    for (const slot of slots) {
      if (!slot) throw new Error('no slot');
      writeFileSync(slot.path, 'zip');
      store.finish(slot.id, slot.path);
    }
    expect(store.ids()).toHaveLength(4);
    now += 30 * 60_000 + 1;
    expect(store.begin()).not.toBeNull();
    expect(store.ids()).toEqual([]);
    expect(store.files()).toEqual([]);
    writeFileSync(join(dir, 'left.zip'), 'zip');
    new HomeImportUploads(dir);
    expect(existsSync(join(dir, 'left.zip'))).toBe(false);
  });
});
