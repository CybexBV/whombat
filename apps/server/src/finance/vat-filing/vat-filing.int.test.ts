/**
 * A VAT return marked filed, its settlement and payment, and *Set aside* (docs/architecture/finance.md, “VAT return:
 * filed, settled, paid”). Needs Postgres: the settlement is read from posted entries, hand settlements and statements,
 * drafted through the commit pipeline and approved into the journal, and the period package, the list for the
 * accountant and the Overview read the stored filing.
 */
import { randomBytes } from 'node:crypto';
import { api, type DraftOrigin, newId, type ProposalLine } from '@whombat/core';
import { addDays, betalingskenmerkCheckDigit, emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_VAT_FILED_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  accounts as authAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  principals,
} from '../../db/schema/index';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { buildDossierDraft } from '../booking/dossiers';
import { storeDraftProposal } from '../booking/drafts';
import { financeApproveProposal } from '../commands/booking';
import { financeSetEnabled } from '../commands/settings';
import { normalizeCounterpartyName } from '../counterparties';
import { dayIn } from '../dates';
import { approveAndPost } from '../ledger/approve';
import { financeCommand } from '../module';
import { financeTaxAssessmentSet, financeVatFile, financeVatFilingUndo } from './commands';
import { vatFilingPackageSection } from './package';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const BURROW = 'burrow-hq';
const MINOR = FINANCE_VAT_FILED_MINOR;
let ownerAccount: typeof authAccounts.$inferSelect;
let seq = 0;

type FinanceEndpointId = (typeof api.finance)[keyof typeof api.finance]['id'];
const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

// biome-ignore lint/suspicious/noExplicitAny: the helper calls typed finance endpoints by id
async function apiCall<R = any>(
  id: FinanceEndpointId,
  input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
  protocolMinor = MINOR,
): Promise<R> {
  const def = routeById.get(id);
  if (!def) throw new Error(`missing route ${id}`);
  const result = await runApiHandler(
    t.services,
    def,
    id,
    ownerAccount,
    { params: { burrow: BURROW, ...(input.params ?? {}) }, query: input.query ?? {}, body: input.body },
    protocolMinor,
  );
  const ep = Object.values(api.finance).find((e) => e.id === id);
  const checked = ep?.response.safeParse(result.body);
  expect(checked?.success, `${id}: ${JSON.stringify(result.body)}`).toBe(true);
  return result.body as R;
}

const vat = (code: ProposalLine['vatCode'], base: number) => ({ vatCode: code, vatBase: base });

function line(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: 'Test',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
    ...extra,
  };
}

/** Posts an entry through Finance's own path, with an origin (a quick answer) or as an imported opening balance. */
const postWith = financeCommand({
  name: 'test_vat_filing_post',
  schema: z.object({
    adminId: z.string(),
    entryDate: z.string(),
    kind: z.enum(['memorial', 'opening', 'bank']),
    lines: z.array(z.custom<ProposalLine>()),
    origin: z.custom<DraftOrigin>().nullable(),
    imported: z.boolean(),
  }),
  async apply(tx, ctx, input, finance) {
    const draft = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: input.adminId,
        kind: input.kind,
        entryDate: input.entryDate,
        description: 'Test',
        lines: input.lines,
        madeBy: input.imported ? 'import' : 'person',
        origin: input.origin,
      },
      ctx.now,
    );
    // Marked as the owner's own work, so approval doesn't hold it to the one-counter-line shape of an answer's draft.
    if (input.origin)
      await tx.update(financeProposals).set({ edited: true }).where(eq(financeProposals.id, draft.id));
    const posted = await approveAndPost(
      tx,
      ctx,
      {
        proposalId: draft.id,
        expectedVersion: draft.version,
        idempotencyKey: `test-${draft.id}`,
        importId: input.imported ? newId('financeImport') : null,
      },
      finance.ownerId,
    );
    return posted.entryId;
  },
});

/** Builds a dossier's draft without storing it: the booking day it would get. */
const draftDay = financeCommand({
  name: 'test_vat_filing_draft_day',
  schema: z.object({ dossierId: z.string() }),
  async apply(tx, ctx, input) {
    const [dossier] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, input.dossierId));
    if (!dossier) throw new Error('missing dossier');
    const built = await buildDossierDraft(tx, ctx, dossier, 'rule');
    if (!('draft' in built)) throw new Error(`no draft: ${built.missing.join(',')}`);
    return built.draft.entryDate;
  },
});

async function post(
  adminId: string,
  entryDate: string,
  lines: ProposalLine[],
  origin: DraftOrigin | null = null,
) {
  const r = await t.commit(IDS.mara, postWith, {
    adminId,
    entryDate,
    kind: 'memorial',
    lines,
    origin,
    imported: false,
  });
  if (r.status !== 'ok') throw new Error(`post failed: ${JSON.stringify(r)}`);
  return r.result;
}

async function createBv(name: string, over: Record<string, unknown> = {}) {
  const created = await apiCall('finance.administrationsCreate', {
    body: {
      name,
      legalName: `${name} B.V.`,
      legalForm: 'B.V.',
      formKind: 'bv',
      country: 'NL',
      registrationId: null,
      vatId: 'NL000099998B57',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2025-01-01',
      vatPeriod: 'quarter',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      officialFilerNote: null,
      chart: 'nl_small_business',
      ...over,
    },
  });
  return created.administration.id as string;
}

async function addBank(adminId: string, iban: string) {
  const res = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: { iban, name: 'Bank', currency: 'EUR', accountCode: '1100' },
  });
  return res.bankAccount.id as string;
}

async function storedDocument(receivedAt: Date) {
  seq += 1;
  const id = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 16,
      mediaType: 'application/pdf',
      originalName: `vat-filing-${seq}.pdf`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt,
      createdAt: receivedAt,
      updatedAt: receivedAt,
    });
  return id;
}

async function statement(adminId: string, bankAccountId: string, fromDate: string, toDate: string) {
  const documentId = await storedDocument(new Date());
  const id = newId('financeStatement');
  await db()
    .insert(financeBankStatements)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      documentId,
      statementRef: `VF-${seq}`,
      fromDate,
      toDate,
      openingBalance: 0,
      closingBalance: 0,
      currency: 'EUR',
      createdAt: new Date(),
    });
  return id;
}

async function purchaseDossier(adminId: string, issueDate: string, receivedAt: Date, status = 'ready') {
  seq += 1;
  const cpId = newId('financeCounterparty');
  const name = `Voorbeeld Leverancier ${seq}`;
  await db()
    .insert(financeCounterparties)
    .values({
      id: cpId,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: normalizeCounterpartyName(name),
      ibans: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  const id = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      kind: 'purchase_invoice',
      status,
      counterpartyId: cpId,
      fields: {
        ...emptyInvoiceFields(),
        documentType: 'invoice',
        invoiceNumber: `VF-${seq}`,
        issueDate,
        currency: 'EUR',
        totalGross: 1210,
        totalNet: 1000,
        totalVat: 210,
        supplier: { ...emptyInvoiceFields().supplier, name },
      },
      checks: [],
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  const documentId = await storedDocument(receivedAt);
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId: id, documentId, role: 'original', createdAt: new Date() });
  return id;
}

async function view(adminId: string, period: string, minor = MINOR) {
  return apiCall('finance.vatFiling', { query: { administrationId: adminId, period } }, minor);
}

async function file(adminId: string, period: string, fiveG: number | null, figuresKey: string) {
  return t.commit(IDS.mara, financeVatFile, {
    administrationId: adminId,
    period,
    filedOn: '2025-12-20',
    filedBy: 'accountant',
    fiveG,
    manual: [],
    figuresKey,
  });
}

/** A refused command: the pipeline throws the error a client would get. */
async function refused(run: Promise<unknown>, code: string) {
  await expect(run).rejects.toMatchObject({ extra: { details: expect.objectContaining({ code }) } });
}

async function balance(adminId: string, code: string): Promise<number> {
  const rows = await t.services.sql<{ b: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::text as b from finance_lines l
    join finance_accounts a on a.id = l.account_id where a.admin_id = ${adminId} and a.code = ${code}`;
  return Number(rows[0]?.b ?? 0);
}

async function approve(proposalId: string) {
  const [p] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  if (!p) throw new Error('missing proposal');
  const r = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId,
    expectedVersion: p.version,
    idempotencyKey: `approve-${proposalId}`,
  });
  if (r.status !== 'ok') throw new Error(`approve failed: ${JSON.stringify(r)}`);
}

beforeAll(async () => {
  const [mara] = await db()
    .select({ accountId: principals.accountId })
    .from(principals)
    .where(eq(principals.id, IDS.mara));
  const [acc] = mara?.accountId
    ? await db().select().from(authAccounts).where(eq(authAccounts.id, mara.accountId))
    : [];
  if (!acc) throw new Error('missing owner account');
  ownerAccount = acc;
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('a VAT return marked filed', () => {
  it('waits on statements and documents, then freezes the figures and drafts the settlement with its rounding', async () => {
    const admin = await createBv('Filed BV');
    const bank = await addBank(admin, 'NL74EXMP0123456789');
    // 5a €21.42 (owed, rounded down to €21) and 5b €2.10 (claimed back, rounded up to €3): 5g is €18, or €19.32 in cents.
    await post(admin, '2025-01-15', [
      line('1300', 12_342, 0),
      line('8000', 0, 10_200, vat('nl_high', 10_200)),
      line('1500', 0, 2_142, vat('nl_high', 10_200)),
    ]);
    await post(admin, '2025-02-10', [
      line('4200', 1_000, 0, vat('nl_high', 1_000)),
      line('1520', 210, 0, vat('nl_high', 1_000)),
      line('1600', 0, 1_210),
    ]);

    const waiting = await view(admin, '2025-Q1');
    expect(waiting.unavailable).toBeNull();
    expect(waiting.fiveGWhole).toBe(1_800);
    expect(waiting.blocks.map((b: { kind: string }) => b.kind)).toEqual(['statements']);
    expect(waiting.preview.kind).toBe('lines');
    const byCode = Object.fromEntries(
      waiting.preview.lines.map((l: { accountCode: string; debit: number; credit: number }) => [
        l.accountCode,
        l.debit - l.credit,
      ]),
    );
    expect(byCode).toEqual({ '1500': 2_142, '1520': -210, '1540': -1_800, '4990': -132 });
    expect(waiting.settlementDay).toBe('2025-03-31');

    // A document of the quarter not booked yet stands in the way too.
    const unbooked = await purchaseDossier(
      admin,
      '2025-03-05',
      new Date('2025-03-06T09:00:00Z'),
      'needs_review',
    );
    await statement(admin, bank, '2025-01-01', '2025-03-31');
    const docs = await view(admin, '2025-Q1');
    expect(docs.blocks).toEqual([{ kind: 'documents', count: 1 }]);
    await refused(file(admin, '2025-Q1', 1_800, docs.figuresKey), 'not_ready');
    await db().update(financeDossiers).set({ status: 'not_invoice' }).where(eq(financeDossiers.id, unbooked));

    const ready = await view(admin, '2025-Q1');
    expect(ready.blocks).toEqual([]);
    // Figures that moved since they were read are refused.
    await refused(file(admin, '2025-Q1', 1_800, 'something-else'), 'stale');
    const filed = await file(admin, '2025-Q1', 1_800, ready.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    const proposalId = filed.result.settlementProposalId as string;
    expect(proposalId).toMatch(/^fpp_/);
    const [draft] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
    expect(draft?.kind).toBe('memorial');
    expect(draft?.entryDate).toBe('2025-03-31');
    expect(new Set(draft?.lines.map((l) => l.vatCode))).toEqual(new Set(['none']));

    // Filing the same period again is refused while it stands.
    await refused(file(admin, '2025-Q1', 1_800, ready.figuresKey), 'not_ready');

    await approve(proposalId);
    for (const code of ['1500', '1520', '1530']) expect(await balance(admin, code)).toBe(0);
    expect(await balance(admin, '1540')).toBe(-1_800);
    const settled = await view(admin, '2025-Q1');
    expect(settled.filing.settlement.state).toBe('posted');
    expect(settled.filing.payment).toBe('open');
    expect(settled.filing.settled).toBe(false);
    expect(settled.correction).toBeNull();

    // Taken back and filed again: the settlement in the books is read first, so nothing new is drafted.
    expect(
      (await t.commit(IDS.mara, financeVatFilingUndo, { administrationId: admin, period: '2025-Q1' })).status,
    ).toBe('ok');
    const again = await view(admin, '2025-Q1');
    expect(again.preview.kind).toBe('nothing');
    const refiled = await file(admin, '2025-Q1', 1_800, again.figuresKey);
    if (refiled.status !== 'ok') throw new Error(JSON.stringify(refiled));
    expect(refiled.result.settlementProposalId).toBeNull();

    // The bank line that pays `vat_settlement` for the quarter makes it paid and settled.
    await post(admin, '2025-04-28', [line('1540', 1_800, 0), line('1100', 0, 1_800)], {
      kind: 'answer',
      answer: 'vat',
      vatPeriod: '2025-Q1',
    });
    const paid = await view(admin, '2025-Q1');
    expect(paid.filing.paid).toBe(1_800);
    expect(paid.filing.payment).toBe('paid');

    // A purchase invoice of the filed quarter that arrived after it is booked on the day it arrived.
    const late = await purchaseDossier(admin, '2025-03-20', new Date('2025-04-25T10:00:00Z'));
    const day = await t.commit(IDS.mara, draftDay, { dossierId: late });
    expect(day.status === 'ok' && day.result).toBe('2025-04-25');
    const listed = await view(admin, '2025-Q1');
    expect(
      listed.lateDocuments.map((d: { dossierId: string; arrivedOn: string }) => [d.dossierId, d.arrivedOn]),
    ).toEqual([[late, '2025-04-25']]);
    const q2 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2025-04-01', to: '2025-06-30' },
    });
    expect(
      q2.items.some(
        (i: { kind: string; dossierId?: string }) => i.kind === 'vat_late_document' && i.dossierId === late,
      ),
    ).toBe(true);

    // A change to the filed quarter of more than €1,000 needs a correction form within eight weeks.
    await post(admin, '2025-03-10', [
      line('1300', 1_210_000, 0),
      line('8000', 0, 1_000_000, vat('nl_high', 1_000_000)),
      line('1500', 0, 210_000, vat('nl_high', 1_000_000)),
    ]);
    const changed = await view(admin, '2025-Q1');
    const today = dayIn(new Date(), 'Europe/Amsterdam');
    expect(changed.correction).toMatchObject({
      difference: 210_000,
      rule: 'suppletie',
      lastDay: '2030-12-31',
    });
    expect([addDays(today, 56), addDays(today, 55), addDays(today, 57)]).toContain(
      changed.correction.deadline,
    );
    const q1 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2025-01-01', to: '2025-03-31' },
    });
    expect(q1.items.some((i: { kind: string }) => i.kind === 'vat_correction')).toBe(true);

    // An app from before it sees none of this.
    const older = await apiCall(
      'finance.reportsAccountant',
      { query: { administrationId: admin, from: '2025-01-01', to: '2025-06-30' } },
      MINOR - 1,
    );
    expect(older.items.some((i: { kind: string }) => i.kind.startsWith('vat_'))).toBe(false);
  });

  it('clears the VAT accounts for a nil return, and drafts nothing after a settlement by hand', async () => {
    const admin = await createBv('Nil BV');
    const bank = await addBank(admin, 'NL47EXMP0123456790');
    await statement(admin, bank, '2025-01-01', '2025-12-31');
    // Q1: as much VAT owed as claimed back.
    await post(admin, '2025-01-20', [
      line('1300', 12_100, 0),
      line('8000', 0, 10_000, vat('nl_high', 10_000)),
      line('1500', 0, 2_100, vat('nl_high', 10_000)),
    ]);
    await post(admin, '2025-02-20', [
      line('4200', 10_000, 0, vat('nl_high', 10_000)),
      line('1520', 2_100, 0, vat('nl_high', 10_000)),
      line('1600', 0, 12_100),
    ]);
    const nil = await view(admin, '2025-Q1');
    expect(nil.fiveGWhole).toBe(0);
    const nilFiled = await file(admin, '2025-Q1', 0, nil.figuresKey);
    if (nilFiled.status !== 'ok') throw new Error(JSON.stringify(nilFiled));
    expect(nilFiled.result.settlementProposalId).not.toBeNull();
    await approve(nilFiled.result.settlementProposalId as string);
    for (const code of ['1500', '1520', '1540']) expect(await balance(admin, code)).toBe(0);

    // Q2: the same, settled by hand before *Filed*.
    await post(admin, '2025-04-20', [
      line('1300', 12_100, 0),
      line('8000', 0, 10_000, vat('nl_high', 10_000)),
      line('1500', 0, 2_100, vat('nl_high', 10_000)),
    ]);
    await post(admin, '2025-05-20', [
      line('4200', 10_000, 0, vat('nl_high', 10_000)),
      line('1520', 2_100, 0, vat('nl_high', 10_000)),
      line('1600', 0, 12_100),
    ]);
    await post(admin, '2025-06-30', [
      line('1500', 2_100, 0, vat('none', 0)),
      line('1520', 0, 2_100, vat('none', 0)),
    ]);
    const hand = await view(admin, '2025-Q2');
    expect(hand.handSettlements).toHaveLength(1);
    expect(hand.preview.kind).toBe('nothing');
    const handFiled = await file(admin, '2025-Q2', 0, hand.figuresKey);
    if (handFiled.status !== 'ok') throw new Error(JSON.stringify(handFiled));
    expect(handFiled.result.settlementProposalId).toBeNull();

    // The year's period package holds both filed returns and a summary of them.
    const [row] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, admin));
    if (!row) throw new Error('missing administration');
    const ctx = {
      administration: row,
      period: '2025',
      periodKind: 'year',
      from: '2025-01-01',
      to: '2025-12-31',
      today: '2026-01-15',
      exp: 2,
    } as const;
    const snapshot = await vatFilingPackageSection.readSnapshot(db(), ctx);
    const files = new Map<string, string>();
    for await (const entry of vatFilingPackageSection.entries(
      snapshot,
      ctx,
      () => {},
      () => {},
    ))
      files.set(entry.name, Buffer.concat([...(entry.data as Iterable<Uint8Array>)]).toString('utf8'));
    expect([...files.keys()]).toEqual([
      'vat-filing/2025-Q1.json',
      'vat-filing/2025-Q2.json',
      'vat-filing/filed-returns.csv',
    ]);
    expect(JSON.parse(files.get('vat-filing/2025-Q1.json') ?? '{}')).toMatchObject({
      period: '2025-Q1',
      fiveG: 0,
      filedBy: 'accountant',
    });
  });

  it('lists an opening balance for the accountant and leaves it out of the settlement', async () => {
    const admin = await createBv('Opening BV');
    const bank = await addBank(admin, 'NL20EXMP0123456791');
    await statement(admin, bank, '2025-01-01', '2025-03-31');
    const opened = await t.commit(IDS.mara, postWith, {
      adminId: admin,
      entryDate: '2025-01-01',
      kind: 'opening',
      lines: [line('1500', 0, 50_000), line('0999', 50_000, 0)],
      origin: null,
      imported: true,
    });
    expect(opened.status).toBe('ok');
    await post(admin, '2025-02-15', [
      line('1300', 12_100, 0),
      line('8000', 0, 10_000, vat('nl_high', 10_000)),
      line('1500', 0, 2_100, vat('nl_high', 10_000)),
    ]);
    const before = await view(admin, '2025-Q1');
    expect(before.openingBalance).toMatchObject({ balance: -50_000, accountCodes: ['1500'] });
    const payable = before.preview.lines.find((l: { accountCode: string }) => l.accountCode === '1500');
    expect(payable.debit).toBe(2_100);
    const filed = await file(admin, '2025-Q1', 2_100, before.figuresKey);
    expect(filed.status).toBe('ok');
    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2025-01-01', to: '2025-03-31' },
    });
    expect(report.items.filter((i: { kind: string }) => i.kind === 'vat_opening_balance')).toHaveLength(1);
  });

  it('is not offered under the cash scheme', async () => {
    const admin = await createBv('Cash BV', { vatCashScheme: true });
    const v = await view(admin, '2025-Q1');
    expect(v.unavailable).toBe('cash_scheme');
    await refused(file(admin, '2025-Q1', 0, 'none'), 'not_ready');
  });
});

describe('set aside and the payment reference', () => {
  it('counts the VAT owed and the open assessments, less what was paid', async () => {
    const admin = await createBv('Aside BV');
    await post(admin, '2025-01-15', [
      line('1300', 12_100, 0),
      line('8000', 0, 10_000, vat('nl_high', 10_000)),
      line('1500', 0, 2_100, vat('nl_high', 10_000)),
    ]);
    const set = await t.commit(IDS.mara, financeTaxAssessmentSet, {
      administrationId: admin,
      kind: 'vpb',
      from: '2025-01-01',
      to: '2025-12-31',
      amount: 500_000,
    });
    expect(set.status).toBe('ok');
    await post(admin, '2025-03-01', [line('1800', 200_000, 0), line('1100', 0, 200_000)], {
      kind: 'answer',
      answer: 'vpb',
      fiscalYear: { from: '2025-01-01', to: '2025-12-31' },
    });
    const overview = await apiCall('finance.overview', { query: { administrationId: admin } });
    const aside = overview.businesses[0].setAside;
    expect(aside.vat).toBe(2_100);
    expect(aside.assessments).toMatchObject([{ kind: 'vpb', amount: 500_000, paid: 200_000, open: 300_000 }]);
    expect(aside.amount).toBe(302_100);
    const older = await apiCall('finance.overview', { query: { administrationId: admin } }, MINOR - 1);
    expect(older.businesses[0].setAside).toBeUndefined();
  });

  it('pre-picks VAT and its quarter from the tax office’s payment reference', async () => {
    const admin = await createBv('Reference BV');
    const bank = await addBank(admin, 'NL93EXMP0123456792');
    // A made-up RSIN, VAT return (1), year 2025 (5), sub number 00, first quarter (21), sequence 0.
    const body = '123456781500210';
    const reference = `${betalingskenmerkCheckDigit(body)}${body}`;
    const statementId = await statement(admin, bank, '2025-05-10', '2025-05-10');
    const lineId = newId('financeBankLine');
    await db()
      .insert(financeBankLines)
      .values({
        id: lineId,
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        bankAccountId: bank,
        statementId,
        bookingDate: '2025-05-10',
        valueDate: '2025-05-10',
        amount: -54_300,
        currency: 'EUR',
        counterpartyName: 'Belastingdienst',
        counterpartyIban: 'NL04RABO0200112244',
        description: `Betalingskenmerk ${reference}`,
        endToEndId: null,
        lineHash: randomBytes(16).toString('hex'),
        status: 'new',
        proposalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } });
    expect(answers.reference).toMatchObject({ tax: 'vat', period: '2025-Q1' });
    expect(answers.choices[0].answer).toBe('vat');
    expect(answers.choices[0].defaultPeriod).toBe('2025-Q1');
    const older = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } }, MINOR - 1);
    expect(older.reference).toBeUndefined();
  });
});
