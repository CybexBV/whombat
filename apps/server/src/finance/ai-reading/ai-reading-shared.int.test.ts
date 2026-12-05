/**
 * Shared-source AI reading consent and waiting-documents tap (docs/decisions/finance.md):
 * - An unrouted document from a shared mail source counts as consented only when every business its source serves
 *   has AI reading on with the exact same provider, model and route; otherwise it stays unread and `dossiersGet`
 *   names the missing/differing businesses (gated by `FINANCE_AI_SHARED_MAIL_MINOR`).
 * - Once all businesses agree, new shared-source documents read automatically; turning any governing business off
 *   mid-read stops the active turn and refuses attachments and MCP reports; routing hands consent to that business
 *   alone; suggestions remain unconfirmed until routed and confirmed.
 * - Switching AI reading on never reads already-waiting documents by itself; `finance.aiReadingReadWaiting` starts
 *   reading ONLY the counted eligible documents (unreadable, no supplier, missing required fields) and respects
 *   owner-only access and the update gate.
 * Needs Postgres: administrations, dossiers, document sources, dispatches, AI read rows, proposals and signed events
 * all go through the commit pipeline and database constraints.
 */
import { readFile, writeFile } from 'node:fs/promises';
import {
  type FinanceAdministration,
  type FinanceAiSharedBlocked,
  type FinanceAiWaitingCounts,
  type FinanceDossier,
  type FinanceDossierAiConsent,
  type JsonObject,
  newId,
} from '@whombat/core';
import { FINANCE_AI_SHARED_MAIL_MINOR } from '@whombat/protocol/session';
import { desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { issueDispatchToken } from '../../auth/agent-tokens';
import { addTestMember } from '../../channels/testing';
import {
  accounts as authAccounts,
  burrows,
  dispatches,
  financeAdministrations,
  financeAiReads,
  financeDossierDocuments,
  financeDossiers,
  financeMailSources,
  financeProposals,
  principals,
} from '../../db/schema/index';
import { useLocalModelNetForTests } from '../../local-model/check';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { mcpClient } from '../../test/mcp';
import { minimalPdfPages } from '../../test/pdf';
import { addPersonalAgent } from '../../test/personal';
import { sessionFor } from '../../test/tokens';
import { financeArchive, storeDocument } from '../archive';
import { sourcesToday } from '../documents/sources-today';
import { financeCommand } from '../module';
import { startFinance } from '../start';
import { financeUploadTarget } from '../uploads';
import { financeStartAiRead } from './commands';
import { governingAdminIdsOf } from './consent';
import { financeReadAttachment, financeReadOriginalAttId } from './turn';
import { collectWaitingAiReads } from './waiting';

const t = useTestServer({ seed: true, app: true, listen: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const RUNNER_TOKEN = 'test-runner-token-ai-shared';
const RUNNER = 'rnr_scripted_ai_shared';
const LOCAL = { provider: 'local', model: 'qwen2.5-vl-7b' } as const;
const CLAUDE = { provider: 'claude', model: 'sonnet' } as const;
const OLD_MINOR = FINANCE_AI_SHARED_MAIL_MINOR - 1;

let owner = '';
let memberCookie = '';
let adminAId = '';
let adminBId = '';
let adminCId = '';
let ownerAccount: typeof authAccounts.$inferSelect;
let stop: () => void = () => {};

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

async function apiAt<R = Record<string, unknown>>(
  id: string,
  minor: number,
  input: { params?: Record<string, string>; body?: unknown } = {},
): Promise<{ body: R }> {
  const def = must(routeById.get(id), id);
  const result = await runApiHandler(
    t.services,
    def,
    id,
    ownerAccount,
    { params: { burrow: 'burrow-hq', ...(input.params ?? {}) }, query: {}, body: input.body },
    minor,
  );
  return { body: result.body as R };
}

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

function scannedPdf(tag: string): Buffer {
  const img = uniqueJpeg(`${tag}-page-1`);
  const draws = Buffer.from('q 612 0 0 792 0 0 cm /Im0 Do Q');
  const objects: Buffer[] = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
    Buffer.from(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    ),
    Buffer.concat([
      Buffer.from(
        `4 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.byteLength} >>\nstream\n`,
      ),
      img,
      Buffer.from('\nendstream\nendobj\n'),
    ]),
    Buffer.concat([
      Buffer.from(`5 0 obj\n<< /Length ${draws.byteLength} >>\nstream\n`),
      draws,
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

const storeMailed = financeCommand({
  name: 'test_store_mailed_shared_ai_doc',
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

async function mailed(
  name: string,
  bytes: Uint8Array,
  adminIds: string[],
  mailSourceId = 'fml_shared_test',
  readFrom: { connectionId: string; folderId: string } | null = null,
): Promise<FinanceDossier> {
  const staged = await financeArchive(t.services).stage([bytes], name);
  const result = await t.commit(IDS.mara, storeMailed, {
    staged: staged.staged,
    mediaType: staged.mediaType,
    name,
    ref: {
      mailSourceId,
      ...readFrom,
      messageId: `msg_${name}`,
      sender: 'billing@example.com',
      subject: name,
      adminIds,
      name,
    },
  });
  if (result.status !== 'ok') throw new Error('mailed store failed');
  await t.services.background.settle();
  const [link] = await db()
    .select({ dossierId: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, result.result));
  return getDossier(must(link, 'dossier link').dossierId);
}

async function access() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed');
  return { burrow, principal: person };
}

async function uploadDossier(name: string, bytes: Buffer, administrationId: string): Promise<FinanceDossier> {
  const reserved = await call('POST', '/document-uploads', {
    name,
    size: bytes.length,
    purpose: 'dossier',
    administrationId,
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const target = await financeUploadTarget(t.services, await access(), reserved.json().upload.id, {
    size: bytes.length,
  });
  await writeFile(target.path, bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  const [link] = await db()
    .select({ dossierId: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, stored.document.id));
  return getDossier(must(link, 'dossier link').dossierId);
}

async function ublFor(number: string): Promise<Buffer> {
  const xml = await readFile(new URL('../formats/fixtures/ubl-invoice.xml', import.meta.url), 'utf8');
  return Buffer.from(
    xml
      .replaceAll('INV-2026-0042', number)
      .replaceAll('NL000099998B57', 'NL000099911B01')
      .replaceAll('00099998', '00099911'),
  );
}

async function getDossier(id: string): Promise<FinanceDossier> {
  const res = await call('GET', `/dossiers/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().dossier as FinanceDossier;
}

/** Gives a scan the day nobody could read from it, as the owner would type it. */
async function dateDossier(id: string, issueDate: string): Promise<void> {
  const [row] = await db()
    .select({ fields: financeDossiers.fields })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, id));
  await db()
    .update(financeDossiers)
    .set({ fields: { ...must(row, 'dossier').fields, issueDate } })
    .where(eq(financeDossiers.id, id));
}

async function adminOf(id: string): Promise<FinanceAdministration> {
  return (await call('GET', '/administrations'))
    .json()
    .administrations.find((a: FinanceAdministration) => a.id === id) as FinanceAdministration;
}

async function shownWhere(provider: string | null, model: string | null): Promise<unknown> {
  const { models } = (await call('GET', '/ai-reading/models')).json() as {
    models: { provider: string; model: string; where: unknown }[];
  };
  return models.find((m) => m.provider === provider && m.model === model)?.where ?? null;
}

async function setAiReading(
  id: string,
  body: { enabled: boolean; provider: string | null; model: string | null },
): Promise<{ administration: FinanceAdministration; waiting?: FinanceAiWaitingCounts }> {
  const res = await call('POST', `/administrations/${id}/ai-reading`, {
    expectedVersion: (await adminOf(id)).version,
    ...body,
    ...(body.enabled ? { where: await shownWhere(body.provider, body.model) } : {}),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { administration: FinanceAdministration; waiting?: FinanceAiWaitingCounts };
}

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

  await t.services.runtime.heartbeat({
    runnerId: RUNNER,
    active: [],
    status: { ...RUNNER_MODELS, checkedAt: new Date().toISOString() } as never,
  });
  await t.services.runtime.claim({
    runnerId: RUNNER,
    providers: ['claude', 'local'],
    engines: ['hermes', 'digger'],
    waitMs: 0,
  });

  useLocalModelNetForTests(t.services, {
    resolve: async () => {
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    },
  });
  await setLocalModel('http://10.100.0.12:11434/v1');

  stop = startFinance(t.services);
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);

  const mkAdmin = async (name: string, legalName: string, reg: string, vat: string) => {
    const res = await call('POST', '/administrations', {
      ...ADMIN_BASE,
      name,
      legalName,
      registrationId: reg,
      vatId: vat,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().administration.id as string;
  };
  adminAId = await mkAdmin('Alpha', 'Alpha Voorbeeld B.V.', '00099911', 'NL000099911B01');
  adminBId = await mkAdmin('Beta', 'Beta Example B.V.', '00099922', 'NL000099922B01');
  adminCId = await mkAdmin('Gamma', 'Gamma Voorbeeld B.V.', '00099933', 'NL000099933B01');
});

afterAll(() => {
  stop();
});

describe('Finance shared-source AI reading and waiting tap', () => {
  it('requires every business of a shared mail source to match model and route, gates fields by minor 95, and stops reads when any business changes', async () => {
    const allThree = [adminAId, adminBId, adminCId].sort();
    const createdIds: string[] = [];
    try {
      // Enable A and B on local; leave C off.
      await setAiReading(adminAId, { enabled: true, ...LOCAL });
      await setAiReading(adminBId, { enabled: true, ...LOCAL });

      const waitingScan = await mailed('shared-scan-1.pdf', scannedPdf('shared-scan-1'), [
        adminCId,
        adminAId,
        adminBId,
      ]);
      createdIds.push(waitingScan.id);
      expect(waitingScan.administrationId).toBeNull();
      expect(waitingScan.problem).toBe('no_text');
      // Stays unread because C is off.
      expect(waitingScan.aiRead ?? null).toBeNull();

      // `dossiersGet` reports `aiConsent` at minor 95 and omits it below minor 95.
      const atNew = await apiAt<{ dossier: FinanceDossier; aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: waitingScan.id } },
      );
      expect(atNew.body.aiConsent).toEqual({
        status: 'off',
        administrationIds: allThree,
        offAdministrationIds: [adminCId],
      });
      const atOld = await apiAt<{ dossier: FinanceDossier; aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        OLD_MINOR,
        { params: { dossierId: waitingScan.id } },
      );
      expect(atOld.body.aiConsent).toBeUndefined();

      // `aiReadingModels` reports `sharedBlocked` at minor 95 and omits waiting/sharedBlocked below minor 95.
      const modelsNew = await apiAt<{
        waiting?: FinanceAiWaitingCounts;
        sharedBlocked?: FinanceAiSharedBlocked[];
      }>('finance.aiReadingModels', FINANCE_AI_SHARED_MAIL_MINOR);
      expect(modelsNew.body.waiting).toEqual({ total: 0, unreadable: 0, noSupplier: 0, missingFields: 0 });
      expect(modelsNew.body.sharedBlocked).toEqual([
        {
          administrationIds: allThree,
          reason: 'off',
          offAdministrationIds: [adminCId],
          count: 1,
        },
      ]);
      const modelsOld = await apiAt<{
        waiting?: FinanceAiWaitingCounts;
        sharedBlocked?: FinanceAiSharedBlocked[];
      }>('finance.aiReadingModels', OLD_MINOR);
      expect(modelsOld.body.waiting).toBeUndefined();
      expect(modelsOld.body.sharedBlocked).toBeUndefined();

      // Manual Read with AI is refused while C is off.
      const refusedOff = await call('POST', `/dossiers/${waitingScan.id}/ai-read`, {
        expectedVersion: waitingScan.version,
      });
      expect(refusedOff.statusCode).toBe(409);

      // Turning C ON with a DIFFERENT model reports `differs` and still refuses reading.
      await setAiReading(adminCId, { enabled: true, ...CLAUDE });
      const differsDoc = await apiAt<{ aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: waitingScan.id } },
      );
      expect(differsDoc.body.aiConsent).toEqual({
        status: 'differs',
        administrationIds: allThree,
      });
      const modelsDiffers = await apiAt<{ sharedBlocked?: FinanceAiSharedBlocked[] }>(
        'finance.aiReadingModels',
        FINANCE_AI_SHARED_MAIL_MINOR,
      );
      expect(modelsDiffers.body.sharedBlocked).toEqual([
        { administrationIds: allThree, reason: 'differs', offAdministrationIds: [], count: 1 },
      ]);
      expect(
        (
          await call('POST', `/dossiers/${waitingScan.id}/ai-read`, {
            expectedVersion: (await getDossier(waitingScan.id)).version,
          })
        ).statusCode,
      ).toBe(409);

      // Switching C to the SAME model & route: does NOT start reading automatically, returns `waiting` at minor 95 only.
      const cAdmin = await adminOf(adminCId);
      const localWhere = await shownWhere(LOCAL.provider, LOCAL.model);
      const setOld = await apiAt<{ administration: FinanceAdministration; waiting?: FinanceAiWaitingCounts }>(
        'finance.aiReadingSet',
        OLD_MINOR,
        {
          params: { administrationId: adminCId },
          body: { expectedVersion: cAdmin.version, enabled: false, ...LOCAL },
        },
      );
      expect(setOld.body.waiting).toBeUndefined();

      const setNew = await apiAt<{ administration: FinanceAdministration; waiting?: FinanceAiWaitingCounts }>(
        'finance.aiReadingSet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        {
          params: { administrationId: adminCId },
          body: {
            expectedVersion: setOld.body.administration.version,
            enabled: true,
            ...LOCAL,
            where: localWhere,
          },
        },
      );
      expect(setNew.body.waiting).toEqual({ total: 1, unreadable: 1, noSupplier: 0, missingFields: 0 });
      expect((await getDossier(waitingScan.id)).aiRead ?? null).toBeNull();
      expect(
        (
          await apiAt<{ aiConsent?: FinanceDossierAiConsent }>(
            'finance.dossiersGet',
            FINANCE_AI_SHARED_MAIL_MINOR,
            { params: { dossierId: waitingScan.id } },
          )
        ).body.aiConsent,
      ).toEqual({ status: 'consented', administrationIds: allThree });

      // Manual Read with AI now succeeds on the consented unrouted shared-source dossier.
      const manualShared = await call('POST', `/dossiers/${waitingScan.id}/ai-read`, {
        expectedVersion: (await getDossier(waitingScan.id)).version,
      });
      expect(manualShared.statusCode, manualShared.body).toBe(200);
      expect(manualShared.json().dossier.aiRead).toMatchObject({ status: 'reading' });

      // A NEW shared-source scan arrives while all three agree -> reads automatically, suggestions stay unconfirmed.
      const autoScan = await mailed('shared-scan-2.pdf', scannedPdf('shared-scan-2'), allThree);
      createdIds.push(autoScan.id);
      expect(autoScan.aiRead?.status).toBe('reading');
      const autoRead = await readOf(autoScan.id);
      const rep = await report(autoRead.dispatch.id, {
        fields: {
          documentType: 'invoice',
          invoiceNumber: 'SH-2026-01',
          issueDate: '2026-04-05',
          currency: 'EUR',
          supplier: { name: 'Gedeelde Drukkerij B.V.' },
          totalNet: 10000,
          totalVat: 2100,
          totalGross: 12100,
        },
      });
      expect(rep.isError).toBe(false);
      const afterReport = await getDossier(autoScan.id);
      expect(afterReport.aiRead?.status).toBe('done');
      expect(
        afterReport.aiRead?.suggested?.some((s) => s.path === 'invoiceNumber' && s.value === 'SH-2026-01'),
      ).toBe(true);
      // Suggestions stay apart until confirmed; no proposal drafted for an unrouted/unconfirmed document.
      expect(afterReport.fields.invoiceNumber).toBeNull();
      expect(
        await db().select().from(financeProposals).where(eq(financeProposals.dossierId, autoScan.id)),
      ).toHaveLength(0);

      // Mid-read revocation: another shared scan starts reading; turning B off cancels it and blocks attachments + report.
      const liveScan = await mailed('shared-scan-3.pdf', scannedPdf('shared-scan-3'), allThree);
      createdIds.push(liveScan.id);
      expect(liveScan.aiRead?.status).toBe('reading');
      const liveRead = await readOf(liveScan.id);
      const attId = financeReadOriginalAttId(liveRead.read.id);
      // Before revocation, the attachment is served under shared consent.
      expect(await financeReadAttachment(t.services, liveRead.dispatch, attId)).not.toBeNull();

      await setAiReading(adminBId, { enabled: false, ...LOCAL });
      const [cancelledDispatch] = await db()
        .select()
        .from(dispatches)
        .where(eq(dispatches.id, liveRead.dispatch.id));
      expect(cancelledDispatch?.state).toBe('cancelled');
      expect((await getDossier(liveScan.id)).aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });
      expect(await financeReadAttachment(t.services, liveRead.dispatch, attId)).toBeNull();
      const lateReport = await report(liveRead.dispatch.id, {
        fields: { invoiceNumber: 'LATE-1' },
      });
      expect(lateReport.isError).toBe(true);

      // Routing `liveScan` to A hands consent to A alone (even while B is still off): `aiConsent` is omitted and A reads it.
      const routed = await call('POST', `/dossiers/${liveScan.id}/route`, {
        expectedVersion: (await getDossier(liveScan.id)).version,
        administrationId: adminAId,
      });
      expect(routed.statusCode, routed.body).toBe(200);
      await t.services.background.settle();
      const routedView = await apiAt<{ dossier: FinanceDossier; aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: liveScan.id } },
      );
      expect(routedView.body.aiConsent).toBeUndefined();
      expect(routedView.body.dossier.aiRead).toMatchObject({ status: 'reading' });
    } finally {
      // Clean up: turn all three off and set aside test dossiers from this test so the next test starts clean.
      for (const id of [adminAId, adminBId, adminCId]) {
        await setAiReading(id, { enabled: false, ...LOCAL });
      }
      if (createdIds.length > 0) {
        await db()
          .update(financeDossiers)
          .set({ setAsideAt: new Date() })
          .where(inArray(financeDossiers.id, createdIds));
      }
    }
  });

  it('starts nothing when switching AI reading on, and reads only counted waiting documents on the owner tap', async () => {
    // Ensure all three businesses start OFF.
    for (const id of [adminAId, adminBId, adminCId]) {
      await setAiReading(id, { enabled: false, ...LOCAL });
    }
    const aUnreadable = await uploadDossier('tap-a-scan.pdf', scannedPdf('tap-a-scan'), adminAId);
    const aNoSupplier = await uploadDossier(
      'tap-a-nosup.pdf',
      minimalPdfPages([
        [
          'Invoice INV-2026-501',
          'Date 2026-04-03',
          'To Alpha Voorbeeld B.V.',
          'VAT NL000099911B01',
          'Total EUR 121.00',
        ],
      ]),
      adminAId,
    );
    const aMissingNumber = await uploadDossier(
      'tap-a-nonum.pdf',
      minimalPdfPages([
        [
          'Leverancier Voorbeeld B.V.',
          'Voorbeeldstraat 1, 1234 AB Utrecht',
          'Date 2026-04-04',
          'To Alpha Voorbeeld B.V.',
          'VAT NL000099911B01',
          'Net EUR 100.00',
          'VAT 21% EUR 21.00',
          'Total EUR 121.00',
        ],
      ]),
      adminAId,
    );

    // Ineligible dossiers that must never be counted or started by the tap:
    const aComplete = await uploadDossier(
      'tap-a-complete.pdf',
      minimalPdfPages([
        [
          'Compleet B.V.',
          'Voorbeeldstraat 1, 1234 AB Utrecht',
          'Invoice INV-2026-999',
          'Date 2026-04-04',
          'To Alpha Voorbeeld B.V.',
          'VAT NL000099911B01',
          'Net EUR 100.00',
          'VAT 21% EUR 21.00',
          'Total EUR 121.00',
        ],
      ]),
      adminAId,
    );
    const aUbl = await uploadDossier('tap-a-ubl.xml', await ublFor('INV-2026-UBL1'), adminAId);
    const aPersonEdited = await uploadDossier('tap-a-edited.pdf', scannedPdf('tap-a-edited'), adminAId);
    await db()
      .update(financeDossiers)
      .set({
        evidence: {
          'supplier.name': { source: 'person', documentId: null, page: null, path: null, text: 'Handmatig' },
        },
      })
      .where(eq(financeDossiers.id, aPersonEdited.id));
    const aSetAside = await uploadDossier('tap-a-aside.pdf', scannedPdf('tap-a-aside'), adminAId);
    await db()
      .update(financeDossiers)
      .set({ setAsideAt: new Date() })
      .where(eq(financeDossiers.id, aSetAside.id));
    const aUnsupported = await uploadDossier('tap-a-unsup.pdf', scannedPdf('tap-a-unsup'), adminAId);
    await db()
      .update(financeDossiers)
      .set({
        aiRead: {
          status: 'failed',
          provider: 'local',
          model: LOCAL.model,
          modelLabel: 'Qwen',
          where: { kind: 'local', label: 'Studio Ollama', host: 'http://10.100.0.12:11434/v1' },
          startedAt: '2026-04-04T10:00:00Z',
          finishedAt: '2026-04-04T10:01:00Z',
          problem: 'unsupported_file',
          totalsCheck: null,
          unconfirmedFields: [],
          receipt: null,
          suggested: [],
          suggestedVat: [],
        },
      })
      .where(eq(financeDossiers.id, aUnsupported.id));

    // Business B scan (off) and shared [A, B] scan (blocked while B is off).
    const bScan = await uploadDossier('tap-b-scan.pdf', scannedPdf('tap-b-scan'), adminBId);
    const sharedABScan = await mailed('tap-ab-scan.pdf', scannedPdf('tap-ab-scan'), [adminAId, adminBId]);

    // Sanity check extracted categories on our three A dossiers so the assertions match reality.
    expect(aUnreadable.problem).toBe('no_text');
    expect(aNoSupplier.problem).toBeNull();
    expect(aNoSupplier.fields.supplier.name).toBeNull();
    expect(aMissingNumber.problem).toBeNull();
    expect(aMissingNumber.fields.supplier.name).not.toBeNull();
    expect(aMissingNumber.fields.invoiceNumber).toBeNull();

    const watchedIds = [
      aUnreadable.id,
      aNoSupplier.id,
      aMissingNumber.id,
      aComplete.id,
      aUbl.id,
      aPersonEdited.id,
      aSetAside.id,
      aUnsupported.id,
      bScan.id,
      sharedABScan.id,
    ];

    // Switching A ON starts NOTHING automatically and returns the exact waiting count (3).
    const enabledA = await setAiReading(adminAId, { enabled: true, ...LOCAL });
    expect(enabledA.waiting).toEqual({ total: 3, unreadable: 1, noSupplier: 1, missingFields: 1 });
    expect(
      await db().select().from(financeAiReads).where(inArray(financeAiReads.dossierId, watchedIds)),
    ).toHaveLength(0);

    // `aiReadingModels` shows the same waiting count + 1 sharedBlocked for [A, B] naming B.
    const modelsAfterA = (await call('GET', '/ai-reading/models')).json() as {
      waiting: FinanceAiWaitingCounts;
      sharedBlocked: FinanceAiSharedBlocked[];
    };
    expect(modelsAfterA.waiting).toEqual({ total: 3, unreadable: 1, noSupplier: 1, missingFields: 1 });
    expect(modelsAfterA.sharedBlocked).toEqual([
      {
        administrationIds: [adminAId, adminBId].sort(),
        reason: 'off',
        offAdministrationIds: [adminBId],
        count: 1,
      },
    ]);

    // Member cannot trigger read-waiting.
    const memberTap = await call('POST', '/ai-reading/read-waiting', {}, memberCookie);
    expect(memberTap.statusCode).toBe(403);

    // Update gate blocks read-waiting with `ai_not_yet`.
    const gate = t.services.newerAutomations;
    const origReady = gate.financeAiReadingReady.bind(gate);
    gate.financeAiReadingReady = async () => false;
    try {
      const blocked = await call('POST', '/ai-reading/read-waiting', {});
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.details.code).toBe('ai_not_yet');
    } finally {
      gate.financeAiReadingReady = origReady;
    }

    // Owner taps Read waiting -> starts ONLY the 3 eligible A documents.
    const tapA = await call('POST', '/ai-reading/read-waiting', {});
    expect(tapA.statusCode, tapA.body).toBe(200);
    const tapABody = tapA.json() as { started: number; remaining: number; dossierIds: string[] };
    expect(tapABody.started).toBe(3);
    expect(tapABody.remaining).toBe(0);
    expect([...tapABody.dossierIds].sort()).toEqual(
      [aUnreadable.id, aNoSupplier.id, aMissingNumber.id].sort(),
    );

    // None of the skipped dossiers received an AI read row.
    const readsAfterTapA = await db()
      .select({ dossierId: financeAiReads.dossierId })
      .from(financeAiReads)
      .where(inArray(financeAiReads.dossierId, watchedIds));
    expect(readsAfterTapA.map((r) => r.dossierId).sort()).toEqual(
      [aUnreadable.id, aNoSupplier.id, aMissingNumber.id].sort(),
    );

    // Turning B ON with the same model still starts nothing automatically; now B's scan + shared [A, B] scan wait (2).
    const enabledB = await setAiReading(adminBId, { enabled: true, ...LOCAL });
    expect(enabledB.waiting).toEqual({ total: 2, unreadable: 2, noSupplier: 0, missingFields: 0 });
    expect(
      await db()
        .select({ dossierId: financeAiReads.dossierId })
        .from(financeAiReads)
        .where(inArray(financeAiReads.dossierId, [bScan.id, sharedABScan.id])),
    ).toHaveLength(0);

    // Second tap starts ONLY those 2 (B's scan + shared [A, B] scan), leaving everything else untouched.
    const tapB = await call('POST', '/ai-reading/read-waiting', {});
    expect(tapB.statusCode, tapB.body).toBe(200);
    const tapBBody = tapB.json() as { started: number; remaining: number; dossierIds: string[] };
    expect(tapBBody.started).toBe(2);
    expect(tapBBody.remaining).toBe(0);
    expect([...tapBBody.dossierIds].sort()).toEqual([bScan.id, sharedABScan.id].sort());

    const modelsDone = (await call('GET', '/ai-reading/models')).json() as {
      waiting: FinanceAiWaitingCounts;
      sharedBlocked: FinanceAiSharedBlocked[];
    };
    expect(modelsDone.waiting).toEqual({ total: 0, unreadable: 0, noSupplier: 0, missingFields: 0 });
    expect(modelsDone.sharedBlocked).toEqual([]);
  });
  it('leaves a business that stopped before the document’s known day out of the consent of a shared source', async () => {
    const all = [adminAId, adminBId, adminCId].sort();
    const scan = await mailed('shared-stopped.pdf', scannedPdf('shared-stopped'), all);
    try {
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual(all);
      // A scan has no day read: it may be the stopped business's last invoice, so that business must agree too.
      await db()
        .update(financeAdministrations)
        .set({ endedOn: '2025-12-31' })
        .where(eq(financeAdministrations.id, adminCId));
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual(all);
      // Dated after it stopped, it can't be that business's.
      await dateDossier(scan.id, '2026-02-10');
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual(
        [adminAId, adminBId].sort(),
      );
      await dateDossier(scan.id, '2025-12-31');
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual(all);
    } finally {
      await db()
        .update(financeAdministrations)
        .set({ endedOn: null })
        .where(eq(financeAdministrations.id, adminCId));
      await db()
        .update(financeDossiers)
        .set({ setAsideAt: new Date() })
        .where(eq(financeDossiers.id, scan.id));
    }
  });

  it('asks every business the mail folder serves today, also one added after the document came in', async () => {
    await setAiReading(adminAId, { enabled: true, ...LOCAL });
    await setAiReading(adminBId, { enabled: true, ...LOCAL });
    await setAiReading(adminCId, { enabled: false, ...LOCAL });
    const two = [adminAId, adminBId].sort();
    const three = [adminAId, adminBId, adminCId].sort();
    // The folder as the owner set it up, for A and B (not read here: its connection is a stand-in).
    const folderId = newId('financeMailSource');
    const readFrom = { connectionId: 'con_folder_today', folderId: 'Label_folder_today' };
    await db()
      .insert(financeMailSources)
      .values({
        id: folderId,
        burrowId: TEST_BURROW_ID,
        ...readFrom,
        provider: 'google',
        folderName: 'Invoices',
        adminIds: two,
        activeFrom: '2026-01-01',
        enabled: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const created: string[] = [];
    try {
      // A scan comes in while the folder serves A and B, who agree: Finance reads it.
      const queued = await mailed(
        'folder-today-1.pdf',
        scannedPdf('folder-today-1'),
        two,
        folderId,
        readFrom,
      );
      created.push(queued.id);
      expect(queued.aiRead?.status).toBe('reading');
      const { read, dispatch } = await readOf(queued.id);
      const original = financeReadOriginalAttId(read.id);
      expect(await financeReadAttachment(t.services, dispatch, original)).not.toBeNull();

      // The owner adds C, whose AI reading is off, to the folder: routing now counts C for its mail.
      await db()
        .update(financeMailSources)
        .set({ adminIds: three })
        .where(eq(financeMailSources.id, folderId));
      expect(await governingAdminIdsOf(db(), { id: queued.id, adminId: null })).toEqual(three);
      // The read that waits takes nothing more to the model, and what it reports doesn't count.
      expect(await financeReadAttachment(t.services, dispatch, original)).toBeNull();
      const late = await report(dispatch.id, { fields: { invoiceNumber: 'FT-1' } });
      expect(late.isError || (late.body as { stored?: boolean }).stored === false).toBe(true);
      expect((await getDossier(queued.id)).aiRead).toMatchObject({ status: 'failed', problem: 'stopped' });

      // Mail that came in before the change, as the folder had it then, isn't read on arrival either.
      const waiting = await mailed(
        'folder-today-2.pdf',
        scannedPdf('folder-today-2'),
        two,
        folderId,
        readFrom,
      );
      created.push(waiting.id);
      expect(waiting.aiRead ?? null).toBeNull();
      const page = await apiAt<{ aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: waiting.id } },
      );
      expect(page.body.aiConsent).toEqual({
        status: 'off',
        administrationIds: three,
        offAdministrationIds: [adminCId],
      });
      // Settings holds it back with C named, and neither its tap nor the owner's own ask sends it.
      const summary = await collectWaitingAiReads(t.services, TEST_BURROW_ID, (await access()).principal);
      expect(summary.candidates.some((c) => c.dossierId === waiting.id)).toBe(false);
      expect(summary.sharedBlocked.find((g) => g.administrationIds.join() === three.join())).toMatchObject({
        reason: 'off',
        offAdministrationIds: [adminCId],
      });
      const tap = await call('POST', '/ai-reading/read-waiting', {});
      expect(tap.statusCode, tap.body).toBe(200);
      expect((tap.json() as { dossierIds: string[] }).dossierIds).not.toContain(waiting.id);
      const own = await call('POST', `/dossiers/${waiting.id}/ai-read`, {
        expectedVersion: (await getDossier(waiting.id)).version,
      });
      expect(own.statusCode).toBe(409);
      expect(
        await db().select().from(financeAiReads).where(eq(financeAiReads.dossierId, waiting.id)),
      ).toEqual([]);
    } finally {
      for (const id of [adminAId, adminBId]) await setAiReading(id, { enabled: false, ...LOCAL });
      if (created.length > 0)
        await db()
          .update(financeDossiers)
          .set({ setAsideAt: new Date() })
          .where(inArray(financeDossiers.id, created));
      await db().delete(financeMailSources).where(eq(financeMailSources.id, folderId));
    }
  });

  it('counts and reads a shared document in Settings as its page does once a business stopped before it', async () => {
    await setAiReading(adminAId, { enabled: true, ...LOCAL });
    await setAiReading(adminBId, { enabled: true, ...LOCAL });
    await setAiReading(adminCId, { enabled: false, ...LOCAL });
    const allThree = [adminAId, adminBId, adminCId].sort();
    const active = [adminAId, adminBId].sort();
    const scan = await mailed('shared-holding.pdf', scannedPdf('shared-holding'), allThree);
    try {
      // While the holding still trades, it holds the shared scan back everywhere.
      expect(scan.aiRead ?? null).toBeNull();
      const blocked = (await call('GET', '/ai-reading/models')).json() as {
        sharedBlocked: FinanceAiSharedBlocked[];
      };
      expect(blocked.sharedBlocked.find((g) => g.administrationIds.join() === allThree.join())).toMatchObject(
        {
          reason: 'off',
          offAdministrationIds: [adminCId],
        },
      );

      // The holding stopped, yet nobody could read the scan's day: it may be the holding's last invoice, so the page,
      // Settings and the tap still hold it back.
      await db()
        .update(financeAdministrations)
        .set({ endedOn: '2025-12-31' })
        .where(eq(financeAdministrations.id, adminCId));
      const undated = await apiAt<{ aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: scan.id } },
      );
      expect(undated.body.aiConsent).toEqual({
        status: 'off',
        administrationIds: allThree,
        offAdministrationIds: [adminCId],
      });
      const stillBlocked = (await call('GET', '/ai-reading/models')).json() as {
        sharedBlocked: FinanceAiSharedBlocked[];
      };
      expect(stillBlocked.sharedBlocked.some((g) => g.administrationIds.join() === allThree.join())).toBe(
        true,
      );
      const held = await call('POST', '/ai-reading/read-waiting', {});
      expect(held.statusCode, held.body).toBe(200);
      expect((held.json() as { dossierIds: string[] }).dossierIds).not.toContain(scan.id);

      // Dated after the holding stopped: the page, Settings and the tap all leave it out.
      await dateDossier(scan.id, '2026-02-10');
      const page = await apiAt<{ aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: scan.id } },
      );
      expect(page.body.aiConsent).toEqual({ status: 'consented', administrationIds: active });
      const models = (await call('GET', '/ai-reading/models')).json() as {
        waiting: FinanceAiWaitingCounts;
        sharedBlocked: FinanceAiSharedBlocked[];
      };
      expect(models.sharedBlocked.some((g) => g.administrationIds.includes(adminCId))).toBe(false);
      expect(models.waiting.unreadable).toBeGreaterThanOrEqual(1);

      const tap = await call('POST', '/ai-reading/read-waiting', {});
      expect(tap.statusCode, tap.body).toBe(200);
      expect((tap.json() as { dossierIds: string[] }).dossierIds).toContain(scan.id);
      const { read } = await readOf(scan.id);
      expect(read).toMatchObject({ state: 'reading', adminId: active[0] });
    } finally {
      await db()
        .update(financeAdministrations)
        .set({ endedOn: null })
        .where(eq(financeAdministrations.id, adminCId));
      for (const id of [adminAId, adminBId]) await setAiReading(id, { enabled: false, ...LOCAL });
      await db()
        .update(financeDossiers)
        .set({ setAsideAt: new Date() })
        .where(eq(financeDossiers.id, scan.id));
    }
  });

  it('starts no read of a waiting document the owner filled in after Read waiting documents found it', async () => {
    await setAiReading(adminAId, { enabled: false, ...LOCAL });
    const scan = await uploadDossier('found-then-filled.pdf', scannedPdf('found-then-filled'), adminAId);
    try {
      await setAiReading(adminAId, { enabled: true, ...LOCAL });
      const { candidates } = await collectWaitingAiReads(
        t.services,
        TEST_BURROW_ID,
        (await access()).principal,
      );
      const found = must(
        candidates.find((c) => c.dossierId === scan.id),
        'waiting candidate',
      );
      expect(found.version).toBe(scan.version);

      // The owner fills in the supplier before the batch gets to this document.
      const edited = await call('PATCH', `/dossiers/${scan.id}/fields`, {
        expectedVersion: scan.version,
        fields: { ...scan.fields, supplier: { ...scan.fields.supplier, name: 'Drukkerij Voorbeeld' } },
      });
      expect(edited.statusCode, edited.body).toBe(200);
      const start = {
        dossierId: found.dossierId,
        administrationId: found.administrationId,
        documentId: found.documentId,
        provider: found.provider,
        model: found.model,
        modelLabel: found.modelLabel,
        route: found.route,
        ready: true,
        waitsForUpdate: false,
        manual: false,
      };
      for (const input of [{ ...start, waitingVersion: found.version }, start]) {
        const res = await t.commit(IDS.mara, financeStartAiRead, input);
        expect(res.status === 'ok' && res.result.started).toBe(false);
      }
      expect(await db().select().from(financeAiReads).where(eq(financeAiReads.dossierId, scan.id))).toEqual(
        [],
      );
    } finally {
      await setAiReading(adminAId, { enabled: false, ...LOCAL });
      await db()
        .update(financeDossiers)
        .set({ setAsideAt: new Date() })
        .where(eq(financeDossiers.id, scan.id));
    }
  });

  it('keeps the businesses a scan came in with once its mail source reads another folder', async () => {
    await setAiReading(adminAId, { enabled: true, ...LOCAL });
    await setAiReading(adminBId, { enabled: false, ...LOCAL });
    const two = [adminAId, adminBId].sort();
    const sourceId = newId('financeMailSource');
    const folderOne = { connectionId: 'con_repointed', folderId: 'Label_repointed_one' };
    await db()
      .insert(financeMailSources)
      .values({
        id: sourceId,
        burrowId: TEST_BURROW_ID,
        ...folderOne,
        provider: 'google',
        folderName: 'Invoices',
        adminIds: two,
        activeFrom: '2026-01-01',
        enabled: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const scan = await mailed('repointed-1.pdf', scannedPdf('repointed-1'), two, sourceId, folderOne);
    try {
      expect(scan.aiRead ?? null).toBeNull();
      // The owner points the same source at another folder, for A alone (who agreed).
      await db()
        .update(financeMailSources)
        .set({ folderId: 'Label_repointed_two', adminIds: [adminAId] })
        .where(eq(financeMailSources.id, sourceId));
      // The scan from the first folder still needs B, for routing too.
      expect((await sourcesToday(db(), scan.id)).map((s) => s.sourceRef.adminIds)).toEqual([two]);
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual(two);
      const page = await apiAt<{ aiConsent?: FinanceDossierAiConsent }>(
        'finance.dossiersGet',
        FINANCE_AI_SHARED_MAIL_MINOR,
        { params: { dossierId: scan.id } },
      );
      expect(page.body.aiConsent).toEqual({
        status: 'off',
        administrationIds: two,
        offAdministrationIds: [adminBId],
      });
      const own = await call('POST', `/dossiers/${scan.id}/ai-read`, {
        expectedVersion: (await getDossier(scan.id)).version,
      });
      expect(own.statusCode).toBe(409);
      const tap = await call('POST', '/ai-reading/read-waiting', {});
      expect(tap.statusCode, tap.body).toBe(200);
      expect((tap.json() as { dossierIds: string[] }).dossierIds).not.toContain(scan.id);
      // The same through another mailbox.
      await db()
        .update(financeMailSources)
        .set({ connectionId: 'con_repointed_other', folderId: folderOne.folderId })
        .where(eq(financeMailSources.id, sourceId));
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual(two);

      // Back on the folder it came from, the folder's businesses today count again.
      await db().update(financeMailSources).set(folderOne).where(eq(financeMailSources.id, sourceId));
      expect(await governingAdminIdsOf(db(), { id: scan.id, adminId: null })).toEqual([adminAId]);
    } finally {
      await setAiReading(adminAId, { enabled: false, ...LOCAL });
      await db()
        .update(financeDossiers)
        .set({ setAsideAt: new Date() })
        .where(eq(financeDossiers.id, scan.id));
      await db().delete(financeMailSources).where(eq(financeMailSources.id, sourceId));
    }
  });

  it('hands a shared read to the business the scan is given when that business agreed to the same read', async () => {
    for (const id of [adminAId, adminBId, adminCId]) await setAiReading(id, { enabled: true, ...LOCAL });
    const two = [adminAId, adminBId].sort();
    const first = must(two[0]);
    const second = must(two[1]);
    const created: string[] = [];
    const routeTo = async (dossierId: string, administrationId: string) => {
      const res = await call('POST', `/dossiers/${dossierId}/route`, {
        expectedVersion: (await getDossier(dossierId)).version,
        administrationId,
      });
      expect(res.statusCode, res.body).toBe(200);
      await t.services.background.settle();
    };
    const dispatchState = async (id: string) =>
      (await db().select().from(dispatches).where(eq(dispatches.id, id)))[0]?.state;
    // The read itself: once one stops, the business the scan went to may start its own.
    const readById = async (id: string) =>
      (await db().select().from(financeAiReads).where(eq(financeAiReads.id, id)))[0];
    try {
      // A shared scan both businesses agreed to reads under the first of them.
      const scan = await mailed('hand-over-1.pdf', scannedPdf('hand-over-1'), two);
      created.push(scan.id);
      expect(scan.aiRead?.status).toBe('reading');
      const { read, dispatch } = await readOf(scan.id);
      expect(read.adminId).toBe(first);

      // Given to the second, which agreed to the same model and place, the read goes on under it.
      await routeTo(scan.id, second);
      expect((await readOf(scan.id)).read).toMatchObject({ id: read.id, state: 'reading', adminId: second });
      expect(await dispatchState(dispatch.id)).not.toBe('cancelled');
      expect((await getDossier(scan.id)).aiRead?.status).toBe('reading');
      expect(
        await financeReadAttachment(t.services, dispatch, financeReadOriginalAttId(read.id)),
      ).not.toBeNull();
      const rep = await report(dispatch.id, {
        fields: { invoiceNumber: 'HO-2026-01', currency: 'EUR', supplier: { name: 'Drukkerij Voorbeeld' } },
      });
      expect(rep.isError).toBe(false);
      expect((await getDossier(scan.id)).aiRead?.status).toBe('done');

      // Moved again between two businesses, its read stops, also when the other one agreed.
      const moved = await mailed('hand-over-2.pdf', scannedPdf('hand-over-2'), two);
      created.push(moved.id);
      const movedRead = await readOf(moved.id);
      await routeTo(moved.id, second);
      expect((await readOf(moved.id)).read).toMatchObject({ state: 'reading', adminId: second });
      await routeTo(moved.id, first);
      expect(await readById(movedRead.read.id)).toMatchObject({ state: 'failed', problem: 'stopped' });
      expect(await dispatchState(movedRead.dispatch.id)).toBe('cancelled');

      // A business the folder doesn't serve never agreed to the read: given the scan, the read stops.
      const elsewhere = await mailed('hand-over-3.pdf', scannedPdf('hand-over-3'), two);
      created.push(elsewhere.id);
      const elsewhereRead = await readOf(elsewhere.id);
      await routeTo(elsewhere.id, adminCId);
      expect(await readById(elsewhereRead.read.id)).toMatchObject({ state: 'failed', problem: 'stopped' });
      expect(await dispatchState(elsewhereRead.dispatch.id)).toBe('cancelled');
    } finally {
      for (const id of [adminAId, adminBId, adminCId]) await setAiReading(id, { enabled: false, ...LOCAL });
      if (created.length > 0)
        await db()
          .update(financeDossiers)
          .set({ setAsideAt: new Date() })
          .where(inArray(financeDossiers.id, created));
    }
  });
});
