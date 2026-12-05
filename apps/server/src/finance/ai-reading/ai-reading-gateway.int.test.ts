/**
 * A Finance AI read through the AI gateway (docs/decisions/finance.md): the place the owner agrees to is the gateway's
 * connection and its whole address, so an edit of the same connection's address (its path too, however long) stops the
 * read and asks again, while a rename keeps the consent; the relay forwards a read's requests only through the
 * connection and address agreed to and only while the business still reads, also when the change came after the
 * document's files were fetched or while the request waited at the relay; and a read whose turn the gateway can't take
 * ends at once, saying the model isn't ready.
 * Needs Postgres: the connection, the business's setting, the read and its turn all go through the commit pipeline.
 */
import { writeFile } from 'node:fs/promises';
import {
  api,
  buildPath,
  type FinanceAdministration,
  type FinanceAiModelWhere,
  type FinanceDossier,
  sameAiRoute,
} from '@whombat/core';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueDispatchToken } from '../../auth/agent-tokens';
import {
  burrows,
  catalogConnections,
  dispatches,
  financeAiReads,
  financeDossierDocuments,
  gatewayUsage,
  principals,
  vaultNetworks,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { BUSY_POOL_SIZE } from '../../test/db';
import { READ_IN_THREAD } from '../../test/finance-read';
import { FakeFusebox } from '../../test/fusebox';
import { useTestServer } from '../../test/harness';
import { mcpClient } from '../../test/mcp';
import { addPersonalAgent } from '../../test/personal';
import { waitFor } from '../../test/runner';
import { sessionFor } from '../../test/tokens';
import { useVaultNetForTests } from '../../vault/net';
import { startFinance } from '../start';
import { financeUploadTarget } from '../uploads';
import { financeReadAttachment } from './turn';

// One connection holds the network list locked while the relay waits behind it, and the server answers meanwhile with
// reads that run side by side: three connections can leave one of those reads queued behind the waiting relay.
const t = useTestServer({ seed: true, app: true, listen: true, poolSize: BUSY_POOL_SIZE });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const fusebox = new FakeFusebox();
const HOST = 'gateway.home.test';
const OTHER_HOST = 'hosted.home.test';
const ADDRESS = '192.168.93.10';
const RUNNER = 'rnr_finance_gateway';
const CLAUDE = { provider: 'claude', model: 'sonnet' } as const;

let owner = '';
let adminId = '';
let connectionId = '';
let url = '';
let stop: () => void = () => {};
const db = () => t.services.db;

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${label}`);
  return value;
}

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: path.startsWith('/api/') ? path : `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

/** A small JPEG of its own, so each receipt has its own bytes. */
function uniqueJpeg(tag: string): Buffer {
  const comment = Buffer.from(tag, 'utf8');
  const len = comment.byteLength + 2;
  return Buffer.concat([
    Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
      0x01, 0x00, 0x00,
    ]),
    Buffer.from([0xff, 0xfe, (len >> 8) & 0xff, len & 0xff]),
    comment,
    Buffer.from([0xff, 0xd9]),
  ]);
}

async function uploadReceipt(name: string, bytes: Buffer): Promise<FinanceDossier> {
  const reserved = await call('POST', '/document-uploads', {
    name,
    size: bytes.length,
    purpose: 'receipt',
    administrationId: adminId,
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  const target = await financeUploadTarget(
    t.services,
    { burrow: must(burrow), principal: must(person) },
    reserved.json().upload.id,
    { size: bytes.length },
  );
  await writeFile(target.path, bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  const [link] = await db()
    .select({ dossierId: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, stored.document.id));
  return getDossier(must(link, 'dossier').dossierId);
}

async function getDossier(id: string): Promise<FinanceDossier> {
  const res = await call('GET', `/dossiers/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().dossier as FinanceDossier;
}

async function readOf(dossierId: string) {
  const [read] = await db()
    .select()
    .from(financeAiReads)
    .where(eq(financeAiReads.dossierId, dossierId))
    .orderBy(desc(financeAiReads.startedAt))
    .limit(1);
  const [dispatch] = await db()
    .select()
    .from(dispatches)
    .where(eq(dispatches.id, must(must(read, 'read').dispatchId, 'dispatchId')));
  return { read: must(read), dispatch: must(dispatch, 'dispatch') };
}

async function claudeWhere(): Promise<Record<string, unknown> | null> {
  const { models } = (await call('GET', '/ai-reading/models')).json() as {
    models: { provider: string; model: string; where: Record<string, unknown> | null }[];
  };
  return models.find((m) => m.provider === CLAUDE.provider && m.model === CLAUDE.model)?.where ?? null;
}

async function agreeToClaude(): Promise<FinanceAdministration> {
  const admins = (await call('GET', '/administrations')).json().administrations as FinanceAdministration[];
  const res = await call('POST', `/administrations/${adminId}/ai-reading`, {
    expectedVersion: must(admins.find((a) => a.id === adminId)).version,
    enabled: true,
    ...CLAUDE,
    where: await claudeWhere(),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().administration as FinanceAdministration;
}

async function claimOnly(dispatchId: string) {
  await db()
    .update(dispatches)
    .set({ state: 'cancelled', cancelReason: 'cancelled', finishedAt: new Date() })
    .where(and(eq(dispatches.state, 'queued'), ne(dispatches.id, dispatchId)));
  return t.services.runtime.claim({
    runnerId: RUNNER,
    providers: ['claude'],
    engines: ['hermes', 'digger'],
    waitMs: 0,
  });
}

/** A Claude request from the read's turn, through the relay as its CLI sends it. */
async function relayed(dispatchId: string): Promise<number> {
  const { token } = await issueDispatchToken(t.services, dispatchId);
  const res = await fetch(`${t.baseUrl}/ai-gateway/claude/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': token, 'content-type': 'application/json' },
    body: '{}',
  });
  await res.text();
  return res.status;
}

const updateConnection = (body: object) =>
  call(
    'PATCH',
    `/api/v1${buildPath(api.connections.update.path, { burrow: 'burrow-hq', connectionId })}`,
    body,
  );

beforeAll(async () => {
  t.services.config.WHOMBAT_ALLOW_SCRIPTED = true;
  await fusebox.start();
  fusebox.apiKeys.push('sk-office');
  url = `http://${HOST}:${fusebox.port}`;
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      if (host !== HOST && host !== OTHER_HOST)
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address: ADDRESS, family: 4 }];
    },
    dialAddress: (a) => (a === ADDRESS ? '127.0.0.1' : a),
    deadlineMs: 3000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_finance_gateway',
      cidr: '192.168.93.0/24',
      ports: [fusebox.port],
      note: 'Fake gateway',
      addedAt: t.services.clock(),
    });
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  await addPersonalAgent(t.services, TEST_BURROW_ID, IDS.mara);

  const connected = await call(
    'POST',
    `/api/v1${buildPath(api.connections.create.path, { burrow: 'burrow-hq' })}`,
    {
      catalogId: 'ai_gateway',
      scope: 'shared',
      signIn: 'token',
      label: 'Office gateway',
      fields: { url },
      secret: 'sk-office',
    },
  );
  expect(connected.statusCode, connected.body).toBe(201);
  connectionId = connected.json().connection.id;
  const on = await call(
    'PUT',
    `/api/v1${buildPath(api.burrows.setAiGateway.path, { burrow: 'burrow-hq' })}`,
    {
      claude: true,
    },
  );
  expect(on.statusCode, on.body).toBe(200);

  await t.services.runtime.heartbeat({
    runnerId: RUNNER,
    active: [],
    status: {
      hermes: { ready: true, version: '0.1.0 (scripted)', problem: null, detail: null },
      providers: [
        {
          provider: 'claude',
          state: 'ready',
          version: '1.0.0',
          detail: null,
          models: [
            {
              id: 'sonnet',
              label: 'Sonnet',
              description: 'Claude Sonnet',
              efforts: ['medium'],
              isDefault: true,
            },
          ],
        },
      ],
      checkedAt: new Date().toISOString(),
    } as never,
  });
  await t.services.runtime.claim({
    runnerId: RUNNER,
    providers: ['claude'],
    engines: ['hermes', 'digger'],
    waitMs: 0,
  });

  stop = startFinance(t.services, READ_IN_THREAD);
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const created = await call('POST', '/administrations', {
    name: 'Gamma',
    legalName: 'Gamma Voorbeeld B.V.',
    registrationId: '00099933',
    vatId: 'NL000099933B01',
    legalForm: 'B.V.',
    country: 'NL',
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 12', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2026-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
    chart: 'nl_small_business',
    formKind: 'bv',
    vatFiling: 'returns',
  });
  expect(created.statusCode, created.body).toBe(201);
  adminId = created.json().administration.id;
});

afterAll(async () => {
  stop();
  await fusebox.stop();
});

describe('a Finance read through the AI gateway', () => {
  it('goes only to the gateway’s address the owner agreed to: a rename keeps it, another address stops the read', async () => {
    const agreed = await agreeToClaude();
    expect(agreed.aiReading?.where).toMatchObject({
      kind: 'gateway',
      label: 'Office gateway',
      host: 'Anthropic',
      address: `http://${HOST}:${fusebox.port}`,
    });

    const dossier = await uploadReceipt('gamma-lunch.jpg', uniqueJpeg('gamma-lunch'));
    expect(dossier.aiRead).toMatchObject({ status: 'reading', ...CLAUDE });
    const { dispatch } = await readOf(dossier.id);
    const claimed = await claimOnly(dispatch.id);
    expect(claimed?.dispatch.id).toBe(dispatch.id);
    expect(claimed?.gateway?.connectionId).toBe(connectionId);
    const att = must(claimed?.attachments[0]?.id, 'attachment');
    expect(await financeReadAttachment(t.services, dispatch, att)).not.toBeNull();
    const before = fusebox.to('/v1/messages').length;
    expect(await relayed(dispatch.id)).toBe(200);
    expect(fusebox.to('/v1/messages')).toHaveLength(before + 1);

    // A new name for the same connection at the same address keeps the owner's consent.
    expect((await updateConnection({ label: 'Gateway at the office' })).statusCode).toBe(200);
    expect(await financeReadAttachment(t.services, dispatch, att)).not.toBeNull();
    expect(await relayed(dispatch.id)).toBe(200);
    expect(fusebox.to('/v1/messages')).toHaveLength(before + 2);

    // The same connection edited to another address is another place, also after the files were fetched: the relay
    // forwards nothing, no file is served, the report doesn't count, and Settings asks again.
    const moved = await updateConnection({ fields: { url: `http://${OTHER_HOST}:${fusebox.port}` } });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await relayed(dispatch.id)).toBe(403);
    expect(fusebox.to('/v1/messages')).toHaveLength(before + 2);
    expect(await financeReadAttachment(t.services, dispatch, att)).toBeNull();
    const { token } = await issueDispatchToken(t.services, dispatch.id);
    const mcp = await mcpClient(t.baseUrl, token);
    try {
      const late = await mcp.call('finance_document_report', {
        receipt: { shop: 'Lunchroom Voorbeeld', date: '2026-03-20', total: 1210, bought: 'food_drink' },
      });
      expect(late).toMatchObject({ isError: false, body: { stored: false } });
    } finally {
      await mcp.close();
    }
    expect((await getDossier(dossier.id)).aiRead).toMatchObject({
      status: 'failed',
      problem: 'route_changed',
    });
    expect(await claudeWhere()).toMatchObject({
      kind: 'gateway',
      address: `http://${OTHER_HOST}:${fusebox.port}`,
    });
    expect((await agreeToClaude()).aiReading?.where).toEqual(await claudeWhere());
  });

  it('is another place when only the gateway’s path changes, also past its first 400 characters', async () => {
    const long = `/${'tenants/'.repeat(60)}`;
    const at = (tenant: string) => `http://${HOST}:${fusebox.port}${long}${tenant}`;
    expect(at('alpha').length).toBeGreaterThan(450);
    // Set straight on the connection: the fake gateway answers only at its root, so saving it would fail its check.
    const moveTo = (baseUrl: string) =>
      db().update(catalogConnections).set({ baseUrl }).where(eq(catalogConnections.id, connectionId));
    try {
      await moveTo(at('alpha'));
      const agreed = must((await agreeToClaude()).aiReading?.where, 'where');
      // Settings names the whole address the owner agrees to, its path included.
      expect(agreed).toMatchObject({ kind: 'gateway', address: at('alpha') });

      const dossier = await uploadReceipt('gamma-parking.jpg', uniqueJpeg('gamma-parking'));
      const { dispatch } = await readOf(dossier.id);
      const claimed = await claimOnly(dispatch.id);
      expect(claimed?.dispatch.id).toBe(dispatch.id);
      const att = must(claimed?.attachments[0]?.id, 'attachment');
      expect(await financeReadAttachment(t.services, dispatch, att)).not.toBeNull();

      const before = fusebox.requests.length;
      await moveTo(at('bravo'));
      expect(await relayed(dispatch.id)).toBe(403);
      expect(fusebox.requests).toHaveLength(before);
      expect(await financeReadAttachment(t.services, dispatch, att)).toBeNull();
      // Settings shows the new address, which isn't the one agreed to: it asks again.
      const now = await claudeWhere();
      expect(now).toMatchObject({ kind: 'gateway', address: at('bravo') });
      expect(sameAiRoute(agreed, now as FinanceAiModelWhere)).toBe(false);
    } finally {
      await moveTo(url);
      await agreeToClaude();
    }
  });

  it('forwards nothing of a read whose business is switched off while its request waits at the relay', async () => {
    const dossier = await uploadReceipt('gamma-hotel.jpg', uniqueJpeg('gamma-hotel'));
    const { dispatch } = await readOf(dossier.id);
    expect((await claimOnly(dispatch.id))?.dispatch.id).toBe(dispatch.id);

    const before = fusebox.requests.length;
    const held: { relay?: Promise<number> } = {};
    try {
      // The relay found the turn and its connection, then waits at the home-network list it checks the address with.
      await db().transaction(async (tx) => {
        await tx.execute(sql`lock table vault_networks in access exclusive mode`);
        held.relay = relayed(dispatch.id);
        await waitFor(
          async () => {
            const waiting = await t.services.db.execute(
              sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike '%vault_networks%'`,
            );
            return waiting.length > 0;
          },
          5_000,
          'the relay waiting for the network list',
        );
        const admins = (await call('GET', '/administrations')).json()
          .administrations as FinanceAdministration[];
        const off = await call('POST', `/administrations/${adminId}/ai-reading`, {
          expectedVersion: must(admins.find((a) => a.id === adminId)).version,
          enabled: false,
          ...CLAUDE,
        });
        expect(off.statusCode, off.body).toBe(200);
      });
      expect(await must(held.relay, 'relay')).toBe(403);
      expect(fusebox.requests).toHaveLength(before);
    } finally {
      await held.relay?.catch(() => 0);
      await agreeToClaude();
    }
  });

  it('ends a read at once when the gateway can’t take its turn, saying the model isn’t ready', async () => {
    const dossier = await uploadReceipt('gamma-taxi.jpg', uniqueJpeg('gamma-taxi'));
    const { dispatch } = await readOf(dossier.id);
    const down = { failures: 2, reachable: false, failingSince: new Date() };
    await db()
      .insert(gatewayUsage)
      .values({ connectionId, burrowId: TEST_BURROW_ID, ...down })
      .onConflictDoUpdate({ target: gatewayUsage.connectionId, set: down });
    try {
      expect(await claimOnly(dispatch.id)).toBeNull();
      expect((await getDossier(dossier.id)).aiRead).toMatchObject({
        status: 'failed',
        problem: 'provider_not_ready',
      });
      const [read] = await db()
        .select()
        .from(financeAiReads)
        .where(eq(financeAiReads.dispatchId, dispatch.id));
      expect(read).toMatchObject({ state: 'failed', problem: 'provider_not_ready' });
    } finally {
      const up = { failures: 0, reachable: true, failingSince: null };
      await db().update(gatewayUsage).set(up).where(eq(gatewayUsage.connectionId, connectionId));
    }
  });
});
