/**
 * The Link Gateway connection against a stand-in of the box's USB phone service: pairing, the lease the server keeps,
 * the page's actions and backup settings, and removal. It needs Postgres for what these change: the connection's row
 * and sealed code, the one-phone rule, and the changes the commit pipeline records.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AnyEndpoint,
  api,
  buildPath,
  LINK_GATEWAY_ADB_ACTIONS,
  LINK_GATEWAY_MANAGEMENT_ACTIONS,
  type LinkGatewayAdb,
  thingId,
} from '@whombat/core';
import { and, asc, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signingOnlyAs } from '../connections/bound-targets';
import { ConnectionChangedError, callTarget } from '../connections/call-target';
import { accounts, catalogConnections, changes, principals } from '../db/schema/index';
import { listChanges } from '../home/changes';
import { checkConnectionHealth } from '../home/health';
import { configuredBoxLocale, notifyLocaleChanged } from '../i18n/locale';
import { forAssistant } from '../managed/acting-assistant';
import { rootAnswer } from '../managed/root-socket';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { askThingAction, runThingAction } from '../things/actions';
import { readPoints } from '../things/points';
import { linkGatewayLink } from './adapter';
import { linkGatewayFor } from './service';
import { exampleStatus, type FakeLinkGateway, startFakeLinkGateway } from './testing';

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
  fake.raw = {};
  fake.adb = null;
  fake.phone = 'ready';
});

describe('a Link Gateway Pixel on USB', () => {
  const usbConnect = () => rest(api.connections.create, {}, { catalogId: 'link_gateway', signIn: 'none' });
  const help = (method: string, body: unknown = {}) =>
    rootAnswer(t.services, method, '/link-gateway/pair', body, () => null);

  it('needs a phone grant and a valid reply to the current one-time key', async () => {
    fake.phone = 'not_enabled';
    const wait = await usbConnect();
    expect(wait.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(wait.body)).toContain('Pair over USB');
    fake.phone = 'ready';
    fake.raw.pair = { status: 200, body: JSON.stringify({ wrapped: Buffer.alloc(256).toString('base64') }) };
    const bad = await usbConnect();
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(bad.body)).not.toContain('wrapped');
    expect(ops()).toEqual(['pair', 'pair']);
    expect(fake.calls[0]?.body.public_key).not.toEqual(fake.calls[1]?.body.public_key);
    expect(fake.lease).toBeNull();
    expect((await help('GET')).body).toEqual({ paired: false });
  });

  it('requires an authenticated status after an encrypted handoff', async () => {
    fake.phone = 'unreachable';
    const res = await usbConnect();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(ops()).toEqual(['pair', 'provision', 'forget']);
    expect(fake.lease).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain(CODE);
    expect(await linkGatewayFor(t.services).rows()).toEqual([]);
  });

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

  it('records an observed USB interruption even on a failed health check, and no loss without a reading', async () => {
    const [row] = await t.services.db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
    if (!row) throw new Error('Missing paired phone');
    const now = t.services.clock();
    const before = new Date(now.getTime() - 300000);
    const status = exampleStatus();
    fake.raw.status = {
      status: 200,
      body: JSON.stringify({ ...status, usb: { state: 'absent' }, phone: { state: 'unreachable' } }),
    };
    await checkConnectionHealth(t.services, row, before);
    fake.raw.status = { status: 503, body: JSON.stringify({ error: 'unavailable' }) };
    await checkConnectionHealth(t.services, row, now);
    const points = await readPoints(t.services.db, row.id, ['usb_ready_pct', 'battery_pct'], now);
    expect(points.get('usb_ready_pct')).toEqual([{ at: before, value: 0 }]);
    expect(points.get('battery_pct')).toEqual([{ at: before, value: null }]);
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

  it('keeps the code and USB diagnostics out of what the assistant reads', async () => {
    fake.adb = { enabled: true, state: 'unauthorized', session: 'closed', remaining_s: 0 };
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
      expect(out).not.toContain('unauthorized');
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

  const off: LinkGatewayAdb = { enabled: false, state: 'off', session: 'closed', remaining_s: 0 };
  const checked: LinkGatewayAdb = {
    ...off,
    enabled: true,
    state: 'ready',
    version: '0.20.1',
    running: false,
    idle: true,
  };

  it('lets only the owner press ADB buttons, even with an approval bound to the right phone', async () => {
    const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!person?.accountId) throw new Error('no owner');
    const thing = thingId('connection', id);
    const viewer = { accountId: person.accountId, burrowId: t.burrowId, principal: person };
    fake.adb = checked;
    for (const op of [...LINK_GATEWAY_ADB_ACTIONS, ...LINK_GATEWAY_MANAGEMENT_ACTIONS]) {
      const action = `adb_${op}`;
      const ask = await askThingAction(t.services, t.burrowId, 'things.action', {
        params: { thing },
        body: { action },
      });
      expect(ask.said?.refused).toBeTruthy();
      await expect(
        signingOnlyAs(ask.targets, () => forAssistant(IDS.dusty, () => press(action))),
      ).rejects.toMatchObject({ code: 'not_allowed' });
      for (const memberRole of ['member', 'admin'] as const) {
        const principal = { ...person, memberRole, memberAccess: 'work' as const };
        await expect(
          runThingAction(t.services, { ...viewer, principal }, thing, { action }),
        ).rejects.toMatchObject({ code: 'not_allowed' });
      }
    }
    await expect(
      runThingAction(t.services, { ...viewer, accountId: 'other' }, thing, { action: 'adb_open' }),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(press('adb_browser', { target: 'b'.repeat(64) })).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(press('adb_recovery_on', { value: true })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(press('adb_shell')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(press('adb_check', { target: 'shell' })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(press('adb_start', { value: 'shell' })).rejects.toMatchObject({ code: 'bad_request' });
    expect(ops()).toEqual([]);
  });

  it('rechecks the owner and live phone for each reviewed settings change', async () => {
    const thing = thingId('connection', id);
    fake.adb = off;
    const page = await rest(api.things.page, { thing });
    const pixelPairing = page.body.pixel.pairing;
    const change = { action: 'switches', target: 'mute_media', value: true, pixelPairing };
    const apply = (body: object) => rest(api.things.action, { thing }, body);
    const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!person?.accountId) throw new Error('no owner');
    const principal = { ...person, memberRole: 'admin' as const, memberAccess: 'work' as const };
    await expect(
      runThingAction(
        t.services,
        { accountId: person.accountId, burrowId: t.burrowId, principal },
        thing,
        change,
      ),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    fake.adb = { ...off, session: 'connected', remaining_s: 60 };
    expect((await apply(change)).status).toBe(409);
    expect((await apply({ action: 'setting', target: 'budget', value: 512, pixelPairing })).status).toBe(409);
    fake.adb = off;
    expect((await apply({ action: 'setting', target: 'backup', value: true, pixelPairing })).status).toBe(
      409,
    );
    fake.phone = 'unreachable';
    expect((await apply(change)).status).toBe(409);
    expect(ops().filter((op) => op === 'action' || op === 'settings')).toEqual([]);
    fake.phone = 'ready';
    expect((await apply(change)).status).toBe(202);
    expect(ops().filter((op) => op === 'action')).toHaveLength(1);
  });

  it('checks, requests a start while offline and separately opens and closes one computer session', async () => {
    const thing = thingId('connection', id);
    const changesMade = [];
    fake.adb = off;
    for (const [action, adb] of [
      ['enable', { ...off, enabled: true, state: 'unknown' }],
      ['check', checked],
      ['start', { ...checked, result: 'started' }],
      ['disable', off],
      ['open', { ...off, session: 'waiting', remaining_s: 60 }],
      ['close', off],
    ] as const) {
      fake.raw.adb = { status: 200, body: JSON.stringify({ adb }) };
      const response = await rest(api.things.action, { thing }, { action: `adb_${action}` });
      expect(response.status, JSON.stringify(response.body)).toBe(202);
      expect(response.body).toMatchObject({ refresh: true, changeId: expect.any(String) });
      expect(response.body.undoable).toBeUndefined();
      expect(fake.calls.at(-1)).toMatchObject({ op: 'adb', body: { action }, leased: true });
      if (action === 'start') expect(response.body.message).toMatch(/asked.*start/i);
      changesMade.push(response.body.changeId);
      fake.adb = adb;
      fake.phone = 'unreachable';
      if (action === 'check') {
        const page = await rest(api.things.page, { thing });
        expect(page.status).toBe(200);
        expect(JSON.stringify(page.body)).toContain('adb_start');
        expect(page.body.pixel).toMatchObject({
          pairing: expect.stringMatching(/^[a-f0-9]{64}$/),
          manage: true,
          offlineRecovery: true,
          idle: false,
          adb: { state: 'ready' },
        });
        expect(JSON.stringify(page.body.pixel)).not.toContain(CODE);
        const mismatched = await rest(
          api.things.action,
          { thing },
          {
            action: 'adb_check',
            pixelPairing: '0'.repeat(64),
          },
        );
        expect(mismatched.status).toBe(409);
        const delegated = await forAssistant(IDS.dusty, () => rest(api.things.page, { thing }));
        expect(JSON.stringify(delegated.body)).not.toContain('adb_start');
        expect(delegated.body.pixel).toBeUndefined();
      }
    }
    const records = await t.services.db
      .select()
      .from(changes)
      .where(and(eq(changes.subjectId, id), like(changes.kind, 'thing.adb_%')));
    expect(records.map((r) => r.id).sort()).toEqual(changesMade.sort());
    expect(records.every((r) => r.personId === IDS.mara && !r.agentId)).toBe(true);
    expect(JSON.stringify(records)).not.toContain(CODE);
  });

  it('ends full access and automatic recovery on Look only, retrying a refused change after restart', async () => {
    fake.adb = { ...checked, recovery: { enabled: true, state: 'watching', attempts: 0 } };
    const [row] = await t.services.db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
    if (!row) throw new Error('Missing paired phone');
    const pending = linkGatewayLink(t.services, row, callTarget(row));
    const mode = (access: 'read' | 'manage') =>
      rest(api.connections.update, { connectionId: id }, { access });
    const commands = () => fake.calls.filter((c) => c.op === 'adb').map((c) => c.body.action);
    try {
      expect((await mode('read')).status).toBe(200);
      expect(commands()).toEqual(['close', 'recovery_off']);
      await expect(press('adb_recovery_on')).rejects.toMatchObject({ code: 'forbidden' });
      // A settings restore may have read the connection before the owner changed its access.
      await expect(
        pending.control('settings', { failover: { enabled: false, budget_mb: 512 } }),
      ).rejects.toBeInstanceOf(ConnectionChangedError);
      expect(ops()).not.toContain('settings');
      fake.calls.length = 0;
      // The daemon may have restarted with its earlier settings.
      fake.lease = null;
      // A repeated reply with recovery still on must not count as success.
      expect(await linkGatewayFor(t.services).keep()).toBe('unavailable');
      expect(commands()).toEqual(['close', 'recovery_off']);
      expect(fake.lease).toBe(CODE);
      fake.adb = { ...checked, recovery: { enabled: false, state: 'paused', attempts: 0 } };
      fake.calls.length = 0;
      expect(await linkGatewayFor(t.services).keep()).toBe('renewed');
      expect(commands()).toEqual(['close']);
    } finally {
      expect((await mode('manage')).status).toBe(200);
    }
  });

  it('keeps the fixed chart readings from a manual check, even between health passes', async () => {
    const diagnostics = {
      complete: false,
      system: { cpu: { usage_percent: 28 } },
      hardware: { thermal: { usb_port_deci_c: 283 } },
    };
    fake.raw.adb = { status: 200, body: JSON.stringify({ adb: { ...checked, diagnostics } }) };
    const reply = await press('adb_check');
    if (!reply.changeId) throw new Error('Missing signed check');
    const points = await readPoints(t.services.db, id, ['cpu_pct', 'usb_temp_c'], t.services.clock());
    expect(points.get('cpu_pct')?.at(-1)?.value).toBe(28);
    expect(points.get('usb_temp_c')?.at(-1)?.value).toBe(28.3);
    const [record] = await t.services.db.select().from(changes).where(eq(changes.id, reply.changeId));
    expect(JSON.stringify(record)).not.toContain('usb_port_deci_c');
  });

  it('records owner recovery choices only after the daemon accepts them', async () => {
    fake.adb = checked;
    const thing = thingId('connection', id);
    for (const enabled of [true, false]) {
      const action = enabled ? 'recovery_on' : 'recovery_off';
      const adb = { ...checked, recovery: { enabled, state: enabled ? 'watching' : 'paused', attempts: 0 } };
      fake.raw.adb = { status: 200, body: JSON.stringify({ adb: { ...adb, result: 'blocked' } }) };
      await expect(press(`adb_${action}`)).rejects.toMatchObject({ code: 'conflict' });
      fake.raw.adb = { status: 200, body: JSON.stringify({ adb }) };
      const response = await rest(api.things.action, { thing }, { action: `adb_${action}` });
      expect(response.status).toBe(202);
      expect(fake.calls.at(-1)).toMatchObject({ op: 'adb', body: { action }, leased: true });
      const [record] = await t.services.db
        .select()
        .from(changes)
        .where(eq(changes.id, response.body.changeId));
      expect(record).toMatchObject({ kind: `thing.adb_${action}`, personId: IDS.mara, agentId: null });
    }
  });

  it('refuses stale presses during backup or without an idle line, but can always close', async () => {
    fake.phone = 'unreachable';
    fake.adb = { ...checked, idle: undefined };
    await expect(press('adb_enable')).rejects.toMatchObject({ code: 'conflict' });
    await expect(press('adb_start')).rejects.toMatchObject({ code: 'conflict' });
    const s = exampleStatus();
    fake.raw.status = {
      status: 200,
      body: JSON.stringify({ ...s, adb: checked, failover: { ...s.failover, state: 'active' } }),
    };
    await expect(press('adb_start')).rejects.toMatchObject({ code: 'conflict' });
    await expect(press('adb_open')).rejects.toMatchObject({ code: 'conflict' });
    expect(ops()).not.toContain('adb');
    await press('adb_close');
    expect(fake.calls.at(-1)).toMatchObject({ op: 'adb', body: { action: 'close' } });
  });

  it('records an uncertain request once without assuming a lost answer means success', async () => {
    fake.adb = checked;
    fake.phone = 'unreachable';
    fake.raw.adb = { status: 503, body: JSON.stringify({ error: 'unavailable' }) };
    const outcome = await press('adb_start');
    expect(outcome.changeId).toBeTruthy();
    expect(outcome.message).toContain('couldn’t confirm');
    expect(ops()).toEqual(['status', 'adb']);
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
      fake.adb = checked;
      fake.raw.adb = { status: 200, body: JSON.stringify({ adb: checked }) };
      const usb = await press('adb_check');
      const history = await listChanges(t.services.db, viewer, {
        thing: thingId('connection', id),
        now: t.services.clock(),
      });
      const title = history.changes.find((change) => change.id === done.changeId)?.title;
      expect(title).toContain('opladen tot 85');
      const titleOf = (id: string | undefined) => history.changes.find((change) => change.id === id)?.title;
      expect(titleOf(usb.changeId)).toContain('USB-controle');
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

  it('saves a USB pairing through Connections and excludes secrets from support', async () => {
    await expect(help('POST')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(help('POST', { access: 'manage', secret: CODE })).rejects.toMatchObject({
      code: 'bad_request',
    });
    await expect(forAssistant(IDS.dusty, () => help('POST', { access: 'manage' }))).rejects.toMatchObject({
      code: 'not_allowed',
    });
    expect(ops()).toEqual([]);
    const done = await help('POST', { access: 'manage' });
    expect(done.body).toMatchObject({ paired: true });
    expect(ops().slice(0, 2)).toEqual(['pair', 'provision']);
    expect(fake.calls[0]?.secret).toBe('');
    expect(fake.lease).toBe(CODE);
    const [saved] = await linkGatewayFor(t.services).rows();
    expect(saved?.secretEnc).toBeTruthy();
    expect(saved?.signIn).toBe('token');
    expect(saved?.access).toBe('manage');
    const status = await help('GET');
    expect(status.body).toMatchObject({ paired: true, phone: 'ready' });
    expect(JSON.stringify([saved, done, status])).not.toContain(CODE);
    expect((await usbConnect()).status).toBe(409);
    expect(ops().filter((op) => op === 'pair')).toHaveLength(1);
  });

  it('limits support to the signed recovery switch on a checked Pixel and verifies the result', async () => {
    const enable = (body: unknown = { enabled: true }) =>
      rootAnswer(t.services, 'POST', '/link-gateway/recovery', body);
    await expect(enable({ enabled: true, action: 'open' })).rejects.toMatchObject({ code: 'bad_request' });
    fake.adb = off;
    await expect(enable()).rejects.toMatchObject({ code: 'conflict' });
    const paused = { enabled: false, state: 'paused', attempts: 0 } as const;
    fake.adb = { ...off, enabled: true, state: 'unknown', recovery: paused };
    await expect(enable()).rejects.toMatchObject({ code: 'conflict' });
    expect(fake.calls.filter((c) => c.op === 'adb').map((c) => c.body)).toEqual([{ action: 'check' }]);
    fake.adb = { ...checked, recovery: paused };
    const watching = { enabled: true, state: 'watching', attempts: 0 } as const;
    fake.raw.adb = { status: 200, body: JSON.stringify({ adb: { ...checked, recovery: watching } }) };
    await expect(enable()).rejects.toMatchObject({ code: 'conflict' });
    expect(fake.calls.filter((c) => c.op === 'adb').at(-1)?.body).toEqual({ action: 'recovery_on' });
    // Let the next check and setting take effect so a subsequent status sees each change.
    fake.adb = { ...off, enabled: true, state: 'unknown', recovery: paused };
    fake.raw = {
      get adb() {
        fake.adb = { ...checked, recovery: fake.calls.at(-1)?.body.action === 'check' ? paused : watching };
        return { status: 200, body: JSON.stringify({ adb: fake.adb }) };
      },
    };
    fake.calls.length = 0;
    const result = await enable();
    expect(result.body).toMatchObject({ recovery: watching, changeId: expect.any(String) });
    expect(fake.calls.filter((c) => c.op === 'adb').map((c) => c.body.action)).toEqual([
      'check',
      'recovery_on',
    ]);
    const [record] = await t.services.db
      .select()
      .from(changes)
      .where(eq(changes.id, (result.body as Json).changeId));
    expect(record).toMatchObject({ kind: 'thing.adb_recovery_on', personId: IDS.mara, agentId: null });
    fake.calls.length = 0;
    expect((await enable()).body).toEqual({ recovery: watching });
    expect((await help('GET')).body).toMatchObject({ recovery: watching });
    expect(ops()).not.toContain('adb');
  });
});
