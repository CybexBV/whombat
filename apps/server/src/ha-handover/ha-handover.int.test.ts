/**
 * The move from Home Assistant through the person's own Whombat, over a real sealed session (docs/decisions/home.md):
 * the owner's app asks for the Home Assistants the Whombat reaches and has it make a token for a Home box it isn't
 * linked to; nobody else may ask, and the Whombat's other Home calls stay gone.
 *
 * Needs Postgres: the session's owner and member come from real enrolled principals, the connection's token is
 * custody-sealed in `catalog_connections`, and the minted token must be in no receipt or connection row afterwards.
 */
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HA_TOKEN_NAME_PREFIX, HaCandidates, HaHandOver, HOME_API } from '@whombat/home-api/v2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { catalogConnections, commandReceipts } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { useVaultNetForTests } from '../vault/net';

const m = useManagedRuntime({ seed: true, env: { WHOMBAT_LOCAL_NETWORK: 'on' } });

const HA_ID = '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7';
const OWN_TOKEN = `ha_conn_admin_token_${'1'.repeat(40)}`;
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

/** A Home Assistant on the home network that answers its administrator's token and mints new ones. */
async function startFakeHa() {
  const minted: string[] = [];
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
          return ok({ version: '2026.12.1', uuid: HA_ID });
        case 'auth/current_user':
          return ok({ id: 'usr_admin', is_admin: true });
        case 'config_entries/get':
          return ok([{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }]);
        case 'config/area_registry/list':
          return ok([{ area_id: 'living' }, { area_id: 'kitchen' }]);
        case 'config/device_registry/list':
          return ok([{ id: 'dev_1' }, { id: 'dev_2' }]);
        case 'get_states':
          return ok([{ entity_id: 'automation.blinds_sun' }, { entity_id: 'scene.movie_night' }]);
        case 'auth/refresh_tokens':
          return ok([{ type: 'long_lived_access_token', client_name: 'Whombat' }]);
        case 'auth/long_lived_access_token': {
          const token = `eyJ_fresh_home_key_${minted.length + 1}_${'k'.repeat(40)}`;
          minted.push(token);
          return ok(token);
        }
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
    minted,
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Answer = { t: string; output?: { ok: boolean; output?: unknown; error?: unknown }; code?: string };

describe('the move from Home Assistant through the person’s own Whombat', () => {
  let ha: Awaited<ReturnType<typeof startFakeHa>>;
  let owner: TestSessionClient;
  let member: TestSessionClient;
  let connection: string;
  const ask = (client: TestSessionClient, call: string, input: unknown) =>
    client.request('homeBox.call', { api: HOME_API, lang: 'en', call, input }) as unknown as Promise<Answer>;

  beforeAll(async () => {
    ha = await startFakeHa();
    m.runtime.trust.ways = () => TEST_WAYS;
    useVaultNetForTests(m.t.services, {
      resolve: async () => [{ address: '10.100.20.10', family: 4 }],
      dialAddress: () => '127.0.0.1',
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
      label: 'Linden Home Assistant',
      fields: { url: `http://ha.home.test:${ha.port}` },
      signIn: 'token',
      secret: OWN_TOKEN,
    });
  });

  afterAll(async () => {
    await ha?.close();
  });

  it('lists its Home Assistant and makes a token named after a home it isn’t linked to, kept nowhere', async () => {
    const listed = await ask(owner, 'ha.candidates', {});
    expect(listed.output?.ok).toBe(true);
    expect(HaCandidates.parse(listed.output?.output).candidates).toEqual([
      expect.objectContaining({ connection, ha: HA_ID, test: expect.objectContaining({ state: 'works' }) }),
    ]);

    const receiptsBefore = (await m.t.services.db.select().from(commandReceipts)).length;
    const handed = await ask(owner, 'ha.handOver', { connection, box: BOX, home: 'Linden Lane' });
    const out = HaHandOver.parse(handed.output?.output);
    expect(out.tokenName).toBe(`${HA_TOKEN_NAME_PREFIX}Linden Lane`);
    expect(out.connection.token).toBe(ha.minted.at(-1));
    expect(out.connection.token).not.toBe(OWN_TOKEN);

    const receipts = await m.t.services.db.select().from(commandReceipts);
    expect(receipts.length).toBe(receiptsBefore);
    const rows = await m.t.services.db.select().from(catalogConnections);
    expect(JSON.stringify([receipts, rows])).not.toContain(out.connection.token);
  });

  it('answers nobody but the owner, and none of the Home calls Whombat no longer has', async () => {
    const minted = ha.minted.length;
    for (const call of ['ha.candidates', 'ha.handOver'])
      expect(
        (await ask(member, call, call === 'ha.handOver' ? { connection, box: BOX } : {})).output,
      ).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'not_allowed', need: 'owner' },
      });
    expect(ha.minted.length).toBe(minted);
    expect(await ask(owner, 'boxes', {})).toMatchObject({ t: 'error', code: 'not_implemented' });
  });
});
