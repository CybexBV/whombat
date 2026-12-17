/**
 * The accountant's documents end to end (docs/architecture/finance.md, “The accountant's documents”): a file uploaded
 * on its own becomes a file of its business, grouped per filing; a ZIP is reviewed (each folder's business from the
 * numbers inside it, a person's own folder left out) and nothing is kept until Add, while Drop keeps nothing; the same
 * bytes are kept once, a newer version replaces the older as current, a period that isn't the business's own waits, and
 * a file naming another business is held in none; a VAT return is compared with the books and its press runs through
 * Finance's own change, refused as stale for figures the owner didn't see, dismissed until its figures move; findings
 * reach To do and the routes only from their session minor; the owner alone may do any of it. The files are made up and
 * read by fake readers. Needs Postgres: every step is a stored row written through the commit pipeline, compared with
 * the posted journal.
 */
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { api, type FinanceAccountantBatchStored, type FinanceAccountantFinding, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_ACCOUNTANT_DIVIDEND_MINOR, FINANCE_ACCOUNTANT_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addTestMember } from '../../channels/testing';
import {
  accounts as authAccounts,
  burrows,
  financeAccountantFacts,
  financeAccountantFiles,
  financeAccountantFindingMarks,
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankLinkAccounts,
  financeBankLinks,
  financeBankStatements,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeLines,
  financeReferenceVat,
  financeTaxAssessments,
  financeVatFilings,
  financeYearEnds,
  principals,
} from '../../db/schema/index';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { minimalPdfPages } from '../../test/pdf';
import { sessionFor } from '../../test/tokens';
import { financeArchive } from '../archive';
import { balancesAt } from '../reports/balances';
import { vatReturnWhole, vatRubricsForPeriods } from '../reports/vat';
import { financeTodo } from '../todo';
import { financeUploadTarget } from '../uploads';
import { accountantBatchRound, batchDir } from './batches';
import { financeAccountantFileAct } from './commands';
import { accountantFindingsForAdmins, accountantFindingsOf } from './findings';
import {
  buildDigipoortAanleverResponse,
  buildDigipoortStatussenResponse,
  buildMinimalMsg,
  SYNTHETIC_ENTITIES,
} from './fixtures';
import { readAccountantFile } from './formats/index';
import { type AccountantReaders, useAccountantReaders } from './readers';
import { readStuckAccountantFiles } from './store';
import { fakeFile, fakeRead, fakeReaders, fakeZip, sha256 } from './test-helpers/fake-readers';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const TODAY = '2026-03-15';
let owner = '';
let memberCookie = '';
let holding = '';
let studio = '';
let restore = () => {};

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const BUSINESS = {
  legalForm: 'B.V.',
  country: 'NL',
  vatTaxNumber: null,
  tradeNames: [],
  addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
  formerNames: [],
  baseCurrency: 'EUR',
  fiscalYearStartMonth: 1,
  startDate: '2025-01-01',
  vatPeriod: 'quarter',
  vatFiling: 'returns' as const,
  officialFiler: 'accountant',
  officialFilerNote: null,
};
const HOLDING_VAT = 'NL111222333B01';
const STUDIO_VAT = 'NL123456782B01';
const Q3 = { from: '2025-07-01', to: '2025-09-30' };
const ids = (over: { vat?: string; kvk?: string; privatePerson?: boolean } = {}) => ({
  vatNumbers: over.vat ? [over.vat] : [],
  rsins: [],
  kvks: over.kvk ? [over.kvk] : [],
  names: [],
  privatePerson: over.privatePerson ?? false,
});
const euros = (key: string, amount: number) => ({
  key,
  value: { type: 'amount' as const, amount, currency: 'EUR' },
  evidence: { source: 'xbrl' as const, concept: key, context: null },
});

/** A VAT return of Q3 2025 as a filing format gives it: €10,000 at 21%, so €2,100 to pay (or `toPay`). */
const vatReturn = (
  over: { vat?: string; toPay?: number; reference?: string; stampedAt?: string; period?: typeof Q3 } = {},
) =>
  fakeFile({
    kind: 'vat_return',
    topic: 'vat',
    role: 'main',
    readSource: 'xbrl',
    sure: true,
    period: over.period ?? Q3,
    reference: over.reference ?? 'REF-1',
    stampedAt: over.stampedAt ?? '2025-10-15T10:00:00Z',
    identifiers: ids({ vat: over.vat ?? HOLDING_VAT }),
    facts: [
      euros('vat.1a.base', 1_000_000),
      euros('vat.1a.vat', over.toPay ?? 210_000),
      euros('vat.5g.vat', over.toPay ?? 210_000),
    ],
  });

async function access() {
  const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed');
  return { burrow, principal: person };
}

async function reserve(name: string, bytes: Buffer, purpose: string, administrationId: string) {
  const reserved = await call('POST', '/document-uploads', {
    name,
    size: bytes.length,
    purpose,
    administrationId,
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  return reserved.json().upload.id as string;
}

/** Uploads one of the accountant's files in a business and waits until Finance read it; its document's id. */
async function upload(name: string, bytes: Buffer, administrationId = holding): Promise<string> {
  const id = await reserve(name, bytes, 'accountant', administrationId);
  const target = await financeUploadTarget(t.services, await access(), id, { size: bytes.length });
  await writeFile(target.path, bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  return stored.document.id;
}

/** Uploads a ZIP and waits until its review is ready; the review's id. */
async function uploadZip(bytes: Buffer, administrationId = holding): Promise<string> {
  const id = await reserve('export.zip', bytes, 'accountant_zip', administrationId);
  const target = await financeUploadTarget<FinanceAccountantBatchStored>(t.services, await access(), id, {
    size: bytes.length,
  });
  await writeFile(target.path, bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  return stored.batchId;
}

const fileOf = async (documentId: string) => {
  const [row] = await t.services.db
    .select()
    .from(financeAccountantFiles)
    .where(eq(financeAccountantFiles.documentId, documentId));
  if (!row) throw new Error('no accountant file');
  return row;
};

const list = async (administrationId: string, fiscalYear?: number) => {
  const qs = fiscalYear === undefined ? '' : `&fiscalYear=${fiscalYear}`;
  const res = await call('GET', `/accountant?administrationId=${administrationId}${qs}`);
  expect(res.statusCode, res.body).toBe(200);
  expect(api.finance.accountant.response.safeParse(res.json()).success).toBe(true);
  return api.finance.accountant.response.parse(res.json());
};

const findingOf = async (administrationId: string, key: string) =>
  (await list(administrationId)).findings.find((f) => f.key === key);

const press = (
  finding: Pick<FinanceAccountantFinding, 'administrationId' | 'key' | 'ours' | 'theirs' | 'digest'>,
  action: string,
  who = owner,
) =>
  call(
    'POST',
    '/accountant/findings',
    {
      administrationId: finding.administrationId,
      key: finding.key,
      action,
      expected: { ours: finding.ours, theirs: finding.theirs, digest: finding.digest },
    },
    who,
  );

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${label}`);
  return value;
}

const act = (fileId: string, version: number, action: Record<string, unknown>, who = owner) =>
  call('POST', `/accountant/files/${fileId}`, { expectedVersion: version, action }, who);

const todo = (minor: number, administrationId = holding) =>
  financeTodo(
    t.services.db,
    TEST_BURROW_ID,
    { administrationId, limit: 100 } as Parameters<typeof financeTodo>[2],
    minor,
    true,
    TODAY,
  );

beforeAll(async () => {
  restore = useAccountantReaders(fakeReaders);
  t.services.clock = () => new Date(`${TODAY}T10:00:00Z`);
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  memberCookie = (await sessionFor(t.services, await addTestMember(t, 'Noor', 'work', IDS.mara))).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', {
    ...BUSINESS,
    name: 'Holding',
    legalName: 'Voorbeeld Holding B.V.',
    formKind: 'bv',
    registrationId: '12345678',
    vatId: HOLDING_VAT,
  });
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;
  const sole = await call('POST', '/administrations', {
    ...BUSINESS,
    name: 'Studio',
    legalName: 'Studio Voorbeeld',
    legalForm: 'Eenmanszaak',
    formKind: 'eenmanszaak',
    registrationId: '87654321',
    vatId: STUDIO_VAT,
  });
  expect(sole.statusCode, sole.body).toBe(201);
  studio = sole.json().administration.id;
});

afterAll(() => restore());

describe('the accountant’s documents', () => {
  let returnFile = '';

  it('keeps a file uploaded on its own as a file of its business, grouped per filing, never as a dossier', async () => {
    const documentId = await upload('aangifte-q3.xbrl', vatReturn());
    const row = await fileOf(documentId);
    returnFile = row.id;
    expect(row).toMatchObject({
      adminId: holding,
      kind: 'vat_return',
      readState: 'read',
      periodKey: '2025-Q3',
    });
    const dossiers = await t.services.db
      .select()
      .from(financeDossierDocuments)
      .where(eq(financeDossierDocuments.documentId, documentId));
    expect(dossiers).toEqual([]);
    // A release from before these documents reads every upload but a dropped one into a dossier: this one says dropped.
    const sources = await t.services.db
      .select({ ref: financeDocumentSources.sourceRef })
      .from(financeDocumentSources)
      .where(eq(financeDocumentSources.documentId, documentId));
    expect(sources.map((s) => s.ref)).toEqual([
      expect.objectContaining({ purpose: 'accountant', dropped: true }),
    ]);
    // The gateway's receipt names the return's reference and no period: it joins the return's filing.
    const receipt = await upload(
      'ontvangst.xml',
      fakeFile({
        kind: 'submission_receipt',
        topic: 'vat',
        role: 'evidence',
        readSource: 'digipoort',
        sure: true,
        identifiers: ids({ vat: HOLDING_VAT }),
        submission: {
          status: 'accepted',
          code: '500',
          at: '2025-10-20T09:00:00Z',
          reference: 'K-1',
          answers: 'REF-1',
          about: 'vat_return',
        },
      }),
    );
    const { groups } = await list(holding);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ topic: 'vat', periodKey: '2025-Q3', mainFileId: returnFile });
    expect(groups[0]?.files.map((f) => f.id).sort()).toEqual([returnFile, (await fileOf(receipt)).id].sort());
  });

  it('compares the return with the books, applies its press, and refuses one made on other figures', async () => {
    const differs = await findingOf(holding, 'vat_differs:2025-Q3');
    expect(differs).toMatchObject({ ours: 0, theirs: 210_000, suggestion: null, state: 'open' });
    const filed = await findingOf(holding, 'vat_not_marked_filed:2025-Q3');
    expect(filed?.suggestion).toBe('mark_vat_filed');
    const missing = await findingOf(holding, 'vat_reference_missing:2025-Q3');
    expect(missing).toMatchObject({ ours: null, theirs: 210_000, suggestion: 'use_reference_vat' });
    if (!missing) throw new Error('finding');

    const stale = await press({ ...missing, theirs: 1 }, 'apply');
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details.code).toBe('stale');
    // The same total over boxes the owner didn't see is stale too.
    const unseen = await press({ ...missing, digest: 'other-boxes' }, 'apply');
    expect(unseen.statusCode).toBe(409);

    const applied = await press(missing, 'apply');
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json().finding.state).toBe('done');
    const kept = await t.services.db
      .select()
      .from(financeReferenceVat)
      .where(and(eq(financeReferenceVat.adminId, holding), eq(financeReferenceVat.periodKey, '2025-Q3')));
    expect(kept.find((r) => r.rubric === '1a')).toMatchObject({ base: 1_000_000, vat: 210_000 });
    expect(await findingOf(holding, 'vat_reference_missing:2025-Q3')).toBeUndefined();
  });

  it('puts open findings in To do from their session minor only, and keeps a dismissed one out until it moves', async () => {
    const key = `a:${holding}:vat_differs:2025-Q3`;
    const from = await todo(FINANCE_ACCOUNTANT_MINOR);
    const row = from.items.find((i) => i.key === key);
    expect(row).toMatchObject({ kind: 'accountant', group: 'look', administrationId: holding });
    expect(row?.accountantFinding?.kind).toBe('vat_differs');
    const before = await todo(FINANCE_ACCOUNTANT_MINOR - 1);
    expect(before.items.some((i) => i.kind === 'accountant')).toBe(false);
    expect(before.counts.look).toBeLessThan(from.counts.look);

    const differs = await findingOf(holding, 'vat_differs:2025-Q3');
    if (!differs) throw new Error('finding');
    expect((await press(differs, 'dismiss')).json().finding.state).toBe('dismissed');
    expect((await todo(FINANCE_ACCOUNTANT_MINOR)).items.some((i) => i.key === key)).toBe(false);
    expect((await press(differs, 'reopen')).json().finding.state).toBe('open');
    expect((await press(differs, 'dismiss')).statusCode).toBe(200);

    // A newer version of the same return replaces it as the current one, and the finding's figures moved: it opens.
    const newer = await upload(
      'aangifte-q3-v2.xbrl',
      vatReturn({ toPay: 220_000, reference: 'REF-1B', stampedAt: '2025-10-18T10:00:00Z' }),
    );
    const old = (
      await t.services.db
        .select()
        .from(financeAccountantFiles)
        .where(eq(financeAccountantFiles.id, returnFile))
    )[0];
    expect(old).toMatchObject({ supersededBy: (await fileOf(newer)).id });
    expect(old?.problems.map((p) => p.code)).toContain('superseded');
    expect(await findingOf(holding, 'vat_differs:2025-Q3')).toMatchObject({ theirs: 220_000, state: 'open' });
    const [group] = (await list(holding)).groups;
    expect(group?.mainFileId).toBe((await fileOf(newer)).id);
    // The old version stays in sight beside it.
    expect(group?.files.map((f) => f.id)).toContain(returnFile);
  });

  it('keeps the same bytes once', async () => {
    const again = await upload('aangifte-q3.xbrl', vatReturn());
    const rows = await t.services.db
      .select()
      .from(financeAccountantFiles)
      .where(eq(financeAccountantFiles.documentId, again));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(returnFile);
  });

  it('lets a VAT period that isn’t the business’s own wait for the owner, then groups it once they say', async () => {
    const july = await upload(
      'aangifte-juli.xbrl',
      vatReturn({ period: { from: '2025-07-01', to: '2025-07-31' }, reference: 'REF-7' }),
    );
    const row = await fileOf(july);
    expect(row.groupId).toBeNull();
    expect(row.problems.map((p) => p.code)).toContain('ambiguous_period');
    const listed = await list(holding);
    expect(listed.loose.map((f) => f.id)).toContain(row.id);
    expect(listed.findings.find((f) => f.key === `ambiguous_period:${row.id}`)).toBeDefined();
    const said = await act(row.id, row.version, {
      type: 'set_period',
      period: { from: '2025-04-01', to: '2025-06-30' },
    });
    expect(said.statusCode, said.body).toBe(200);
    expect(said.json().file).toMatchObject({ periodKey: '2025-Q2' });
    expect(said.json().file.problems).toEqual([]);
  });

  it('holds a file whose numbers are another business’s in none, compared in neither', async () => {
    const other = await upload('aangifte-studio.xbrl', vatReturn({ vat: STUDIO_VAT, reference: 'REF-S' }));
    const row = await fileOf(other);
    expect(row.adminId).toBeNull();
    expect(row.problems.map((p) => p.code)).toContain('other_business');
    const held = await call('GET', '/accountant/held');
    expect(held.json().files.map((f: { id: string }) => f.id)).toContain(row.id);
    for (const admin of [holding, studio]) {
      const shown = await list(admin);
      const fileIds = [...shown.loose, ...shown.groups.flatMap((g) => g.files)].map((f) => f.id);
      expect(fileIds).not.toContain(row.id);
      expect(shown.findings.flatMap((f) => f.fileIds)).not.toContain(row.id);
    }
    expect((await list(holding)).heldElsewhere).toBeGreaterThanOrEqual(1);
    // The owner says it is Studio's: it is grouped there.
    const moved = await act(row.id, row.version, { type: 'assign', administrationId: studio });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().file).toMatchObject({ administrationId: studio, periodKey: '2025-Q3' });
  });

  it('reviews a ZIP by the numbers inside it, leaves a person’s own folder out, and keeps nothing before Add', async () => {
    const copy = fakeFile(
      { kind: 'vat_return', topic: 'vat', role: 'copy', period: { from: '2025-01-01', to: '2025-03-31' } },
      'pdf',
    );
    const personal = fakeFile(
      {
        kind: 'income_tax_return',
        topic: 'income_tax',
        role: 'main',
        fiscalYear: 2024,
        identifiers: ids({ privatePerson: true }),
      },
      'ib',
    );
    const zip = fakeZip({
      'export/Holding BV/2025/Q1/aangifte.xbrl': vatReturn({
        period: { from: '2025-01-01', to: '2025-03-31' },
        reference: 'REF-Q1',
      }),
      'export/Holding BV/2025/Q1/aangifte.pdf': copy,
      'export/Holding BV/2025/Q1/kopie.pdf': copy,
      'export/Studio/2025/jaarrekening.pdf': fakeFile({
        kind: 'annual_accounts',
        topic: 'annual_accounts',
        role: 'main',
        sure: true,
        fiscalYear: 2025,
        identifiers: ids({ kvk: '87654321' }),
      }),
      'export/J Jansen/2024/ib.pdf': personal,
    });
    const batchId = await uploadZip(zip);
    const read = await call('GET', `/accountant/batches/${batchId}`);
    expect(read.statusCode, read.body).toBe(200);
    const { batch } = api.finance.accountantBatch.response.parse(read.json());
    expect(batch.status).toBe('review');
    const folder = (key: string) => batch.folders.find((f) => f.key === key);
    expect(folder('export/Holding BV/')).toMatchObject({
      suggestedAdministrationId: holding,
      matchedBy: 'vat',
      include: true,
    });
    expect(folder('export/Studio/')).toMatchObject({ suggestedAdministrationId: studio, matchedBy: 'kvk' });
    expect(folder('export/J Jansen/')).toMatchObject({
      privatePerson: true,
      include: false,
      administrationId: null,
    });
    expect(batch.entries.find((e) => e.path.endsWith('kopie.pdf'))?.problems.map((p) => p.code)).toContain(
      'same_content',
    );
    // Nothing of it is kept yet.
    const before = await t.services.db
      .select()
      .from(financeAccountantFiles)
      .where(eq(financeAccountantFiles.batchId, batchId));
    expect(before).toEqual([]);
    // Any device finds the review from any business's list.
    expect((await list(studio)).reviews.map((r) => r.id)).toEqual([batchId]);

    // The owner puts the Studio folder in Holding: its file names Studio's number, so it is held instead.
    const saved = await call('POST', `/accountant/batches/${batchId}`, {
      expectedVersion: batch.version,
      decision: 'save',
      folders: [{ key: 'export/Studio/', administrationId: holding, include: true }],
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      saved.json().batch.folders.find((f: { key: string }) => f.key === 'export/Studio/').conflicts,
    ).toBe(1);
    const stale = await call('POST', `/accountant/batches/${batchId}`, {
      expectedVersion: batch.version,
      decision: 'add',
    });
    expect(stale.statusCode).toBe(409);

    const added = await call('POST', `/accountant/batches/${batchId}`, {
      expectedVersion: saved.json().batch.version,
      decision: 'add',
    });
    expect(added.statusCode, added.body).toBe(200);
    await t.services.background.settle();
    const after = api.finance.accountantBatch.response.parse(
      (await call('GET', `/accountant/batches/${batchId}`)).json(),
    ).batch;
    expect(after.status).toBe('added');
    expect(after.counts.added).toBe(3);
    expect((await list(holding)).reviews).toEqual([]);
    const files = await t.services.db
      .select()
      .from(financeAccountantFiles)
      .where(eq(financeAccountantFiles.batchId, batchId));
    expect(files.filter((f) => f.adminId === holding)).toHaveLength(2);
    const held = files.find((f) => f.kind === 'annual_accounts');
    expect(held?.adminId).toBeNull();
    expect(held?.problems.map((p) => p.code)).toContain('other_business');
    // The person's own file was never kept, and the ZIP is gone.
    const kept = await t.services.db
      .select()
      .from(financeDocuments)
      .where(eq(financeDocuments.sha256, sha256(personal)));
    expect(kept).toEqual([]);
    expect(after.entries.some((e) => e.path.includes('Jansen'))).toBe(false);
    // Nor its folder, which is named after the person.
    expect(after.folders.some((f) => f.key.includes('Jansen'))).toBe(false);
    await expect(stat(join(batchDir(t.services), `${batchId}.zip`))).rejects.toThrow();
  });

  it('keeps nothing of a dropped ZIP', async () => {
    const only = fakeFile(
      {
        kind: 'minutes',
        topic: 'minutes',
        role: 'main',
        fiscalYear: 2025,
        identifiers: ids({ vat: HOLDING_VAT }),
      },
      'drop',
    );
    const batchId = await uploadZip(fakeZip({ 'notulen.pdf': only }));
    const { batch } = (await call('GET', `/accountant/batches/${batchId}`)).json();
    const dropped = await call('POST', `/accountant/batches/${batchId}`, {
      expectedVersion: batch.version,
      decision: 'drop',
    });
    expect(dropped.statusCode, dropped.body).toBe(200);
    expect(dropped.json().batch).toMatchObject({ status: 'dropped', entries: [], folders: [] });
    await expect(stat(join(batchDir(t.services), `${batchId}.zip`))).rejects.toThrow();
    expect(
      await t.services.db
        .select()
        .from(financeAccountantFiles)
        .where(eq(financeAccountantFiles.batchId, batchId)),
    ).toEqual([]);
    expect(
      await t.services.db
        .select()
        .from(financeDocuments)
        .where(eq(financeDocuments.sha256, sha256(only))),
    ).toEqual([]);
  });

  it('adds a ZIP again in the hourly round when a file of it could not be put aside', async () => {
    const minutes = fakeFile(
      {
        kind: 'minutes',
        topic: 'minutes',
        role: 'main',
        fiscalYear: 2023,
        identifiers: ids({ vat: HOLDING_VAT }),
      },
      'retry-minutes',
    );
    const letter = fakeFile(
      { kind: 'correspondence', topic: 'other', role: 'main', identifiers: ids({ vat: HOLDING_VAT }) },
      'retry-letter',
    );
    const batchId = await uploadZip(fakeZip({ 'notulen.pdf': minutes, 'brief.pdf': letter }));
    const { batch } = (await call('GET', `/accountant/batches/${batchId}`)).json();
    const archive = financeArchive(t.services);
    const stage = archive.stage.bind(archive);
    // The first file put aside works, the second finds the disk full.
    let calls = 0;
    const spy = vi.spyOn(archive, 'stage').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('disk full');
      return stage(...args);
    });
    try {
      const added = await call('POST', `/accountant/batches/${batchId}`, {
        expectedVersion: batch.version,
        decision: 'add',
      });
      expect(added.statusCode, added.body).toBe(200);
      await t.services.background.settle();
    } finally {
      spy.mockRestore();
    }
    const kept = () =>
      t.services.db.select().from(financeAccountantFiles).where(eq(financeAccountantFiles.batchId, batchId));
    expect(await kept()).toEqual([]);
    expect((await call('GET', `/accountant/batches/${batchId}`)).json().batch.status).toBe('adding');

    await accountantBatchRound(t.services, new Date(Date.now() + 60 * 60_000));
    expect((await call('GET', `/accountant/batches/${batchId}`)).json().batch.status).toBe('added');
    expect(await kept()).toHaveLength(2);
  });

  it('waits for AI only where the business allows it, and never for a person’s own file', async () => {
    const unsure = fakeFile({ kind: 'other', identifiers: ids({ vat: HOLDING_VAT }) }, 'brief');
    const first = await fileOf(await upload('brief.pdf', unsure));
    expect(first.readState).toBe('unread');
    const refused = await act(first.id, first.version, { type: 'read_with_ai' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'not_ready', reason: 'ai_off' });
    await t.services.db
      .update(financeAdministrations)
      .set({ aiReading: { enabled: true, provider: 'claude', model: 'claude-test' } as never })
      .where(eq(financeAdministrations.id, holding));
    const second = await fileOf(await upload('brief-2.pdf', fakeFile({ kind: 'other' }, 'brief-2')));
    expect(second.readState).toBe('waits_for_ai');
    const own = await fileOf(
      await upload(
        'ib.pdf',
        fakeFile(
          { kind: 'income_tax_return', topic: 'income_tax', identifiers: ids({ privatePerson: true }) },
          'own',
        ),
      ),
    );
    expect(own).toMatchObject({ adminId: null, readState: 'unread' });
    expect(
      await t.services.db
        .select()
        .from(financeAccountantFacts)
        .where(eq(financeAccountantFacts.fileId, own.id)),
    ).toEqual([]);
    const asked = await act(second.id, second.version, { type: 'read_with_ai' });
    expect(asked.statusCode, asked.body).toBe(200);
    // Made private, it leaves its business, keeps nothing read, says it is a person's own and is counted as held.
    const heldBefore = (await list(holding)).heldElsewhere;
    const madePrivate = await act(second.id, asked.json().file.version, { type: 'private' });
    expect(madePrivate.json().file).toMatchObject({
      administrationId: null,
      readState: 'unread',
      factCount: 0,
    });
    expect(madePrivate.json().file.problems.map((p: { code: string }) => p.code)).toContain('private_person');
    expect((await list(holding)).heldElsewhere).toBe(heldBefore + 1);
    // Removed, it leaves the list; its original stays.
    const gone = await act(first.id, first.version, { type: 'remove' });
    expect(gone.statusCode, gone.body).toBe(200);
    const listed = await list(holding);
    expect([...listed.loose, ...listed.groups.flatMap((g) => g.files)].map((f) => f.id)).not.toContain(
      first.id,
    );
    expect(
      await t.services.db.select().from(financeDocuments).where(eq(financeDocuments.id, first.documentId)),
    ).toHaveLength(1);
  });

  it('puts a private file back in a business as that business’s own, and keeps a paper’s filing when described', async () => {
    // A person's own file, made private, then put in the eenmanszaak after all: it is that business's file.
    const own = await fileOf(
      await upload(
        'ib-2024.pdf',
        fakeFile(
          { kind: 'income_tax_return', topic: 'income_tax', identifiers: ids({ privatePerson: true }) },
          'own-2024',
        ),
        studio,
      ),
    );
    const made = await act(own.id, own.version, { type: 'private' });
    expect(made.statusCode, made.body).toBe(200);
    const back = await act(own.id, made.json().file.version, { type: 'assign', administrationId: studio });
    expect(back.statusCode, back.body).toBe(200);
    expect(await fileOf(own.documentId)).toMatchObject({ adminId: studio, privateAt: null });
    const shown = await list(studio);
    expect([...shown.loose, ...shown.groups.flatMap((g) => g.files)].map((f) => f.id)).toContain(own.id);
    const held = await call('GET', '/accountant/held');
    expect(held.json().files.map((f: { id: string }) => f.id)).not.toContain(own.id);

    // A file made private, then put in a business: no longer a person's own.
    const note = await fileOf(
      await upload(
        'notitie.pdf',
        fakeFile({ kind: 'correspondence', topic: 'vat', sure: true, period: Q3 }, 'note'),
      ),
    );
    const hidden = await act(note.id, note.version, { type: 'private' });
    const returned = await act(note.id, hidden.json().file.version, {
      type: 'assign',
      administrationId: holding,
    });
    expect(returned.statusCode, returned.body).toBe(200);
    expect(returned.json().file.problems.map((p: { code: string }) => p.code)).not.toContain(
      'private_person',
    );
    await t.services.background.settle();

    // A paper that goes with any filing keeps the filing it is with when the owner says what it is.
    const paper = await fileOf(
      await upload(
        'goedkeuring-q3.pdf',
        fakeFile({ kind: 'client_approval', topic: 'vat', role: 'approval', sure: true, period: Q3 }, 'ok'),
      ),
    );
    const described = await act(paper.id, paper.version, { type: 'describe', kind: 'submission_receipt' });
    expect(described.statusCode, described.body).toBe(200);
    expect(described.json().file).toMatchObject({ kind: 'submission_receipt', topic: 'vat' });

    // An approval of a person's income tax stays with it when the owner only says what part it plays.
    const approval = await fileOf(
      await upload(
        'akkoord-ib.pdf',
        fakeFile({ kind: 'client_approval', topic: 'income_tax', role: 'approval', sure: true }, 'ib-ok'),
        studio,
      ),
    );
    const said = await act(approval.id, approval.version, { type: 'describe', kind: 'tax_assessment' });
    expect(said.json().file).toMatchObject({ kind: 'tax_assessment', topic: 'income_tax' });

    // Made private by the owner, described as income tax and then as a VAT return: still the owner's own mark.
    const paperB = await fileOf(
      await upload('stuk-b.pdf', fakeFile({ kind: 'correspondence', topic: 'vat', sure: true }, 'b')),
    );
    let v = (await act(paperB.id, paperB.version, { type: 'private' })).json().file.version;
    v = (await act(paperB.id, v, { type: 'describe', kind: 'income_tax_return' })).json().file.version;
    const again = await act(paperB.id, v, { type: 'describe', kind: 'vat_return' });
    expect(again.json().file.problems).toContainEqual({ code: 'private_person', at: 'owner' });
  });

  it('is the owner’s alone: a member and the assistant are refused', async () => {
    const asMember = await call('GET', `/accountant?administrationId=${holding}`, undefined, memberCookie);
    expect(asMember.statusCode).toBe(403);
    expect(asMember.json().error.details.code).toBe('owner_only');
    const differs = await findingOf(holding, 'vat_differs:2025-Q3');
    if (!differs) throw new Error('finding');
    const pressed = await press(differs, 'dismiss', memberCookie);
    expect(pressed.statusCode).toBe(403);
    const row = await fileOf(
      (
        await t.services.db
          .select()
          .from(financeAccountantFiles)
          .where(eq(financeAccountantFiles.id, returnFile))
      )[0]?.documentId ?? '',
    );
    await expect(
      t.commit(
        IDS.dusty,
        financeAccountantFileAct,
        { fileId: row.id, body: { expectedVersion: row.version, action: { type: 'remove' } } },
        { onBehalfOf: { principalId: IDS.mara } },
      ),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
  });

  it('refuses an app from before the accountant’s documents', async () => {
    const [mara] = await t.services.db
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    const [account] = await t.services.db
      .select()
      .from(authAccounts)
      .where(eq(authAccounts.id, mara?.accountId ?? ''));
    const run = (minor: number) => {
      const def = ROUTES.find((r) => r.endpoint.id === 'finance.accountant');
      if (!def) throw new Error('missing route');
      return runApiHandler(
        t.services,
        def,
        'finance.accountant',
        account ?? null,
        { params: { burrow: 'burrow-hq' }, query: { administrationId: holding } },
        minor,
      );
    };
    await expect(run(FINANCE_ACCOUNTANT_MINOR - 1)).rejects.toMatchObject({ code: 'unavailable' });
    expect((await run(FINANCE_ACCOUNTANT_MINOR)).body).toHaveProperty('groups');
  });

  it('batches VAT rubrics, opening balances, retained earnings carryover and multi-business findings identically', async () => {
    const accts = await t.services.db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, holding));
    const asset = accts.find((a) => a.type === 'asset');
    const equity = accts.find((a) => a.type === 'equity' && a.role !== 'retained_earnings');
    const rev = accts.find((a) => a.type === 'revenue');
    const vatPay = accts.find((a) => a.role === 'vat_payable');
    if (!asset || !equity || !rev || !vatPay) throw new Error('missing chart accounts');

    await t.services.db.transaction(async (tx) => {
      const openingId = newId('financeEntry');
      const sale2025 = newId('financeEntry');
      const sale2026 = newId('financeEntry');
      await tx.insert(financeEntries).values([
        {
          id: openingId,
          burrowId: TEST_BURROW_ID,
          adminId: holding,
          number: 901,
          entryDate: '2025-01-01',
          kind: 'opening',
          description: 'Opening 2025',
          lineCount: 2,
          at: new Date(`${TODAY}T10:00:00Z`),
          by: IDS.mara,
        },
        {
          id: sale2025,
          burrowId: TEST_BURROW_ID,
          adminId: holding,
          number: 902,
          entryDate: '2025-08-15',
          kind: 'journal',
          description: 'Sale 2025-Q3',
          lineCount: 3,
          at: new Date(`${TODAY}T10:00:00Z`),
          by: IDS.mara,
        },
        {
          id: sale2026,
          burrowId: TEST_BURROW_ID,
          adminId: holding,
          number: 903,
          entryDate: '2026-02-10',
          kind: 'journal',
          description: 'Sale 2026-Q1',
          lineCount: 3,
          at: new Date(`${TODAY}T10:00:00Z`),
          by: IDS.mara,
        },
      ]);
      await tx.insert(financeLines).values([
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: openingId,
          adminId: holding,
          lineNo: 1,
          accountId: asset.id,
          debit: 500_000,
          credit: 0,
          description: 'open asset',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: openingId,
          adminId: holding,
          lineNo: 2,
          accountId: equity.id,
          debit: 0,
          credit: 500_000,
          description: 'open equity',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: sale2025,
          adminId: holding,
          lineNo: 1,
          accountId: asset.id,
          debit: 121_000,
          credit: 0,
          description: 'cash',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: sale2025,
          adminId: holding,
          lineNo: 2,
          accountId: rev.id,
          debit: 0,
          credit: 100_000,
          description: 'rev',
          vatCode: 'nl_high',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: sale2025,
          adminId: holding,
          lineNo: 3,
          accountId: vatPay.id,
          debit: 0,
          credit: 21_000,
          description: 'vat',
          vatCode: 'nl_high',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: sale2026,
          adminId: holding,
          lineNo: 1,
          accountId: asset.id,
          debit: 60_500,
          credit: 0,
          description: 'cash',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: sale2026,
          adminId: holding,
          lineNo: 2,
          accountId: rev.id,
          debit: 0,
          credit: 50_000,
          description: 'rev',
          vatCode: 'nl_high',
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          entryId: sale2026,
          adminId: holding,
          lineNo: 3,
          accountId: vatPay.id,
          debit: 0,
          credit: 10_500,
          description: 'vat',
          vatCode: 'nl_high',
        },
      ]);
    });

    // Annual accounts for 2024 (compared with 2025 opening), 2025 and 2026 (tests retained-earnings carryover), plus 2025 VPB.
    for (const year of [2024, 2025, 2026]) {
      await upload(
        `jaarrekening-${year}.xbrl`,
        fakeFile(
          {
            kind: 'annual_accounts',
            topic: 'annual_accounts',
            role: 'main',
            sure: true,
            fiscalYear: year,
            period: { from: `${year}-01-01`, to: `${year}-12-31` },
            identifiers: ids({ vat: HOLDING_VAT }),
            facts: [
              euros('annual.assets', 900_000),
              euros('annual.equity', 800_000),
              euros('annual.result_after_tax', 40_000),
            ],
          },
          `jr-${year}`,
        ),
      );
    }
    await upload(
      'vpb-2025.xbrl',
      fakeFile(
        {
          kind: 'corporate_tax_return',
          topic: 'corporate_tax',
          role: 'main',
          sure: true,
          fiscalYear: 2025,
          period: { from: '2025-01-01', to: '2025-12-31' },
          identifiers: ids({ vat: HOLDING_VAT }),
          facts: [euros('vpb.tax', 19_000), euros('vpb.taxable_profit', 100_000)],
        },
        'vpb-2025',
      ),
    );

    const admins = await t.services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, TEST_BURROW_ID));
    const holdingAdmin = admins.find((a) => a.id === holding);
    const studioAdmin = admins.find((a) => a.id === studio);
    if (!holdingAdmin || !studioAdmin) throw new Error('missing admins');

    const periods = ['2025-Q1', '2025-Q2', '2025-Q3', '2025-Q4', '2026-Q1'] as const;
    const batchedRubrics = await vatRubricsForPeriods(
      t.services.db,
      [holdingAdmin, studioAdmin].flatMap((a) => periods.map((period) => ({ adminId: a.id, period }))),
    );
    for (const admin of [holdingAdmin, studioAdmin]) {
      for (const period of periods) {
        const single = (await vatReturnWhole(t.services.db, admin, period)).report.rubrics;
        expect(batchedRubrics.get(`${admin.id}:${period}`)).toEqual(single);
      }
    }

    const batched = await accountantFindingsForAdmins(t.services.db, [holdingAdmin, studioAdmin], {
      today: TODAY,
    });
    const holdingSingle = await accountantFindingsOf(t.services.db, holdingAdmin, { today: TODAY });
    const studioSingle = await accountantFindingsOf(t.services.db, studioAdmin, { today: TODAY });
    expect(batched.get(holding)).toEqual(holdingSingle);
    expect(batched.get(studio)).toEqual(studioSingle);

    // Check exact figures against `balancesAt` for both 2025 and 2026 (where 2025's result sits in retained earnings).
    const sumAt = async (day: string) => {
      const m = await balancesAt(t.services.db, holdingAdmin, day);
      const by = (types: readonly string[]) =>
        m.filter((x) => types.includes(x.account.type)).reduce((acc, x) => acc + x.closing, 0);
      const assets = by(['asset']);
      const liabilities = -by(['liability']);
      return { assets, equity: assets - liabilities, result: -by(['revenue', 'expense']) };
    };
    const t2025 = await sumAt('2025-12-31');
    const t2026 = await sumAt('2026-12-31');
    expect(holdingSingle.find((f) => f.key === 'opening_differs:2024')?.ours).toBe(500_000);
    expect(holdingSingle.find((f) => f.key === 'annual_differs:2025')?.ours).toBe(t2025.equity);
    expect(holdingSingle.find((f) => f.key === 'annual_differs:2026')?.ours).toBe(t2026.equity);
    expect(
      holdingSingle
        .find((f) => f.key === 'annual_differs:2026')
        ?.rows.find((r) => r.key === 'annual.result_after_tax')?.ours,
    ).toBe(t2026.result);
    expect(
      holdingSingle
        .find((f) => f.key === 'corporate_tax_differs:2025')
        ?.rows.find((r) => r.key === 'vpb.taxable_profit')?.ours,
    ).toBe(t2025.result);
    expect(holdingSingle.find((f) => f.key === 'vat_differs:2025-Q3')?.ours).toBe(21_000);

    // Fiscal-year filtering returns the exact same subset as filtering the full list.
    const only2025 = await accountantFindingsOf(t.services.db, holdingAdmin, {
      today: TODAY,
      fiscalYear: 2025,
    });
    expect(only2025).toEqual(holdingSingle.filter((f) => f.fiscalYear === null || f.fiscalYear === 2025));

    // Minutes held the next spring adopt 2025's accounts: they are grouped by their own day, and still count.
    expect(holdingSingle.some((f) => f.key === 'annual_not_adopted:2025')).toBe(true);
    // 2024 ended before the books start: its closing is compared with the opening, its adoption isn't asked for.
    expect(holdingSingle.some((f) => f.key === 'annual_not_adopted:2024')).toBe(false);
    await upload(
      'notulen-ava.pdf',
      fakeFile(
        {
          kind: 'minutes',
          topic: 'minutes',
          role: 'main',
          sure: true,
          period: { from: '2026-03-12', to: '2026-03-12' },
          identifiers: ids({ vat: HOLDING_VAT }),
          facts: [
            {
              key: 'minutes.adopts_accounts_of',
              value: { type: 'text', text: 'jaarrekening 2025' },
              evidence: { source: 'text', page: 1, quote: 'jaarrekening 2025' },
            },
          ],
        },
        'ava-2026',
      ),
    );
    const adopted = await accountantFindingsOf(t.services.db, holdingAdmin, { today: TODAY });
    expect(adopted.some((f) => f.key === 'annual_not_adopted:2025')).toBe(false);
    const adopted2025 = await accountantFindingsOf(t.services.db, holdingAdmin, {
      today: TODAY,
      fiscalYear: 2025,
    });
    expect(adopted2025.some((f) => f.key === 'annual_not_adopted:2025')).toBe(false);
  });

  it('runs each press through Finance’s own change, in the units that change keeps', async () => {
    const vat = 'NL000077711B01';
    const made = await call('POST', '/administrations', {
      ...BUSINESS,
      name: 'Filing',
      legalName: 'Voorbeeld Filing B.V.',
      formKind: 'bv',
      registrationId: '00077711',
      vatId: vat,
    });
    expect(made.statusCode, made.body).toBe(201);
    const filing = made.json().administration.id as string;
    const named = ids({ vat });

    // A return of €2,115 to pay, accepted by the gateway: marked filed with that total, as a filing keeps it.
    await upload('aangifte-filing-q3.xbrl', vatReturn({ vat, toPay: 211_500, reference: 'REF-F' }), filing);
    await upload(
      'ontvangst-filing.xml',
      fakeFile(
        {
          kind: 'submission_receipt',
          topic: 'vat',
          role: 'evidence',
          readSource: 'digipoort',
          sure: true,
          identifiers: named,
          submission: {
            status: 'accepted',
            code: '500',
            at: '2025-10-20T09:00:00Z',
            reference: 'K-F',
            answers: 'REF-F',
            about: 'vat_return',
          },
        },
        'receipt-f',
      ),
      filing,
    );
    const notFiled = must(await findingOf(filing, 'vat_not_marked_filed:2025-Q3'), 'finding');
    expect(notFiled).toMatchObject({ theirs: 211_500, suggestion: 'mark_vat_filed' });
    const filed = await press(notFiled, 'apply');
    expect(filed.statusCode, filed.body).toBe(200);
    const [stored] = await t.services.db
      .select()
      .from(financeVatFilings)
      .where(and(eq(financeVatFilings.adminId, filing), eq(financeVatFilings.periodKey, '2025-Q3')));
    expect(stored).toMatchObject({ fiveG: 211_500, filedOn: '2025-10-20', filedBy: 'accountant' });

    // A dividend with cents: the year-end checklist keeps it to the cent, on its day.
    await upload(
      'dividendbelasting.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2025-06-01', to: '2025-06-01' },
          identifiers: named,
          facts: [
            euros('div.dividend', 1_000_050),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2025-06-01' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-f',
      ),
      filing,
    );
    const dividend = must(await findingOf(filing, 'dividend_answer_missing:2025-06-01'), 'dividend');
    const answered = await press(dividend, 'apply');
    expect(answered.statusCode, answered.body).toBe(200);
    const [yearEnd] = await t.services.db
      .select()
      .from(financeYearEnds)
      .where(and(eq(financeYearEnds.adminId, filing), eq(financeYearEnds.fiscalYear, 2025)));
    expect(yearEnd?.answers).toMatchObject({
      dividend: true,
      dividendDate: '2025-06-01',
      dividendAmount: 1_000_050,
    });

    // Corporate tax: the return's tax as the year's tax bill.
    await upload(
      'vpb-filing.xbrl',
      fakeFile(
        {
          kind: 'corporate_tax_return',
          topic: 'corporate_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          fiscalYear: 2025,
          period: { from: '2025-01-01', to: '2025-12-31' },
          identifiers: named,
          facts: [euros('vpb.tax', 1_234_500)],
        },
        'vpb-f',
      ),
      filing,
    );
    const vpb = must(await findingOf(filing, 'corporate_tax_differs:2025'), 'corporate tax');
    const assessed = await press(vpb, 'apply');
    expect(assessed.statusCode, assessed.body).toBe(200);
    const [bill] = await t.services.db
      .select()
      .from(financeTaxAssessments)
      .where(and(eq(financeTaxAssessments.adminId, filing), eq(financeTaxAssessments.kind, 'vpb')));
    expect(bill).toMatchObject({ periodFrom: '2025-01-01', amount: 1_234_500 });
  });

  /** A business of its own for one test, so what other tests keep doesn't count. */
  const business = async (name: string, vatId: string, registrationId: string) => {
    const made = await call('POST', '/administrations', {
      ...BUSINESS,
      name,
      legalName: `Voorbeeld ${name} B.V.`,
      formKind: 'bv',
      registrationId,
      vatId,
    });
    expect(made.statusCode, made.body).toBe(201);
    return made.json().administration as { id: string; version: number };
  };

  /** Runs `work` with other readers in place, then puts the made-up ones back. */
  const withReaders = async (readers: Partial<AccountantReaders>, work: () => Promise<void>) => {
    useAccountantReaders({ ...fakeReaders, ...readers });
    try {
      await work();
    } finally {
      useAccountantReaders(fakeReaders);
    }
  };

  it('takes a return known only from its prints as the filing, and lets the owner make an older print current', async () => {
    const vat = 'NL000077722B01';
    const biz = (await business('Prints', vat, '00077722')).id;
    const print = (stampedAt: string, toPay: number) =>
      fakeFile(
        {
          kind: 'vat_return',
          topic: 'vat',
          role: 'copy',
          readSource: 'text',
          period: Q3,
          stampedAt,
          identifiers: ids({ vat }),
          facts: [
            {
              key: 'vat.5g.vat',
              value: { type: 'amount', amount: toPay, currency: 'EUR' },
              evidence: { source: 'ai', page: 1, quote: 'Te betalen' },
            },
          ],
        },
        stampedAt,
      );
    const older = await fileOf(await upload('aangifte-q3.pdf', print('2025-10-10T10:00:00Z', 210_000), biz));
    const newer = await fileOf(
      await upload('aangifte-q3-b.pdf', print('2025-10-12T10:00:00Z', 220_000), biz),
    );
    await upload(
      'ontvangst-q3.pdf',
      fakeFile(
        {
          kind: 'submission_receipt',
          topic: 'vat',
          role: 'evidence',
          readSource: 'text',
          period: Q3,
          identifiers: ids({ vat }),
          submission: {
            status: 'accepted',
            code: null,
            at: '2025-10-20',
            reference: null,
            answers: null,
            about: null,
          },
        },
        'prints-receipt',
      ),
      biz,
    );
    const [group] = (await list(biz)).groups;
    expect(group?.mainFileId).toBe(newer.id);
    const findings = (await list(biz)).findings;
    expect(findings.map((f) => f.kind)).not.toContain('receipt_without_return');
    expect(findings.find((f) => f.kind === 'vat_reference_missing')?.theirs).toBe(220_000);

    const stale = await fileOf(older.documentId);
    expect(stale.supersededBy).toBe(newer.id);
    const made = await act(stale.id, stale.version, { type: 'make_current' });
    expect(made.statusCode, made.body).toBe(200);
    expect((await list(biz)).groups[0]?.mainFileId).toBe(older.id);
  });

  it('reads a file taken for a person’s income tax by its words alone again once the owner says what it is', async () => {
    const seen: (string | undefined)[] = [];
    // As the text readers read: words of a person's income tax keep nothing, unless the owner said what the file is.
    const readFile: AccountantReaders['readFile'] = async (input) => {
      seen.push(input.describedAs);
      const parsed = JSON.parse(input.bytes.toString('utf8')) as { described?: object };
      return input.describedAs && parsed.described ? fakeRead(parsed.described) : fakeReaders.readFile(input);
    };
    const byWords = {
      kind: 'income_tax_return' as const,
      topic: 'income_tax' as const,
      role: 'copy' as const,
      readSource: 'text' as const,
      fiscalYear: 2025,
      problems: [{ code: 'private_person' as const, at: null }],
    };
    const bytes = (tag: string) =>
      Buffer.from(
        JSON.stringify({
          fake: byWords,
          described: {
            ...byWords,
            identifiers: ids({ vat: HOLDING_VAT }),
            pages: ['Aangifte 2025'],
            problems: [],
          },
          tag,
        }),
      );
    await withReaders({ readFile }, async () => {
      const file = await fileOf(await upload('stuk-2025.pdf', bytes('words')));
      expect(file).toMatchObject({ adminId: null, identifiers: { privatePerson: false } });
      expect(
        (await act(file.id, file.version, { type: 'assign', administrationId: holding })).statusCode,
      ).toBe(400);
      const said = await act(file.id, file.version, { type: 'describe', kind: 'corporate_tax_return' });
      expect(said.statusCode, said.body).toBe(200);
      await t.services.background.settle();
      expect(seen.at(-1)).toBe('corporate_tax_return');
      const read = await fileOf(file.documentId);
      expect(read).toMatchObject({ adminId: holding, kind: 'corporate_tax_return', readState: 'read' });
      expect(read.problems.map((p) => p.code)).not.toContain('private_person');

      // Read again without the owner's word reaching the reader, it is no person's own either: it goes in a BV.
      const plain = Buffer.from(JSON.stringify({ fake: byWords, tag: 'words-b' }));
      const other = await fileOf(await upload('stuk-2025-b.pdf', plain));
      const described = await act(other.id, other.version, { type: 'describe', kind: 'annual_accounts' });
      expect(described.statusCode, described.body).toBe(200);
      await t.services.background.settle();
      const after = await fileOf(other.documentId);
      expect(after.problems.map((p) => p.code)).not.toContain('private_person');
      const assigned = await act(after.id, after.version, { type: 'assign', administrationId: holding });
      expect(assigned.statusCode, assigned.body).toBe(200);
    });
  });

  it('keeps a mail about a person’s income tax out of a BV until the owner says what it is', async () => {
    const mail = buildMinimalMsg({
      subject: 'Aangifte inkomstenbelasting 2025',
      body: `Hoi Mara,\n\nHierbij je aangifte inkomstenbelasting 2025, met ${HOLDING_VAT} erbij.\n\naccountant@example.com`,
    });
    await withReaders({ readFile: readAccountantFile }, async () => {
      const file = await fileOf(await upload('aangifte-ib.msg', mail));
      expect(file).toMatchObject({
        adminId: null,
        kind: 'correspondence',
        identifiers: { privatePerson: false },
      });
      expect(file.problems.map((p) => p.code)).toContain('private_person');
      const facts = await t.services.db
        .select()
        .from(financeAccountantFacts)
        .where(eq(financeAccountantFacts.fileId, file.id));
      expect(facts).toEqual([]);
      expect(
        (await act(file.id, file.version, { type: 'assign', administrationId: holding })).statusCode,
      ).toBe(400);

      // The owner says it is a mail of the business: it is read again as one, and its numbers place it.
      const said = await act(file.id, file.version, { type: 'describe', kind: 'correspondence' });
      expect(said.statusCode, said.body).toBe(200);
      await t.services.background.settle();
      const read = await fileOf(file.documentId);
      expect(read).toMatchObject({ adminId: holding, kind: 'correspondence', readState: 'read' });
      expect(read.problems.map((p) => p.code)).not.toContain('private_person');
    });
  });

  it('keeps an approval of a person’s income tax out of a BV, with nothing read from it, even with AI on', async () => {
    await t.services.db
      .update(financeAdministrations)
      .set({ aiReading: { enabled: true, provider: 'claude', model: 'claude-test' } as never })
      .where(eq(financeAdministrations.id, holding));
    const approval = minimalPdfPages([
      [
        'Akkoordverklaring',
        'Hierbij geef ik akkoord voor de aangifte inkomstenbelasting 2025',
        `Voorbeeld Holding B.V. ${HOLDING_VAT}`,
      ],
    ]);
    await withReaders({ readFile: readAccountantFile }, async () => {
      const file = await fileOf(await upload('akkoord-ib-2025.pdf', approval));
      expect(file).toMatchObject({
        adminId: null,
        kind: 'client_approval',
        topic: 'income_tax',
        readState: 'unread',
        identifiers: { vatNumbers: [], privatePerson: false },
      });
      expect(file.problems).toContainEqual({ code: 'private_person', at: null });
      const facts = await t.services.db
        .select()
        .from(financeAccountantFacts)
        .where(eq(financeAccountantFacts.fileId, file.id));
      expect(facts).toEqual([]);
      const pages = await t.services.db
        .select()
        .from(financeDocumentPages)
        .where(eq(financeDocumentPages.documentId, file.documentId));
      expect(pages).toEqual([]);
      expect(
        (await act(file.id, file.version, { type: 'assign', administrationId: holding })).statusCode,
      ).toBe(400);
      // Made private by the owner as well: still a person's own, so still no BV.
      const hidden = await act(file.id, file.version, { type: 'private' });
      expect(hidden.json().file.problems).toContainEqual({ code: 'private_person', at: null });
      expect(
        (await act(file.id, hidden.json().file.version, { type: 'assign', administrationId: holding }))
          .statusCode,
      ).toBe(400);
    });
  });

  it('places a file kept as a person’s income tax by its own numbers once the owner says what it is', async () => {
    // Words of a person's income tax, no citizen service number: kept in the eenmanszaak it was added in.
    const byWords = {
      kind: 'income_tax_return' as const,
      topic: 'income_tax' as const,
      role: 'copy' as const,
      readSource: 'text' as const,
      fiscalYear: 2025,
      problems: [{ code: 'private_person' as const, at: null }],
    };
    const bytes = (vat: string, tag: string) =>
      Buffer.from(
        JSON.stringify({
          fake: byWords,
          described: { ...byWords, identifiers: ids({ vat }), problems: [] },
          tag,
        }),
      );
    const readFile: AccountantReaders['readFile'] = async (input) => {
      const parsed = JSON.parse(input.bytes.toString('utf8')) as { described?: object };
      return input.describedAs && parsed.described ? fakeRead(parsed.described) : fakeReaders.readFile(input);
    };
    await withReaders({ readFile }, async () => {
      // Its own numbers name the holding: what the owner says it is doesn't keep it in the eenmanszaak.
      const file = await fileOf(await upload('stuk-holding.pdf', bytes(HOLDING_VAT, 'placed'), studio));
      expect(file).toMatchObject({ adminId: studio, kind: 'income_tax_return' });
      const said = await act(file.id, file.version, { type: 'describe', kind: 'corporate_tax_return' });
      expect(said.statusCode, said.body).toBe(200);
      await t.services.background.settle();
      const read = await fileOf(file.documentId);
      expect(read).toMatchObject({ adminId: null, kind: 'corporate_tax_return' });
      expect(read.problems.map((p) => p.code)).toContain('other_business');

      // A letter, not the income tax it was taken for: it no longer goes with a person's income tax.
      const letter = await fileOf(await upload('brief.pdf', bytes(STUDIO_VAT, 'letter'), studio));
      const described = await act(letter.id, letter.version, { type: 'describe', kind: 'correspondence' });
      expect(described.statusCode, described.body).toBe(200);
      await t.services.background.settle();
      expect(await fileOf(letter.documentId)).toMatchObject({
        adminId: studio,
        kind: 'correspondence',
        topic: 'other',
      });
    });
  });

  it('keeps nothing read from a file the owner says is a person’s income tax, but its original', async () => {
    const vat = 'NL000077755B01';
    const biz = (await business('Cleared', vat, '00077755')).id;
    const Q1 = { from: '2025-01-01', to: '2025-03-31' };
    const print = (numbers: ReturnType<typeof ids>, tag: string) =>
      fakeFile(
        {
          kind: 'vat_return',
          topic: 'vat',
          role: 'copy',
          readSource: 'text',
          sure: true,
          period: Q1,
          reference: `OB-2025-Q1-${tag}`,
          stampedAt: '2025-04-10T09:00:00Z',
          identifiers: numbers,
          facts: [euros('vat.1a.base', 500_000), euros('vat.1a.vat', 105_000), euros('vat.5g.vat', 105_000)],
          pages: ['Aangifte 1e kwartaal 2025', 'Rubriek 1a 5.000 1.050'],
        },
        tag,
      );
    const pagesOf = (documentId: string) =>
      t.services.db
        .select()
        .from(financeDocumentPages)
        .where(eq(financeDocumentPages.documentId, documentId));
    const factsOfFile = (fileId: string) =>
      t.services.db.select().from(financeAccountantFacts).where(eq(financeAccountantFacts.fileId, fileId));
    const markOf = (adminId: string, key: string) =>
      t.services.db
        .select()
        .from(financeAccountantFindingMarks)
        .where(
          and(eq(financeAccountantFindingMarks.adminId, adminId), eq(financeAccountantFindingMarks.key, key)),
        );

    // Read as a VAT return of a BV, with its pages, numbers and figures, and a finding the owner put away.
    const documentId = await upload('aangifte-q1-print.pdf', print(ids({ vat, kvk: '00077755' }), 'q1'), biz);
    const file = await fileOf(documentId);
    expect(file).toMatchObject({
      adminId: biz,
      kind: 'vat_return',
      periodFrom: '2025-01-01',
      periodTo: '2025-03-31',
      periodKey: '2025-Q1',
      fiscalYear: 2025,
      reference: 'OB-2025-Q1-q1',
      stampedAt: '2025-04-10T09:00:00Z',
    });
    expect(file.groupId).not.toBeNull();
    expect(await pagesOf(documentId)).toHaveLength(2);
    expect((await factsOfFile(file.id)).length).toBeGreaterThan(0);
    const rested = must(
      (await list(biz)).findings.find((f) => f.fileIds.includes(file.id)),
      'finding',
    );
    expect((await press(rested, 'dismiss')).statusCode).toBe(200);
    expect(await markOf(biz, rested.key)).toHaveLength(1);
    await t.services.db
      .update(financeAccountantFiles)
      .set({ explanation: 'A VAT return of the first quarter.' })
      .where(eq(financeAccountantFiles.id, file.id));

    const said = await act(file.id, (await fileOf(documentId)).version, {
      type: 'describe',
      kind: 'income_tax_return',
    });
    expect(said.statusCode, said.body).toBe(200);
    const cleared = await fileOf(documentId);
    expect(cleared).toMatchObject({
      adminId: null,
      kind: 'income_tax_return',
      topic: 'income_tax',
      groupId: null,
      supersededBy: null,
      periodFrom: '2025-01-01',
      periodTo: '2025-03-31',
      periodKey: null,
      fiscalYear: 2025,
      reference: null,
      stampedAt: null,
      explanation: null,
      aiRequestedAt: null,
      identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
    });
    expect(cleared.problems).toContainEqual({ code: 'private_person', at: null });
    expect(await factsOfFile(file.id)).toEqual([]);
    expect(await pagesOf(documentId)).toEqual([]);
    expect(await markOf(biz, rested.key)).toEqual([]);
    expect((await list(biz)).findings.filter((f) => f.fileIds.includes(file.id))).toEqual([]);
    // The original stays in the archive, untouched.
    const [doc] = await t.services.db
      .select()
      .from(financeDocuments)
      .where(eq(financeDocuments.id, documentId));
    expect(doc).toMatchObject({ textExtracted: false });
    expect(await financeArchive(t.services).open(must(doc, 'document').path)).not.toBeNull();

    // The same in an eenmanszaak, where it stays: never read with AI, and its numbers gone too. A dossier of the same
    // original (the bytes came in as a document too) keeps the pages it reads.
    const shared = await upload(
      'aangifte-q1-studio.pdf',
      print(ids({ vat: STUDIO_VAT }), 'q1-studio'),
      studio,
    );
    const now = new Date(`${TODAY}T10:00:00Z`);
    const dossierId = newId('financeDossier');
    await t.services.db.insert(financeDossiers).values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: studio,
      kind: 'other',
      status: 'not_invoice',
      fields: emptyInvoiceFields(),
      createdAt: now,
      updatedAt: now,
    });
    await t.services.db
      .insert(financeDossierDocuments)
      .values({ burrowId: TEST_BURROW_ID, dossierId, documentId: shared, role: 'original', createdAt: now });
    const own = await fileOf(shared);
    const ownSaid = await act(own.id, own.version, { type: 'describe', kind: 'income_tax_return' });
    expect(ownSaid.statusCode, ownSaid.body).toBe(200);
    expect(await fileOf(shared)).toMatchObject({
      adminId: studio,
      periodFrom: '2025-01-01',
      periodTo: '2025-03-31',
      periodKey: null,
      fiscalYear: 2025,
      reference: null,
      stampedAt: null,
      identifiers: { vatNumbers: [], privatePerson: false },
    });
    expect(await factsOfFile(own.id)).toEqual([]);
    expect(await pagesOf(shared)).toHaveLength(2);
    const asked = await act(own.id, ownSaid.json().file.version, { type: 'read_with_ai' });
    expect(asked.statusCode).toBe(409);
    expect(asked.json().error.details).toMatchObject({ code: 'not_ready', reason: 'private' });

    // Marking a VAT return private also clears periodKey, reference and stampedAt while keeping periodFrom/To/fiscalYear.
    const forPriv = await upload(
      'aangifte-q1-priv.pdf',
      print(ids({ vat, kvk: '00077755' }), 'q1-priv'),
      biz,
    );
    const beforePriv = await fileOf(forPriv);
    expect(beforePriv).toMatchObject({
      periodKey: '2025-Q1',
      reference: 'OB-2025-Q1-q1-priv',
      stampedAt: '2025-04-10T09:00:00Z',
    });
    const privRes = await act(beforePriv.id, beforePriv.version, { type: 'private' });
    expect(privRes.statusCode, privRes.body).toBe(200);
    expect(await fileOf(forPriv)).toMatchObject({
      adminId: null,
      periodFrom: '2025-01-01',
      periodTo: '2025-03-31',
      periodKey: null,
      fiscalYear: 2025,
      reference: null,
      stampedAt: null,
    });
  });

  it('joins a later status of a delivery to the filing its first answer joined', async () => {
    const entity = SYNTHETIC_ENTITIES.diensten;
    const biz = (await business('Gateway', entity.vat, entity.kvk)).id;
    // Made-up files read by the made-up readers, the gateway's messages by the real one.
    const readFile: AccountantReaders['readFile'] = (input) =>
      input.bytes.toString('utf8', 0, 9) === '{"fake":{'
        ? fakeReaders.readFile(input)
        : readAccountantFile(input);
    await withReaders({ readFile }, async () => {
      await upload('aangifte-gw.xbrl', vatReturn({ vat: entity.vat, reference: 'OB-2025-Q3-GW' }), biz);
      const delivered = await fileOf(
        await upload(
          'aanlever-gw.xml',
          buildDigipoortAanleverResponse({
            statuscode: '100',
            kenmerk: 'DG-GW-1',
            aanleverkenmerk: 'OB-2025-Q3-GW',
            identiteitNummer: entity.vat,
          }),
          biz,
        ),
      );
      const status = await fileOf(
        await upload(
          'status-gw.xml',
          buildDigipoortStatussenResponse({
            kenmerk: 'DG-GW-1',
            identiteitNummer: entity.vat,
            identiteitType: 'B01',
            statuses: [
              { code: '100', at: '2025-10-20T09:00:00Z', description: 'Ontvangen' },
              { code: '500', at: '2025-10-20T09:01:05Z', description: 'Geaccepteerd' },
            ],
          }),
          biz,
        ),
      );
      expect(status).toMatchObject({ adminId: biz, reference: 'DG-GW-1' });
      expect(status.groupId).not.toBeNull();
      expect(status.groupId).toBe(delivered.groupId);
      const filed = await findingOf(biz, 'vat_not_marked_filed:2025-Q3');
      expect(filed?.suggestion).toBe('mark_vat_filed');
      expect(filed?.fileIds).toContain(status.id);
    });
  });

  it('joins no refused file to the filing its answer names', async () => {
    const vat = 'NL000077744B01';
    const biz = (await business('Refused', vat, '00077744')).id;
    const filing = await fileOf(
      await upload('aangifte-rf.xbrl', vatReturn({ vat, reference: 'OB-RF-1' }), biz),
    );
    const answer = (refused: boolean, tag: string) =>
      fakeFile(
        {
          kind: 'submission_receipt',
          topic: 'other',
          role: 'evidence',
          sure: true,
          reference: `DG-RF-${tag}`,
          identifiers: ids({ vat }),
          submission: {
            status: 'accepted',
            code: '500',
            at: '2025-10-20T09:00:00Z',
            reference: `DG-RF-${tag}`,
            answers: 'OB-RF-1',
            about: null,
          },
          problems: refused ? [{ code: 'unsafe', at: null }] : [],
        },
        tag,
      );
    const kept = await fileOf(await upload('antwoord-rf.xml', answer(false, 'ok'), biz));
    expect(kept.groupId).toBe((await fileOf(filing.documentId)).groupId);
    const refused = await fileOf(await upload('antwoord-rf-2.xml', answer(true, 'bad'), biz));
    expect(refused).toMatchObject({ readState: 'refused', groupId: null });
  });

  it('asks no dividend answer for a year that ended before the books start', async () => {
    const vat = 'NL000077733B01';
    const biz = (await business('Early', vat, '00077733')).id;
    await upload(
      'dividendbelasting-2024.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2024-06-01', to: '2024-06-01' },
          identifiers: ids({ vat }),
          facts: [euros('div.dividend', 500_000)],
        },
        'div-early',
      ),
      biz,
    );
    const shown = await list(biz);
    expect(shown.groups.map((g) => g.topic)).toEqual(['dividend_tax']);
    expect(shown.findings.filter((f) => f.kind.startsWith('dividend'))).toEqual([]);
  });

  it('takes a return’s VAT figures for a quarter from before the business went monthly', async () => {
    const vat = 'NL000077744B01';
    const made = await business('Cadence', vat, '00077744');
    const switched = await call('PATCH', `/administrations/${made.id}`, {
      expectedVersion: made.version,
      changes: { vatPeriod: 'month' },
      effectiveFrom: '2026-01-01',
    });
    expect(switched.statusCode, switched.body).toBe(200);
    await upload('aangifte-cadence-q3.xbrl', vatReturn({ vat, reference: 'REF-C' }), made.id);
    const missing = must(await findingOf(made.id, 'vat_reference_missing:2025-Q3'), 'finding');
    const applied = await press(missing, 'apply');
    expect(applied.statusCode, applied.body).toBe(200);
    const kept = await t.services.db
      .select()
      .from(financeReferenceVat)
      .where(and(eq(financeReferenceVat.adminId, made.id), eq(financeReferenceVat.periodKey, '2025-Q3')));
    expect(kept.find((r) => r.rubric === '5g')).toMatchObject({ vat: 210_000 });
  });

  it('compares dividend tax against outgoing bank lines to the dividend tax account, checks coverage, and gates by session minor', async () => {
    const rsin = '123456782';
    const vat = `NL${rsin}B01`;
    const biz = (await business('Dividend Bank', vat, '00077755')).id;
    const named = { vatNumbers: [vat], rsins: [rsin], kvks: [], names: [], privatePerson: false };
    const now = new Date(`${TODAY}T10:00:00Z`);

    const makeIban = (account: number) => {
      const bban = `INGB${String(account).padStart(10, '0')}`;
      const digits = `${bban}NL00`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
      return `NL${String(98n - (BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
    };

    const addBankAccount = async (adminId: string, accountNo: number) => {
      const iban = makeIban(accountNo);
      const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
        iban,
        name: 'Checking',
        currency: 'EUR',
        accountCode: '1100',
      });
      expect(res.statusCode, res.body).toBe(200);
      return { id: (res.json().bankAccount as { id: string }).id, iban };
    };

    const addStatement = async (
      adminId: string,
      bankAccountId: string,
      fromDate: string,
      toDate: string,
      openingBalance: number,
      closingBalance: number,
    ) => {
      const docId = newId('financeDocument');
      const digest = sha256(Buffer.from(`${adminId}:${bankAccountId}:${fromDate}:${toDate}`));
      await t.services.db.insert(financeDocuments).values({
        id: docId,
        burrowId: TEST_BURROW_ID,
        sha256: digest,
        size: 64,
        mediaType: 'application/xml',
        originalName: `stmt-${fromDate}.xml`,
        path: `sha256/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest}`,
        firstSource: 'upload',
        receivedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      const stmtId = newId('financeStatement');
      await t.services.db.insert(financeBankStatements).values({
        id: stmtId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankAccountId,
        documentId: docId,
        statementRef: stmtId,
        fromDate,
        toDate,
        openingBalance,
        closingBalance,
        currency: 'EUR',
        createdAt: now,
      });
      return stmtId;
    };

    const addBankLine = async (
      adminId: string,
      bankAccountId: string,
      statementId: string,
      over: {
        bookingDate: string;
        amount: number;
        description: string;
        status?: 'new' | 'proposed' | 'booked' | 'ignored';
        counterpartyIban?: string;
        currency?: string;
      },
    ) => {
      const id = newId('financeBankLine');
      await t.services.db.insert(financeBankLines).values({
        id,
        burrowId: TEST_BURROW_ID,
        statementId,
        bankAccountId,
        adminId,
        bookingDate: over.bookingDate,
        amount: over.amount,
        currency: over.currency ?? 'EUR',
        counterpartyName: 'Belastingdienst',
        counterpartyIban: over.counterpartyIban ?? 'NL04RABO0200181890',
        description: over.description,
        lineHash: sha256(Buffer.from(`${id}:${over.bookingDate}:${over.amount}`)),
        status: over.status ?? 'new',
        createdAt: now,
        updatedAt: now,
      });
      return id;
    };

    const [mara] = await t.services.db
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    const [account] = await t.services.db
      .select()
      .from(authAccounts)
      .where(eq(authAccounts.id, mara?.accountId ?? ''));
    const runRoute = (
      id: 'finance.accountant' | 'finance.accountantFile' | 'finance.accountantFindingAct',
      req: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
      minor: number,
    ) => {
      const def = ROUTES.find((r) => r.endpoint.id === id);
      if (!def) throw new Error(`missing route ${id}`);
      return runApiHandler(
        t.services,
        def,
        id,
        account ?? null,
        { params: { burrow: 'burrow-hq', ...req.params }, query: req.query, body: req.body },
        minor,
      );
    };

    // Upload a dividend tax return made available 2026-01-15 (due 2026-02-15; TODAY is 2026-03-15, past due).
    const divDoc = await upload(
      'div-2026-01.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2026-01-15', to: '2026-01-15' },
          identifiers: named,
          facts: [
            euros('div.dividend', 4_000_000),
            euros('div.tax', 600_000),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2026-01-15' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-jan',
      ),
      biz,
    );
    const divFile = await fileOf(divDoc);

    // Also upload a return not yet due (made available 2026-03-01, due 2026-04-01) and an exempt return (tax 0).
    await upload(
      'div-2026-03.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2026-03-01', to: '2026-03-01' },
          identifiers: named,
          facts: [
            euros('div.dividend', 1_000_000),
            euros('div.tax', 150_000),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2026-03-01' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-mar',
      ),
      biz,
    );
    await upload(
      'div-2026-01-exempt.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2026-01-20', to: '2026-01-20' },
          identifiers: named,
          facts: [
            euros('div.dividend', 2_000_000),
            euros('div.exempt', 2_000_000),
            euros('div.tax', 0),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2026-01-20' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-exempt',
      ),
      biz,
    );

    // 1. No bank statements yet: don't accuse.
    expect(await findingOf(biz, 'dividend_tax_unpaid:2026-01')).toBeUndefined();

    // 2. Bank statements stop at 2026-02-15 (due day, before the 5-day grace ends on 2026-02-20): still don't accuse.
    const bank = await addBankAccount(biz, 8_100_001);
    const janStmt = await addStatement(biz, bank.id, '2026-01-01', '2026-02-15', 10_000_000, 10_000_000);
    expect(await findingOf(biz, 'dividend_tax_unpaid:2026-01')).toBeUndefined();

    // 3. Bank statements cover through 2026-03-15 (past grace end 2026-02-20): past-due Jan return raises
    //    dividend_tax_unpaid keyed by month with the month's {from, to}; not-yet-due March return and exempt return raise nothing.
    const febMarStmt = await addStatement(biz, bank.id, '2026-02-16', '2026-03-15', 10_000_000, 10_000_000);
    const unpaid = must(await findingOf(biz, 'dividend_tax_unpaid:2026-01'), 'dividend_tax_unpaid');
    expect(unpaid).toMatchObject({
      kind: 'dividend_tax_unpaid',
      period: { from: '2026-01-01', to: '2026-01-31' },
      periodKey: null,
      fiscalYear: 2026,
      ours: 0,
      theirs: 600_000,
      difference: -600_000,
      rows: [{ key: 'div.tax', ours: 0, theirs: 600_000, difference: -600_000 }],
      fileIds: [divFile.id],
      suggestion: null,
      state: 'open',
    });
    expect(unpaid.bankLineIds).toBeUndefined();
    expect(await findingOf(biz, 'dividend_tax_unpaid:2026-03')).toBeUndefined();

    // A payment naming another business's RSIN does not count for this business.
    await addBankLine(biz, bank.id, janStmt, {
      bookingDate: '2026-01-24',
      amount: -600_000,
      description: 'Belastingdienst 234567892DIB26011001',
      status: 'new',
    });
    expect(await findingOf(biz, 'dividend_tax_unpaid:2026-01')).toMatchObject({ ours: 0, theirs: 600_000 });

    // Gating: apps below FINANCE_ACCOUNTANT_DIVIDEND_MINOR don't see the new finding in list, file view, To do or counts.
    const oldList = (
      await runRoute(
        'finance.accountant',
        { query: { administrationId: biz } },
        FINANCE_ACCOUNTANT_DIVIDEND_MINOR - 1,
      )
    ).body as { findings: FinanceAccountantFinding[] };
    const newList = (
      await runRoute(
        'finance.accountant',
        { query: { administrationId: biz } },
        FINANCE_ACCOUNTANT_DIVIDEND_MINOR,
      )
    ).body as { findings: FinanceAccountantFinding[] };
    expect(oldList.findings.some((f) => f.kind === 'dividend_tax_unpaid')).toBe(false);
    expect(newList.findings.some((f) => f.kind === 'dividend_tax_unpaid')).toBe(true);

    const oldFile = (
      await runRoute(
        'finance.accountantFile',
        { params: { fileId: divFile.id } },
        FINANCE_ACCOUNTANT_DIVIDEND_MINOR - 1,
      )
    ).body as { findings: FinanceAccountantFinding[] };
    const newFile = (
      await runRoute(
        'finance.accountantFile',
        { params: { fileId: divFile.id } },
        FINANCE_ACCOUNTANT_DIVIDEND_MINOR,
      )
    ).body as { findings: FinanceAccountantFinding[] };
    expect(oldFile.findings.some((f) => f.kind === 'dividend_tax_unpaid')).toBe(false);
    expect(newFile.findings.some((f) => f.kind === 'dividend_tax_unpaid')).toBe(true);

    await expect(
      runRoute(
        'finance.accountantFindingAct',
        {
          body: {
            administrationId: biz,
            key: unpaid.key,
            action: 'dismiss',
            expected: { ours: unpaid.ours, theirs: unpaid.theirs, digest: unpaid.digest },
          },
        },
        FINANCE_ACCOUNTANT_DIVIDEND_MINOR - 1,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });

    const oldTodo = await todo(FINANCE_ACCOUNTANT_DIVIDEND_MINOR - 1, biz);
    const newTodo = await todo(FINANCE_ACCOUNTANT_DIVIDEND_MINOR, biz);
    const todoKey = `a:${biz}:dividend_tax_unpaid:2026-01`;
    expect(oldTodo.items.some((i) => i.key === todoKey)).toBe(false);
    expect(newTodo.items.some((i) => i.key === todoKey)).toBe(true);
    expect(oldTodo.counts.look).toBe(newTodo.counts.look - 1);

    // 4. An unbooked outgoing payment to NL04RABO0200181890 (with dots and hyphens in the IBAN) for a different amount
    //    switches it to dividend_tax_paid_differs.
    const line1 = await addBankLine(biz, bank.id, janStmt, {
      bookingDate: '2026-01-25',
      amount: -500_000,
      counterpartyIban: 'NL04-RABO.0200 1818-90',
      description: `Belastingdienst ${rsin}DIB26011001`,
      status: 'new',
    });
    expect(await findingOf(biz, 'dividend_tax_unpaid:2026-01')).toBeUndefined();
    const differs = must(
      await findingOf(biz, 'dividend_tax_paid_differs:2026-01'),
      'dividend_tax_paid_differs',
    );
    expect(differs).toMatchObject({
      kind: 'dividend_tax_paid_differs',
      period: { from: '2026-01-01', to: '2026-01-31' },
      ours: 500_000,
      theirs: 600_000,
      difference: -100_000,
      rows: [{ key: 'div.tax', ours: 500_000, theirs: 600_000, difference: -100_000 }],
      fileIds: [divFile.id],
      bankLineIds: [line1],
      suggestion: null,
    });
    const oldListDiff = (
      await runRoute(
        'finance.accountant',
        { query: { administrationId: biz } },
        FINANCE_ACCOUNTANT_DIVIDEND_MINOR - 1,
      )
    ).body as { findings: FinanceAccountantFinding[] };
    expect(oldListDiff.findings.some((f) => f.kind === 'dividend_tax_paid_differs')).toBe(false);
    expect(oldListDiff.findings.every((f) => f.bankLineIds === undefined)).toBe(true);
    const oldTodoDiff = await todo(FINANCE_ACCOUNTANT_DIVIDEND_MINOR - 1, biz);
    const newTodoDiff = await todo(FINANCE_ACCOUNTANT_DIVIDEND_MINOR, biz);
    const diffTodoKey = `a:${biz}:dividend_tax_paid_differs:2026-01`;
    expect(oldTodoDiff.items.some((i) => i.key === diffTodoKey)).toBe(false);
    expect(newTodoDiff.items.find((i) => i.key === diffTodoKey)?.accountantFinding?.bankLineIds).toEqual([
      line1,
    ]);
    expect(oldTodoDiff.counts.look).toBe(newTodoDiff.counts.look - 1);

    // Dismissing holds until the paid amount moves; an ignored bank line doesn't move it.
    expect((await press(differs, 'dismiss')).json().finding.state).toBe('dismissed');
    await addBankLine(biz, bank.id, febMarStmt, {
      bookingDate: '2026-02-05',
      amount: -100_000,
      description: `${rsin}DIB26011002`,
      status: 'ignored',
    });
    expect((await findingOf(biz, 'dividend_tax_paid_differs:2026-01'))?.state).toBe('dismissed');

    // A second (booked) payment brings the total to €5,500: digest moves, so the finding reopens. It counts the booked
    // payment but links only the one that still waits, the only one the Bank tab opens.
    await addBankLine(biz, bank.id, febMarStmt, {
      bookingDate: '2026-02-10',
      amount: -50_000,
      description: `${rsin}DIB26011003`,
      status: 'booked',
    });
    expect(await findingOf(biz, 'dividend_tax_paid_differs:2026-01')).toMatchObject({
      ours: 550_000,
      theirs: 600_000,
      difference: -50_000,
      bankLineIds: [line1],
      state: 'open',
    });

    // A returned (incoming) payment from the dividend tax account subtracts from the net paid amount.
    await addBankLine(biz, bank.id, febMarStmt, {
      bookingDate: '2026-02-11',
      amount: 25_000,
      description: `Retour ${rsin}DIB26011003`,
      status: 'booked',
    });
    expect(await findingOf(biz, 'dividend_tax_paid_differs:2026-01')).toMatchObject({
      ours: 525_000,
      theirs: 600_000,
      difference: -75_000,
      bankLineIds: [line1],
      state: 'open',
    });

    // Paying the remaining €750 brings the net total to the exact €6,000: both findings clear.
    await addBankLine(biz, bank.id, febMarStmt, {
      bookingDate: '2026-02-12',
      amount: -75_000,
      description: `${rsin}DIB26011004`,
      status: 'booked',
    });
    expect(await findingOf(biz, 'dividend_tax_paid_differs:2026-01')).toBeUndefined();
    expect(await findingOf(biz, 'dividend_tax_unpaid:2026-01')).toBeUndefined();

    // 5. Coverage via the bank link alone (no stored statements, quiet days proved through 2026-02-28).
    const linkVat = 'NL000077766B01';
    const linkedBiz = (await business('Dividend Linked', linkVat, '00077766')).id;
    const linkedBank = await addBankAccount(linkedBiz, 8_100_002);
    await upload(
      'div-linked-2026-01.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2026-01-15', to: '2026-01-15' },
          identifiers: ids({ vat: linkVat }),
          facts: [
            euros('div.tax', 300_000),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2026-01-15' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-linked',
      ),
      linkedBiz,
    );
    expect(await findingOf(linkedBiz, 'dividend_tax_unpaid:2026-01')).toBeUndefined();
    const linkId = newId('financeBankLink');
    await t.services.db.insert(financeBankLinks).values({
      id: linkId,
      burrowId: TEST_BURROW_ID,
      provider: 'ponto',
      clientIdEnc: 'enc-id',
      clientSecretEnc: 'enc-secret',
      clientIdEnd: '0000',
      createdAt: now,
      updatedAt: now,
    });
    await t.services.db.insert(financeBankLinkAccounts).values({
      linkId,
      burrowId: TEST_BURROW_ID,
      providerAccountId: 'prov_div_1',
      iban: linkedBank.iban,
      name: 'Checking',
      currency: 'EUR',
      status: 'current',
      startDay: '2026-01-01',
      startClosing: 5_000_000,
      through: '2026-02-28',
      createdAt: now,
      updatedAt: now,
    });
    expect(await findingOf(linkedBiz, 'dividend_tax_unpaid:2026-01')).toMatchObject({
      kind: 'dividend_tax_unpaid',
      period: { from: '2026-01-01', to: '2026-01-31' },
      ours: 0,
      theirs: 300_000,
      difference: -300_000,
    });

    // 6. Several returns in one made-available month with different group fiscal years still sum into one month
    //    finding when filtering by fiscalYear, and appear on both returns' file pages.
    const multiRsin = '800000018';
    const multiVat = `NL${multiRsin}B01`;
    const multiBiz = (await business('Dividend Multi', multiVat, '00077788')).id;
    const multiNamed = {
      vatNumbers: [multiVat],
      rsins: [multiRsin],
      kvks: [],
      names: [],
      privatePerson: false,
    };
    const multiBank = await addBankAccount(multiBiz, 8_100_003);
    const multiStmt = await addStatement(
      multiBiz,
      multiBank.id,
      '2026-01-01',
      '2026-03-15',
      10_000_000,
      10_000_000,
    );
    const retADoc = await upload(
      'div-multi-a.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          period: { from: '2026-01-05', to: '2026-01-05' },
          fiscalYear: 2026,
          identifiers: multiNamed,
          facts: [
            euros('div.tax', 200_000),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2026-01-05' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-multi-a',
      ),
      multiBiz,
    );
    const retBDoc = await upload(
      'div-multi-b.xbrl',
      fakeFile(
        {
          kind: 'dividend_tax_return',
          topic: 'dividend_tax',
          role: 'main',
          readSource: 'xbrl',
          sure: true,
          // Stored under fiscal year 2025 (multi-month 2025 period) while made available in Jan 2026.
          period: { from: '2025-01-01', to: '2025-12-31' },
          fiscalYear: 2025,
          identifiers: multiNamed,
          facts: [
            euros('div.tax', 400_000),
            {
              key: 'div.made_available_on',
              value: { type: 'date', date: '2026-01-20' },
              evidence: { source: 'xbrl', concept: 'DividendMadeAvailableDate', context: null },
            },
          ],
        },
        'div-multi-b',
      ),
      multiBiz,
    );
    const retAFile = await fileOf(retADoc);
    const retBFile = await fileOf(retBDoc);
    expect(retAFile.fiscalYear).toBe(2026);
    expect(retBFile.fiscalYear).toBe(2025);

    // Filtering the list to fiscalYear 2026 still sums both returns (€6,000) into ONE month finding.
    const fy2026 = (await list(multiBiz, 2026)).findings.filter((f) => f.kind === 'dividend_tax_unpaid');
    expect(fy2026).toHaveLength(1);
    expect(fy2026[0]).toMatchObject({
      key: 'dividend_tax_unpaid:2026-01',
      period: { from: '2026-01-01', to: '2026-01-31' },
      fiscalYear: 2026,
      ours: 0,
      theirs: 600_000,
      difference: -600_000,
      fileIds: [retAFile.id, retBFile.id],
      groupId: null,
    });

    // Both returns' file pages show that same finding.
    for (const fId of [retAFile.id, retBFile.id]) {
      const view = (
        await runRoute(
          'finance.accountantFile',
          { params: { fileId: fId } },
          FINANCE_ACCOUNTANT_DIVIDEND_MINOR,
        )
      ).body as { findings: FinanceAccountantFinding[] };
      expect(view.findings.filter((f) => f.key === 'dividend_tax_unpaid:2026-01')).toHaveLength(1);
    }

    // A full payment that bounced back still leaves the month unpaid (not paid_differs).
    await addBankLine(multiBiz, multiBank.id, multiStmt, {
      bookingDate: '2026-02-01',
      amount: -600_000,
      description: `${multiRsin}DIB26011001`,
      status: 'booked',
    });
    await addBankLine(multiBiz, multiBank.id, multiStmt, {
      bookingDate: '2026-02-02',
      amount: 600_000,
      description: `Retour ${multiRsin}DIB26011001`,
      status: 'booked',
    });
    expect(
      (await list(multiBiz, 2026)).findings.filter((f) => f.kind.startsWith('dividend_tax_')),
    ).toMatchObject([
      { key: 'dividend_tax_unpaid:2026-01', ours: 0, theirs: 600_000, fileIds: [retAFile.id, retBFile.id] },
    ]);

    // Paying the combined €6,000 clears the month under both fiscalYear 2026 and all years (no false overpayment).
    await addBankLine(multiBiz, multiBank.id, multiStmt, {
      bookingDate: '2026-02-05',
      amount: -600_000,
      description: `${multiRsin}DIB26011002`,
      status: 'booked',
    });
    expect((await list(multiBiz, 2026)).findings.filter((f) => f.kind.startsWith('dividend_tax_'))).toEqual(
      [],
    );
    expect((await list(multiBiz)).findings.filter((f) => f.kind.startsWith('dividend_tax_'))).toEqual([]);
  });

  it('keeps the owner’s business choice across a restart, clears it on private, none or remove, and still lets privacy win', async () => {
    const bizVat = 'NL000077711B01';
    const biz = (await business('Placed', bizVat, '00077711')).id;
    const now = new Date(`${TODAY}T10:00:00Z`);
    const stale = new Date(now.getTime() - 15 * 60_000);
    const age = (fileId: string) =>
      t.services.db
        .update(financeAccountantFiles)
        .set({ updatedAt: stale })
        .where(eq(financeAccountantFiles.id, fileId));
    const factsOfFile = (fileId: string) =>
      t.services.db.select().from(financeAccountantFacts).where(eq(financeAccountantFacts.fileId, fileId));
    const pagesOfDoc = (documentId: string) =>
      t.services.db
        .select()
        .from(financeDocumentPages)
        .where(eq(financeDocumentPages.documentId, documentId));
    /** Assigns while dropping the immediate background read, as if the box restarted right after commit. */
    const assignAndRestart = async (fileId: string, version: number, administrationId: string | null) => {
      const spy = vi.spyOn(t.services.background, 'serial').mockImplementation(() => {});
      try {
        return await act(fileId, version, { type: 'assign', administrationId });
      } finally {
        spy.mockRestore();
      }
    };

    // 1. Assigned to a business whose numbers the file contradicts, then restarted before the background read runs:
    // the stuck-file round keeps the owner's business choice.
    const contradicted = await upload(
      'aangifte-placed-restart.xbrl',
      vatReturn({ vat: STUDIO_VAT, reference: 'REF-PLACED-1' }),
      biz,
    );
    const first = await fileOf(contradicted);
    expect(first).toMatchObject({ adminId: null, placedAt: null });
    const priv1 = await act(first.id, first.version, { type: 'private' });
    expect(priv1.statusCode, priv1.body).toBe(200);
    const assigned1 = await assignAndRestart(first.id, priv1.json().file.version, biz);
    expect(assigned1.statusCode, assigned1.body).toBe(200);
    const stuck1 = await fileOf(contradicted);
    expect(stuck1).toMatchObject({ adminId: biz, readState: 'reading', privateAt: null });
    expect(stuck1.placedAt).not.toBeNull();
    await age(stuck1.id);
    expect(await readStuckAccountantFiles(t.services, now)).toBe(1);
    const survived = await fileOf(contradicted);
    expect(survived).toMatchObject({ adminId: biz, readState: 'read' });
    expect(survived.placedAt).not.toBeNull();
    expect(survived.groupId).not.toBeNull();
    expect(survived.problems.map((p) => p.code)).not.toContain('other_business');
    expect(survived.problems.map((p) => p.code)).not.toContain('unknown_business');
    expect((await factsOfFile(survived.id)).length).toBeGreaterThan(0);

    // 2. Marked private after being placed (even while still reading): placed_at clears, and the stuck-file round
    // does not place it back into the old business or read it.
    const forPrivate = await upload(
      'aangifte-placed-private.xbrl',
      vatReturn({ vat: STUDIO_VAT, reference: 'REF-PLACED-2' }),
      biz,
    );
    const second = await fileOf(forPrivate);
    const priv2a = await act(second.id, second.version, { type: 'private' });
    const assigned2 = await assignAndRestart(second.id, priv2a.json().file.version, biz);
    expect(assigned2.statusCode, assigned2.body).toBe(200);
    expect((await fileOf(forPrivate)).placedAt).not.toBeNull();
    const priv2b = await act(second.id, assigned2.json().file.version, { type: 'private' });
    expect(priv2b.statusCode, priv2b.body).toBe(200);
    const clearedPrivate = await fileOf(forPrivate);
    expect(clearedPrivate).toMatchObject({ adminId: null, placedAt: null, readState: 'unread' });
    expect(clearedPrivate.privateAt).not.toBeNull();
    await age(clearedPrivate.id);
    expect(await readStuckAccountantFiles(t.services, now)).toBe(0);
    expect(await fileOf(forPrivate)).toMatchObject({ adminId: null, placedAt: null, readState: 'unread' });
    expect(await factsOfFile(clearedPrivate.id)).toEqual([]);

    // 3. Assigned to none clears placed_at, so a stuck-file round no longer keeps the old business; remove clears it too.
    const forNone = await upload(
      'aangifte-placed-none.xbrl',
      vatReturn({ vat: 'NL000099988B01', reference: 'REF-PLACED-3' }),
      biz,
    );
    const third = await fileOf(forNone);
    const priv3 = await act(third.id, third.version, { type: 'private' });
    const assigned3 = await assignAndRestart(third.id, priv3.json().file.version, biz);
    expect(assigned3.statusCode, assigned3.body).toBe(200);
    const unassigned3 = await act(third.id, assigned3.json().file.version, {
      type: 'assign',
      administrationId: null,
    });
    expect(unassigned3.statusCode, unassigned3.body).toBe(200);
    expect(await fileOf(forNone)).toMatchObject({ adminId: null, placedAt: null, readState: 'reading' });
    await age(third.id);
    expect(await readStuckAccountantFiles(t.services, now)).toBe(1);
    const afterNone = await fileOf(forNone);
    expect(afterNone).toMatchObject({ adminId: null, placedAt: null, readState: 'read' });
    expect(afterNone.problems.map((p) => p.code)).toContain('unknown_business');

    const placedForRemove = await act(afterNone.id, afterNone.version, {
      type: 'assign',
      administrationId: biz,
    });
    expect(placedForRemove.statusCode, placedForRemove.body).toBe(200);
    expect((await fileOf(forNone)).placedAt).not.toBeNull();
    const removed = await act(afterNone.id, placedForRemove.json().file.version, { type: 'remove' });
    expect(removed.statusCode, removed.body).toBe(200);
    const afterRemove = await fileOf(forNone);
    expect(afterRemove.placedAt).toBeNull();
    expect(afterRemove.removedAt).not.toBeNull();

    // 4. A BSN found on that stuck re-read wins over the owner's placement: the file leaves the BV, clears what was
    // read and clears placed_at, and can only go into an eenmanszaak.
    const cleanDoc = await upload(
      'brief-bsn-reread.pdf',
      fakeFile(
        {
          kind: 'correspondence',
          topic: 'other',
          role: 'attachment',
          readSource: 'text',
          sure: true,
          identifiers: ids({ vat: bizVat }),
          facts: [euros('vat.5g.vat', 10_000)],
          pages: ['Voorbeeld Placed B.V.'],
        },
        'bsn-reread',
      ),
      biz,
    );
    const fourth = await fileOf(cleanDoc);
    const priv4 = await act(fourth.id, fourth.version, { type: 'private' });
    const assigned4 = await assignAndRestart(fourth.id, priv4.json().file.version, biz);
    expect(assigned4.statusCode, assigned4.body).toBe(200);
    expect(await fileOf(cleanDoc)).toMatchObject({ adminId: biz, readState: 'reading' });
    expect((await fileOf(cleanDoc)).placedAt).not.toBeNull();
    await age(fourth.id);

    const bsnReader: AccountantReaders['readFile'] = async () =>
      fakeRead({
        kind: 'correspondence',
        topic: 'other',
        role: 'attachment',
        readSource: 'text',
        sure: false,
        identifiers: ids({ vat: bizVat, privatePerson: true }),
        facts: [euros('vat.5g.vat', 10_000)],
        pages: ['BSN 123456782'],
        problems: [{ code: 'private_person', at: null }],
      });
    await withReaders({ readFile: bsnReader }, async () => {
      expect(await readStuckAccountantFiles(t.services, now)).toBe(1);
    });
    const afterBsn = await fileOf(cleanDoc);
    expect(afterBsn).toMatchObject({
      adminId: null,
      placedAt: null,
      identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: true },
    });
    expect(afterBsn.problems).toContainEqual({ code: 'private_person', at: null });
    expect(await factsOfFile(afterBsn.id)).toEqual([]);
    expect(await pagesOfDoc(cleanDoc)).toEqual([]);
    expect(
      (await act(afterBsn.id, afterBsn.version, { type: 'assign', administrationId: biz })).statusCode,
    ).toBe(400);
    const toSole = await act(afterBsn.id, afterBsn.version, { type: 'assign', administrationId: studio });
    expect(toSole.statusCode, toSole.body).toBe(200);
    expect((await fileOf(cleanDoc)).adminId).toBe(studio);
    expect((await fileOf(cleanDoc)).placedAt).not.toBeNull();
  });
});
