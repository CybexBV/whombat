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
import { api, type FinanceAccountantBatchStored, type FinanceAccountantFinding } from '@whombat/core';
import { FINANCE_ACCOUNTANT_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../../channels/testing';
import {
  accounts as authAccounts,
  burrows,
  financeAccountantFacts,
  financeAccountantFiles,
  financeAdministrations,
  financeDocuments,
  financeDossierDocuments,
  financeReferenceVat,
  principals,
} from '../../db/schema/index';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeTodo } from '../todo';
import { financeUploadTarget } from '../uploads';
import { batchDir } from './batches';
import { financeAccountantFileAct } from './commands';
import { useAccountantReaders } from './readers';
import { fakeFile, fakeReaders, fakeZip, sha256 } from './test-helpers/fake-readers';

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

const list = async (administrationId: string) => {
  const res = await call('GET', `/accountant?administrationId=${administrationId}`);
  expect(res.statusCode, res.body).toBe(200);
  expect(api.finance.accountant.response.safeParse(res.json()).success).toBe(true);
  return api.finance.accountant.response.parse(res.json());
};

const findingOf = async (administrationId: string, key: string) =>
  (await list(administrationId)).findings.find((f) => f.key === key);

const press = (
  finding: Pick<FinanceAccountantFinding, 'administrationId' | 'key' | 'ours' | 'theirs'>,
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
      expected: { ours: finding.ours, theirs: finding.theirs },
    },
    who,
  );

const act = (fileId: string, version: number, action: Record<string, unknown>, who = owner) =>
  call('POST', `/accountant/files/${fileId}`, { expectedVersion: version, action }, who);

const todo = (minor: number) =>
  financeTodo(
    t.services.db,
    TEST_BURROW_ID,
    { administrationId: holding, limit: 100 } as Parameters<typeof financeTodo>[2],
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
    // Made private, it leaves its business and keeps nothing read.
    const madePrivate = await act(second.id, asked.json().file.version, { type: 'private' });
    expect(madePrivate.json().file).toMatchObject({
      administrationId: null,
      readState: 'unread',
      factCount: 0,
    });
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
});
