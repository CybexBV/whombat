/**
 * The Link Gateway connection against a stand-in of the box's USB phone service: pairing, the lease the server keeps,
 * the page's actions and backup settings, and removal. It needs Postgres for what these change: the connection's row
 * and sealed code, the one-phone rule, and the changes the commit pipeline records.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AnyEndpoint, api, buildPath, thingId } from '@whombat/core';
import { and, asc, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accounts, catalogConnections, changes, principals } from '../db/schema/index';
import { listChanges } from '../home/changes';
import { configuredBoxLocale, notifyLocaleChanged } from '../i18n/locale';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { runThingAction } from '../things/actions';
import { linkGatewayFor } from './service';
import { type FakeLinkGateway, startFakeLinkGateway } from './testing';

const SOCKET = join(mkdtempSync(join(tmpdir(), 'lgw-')), 'c.sock');
const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_LINK_GATEWAY_SOCKET: SOCKET } });

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

/** The code the Pixel shows, as the owner types it, and in its normal form. */
const TYPED = '3F9A 0C47 B2E8 1D65 A4C3 9E07 D1F2 B856';
const CODE = '3f9a0c47b2e81d65a4c39e07d1f2b856';
const OTHER = '0123456789abcdef0123456789abcdef';

let fake: FakeLinkGateway;
let mara = '';
let id = '';

async function rest(ep: AnyEndpoint, params: Record<string, string>, body?: unknown) {
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', ...params })}`,
    headers: { cookie: mara },
    ...(body === undefined ? {} : { payload: body as object }),
  });
  let parsed: Json = {};
  try {
    parsed = res.json();
  } catch {
    parsed = {};
  }
  return { status: res.statusCode, body: parsed };
}

const connect = (secret: string) => rest(api.connections.create, {}, { catalogId: 'link_gateway', secret });
const ops = () => fake.calls.map((c) => c.op);

async function press(action: string, input: { target?: string; value?: string | number | boolean } = {}) {
  const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  if (!person) throw new Error('no Mara');
  const viewer = { accountId: person.accountId as string, burrowId: t.burrowId, principal: person };
  return runThingAction(t.services, viewer, thingId('connection', id), { action, ...input });
}

beforeAll(async () => {
  fake = await startFakeLinkGateway(SOCKET);
  fake.pixelCode = CODE;
  mara = (await sessionFor(t.services, IDS.mara)).cookie;
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.calls.length = 0;
});

describe('a Link Gateway Pixel on USB', () => {
  it('doesn’t pair with a code the Pixel doesn’t show, and leaves no lease behind', async () => {
    const res = await connect(OTHER);
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).not.toContain(OTHER);
    expect(ops()).toEqual(['provision', 'forget']);
    expect(fake.lease).toBeNull();
    expect(await linkGatewayFor(t.services).rows()).toEqual([]);
  });

  it('pairs with the code as typed, keeps it sealed, and holds the lease', async () => {
    const res = await connect(TYPED);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    id = res.body.connection.id;
    expect(fake.lease).toBe(CODE);
    const [row] = await t.services.db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
    expect(row?.secretEnc).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(CODE);
  });

  it('takes one phone per Whombat', async () => {
    const res = await connect(CODE);
    expect(res.status).toBe(409);
    expect(ops()).toEqual([]);
    expect(fake.lease).toBe(CODE);
  });

  it('renews the lease, and makes it again after the service restarted', async () => {
    const gateway = linkGatewayFor(t.services);
    expect(await gateway.keep()).toBe('renewed');
    fake.lease = null;
    expect(await gateway.keep()).toBe('provisioned');
    expect(fake.lease).toBe(CODE);
    expect(ops()).toEqual(['renew', 'renew', 'provision']);
  });

  it('lets the assistant look, without the code in what it reads', async () => {
    const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.billing, {
      onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
    });
    const mcp = await mcpClient(t.baseUrl, d.token);
    try {
      const res = await mcp.client.callTool({
        name: 'connection_call',
        arguments: { connection: 'link-gateway', tool: 'link_gateway_status', arguments: {} },
      });
      const out = JSON.stringify(res.structuredContent ?? res.content);
      expect(out).toContain('Pixel 9 Pro XL');
      expect(out).not.toContain(CODE);
    } finally {
      await mcp.close();
    }
  });

  it('asks before Dusty can reboot the Pixel or spend mobile data', async () => {
    const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.billing, {
      onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
    });
    const mcp = await mcpClient(t.baseUrl, d.token);
    try {
      for (const [tool, args] of [
        ['link_gateway_reboot', {}],
        ['link_gateway_backup', { enabled: true, budget_mb: 1024 }],
      ] as const) {
        const res = await mcp.client.callTool({
          name: 'connection_call',
          arguments: { connection: 'link-gateway', tool, arguments: args },
        });
        expect(res.structuredContent).toMatchObject({ status: 'pending_approval' });
        expect(JSON.stringify(res)).not.toContain(CODE);
      }
      expect(ops()).not.toContain('settings');
      expect(ops()).not.toContain('action');
    } finally {
      await mcp.close();
    }
  });

  it('runs a fixed action from the page, and records nothing the Pixel refused', async () => {
    const done = await press('gateway_restart');
    expect(done.message).toBeTruthy();
    expect(fake.calls.at(-1)).toMatchObject({
      op: 'action',
      body: { action: { action: 'gateway_restart' } },
    });
    fake.outcome = 'busy_call';
    await expect(press('phone_reboot')).rejects.toMatchObject({ code: 'conflict' });
    fake.outcome = 'accepted';
    const recorded = await t.services.db
      .select({ kind: changes.kind })
      .from(changes)
      .where(and(eq(changes.subjectId, id), like(changes.kind, 'thing.%')));
    expect(recorded.map((r) => r.kind)).toEqual(['thing.gateway_restart']);
  });

  it('shows Dutch action feedback and history while keeping the recorded request in English', async () => {
    const [owner] = await t.services.db
      .select({ id: accounts.id })
      .from(accounts)
      .orderBy(asc(accounts.createdAt))
      .limit(1);
    const [viewer] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!owner || !viewer) throw new Error('missing test owner');
    const locale = await configuredBoxLocale(t.services);
    const previous = fake.failover;
    notifyLocaleChanged(t.services, owner.id, 'nl-NL');
    try {
      await expect(press('charge_limit', { target: 'limit', value: 83 })).rejects.toMatchObject({
        code: 'bad_request',
        message: expect.stringContaining('accuzorg'),
      });
      const done = await press('charge_limit', { target: 'limit', value: 85 });
      expect(done.message).toMatch(/De Pixel/);
      const enabled = await press('setting', { target: 'backup', value: true });
      const limit = await press('setting', { target: 'budget', value: 2048 });
      const repeated = await press('setting', { target: 'budget', value: 2048 });
      expect(repeated.message).toContain('maandlimiet');
      expect(repeated.message).toContain('2 GB');
      const history = await listChanges(t.services.db, viewer, {
        thing: thingId('connection', id),
        now: t.services.clock(),
      });
      const title = history.changes.find((change) => change.id === done.changeId)?.title;
      expect(title).toContain('opladen tot 85');
      const titleOf = (id: string | undefined) => history.changes.find((change) => change.id === id)?.title;
      expect(titleOf(enabled.changeId)).toMatch(/back-upinternet.*aan/i);
      expect(titleOf(limit.changeId)).toMatch(/maandlimiet.*geen limiet.*2 GB/i);
      if (!done.changeId) throw new Error('missing change');
      const [stored] = await t.services.db
        .select({ title: changes.title })
        .from(changes)
        .where(eq(changes.id, done.changeId));
      expect(stored?.title).toContain('Asked the Pixel');
    } finally {
      fake.failover = previous;
      notifyLocaleChanged(t.services, owner.id, locale);
    }
  });

  it('turns the backup on and sets its limit only through its settings, which can be put back', async () => {
    expect(fake.failover).toEqual({ enabled: false, budget_mb: null });
    const on = await press('setting', { target: 'backup', value: true });
    expect(on.undoable).toBe(true);
    await press('setting', { target: 'budget', value: 2048 });
    expect(fake.failover).toEqual({ enabled: true, budget_mb: 2048 });
    await expect(press('setting', { target: 'budget', value: 3333 })).rejects.toBeTruthy();
    expect(fake.failover).toEqual({ enabled: true, budget_mb: 2048 });
  });

  it('puts the old lease back when a new code doesn’t pair', async () => {
    const res = await rest(api.connections.setSecret, { connectionId: id }, { secret: OTHER });
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    expect(fake.lease).toBe(CODE);
    expect(ops()).toEqual(['provision', 'forget', 'provision']);
  });

  it('keeps the existing backup permission when rechecking the same code offline', async () => {
    fake.phone = 'unreachable';
    try {
      const res = await rest(api.connections.setSecret, { connectionId: id }, { secret: TYPED });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(ops()).not.toContain('forget');
      expect(fake.lease).toBe(CODE);
    } finally {
      fake.phone = 'ready';
    }
  });

  it('ends the pairing on the Pixel when it is removed, and says so when the Pixel didn’t answer', async () => {
    fake.unpair = 'unreachable';
    const res = await rest(api.connections.disconnect, { connectionId: id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.notice).toBeTruthy();
    expect(fake.calls.at(-1)).toMatchObject({ op: 'forget', body: { unpair: true } });
    expect(fake.lease).toBeNull();
    expect(await linkGatewayFor(t.services).keep()).toBe('none');
  });
});
