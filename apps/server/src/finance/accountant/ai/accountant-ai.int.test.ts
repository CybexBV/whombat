/**
 * Reading the accountant's files with AI, only where the business allows it: a quiet `finance_read` turn per file that
 * waits for AI, served `finance_accountant_report` alone, whose facts Finance keeps only with their quote on the page they
 * name. A business with AI reading off, a person's own papers and a file the owner described are never sent or changed.
 * Needs Postgres: files, facts, dispatches and signed events go through the commit pipeline and its constraints.
 */
import { createHash } from 'node:crypto';
import {
  type AccountantDocKind,
  type AccountantReadSource,
  type AccountantReadState,
  newId,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueDispatchToken } from '../../../auth/agent-tokens';
import {
  activities,
  dispatches,
  events,
  financeAccountantFacts,
  financeAccountantFiles,
  financeAccountantGroups,
  financeDocumentPages,
  financeDocuments,
  messages,
} from '../../../db/schema/index';
import { buildDispatchContext } from '../../../runtime/context';
import { IDS, TEST_BURROW_ID } from '../../../seed/test-world';
import { useTestServer } from '../../../test/harness';
import { mcpClient } from '../../../test/mcp';
import { addPersonalAgent } from '../../../test/personal';
import { sessionFor } from '../../../test/tokens';
import { resolveAiModelInfo } from '../../ai-reading/models';
import { onFinanceHook } from '../../hooks';
import { financePrincipal } from '../../principal';
import { financeAccountantAiStart } from './commands';
import { accountantReadThread, LIVE_TURN_STATES } from './consent';
import { accountantReadAttachment } from './turn';
import { maybeStartAccountantAiRead, readWaitingAccountantFiles } from './watch';

const t = useTestServer({ seed: true, app: true, listen: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const RUNNER_TOKEN = 'test-runner-token-accountant-ai';
const CLAUDE = { provider: 'claude', model: 'sonnet' } as const;

let owner = '';
let onId = '';
let offId = '';
const read: string[] = [];
let stopHook: () => void = () => {};

const db = () => t.services.db;

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${label}`);
  return value;
}

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const ADMIN = {
  legalForm: 'B.V.',
  country: 'NL',
  vatTaxNumber: null,
  tradeNames: [],
  addresses: [{ street: 'Voorbeeldstraat 10', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
  formerNames: [],
  baseCurrency: 'EUR',
  fiscalYearStartMonth: 1,
  startDate: '2025-01-01',
  vatPeriod: 'quarter',
  officialFiler: 'accountant',
  officialFilerNote: null,
  chart: 'nl_small_business',
  formKind: 'bv',
  vatFiling: 'returns',
};

/** One of the accountant's files, stored as Finance's own reader leaves it: its text by page, waiting for AI. */
async function addFile(opts: {
  adminId: string;
  name: string;
  pages: string[];
  kind?: AccountantDocKind;
  readState?: AccountantReadState;
  readSource?: AccountantReadSource | null;
  privatePerson?: boolean;
  aiRequested?: boolean;
}): Promise<{ fileId: string; documentId: string }> {
  const now = new Date();
  const documentId = newId('financeDocument');
  const sha = createHash('sha256')
    .update(`${opts.name}:${opts.pages.join('|')}`)
    .digest('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 1000,
      mediaType: 'application/pdf',
      originalName: opts.name,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now,
      textExtracted: true,
      pageCount: opts.pages.length,
      createdAt: now,
      updatedAt: now,
    });
  await db()
    .insert(financeDocumentPages)
    .values(
      opts.pages.map((text, i) => ({
        burrowId: TEST_BURROW_ID,
        documentId,
        page: i + 1,
        text,
        createdAt: now,
      })),
    );
  const fileId = newId('financeAccountantFile');
  await db()
    .insert(financeAccountantFiles)
    .values({
      id: fileId,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      documentId,
      name: opts.name,
      kind: opts.kind ?? 'other',
      role: 'attachment',
      topic: 'other',
      readSource: opts.readSource ?? null,
      readState: opts.readState ?? 'waits_for_ai',
      identifiers: {
        vatNumbers: [],
        rsins: [],
        kvks: [],
        names: [],
        privatePerson: opts.privatePerson ?? false,
      },
      aiRequestedAt: opts.aiRequested ? now : null,
      addedAt: now,
      updatedAt: now,
    });
  return { fileId, documentId };
}

async function fileRow(fileId: string) {
  const [row] = await db().select().from(financeAccountantFiles).where(eq(financeAccountantFiles.id, fileId));
  return must(row, 'file');
}

async function factsOf(fileId: string) {
  return db().select().from(financeAccountantFacts).where(eq(financeAccountantFacts.fileId, fileId));
}

/** The reading turns of a file. */
async function turnsOf(fileId: string) {
  return db()
    .select()
    .from(dispatches)
    .where(
      and(
        eq(dispatches.burrowId, TEST_BURROW_ID),
        eq(dispatches.trigger, 'finance_read'),
        eq(dispatches.threadRootId, accountantReadThread(fileId)),
      ),
    );
}

/** Starts the reading of a file and returns its turn. */
async function started(fileId: string) {
  expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, fileId)).toEqual({ started: true });
  const [turn] = await turnsOf(fileId);
  return must(turn, 'turn');
}

/** Reports through the turn's own MCP connection, as the model does. */
async function report(dispatchId: string, input: Record<string, unknown>) {
  const token = await issueDispatchToken(t.services, dispatchId);
  const mcp = await mcpClient(t.baseUrl, token.token);
  try {
    return await mcp.call('finance_accountant_report', input);
  } finally {
    await mcp.close();
  }
}

/** Where a model takes a file, as Settings shows it before the owner agrees. */
async function shownWhere(): Promise<unknown> {
  const { models } = (await call('GET', '/ai-reading/models')).json() as {
    models: { provider: string; model: string; where: unknown }[];
  };
  return models.find((m) => m.provider === CLAUDE.provider && m.model === CLAUDE.model)?.where ?? null;
}

async function business(name: string, registrationId: string): Promise<string> {
  const res = await call('POST', '/administrations', {
    ...ADMIN,
    name,
    legalName: `${name} Voorbeeld B.V.`,
    registrationId,
    vatId: `NL0000${registrationId.slice(2)}B01`,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().administration.id as string;
}

beforeAll(async () => {
  t.services.config.RUNNER_TOKEN = RUNNER_TOKEN;
  t.services.config.WHOMBAT_ALLOW_SCRIPTED = true;
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  await addPersonalAgent(t.services, TEST_BURROW_ID, IDS.mara);
  // A scripted runner with Claude, so the business's model is ready with no real model behind it.
  await t.services.runtime.heartbeat({
    runnerId: 'rnr_scripted_accountant',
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
    runnerId: 'rnr_scripted_accountant',
    providers: ['claude'],
    engines: ['hermes', 'digger'],
    waitMs: 0,
  });
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  onId = await business('Alpha', '00099911');
  offId = await business('Beta', '00099922');
  const [admin] = (await call('GET', '/administrations'))
    .json()
    .administrations.filter((a: { id: string }) => a.id === onId);
  const saved = await call('POST', `/administrations/${onId}/ai-reading`, {
    expectedVersion: admin.version,
    enabled: true,
    ...CLAUDE,
    where: await shownWhere(),
  });
  expect(saved.statusCode, saved.body).toBe(200);
  stopHook = onFinanceHook('accountantFileRead', async (_services, event) => {
    read.push(event.fileId);
  });
});

afterAll(() => stopHook());

const MINUTES = [
  'Notulen van de algemene vergadering van Alpha Voorbeeld B.V., gehouden op 12 maart 2026 te Utrecht.',
  'De vergadering stelt de jaarrekening 2025 vast. Resultaat na belasting: € 12.345,00. Getekend, de directie.',
];

describe('AI reading of the accountant’s files', () => {
  // Each case starts from a box with no reading going: a box reads only a few of these files at once.
  beforeEach(async () => {
    await db()
      .update(dispatches)
      .set({ state: 'cancelled', error: 'stopped' })
      .where(
        and(
          eq(dispatches.burrowId, TEST_BURROW_ID),
          eq(dispatches.trigger, 'finance_read'),
          inArray(dispatches.state, [...LIVE_TURN_STATES]),
        ),
      );
  });

  it('reads only a few of a box’s files at once, the rest after', async () => {
    const files = await Promise.all(
      [1, 2, 3, 4].map((n) => addFile({ adminId: onId, name: `notulen-${n}.pdf`, pages: MINUTES })),
    );
    const [a, b, c, fourth] = files.map((f) => f.fileId);
    for (const id of [a, b, c]) await started(must(id, 'file'));
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, must(fourth, 'file'))).toEqual({
      started: false,
    });
  });

  it('reads no more than a few at once when two starts race past the count before either commits', async () => {
    const files = await Promise.all(
      [1, 2, 3, 4].map((n) => addFile({ adminId: onId, name: `race-${n}.pdf`, pages: MINUTES })),
    );
    const [a, b, c, d] = files.map((f) => f.fileId);
    for (const id of [a, b]) await started(must(id, 'file'));
    // Both found room for one more outside the commit: the start itself counts again.
    const { where } = await resolveAiModelInfo(t.services, TEST_BURROW_ID, CLAUDE.provider, CLAUDE.model);
    const actorId = await financePrincipal.ensure(t.services, TEST_BURROW_ID);
    const start = (fileId: string) =>
      t.services.pipeline.commit(
        financeAccountantAiStart,
        { fileId, ...CLAUDE, route: where, ready: true },
        { burrowId: TEST_BURROW_ID, actorId },
      );
    const raced = await Promise.all([start(must(c, 'file')), start(must(d, 'file'))]);
    expect(raced.map((r) => r.status === 'ok' && r.result.started).filter(Boolean)).toHaveLength(1);
    const live = await db()
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(
        and(
          eq(dispatches.burrowId, TEST_BURROW_ID),
          eq(dispatches.trigger, 'finance_read'),
          inArray(dispatches.state, [...LIVE_TURN_STATES]),
        ),
      );
    expect(live).toHaveLength(3);
  });

  it('never reads a file of a business with AI reading off, or a person’s own papers', async () => {
    const off = await addFile({ adminId: offId, name: 'beta-notulen.pdf', pages: MINUTES });
    const own = await addFile({
      adminId: onId,
      name: 'aangifte-ib.pdf',
      pages: MINUTES,
      privatePerson: true,
    });
    const tax = await addFile({
      adminId: onId,
      name: 'ib-2025.pdf',
      pages: MINUTES,
      kind: 'income_tax_return',
    });
    for (const f of [off, own, tax]) {
      expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, f.fileId)).toEqual({
        started: false,
      });
      expect(await turnsOf(f.fileId)).toHaveLength(0);
    }
  });

  it('reads a waiting file in a quiet turn that sees only its text and keeps facts whose quote is on their page', async () => {
    const { fileId, documentId } = await addFile({
      adminId: onId,
      name: 'notulen-ava-2026.pdf',
      pages: MINUTES,
    });
    const turn = await started(fileId);
    expect(turn.runtime).toMatchObject(CLAUDE);
    expect((await fileRow(fileId)).aiAttempts).toBe(1);
    // A second start while it reads starts nothing.
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, fileId)).toEqual({ started: false });

    const ctx = await buildDispatchContext(t.services, turn);
    expect(ctx.financeRead).toMatchObject({
      documentId,
      fileName: 'notulen-ava-2026.pdf',
      accountant: { fileId, business: { name: 'Alpha Voorbeeld B.V.', vatPeriod: 'quarter' }, textPages: 2 },
    });
    expect(ctx.attachments).toHaveLength(1);
    const att = must(ctx.attachments[0], 'attachment');
    expect(att).toMatchObject({ kind: 'text', contentType: 'text/plain' });
    const text = must(await accountantReadAttachment(t.services, turn, att.id), 'text').bytes.toString(
      'utf8',
    );
    expect(text).toContain('12 maart 2026');
    expect(await accountantReadAttachment(t.services, turn, 'att_other_file_123')).toBeNull();

    const token = await issueDispatchToken(t.services, turn.id);
    const mcp = await mcpClient(t.baseUrl, token.token);
    try {
      expect((await mcp.client.listTools()).tools.map((x) => x.name)).toEqual(['finance_accountant_report']);
      expect((await mcp.call('finance_document_report', { unreadable: true })).isError).toBe(true);
      expect((await mcp.call('finance_overview', {})).isError).toBe(true);
      const res = await mcp.call('finance_accountant_report', {
        kind: 'minutes',
        fiscalYear: 2025,
        explanation: 'Minutes of the general meeting that adopted the 2025 accounts.',
        facts: [
          { key: 'minutes.held_on', value: '2026-03-12', page: 1, quote: 'gehouden op 12 maart 2026' },
          {
            key: 'annual.result_after_tax',
            value: 1234500,
            page: 2,
            quote: 'Resultaat na belasting: € 12.345,00',
          },
          // Words that aren't on the page named: left out, and the file says so.
          { key: 'annual.revenue', value: 9900000, page: 2, quote: 'Omzet: € 99.000,00' },
          // A key Finance doesn't know: left out quietly.
          { key: 'minutes.chair', value: 'J. Voorbeeld', page: 1, quote: 'gehouden op 12 maart 2026' },
        ],
      });
      expect(res).toMatchObject({ isError: false, body: { status: 'ok', stored: true, kept: 2, left: 2 } });
    } finally {
      await mcp.close();
    }
    await t.services.background.settle();

    const file = await fileRow(fileId);
    expect(file).toMatchObject({
      kind: 'minutes',
      topic: 'minutes',
      readState: 'read',
      readSource: 'ai',
      fiscalYear: 2025,
      aiRequestedAt: null,
    });
    expect(file.explanation).toContain('2025');
    expect(file.problems).toEqual([{ code: 'unchecked_fact', at: 'annual.revenue p.2' }]);
    const facts = await factsOf(fileId);
    expect(facts.map((f) => [f.key, f.source]).sort()).toEqual([
      ['annual.result_after_tax', 'ai'],
      ['minutes.held_on', 'ai'],
    ]);
    expect(facts.find((f) => f.key === 'annual.result_after_tax')).toMatchObject({
      amount: 1234500,
      currency: 'EUR',
      evidence: { source: 'ai', page: 2 },
    });
    expect(facts.find((f) => f.key === 'minutes.held_on')?.day).toBe('2026-03-12');
    // The rest of Finance hears of it.
    expect(read).toContain(fileId);
    // The log keeps ids and counts, never the file's words.
    const done = await db().select().from(events).where(eq(events.type, 'finance.accountant_ai_read_done'));
    const logged = JSON.stringify(done.map((e) => e.payload));
    expect(logged).toContain(fileId);
    expect(logged).not.toContain('maart');
  });

  it('never overwrites what the owner said of a file', async () => {
    const described = await addFile({
      adminId: onId,
      name: 'brief-belastingdienst.pdf',
      pages: MINUTES,
      readState: 'read',
      readSource: 'owner',
      aiRequested: true,
    });
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, described.fileId)).toEqual({
      started: false,
    });

    // The owner describes a file while its reading runs: what the model says of it afterwards counts for nothing.
    const { fileId } = await addFile({ adminId: onId, name: 'goedkeuring.pdf', pages: MINUTES });
    const turn = await started(fileId);
    await db()
      .update(financeAccountantFiles)
      .set({ kind: 'client_approval', readSource: 'owner', readState: 'read', explanation: null })
      .where(eq(financeAccountantFiles.id, fileId));
    const res = await report(turn.id, {
      kind: 'minutes',
      facts: [{ key: 'minutes.held_on', value: '2026-03-12', page: 1, quote: 'gehouden op 12 maart 2026' }],
    });
    expect(res).toMatchObject({ isError: false, body: { stored: false, kept: 0 } });
    expect(await fileRow(fileId)).toMatchObject({
      kind: 'client_approval',
      readSource: 'owner',
      readState: 'read',
    });
    expect(await factsOf(fileId)).toHaveLength(0);
    const [after] = await turnsOf(fileId);
    expect(after?.state).toBe('cancelled');
  });

  it('keeps nothing of a file AI says is a person’s own income tax, and leaves a file it can’t tell unread', async () => {
    const own = await addFile({ adminId: onId, name: 'scan-0042.pdf', pages: MINUTES });
    // What the rules read of it before AI did: a number and a fact.
    await db()
      .update(financeAccountantFiles)
      .set({
        readSource: 'text',
        identifiers: {
          vatNumbers: ['NL000099911B01'],
          rsins: [],
          kvks: ['00099911'],
          names: [],
          privatePerson: false,
        },
      })
      .where(eq(financeAccountantFiles.id, own.fileId));
    await db()
      .insert(financeAccountantFacts)
      .values({
        burrowId: TEST_BURROW_ID,
        fileId: own.fileId,
        key: 'minutes.held_on',
        valueType: 'date',
        day: '2026-03-12',
        source: 'text',
        evidence: { source: 'text', page: 1, quote: 'gehouden op 12 maart 2026' },
        createdAt: new Date(),
      });
    const turn = await started(own.fileId);
    const res = await report(turn.id, {
      kind: 'income_tax_return',
      facts: [{ key: 'minutes.held_on', value: '2026-03-12', page: 1, quote: 'gehouden op 12 maart 2026' }],
    });
    expect(res).toMatchObject({ isError: false, body: { stored: false, kept: 0 } });
    const ownFile = await fileRow(own.fileId);
    expect(ownFile).toMatchObject({
      kind: 'income_tax_return',
      readState: 'unread',
      aiRequestedAt: null,
      explanation: null,
      groupId: null,
      identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
    });
    expect(ownFile.problems.map((p) => p.code)).toContain('private_person');
    expect(await factsOf(own.fileId)).toHaveLength(0);
    expect(
      await db()
        .select()
        .from(financeDocumentPages)
        .where(eq(financeDocumentPages.documentId, own.documentId)),
    ).toEqual([]);
    // Its turn has nothing more to read: it ends.
    expect((await turnsOf(own.fileId)).map((d) => d.state)).toEqual(['cancelled']);
    // And it is never sent again.
    await db()
      .update(financeAccountantFiles)
      .set({ readState: 'waits_for_ai' })
      .where(eq(financeAccountantFiles.id, own.fileId));
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, own.fileId)).toEqual({
      started: false,
    });

    const unclear = await addFile({ adminId: onId, name: 'scan-0043.pdf', pages: MINUTES });
    expect(await report((await started(unclear.fileId)).id, { unreadable: true })).toMatchObject({
      isError: false,
      body: { stored: false },
    });
    const unclearFile = await fileRow(unclear.fileId);
    expect(unclearFile).toMatchObject({ readState: 'unread', aiRequestedAt: null });
    expect(unclearFile.problems).toContainEqual({ code: 'unreadable', at: 'ai' });
  });

  it('ends a reading when the owner says the file is a person’s income tax, and its thread keeps nothing of it', async () => {
    const { fileId, documentId } = await addFile({ adminId: onId, name: 'brief-ib.pdf', pages: MINUTES });
    const turn = await started(fileId);
    // A step the turn took (a report it got wrong), and the session the runner said it ran in.
    expect(await report(turn.id, { facts: 'not a list' })).toMatchObject({ isError: true });
    await db()
      .update(dispatches)
      .set({ providerSessionId: 'hermes:read-1' })
      .where(eq(dispatches.id, turn.id));

    const said = await call('POST', `/accountant/files/${fileId}`, {
      expectedVersion: (await fileRow(fileId)).version,
      action: { type: 'describe', kind: 'income_tax_return' },
    });
    expect(said.statusCode, said.body).toBe(200);
    const [after] = await turnsOf(fileId);
    expect(after).toMatchObject({
      id: turn.id,
      state: 'cancelled',
      error: 'stopped',
      providerSessionId: null,
    });
    expect(await fileRow(fileId)).toMatchObject({ aiRequestedAt: null, readState: 'read' });
    expect(
      await db().select().from(financeDocumentPages).where(eq(financeDocumentPages.documentId, documentId)),
    ).toEqual([]);
    // The read's thread holds no message, and its steps no words: only what kind of step ran and an error code.
    expect(
      await db()
        .select()
        .from(messages)
        .where(eq(messages.threadRootId, accountantReadThread(fileId))),
    ).toEqual([]);
    const steps = await db().select().from(activities).where(eq(activities.dispatchId, turn.id));
    const shown = JSON.stringify(steps.map((s) => [s.title, s.object, s.detail, s.evidence]));
    for (const words of ['gehouden', 'maart', 'Notulen', 'jaarrekening']) expect(shown).not.toContain(words);
    for (const s of steps) expect(s.object).toBeNull();
    // It never goes to a model again.
    await db()
      .update(financeAccountantFiles)
      .set({ readState: 'waits_for_ai' })
      .where(eq(financeAccountantFiles.id, fileId));
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, fileId)).toEqual({ started: false });
  });

  it('ends a reading when the owner moves the file, so it never reports into the other business', async () => {
    const { fileId } = await addFile({ adminId: onId, name: 'brief-verplaatst.pdf', pages: MINUTES });
    const turn = await started(fileId);
    const row = await fileRow(fileId);
    const moved = await call('POST', `/accountant/files/${fileId}`, {
      expectedVersion: row.version,
      action: { type: 'assign', administrationId: offId },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const [after] = await turnsOf(fileId);
    expect(after).toMatchObject({ id: turn.id, state: 'cancelled', error: 'stopped' });
    expect(await fileRow(fileId)).toMatchObject({ adminId: offId, readSource: null });
    expect(await factsOf(fileId)).toHaveLength(0);
  });

  it('asks AI again only for a file it may read and isn’t reading now', async () => {
    const { fileId } = await addFile({ adminId: onId, name: 'brief-nogmaals.pdf', pages: MINUTES });
    await started(fileId);
    const ask = async (id: string) =>
      call('POST', `/accountant/files/${id}`, {
        expectedVersion: (await fileRow(id)).version,
        action: { type: 'read_with_ai' },
      });
    const busy = await ask(fileId);
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.details).toMatchObject({ code: 'not_ready', reason: 'reading' });
    const filed = await addFile({
      adminId: onId,
      name: 'aangifte-ob.xbrl',
      pages: MINUTES,
      readState: 'read',
      readSource: 'xbrl',
    });
    expect((await ask(filed.fileId)).json().error.details).toMatchObject({ reason: 'final' });
    const refused = await addFile({ adminId: onId, name: 'kapot.pdf', pages: MINUTES, readState: 'refused' });
    expect((await ask(refused.fileId)).json().error.details).toMatchObject({ reason: 'refused' });
  });

  it('keeps a print the rules saw as a copy a copy, and the filing itself current', async () => {
    const q3 = { topic: 'vat' as const, periodFrom: '2026-07-01', periodTo: '2026-09-30', fiscalYear: 2026 };
    const filed = await addFile({
      adminId: onId,
      name: 'aangifte-2026-q3.xbrl',
      pages: MINUTES,
      kind: 'vat_return',
      readState: 'read',
      readSource: 'xbrl',
    });
    await db()
      .update(financeAccountantFiles)
      .set({ ...q3, role: 'main' })
      .where(eq(financeAccountantFiles.id, filed.fileId));
    const print = await addFile({
      adminId: onId,
      name: 'aangifte-2026-q3.pdf',
      pages: MINUTES,
      kind: 'vat_return',
    });
    await db()
      .update(financeAccountantFiles)
      .set({ ...q3, role: 'copy', readSource: 'text' })
      .where(eq(financeAccountantFiles.id, print.fileId));
    // AI takes it for the return itself and names no period: it stays a copy of the period the rules read.
    const res = await report((await started(print.fileId)).id, { kind: 'vat_return', role: 'main' });
    expect(res).toMatchObject({ isError: false, body: { stored: true } });
    expect(await fileRow(print.fileId)).toMatchObject({
      role: 'copy',
      readSource: 'ai',
      periodFrom: '2026-07-01',
      periodTo: '2026-09-30',
    });
    const [group] = await db()
      .select()
      .from(financeAccountantGroups)
      .where(
        and(eq(financeAccountantGroups.adminId, onId), eq(financeAccountantGroups.groupKey, 'vat:2026-Q3')),
      );
    expect(group?.mainFileId).toBe(filed.fileId);
  });

  it('starts a waiting file however many ahead of it may never be read', async () => {
    // Only this case's files wait.
    await db()
      .update(financeAccountantFiles)
      .set({ readState: 'read', aiRequestedAt: null })
      .where(eq(financeAccountantFiles.burrowId, TEST_BURROW_ID));
    const never = await Promise.all(
      Array.from({ length: 25 }, (_, n) =>
        addFile({
          adminId: onId,
          name: `filing-${n}.xbrl`,
          pages: MINUTES,
          readState: n % 2 === 0 ? 'read' : 'refused',
          readSource: n % 2 === 0 ? 'xbrl' : null,
          aiRequested: true,
        }),
      ),
    );
    await db()
      .update(financeAccountantFiles)
      .set({ updatedAt: new Date(Date.now() - 3_600_000) })
      .where(
        inArray(
          financeAccountantFiles.id,
          never.map((f) => f.fileId),
        ),
      );
    const { fileId } = await addFile({ adminId: onId, name: 'brief-wacht.pdf', pages: MINUTES });
    expect((await readWaitingAccountantFiles(t.services)).started).toBe(1);
    expect(await turnsOf(fileId)).toHaveLength(1);
    for (const f of never) expect(await turnsOf(f.fileId)).toHaveLength(0);
  });

  it('stops a reading when the business switches AI reading off', async () => {
    const { fileId } = await addFile({ adminId: onId, name: 'brief-2026.pdf', pages: MINUTES });
    const turn = await started(fileId);
    const [admin] = (await call('GET', '/administrations'))
      .json()
      .administrations.filter((a: { id: string }) => a.id === onId);
    const off = await call('POST', `/administrations/${onId}/ai-reading`, {
      expectedVersion: admin.version,
      enabled: false,
      provider: null,
      model: null,
    });
    expect(off.statusCode, off.body).toBe(200);
    const [after] = await turnsOf(fileId);
    expect(after).toMatchObject({ id: turn.id, state: 'cancelled' });
    // The file still waits, for the business's next choice.
    expect((await fileRow(fileId)).readState).toBe('waits_for_ai');
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, fileId)).toEqual({ started: false });
  });

  it('reads the files that came in while AI reading was off once the business switches it on', async () => {
    const unread = (name: string, more: Partial<Parameters<typeof addFile>[0]> = {}) =>
      addFile({ adminId: offId, name, pages: MINUTES, readState: 'unread', ...more });
    const waiting = await unread('brief-van-toen.pdf');
    const own = await unread('aangifte-ib-oud.pdf', { privatePerson: true });
    const tax = await unread('ib-oud.pdf', { kind: 'income_tax_return' });
    const filed = await unread('aangifte-ob-oud.xbrl', { readSource: 'xbrl' });
    const tried = await unread('scan-geprobeerd.pdf');
    await db()
      .update(financeAccountantFiles)
      .set({ problems: [{ code: 'unreadable', at: 'ai:model_failed' }] })
      .where(eq(financeAccountantFiles.id, tried.fileId));
    const kept = await unread('prive-gemaakt.pdf');
    await db()
      .update(financeAccountantFiles)
      .set({ privateAt: new Date(), problems: [{ code: 'private_person', at: null }] })
      .where(eq(financeAccountantFiles.id, kept.fileId));
    const before = await fileRow(waiting.fileId);

    const [admin] = (await call('GET', '/administrations'))
      .json()
      .administrations.filter((a: { id: string }) => a.id === offId);
    const on = await call('POST', `/administrations/${offId}/ai-reading`, {
      expectedVersion: admin.version,
      enabled: true,
      ...CLAUDE,
      where: await shownWhere(),
    });
    expect(on.statusCode, on.body).toBe(200);

    expect(await fileRow(waiting.fileId)).toMatchObject({
      readState: 'waits_for_ai',
      version: before.version + 1,
    });
    for (const f of [own, tax, filed, tried, kept])
      expect((await fileRow(f.fileId)).readState).toBe('unread');
    // The round reads it as any file that waits, and never the others.
    expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, waiting.fileId)).toEqual({
      started: true,
    });
    for (const f of [own, tax, filed, tried, kept]) {
      expect(await maybeStartAccountantAiRead(t.services, TEST_BURROW_ID, f.fileId)).toEqual({
        started: false,
      });
      expect(await turnsOf(f.fileId)).toHaveLength(0);
    }
  });
});
