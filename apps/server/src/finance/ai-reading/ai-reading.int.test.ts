/**
 * Reading receipt photos and unreadable PDFs with AI, opt-in per business (docs/decisions/finance.md):
 * - Off by default per business; owner-only switch with the box's models and where each takes a document; the owner
 *   agrees to that route, and a changed route pauses reads until the owner picks the model again.
 * - Turning AI reading on for Business A runs a quiet `finance_read` turn on Business A's chosen model for receipt
 *   photos and unreadable scanned PDFs, while Business B stays untouched. The turn is private from its start.
 * - What the model sees: ONLY that single document (isolated DispatchContext, MCP lists `finance_document_report`
 *   alone, the runner's attachment fetch serves only that document's files, by the ids the context advertises).
 * - The owner's consent is checked when the turn starts, at each file and at the report: another model, a move to
 *   another business or a private mark stops queued and running reads.
 * - What the model reports stays apart from the dossier's fields and evidence as suggestions: no counterparty is made
 *   or changed, nothing plans or drafts from them, an older app's “Looks right” never takes them, and a receipt is
 *   confirmed through Type receipt only.
 * Needs Postgres: administrations, dossiers, dispatches, AI read rows, counterparties, proposals and signed events all
 * go through the commit pipeline and database constraints.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { ATTACHMENT_LIMITS } from '@whombat/agent-runtime';
import {
  type FinanceAdministration,
  type FinanceDossier,
  type FinanceReceiptTyped,
  type JsonObject,
  topics,
} from '@whombat/core';
import { FINANCE_AI_READING_MINOR, FINANCE_BUSINESS_STOP_MINOR } from '@whombat/protocol/session';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { issueDispatchToken } from '../../auth/agent-tokens';
import { addTestMember } from '../../channels/testing';
import {
  accounts as authAccounts,
  burrows,
  dispatches,
  events,
  financeAiReads,
  financeCounterparties,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
  hermesSessionDrops,
  principals,
} from '../../db/schema/index';
import { useLocalModelNetForTests } from '../../local-model/check';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { buildDispatchContext } from '../../runtime/context';
import { forgetAheadSession } from '../../runtime/sessions';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { mcpClient } from '../../test/mcp';
import { minimalPdfPages } from '../../test/pdf';
import { addPersonalAgent } from '../../test/personal';
import { waitFor } from '../../test/runner';
import { sessionFor } from '../../test/tokens';
import { financeArchive, storeDocument } from '../archive';
import { askDossierAct } from '../assistant/cards';
import { draftFromDossier } from '../booking/dossiers';
import { normalizeCounterpartyName } from '../counterparties';
import { readWaitingDocuments } from '../documents/process';
import { readStoredAgain } from '../documents/read-again';
import { dossierForMinor } from '../documents/views';
import { financeCommand } from '../module';
import { receiptTyping } from '../receipts/typing';
import { startFinance } from '../start';
import { financeUploadTarget } from '../uploads';
import { FINANCE_AI_READ_MAX_MS } from './limits';
import { disposeReadScan, scansKept } from './scan-cache';
import { FinanceReadRefused, financeReadAttachment, financeReadOriginalAttId } from './turn';
import { resumeWaitingAiReads, tidyFinanceAiReads } from './watch';

const t = useTestServer({ seed: true, app: true, listen: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';

let owner = '';
let memberCookie = '';
let adminAId = '';
let adminBId = '';
let ownerAccount: typeof authAccounts.$inferSelect;
let stop: () => void = () => {};
const RUNNER_TOKEN = 'test-runner-token-ai-reading';
const RUNNER = 'rnr_scripted_ai';
const LOCAL = { provider: 'local', model: 'qwen2.5-vl-7b' } as const;
const OLD = FINANCE_AI_READING_MINOR - 1;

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

const routeById = new Map(ROUTES.map((r) => [r.endpoint.id as string, r]));

/** An endpoint as an app speaking `minor` calls it over the session (`runApiHandler`). */
async function apiAt<R = Record<string, unknown>>(
  id: string,
  minor: number,
  input: { params?: Record<string, string>; body?: unknown },
): Promise<R> {
  const def = must(routeById.get(id), id);
  const result = await runApiHandler(
    t.services,
    def,
    id,
    ownerAccount,
    { params: { burrow: 'burrow-hq', ...(input.params ?? {}) }, query: {}, body: input.body },
    minor,
  );
  return result.body as R;
}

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

/**
 * A valid scanned PDF (proper xref + trailer) with zero text layer and one page picture per page, each page's content
 * drawing it; `undrawn` pages name their picture but never draw it, the way a page of shared resources does. `fax`
 * encodes every picture the way fax scanners do (CCITT), which no model is given; `pad` adds that many bytes the pages
 * never use.
 */
function scannedPdf(
  tag: string,
  pages = 1,
  undrawn: number[] = [],
  { fax = false, pad = 0 }: { fax?: boolean; pad?: number } = {},
): Buffer {
  const objects: Buffer[] = [];
  const pageRefs = Array.from({ length: pages }, (_, i) => `${3 + i * 3} 0 R`).join(' ');
  objects.push(Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'));
  objects.push(Buffer.from(`2 0 obj\n<< /Type /Pages /Kids [${pageRefs}] /Count ${pages} >>\nendobj\n`));
  for (let i = 0; i < pages; i++) {
    const img = uniqueJpeg(`${tag}-page-${i + 1}`);
    const draws = Buffer.from(undrawn.includes(i + 1) ? 'q Q' : 'q 612 0 0 792 0 0 cm /Im0 Do Q');
    objects.push(
      Buffer.from(
        `${3 + i * 3} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${4 + i * 3} 0 R >> >> /Contents ${5 + i * 3} 0 R >>\nendobj\n`,
      ),
    );
    objects.push(
      Buffer.concat([
        Buffer.from(
          fax
            ? `${4 + i * 3} 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 800 /Rows 1200 >> /Length ${img.byteLength} >>\nstream\n`
            : `${4 + i * 3} 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.byteLength} >>\nstream\n`,
        ),
        img,
        Buffer.from('\nendstream\nendobj\n'),
      ]),
    );
    objects.push(
      Buffer.concat([
        Buffer.from(`${5 + i * 3} 0 obj\n<< /Length ${draws.byteLength} >>\nstream\n`),
        draws,
        Buffer.from('\nendstream\nendobj\n'),
      ]),
    );
  }
  if (pad > 0) {
    const n = objects.length + 1;
    objects.push(
      Buffer.concat([
        Buffer.from(`${n} 0 obj\n<< /Length ${pad} >>\nstream\n`),
        Buffer.alloc(pad, 0x20),
        Buffer.from('\nendstream\nendobj\n'),
      ]),
    );
  }
  const header = Buffer.from('%PDF-1.4\n');
  const parts: Buffer[] = [header];
  let offset = header.byteLength;
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(offset);
    parts.push(obj);
    offset += obj.byteLength;
  }
  parts.push(
    Buffer.from(
      [
        `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
        ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
      ].join(''),
    ),
  );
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
  return (await sendUp(opts)).documentId;
}

/** Sends a file up as the apps do: its upload, and the document the archive keeps it as (one per file). */
async function sendUp(
  opts: { name: string; bytes: Buffer; purpose: 'receipt' | 'dossier'; administrationId: string },
  { settle = true } = {},
): Promise<{ uploadId: string; documentId: string }> {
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
  if (settle) await t.services.background.settle();
  return { uploadId: reserved.json().upload.id, documentId: stored.document.id };
}

/** Stores bytes as if mail intake had found them in a message (only for this test). */
const storeMailed = financeCommand({
  name: 'test_store_mailed_ai_document',
  schema: z.object({
    staged: z.object({ token: z.string(), size: z.number(), sha256: z.string() }),
    mediaType: z.string(),
    name: z.string(),
    ref: z.record(z.string(), z.unknown()),
  }),
  async apply(tx, ctx, input) {
    const { document } = await storeDocument(
      tx,
      ctx,
      { staged: input.staged, mediaType: input.mediaType, name: input.name },
      { kind: 'mail', ref: input.ref as JsonObject },
    );
    return document.id;
  },
});

async function mailed(name: string, bytes: Uint8Array, ref: JsonObject): Promise<string> {
  const staged = await financeArchive(t.services).stage([bytes], name);
  const result = await t.commit(IDS.mara, storeMailed, {
    staged: staged.staged,
    mediaType: staged.mediaType,
    name,
    ref: { ...ref, name },
  });
  if (result.status !== 'ok') throw new Error('not stored');
  await t.services.background.settle();
  return result.result;
}

/** The fixture UBL invoice, numbered and addressed to business A. */
async function ublFor(number: string): Promise<Buffer> {
  const xml = await readFile(new URL('../formats/fixtures/ubl-invoice.xml', import.meta.url), 'utf8');
  return Buffer.from(
    xml
      .replaceAll('INV-2026-0042', number)
      .replaceAll('NL000099998B57', 'NL000099911B01')
      .replaceAll('00099998', '00099911'),
  );
}

/** Whether each of the document's uploads counts, by upload: false once the owner dropped it. */
async function uploadsCounting(documentId: string): Promise<Record<string, boolean>> {
  const rows = await db()
    .select({ sourceRef: financeDocumentSources.sourceRef })
    .from(financeDocumentSources)
    .where(eq(financeDocumentSources.documentId, documentId));
  return Object.fromEntries(rows.map((r) => [String(r.sourceRef.uploadId), r.sourceRef.dropped !== true]));
}

/** The parts of every `home.changed` the owner gets from now on. */
function homeChanged() {
  const parts: string[][] = [];
  const stop = t.services.bus.onFrame((frame) => {
    if (frame.topic === topics.me(IDS.mara) && frame.event.type === 'home.changed')
      parts.push([...frame.event.parts]);
  });
  return { parts, stop };
}

async function dossierForDocument(documentId: string): Promise<FinanceDossier> {
  const [link] = await db()
    .select({ dossierId: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, documentId));
  if (!link) throw new Error(`dossier not found for document ${documentId}`);
  return getDossier(link.dossierId);
}

async function getDossier(id: string): Promise<FinanceDossier> {
  const res = await call('GET', `/dossiers/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().dossier as FinanceDossier;
}

/** The read and the turn of a dossier's newest AI read. */
async function readOf(dossierId: string) {
  const [read] = await db()
    .select()
    .from(financeAiReads)
    .where(eq(financeAiReads.dossierId, dossierId))
    .orderBy(desc(financeAiReads.startedAt))
    .limit(1);
  const r = must(read, 'read');
  const [dispatch] = await db()
    .select()
    .from(dispatches)
    .where(eq(dispatches.id, must(r.dispatchId, 'dispatchId')));
  return { read: r, dispatch: must(dispatch, 'dispatch') };
}

async function adminOf(id: string): Promise<FinanceAdministration> {
  return (await call('GET', '/administrations'))
    .json()
    .administrations.find((a: FinanceAdministration) => a.id === id) as FinanceAdministration;
}

/** Where a model takes a document, as Settings shows it before the owner agrees. */
async function shownWhere(provider: string | null, model: string | null): Promise<unknown> {
  const { models } = (await call('GET', '/ai-reading/models')).json() as {
    models: { provider: string; model: string; where: unknown }[];
  };
  return models.find((m) => m.provider === provider && m.model === model)?.where ?? null;
}

/** Saves a business's AI reading as Settings does: switching on carries the place the owner was shown. */
async function setAiReading(
  id: string,
  body: { enabled: boolean; provider: string | null; model: string | null },
): Promise<FinanceAdministration> {
  const res = await call('POST', `/administrations/${id}/ai-reading`, {
    expectedVersion: (await adminOf(id)).version,
    ...body,
    ...(body.enabled ? { where: await shownWhere(body.provider, body.model) } : {}),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().administration as FinanceAdministration;
}

/** Puts every other queued turn aside, so a claim gets this one. */
async function onlyQueued(dispatchId: string): Promise<void> {
  await db()
    .update(dispatches)
    .set({ state: 'cancelled', cancelReason: 'cancelled', finishedAt: new Date() })
    .where(and(eq(dispatches.state, 'queued'), ne(dispatches.id, dispatchId)));
}

/**
 * Reports through the turn's own MCP connection, as the model does. A turn that ended has no live token any more: its
 * report is refused at the door then (`refused`).
 */
async function report(
  dispatchId: string,
  input: Record<string, unknown>,
): Promise<{ isError: boolean; body?: unknown; refused?: true }> {
  const token = await issueDispatchToken(t.services, dispatchId);
  let mcp: Awaited<ReturnType<typeof mcpClient>>;
  try {
    mcp = await mcpClient(t.baseUrl, token.token);
  } catch (err) {
    if (String(err).includes('live agent token')) return { isError: true, refused: true };
    throw err;
  }
  try {
    return await mcp.call('finance_document_report', input);
  } catch (err) {
    if (String(err).includes('live agent token')) return { isError: true, refused: true };
    throw err;
  } finally {
    await mcp.close();
  }
}

/** The local model's address, as the burrow keeps it. */
async function setLocalModel(baseUrl: string): Promise<void> {
  await db()
    .update(burrows)
    .set({
      localModel: {
        baseUrl,
        model: LOCAL.model,
        label: 'Studio Ollama',
        updatedAt: new Date().toISOString(),
        check: { state: 'ok', at: new Date().toISOString(), models: [LOCAL.model], detail: null },
      },
    })
    .where(eq(burrows.id, TEST_BURROW_ID));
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

const RUNNER_MODELS = {
  hermes: { ready: true, version: '0.1.0 (scripted)', problem: null, detail: null },
  providers: [
    {
      provider: 'claude',
      state: 'ready',
      version: '1.0.0',
      detail: null,
      models: [
        { id: 'sonnet', label: 'Sonnet', description: 'Claude Sonnet', efforts: ['medium'], isDefault: true },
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
} as const;

beforeAll(async () => {
  t.services.config.RUNNER_TOKEN = RUNNER_TOKEN;
  t.services.config.WHOMBAT_ALLOW_SCRIPTED = true;
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const memberId = await addTestMember(t, 'Sam', 'ask', IDS.mara);
  memberCookie = (await sessionFor(t.services, memberId)).cookie;
  await addPersonalAgent(t.services, TEST_BURROW_ID, IDS.mara);
  const [mara] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  const [acc] = await db()
    .select()
    .from(authAccounts)
    .where(eq(authAccounts.id, must(mara?.accountId, 'mara account')));
  ownerAccount = must(acc, 'owner account');

  // A scripted runner with claude, codex and local, so readiness checks pass with no real model.
  await t.services.runtime.heartbeat({
    runnerId: RUNNER,
    active: [],
    status: { ...RUNNER_MODELS, checkedAt: new Date().toISOString() } as never,
  });
  await t.services.runtime.claim({
    runnerId: RUNNER,
    providers: ['claude', 'codex', 'local'],
    engines: ['hermes', 'digger'],
    waitMs: 0,
  });

  // The custom model on the owner's network; `models.example.com` stands for one on the public internet.
  useLocalModelNetForTests(t.services, {
    resolve: async (host) => {
      if (host === 'models.example.com') return [{ address: '172.32.0.10', family: 4 }];
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    },
  });
  await setLocalModel('http://10.100.0.12:11434/v1');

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

const LOCAL_ROUTE = {
  kind: 'local',
  label: 'Studio Ollama',
  host: 'http://10.100.0.12:11434/v1',
  id: 'http://10.100.0.12:11434/v1',
};

describe('Finance AI reading (item 19, opt-in per business)', () => {
  it('starts off by default per business, lists box models with where they take a document, and is owner-only', async () => {
    expect((await adminOf(adminAId)).aiReading).toEqual({ enabled: false, provider: null, model: null });
    expect((await adminOf(adminBId)).aiReading).toEqual({ enabled: false, provider: null, model: null });

    const modelsRes = await call('GET', '/ai-reading/models');
    expect(modelsRes.statusCode).toBe(200);
    const { models } = modelsRes.json() as {
      models: { provider: string; model: string; ready: boolean; where: Record<string, unknown> | null }[];
    };
    expect(models.find((m) => m.provider === 'local' && m.model === LOCAL.model)).toMatchObject({
      ready: true,
      where: LOCAL_ROUTE,
    });
    expect(models.find((m) => m.provider === 'claude' && m.model === 'sonnet')).toMatchObject({
      ready: true,
      where: { kind: 'cloud', label: 'Anthropic', host: null },
    });

    // A member is refused everywhere.
    expect((await call('GET', '/ai-reading/models', undefined, memberCookie)).statusCode).toBe(403);
    expect(
      (
        await call(
          'POST',
          `/administrations/${adminAId}/ai-reading`,
          { expectedVersion: 1, enabled: true, ...LOCAL },
          memberCookie,
        )
      ).statusCode,
    ).toBe(403);

    // Switching on with a place the owner wasn't shown (stale, or none) is refused with where it goes now.
    for (const where of [
      undefined,
      { ...LOCAL_ROUTE, host: 'http://10.100.0.99:11434/v1', id: 'http://10.100.0.99:11434/v1' },
    ]) {
      const stale = await call('POST', `/administrations/${adminAId}/ai-reading`, {
        expectedVersion: 1,
        enabled: true,
        ...LOCAL,
        ...(where ? { where } : {}),
      });
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json().error.details).toMatchObject({ code: 'ai_route_changed', where: LOCAL_ROUTE });
    }
    expect((await adminOf(adminAId)).aiReading?.enabled).toBe(false);

    // The owner switches Business A on with the model on their network: that route is what they agreed to.
    const a = await setAiReading(adminAId, { enabled: true, ...LOCAL });
    expect(a.aiReading).toEqual({ enabled: true, ...LOCAL, where: LOCAL_ROUTE });
    // An older app never sees the setting.
    const old = await apiAt<{ administrations: FinanceAdministration[] }>(
      'finance.administrationsList',
      OLD,
      {},
    );
    expect(old.administrations.find((x) => x.id === adminAId)?.aiReading).toBeUndefined();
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
    expect(
      await db().select().from(financeAiReads).where(eq(financeAiReads.dossierId, dossier.id)),
    ).toHaveLength(0);
  });

  it('reads one receipt photo in a private quiet turn and keeps what it read apart until the owner types the receipt', async () => {
    const fuelBytes = uniqueJpeg('alpha-fuel');
    const docId = await uploadFile({
      name: 'alpha-fuel.jpg',
      bytes: fuelBytes,
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    expect(dossier.aiRead).toMatchObject({ status: 'reading', ...LOCAL });

    const { read, dispatch } = await readOf(dossier.id);
    // Private from its creation: its failure, activity and logs keep kinds and counts only.
    expect(dispatch).toMatchObject({
      trigger: 'finance_read',
      state: 'queued',
      finance: true,
      runtime: { provider: 'local', model: LOCAL.model },
    });
    expect(read.route).toEqual(LOCAL_ROUTE);

    // What the model sees: ONLY this single document, nothing of the books, notes, memory or past sessions.
    const ctx = await buildDispatchContext(t.services, dispatch);
    expect(ctx.window).toEqual([]);
    expect(ctx.thread).toBeNull();
    expect(ctx.facts).toEqual([]);
    expect(ctx.notes).toBeNull();
    expect(ctx.vault).toBeNull();
    expect(ctx.files).toBeNull();
    expect(ctx.onBehalfOf).toBeNull();
    expect(ctx.pastSessions).toBe(false);
    expect(ctx.memoryWrites).toBe(false);
    expect(ctx.session).toBeNull();
    expect(ctx.commands).toBeNull();
    expect(ctx.localModel?.model).toBe(LOCAL.model);
    expect(ctx.financeRead).toMatchObject({
      dossierId: dossier.id,
      isReceipt: true,
      fileName: 'alpha-fuel.jpg',
    });
    expect(ctx.attachments).toHaveLength(1);
    const att = must(ctx.attachments[0], 'attachment');
    expect(att).toMatchObject({ kind: 'image', contentType: 'image/jpeg', name: 'alpha-fuel.jpg' });

    // The runner gets that document by the id the context gives, and nothing else.
    expect((await financeReadAttachment(t.services, dispatch, att.id))?.bytes.equals(fuelBytes)).toBe(true);
    expect(await financeReadAttachment(t.services, dispatch, 'att_other_file_123')).toBeNull();

    // Its one tool is the report.
    const token = await issueDispatchToken(t.services, dispatch.id);
    const mcp = await mcpClient(t.baseUrl, token.token);
    try {
      expect((await mcp.client.listTools()).tools.map((x) => x.name)).toEqual(['finance_document_report']);
      expect(
        (await mcp.call('post_message', { conversationId: dispatch.conversationId, text: 'hi' })).isError,
      ).toBe(true);
      expect((await mcp.call('finance_overview', {})).isError).toBe(true);
      const res = await mcp.call('finance_document_report', {
        fields: { currency: 'EUR' },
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
      // A second report is refused.
      expect((await mcp.call('finance_document_report', { unreadable: true })).isError).toBe(true);
    } finally {
      await mcp.close();
    }
    await t.services.background.settle();

    // The dossier's own fields and evidence are as they were; what AI read waits beside them.
    const afterAi = await getDossier(dossier.id);
    expect(afterAi.status).toBe(dossier.status);
    expect(afterAi.receipt).toBeUndefined();
    expect(afterAi.proposalId).toBeNull();
    expect(afterAi.fields).toEqual(dossier.fields);
    expect(afterAi.evidence).toEqual(dossier.evidence);
    expect(afterAi.counterpartyId).toBeNull();
    expect(afterAi.aiRead).toMatchObject({ status: 'done', totalsCheck: 'ok' });
    // A receipt's suggestion is the receipt form's: Type receipt shows it, with 1c's rules and VAT choices.
    expect(afterAi.aiRead?.receipt?.shop).toBe('Tankstation Voorbeeld');
    expect(afterAi.aiRead?.receipt?.total).toBe(6050);
    expect(afterAi.aiRead?.suggested ?? []).toEqual([]);
    // No supplier was made from it.
    expect(
      await db()
        .select()
        .from(financeCounterparties)
        .where(eq(financeCounterparties.nameNorm, normalizeCounterpartyName('Tankstation Voorbeeld'))),
    ).toHaveLength(0);

    // Booking can't draft from it either.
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

    // An older app sees neither the read nor its suggestions, and its “Looks right” can't draft from them.
    const oldView = dossierForMinor(afterAi, OLD);
    expect(oldView.aiRead).toBeUndefined();
    expect(JSON.stringify(oldView)).not.toContain('Tankstation');
    await expect(
      apiAt('finance.dossiersAct', OLD, {
        params: { dossierId: dossier.id },
        body: { action: 'ready', expectedVersion: afterAi.version },
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    // The assistant can't ask the owner to mark it ready with a card either: the card wouldn't show what AI read.
    await expect(
      askDossierAct(
        { dossierId: dossier.id, act: { action: 'ready', expectedVersion: afterAi.version } },
        { db: db(), burrowId: TEST_BURROW_ID, locale: 'en', agent: 'Dusty', rolesReady: async () => true },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    // Today's app confirms a receipt only through Type receipt, which shows what AI read.
    const ready = await call('POST', `/dossiers/${dossier.id}/act`, {
      action: 'ready',
      expectedVersion: afterAi.version,
    });
    expect(ready.statusCode).toBe(409);
    expect(
      await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossier.id)),
    ).toHaveLength(0);

    // A stale Type receipt from an older app gets the dossier as that app reads it.
    const typed: FinanceReceiptTyped = {
      shop: 'Tankstation Voorbeeld',
      date: '2026-03-18',
      currency: 'EUR',
      total: 6050,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
      bought: 'fuel',
      shopAddress: true,
      abroad: false,
      typingSeconds: 8,
    };
    const stale = await apiAt('finance.receiptType', OLD, {
      body: {
        administrationId: adminAId,
        dossierId: dossier.id,
        expectedVersion: afterAi.version - 1,
        receipt: typed,
      },
    }).catch((err: unknown) => err as { extra?: { details?: { current?: Record<string, unknown> } } });
    const current = must(
      (stale as { extra?: { details?: { current?: Record<string, unknown> } } }).extra?.details?.current,
      '409 current',
    );
    expect(current.id).toBe(dossier.id);
    expect('aiRead' in current).toBe(false);

    // The owner types the receipt (here from an older app): the answer is as that app reads it, and it drafts.
    const typedRes = await apiAt<{ dossier: FinanceDossier; proposal: unknown }>('finance.receiptType', OLD, {
      body: {
        administrationId: adminAId,
        dossierId: dossier.id,
        expectedVersion: afterAi.version,
        receipt: typed,
      },
    });
    expect('aiRead' in typedRes.dossier).toBe(false);
    expect(typedRes.dossier.receipt?.shop).toBe('Tankstation Voorbeeld');
    expect(typedRes.proposal).not.toBeNull();
    const confirmed = await getDossier(dossier.id);
    expect(confirmed.evidence['supplier.name']?.source).toBe('person');
    expect(confirmed.aiRead?.unconfirmedFields).toEqual([]);
    expect(confirmed.aiRead?.suggested ?? []).toEqual([]);
    expect(confirmed.aiRead?.receipt).toBeNull();

    // A receipt whose form opened with what AI read: its seconds were checking, counted apart from typing time.
    const checkedDoc = await uploadFile({
      name: 'alpha-checked.jpg',
      bytes: uniqueJpeg('alpha-checked'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    await apiAt('finance.receiptType', FINANCE_AI_READING_MINOR, {
      body: {
        administrationId: adminAId,
        documentId: checkedDoc,
        receipt: { ...typed, date: '2026-03-19', typingSeconds: 30, aiPrefilled: true },
      },
    });
    // An app from before AI reading reads that receipt without what came with it, in a conflict too.
    const checked = await dossierForDocument(checkedDoc);
    expect(checked.receipt?.aiPrefilled).toBe(true);
    const checkedOld = await apiAt<{ dossier: FinanceDossier }>('finance.dossiersGet', OLD, {
      params: { dossierId: checked.id },
    });
    expect(checkedOld.dossier.receipt).toBeTruthy();
    expect(JSON.stringify(checkedOld.dossier)).not.toContain('aiPrefilled');
    const conflict = await apiAt('finance.receiptType', OLD, {
      body: {
        administrationId: adminAId,
        dossierId: checked.id,
        expectedVersion: checked.version - 1,
        receipt: typed,
      },
    }).catch((err: unknown) => err as { extra?: { details?: { current?: Record<string, unknown> } } });
    const conflictCurrent = must(
      (conflict as { extra?: { details?: { current?: Record<string, unknown> } } }).extra?.details?.current,
      '409 current',
    );
    expect(conflictCurrent.receipt).toBeTruthy();
    expect(JSON.stringify(conflictCurrent)).not.toContain('aiPrefilled');

    const march = (await receiptTyping(db())).find(
      (r) => r.administrationId === adminAId && r.month === '2026-03',
    );
    expect(march).toEqual({
      administrationId: adminAId,
      month: '2026-03',
      receipts: 1,
      seconds: 8,
      checkedAi: { receipts: 1, seconds: 30 },
    });

    // When the turn ends only its pointer to the engine session goes: the read's own profile is emptied by the runner,
    // and nothing is asked of the person's home, where the read never ran.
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
    expect(
      await db().select().from(hermesSessionDrops).where(eq(hermesSessionDrops.sessionId, 'fin-session-42')),
    ).toHaveLength(0);
    const [ended] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(ended?.providerSessionId).toBeNull();
  });

  it('reads a scanned PDF by its page pictures, and a rejected or corrected suggestion leaves the supplier as it was', async () => {
    // A supplier Finance knows, with the IBAN its payments go to.
    const knownIban = 'NL91ABNA0417164300';
    const supplierId = 'fcp_ai_known_supplier';
    await db()
      .insert(financeCounterparties)
      .values({
        id: supplierId,
        burrowId: TEST_BURROW_ID,
        name: 'Drukkerij Voorbeeld B.V.',
        nameNorm: normalizeCounterpartyName('Drukkerij Voorbeeld B.V.'),
        vatId: 'NL000099988B01',
        ibans: [knownIban],
        country: 'NL',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const counterparties = async () => db().select().from(financeCounterparties);
    const before = await counterparties();

    const docId = await uploadFile({
      name: 'scanned-invoice.pdf',
      bytes: scannedPdf('drukkerij', 2),
      purpose: 'dossier',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    expect(dossier.aiRead?.status).toBe('reading');
    const { read, dispatch } = await readOf(dossier.id);

    // The page pictures in page order, each fetched by the id the context gives.
    const ctx = await buildDispatchContext(t.services, dispatch);
    expect(ctx.attachments.map((a) => [a.kind, a.contentType])).toEqual([
      ['image', 'image/jpeg'],
      ['image', 'image/jpeg'],
    ]);
    for (const [i, a] of ctx.attachments.entries()) {
      const got = await financeReadAttachment(t.services, dispatch, a.id);
      expect(got?.bytes.includes(Buffer.from(`drukkerij-page-${i + 1}`))).toBe(true);
    }
    expect(ctx.attachments[0]?.id).toBe(`att_fin_${read.id}_p1`);
    // The pictures are kept while the read runs, and no longer.
    expect(scansKept(read.id)).toBe(1);

    // The model misreads the IBAN and reports figures that don't add up.
    const misread = 'NL20INGB0001234567';
    const res = await report(dispatch.id, {
      kind: 'purchase_invoice',
      fields: {
        documentType: 'invoice',
        invoiceNumber: 'SCAN-2026-009',
        issueDate: '2026-03-19',
        currency: 'EUR',
        supplier: { name: 'Drukkerij Voorbeeld B.V.', vatId: 'NL000099977B01', iban: misread },
        buyer: { name: 'Alpha Voorbeeld B.V.', vatId: 'NL000099911B01' },
        totalNet: 10000,
        totalVat: 2100,
        totalGross: 13000,
      },
    });
    expect(res).toMatchObject({ isError: false, body: { stored: true } });
    await t.services.background.settle();
    expect(scansKept(read.id)).toBe(0);

    const afterAi = await getDossier(dossier.id);
    expect(afterAi.aiRead?.totalsCheck).toBe('sums_mismatch');
    expect(afterAi.fields.supplier.iban).toBeNull();
    expect(afterAi.aiRead?.suggested?.find((s) => s.path === 'supplier.iban')?.value).toBe(misread);
    // Nothing shared changed: the known supplier keeps its IBAN and VAT id, and no supplier was added.
    expect(await counterparties()).toEqual(before);
    // It waits for the owner to check the fields, as a question To do shows (never a *Looks right*).
    const asked = await db()
      .select({ reason: financeQuestions.reason })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, dossier.id), eq(financeQuestions.status, 'open')));
    expect(asked.length).toBeGreaterThan(0);
    expect(afterAi.status).toBe('needs_review');
    // A yes from a place that doesn't show what AI read takes nothing of it.
    const plainYes = await call('POST', `/dossiers/${dossier.id}/act`, {
      action: 'ready',
      expectedVersion: afterAi.version,
    });
    expect(plainYes.statusCode).toBe(409);
    expect(plainYes.json().error.details).toMatchObject({ code: 'ai_unconfirmed' });
    expect((await getDossier(dossier.id)).fields.supplier.iban).toBeNull();
    expect(await counterparties()).toEqual(before);

    // The owner corrects the IBAN and the total, and confirms what the page showed.
    const fixed = await call('PATCH', `/dossiers/${dossier.id}/fields`, {
      expectedVersion: afterAi.version,
      kind: 'purchase_invoice',
      confirmAi: true,
      fields: {
        ...afterAi.fields,
        documentType: 'invoice',
        invoiceNumber: 'SCAN-2026-009',
        issueDate: '2026-03-19',
        currency: 'EUR',
        supplier: { ...afterAi.fields.supplier, name: 'Drukkerij Voorbeeld B.V.', iban: knownIban },
        buyer: { ...afterAi.fields.buyer, name: 'Alpha Voorbeeld B.V.' },
        totalNet: 10000,
        totalVat: 2100,
        totalGross: 12100,
        vat: [{ rate: '21', base: 10000, vat: 2100, vatCode: null }],
      },
    });
    expect(fixed.statusCode, fixed.body).toBe(200);
    await t.services.background.settle();
    const done = await getDossier(dossier.id);
    expect(done.evidence['supplier.name']?.source).toBe('person');
    expect(done.aiRead?.suggested ?? []).toEqual([]);
    expect(done.counterpartyId).toBe(supplierId);
    // A later bank payment to the misread IBAN still matches no supplier of the owner's.
    const [supplier] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, supplierId));
    expect(supplier?.ibans).toEqual([knownIban]);
    expect(supplier?.vatId).toBe('NL000099988B01');
    const withMisread = (await counterparties()).filter((c) => c.ibans.includes(misread));
    expect(withMisread).toEqual([]);

    // Signed events carry no amounts, names or IBANs.
    const aiEvents = await db()
      .select()
      .from(events)
      .where(
        and(
          eq(events.burrowId, TEST_BURROW_ID),
          inArray(events.type, ['finance.ai_read_done', 'finance.ai_read_failed']),
        ),
      );
    const serialized = JSON.stringify(aiEvents.map((e) => e.payload));
    for (const secret of ['Tankstation', 'Drukkerij', '6050', '13000', misread])
      expect(serialized).not.toContain(secret);
  });

  it('says how much of a scan a model on a route without PDF pages saw, and keeps that after a restart', async () => {
    // Page 2 names its picture in its resources but never draws it: only page 1 is shown to the local model.
    const docId = await uploadFile({
      name: 'half-drawn.pdf',
      bytes: scannedPdf('half-drawn', 2, [2]),
      purpose: 'dossier',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { read, dispatch } = await readOf(dossier.id);
    const ctx = await buildDispatchContext(t.services, dispatch);
    expect(ctx.attachments.filter((a) => a.kind === 'image')).toHaveLength(1);
    expect(ctx.financeRead?.coverage).toEqual({ pages: 1, of: 2 });

    // The box restarts before the model reports: the scan is found again, and its coverage stays on the dossier.
    disposeReadScan(read.id);
    const res = await report(dispatch.id, {
      kind: 'purchase_invoice',
      fields: { documentType: 'invoice', invoiceNumber: 'HALF-1', currency: 'EUR' },
    });
    expect(res).toMatchObject({ isError: false, body: { stored: true } });
    const view = await getDossier(dossier.id);
    expect(view.aiRead?.coverage).toEqual({ pages: 1, of: 2 });
    expect(view.aiRead?.coverageUnknown).toBeUndefined();
  });

  it('counts what Hermes gives Claude of a scan, and gives Claude the PDF itself only on Digger', async () => {
    await setAiReading(adminAId, { enabled: true, provider: 'claude', model: 'sonnet' });
    try {
      const docId = await uploadFile({
        name: 'claude-half.pdf',
        bytes: scannedPdf('claude-half', 2, [2]),
        purpose: 'dossier',
        administrationId: adminAId,
      });
      const { read, dispatch } = await readOf((await dossierForDocument(docId)).id);
      expect(read.provider).toBe('claude');
      // Hermes gives the model pictures and text only: page 2 never reaches it, and the PDF isn't planned.
      const hermes = await buildDispatchContext(t.services, { ...dispatch, engine: 'hermes' });
      expect(hermes.attachments.map((a) => a.kind)).toEqual(['image']);
      expect(hermes.financeRead?.coverage).toEqual({ pages: 1, of: 2 });

      disposeReadScan(read.id);
      const digger = await buildDispatchContext(t.services, { ...dispatch, engine: 'digger' });
      expect(digger.attachments.map((a) => a.kind).sort()).toEqual(['document', 'image']);
      expect(digger.financeRead?.coverage).toBeUndefined();
      expect(digger.financeRead?.coverageUnknown).toBeUndefined();
    } finally {
      await setAiReading(adminAId, { enabled: true, ...LOCAL });
    }
  });

  it('fails a scan no model can be shown at once, before a turn', async () => {
    const docId = await uploadFile({
      name: 'fax.pdf',
      bytes: scannedPdf('fax', 2, [], { fax: true }),
      purpose: 'dossier',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { read, dispatch } = await readOf(dossier.id);
    await onlyQueued(dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed).toBeNull();
    const [ended] = await db().select().from(financeAiReads).where(eq(financeAiReads.id, read.id));
    expect([ended?.state, ended?.problem]).toEqual(['failed', 'unsupported_file']);
    expect((await getDossier(dossier.id)).aiRead).toMatchObject({
      status: 'failed',
      problem: 'unsupported_file',
    });
  });

  it('reads a PDF too large to send by its text, and counts a page by its text only when all of it is sent', async () => {
    const withText = async (name: string, bytes: Buffer, pages: string[]) => {
      const docId = await uploadFile({ name, bytes, purpose: 'dossier', administrationId: adminAId });
      // The PDF reader found text it couldn't make sense of.
      await db()
        .insert(financeDocumentPages)
        .values(
          pages.map((text, i) => ({
            burrowId: TEST_BURROW_ID,
            documentId: docId,
            page: i + 1,
            text,
            createdAt: new Date(),
          })),
        );
      const { dispatch } = await readOf((await dossierForDocument(docId)).id);
      return buildDispatchContext(t.services, dispatch);
    };

    const big = await withText(
      'large-with-text.pdf',
      scannedPdf('large-with-text', 1, [1], { pad: ATTACHMENT_LIMITS.documentBytes }),
      ['Factuur 2026-081 · Voorbeeld Leverancier'],
    );
    expect(big.attachments.map((a) => a.kind)).toEqual(['text']);
    expect(big.financeRead?.coverage).toBeUndefined();

    // Pages 1 and 2 hold more text than a read sends: page 2 is cut off, page 3 never sent.
    const line = 'Regel 1 · Drukwerk · 100,00\n';
    const long = await withText('long-text.pdf', scannedPdf('long-text', 3, [1, 2, 3]), [
      line.repeat(1_000),
      line.repeat(1_000),
      'Totaal 13.000,00',
    ]);
    expect(long.attachments.map((a) => a.kind)).toEqual(['text']);
    expect(long.financeRead?.coverage).toEqual({ pages: 1, of: 3 });
  });

  it('doesn’t look at the document again for a report that comes after its read ended', async () => {
    const docId = await uploadFile({
      name: 'late-report.pdf',
      bytes: scannedPdf('late-report', 1),
      purpose: 'dossier',
      administrationId: adminAId,
    });
    const { read, dispatch } = await readOf((await dossierForDocument(docId)).id);
    // Ended before the box restarted: nothing in memory remembers it.
    await db()
      .update(financeAiReads)
      .set({ state: 'failed', problem: 'timed_out', finishedAt: new Date() })
      .where(eq(financeAiReads.id, read.id));
    const late = await report(dispatch.id, {
      kind: 'purchase_invoice',
      fields: { documentType: 'invoice', invoiceNumber: 'LATE-1', currency: 'EUR' },
    });
    expect(late.isError || (late.body as { stored?: boolean }).stored === false).toBe(true);
    expect(scansKept(read.id)).toBe(0);
  });

  it('keeps a tall screenshot as it came, and gives the model a smaller copy of it', async () => {
    // Taller than the side a model is given; transparent but for a band of print.
    const tall = new PNG({ width: 600, height: ATTACHMENT_LIMITS.imageSide + 1000 });
    tall.data.fill(0);
    for (let i = 0; i < 600 * 400 * 4; i += 4) tall.data.writeUInt32BE(0x202020ff, i);
    const shot = PNG.sync.write(tall);
    const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    const docId = await uploadFile({
      name: 'screenshot.png',
      bytes: shot,
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const [doc] = await db().select().from(financeDocuments).where(eq(financeDocuments.id, docId));
    expect([doc?.size, doc?.sha256]).toEqual([shot.length, sha(shot)]);

    const dossier = await dossierForDocument(docId);
    const { read, dispatch } = await readOf(dossier.id);
    const ctx = await buildDispatchContext(t.services, dispatch);
    expect(ctx.attachments).toHaveLength(1);
    const att = must(ctx.attachments[0], 'attachment');
    expect(att).toMatchObject({ id: `att_fin_${read.id}_p1`, kind: 'image', contentType: 'image/jpeg' });
    expect(att.name).toBe('screenshot.jpg');
    expect(Math.max(att.width ?? 0, att.height ?? 0)).toBeLessThanOrEqual(ATTACHMENT_LIMITS.imageSide);
    expect(att.size).toBeLessThanOrEqual(ATTACHMENT_LIMITS.imageBytes);
    const got = must(await financeReadAttachment(t.services, dispatch, att.id), 'copy');
    expect(sha(got.bytes)).toBe(att.sha256);
    expect(scansKept(read.id)).toBe(1);

    const res = await report(dispatch.id, { unreadable: true });
    expect(res.isError).toBe(false);
    expect(scansKept(read.id)).toBe(0);
  });

  it('sends a PDF’s text as its own file, under the same consent check as the file itself', async () => {
    const docId = await uploadFile({
      name: 'invoice-with-text.pdf',
      bytes: scannedPdf('with-text', 1),
      purpose: 'dossier',
      administrationId: adminAId,
    });
    // The page carries text the deterministic reader couldn't make sense of.
    await db().insert(financeDocumentPages).values({
      burrowId: TEST_BURROW_ID,
      documentId: docId,
      page: 1,
      text: 'Factuur 2026-077 · Voorbeeld Leverancier',
      createdAt: new Date(),
    });
    const dossier = await dossierForDocument(docId);
    const { read, dispatch } = await readOf(dossier.id);
    const ctx = await buildDispatchContext(t.services, dispatch);
    // Nothing of the document in the context itself: the text is a file the turn fetches.
    expect(ctx.financeRead?.extractedText).toBeUndefined();
    const textId = `att_fin_${read.id}_text`;
    expect(ctx.attachments.find((a) => a.id === textId)?.kind).toBe('text');
    const text = await financeReadAttachment(t.services, dispatch, textId);
    expect(text?.bytes.toString('utf8')).toContain('Factuur 2026-077');

    expect(scansKept(read.id)).toBe(1);

    // Switched off: the text is refused like the file's bytes, and the read's pictures are gone.
    await setAiReading(adminAId, { enabled: false, ...LOCAL });
    expect(await financeReadAttachment(t.services, dispatch, textId)).toBeNull();
    expect(scansKept(read.id)).toBe(0);
    await setAiReading(adminAId, { enabled: true, ...LOCAL });
  });

  it('checks the owner’s consent at every step: another model, a move, a private mark or switching off stops a read', async () => {
    const upload = async (tag: string) => {
      const docId = await uploadFile({
        name: `${tag}.jpg`,
        bytes: uniqueJpeg(tag),
        purpose: 'receipt',
        administrationId: adminAId,
      });
      const dossier = await dossierForDocument(docId);
      expect(dossier.aiRead?.status).toBe('reading');
      const { dispatch } = await readOf(dossier.id);
      const ctx = await buildDispatchContext(t.services, dispatch);
      const attId = must(ctx.attachments[0]?.id, 'attachment id');
      expect(await financeReadAttachment(t.services, dispatch, attId)).not.toBeNull();
      return { dossier, dispatch, attId };
    };
    const stopped = async (one: Awaited<ReturnType<typeof upload>>) => {
      const [d] = await db().select().from(dispatches).where(eq(dispatches.id, one.dispatch.id));
      expect(d?.state).toBe('cancelled');
      expect(await financeReadAttachment(t.services, one.dispatch, one.attId)).toBeNull();
      await expect(buildDispatchContext(t.services, one.dispatch)).rejects.toBeInstanceOf(FinanceReadRefused);
      const res = await report(one.dispatch.id, { unreadable: true });
      expect(res.isError || (res.body as { stored?: boolean }).stored === false).toBe(true);
      const view = await getDossier(one.dossier.id);
      expect(view.aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });
      expect(view.aiRead?.suggested ?? []).toEqual([]);
    };

    // Another model for the business: its reads stop.
    const lunch = await upload('alpha-lunch');
    await setAiReading(adminAId, { enabled: true, provider: 'claude', model: 'sonnet' });
    await stopped(lunch);
    await setAiReading(adminAId, { enabled: true, ...LOCAL });

    // Moved to another business: its read stops.
    const moved = await upload('alpha-moved');
    const routed = await call('POST', `/dossiers/${moved.dossier.id}/route`, {
      expectedVersion: (await getDossier(moved.dossier.id)).version,
      administrationId: adminBId,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    await stopped(moved);

    // Made private: its read stops.
    const kept = await upload('alpha-private');
    const priv = await call('POST', `/dossiers/${kept.dossier.id}/act`, {
      action: 'private',
      expectedVersion: (await getDossier(kept.dossier.id)).version,
    });
    expect(priv.statusCode, priv.body).toBe(200);
    await stopped(kept);

    // A read already running when the business is switched off: cancelled, and the choice is kept for later.
    const running = await upload('alpha-running');
    await onlyQueued(running.dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(running.dispatch.id);
    const off = await setAiReading(adminAId, { enabled: false, ...LOCAL });
    expect(off.aiReading).toEqual({ enabled: false, ...LOCAL, where: LOCAL_ROUTE });
    await stopped(running);
    // Ended like every read without a report: the event says which read and why, nothing of the document.
    const [failedEvent] = await db()
      .select()
      .from(events)
      .where(
        and(
          eq(events.type, 'finance.ai_read_failed'),
          sql`${events.payload}->>'dossierId' = ${running.dossier.id}`,
        ),
      );
    expect(failedEvent?.payload).toMatchObject({ dossierId: running.dossier.id, problem: 'stopped' });
    // Off without a pick keeps the saved one; another model picked while off is saved, and agreed to only by switching on.
    expect((await setAiReading(adminAId, { enabled: false, provider: null, model: null })).aiReading).toEqual(
      {
        enabled: false,
        ...LOCAL,
        where: LOCAL_ROUTE,
      },
    );
    expect(
      (await setAiReading(adminAId, { enabled: false, provider: 'claude', model: 'sonnet' })).aiReading,
    ).toEqual({ enabled: false, provider: 'claude', model: 'sonnet', where: null });
    await setAiReading(adminAId, { enabled: true, ...LOCAL });
  });

  it('pauses reads when the model’s route changes, until the owner picks it again', async () => {
    const docId = await uploadFile({
      name: 'alpha-route.jpg',
      bytes: uniqueJpeg('alpha-route'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { dispatch } = await readOf(dossier.id);
    // A second read already running when the address changes.
    const runningDossier = await dossierForDocument(
      await uploadFile({
        name: 'alpha-route-running.jpg',
        bytes: uniqueJpeg('alpha-route-running'),
        purpose: 'receipt',
        administrationId: adminAId,
      }),
    );
    const running = (await readOf(runningDossier.id)).dispatch;
    await onlyQueued(running.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(running.id);
    const runningAtt = must(claimed?.attachments[0]?.id, 'running attachment');
    await db().update(dispatches).set({ state: 'queued' }).where(eq(dispatches.id, dispatch.id));

    // The custom model moves to an address on the public internet.
    await setLocalModel('https://models.example.com/v1');
    try {
      // The running read gets no file and its report doesn't count.
      expect(await financeReadAttachment(t.services, running, runningAtt)).toBeNull();
      const late = await report(running.id, {
        receipt: { shop: 'Bakkerij Voorbeeld', date: '2026-03-20', total: 1210, bought: 'food_drink' },
      });
      expect(late).toMatchObject({ isError: false, body: { stored: false } });
      const lateView = await getDossier(runningDossier.id);
      expect(lateView.aiRead).toMatchObject({ status: 'failed', problem: 'route_changed', receipt: null });

      const { models } = (await call('GET', '/ai-reading/models')).json() as {
        models: { provider: string; where: Record<string, unknown> | null }[];
      };
      expect(models.find((m) => m.provider === 'local')?.where).toEqual({
        kind: 'internet',
        label: 'Studio Ollama',
        host: 'https://models.example.com/v1',
        id: 'https://models.example.com:443/v1',
      });

      // The waiting read doesn't run: its turn ends at the claim, and the read says why.
      await onlyQueued(dispatch.id);
      expect(
        await t.services.runtime.claim({
          runnerId: RUNNER,
          providers: ['claude', 'codex', 'local'],
          engines: ['hermes', 'digger'],
          waitMs: 0,
        }),
      ).toBeNull();
      const [ended] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
      expect(ended?.state).toBe('failed');
      expect((await getDossier(dossier.id)).aiRead).toMatchObject({
        status: 'failed',
        problem: 'route_changed',
      });

      // A new read waits for the owner too.
      const again = await call('POST', `/dossiers/${dossier.id}/ai-read`, {
        expectedVersion: (await getDossier(dossier.id)).version,
      });
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json().dossier.aiRead).toMatchObject({ status: 'failed', problem: 'route_changed' });

      // The owner picks the model again: the internet route is what they agree to now, and reads go on.
      const picked = await setAiReading(adminAId, { enabled: true, ...LOCAL });
      expect(picked.aiReading?.where).toEqual({
        kind: 'internet',
        label: 'Studio Ollama',
        host: 'https://models.example.com/v1',
        id: 'https://models.example.com:443/v1',
      });
      const retry = await call('POST', `/dossiers/${dossier.id}/ai-read`, {
        expectedVersion: (await getDossier(dossier.id)).version,
      });
      expect(retry.json().dossier.aiRead).toMatchObject({ status: 'reading' });
    } finally {
      await setLocalModel('http://10.100.0.12:11434/v1');
      await setAiReading(adminAId, { enabled: true, ...LOCAL });
    }
  });

  it('never runs a read on another model, and a failure keeps no value from the document', async () => {
    const docId = await uploadFile({
      name: 'alpha-taxi.jpg',
      bytes: uniqueJpeg('alpha-taxi'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { dispatch } = await readOf(dossier.id);

    // The model fails with words that quote the document: the turn keeps only the kind of failure.
    await onlyQueued(dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(dispatch.id);
    await t.services.runtime.finalize(dispatch.id, {
      outcome: 'failed',
      error: 'model said: Taxicentrale Voorbeeld charged 4.410,00 to NL91ABNA0417164300',
    });
    await t.services.runtime.finalize(dispatch.id, {
      outcome: 'failed',
      error: 'model said: Taxicentrale Voorbeeld charged 4.410,00 to NL91ABNA0417164300',
    });
    const [failed] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(JSON.stringify(failed)).not.toContain('Taxicentrale');
    await t.services.background.settle();

    // Switched to claude while only `local` can run: the read says the model isn't ready, never runs elsewhere.
    await setAiReading(adminAId, { enabled: true, provider: 'claude', model: 'sonnet' });
    await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    // The read before couldn't tell how much of the document it saw: a retry that can't start still says so.
    await db()
      .update(financeDossiers)
      .set({ aiRead: sql`${financeDossiers.aiRead} || '{"coverageUnknown": true}'::jsonb` })
      .where(eq(financeDossiers.id, dossier.id));
    const refreshed = await getDossier(dossier.id);
    expect(
      (await call('POST', `/dossiers/${dossier.id}/ai-read`, { expectedVersion: refreshed.version - 1 }))
        .statusCode,
    ).toBe(409);
    const notReady = await call('POST', `/dossiers/${dossier.id}/ai-read`, {
      expectedVersion: refreshed.version,
    });
    expect(notReady.statusCode, notReady.body).toBe(200);
    expect(notReady.json().dossier.aiRead).toMatchObject({
      status: 'failed',
      problem: 'provider_not_ready',
      provider: 'claude',
      model: 'sonnet',
      coverageUnknown: true,
    });
    const turns = await db().select().from(financeAiReads).where(eq(financeAiReads.dossierId, dossier.id));
    expect(turns.every((r) => r.provider !== 'local' || r.dispatchId === dispatch.id)).toBe(true);
    await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    await setAiReading(adminAId, { enabled: true, ...LOCAL });
  });

  it('waits for the update while the release the box would go back to doesn’t know reads, and starts them after', async () => {
    const docId = await uploadFile({
      name: 'alpha-rollback.jpg',
      bytes: uniqueJpeg('alpha-rollback'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { dispatch } = await readOf(dossier.id);

    const gate = t.services.newerAutomations;
    const ready = gate.financeAiReadingReady.bind(gate);
    gate.financeAiReadingReady = async () => false;
    let next: FinanceDossier;
    let typed: FinanceDossier;
    let filled: FinanceDossier;
    try {
      // The waiting read ends without running, and says it starts after the update.
      await onlyQueued(dispatch.id);
      expect(
        await t.services.runtime.claim({
          runnerId: RUNNER,
          providers: ['claude', 'codex', 'local'],
          engines: ['hermes', 'digger'],
          waitMs: 0,
        }),
      ).toBeNull();
      const [ended] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
      expect(ended?.state).toBe('failed');
      expect((await getDossier(dossier.id)).aiRead).toMatchObject({ status: 'failed', problem: 'not_yet' });
      // A new upload starts none: it waits too.
      next = await dossierForDocument(
        await uploadFile({
          name: 'alpha-rollback-2.jpg',
          bytes: uniqueJpeg('alpha-rollback-2'),
          purpose: 'receipt',
          administrationId: adminAId,
        }),
      );
      expect(next.aiRead).toMatchObject({ status: 'failed', problem: 'not_yet' });
      // The owner asking is told in its own words, and Settings says the same.
      const asked = await call('POST', `/dossiers/${next.id}/ai-read`, { expectedVersion: next.version });
      expect(asked.statusCode, asked.body).toBe(409);
      expect(asked.json().error.details.code).toBe('ai_not_yet');
      expect((await call('GET', '/ai-reading/models')).json().waitsForUpdate).toBe(true);
      // Typed by the owner while it waits: it promises no reading any more.
      typed = await dossierForDocument(
        await uploadFile({
          name: 'alpha-rollback-typed.jpg',
          bytes: uniqueJpeg('alpha-rollback-typed'),
          purpose: 'receipt',
          administrationId: adminAId,
        }),
      );
      expect(typed.aiRead?.problem).toBe('not_yet');
      await apiAt('finance.receiptType', FINANCE_AI_READING_MINOR, {
        body: {
          administrationId: adminAId,
          dossierId: typed.id,
          expectedVersion: typed.version,
          receipt: {
            shop: 'Bakkerij Voorbeeld',
            date: '2026-03-21',
            currency: 'EUR',
            total: 545,
            vat: { kind: 'amounts', parts: [{ rate: '9', vat: 45 }] },
            bought: 'food_drink',
            shopAddress: true,
            abroad: false,
            typingSeconds: 5,
          } satisfies FinanceReceiptTyped,
        },
      });
      expect((await getDossier(typed.id)).aiRead?.problem ?? null).toBeNull();
      // Nor does a scanned invoice the owner filled in.
      filled = await dossierForDocument(
        await uploadFile({
          name: 'rollback-invoice.pdf',
          bytes: scannedPdf('rollback-invoice', 1),
          purpose: 'dossier',
          administrationId: adminAId,
        }),
      );
      expect(filled.aiRead?.problem).toBe('not_yet');
      const edited = await call('PATCH', `/dossiers/${filled.id}/fields`, {
        expectedVersion: filled.version,
        fields: { ...filled.fields, supplier: { ...filled.fields.supplier, name: 'Drukkerij Voorbeeld' } },
      });
      expect(edited.statusCode, edited.body).toBe(200);
      expect((await getDossier(filled.id)).aiRead?.problem ?? null).toBeNull();
      // Nothing starts while it waits.
      expect(await resumeWaitingAiReads(t.services)).toEqual({ resumed: 0 });
    } finally {
      gate.financeAiReadingReady = ready;
    }

    // After the update both start by themselves.
    expect((await call('GET', '/ai-reading/models')).json().waitsForUpdate).toBeUndefined();
    await tidyFinanceAiReads(t.services);
    await t.services.background.settle();
    expect((await getDossier(dossier.id)).aiRead?.status).toBe('reading');
    expect((await getDossier(next.id)).aiRead?.status).toBe('reading');
    // The typed and filled-in ones neither read nor say they stopped.
    for (const done of [typed, filled])
      expect((await getDossier(done.id)).aiRead).toMatchObject({ problem: null });
  });

  it('doesn’t send a document the owner filled in while its read waited in the queue, but sends one they then ask for', async () => {
    const scan = await dossierForDocument(
      await uploadFile({
        name: 'queued-filled.pdf',
        bytes: scannedPdf('queued-filled', 1),
        purpose: 'dossier',
        administrationId: adminAId,
      }),
    );
    expect(scan.aiRead?.status).toBe('reading');
    const { read, dispatch } = await readOf(scan.id);
    const original = financeReadOriginalAttId(read.id);
    expect(await financeReadAttachment(t.services, dispatch, original)).not.toBeNull();

    // The owner fills in the supplier while the read still waits for a runner.
    const edited = await call('PATCH', `/dossiers/${scan.id}/fields`, {
      expectedVersion: scan.version,
      fields: { ...scan.fields, supplier: { ...scan.fields.supplier, name: 'Drukkerij Voorbeeld' } },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(await financeReadAttachment(t.services, dispatch, original)).toBeNull();
    await onlyQueued(dispatch.id);
    expect(
      await t.services.runtime.claim({
        runnerId: RUNNER,
        providers: ['claude', 'codex', 'local'],
        engines: ['hermes', 'digger'],
        waitMs: 0,
      }),
    ).toBeNull();
    const [ended] = await db().select().from(financeAiReads).where(eq(financeAiReads.id, read.id));
    expect(ended).toMatchObject({ state: 'failed', problem: 'stopped' });

    // Asked for on the filled-in document itself, the read goes.
    const asked = await call('POST', `/dossiers/${scan.id}/ai-read`, {
      expectedVersion: (await getDossier(scan.id)).version,
    });
    expect(asked.statusCode, asked.body).toBe(200);
    expect(asked.json().started).toBe(true);
    const again = await readOf(scan.id);
    await onlyQueued(again.dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(again.dispatch.id);
    expect(
      await financeReadAttachment(t.services, again.dispatch, financeReadOriginalAttId(again.read.id)),
    ).not.toBeNull();
    const done = await report(again.dispatch.id, { fields: { invoiceNumber: 'QF-2026-01' } });
    expect(done.isError).toBe(false);
    expect((await getDossier(scan.id)).aiRead?.status).toBe('done');
  });

  it('keeps reading what the owner asked for when the document changes while its read waits', async () => {
    const scan = await dossierForDocument(
      await uploadFile({
        name: 'asked-then-edited.pdf',
        bytes: scannedPdf('asked-then-edited', 1),
        purpose: 'dossier',
        administrationId: adminAId,
      }),
    );
    // The owner fills the supplier in, so Finance's own read stops when a runner comes for it; then, as the page
    // offers once nothing reads, they ask for a read themselves.
    const filled = await call('PATCH', `/dossiers/${scan.id}/fields`, {
      expectedVersion: scan.version,
      fields: { ...scan.fields, supplier: { ...scan.fields.supplier, name: 'Drukkerij Voorbeeld' } },
    });
    expect(filled.statusCode, filled.body).toBe(200);
    const own = await readOf(scan.id);
    await onlyQueued(own.dispatch.id);
    expect(
      await t.services.runtime.claim({
        runnerId: RUNNER,
        providers: ['claude', 'codex', 'local'],
        engines: ['hermes', 'digger'],
        waitMs: 0,
      }),
    ).toBeNull();
    expect((await getDossier(scan.id)).aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });
    const asked = await call('POST', `/dossiers/${scan.id}/ai-read`, {
      expectedVersion: (await getDossier(scan.id)).version,
    });
    expect(asked.statusCode, asked.body).toBe(200);
    expect(asked.json().dossier.aiRead).toMatchObject({ status: 'reading', askedByOwner: true });
    const { read, dispatch } = await readOf(scan.id);

    // While it waits in the queue, the owner types the invoice number too.
    const typed = await call('PATCH', `/dossiers/${scan.id}/fields`, {
      expectedVersion: (await getDossier(scan.id)).version,
      fields: { ...(await getDossier(scan.id)).fields, invoiceNumber: 'AE-2026-01' },
    });
    expect(typed.statusCode, typed.body).toBe(200);
    await onlyQueued(dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(dispatch.id);
    expect(
      await financeReadAttachment(t.services, dispatch, financeReadOriginalAttId(read.id)),
    ).not.toBeNull();
    const done = await report(dispatch.id, { fields: { totalGross: 12100, currency: 'EUR' } });
    expect(done.isError).toBe(false);
    const after = await getDossier(scan.id);
    expect(after.aiRead).toMatchObject({ status: 'done', askedByOwner: true });
    expect(dossierForMinor(after, FINANCE_AI_READING_MINOR).aiRead?.askedByOwner).toBeUndefined();
  });

  it('ends a read that runs past its time: its turn is stopped where it is, and the read says why', async () => {
    const docId = await uploadFile({
      name: 'alpha-slow.jpg',
      bytes: uniqueJpeg('alpha-slow'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { read, dispatch } = await readOf(dossier.id);
    // It waited in the queue longer than a read may run (behind a batch): its time starts when a runner takes it.
    await db()
      .update(financeAiReads)
      .set({ startedAt: new Date(Date.now() - FINANCE_AI_READ_MAX_MS - 5 * 60_000) })
      .where(eq(financeAiReads.id, read.id));
    await onlyQueued(dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(dispatch.id);
    await tidyFinanceAiReads(t.services);
    expect((await getDossier(dossier.id)).aiRead?.status).toBe('reading');
    const [justTaken] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(justTaken?.state).not.toBe('cancelled');

    // Running past its time since the runner took it, it ends.
    await db()
      .update(dispatches)
      .set({ claimedAt: new Date(Date.now() - FINANCE_AI_READ_MAX_MS - 1000) })
      .where(eq(dispatches.id, dispatch.id));
    expect((await tidyFinanceAiReads(t.services)).tidied).toBeGreaterThan(0);
    const [stoppedTurn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(stoppedTurn?.state).toBe('cancelled');
    expect((await getDossier(dossier.id)).aiRead).toMatchObject({ status: 'failed', problem: 'timed_out' });
    const [event] = await db()
      .select()
      .from(events)
      .where(
        and(eq(events.type, 'finance.ai_read_failed'), sql`${events.payload}->>'aiReadId' = ${read.id}`),
      );
    expect(event?.payload).toMatchObject({ problem: 'timed_out' });
  });

  it('drops a receipt photo sent up early that the owner cancelled: its read stops and nothing waits in To do', async () => {
    const bytes = uniqueJpeg('alpha-early');
    const photo = { name: 'alpha-early.jpg', bytes, purpose: 'receipt' as const, administrationId: adminAId };
    const sent = await sendUp(photo);
    const docId = sent.documentId;
    const dossier = await dossierForDocument(docId);
    expect(dossier.aiRead?.status).toBe('reading');
    const { read, dispatch } = await readOf(dossier.id);
    expect(
      await db().select().from(financeQuestions).where(eq(financeQuestions.dossierId, dossier.id)),
    ).not.toEqual([]);

    const home = homeChanged();
    const res = await call('POST', `/documents/${docId}/drop-early-receipt`, { uploadId: sent.uploadId });
    home.stop();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ dropped: true });
    // Its questions were in Needs you: Home is told.
    expect(home.parts).toContainEqual(['needsYou']);
    const [turn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(turn?.state).toBe('cancelled');
    expect(await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossier.id))).toEqual([]);
    const [event] = await db()
      .select()
      .from(events)
      .where(
        and(eq(events.type, 'finance.ai_read_failed'), sql`${events.payload}->>'aiReadId' = ${read.id}`),
      );
    expect(event?.payload).toMatchObject({ problem: 'stopped' });
    // The round that reads documents left without a dossier leaves it alone.
    await readWaitingDocuments(t.services);
    const links = () =>
      db().select().from(financeDossierDocuments).where(eq(financeDossierDocuments.documentId, docId));
    expect(await links()).toEqual([]);

    // The same photo sent up again is a receipt of its own; once typed it is never dropped.
    const again = await sendUp(photo);
    expect(again.documentId).toBe(docId);
    const back = await dossierForDocument(docId);
    expect(back.id).not.toBe(dossier.id);
    const backRead = await readOf(back.id);
    const backFile = must(
      (await buildDispatchContext(t.services, backRead.dispatch)).attachments[0],
      'file',
    ).id;
    await apiAt('finance.receiptType', FINANCE_AI_READING_MINOR, {
      body: {
        administrationId: adminAId,
        dossierId: back.id,
        expectedVersion: back.version,
        receipt: {
          shop: 'Bakkerij Voorbeeld',
          date: '2026-03-20',
          currency: 'EUR',
          total: 1090,
          vat: { kind: 'amounts', parts: [{ rate: '9', vat: 90 }] },
          bought: 'other',
          shopAddress: true,
          abroad: false,
          typingSeconds: 5,
        } satisfies FinanceReceiptTyped,
      },
    });
    // Typing it ended its read: the turn is stopped, and nothing more of the photo goes to the model.
    const [endedRead] = await db()
      .select()
      .from(financeAiReads)
      .where(eq(financeAiReads.id, backRead.read.id));
    expect(endedRead?.state).toBe('failed');
    const [endedTurn] = await db().select().from(dispatches).where(eq(dispatches.id, backRead.dispatch.id));
    expect(endedTurn?.state).toBe('cancelled');
    expect(await financeReadAttachment(t.services, backRead.dispatch, backFile)).toBeNull();
    // Nor does asking for a reading by hand start one.
    const manual = await call('POST', `/dossiers/${back.id}/ai-read`, {
      expectedVersion: (await getDossier(back.id)).version,
    });
    expect(manual.statusCode, manual.body).toBe(409);
    expect(manual.json().error.details.code).toBe('not_ready');
    const kept = await call('POST', `/documents/${docId}/drop-early-receipt`, { uploadId: again.uploadId });
    expect(kept.json()).toEqual({ dropped: false });
    expect((await getDossier(back.id)).receipt).not.toBeNull();
    expect((await uploadsCounting(docId))[again.uploadId]).toBe(true);
    // Typed while it was being read: no word of a stopped read on it.
    expect((await getDossier(back.id)).aiRead?.problem ?? null).toBeNull();
  });

  it('leaves a receipt waiting in To do when the same photo, picked again in Add receipt, is cancelled', async () => {
    const photo = {
      name: 'alpha-todo.jpg',
      bytes: uniqueJpeg('alpha-todo'),
      purpose: 'receipt' as const,
      administrationId: adminAId,
    };
    // Put in Files first: it waits in To do, being read.
    const first = await sendUp(photo);
    const waiting = await dossierForDocument(first.documentId);
    const { read, dispatch } = await readOf(waiting.id);
    const questions = () =>
      db()
        .select({ id: financeQuestions.id })
        .from(financeQuestions)
        .where(eq(financeQuestions.dossierId, waiting.id));
    const asked = await questions();
    expect(asked).not.toEqual([]);

    const picked = await sendUp(photo);
    expect(picked.documentId).toBe(first.documentId);
    const res = await call('POST', `/documents/${picked.documentId}/drop-early-receipt`, {
      uploadId: picked.uploadId,
    });
    expect(res.json()).toEqual({ dropped: false });

    const after = await getDossier(waiting.id);
    expect(after.version).toBe(waiting.version);
    expect(after.aiRead?.status).toBe('reading');
    expect((await readOf(waiting.id)).read.id).toBe(read.id);
    const [turn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(turn?.state).not.toBe('cancelled');
    expect(await questions()).toEqual(asked);
    expect(await uploadsCounting(first.documentId)).toEqual({
      [first.uploadId]: true,
      [picked.uploadId]: false,
    });
    // A drop naming an upload of another file, or none of this one, changes nothing either.
    const stray = await call('POST', `/documents/${first.documentId}/drop-early-receipt`, {
      uploadId: 'fup_00000000000000000000000000',
    });
    expect(stray.json()).toEqual({ dropped: false });
    expect(await dossierForDocument(first.documentId)).toMatchObject({ id: waiting.id });
  });

  it('drops the receipt of a photo sent up twice only when both uploads are cancelled', async () => {
    const photo = {
      name: 'alpha-twice.jpg',
      bytes: uniqueJpeg('alpha-twice'),
      purpose: 'receipt' as const,
      administrationId: adminAId,
    };
    const one = await sendUp(photo);
    const two = await sendUp(photo);
    expect(two.documentId).toBe(one.documentId);
    const dossier = await dossierForDocument(one.documentId);

    const first = await call('POST', `/documents/${two.documentId}/drop-early-receipt`, {
      uploadId: two.uploadId,
    });
    expect(first.json()).toEqual({ dropped: false });
    expect(await dossierForDocument(one.documentId)).toMatchObject({ id: dossier.id });
    expect(await uploadsCounting(one.documentId)).toEqual({ [one.uploadId]: true, [two.uploadId]: false });

    const last = await call('POST', `/documents/${one.documentId}/drop-early-receipt`, {
      uploadId: one.uploadId,
    });
    expect(last.json()).toEqual({ dropped: true });
    expect(await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossier.id))).toEqual([]);
    expect(await uploadsCounting(one.documentId)).toEqual({ [one.uploadId]: false, [two.uploadId]: false });
  });

  it('keeps a receipt someone edited on its page when its only early upload is cancelled', async () => {
    const sent = await sendUp({
      name: 'alpha-edited.jpg',
      bytes: uniqueJpeg('alpha-edited'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(sent.documentId);
    expect(dossier.receipt ?? null).toBeNull();
    // Opened in another tab, the shop is saved through Edit while Add receipt is still open.
    const edited = await call('PATCH', `/dossiers/${dossier.id}/fields`, {
      expectedVersion: dossier.version,
      fields: { ...dossier.fields, supplier: { ...dossier.fields.supplier, name: 'Bakkerij Voorbeeld' } },
    });
    expect(edited.statusCode, edited.body).toBe(200);

    const res = await call('POST', `/documents/${sent.documentId}/drop-early-receipt`, {
      uploadId: sent.uploadId,
    });
    expect(res.json()).toEqual({ dropped: false });
    const kept = await getDossier(dossier.id);
    expect(kept.fields.supplier.name).toBe('Bakkerij Voorbeeld');
    expect(kept.evidence['supplier.name']?.source).toBe('person');
    expect((await uploadsCounting(sent.documentId))[sent.uploadId]).toBe(true);
  });

  it('never lets a drop and the box reading the same photo cross', async () => {
    const photo = {
      name: 'alpha-cross.jpg',
      bytes: uniqueJpeg('alpha-cross'),
      purpose: 'receipt' as const,
      administrationId: adminAId,
    };
    const sent = await sendUp(photo);
    const dossier = await dossierForDocument(sent.documentId);

    // While the document is held, as storing what was read holds it, the drop waits for it.
    const held: { drop?: ReturnType<typeof call> } = {};
    await db().transaction(async (tx) => {
      await tx.select().from(financeDocuments).where(eq(financeDocuments.id, sent.documentId)).for('update');
      held.drop = call('POST', `/documents/${sent.documentId}/drop-early-receipt`, {
        uploadId: sent.uploadId,
      });
      await waitFor(
        async () => {
          const waiting = await t.services.db.execute(
            sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          );
          return waiting.length > 0;
        },
        5_000,
        'the drop waiting for the document',
      );
    });
    expect((await must(held.drop, 'drop')).json()).toEqual({ dropped: true });
    expect(await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossier.id))).toEqual([]);

    // Sent up again and dropped at once, before the box read it: whichever comes first, nothing waits in To do.
    const again = await sendUp(photo, { settle: false });
    const res = await call('POST', `/documents/${again.documentId}/drop-early-receipt`, {
      uploadId: again.uploadId,
    });
    expect(res.json()).toEqual({ dropped: true });
    await t.services.background.settle();
    await readWaitingDocuments(t.services);
    expect(
      await db()
        .select()
        .from(financeDossierDocuments)
        .where(eq(financeDossierDocuments.documentId, again.documentId)),
    ).toEqual([]);
  });

  it('ends AI’s reading of a scan once its UBL file takes over, while reading and after it finished', async () => {
    // Still reading when the UBL file arrives in the same mail.
    const first = { connectionId: 'con_mailtest0001', messageId: 'msg-ai-0201', adminIds: [adminAId] };
    const scan = await dossierForDocument(await mailed('scan-0201.pdf', scannedPdf('scan-0201', 1), first));
    expect(scan.aiRead?.status).toBe('reading');
    const { read, dispatch } = await readOf(scan.id);
    const joined = await dossierForDocument(
      await mailed('INV-2026-0201.xml', await ublFor('INV-2026-0201'), first),
    );
    expect(joined.id).toBe(scan.id);
    expect(joined.evidence.invoiceNumber).toMatchObject({ source: 'ubl' });
    expect(joined.aiRead ?? null).toBeNull();
    const [ended] = await db().select().from(financeAiReads).where(eq(financeAiReads.id, read.id));
    expect(ended?.state).toBe('failed');
    const [turn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(turn?.state).toBe('cancelled');
    const late = await report(dispatch.id, {
      kind: 'purchase_invoice',
      fields: { documentType: 'invoice', invoiceNumber: 'SCAN-0201', currency: 'EUR' },
    });
    expect(late.isError || (late.body as { stored?: boolean }).stored === false).toBe(true);
    expect((await getDossier(scan.id)).aiRead ?? null).toBeNull();

    // Read already: what AI suggested goes when the UBL file comes.
    const second = { connectionId: 'con_mailtest0001', messageId: 'msg-ai-0202', adminIds: [adminAId] };
    const read2 = await dossierForDocument(await mailed('scan-0202.pdf', scannedPdf('scan-0202', 1), second));
    const res = await report((await readOf(read2.id)).dispatch.id, {
      kind: 'purchase_invoice',
      fields: { documentType: 'invoice', invoiceNumber: 'SCAN-0202', currency: 'EUR' },
    });
    expect(res).toMatchObject({ isError: false, body: { stored: true } });
    expect((await getDossier(read2.id)).aiRead?.suggested ?? []).not.toEqual([]);
    const took = await dossierForDocument(
      await mailed('INV-2026-0202.xml', await ublFor('INV-2026-0202'), second),
    );
    expect(took.id).toBe(read2.id);
    expect(took.fields.invoiceNumber).toBe('INV-2026-0202');
    expect(took.aiRead ?? null).toBeNull();
  });

  it('drops a receipt’s AI suggestion once the document isn’t a receipt any more', async () => {
    const docId = await uploadFile({
      name: 'alpha-kind.jpg',
      bytes: uniqueJpeg('alpha-kind'),
      purpose: 'receipt',
      administrationId: adminAId,
    });
    const dossier = await dossierForDocument(docId);
    const { dispatch } = await readOf(dossier.id);
    const res = await report(dispatch.id, {
      receipt: { shop: 'Drogist Voorbeeld', date: '2026-03-21', total: 1210, bought: 'other' },
    });
    expect(res).toMatchObject({ isError: false, body: { stored: true } });
    const read = await getDossier(dossier.id);
    expect(read.aiRead?.receipt?.shop).toBe('Drogist Voorbeeld');
    const changed = await call('PATCH', `/dossiers/${dossier.id}/fields`, {
      expectedVersion: read.version,
      kind: 'purchase_invoice',
      fields: read.fields,
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const after = await getDossier(dossier.id);
    expect(after.kind).toBe('purchase_invoice');
    expect(after.aiRead?.receipt ?? null).toBeNull();
  });

  it('starts AI reading on missing invoice number and after read-again changes a dossier that still misses required fields', async () => {
    const missingNumberPdf = minimalPdfPages([
      ['Factuur', 'Voorbeeld Studio B.V.', 'Factuurdatum: 2026-04-03', 'Totaal: EUR 121,00'],
    ]);

    // Upload into adminAId (AI reading ON): missing invoice number triggers AI reading automatically.
    const docOn = await uploadFile({
      name: 'missing-number-on.pdf',
      bytes: missingNumberPdf,
      purpose: 'dossier',
      administrationId: adminAId,
    });
    const dossierOn = await dossierForDocument(docOn);
    expect(dossierOn.fields.invoiceNumber).toBeNull();
    expect(dossierOn.aiRead?.status).toBe('reading');

    // Upload into adminBId (AI reading OFF): consent rule keeps AI reading off.
    const docOff = await uploadFile({
      name: 'missing-number-off.pdf',
      bytes: minimalPdfPages([
        ['Factuur', 'Voorbeeld Studio B.V.', 'Factuurdatum: 2026-04-04', 'Totaal: EUR 242,00'],
      ]),
      purpose: 'dossier',
      administrationId: adminBId,
    });
    const dossierOff = await dossierForDocument(docOff);
    expect(dossierOff.aiRead ?? null).toBeNull();

    // Simulate an older PDF reader dossier in adminAId that read-again updates while it still misses invoiceNumber.
    await db()
      .update(financeDossiers)
      .set({
        extractorVersion: 'pdf-text-1',
        aiRead: null,
        fields: { ...dossierOn.fields, totalGross: null, amountDue: null },
      })
      .where(eq(financeDossiers.id, dossierOn.id));
    await db().delete(financeAiReads).where(eq(financeAiReads.dossierId, dossierOn.id));
    await db()
      .update(financeDossiers)
      .set({
        extractorVersion: 'pdf-text-1',
        fields: { ...dossierOff.fields, totalGross: null, amountDue: null },
      })
      .where(eq(financeDossiers.id, dossierOff.id));

    const rerun = await readStoredAgain(t.services);
    expect(rerun.changed).toBeGreaterThanOrEqual(2);
    await t.services.background.settle();

    // After read-again changes both dossiers, AI reading starts only for adminAId (where AI reading is on).
    const afterOn = await getDossier(dossierOn.id);
    expect(afterOn.fields.totalGross).toBe(12100);
    expect(afterOn.fields.invoiceNumber).toBeNull();
    expect(afterOn.aiRead?.status).toBe('reading');

    const afterOff = await getDossier(dossierOff.id);
    expect(afterOff.fields.totalGross).toBe(24200);
    expect(afterOff.aiRead ?? null).toBeNull();
  });

  it('sends nothing of a file when the owner switches reading off while it loads', async () => {
    const scanOf = async (tag: string) => {
      const docId = await uploadFile({
        name: `${tag}.pdf`,
        bytes: scannedPdf(tag, 1),
        purpose: 'dossier',
        administrationId: adminAId,
      });
      const dossier = await dossierForDocument(docId);
      expect(dossier.aiRead?.status).toBe('reading');
      const [doc] = await db().select().from(financeDocuments).where(eq(financeDocuments.id, docId));
      return { ...(await readOf(dossier.id)), path: must(doc, 'document').path };
    };
    // The owner switches the business off while the archive is still handing over the file's bytes.
    const offWhileLoading = (path: string) => {
      const archive = financeArchive(t.services);
      const open = archive.open.bind(archive);
      let switched = false;
      return vi.spyOn(archive, 'open').mockImplementation(async (at, range) => {
        const stream = await open(at, range);
        if (at === path && !switched) {
          switched = true;
          await setAiReading(adminAId, { enabled: false, ...LOCAL });
        }
        return stream;
      });
    };

    // A file the runner fetches.
    const fetched = await scanOf('off-while-fetching');
    const loading = offWhileLoading(fetched.path);
    try {
      const original = financeReadOriginalAttId(fetched.read.id);
      expect(await financeReadAttachment(t.services, fetched.dispatch, original)).toBeNull();
      expect(loading).toHaveBeenCalled();
    } finally {
      loading.mockRestore();
      await setAiReading(adminAId, { enabled: true, ...LOCAL });
    }

    // The pictures made for the turn's start: the turn doesn't start.
    const started = await scanOf('off-while-starting');
    disposeReadScan(started.read.id);
    const making = offWhileLoading(started.path);
    try {
      await expect(buildDispatchContext(t.services, started.dispatch)).rejects.toBeInstanceOf(
        FinanceReadRefused,
      );
      expect(making).toHaveBeenCalled();
    } finally {
      making.mockRestore();
      await setAiReading(adminAId, { enabled: true, ...LOCAL });
    }
  });

  it('stops a read Finance asked for once the owner fills the document in while the model works', async () => {
    const scan = await dossierForDocument(
      await uploadFile({
        name: 'running-filled.pdf',
        bytes: scannedPdf('running-filled', 1),
        purpose: 'dossier',
        administrationId: adminAId,
      }),
    );
    expect(scan.aiRead?.status).toBe('reading');
    const { read, dispatch } = await readOf(scan.id);
    await onlyQueued(dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(dispatch.id);

    const filled = await call('PATCH', `/dossiers/${scan.id}/fields`, {
      expectedVersion: scan.version,
      fields: { ...scan.fields, supplier: { ...scan.fields.supplier, name: 'Drukkerij Voorbeeld' } },
    });
    expect(filled.statusCode, filled.body).toBe(200);
    // Stopped there and then: the model is stopped, and the dossier says the read ended.
    const [turn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(turn?.state).toBe('cancelled');
    const [ended] = await db().select().from(financeAiReads).where(eq(financeAiReads.id, read.id));
    expect(ended).toMatchObject({ state: 'failed', problem: 'stopped' });
    const after = await getDossier(scan.id);
    expect(after.aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });

    // What the model reports afterwards changes nothing on the document.
    const late = await report(dispatch.id, {
      kind: 'purchase_invoice',
      fields: { documentType: 'invoice', invoiceNumber: 'RF-2026-01', currency: 'EUR' },
    });
    expect(late.isError || (late.body as { stored?: boolean }).stored === false).toBe(true);
    const last = await getDossier(scan.id);
    expect(last).toMatchObject({ version: after.version, status: after.status });
    expect(last.aiRead?.suggested ?? []).toEqual([]);
  });

  it('doesn’t count the report of a read Finance asked for when its document no longer waits for it', async () => {
    const scan = await dossierForDocument(
      await uploadFile({
        name: 'report-unwanted.pdf',
        bytes: scannedPdf('report-unwanted', 1),
        purpose: 'dossier',
        administrationId: adminAId,
      }),
    );
    const { read, dispatch } = await readOf(scan.id);
    await onlyQueued(dispatch.id);
    const claimed = await t.services.runtime.claim({
      runnerId: RUNNER,
      providers: ['claude', 'codex', 'local'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    expect(claimed?.dispatch.id).toBe(dispatch.id);
    // The supplier was filled in by the owner without the change ending the read (a change from before the read ran).
    await db()
      .update(financeDossiers)
      .set({
        fields: { ...scan.fields, supplier: { ...scan.fields.supplier, name: 'Drukkerij Voorbeeld' } },
        evidence: {
          'supplier.name': { source: 'person', documentId: null, page: null, path: null, text: null },
        },
        updatedAt: new Date(read.startedAt.getTime() + 1000),
      })
      .where(eq(financeDossiers.id, scan.id));

    const res = await report(dispatch.id, {
      kind: 'purchase_invoice',
      fields: { documentType: 'invoice', invoiceNumber: 'RU-2026-01', currency: 'EUR' },
    });
    expect(res.isError || (res.body as { stored?: boolean }).stored === false).toBe(true);
    const [ended] = await db().select().from(financeAiReads).where(eq(financeAiReads.id, read.id));
    expect(ended).toMatchObject({ state: 'failed', problem: 'stopped' });
    const [turn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(turn?.state).toBe('cancelled');
    const after = await getDossier(scan.id);
    expect(after.aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });
    expect(after.aiRead?.suggested ?? []).toEqual([]);
    expect(after.fields.invoiceNumber).toBeNull();
  });

  it('stops a read when its document leaves a stopped business for the documents that wait for one', async () => {
    const gamma = await call('POST', '/administrations', {
      ...ADMIN_BASE,
      name: 'Gamma',
      legalName: 'Gamma Voorbeeld B.V.',
      registrationId: '00099933',
      vatId: 'NL000099933B01',
    });
    expect(gamma.statusCode, gamma.body).toBe(201);
    const gammaId: string = gamma.json().administration.id;
    await setAiReading(gammaId, { enabled: true, ...LOCAL });

    const scan = await dossierForDocument(
      await uploadFile({
        name: 'gamma-undated.pdf',
        bytes: scannedPdf('gamma-undated', 1),
        purpose: 'dossier',
        administrationId: adminAId,
      }),
    );
    const { read, dispatch } = await readOf(scan.id);
    // Placed in Gamma by its buyer's VAT id, untouched, and read under Gamma's agreement.
    await db()
      .update(financeDossiers)
      .set({
        adminId: gammaId,
        routing: {
          decision: 'assigned',
          rule: 'buyer_vat_id',
          evidence: [{ field: 'buyer.vatId', value: 'NL000099933B01' }],
          candidates: [gammaId],
          reason: null,
        },
        arrivedOn: null,
      })
      .where(eq(financeDossiers.id, scan.id));
    await db().update(financeAiReads).set({ adminId: gammaId }).where(eq(financeAiReads.id, read.id));
    expect(
      await financeReadAttachment(t.services, dispatch, financeReadOriginalAttId(read.id)),
    ).not.toBeNull();

    // Gamma stops: the undated scan goes back to the documents that wait for a business, and its read ends.
    await apiAt('finance.administrationsUpdate', FINANCE_BUSINESS_STOP_MINOR, {
      params: { administrationId: gammaId },
      body: { expectedVersion: (await adminOf(gammaId)).version, changes: { endedOn: '2026-06-30' } },
    });
    await t.services.background.settle();
    const after = await getDossier(scan.id);
    expect(after.administrationId).toBeNull();
    expect(after.aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });
    const [ended] = await db().select().from(financeAiReads).where(eq(financeAiReads.id, read.id));
    expect(ended).toMatchObject({ state: 'failed', problem: 'stopped' });
    const [turn] = await db().select().from(dispatches).where(eq(dispatches.id, dispatch.id));
    expect(turn?.state).toBe('cancelled');
  });
});
