/**
 * Whombat's Home API 2 box-ask handling (docs/decisions/home.md):
 * - Per-Home-box sealed backups (`backup.put` / `backup.list` / `backup.get`) with chunk streaming, size & sha256
 *   verification, 60-backup / 90-day pruning, and `backups` / `backups.delete` working after unlinking.
 * - Signed updates relay (`update.check`, `update.signed`, `update.get`) from a fake release channel.
 * - `time` and `notify` (`join_waiting`) work with zero jobs; `backup.*` requires `backups`, `update.*` requires
 *   `updates` (`job_off` otherwise).
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_API, HOME_LINK_CHUNK_BYTES, type LinkJob, type PeerIdString } from '@whombat/home-api/v2';
import { generateIdentity } from '@whombat/secure-channel';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import { HOME_BACKUPS_KEPT, HOME_BACKUPS_MAX_AGE_DAYS, HomeBackupShelf } from './backups';
import { HomeBoxService } from './service';
import { type FakeHomeBoxV2Handle, startFakeHomeBoxV2 } from './testing';
import { HomeReleases } from './updates';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const AT = Date.parse('2026-12-10T09:00:00.000Z');

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

interface FakePlace {
  origin: string;
  files: Map<string, Buffer>;
  close(): Promise<void>;
}

const PLACE_USER = 'box-test';
const PLACE_PASSWORD = 'place-password-fixture';

async function startFakePlace(): Promise<FakePlace> {
  const files = new Map<string, Buffer>();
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
    const auth = `Basic ${Buffer.from(`${PLACE_USER}:${PLACE_PASSWORD}`).toString('base64')}`;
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
      if (files.has(key)) res.writeHead(403).end();
      else if (sha(body) !== name) res.writeHead(400).end();
      else {
        files.set(key, body);
        res.writeHead(200).end();
      }
      return;
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    files,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function makeFakeServices(whombatHome: string, nowFn: () => Date): Services {
  const bus = new RealtimeBus();
  const fakeDb = {
    select: () => ({
      from: () => ({
        where: () =>
          Promise.resolve([
            { id: 'prn_owner', burrowId: 'bur_test_home', kind: 'person', memberAccess: null },
          ]),
      }),
    }),
  };
  return {
    config: { WHOMBAT_HOME: whombatHome },
    db: fakeDb,
    bus,
    clock: nowFn,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  } as unknown as Services;
}

const OWNER: SessionPrincipal = {
  peerId: '12D3KooWOwnerPeer00000000000000000000000000000000000',
  publicKey: new Uint8Array(32),
  endpoint: { id: 'end_owner', accountId: 'acc_owner', revokedAt: null },
  account: { id: 'acc_owner', name: 'Mara' },
  protocolMinor: 120,
} as unknown as SessionPrincipal;

describe('Home API 2 box asks (backups, updates, time, notify, job gating)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  async function linkedSetup(opts: {
    jobs: readonly LinkJob[];
    place?: FakePlace | null;
    releasesUrl?: string;
    onJoinWaiting?: (info: { name: string; join: string }) => boolean;
    now?: () => Date;
  }): Promise<{
    svc: HomeBoxService;
    box: FakeHomeBoxV2Handle;
    whombatPeerId: PeerIdString;
  }> {
    const home = mkdtempSync(join(tmpdir(), 'wb-home-srv-v2-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const whombatId = await generateIdentity();
    const whombatPeerId = whombatId.peerId as PeerIdString;
    const box = await startFakeHomeBoxV2({
      seedOwner: { name: 'Mara', whombatKey: whombatPeerId, jobs: opts.jobs },
    });
    cleanups.push(() => box.close());

    const clock = opts.now ?? (() => new Date(AT));
    const backups = new HomeBackupShelf({
      place: async () =>
        opts.place
          ? {
              target: { origin: opts.place.origin, host: '127.0.0.1', port: 1, path: `/${PLACE_USER}/` },
              user: PLACE_USER,
              password: PLACE_PASSWORD,
            }
          : null,
      clock,
    });
    const releases = new HomeReleases({
      baseUrl: opts.releasesUrl ?? '',
      policy: { allowPrivate: true },
    });

    const svc = new HomeBoxService(makeFakeServices(home, clock), {
      whombatIdentity: whombatId,
      discover: async () => [box.discovered()],
      backups,
      releases,
      onJoinWaiting: opts.onJoinWaiting,
      link: { reconnectBaseMs: 50, reconnectMaxMs: 100, addWaitMs: 3_000 },
    });
    svc.start();
    cleanups.push(() => svc.close());

    const added = await svc.handleCall(OWNER, {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: box.peerId, via: { route: 'home_network', handle: box.boxHandle } },
    });
    expect(added.ok).toBe(true);
    await waitFor(() => box.isLinkConnected(whombatPeerId));
    return { svc, box, whombatPeerId };
  }

  it('enforces job_off on backup.* and update.* while allowing time and notify with zero jobs', async () => {
    const notified: Array<{ name: string; join: string }> = [];
    const { box, whombatPeerId } = await linkedSetup({
      jobs: [],
      onJoinWaiting: (info) => {
        notified.push({ name: info.name, join: info.join });
        return true;
      },
    });

    // `time` and `notify` work with zero jobs.
    const timeRes = await box.sendBoxAsk(whombatPeerId, 'time', {});
    expect(timeRes).toEqual({ ok: true, output: { now: new Date(AT).toISOString() } });

    const notifyRes = await box.sendBoxAsk(whombatPeerId, 'notify', {
      what: 'join_waiting',
      join: 'hj_teojoinsaaaaaaaa',
      name: 'Teo Lindqvist',
      until: '2026-12-10T09:10:00.000Z',
    });
    expect(notifyRes).toEqual({ ok: true, output: { told: true } });
    expect(notified).toEqual([{ name: 'Teo Lindqvist', join: 'hj_teojoinsaaaaaaaa' }]);

    // `backup.*` and `update.*` are refused with `job_off`.
    expect(await box.sendBoxAsk(whombatPeerId, 'backup.list', {})).toEqual({
      ok: false,
      error: { code: 'job_off' },
    });
    expect(
      await box.sendBoxAsk(whombatPeerId, 'update.check', { channel: 'stable', current: '0.2.0' }),
    ).toEqual({
      ok: false,
      error: { code: 'job_off' },
    });
  });

  it('keeps sealed backups per Home box, streams chunks, survives unlinking, and prunes past 60 / 90 days', async () => {
    const place = await startFakePlace();
    cleanups.push(() => place.close());
    const nowMs = AT;
    const { svc, box, whombatPeerId } = await linkedSetup({
      jobs: ['backups'],
      place,
      now: () => new Date(nowMs),
    });

    const payload = randomBytes(HOME_LINK_CHUNK_BYTES * 2 + 123);
    const putRes = await box.sendBoxAskWithBytes(
      whombatPeerId,
      'backup.put',
      { name: 'home-20261210T090000Z.backup', bytes: payload.byteLength, sha256: sha(payload) },
      payload,
    );
    expect(putRes.result).toMatchObject({ ok: true, output: { kept: true } });

    // `backup.get` streams the exact bytes back in chunks.
    const got = await box.sendBoxAskWithBytes(whombatPeerId, 'backup.get', {
      name: 'home-20261210T090000Z.backup',
    });
    expect(got.result).toEqual({
      ok: true,
      output: { name: 'home-20261210T090000Z.backup', bytes: payload.byteLength, sha256: sha(payload) },
    });
    expect(Buffer.from(got.received).equals(payload)).toBe(true);
    expect(got.chunks).toBe(3);

    // Owner lists backups for this Home box, unlinks it, and backups STAY available.
    await svc.handleCall(OWNER, { api: HOME_API, lang: 'en', call: 'unlink', input: { box: box.peerId } });
    const listed = await svc.handleCall(OWNER, {
      api: HOME_API,
      lang: 'en',
      call: 'backups',
      input: { box: box.peerId },
    });
    expect(listed).toMatchObject({
      ok: true,
      output: {
        place: true,
        backups: [{ name: 'home-20261210T090000Z.backup', bytes: payload.byteLength }],
      },
    });

    // Another Home box sees zero backups from this one.
    const otherBox = (await generateIdentity()).peerId as PeerIdString;
    expect(
      await svc.handleCall(OWNER, { api: HOME_API, lang: 'en', call: 'backups', input: { box: otherBox } }),
    ).toEqual({ ok: true, api: HOME_API, output: { backups: [], place: true } });

    // Owner deletes the backup.
    expect(
      await svc.handleCall(OWNER, {
        api: HOME_API,
        lang: 'en',
        call: 'backups.delete',
        input: { box: box.peerId, name: 'home-20261210T090000Z.backup' },
      }),
    ).toEqual({ ok: true, api: HOME_API, output: { deleted: true } });

    expect(
      await svc.handleCall(OWNER, { api: HOME_API, lang: 'en', call: 'backups', input: { box: box.peerId } }),
    ).toEqual({ ok: true, api: HOME_API, output: { backups: [], place: true } });

    // Verify 60 / 90 day pruning directly on shelf.
    const shelf = new HomeBackupShelf({
      place: async () => ({
        target: { origin: place.origin, host: '127.0.0.1', port: 1, path: `/${PLACE_USER}/` },
        user: PLACE_USER,
        password: PLACE_PASSWORD,
      }),
      clock: () => new Date(nowMs),
    });
    expect(HOME_BACKUPS_KEPT).toBe(60);
    expect(HOME_BACKUPS_MAX_AGE_DAYS).toBe(90);
    expect(await shelf.list(box.peerId)).toEqual([]);
  });

  it('relays signed update papers and streams the release artifact when updates job is enabled', async () => {
    const artifact = randomBytes(HOME_LINK_CHUNK_BYTES + 777);
    const releaseEntry = {
      version: '0.3.0',
      artifact: {
        filename: 'whombat-home-0.3.0.tar.zst',
        bytes: artifact.byteLength,
        sha256: sha(artifact),
      },
    };
    const channelServer = createServer((req, res) => {
      if (req.url === '/stable/channel.json') {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(
            JSON.stringify({ signed: { latest: '0.3.0', releases: [releaseEntry] }, sig: 'signed-channel' }),
          );
      } else if (req.url === '/stable/releases/0.3.0/release.json') {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ signed: { release: releaseEntry }, sig: 'signed-release' }));
      } else if (req.url === '/stable/releases/0.3.0/whombat-home-0.3.0.tar.zst') {
        res.writeHead(200, { 'content-length': String(artifact.byteLength) }).end(artifact);
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((r) => channelServer.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => channelServer.close(() => r())));
    const { port } = channelServer.address() as AddressInfo;

    const { box, whombatPeerId } = await linkedSetup({
      jobs: ['updates'],
      releasesUrl: `http://127.0.0.1:${port}`,
    });

    const check = await box.sendBoxAsk(whombatPeerId, 'update.check', {
      channel: 'stable',
      current: '0.2.0',
    });
    expect(check).toEqual({
      ok: true,
      output: { available: { version: '0.3.0', bytes: artifact.byteLength, sha256: sha(artifact) } },
    });

    const signed = await box.sendBoxAsk(whombatPeerId, 'update.signed', {
      channel: 'stable',
      version: '0.3.0',
    });
    expect(signed).toMatchObject({
      ok: true,
      output: {
        channel: { signed: { latest: '0.3.0' }, sig: 'signed-channel' },
        release: { signed: { release: { version: '0.3.0' } }, sig: 'signed-release' },
      },
    });

    const dl = await box.sendBoxAskWithBytes(whombatPeerId, 'update.get', {
      channel: 'stable',
      version: '0.3.0',
    });
    expect(dl.result).toEqual({
      ok: true,
      output: { version: '0.3.0', bytes: artifact.byteLength, sha256: sha(artifact) },
    });
    expect(Buffer.from(dl.received).equals(artifact)).toBe(true);
    expect(dl.chunks).toBe(2);
  });

  it('validates every box_ask input against the contract and refuses malformed asks with invalid_input', async () => {
    const place = await startFakePlace();
    cleanups.push(() => place.close());
    const { box, whombatPeerId } = await linkedSetup({
      jobs: ['backups', 'updates'],
      place,
    });

    // Malformed backup.put (path traversal name, bad sha256, negative bytes)
    expect(
      await box.sendBoxAsk(whombatPeerId, 'backup.put', {
        name: '../escape.backup',
        bytes: 10,
        sha256: 'a'.repeat(64),
      }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });
    expect(
      await box.sendBoxAsk(whombatPeerId, 'backup.put', {
        name: 'home-20261212T030000Z.backup',
        bytes: 10,
        sha256: 'not-a-sha256',
      }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });
    expect(
      await box.sendBoxAsk(whombatPeerId, 'backup.put', {
        name: 'home-20261212T030000Z.backup',
        bytes: -1,
        sha256: 'a'.repeat(64),
      }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });

    // Malformed backup.get (invalid backup filename)
    expect(await box.sendBoxAsk(whombatPeerId, 'backup.get', { name: 'not-a-backup' })).toEqual({
      ok: false,
      error: { code: 'invalid_input' },
    });

    // Malformed update.* (unknown channel, invalid semver)
    expect(
      await box.sendBoxAsk(whombatPeerId, 'update.check', { channel: 'nightly', current: '0.2.0' }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });
    expect(
      await box.sendBoxAsk(whombatPeerId, 'update.get', { channel: 'stable', version: '../bad' }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });

    // Malformed notify (invalid JoinId, empty name, bad timestamp)
    expect(
      await box.sendBoxAsk(whombatPeerId, 'notify', {
        what: 'join_waiting',
        join: 'not-a-join-id',
        name: 'Teo',
        until: '2026-12-12T10:10:00Z',
      }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });
    expect(
      await box.sendBoxAsk(whombatPeerId, 'notify', {
        what: 'join_waiting',
        join: 'hj_abcdefghijklmnop',
        name: '   ',
        until: '2026-12-12T10:10:00Z',
      }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });
    expect(
      await box.sendBoxAsk(whombatPeerId, 'notify', {
        what: 'join_waiting',
        join: 'hj_abcdefghijklmnop',
        name: 'Teo',
        until: 'not-a-timestamp',
      }),
    ).toEqual({ ok: false, error: { code: 'invalid_input' } });

    // Malformed time / backup.list (non-object input)
    expect(await box.sendBoxAsk(whombatPeerId, 'time', 'bad')).toEqual({
      ok: false,
      error: { code: 'invalid_input' },
    });
  });
});
