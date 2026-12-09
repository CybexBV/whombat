/**
 * End-to-end integration tests for Home API 2.4 `ha.candidates` and `ha.handOver` over real encrypted Whombat
 * sessions (`ManagedRuntime`, Postgres, real custody-sealed `catalog_connections`, real `openHomeAssistant` WebSocket
 * client, real `FakeHomeBoxV2`, and a real HTTP/WebSocket fake Home Assistant server; docs/decisions/home.md
 * HOM-123, HOM-124, HOM-126).
 *
 * Needs Postgres: verifies real owner/member/admin-member session authorization, live testing and minting over
 * custody-sealed `token` and `ha_oauth` (including refresh) connections against admin and non-admin Home Assistants,
 * proves the minted key is returned once and stored nowhere (no DB row, receipt, link file or bus event), and proves
 * Whombat's own token is never copied.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HA_TOKEN_NAME_PREFIX,
  HaCandidates,
  HaHandOver,
  HOME_API,
  homeTunnelTopic,
  type PeerIdString,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import { generateIdentity } from '@whombat/secure-channel';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { catalogConnections, commandReceipts, principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { useVaultNetForTests } from '../vault/net';
import {
  type FakeHomeBoxV2Handle,
  joinTestHomeBoxOverPipe,
  startFakeHomeBoxV2,
  type TestSealedPipe,
} from './testing';

const linksDir = mkdtempSync(join(tmpdir(), 'wb-ha-handover-int-'));
let fakeBox: FakeHomeBoxV2Handle;

const m = useManagedRuntime({
  seed: true,
  env: { WHOMBAT_LOCAL_NETWORK: 'on' },
  homeBox: {
    linksDir,
    discover: async () => (fakeBox ? [fakeBox.discovered()] : []),
    link: {
      connectTimeoutMs: 1_000,
      handshakeTimeoutMs: 2_000,
      pingIntervalMs: 5_000,
      pongTimeoutMs: 2_000,
      reconnectBaseMs: 60,
      reconnectMaxMs: 150,
      addWaitMs: 3_000,
    },
  },
});

const HA_INSTANCE_ADMIN = '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7';
const HA_INSTANCE_NONADMIN = '11223344556677889900aabbccddeeff';
const ADMIN_CONN_TOKEN = `ha_conn_admin_token_${'1'.repeat(40)}`;
const NONADMIN_CONN_TOKEN = `ha_conn_nonadmin_token_${'2'.repeat(40)}`;
const OAUTH_EXPIRED_TOKEN = `ha_oauth_expired_${'3'.repeat(40)}`;
const OAUTH_REFRESH_TOKEN = `ha_oauth_refresh_${'4'.repeat(40)}`;
const OAUTH_FRESH_TOKEN = `ha_oauth_fresh_${'5'.repeat(40)}`;
const NO_KNX_TOKEN = `ha_conn_noknx_token_${'6'.repeat(40)}`;

interface FakeHaServer {
  port: number;
  minted: Array<{
    clientName: string;
    clientIcon: unknown;
    lifespan: unknown;
    token: string;
    byToken: string;
  }>;
  refreshRequests: number;
  close(): Promise<void>;
}

/**
 * Real HTTP + WebSocket fake Home Assistant handling admin (`token` and `ha_oauth` with refresh),
 * non-admin, and no-KNX tokens simultaneously on one local port.
 */
async function startFakeHaServer(): Promise<FakeHaServer> {
  const minted: FakeHaServer['minted'] = [];
  let refreshRequests = 0;
  let mintCounter = 0;
  const existingTokens: Array<{ type: string; client_name: string }> = [
    { type: 'long_lived_access_token', client_name: 'Whombat' },
  ];

  const validTokens = new Map<string, { admin: boolean; hasKnx: boolean; instanceId: string }>([
    [ADMIN_CONN_TOKEN, { admin: true, hasKnx: true, instanceId: HA_INSTANCE_ADMIN }],
    [OAUTH_FRESH_TOKEN, { admin: true, hasKnx: true, instanceId: HA_INSTANCE_ADMIN }],
    [NONADMIN_CONN_TOKEN, { admin: false, hasKnx: true, instanceId: HA_INSTANCE_NONADMIN }],
    [NO_KNX_TOKEN, { admin: true, hasKnx: false, instanceId: HA_INSTANCE_ADMIN }],
  ]);

  const server: HttpServer = createHttpServer((req, res) => {
    if (req.method === 'POST' && req.url === '/auth/token') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === OAUTH_REFRESH_TOKEN) {
          refreshRequests++;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ access_token: OAUTH_FRESH_TOKEN, expires_in: 1800, token_type: 'Bearer' }),
          );
          return;
        }
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_grant' }));
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/') {
      const auth = req.headers.authorization;
      const tok = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
      if (validTokens.has(tok) || minted.some((x) => x.token === tok)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'API running.' }));
        return;
      }
      res.writeHead(401, { 'content-type': 'text/plain' });
      res.end('401: Unauthorized');
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  wss.on('connection', (ws) => {
    let authedToken: string | null = null;
    let role: { admin: boolean; hasKnx: boolean; instanceId: string } | null = null;
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.12.1' }));

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.type === 'auth') {
        const tok = typeof msg.access_token === 'string' ? msg.access_token : '';
        const found = validTokens.get(tok);
        if (!found) {
          ws.send(JSON.stringify({ type: 'auth_invalid', message: 'Invalid access token' }));
          ws.close();
          return;
        }
        authedToken = tok;
        role = found;
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.12.1' }));
        return;
      }
      if (!role || !authedToken) return;
      const id = msg.id as number;
      const ok = (result: unknown) => ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
      const fail = (code: string, message = code) =>
        ws.send(JSON.stringify({ id, type: 'result', success: false, error: { code, message } }));

      switch (msg.type) {
        case 'get_config':
          return ok({ version: '2026.12.1', uuid: role.instanceId, location_name: 'Linden Lane' });
        case 'analytics':
          return fail('unknown_command');
        case 'auth/current_user':
          return ok({
            id: role.admin ? 'usr_admin' : 'usr_guest',
            is_admin: role.admin,
            is_owner: role.admin,
          });
        case 'config_entries/get':
          if (!role.admin) return fail('unauthorized', 'Unauthorized');
          return ok(
            role.hasKnx
              ? [
                  { entry_id: 'knx01', domain: 'knx', state: 'loaded' },
                  { entry_id: 'shelly01', domain: 'shelly', state: 'loaded' },
                ]
              : [{ entry_id: 'shelly01', domain: 'shelly', state: 'loaded' }],
          );
        case 'config/area_registry/list':
          return ok([
            { area_id: 'living', name: 'Living room' },
            { area_id: 'kitchen', name: 'Kitchen' },
          ]);
        case 'config/device_registry/list':
          return ok([{ id: 'dev_1' }, { id: 'dev_2' }, { id: 'dev_3' }, { id: 'dev_4' }]);
        case 'get_states':
          return ok([
            { entity_id: 'automation.blinds_sun', state: 'on' },
            { entity_id: 'automation.motion_hall', state: 'on' },
            { entity_id: 'scene.movie_night', state: 'scening' },
            { entity_id: 'light.kitchen', state: 'off' },
          ]);
        case 'auth/refresh_tokens':
          return ok([
            ...existingTokens,
            ...minted.map((m) => ({ type: 'long_lived_access_token', client_name: m.clientName })),
          ]);
        case 'auth/long_lived_access_token': {
          const clientName = String(msg.client_name ?? '');
          if (
            existingTokens.some((t) => t.client_name === clientName) ||
            minted.some((m) => m.clientName === clientName)
          ) {
            return fail('home_assistant_error', 'Name already exists');
          }
          const token = `eyJ_fresh_home_key_${++mintCounter}_${'k'.repeat(40)}`;
          minted.push({
            clientName,
            clientIcon: msg.client_icon,
            lifespan: msg.lifespan,
            token,
            byToken: authedToken,
          });
          return ok(token);
        }
        default:
          return fail('unknown_command');
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    minted,
    get refreshRequests() {
      return refreshRequests;
    },
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Ok = { t: 'result'; output: Record<string, unknown> };

async function openTestClientTunnelPipe(
  client: TestSessionClient,
  to: { to: 'letters'; box: string } | { to: 'home_box'; box: PeerIdString },
): Promise<{ pipe: TestSealedPipe; tunnel: TunnelId }> {
  const res = (await client.request('homeBox.call', {
    api: HOME_API,
    lang: 'en',
    call: 'tunnel.open',
    input: to,
  })) as unknown as Ok;
  expect(res).toMatchObject({ t: 'result', output: { ok: true } });
  const tunnel = (res.output.output as { tunnel: TunnelId }).tunnel;
  const topic = homeTunnelTopic(tunnel);
  const subId = `tun_${tunnel.slice(3, 11)}`;

  let closed = false;
  let nextSendSeq = 0;
  const dataListeners = new Set<(b: Uint8Array) => void>();
  const closeListeners = new Set<(why: TunnelClosedWhy) => void>();
  const early: Uint8Array[] = [];

  client.send({ t: 'subscribe', sub: subId, topics: [topic] });
  const ack = (await client.waitFor((x) => x.t === 'subscribed' && x.sub === subId)) as {
    t: 'subscribed';
    denied: Array<{ topic: string; reason: string }>;
  };
  expect(ack.denied).toEqual([]);

  let cursor = 0;
  const pump = setInterval(() => {
    while (cursor < client.received.length) {
      const msg = client.received[cursor++] as {
        t?: string;
        topic?: string;
        event?: { type?: string; message?: { kind?: string; data?: string; why?: TunnelClosedWhy } };
      };
      if (msg.t !== 'event' || msg.topic !== topic || msg.event?.type !== 'homeBox.message') continue;
      const body = msg.event.message;
      if (body?.kind === 'sealed' && typeof body.data === 'string') {
        const bytes = new Uint8Array(Buffer.from(body.data, 'base64'));
        if (dataListeners.size === 0) early.push(bytes);
        else for (const l of dataListeners) l(bytes);
      } else if (body?.kind === 'sealed_closed') {
        if (!closed) {
          closed = true;
          clearInterval(pump);
          for (const l of closeListeners) l(body.why ?? 'closed');
        }
      }
    }
  }, 5);
  pump.unref?.();

  const pipe: TestSealedPipe = {
    async send(bytes) {
      if (closed) throw new Error('Pipe closed');
      const seq = nextSendSeq++;
      const data = Buffer.from(bytes).toString('base64');
      const sent = (await client.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'tunnel.send',
        input: { tunnel, seq, data },
      })) as unknown as Ok;
      expect(sent).toMatchObject({ t: 'result', output: { ok: true, output: { sent: true } } });
    },
    onData(listener) {
      dataListeners.add(listener);
      for (const chunk of early.splice(0)) listener(chunk);
      return () => dataListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(pump);
      client.send({ t: 'unsubscribe', sub: subId });
      await client
        .request('homeBox.call', {
          api: HOME_API,
          lang: 'en',
          call: 'tunnel.close',
          input: { tunnel },
        })
        .catch(() => {});
    },
  };
  return { pipe, tunnel };
}

describe('Home API 2.4 ha.candidates and ha.handOver integration', () => {
  let fakeHa: FakeHaServer;
  let owner: TestSessionClient;
  let member: TestSessionClient;
  let adminMember: TestSessionClient;

  let conAdminId: string;
  let conNonAdminId: string;
  let conOAuthId: string;
  let conNoKnxId: string;
  let conUnreachableId: string;
  let conRefusedId: string;

  beforeAll(async () => {
    fakeHa = await startFakeHaServer();
    fakeBox = await startFakeHomeBoxV2({ initialLetters: 'KXQMTR', name: 'Linden Lane' });
    m.runtime.trust.ways = () => TEST_WAYS;

    // Virtual home-network hostnames routed to the local fake Home Assistant port.
    const hostMap: Record<string, string> = {
      'ha-admin.home.test': '10.100.20.10',
      'ha-nonadmin.home.test': '10.100.20.11',
      'ha-oauth.home.test': '10.100.20.12',
      'ha-noknx.home.test': '10.100.20.13',
      'ha-refused.home.test': '10.100.20.14',
      'ha-offline.home.test': '10.100.20.99',
    };
    useVaultNetForTests(m.t.services, {
      resolve: async (host) => {
        const ip = hostMap[host];
        if (!ip) throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        return [{ address: ip, family: 4 }];
      },
      // Only .99 stays unroutable (closed port on loopback via port 1); the rest dial our fake HA.
      dialAddress: (address) => (address.startsWith('10.100.20.') ? '127.0.0.1' : address),
    });

    // Enroll owner, regular member, and admin member on this Whombat.
    const ownerId = await m.enroll(IDS.mara);
    owner = await m.client(ownerId);

    const inviteMember = (await owner.request('members.invite', {
      name: 'Teo',
      access: 'talk',
    })) as unknown as Ok;
    member = await m.client(testIdentity());
    await member.request('enroll.invite.accept', {
      secret: (inviteMember.output as { secret: string }).secret,
      name: 'Teo',
      endpoint: { label: 'Teo browser', platform: 'web' },
    });

    const inviteAdmin = (await owner.request('members.invite', {
      name: 'Ines',
      access: 'work',
      role: 'admin',
    })) as unknown as Ok;
    expect(inviteAdmin).toMatchObject({ t: 'result' });
    adminMember = await m.client(testIdentity());
    await adminMember.request('enroll.invite.accept', {
      secret: (inviteAdmin.output as { secret: string }).secret,
      name: 'Ines',
      endpoint: { label: 'Ines browser', platform: 'web' },
    });

    // Claim and link the Home box to this Whombat as owner.
    const appIdentity = await generateIdentity();
    const letters = await openTestClientTunnelPipe(owner, { to: 'letters', box: fakeBox.boxHandle });
    const joined = await joinTestHomeBoxOverPipe({
      pipe: letters.pipe,
      appIdentity,
      letters: 'KXQMTR',
      name: 'Mara',
      joiner: { kind: 'browser', device: 'Mara browser' },
      link: { key: m.appliance.peerId as PeerIdString, device: 'Home Whombat' },
    });
    expect(joined.ok).toBe(true);
    await letters.pipe.close();

    const added = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    })) as unknown as Ok;
    expect(added).toMatchObject({ t: 'result', output: { ok: true, output: { state: 'linked' } } });

    // Insert real custody-sealed Home Assistant connections into Postgres.
    const base = (host: string, port = fakeHa.port) => `http://${host}:${port}`;
    conAdminId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Linden Home Assistant',
      handle: 'homeassistant',
      fields: { url: base('ha-admin.home.test') },
      signIn: 'token',
      secret: ADMIN_CONN_TOKEN,
    });
    conNonAdminId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Guest Account HA',
      handle: 'homeassistant-guest',
      fields: { url: base('ha-nonadmin.home.test') },
      signIn: 'token',
      secret: NONADMIN_CONN_TOKEN,
    });
    conOAuthId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'OAuth HA',
      handle: 'homeassistant-oauth',
      fields: { url: base('ha-oauth.home.test') },
      signIn: 'ha_oauth',
      accessToken: OAUTH_EXPIRED_TOKEN,
      // Expired so openHomeAssistant must refresh via /auth/token before minting!
      accessExpiresAt: new Date(Date.now() - 60_000),
      refreshToken: OAUTH_REFRESH_TOKEN,
    });
    conNoKnxId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Cabin HA',
      handle: 'homeassistant-cabin',
      fields: { url: base('ha-noknx.home.test') },
      signIn: 'token',
      secret: NO_KNX_TOKEN,
    });
    conRefusedId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Revoked HA',
      handle: 'homeassistant-revoked',
      fields: { url: base('ha-refused.home.test') },
      signIn: 'token',
      secret: 'wrong_token_value_12345678',
    });
    conUnreachableId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Offline HA',
      handle: 'homeassistant-offline',
      fields: { url: base('ha-offline.home.test', 1) },
      signIn: 'token',
      secret: ADMIN_CONN_TOKEN,
    });
  });

  afterAll(async () => {
    await m.runtime.homeBox.close();
    await fakeBox?.close();
    await fakeHa?.close();
    rmSync(linksDir, { recursive: true, force: true });
  });

  it('lists all Home Assistant connections with live admin, non-admin, oauth, no_knx, refused and unreachable states', async () => {
    const res = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'ha.candidates',
      input: {},
    })) as unknown as Ok;
    expect(res).toMatchObject({ t: 'result', output: { ok: true } });
    const parsed = HaCandidates.parse(res.output.output);
    const byId = new Map(parsed.candidates.map((c) => [c.connection, c]));

    expect(byId.get(conAdminId)).toMatchObject({
      name: 'Linden Home Assistant',
      url: `http://ha-admin.home.test:${fakeHa.port}`,
      ha: HA_INSTANCE_ADMIN,
      version: '2026.12.1',
      test: { state: 'works', found: { devices: 4, rooms: 2, automations: 2, scenes: 1 } },
    });
    expect(byId.get(conOAuthId)).toMatchObject({
      name: 'OAuth HA',
      url: `http://ha-oauth.home.test:${fakeHa.port}`,
      ha: HA_INSTANCE_ADMIN,
      version: '2026.12.1',
      test: { state: 'works', found: { devices: 4, rooms: 2, automations: 2, scenes: 1 } },
    });
    expect(fakeHa.refreshRequests).toBeGreaterThanOrEqual(1);

    expect(byId.get(conNonAdminId)).toMatchObject({
      name: 'Guest Account HA',
      ha: HA_INSTANCE_NONADMIN,
      version: '2026.12.1',
      test: { state: 'cant_use', problem: 'not_admin' },
    });
    expect(byId.get(conNoKnxId)).toMatchObject({
      name: 'Cabin HA',
      test: { state: 'cant_use', problem: 'no_knx' },
    });
    expect(byId.get(conRefusedId)).toMatchObject({
      name: 'Revoked HA',
      test: { state: 'cant_use', problem: 'refused' },
    });
    expect(byId.get(conUnreachableId)).toMatchObject({
      name: 'Offline HA',
      test: { state: 'cant_use', problem: 'unreachable' },
    });
  });

  it('mints a fresh key once over token and ha_oauth, refuses non-admin, and stores nothing anywhere', async () => {
    const busFrames: unknown[] = [];
    const offBus = m.t.services.bus.onFrame((f) => busFrames.push(f));
    const receiptsBefore = await m.t.services.db.select().from(commandReceipts);

    try {
      // 1. Non-admin connection is refused without minting any token.
      const mintCountBefore = fakeHa.minted.length;
      const nonAdminRes = (await owner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'ha.handOver',
        input: { connection: conNonAdminId, box: fakeBox.peerId },
      })) as unknown as Ok;
      expect(nonAdminRes.output).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'home_assistant', problem: 'not_admin' },
      });
      expect(fakeHa.minted.length).toBe(mintCountBefore);

      // 2. Admin token connection mints a fresh key named after the home and returns it once.
      const first = (await owner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'ha.handOver',
        input: { connection: conAdminId, box: fakeBox.peerId },
      })) as unknown as Ok;
      expect(first).toMatchObject({ t: 'result', output: { ok: true } });
      const firstOut = HaHandOver.parse(first.output.output);
      expect(firstOut.tokenName).toBe(`${HA_TOKEN_NAME_PREFIX}Linden Lane`);
      expect(firstOut.ha).toBe(HA_INSTANCE_ADMIN);
      expect(firstOut.connection.url).toBe(`http://ha-admin.home.test:${fakeHa.port}`);
      // Fresh key — never Whombat's own token!
      expect(firstOut.connection.token).not.toBe(ADMIN_CONN_TOKEN);
      expect(fakeHa.minted.at(-1)?.token).toBe(firstOut.connection.token);

      // Verify the minted key actually authenticates against the fake Home Assistant.
      const checkRes = await fetch(`http://127.0.0.1:${fakeHa.port}/api/`, {
        headers: { Authorization: `Bearer ${firstOut.connection.token}` },
      });
      expect(checkRes.status).toBe(200);

      // 3. Second call (via ha_oauth) mints a brand-new key (suffixed ` 2`), proving the first key was returned once and not cached/replayed.
      const second = (await owner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'ha.handOver',
        input: { connection: conOAuthId, box: fakeBox.peerId },
      })) as unknown as Ok;
      expect(second).toMatchObject({ t: 'result', output: { ok: true } });
      const secondOut = HaHandOver.parse(second.output.output);
      expect(secondOut.tokenName).toBe(`${HA_TOKEN_NAME_PREFIX}Linden Lane 2`);
      expect(secondOut.connection.token).not.toBe(firstOut.connection.token);
      expect(secondOut.connection.token).not.toBe(OAUTH_FRESH_TOKEN);
      expect(secondOut.connection.token).not.toBe(OAUTH_REFRESH_TOKEN);

      // 4. Prove NOTHING of either minted token was stored in Postgres receipts, catalog_connections, link files, or bus events.
      const receiptsAfter = await m.t.services.db.select().from(commandReceipts);
      expect(receiptsAfter.length).toBe(receiptsBefore.length);
      const receiptsDump = JSON.stringify(receiptsAfter);
      expect(receiptsDump).not.toContain(firstOut.connection.token);
      expect(receiptsDump).not.toContain(secondOut.connection.token);

      const connRows = await m.t.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.burrowId, TEST_BURROW_ID));
      const connDump = JSON.stringify(connRows);
      expect(connDump).not.toContain(firstOut.connection.token);
      expect(connDump).not.toContain(secondOut.connection.token);

      for (const file of readdirSync(linksDir)) {
        const content = readFileSync(join(linksDir, file), 'utf8');
        expect(content).not.toContain(firstOut.connection.token);
        expect(content).not.toContain(secondOut.connection.token);
      }

      const busDump = JSON.stringify(busFrames);
      expect(busDump).not.toContain(firstOut.connection.token);
      expect(busDump).not.toContain(secondOut.connection.token);
    } finally {
      offBus();
    }
  });

  it('refuses Whombat members and Whombat admin members (non-owners) on both ha.candidates and ha.handOver', async () => {
    const mintCountBefore = fakeHa.minted.length;
    for (const nonOwner of [member, adminMember]) {
      const cand = (await nonOwner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'ha.candidates',
        input: {},
      })) as unknown as Ok;
      expect(cand.output).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'not_allowed', need: 'owner' },
      });

      const hand = (await nonOwner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'ha.handOver',
        input: { connection: conAdminId, box: fakeBox.peerId },
      })) as unknown as Ok;
      expect(hand.output).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'not_allowed', need: 'owner' },
      });
    }
    expect(fakeHa.minted.length).toBe(mintCountBefore);

    // Ensure the non-owner principals are real enrolled members in Postgres.
    const people = await m.t.services.db.select().from(principals);
    expect(people.filter((p) => p.memberAccess !== null).length).toBeGreaterThanOrEqual(2);
  });
});
