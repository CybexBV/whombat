/**
 * Home Assistant's folder over the owner's own SSH key, for Home's Bring in (docs/decisions/home.md HOM-275), through a
 * real sealed session: `ha.candidates` says the Whombat reads it (from Home API 2.19 only), the export `homeBox.haFiles`
 * streams a zip of only what Bring in opens, nobody but the owner may ask, and a server whose host key changed is never
 * signed in to. The SSH server is the in-process fake; its commands run in a real shell over a folder made here.
 *
 * Needs Postgres: the owner and member are enrolled principals, the Vault key and the connection's token are sealed.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AnyEndpoint, api, buildPath } from '@whombat/core';
import { HaCandidates, HOME_API } from '@whombat/home-api/v2';
import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { vaultEntries } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { type FakeSsh, fakeSsh } from '../vault/testing/ssh-fake';
import { readHaFolder } from './ha-folder';

const m = useManagedRuntime({ seed: true, env: { WHOMBAT_LOCAL_NETWORK: 'on' } });

const HA_ID = '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7';
const OWN_TOKEN = `ha_conn_admin_token_${'2'.repeat(40)}`;
const USER = '0123456789abcdef0123456789abcdef';
const storage = (key: string, data: unknown) => JSON.stringify({ version: 1, key, data });

/** A Home Assistant that answers its administrator's token and says where its folder is. */
async function startFakeHa(configDir: () => string) {
  const server: HttpServer = createHttpServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  wss.on('connection', (ws) => {
    let authed = false;
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.12.1' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.type === 'auth') {
        authed = msg.access_token === OWN_TOKEN;
        ws.send(
          JSON.stringify(authed ? { type: 'auth_ok', ha_version: '2026.12.1' } : { type: 'auth_invalid' }),
        );
        return;
      }
      if (!authed) return;
      const ok = (result: unknown) =>
        ws.send(JSON.stringify({ id: msg.id, type: 'result', success: true, result }));
      switch (msg.type) {
        case 'get_config':
          return ok({ version: '2026.12.1', uuid: HA_ID, config_dir: configDir() });
        case 'auth/current_user':
          return ok({ id: 'usr_admin', is_admin: true });
        case 'config_entries/get':
          return ok([]);
        case 'config/area_registry/list':
          return ok([{ area_id: 'living' }]);
        case 'config/device_registry/list':
          return ok([{ id: 'dev_1' }]);
        case 'get_states':
          return ok([{ entity_id: 'automation.gate' }]);
        default:
          return ws.send(
            JSON.stringify({
              id: msg.id,
              type: 'result',
              success: false,
              error: { code: 'unknown_command' },
            }),
          );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Answer = { t: string; output?: { ok: boolean; output?: unknown; error?: unknown }; code?: string };

describe('Home Assistant’s folder through the owner’s own SSH key', () => {
  let ha: Awaited<ReturnType<typeof startFakeHa>>;
  let fake: FakeSsh;
  let owner: TestSessionClient;
  let member: TestSessionClient;
  let connection: string;
  let elsewhere: string;
  let dir = '';
  let root = '';
  let cookie = '';
  let entryId = '';

  const ask = (client: TestSessionClient, input: unknown, minor = HOME_API.minor) =>
    client.request('homeBox.call', {
      api: { major: 2, minor },
      lang: 'en',
      call: 'ha.candidates',
      input,
    }) as unknown as Promise<Answer>;
  const call = async (ep: AnyEndpoint, params: Record<string, string>, body?: unknown) => {
    const res = await m.t.api.inject({
      method: ep.method,
      url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', ...params })}`,
      headers: { cookie },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown>, raw: res.body };
  };
  const read = async (client: TestSessionClient, conn: string) => {
    const s = await client.open({ kind: 'export', op: 'homeBox.haFiles', input: { connection: conn } });
    if (s.answer.t !== 'opened') return { answer: s.answer, files: null };
    const got = await client.readStream(s.stream);
    return { answer: s.answer, files: unzipSync(got.bytes) };
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'ha-folder-int-'));
    root = join(dir, 'homeassistant');
    const files: Record<string, string> = {
      'configuration.yaml':
        'automation: !include automations.yaml\nhttp: !include secrets.yaml\ncover: !include_dir_merge_list covers\n',
      'automations.yaml': '- alias: Gate at dusk\n',
      'secrets.yaml': 'password: hunter2\n',
      'covers/gate.yaml': '- platform: template\n',
      '.storage/core.config_entries': storage('core.config_entries', { entries: [] }),
      [`.storage/frontend.user_data_${USER}`]: storage('frontend.user_data', { core: {} }),
      '.storage/auth': storage('auth', { users: [] }),
      '.storage/core.uuid': storage('core.uuid', { uuid: HA_ID }),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), text);
    }
    ha = await startFakeHa(() => root);
    fake = await fakeSsh();
    // The server's login shell: our commands, run by `sh` in a folder of the test's own, with what came on stdin.
    fake.exec = (command, stdin) =>
      new Promise((resolve) => {
        const child = spawn('/bin/sh', ['-c', command], { cwd: dir, env: { PATH: '/usr/bin:/bin' } });
        const out: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => out.push(d));
        child.on('close', (code) => resolve({ stdout: Buffer.concat(out), code: code ?? 1 }));
        child.stdin.end(stdin);
      });
    m.runtime.trust.ways = () => TEST_WAYS;
    // Home Assistant answers by its name, its SSH server is saved by its address: both are 192.168.79.20.
    useVaultNetForTests(m.t.services, {
      resolve: async (host) => {
        if (host === 'ha.home.test') return [{ address: '192.168.79.20', family: 4 }];
        if (host === 'cabin.home.test') return [{ address: '192.168.79.30', family: 4 }];
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      },
      dialAddress: (a) => (a.startsWith('192.168.79.') ? '127.0.0.1' : a),
      deadlineMs: 3000,
    });
    owner = await m.client(await m.enroll(IDS.mara));
    const invite = (await owner.request('members.invite', { name: 'Teo', access: 'talk' })) as unknown as {
      output: { secret: string };
    };
    member = await m.client(testIdentity());
    await member.request('enroll.invite.accept', {
      secret: invite.output.secret,
      name: 'Teo',
      endpoint: { label: 'Teo browser', platform: 'web' },
    });
    connection = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Home Assistant',
      fields: { url: `http://ha.home.test:${ha.port}` },
      signIn: 'token',
      secret: OWN_TOKEN,
    });
    elsewhere = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Cabin',
      handle: 'cabin',
      fields: { url: 'http://cabin.home.test:8123' },
      signIn: 'token',
      secret: OWN_TOKEN,
    });

    // Mara's Vault: an SSH key, the server at Home Assistant's address, its host key trusted at the first check.
    cookie = (await sessionFor(m.t.services, IDS.mara)).cookie;
    const net = await call(
      api.vaultNetworks.add,
      {},
      { cidr: '192.168.79.0/24', ports: [fake.port], note: 'HA' },
    );
    expect(net.status, net.raw).toBe(201);
    const made = await call(
      api.vault.create,
      {},
      { name: 'Home server', kind: 'ssh', sshKey: { mode: 'generate' } },
    );
    expect(made.status, made.raw).toBe(201);
    const entry = made.body.entry as { id: string; auth: { publicKey: string } };
    entryId = entry.id;
    fake.authorized.add(entry.auth.publicKey);
    const added = await call(
      api.vault.addSshServer,
      { entryId: entry.id },
      { name: 'home-assistant', host: '192.168.79.20', port: fake.port, username: 'root' },
    );
    expect(added.status, added.raw).toBe(201);
    const checked = await call(api.vault.checkSshServer, {
      entryId: entry.id,
      serverId: String(added.body.serverId),
    });
    expect(checked.status, checked.raw).toBe(200);
    expect(checked.body.result).toMatchObject({ outcome: 'reached' });
  });

  afterAll(async () => {
    await ha?.close();
    await fake?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('says it reads that Home Assistant’s folder, and has no server for another', async () => {
    const listed = await ask(owner, {});
    expect(listed.output?.ok, JSON.stringify(listed)).toBe(true);
    const { candidates } = HaCandidates.parse(listed.output?.output);
    expect(candidates.find((c) => c.connection === connection)?.files).toMatchObject({
      state: 'ready',
      server: 'home-assistant',
    });
    expect(candidates.find((c) => c.connection === elsewhere)?.files).toBeNull();
  });

  it('says nothing of it to an app below Home API 2.19', async () => {
    const listed = await ask(owner, {}, 18);
    const { candidates } = HaCandidates.parse(listed.output?.output);
    for (const c of candidates) expect(c).not.toHaveProperty('files');
  });

  it('streams a zip of only what Bring in opens, and opens nothing else', async () => {
    const before = fake.commands.length;
    const got = await read(owner, connection);
    expect(got.answer).toMatchObject({
      t: 'opened',
      meta: { kind: 'export', contentType: 'application/zip' },
    });
    expect(Object.keys(got.files ?? {}).sort()).toEqual([
      '.storage/core.config_entries',
      `.storage/frontend.user_data_${USER}`,
      'automations.yaml',
      'configuration.yaml',
      'covers/gate.yaml',
    ]);
    const ran = fake.commands.slice(before).join('\n');
    expect(ran).not.toContain('secrets.yaml');
    expect(ran).not.toContain('.storage/auth');
    expect(fake.asked).toEqual([]);
  });

  it('answers nobody but the owner', async () => {
    const before = fake.connections;
    expect((await read(member, connection)).answer).toMatchObject({ t: 'error' });
    const listed = await ask(member, {});
    expect(listed.output).toMatchObject({ ok: false, error: { code: 'not_allowed', need: 'owner' } });
    expect(fake.connections).toBe(before);
  });

  it('refuses a connection that isn’t there, and a Home Assistant it has no server for', async () => {
    expect((await read(owner, 'con_nothere')).answer).toMatchObject({ t: 'error' });
    expect((await read(owner, elsewhere)).answer).toMatchObject({
      t: 'error',
      details: { code: 'ha_files', problem: 'no_server' },
    });
  });

  it('gives up once its time is up, all of it, and says it was too slow', async () => {
    const [row] = await m.t.services.db.select().from(vaultEntries).where(eq(vaultEntries.id, entryId));
    const shell = fake.exec;
    // The server answers its search for the folder, but a file's read hangs past the time.
    fake.exec = (command, stdin) =>
      stdin.includes('head -c')
        ? new Promise((resolve) => setTimeout(() => resolve({ stdout: Buffer.alloc(0), code: 1 }), 4_000))
        : (shell?.(command, stdin) ?? Promise.resolve(null));
    try {
      const started = Date.now();
      await expect(
        readHaFolder(
          m.t.services,
          { account: row?.ownerAccountId ?? '', burrowIds: [TEST_BURROW_ID] },
          `http://ha.home.test:${ha.port}`,
          { configDir: root, place: null },
          { readMs: 1_000 },
        ),
      ).rejects.toMatchObject({ problem: 'slow' });
      expect(Date.now() - started).toBeLessThan(3_500);
    } finally {
      fake.exec = shell;
    }
  });

  it('never signs in to a server that shows another host key', async () => {
    await fake.rotateHostKey();
    const before = fake.users.length;
    const { candidates } = HaCandidates.parse((await ask(owner, {})).output?.output);
    expect(candidates.find((c) => c.connection === connection)?.files).toMatchObject({
      state: 'cant_read',
      problem: 'host_key',
    });
    expect((await read(owner, connection)).answer).toMatchObject({
      t: 'error',
      details: { code: 'ha_files', problem: 'host_key' },
    });
    expect(fake.users.length).toBe(before);
  });
});
