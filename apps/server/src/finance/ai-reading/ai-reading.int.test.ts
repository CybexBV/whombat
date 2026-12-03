/**
 * Reading receipt photos and unreadable PDFs with AI, opt-in per business (docs/decisions/finance.md):
 * - Off by default per business; owner-only switch with the box's models and where each runs.
 * - Turning AI reading on for Business A runs a quiet `finance_read` turn on Business A's chosen model for receipt
 *   photos and unreadable scanned PDFs, while Business B stays untouched.
 * - What the model sees: ONLY that single document (isolated DispatchContext, MCP lists `finance_document_report`
 *   alone, runner attachment fetch serves ONLY that document and stops when switched off).
 * - Scripted model calls `finance_document_report`: fields are filled and marked `evidence.source === 'ai'`, totals
 *   are checked as the PDF reader checks them, nothing drafts while any field is unconfirmed, and owner
 *   confirmation via `finance.receiptType` or `finance.dossiersUpdateFields`/`finance.dossiersAct` clears unconfirmed
 *   state and allows drafting.
 * - Engine session is forgotten on completion, events carry ids/counts only, and sessions below minor 54 omit new
 *   fields safely.
 * Needs Postgres: administrations, dossiers, dispatches, AI read rows, proposals, and signed events all go through
 * the commit pipeline and database constraints.
 */
import { writeFile } from 'node:fs/promises';
import type { FinanceAdministration, FinanceDossier, FinanceReceiptTyped } from '@whombat/core';
import { FINANCE_AI_READING_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueDispatchToken } from '../../auth/agent-tokens';
import { addTestMember } from '../../channels/testing';
import {
  burrows,
  dispatches,
  events,
  financeAdministrations,
  financeAiReads,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  hermesSessionDrops,
  principals,
} from '../../db/schema/index';
import { buildDispatchContext } from '../../runtime/context';
import { forgetAheadSession } from '../../runtime/sessions';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { mcpClient } from '../../test/mcp';
import { addPersonalAgent } from '../../test/personal';
import { sessionFor } from '../../test/tokens';
import { draftFromDossier } from '../booking/dossiers';
import { dossierForMinor, toFinanceDossier } from '../documents/views';
import { startFinance } from '../start';
import { financeUploadTarget } from '../uploads';
import { toFinanceAdministration } from '../views';
import { financeReadAttachment } from './turn';

const t = useTestServer({ seed: true, app: true, listen: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';

let owner = '';
let memberCookie = '';
let adminAId = '';
let adminBId = '';
let stop: () => void = () => {};
const RUNNER_TOKEN = 'test-runner-token-ai-reading';

const db = () => t.services.db;

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${label}`);
  return value;
}

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

/** Minimal valid JPEG bytes with a distinct comment tag so each uploaded receipt has its own SHA-256. */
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

/** A valid scanned PDF (proper xref + trailer) with zero text layer and one embedded JPEG scan image XObject. */
function scannedPdf(): Buffer {
  const img = uniqueJpeg('scan-page-1');
  const objects: Buffer[] = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
    Buffer.from(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> >>\nendobj\n',
    ),
    Buffer.concat([
      Buffer.from(
        `4 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.byteLength} >>\nstream\n`,
      ),
      img,
      Buffer.from('\nendstream\nendobj\n'),
    ]),
  ];
  const header = Buffer.from('%PDF-1.4\n');
  const parts: Buffer[] = [header];
  let offset = header.byteLength;
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(offset);
    parts.push(obj);
    offset += obj.byteLength;
  }
  const xrefOffset = offset;
  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  ];
  parts.push(Buffer.from(xrefLines.join('')));
  return Buffer.concat(parts);
}

async function access() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed');
  return { burrow, principal: person };
}

async function uploadFile(opts: {
  name: string;
  bytes: Buffer;
  purpose: 'receipt' | 'dossier';
  administrationId: string;
}): Promise<string> {
  const reserved = await call('POST', '/document-uploads', {
    name: opts.name,
    size: opts.bytes.length,
    purpose: opts.purpose,
    administrationId: opts.administrationId,
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const target = await financeUploadTarget(t.services, await access(), reserved.json().upload.id, {
    size: opts.bytes.length,
  });
  await writeFile(target.path, opts.bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  return stored.document.id;
}

async function dossierForDocument(documentId: string): Promise<FinanceDossier> {
  const [link] = await db()
    .select({ dossierId: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, documentId));
  if (!link) throw new Error(`dossier not found for document ${documentId}`);
  const res = await call('GET', `/dossiers/${link.dossierId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().dossier as FinanceDossier;
}

const ADMIN_BASE = {
  legalForm: 'B.V.',
  country: 'NL',
  vatTaxNumber: null,
  tradeNames: [],
  addresses: [{ street: 'Voorbeeldstraat 10', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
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
};

beforeAll(async () => {
  t.services.config.RUNNER_TOKEN = RUNNER_TOKEN;
  t.services.config.WHOMBAT_ALLOW_SCRIPTED = true;
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const memberId = await addTestMember(t, 'Sam', 'ask', IDS.mara);
  memberCookie = (await sessionFor(t.services, memberId)).cookie;
  await addPersonalAgent(t.services, TEST_BURROW_ID, IDS.mara);

  // Register a scripted runner supporting claude, codex and local so readiness checks pass with no real model.
  await t.services.runtime.heartbeat({
    runnerId: 'rnr_scripted_ai',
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
        {
          provider: 'codex',
          state: 'ready',
          version: '1.0.0',
          detail: null,
          models: [
            {
              id: 'gpt-5.4',
              label: 'GPT-5.4',
              description: 'OpenAI GPT-5.4',
              efforts: ['medium'],
              isDefault: true,
            },
          ],
        },
      ],
      checkedAt: new Date().toISOString(),
    },
  });
  await t.services.runtime.claim({
    runnerId: 'rnr_scripted_ai',
    providers: ['claude', 'codex', 'local'],
    engines: ['hermes', 'digger'],
    waitMs: 0,
  });

  // Configure a local network model on the burrow so we can verify local-network `where` metadata too.
  await db()
    .update(burrows)
    .set({
      localModel: {
        baseUrl: 'http://10.100.0.12:11434/v1',
        model: 'qwen2.5-vl-7b',
        label: 'Studio Ollama',
        updatedAt: new Date().toISOString(),
        check: { state: 'ok', at: new Date().toISOString(), models: ['qwen2.5-vl-7b'], detail: null },
      },
    })
    .where(eq(burrows.id, TEST_BURROW_ID));

  stop = startFinance(t.services);

  // Switch Finance on and create two businesses: A (will opt in) and B (stays off).
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const a = await call('POST', '/administrations', {
    ...ADMIN_BASE,
    name: 'Alpha',
    legalName: 'Alpha Voorbeeld B.V.',
    registrationId: '00099911',
    vatId: 'NL000099911B01',
  });
  expect(a.statusCode, a.body).toBe(201);
  adminAId = a.json().administration.id;

  const b = await call('POST', '/administrations', {
    ...ADMIN_BASE,
    name: 'Beta',
    legalName: 'Beta Example B.V.',
    registrationId: '00099922',
    vatId: 'NL000099922B01',
  });
  expect(b.statusCode, b.body).toBe(201);
  adminBId = b.json().administration.id;
});

afterAll(() => {
  stop();
});

describe('Finance AI reading (item 19, opt-in per business)', () => {
  it('starts off by default per business, lists box models with where they run, and is owner-only', async () => {
    const list = await call('GET', '/administrations');
    expect(list.statusCode).toBe(200);
    const admins = list.json().administrations as FinanceAdministration[];
    expect(admins.find((a) => a.id === adminAId)?.aiReading).toEqual({
      enabled: false,
      provider: null,
      model: null,
    });
    expect(admins.find((a) => a.id === adminBId)?.aiReading).toEqual({
      enabled: false,
      provider: null,
      model: null,
    });

    const modelsRes = await call('GET', '/ai-reading/models');
    expect(modelsRes.statusCode).toBe(200);
    const { models } = modelsRes.json() as {
      models: {
        provider: string;
        model: string;
        ready: boolean;
        where: { kind: string; host: string | null; label: string | null };
      }[];
    };
    const local = models.find((m) => m.provider === 'local' && m.model === 'qwen2.5-vl-7b');
    const claude = models.find((m) => m.provider === 'claude' && m.model === 'sonnet');
    expect(local).toMatchObject({
      ready: true,
      where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.12:11434' },
    });
    expect(claude).toMatchObject({
      ready: true,
      where: { kind: 'cloud', label: 'Anthropic', host: null },
    });

    // Member is refused everywhere.
    expect((await call('GET', '/ai-reading/models', undefined, memberCookie)).statusCode).toBe(403);
    expect(
      (
        await call(
          'POST',
          `/administrations/${adminAId}/ai-reading`,
          { expectedVersion: 1, enabled: true, provider: 'local', model: 'qwen2.5-vl-7b' },
          memberCookie,
        )
      ).statusCode,
    ).toBe(403);

    // Owner enables AI reading for Business A on the local network model (Business B remains OFF).
    const enableA = await call('POST', `/administrations/${adminAId}/ai-reading`, {
      expectedVersion: 1,
      enabled: true,
      provider: 'local',
      model: 'qwen2.5-vl-7b',
    });
    expect(enableA.statusCode, enableA.body).toBe(200);
    expect(enableA.json().administration.aiReading).toEqual({
      enabled: true,
      provider: 'local',
      model: 'qwen2.5-vl-7b',
    });
  });

  it('does NOT run AI reading for a business whose switch is off', async () => {
    const docId = await uploadFile({
      name: 'beta-receipt.jpg',
      bytes: uniqueJpeg('beta-receipt'),
      purpose: 'receipt',
      administrationId: adminBId,
    });
    const dossier = await dossierForDocument(docId);
    expect(dossier.administrationId).toBe(adminBId);
    expect(dossier.aiRead).toBeUndefined();

    const turns = await db().select().from(financeAiReads).where(eq(financeAiReads.dossierId, dossier.id));
    expect(turns).toHaveLength(0);
  });

  it('runs an isolated quiet turn for a receipt photo in Business A, fills AI-marked fields, drafts nothing until owner confirms, and drops its session', async () => {
    const fuelBytes = uniqueJpeg('alpha-fuel');
    const docId = await uploadFile({
      name: 'alpha-fuel.jpg',
      bytes: fuelBytes,
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    expect(dossier.aiRead?.status).toBe('reading');
    expect(dossier.aiRead?.provider).toBe('local');
    expect(dossier.aiRead?.model).toBe('qwen2.5-vl-7b');

    const [readRow] = await db()
      .select()
      .from(financeAiReads)
      .where(eq(financeAiReads.dossierId, dossier.id));
    const dispatchId = must(readRow?.dispatchId, 'dispatchId');
    const [dispatchRow] = await db().select().from(dispatches).where(eq(dispatches.id, dispatchId));
    const dispatch = must(dispatchRow, 'dispatch');
    expect(dispatch).toMatchObject({
      trigger: 'finance_read',
      state: 'queued',
      runtime: { provider: 'local', model: 'qwen2.5-vl-7b' },
    });

    // What the model sees: ONLY this single document, zero other books / notes / vault / conversations.
    const ctx = await buildDispatchContext(t.services, dispatch);
    expect(ctx.window).toEqual([]);
    expect(ctx.thread).toBeNull();
    expect(ctx.trigger).toBeNull();
    expect(ctx.facts).toEqual([]);
    expect(ctx.notes).toBeNull();
    expect(ctx.vault).toBeNull();
    expect(ctx.files).toBeNull();
    expect(ctx.connections).toBeUndefined();
    expect(ctx.onBehalfOf).toBeNull();
    expect(ctx.pastSessions).toBe(false);
    expect(ctx.memoryWrites).toBe(false);
    expect(ctx.session).toBeNull();
    expect(ctx.localModel?.model).toBe('qwen2.5-vl-7b');
    expect(ctx.financeRead).toMatchObject({
      dossierId: dossier.id,
      isReceipt: true,
      fileName: 'alpha-fuel.jpg',
      baseCurrency: 'EUR',
    });
    expect(ctx.attachments).toHaveLength(1);
    const firstAtt = must(ctx.attachments[0], 'first attachment');
    expect(firstAtt).toMatchObject({
      kind: 'image',
      contentType: 'image/jpeg',
      name: 'alpha-fuel.jpg',
    });

    // Runner attachment helper serves ONLY that single document's bytes and refuses anything else.
    const served = await financeReadAttachment(t.services, dispatch, firstAtt.id);
    expect(served?.bytes.equals(fuelBytes)).toBe(true);
    expect(await financeReadAttachment(t.services, dispatch, 'att_other_file_123')).toBeNull();

    // Scripted model connects to MCP with this dispatch's token: sees ONLY finance_document_report.
    const token = await issueDispatchToken(t.services, dispatch.id);
    const mcp = await mcpClient(t.baseUrl, token.token);
    try {
      const names = (await mcp.client.listTools()).tools.map((x) => x.name);
      expect(names).toEqual(['finance_document_report']);
      // Other tools (chat posting, reading other books) are refused.
      expect(
        (await mcp.call('post_message', { conversationId: dispatch.conversationId, text: 'hi' })).isError,
      ).toBe(true);
      expect((await mcp.call('finance_overview', {})).isError).toBe(true);

      // Scripted model reports the receipt fields.
      const res = await mcp.call('finance_document_report', {
        receipt: {
          shop: 'Tankstation Voorbeeld',
          date: '2026-03-18',
          total: 6050,
          vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
          bought: 'fuel',
          shopAddress: true,
          abroad: false,
        },
        fieldPages: { 'supplier.name': 1, totalGross: 1 },
      });
      expect(res).toMatchObject({ isError: false, body: { status: 'ok', stored: true } });

      // Calling twice is refused.
      expect((await mcp.call('finance_document_report', { unreadable: true })).isError).toBe(true);
    } finally {
      await mcp.close();
    }

    await t.services.background.settle();

    // Verify dossier: every filled field is marked `'ai'`, receipt suggestions are stored, `receipt` is still unset,
    // status stays `needs_review` and ZERO proposals were drafted!
    const afterAi = (await call('GET', `/dossiers/${dossier.id}`)).json().dossier as FinanceDossier;
    expect(afterAi.status).toBe('needs_review');
    expect(afterAi.receipt).toBeUndefined();
    expect(afterAi.proposalId).toBeNull();
    expect(afterAi.fields.supplier.name).toBe('Tankstation Voorbeeld');
    expect(afterAi.fields.totalGross).toBe(6050);
    expect(afterAi.fields.totalVat).toBe(1050);
    expect(afterAi.fields.totalNet).toBe(5000);
    expect(afterAi.evidence['supplier.name']?.source).toBe('ai');
    expect(afterAi.evidence.totalGross?.source).toBe('ai');
    expect(afterAi.aiRead?.status).toBe('done');
    expect(afterAi.aiRead?.totalsCheck).toBe('ok');
    expect(afterAi.aiRead?.receipt?.bought).toBe('fuel');
    expect(afterAi.aiRead?.unconfirmedFields.length).toBeGreaterThan(0);

    // Defense-in-depth: booking refuses to draft directly while unconfirmed AI fields exist.
    const [rawDossier] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossier.id));
    const draftAttempt = await db().transaction((tx) =>
      draftFromDossier(
        tx,
        { burrow: { id: TEST_BURROW_ID, timeZone: 'Europe/Amsterdam' } as never, now: new Date() },
        must(rawDossier, 'rawDossier'),
        'rule',
      ),
    );
    expect('missing' in draftAttempt).toBe(true);

    const proposalsBefore = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.dossierId, dossier.id));
    expect(proposalsBefore).toHaveLength(0);

    // Backward-compat view below minor 54 omits `aiReading` and `aiRead` and maps `'ai'` evidence to `'assistant'`.
    const oldView = dossierForMinor(afterAi, FINANCE_AI_READING_MINOR - 1);
    expect(oldView.aiRead).toBeUndefined();
    expect(oldView.evidence['supplier.name']?.source).toBe('assistant');

    const [adminRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminAId));
    expect(
      toFinanceAdministration(must(adminRow, 'adminRow'), FINANCE_AI_READING_MINOR - 1).aiReading,
    ).toBeUndefined();

    // Owner confirms via 1c's `finance.receiptType` -> marks fields `person`, clears AI suggestions, and drafts!
    const confirmedReceipt: FinanceReceiptTyped = {
      shop: 'Tankstation Voorbeeld',
      date: '2026-03-18',
      total: 6050,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
      bought: 'fuel',
      shopAddress: true,
      abroad: false,
      typingSeconds: 8,
    };
    const typedRes = await call('POST', '/receipts', {
      administrationId: adminAId,
      dossierId: dossier.id,
      expectedVersion: afterAi.version,
      receipt: confirmedReceipt,
    });
    expect(typedRes.statusCode, typedRes.body).toBe(200);
    const confirmedDossier = typedRes.json().dossier as FinanceDossier;
    expect(confirmedDossier.receipt?.shop).toBe('Tankstation Voorbeeld');
    expect(confirmedDossier.evidence['supplier.name']?.source).toBe('person');
    expect(confirmedDossier.aiRead?.unconfirmedFields).toEqual([]);
    expect(confirmedDossier.aiRead?.receipt).toBeNull();
    expect(typedRes.json().proposal).not.toBeNull();

    // Verify engine session drop on `finance_read` completion.
    await db()
      .update(dispatches)
      .set({ state: 'done', providerSessionId: 'hermes:fin-session-42', finishedAt: new Date() })
      .where(eq(dispatches.id, dispatch.id));
    await t.services.pipeline.transactAccount(async (tx, session) => {
      await forgetAheadSession(
        { tx, services: t.services, background: session.background.bind(session), now: new Date() },
        dispatch.id,
        'hermes:fin-session-42',
      );
    });
    const drops = await db()
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'fin-session-42'));
    expect(drops).toHaveLength(1);
  });

  it('extracts scanned PDF page images, catches totals mismatches, and only drafts after owner confirms', async () => {
    const docId = await uploadFile({
      name: 'scanned-invoice.pdf',
      bytes: scannedPdf(),
      purpose: 'dossier',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    // Unreadable PDF uploaded inside Business A automatically started a quiet AI read.
    expect(dossier.aiRead?.status).toBe('reading');

    const [readRow] = await db()
      .select()
      .from(financeAiReads)
      .where(eq(financeAiReads.dossierId, dossier.id));
    const [dispatchRow] = await db()
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, must(readRow?.dispatchId, 'scanned dispatchId')));
    const dispatch = must(dispatchRow, 'scanned dispatch');

    // Context carries the extracted JPEG page image (`kind: 'image'`), so every vision model can see the scanned PDF.
    const ctx = await buildDispatchContext(t.services, dispatch);
    expect(ctx.attachments).toHaveLength(1);
    expect(ctx.attachments[0]).toMatchObject({
      kind: 'image',
      contentType: 'image/jpeg',
      name: 'page-1.jpg',
    });

    // Scripted model reports figures that DO NOT add up (10000 + 2100 !== 13000 -> sums check).
    const token = await issueDispatchToken(t.services, dispatch.id);
    const mcp = await mcpClient(t.baseUrl, token.token);
    try {
      await mcp.call('finance_document_report', {
        kind: 'purchase_invoice',
        fields: {
          documentType: 'invoice',
          invoiceNumber: 'SCAN-2026-009',
          issueDate: '2026-03-19',
          currency: 'EUR',
          supplier: { name: 'Drukkerij Voorbeeld B.V.', vatId: 'NL000099988B01' },
          buyer: { name: 'Alpha Voorbeeld B.V.', vatId: 'NL000099911B01' },
          totalNet: 10000,
          totalVat: 2100,
          totalGross: 13000,
        },
      });
    } finally {
      await mcp.close();
    }
    await t.services.background.settle();

    const afterMismatch = (await call('GET', `/dossiers/${dossier.id}`)).json().dossier as FinanceDossier;
    expect(afterMismatch.status).toBe('needs_review');
    expect(afterMismatch.aiRead?.totalsCheck).toBe('sums_mismatch');
    expect(afterMismatch.checks.find((c) => c.id === 'sums')?.ok).toBe(false);
    expect(afterMismatch.questions.some((q) => q.reason === 'amounts_mismatch' && q.status === 'open')).toBe(
      true,
    );
    expect(afterMismatch.proposalId).toBeNull();

    // Owner routes dossier into Business A (still in staging because AI never silently routes) and fixes totalGross
    // with `confirmAi: true` -> confirms all AI fields, clears mismatch, becomes ready and drafts!
    const routed = await call('POST', `/dossiers/${dossier.id}/route`, {
      expectedVersion: afterMismatch.version,
      administrationId: adminAId,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    const routedDossier = routed.json().dossier as FinanceDossier;
    expect(routedDossier.status).toBe('needs_review');

    const fixed = await call('PATCH', `/dossiers/${dossier.id}/fields`, {
      expectedVersion: routedDossier.version,
      kind: 'purchase_invoice',
      confirmAi: true,
      fields: {
        ...routedDossier.fields,
        totalGross: 12100,
        vat: [{ rate: '21', base: 10000, vat: 2100, vatCode: null }],
      },
    });
    expect(fixed.statusCode, fixed.body).toBe(200);
    await t.services.background.settle();

    const finalDossier = (await call('GET', `/dossiers/${dossier.id}`)).json().dossier as FinanceDossier;
    expect(finalDossier.evidence['supplier.name']?.source).toBe('person');
    expect(finalDossier.aiRead?.unconfirmedFields).toEqual([]);
    expect(['ready', 'proposed']).toContain(finalDossier.status);
    expect(finalDossier.proposalId).not.toBeNull();

    // Signed audit events never carry amounts, supplier names, or IBANs.
    const aiEvents = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'finance.ai_read_done')))
      .orderBy(desc(events.createdAt));
    expect(aiEvents.length).toBeGreaterThanOrEqual(2);
    const serialized = JSON.stringify(aiEvents.map((e) => e.payload));
    expect(serialized).not.toContain('Tankstation');
    expect(serialized).not.toContain('Drukkerij');
    expect(serialized).not.toContain('6050');
    expect(serialized).not.toContain('13000');

    // Keep toFinanceDossier import verified.
    expect(toFinanceDossier).toBeDefined();
  });

  it('cancels queued reads and refuses document fetch when switched off, supports manual retry, and never falls back to another provider', async () => {
    const docId = await uploadFile({
      name: 'alpha-lunch.jpg',
      bytes: uniqueJpeg('alpha-lunch'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    expect(dossier.aiRead?.status).toBe('reading');

    const [readRow] = await db()
      .select()
      .from(financeAiReads)
      .where(eq(financeAiReads.dossierId, dossier.id));
    const lunchDispatchId = must(readRow?.dispatchId, 'lunch dispatchId');
    const [dispatchBeforeRow] = await db()
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, lunchDispatchId));
    const dispatchBefore = must(dispatchBeforeRow, 'dispatchBefore');
    expect(dispatchBefore.state).toBe('queued');

    // Turning Business A's switch OFF cancels the queued read and stops attachment delivery immediately.
    const adminRow = (await call('GET', '/administrations'))
      .json()
      .administrations.find((a: FinanceAdministration) => a.id === adminAId) as FinanceAdministration;
    const disableA = await call('POST', `/administrations/${adminAId}/ai-reading`, {
      expectedVersion: adminRow.version,
      enabled: false,
      provider: 'local',
      model: 'qwen2.5-vl-7b',
    });
    expect(disableA.statusCode, disableA.body).toBe(200);

    const [dispatchAfter] = await db().select().from(dispatches).where(eq(dispatches.id, lunchDispatchId));
    expect(dispatchAfter?.state).toBe('cancelled');
    expect(await financeReadAttachment(t.services, dispatchBefore, `fai_${dossier.id}`)).toBeNull();

    // Re-enable Business A on `claude` while runner only advertises `local` -> refuses with provider_not_ready,
    // never silently falls back to `local`.
    const enableClaude = await call('POST', `/administrations/${adminAId}/ai-reading`, {
      expectedVersion: disableA.json().administration.version,
      enabled: true,
      provider: 'claude',
      model: 'sonnet',
    });
    expect(enableClaude.statusCode, enableClaude.body).toBe(200);

    await t.services.runtime.claim({
      runnerId: 'rnr_scripted_ai',
      providers: ['local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });

    const refreshed = (await call('GET', `/dossiers/${dossier.id}`)).json().dossier as FinanceDossier;
    // Stale version returns 409.
    const stale = await call('POST', `/dossiers/${dossier.id}/ai-read`, {
      expectedVersion: refreshed.version - 1,
    });
    expect(stale.statusCode).toBe(409);

    // Current version records `provider_not_ready` and queues zero fallback dispatches.
    const retryNotReady = await call('POST', `/dossiers/${dossier.id}/ai-read`, {
      expectedVersion: refreshed.version,
    });
    expect(retryNotReady.statusCode, retryNotReady.body).toBe(200);
    expect(retryNotReady.json().dossier.aiRead).toMatchObject({
      status: 'failed',
      problem: 'provider_not_ready',
      provider: 'claude',
      model: 'sonnet',
    });

    // Once `claude` is ready again, manual retry queues a `claude` turn (still never another provider).
    await t.services.runtime.claim({
      runnerId: 'rnr_scripted_ai',
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    const retryReady = await call('POST', `/dossiers/${dossier.id}/ai-read`, {
      expectedVersion: retryNotReady.json().dossier.version,
    });
    expect(retryReady.statusCode, retryReady.body).toBe(200);
    expect(retryReady.json().dossier.aiRead).toMatchObject({
      status: 'reading',
      provider: 'claude',
      model: 'sonnet',
    });
  });
});
