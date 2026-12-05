/**
 * A filed VAT return kept true to the books (docs/architecture/finance.md, “VAT return: filed, settled, paid”): one
 * settlement per return, one filing per stretch of days, late purchases by the day they arrived, statements read in the
 * Bank tab's order, settlements by hand for the period they settled, the found day of a correction, and *Keep aside*
 * apart from refunds. Needs Postgres: each case runs settlements, reversals, closed months and settings changes
 * through the commit pipeline and reads them back from the journal.
 */
import {
  AccountantReportItem,
  FinanceBankAnswers,
  FinanceBusinessFigures,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { addDays, betalingskenmerkCheckDigit, VAT_NL_RUBRIC_COVERAGE } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankStatements,
  financeDossiers,
  financeProposals,
  financeVatFilings,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import {
  baseOf,
  draftDay,
  draftDossier,
  line,
  MINOR,
  net,
  postWith,
  vat,
  vatFilingKit,
} from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeReverseEntry, financeUpdateProposal } from '../commands/booking';
import { financeClosePeriod } from '../commands/periods';
import { financeTaxAssessmentSet } from './commands';
import { vatFilingPackageSection } from './package';
import { setAsideOf } from './set-aside';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const {
  db,
  apiCall,
  post,
  createBv,
  addBank,
  statement,
  purchaseDossier,
  view,
  file,
  refused,
  balance,
  approve,
} = kit;

beforeAll(() => kit.init());

const { iban, sale, purchase, handSettlement, covered, fileAsComputed, setAside } = kit;

/** An entry as Whombat reads it from an imported file, whose links are the file's own. */
async function postImported(admin: string, day: string, lines: ProposalLine[]) {
  const r = await t.commit(IDS.mara, postWith, {
    adminId: admin,
    entryDate: day,
    kind: 'memorial',
    lines,
    origin: null,
    imported: true,
  });
  if (r.status !== 'ok') throw new Error(JSON.stringify(r));
  return r.result;
}

describe('the settlement of a filed return', () => {
  it('posts once: a settlement by hand withdraws the waiting draft, and approving it is checked again', async () => {
    const { admin } = await covered('Once BV');
    await sale(admin, '2025-02-10', 21_000);
    const draftId = await fileAsComputed(admin, '2025-Q1');
    if (!draftId) throw new Error('no settlement drafted');

    // The accountant settles the same €210 by hand while the draft waits.
    await handSettlement(admin, '2025-03-31', 21_000);
    const [old] = await db().select().from(financeProposals).where(eq(financeProposals.id, draftId));
    expect(old?.status).toBe('superseded');
    const after = await view(admin, '2025-Q1');
    expect(after.filing.settlement.proposalId).toBeNull();
    expect(after.filing.settled).toBe(false);

    // A draft that stayed waiting all the same is refused as it is approved, so the books hold one settlement.
    await db().update(financeProposals).set({ status: 'draft' }).where(eq(financeProposals.id, draftId));
    await db()
      .update(financeVatFilings)
      .set({ settlementProposalId: draftId })
      .where(eq(financeVatFilings.adminId, admin));
    await refused(
      t.commit(IDS.mara, financeApproveProposal, {
        proposalId: draftId,
        expectedVersion: old?.version ?? 0,
        idempotencyKey: `approve-${draftId}`,
      }),
      'draft_outdated',
    );
    expect(await balance(admin, '1500')).toBe(0);
    expect(await balance(admin, '1540')).toBe(-21_000);
  });

  it('moves a waiting settlement to the first open day when its month is closed', async () => {
    const { admin } = await covered('Closed BV');
    await sale(admin, '2025-05-10', 21_000);
    const draftId = await fileAsComputed(admin, '2025-Q2');
    const closed = await t.commit(IDS.mara, financeClosePeriod, {
      administrationId: admin,
      period: '2025-06',
    });
    expect(closed.status).toBe('ok');
    const moved = await kit.settlementOf(admin, '2025-Q2');
    expect(moved?.id).not.toBe(draftId);
    expect(moved?.entryDate).toBe('2025-07-01');
    await approve(moved?.id as string);
    expect(await balance(admin, '1500')).toBe(0);
    expect(await balance(admin, '1540')).toBe(-21_000);
  });

  it('keeps it out of suspense pairing, so a typed 5g’s difference stays on the accountant’s list', async () => {
    const { admin, statementId } = await covered('Suspense BV');
    await sale(admin, '2025-02-01', 21_000);
    // A line on suspense from a statement's file, €10 the other way from the difference the settlement puts there.
    const [held] = await db()
      .select({ documentId: financeBankStatements.documentId })
      .from(financeBankStatements)
      .where(eq(financeBankStatements.id, statementId));
    await postImported(admin, '2025-03-01', [
      line('1100', 1_000, 0),
      line('1990', 0, 1_000, { documentId: held?.documentId ?? null }),
    ]);
    const v = await view(admin, '2025-Q1');
    const filed = await file(admin, '2025-Q1', 22_000, v.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    await approve(filed.result.settlementProposalId as string);
    expect(await balance(admin, '1990')).toBe(0);
    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2025-01-01', to: '2025-03-31' },
    });
    const kinds = report.items.map((i: { kind: string }) => i.kind);
    expect(kinds).toContain('suspense_open');
    expect(kinds).toContain('vat_settlement_difference');
    expect(kinds).not.toContain('suspense_unpaired_memorial');
  });

  it('counts a settlement by hand for the period it settled, dated after it or not', async () => {
    const { admin } = await covered('Hand BV');
    await sale(admin, '2025-02-01', 100_000);
    await handSettlement(admin, '2025-04-30', 100_000);
    await sale(admin, '2025-05-10', 50_000);

    // Nothing filed yet: Q2 is the first, with nothing left over from before.
    const firstQ2 = await view(admin, '2025-Q2');
    expect(firstQ2.openingBalance).toBeNull();

    const q1 = await view(admin, '2025-Q1');
    expect(q1.handSettlements.map((h: { entryDate: string }) => h.entryDate)).toEqual(['2025-04-30']);
    expect(q1.preview.kind).toBe('nothing');
    expect(await fileAsComputed(admin, '2025-Q1')).toBeNull();
    const q2 = await view(admin, '2025-Q2');
    expect(q2.handSettlements).toEqual([]);
    expect(net(q2.preview.lines, '1500')).toBe(50_000);

    // Q4's VAT settled by hand in January.
    await sale(admin, '2025-11-10', 30_000);
    await handSettlement(admin, '2026-01-20', 30_000);
    await sale(admin, '2026-02-10', 10_000);
    const q4 = await view(admin, '2025-Q4');
    expect(q4.handSettlements.map((h: { entryDate: string }) => h.entryDate)).toEqual(['2026-01-20']);
    expect(q4.preview.kind).toBe('nothing');
    const next = await view(admin, '2026-Q1');
    expect(next.handSettlements).toEqual([]);
    expect(net(next.preview.lines, '1500')).toBe(10_000);
  });

  it('follows the journal in force: reversals unsettle and unpay, and an unknown 5g isn’t “nothing to pay”', async () => {
    const { admin, bank, statementId } = await covered('Reversed BV');
    await sale(admin, '2025-02-01', 21_000);
    const hand = await handSettlement(admin, '2025-03-31', 21_000);
    expect(await fileAsComputed(admin, '2025-Q1')).toBeNull();

    // Paid through a real bank line the owner answers with VAT for the quarter.
    const lineId = await kit.bankLine(admin, bank, statementId, '2025-04-28', -21_000, 'Omzetbelasting');
    const answered = await apiCall('finance.bankAnswer', {
      params: { bankLineId: lineId },
      body: { answer: 'vat', vatPeriod: '2025-Q1', expectedDraft: null },
    });
    await approve(answered.proposal.id);
    const paid = await view(admin, '2025-Q1');
    expect(paid.filing).toMatchObject({ paid: 21_000, payment: 'paid', settled: true });

    // The settlement by hand is taken back: the quarter's VAT is owed again, and a settlement is drafted for it.
    await kit.reverse(hand, '2025-05-15');
    const unsettled = await view(admin, '2025-Q1');
    expect(unsettled.filing.settled).toBe(false);
    expect(unsettled.filing.settlement.state).toBe('draft');
    await approve(unsettled.filing.settlement.proposalId);
    expect((await view(admin, '2025-Q1')).filing.settled).toBe(true);

    // The payment is taken back: open again.
    const [payment] = await db()
      .select({ entryId: financeProposals.entryId })
      .from(financeProposals)
      .where(eq(financeProposals.id, answered.proposal.id));
    await kit.reverse(payment?.entryId as string, '2025-05-20');
    expect((await view(admin, '2025-Q1')).filing).toMatchObject({ paid: 0, payment: 'open', settled: false });

    // A return filed without its 5g has no payment Whombat can know.
    const q2 = await view(admin, '2025-Q2');
    const filed = await file(admin, '2025-Q2', null, q2.figuresKey);
    expect(filed.status).toBe('ok');
    expect((await view(admin, '2025-Q2')).filing).toMatchObject({ payment: 'unknown', settled: false });
  });
});

describe('which return a filing is for', () => {
  it('files one return per stretch of days, and keeps a filed return in view after the settings change', async () => {
    const { admin } = await covered('Cadence BV');
    await sale(admin, '2025-01-20', 21_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);

    await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');
    const january = await view(admin, '2025-01');
    expect(january.unavailable).toBe('overlaps');
    await refused(file(admin, '2025-01', 0, january.figuresKey), 'not_ready');
    expect((await view(admin, '2025-04')).unavailable).toBeNull();
    const q1 = await view(admin, '2025-Q1');
    expect(q1.unavailable).not.toBeNull();
    expect(q1.filing).toMatchObject({ fiveG: 21_000, settled: false });

    await kit.update(admin, { vatCashScheme: true });
    const cash = await view(admin, '2025-Q1');
    expect(cash.unavailable).toBe('cash_scheme');
    expect(cash.filing).toMatchObject({ fiveG: 21_000 });
  });

  it('starts a switch to months saved on 15 November after the quarter, as Reports and the deadlines do', async () => {
    const { admin } = await covered('Mid Quarter BV');
    await sale(admin, '2025-10-20', 21_000);
    await kit.at('2025-11-15T10:00:00Z', () => kit.update(admin, { vatPeriod: 'month' }, '2025-11-15'));
    // A November invoice mailed in December came in within the quarter: it keeps its own date.
    const november = await purchaseDossier(
      admin,
      '2025-11-20',
      new Date('2025-12-05T10:00:00Z'),
      'ready',
      new Date('2025-12-05T09:00:00Z'),
    );
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: november });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    expect(drafted.result.entryDate).toBe('2025-11-20');
    await placeLines(drafted.result.id);
    await approve(drafted.result.id);

    await kit.at('2026-01-20T10:00:00Z', async () => {
      const reports = await apiCall('finance.deadlinesList', { query: { administrationId: admin } });
      expect(reports.businesses[0].reportPeriods).toEqual(expect.arrayContaining(['2026-01', '2025-Q4']));
      expect(reports.businesses[0].reportPeriods).not.toContain('2025-12');
      expect((await view(admin, '2025-12')).unavailable).toBe('not_vat_period');
      const q4 = await view(admin, '2025-Q4');
      expect(q4.unavailable).toBeNull();
      expect(q4.periods).toEqual(expect.arrayContaining(['2026-01', '2025-Q4']));
      expect(q4.periods).not.toContain('2025-12');
      const filed = await file(admin, '2025-Q4', q4.fiveGWhole, q4.figuresKey, { filedOn: '2026-01-20' });
      expect(filed.status).toBe('ok');
    });
  });

  it('keeps a quarter filed before a switch to months in reach, and reads a payment reference to it', async () => {
    const { admin, bank, statementId } = await covered('Switch BV');
    await sale(admin, '2025-01-20', 21_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    await kit.update(admin, { vatPeriod: 'month' }, '2025-04-01');

    const may = await view(admin, '2025-05');
    expect(may.periods).toEqual(expect.arrayContaining(['2025-05', '2025-04', '2025-Q1']));
    expect(may.periods).not.toContain('2025-03');
    const body = '123456781500210';
    const lineId = await kit.bankLine(
      admin,
      bank,
      statementId,
      '2025-04-20',
      -21_000,
      `Betalingskenmerk ${betalingskenmerkCheckDigit(body)}${body}`,
    );
    const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } });
    const choice = answers.choices.find((c: { answer: string }) => c.answer === 'vat');
    expect(choice.defaultPeriod).toBe('2025-Q1');
    expect(choice.periods).toEqual(expect.arrayContaining(['2025-04', '2025-Q1']));
    expect(choice.periods).not.toContain('2025-03');
  });

  it('offers Filed only for a whole period of standard VAT, and lists every partial box to check', async () => {
    const admin = await createBv('Kor BV');
    await kit.update(admin, {
      vatSchemes: [
        { startsOn: '2025-01-01', endsOn: '2025-02-14', scheme: 'kor' },
        { startsOn: '2025-02-15', endsOn: null, scheme: 'standard' },
      ],
    });
    expect((await view(admin, '2025-Q1')).unavailable).toBe('no_regular_return');
    const q2 = await view(admin, '2025-Q2');
    expect(q2.unavailable).toBeNull();
    const partial = Object.entries(VAT_NL_RUBRIC_COVERAGE)
      .filter(([, coverage]) => coverage === 'partial')
      .map(([rubric]) => rubric);
    expect(partial.length).toBeGreaterThan(0);
    expect([...q2.checkYourself].sort()).toEqual(partial.sort());
  });

  it('shows VAT balances from before that cancel out, each account on its own', async () => {
    const { admin } = await covered('Opening BV');
    const opened = await t.commit(IDS.mara, postWith, {
      adminId: admin,
      entryDate: '2025-01-01',
      kind: 'opening',
      lines: [line('1500', 0, 50_000), line('1520', 50_000, 0)],
      origin: null,
      imported: true,
    });
    expect(opened.status).toBe('ok');
    const v = await view(admin, '2025-Q1');
    expect(v.openingBalance).toMatchObject({
      balance: 0,
      accounts: [
        { accountCode: '1500', balance: -50_000 },
        { accountCode: '1520', balance: 50_000 },
      ],
    });
  });

  it('dates a correction by the first booking that changed the filed figures, and keeps that day', async () => {
    const { admin } = await covered('Found BV');
    await sale(admin, '2025-02-01', 21_000);
    await kit.at('2025-04-20T09:00:00Z', async () => {
      const v = await view(admin, '2025-Q1');
      const filed = await file(admin, '2025-Q1', v.fiveGWhole, v.figuresKey, { filedOn: '2025-04-20' });
      if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
      await approve(filed.result.settlementProposalId as string);
    });
    // 1 May: a transfer dated in the quarter that leaves its VAT alone.
    await kit.at('2025-05-01T09:00:00Z', () =>
      post(admin, '2025-03-15', [line('1100', 5_000, 0), line('1300', 0, 5_000)]),
    );
    expect((await view(admin, '2025-Q1')).correction).toBeNull();
    // 10 July: a €1,300 VAT error is found and booked; a later change keeps that day.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 130_000));
    await kit.at('2025-08-01T09:00:00Z', () => sale(admin, '2025-03-21', 1_000));
    expect((await view(admin, '2025-Q1')).correction).toMatchObject({
      difference: 131_000,
      rule: 'suppletie',
      foundOn: '2025-07-10',
      deadline: '2025-09-04',
    });
    const [row] = await db().select().from(financeVatFilings).where(eq(financeVatFilings.adminId, admin));
    expect(row?.changeFoundOn).toBe('2025-07-10');
  });
});

describe('late purchase invoices', () => {
  it('books an invoice that arrived after its quarter on the day it arrived, before the quarter is filed', async () => {
    const { admin } = await covered('Late BV');
    const mailed = new Date('2025-04-05T08:00:00Z');
    const late = await purchaseDossier(admin, '2025-03-28', mailed, 'ready', mailed);
    const q1 = await view(admin, '2025-Q1');
    expect(q1.blocks).toEqual([]);
    expect(q1.lateDocuments).toMatchObject([
      { dossierId: late, arrivedOn: '2025-04-05', asked: false, entryDate: '2025-04-05' },
    ]);
    expect((await view(admin, '2025-Q2')).blocks).toEqual([{ kind: 'documents', count: 1 }]);

    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: late });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    expect(drafted.result.entryDate).toBe('2025-04-05');
    // The made-up invoice has no lines a rule can place: the owner picks the accounts, as on the draft's page.
    await db()
      .update(financeProposals)
      .set({
        edited: true,
        lines: [
          line('4200', 100_000, 0, vat('nl_high', 100_000)),
          line('1520', 21_000, 0, vat('nl_high', 100_000)),
          line('1600', 0, 121_000),
        ],
      })
      .where(eq(financeProposals.id, drafted.result.id));
    await approve(drafted.result.id);
    expect((await view(admin, '2025-Q2')).blocks).toEqual([]);
    expect(await balance(admin, '1520')).toBe(21_000);

    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2025-04-01', to: '2025-06-30' },
    });
    expect(
      report.items.find((i: { kind: string; dossierId?: string }) => i.dossierId === late),
    ).toMatchObject({
      kind: 'vat_late_document',
      period: '2025-Q1',
      issueDate: '2025-03-28',
      arrivedOn: '2025-04-05',
      entryDate: '2025-04-05',
    });
  });

  it('leaves an invoice from before the books out of the return it arrived in, also with a draft someone made', async () => {
    // The books start on 1 April: a 28 March invoice that came in on 5 April can never be booked in them.
    const { admin } = await covered('Started BV', { startDate: '2025-04-01' });
    const mailed = new Date('2025-04-05T08:00:00Z');
    const early = await purchaseDossier(admin, '2025-03-28', mailed, 'ready', mailed);
    expect((await view(admin, '2025-Q2')).blocks).toEqual([]);

    // A draft the owner made before booking refused such documents keeps it waiting; it holds nothing up all the same.
    await db()
      .insert(financeProposals)
      .values({
        id: newId('financeProposal'),
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        kind: 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2025-04-05',
        description: 'Early invoice',
        lines: [
          line('4200', 100_000, 0, vat('nl_high', 100_000)),
          line('1520', 21_000, 0, vat('nl_high', 100_000)),
          line('1600', 0, 121_000),
        ],
        madeBy: 'person',
        edited: true,
        dossierId: early,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    expect((await view(admin, '2025-Q2')).blocks).toEqual([]);

    // One dated on the books' first day still waits to be booked.
    await purchaseDossier(admin, '2025-04-01', mailed, 'ready', mailed);
    expect((await view(admin, '2025-Q2')).blocks).toEqual([{ kind: 'documents', count: 1 }]);
  });

  it('asks the day a catch-up upload arrived, and drafts it meanwhile on the day it was stored', async () => {
    const { admin } = await covered('Catch-up BV');
    await sale(admin, '2025-02-01', 21_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    const uploaded = await purchaseDossier(admin, '2025-02-10', new Date('2025-06-15T09:00:00Z'));

    const day = await t.commit(IDS.mara, draftDay, { dossierId: uploaded });
    expect(day.status === 'ok' && day.result).toBe('2025-06-15');
    const asked = await apiCall('finance.dossierArrival', { query: { dossierId: uploaded } });
    expect(asked).toMatchObject({ applies: true, state: 'ask', suggested: '2025-06-15', bookingDay: null });
    expect((await view(admin, '2025-Q2')).blocks).toEqual([{ kind: 'documents', count: 1 }]);
    expect((await view(admin, '2025-Q1')).lateDocuments).toMatchObject([
      { dossierId: uploaded, asked: true, entryDate: null },
    ]);

    // It came in on time and was forgotten: booked on its invoice date, in the filed quarter.
    const set = await apiCall('finance.dossierArrivalSet', {
      body: { dossierId: uploaded, arrivedOn: '2025-02-12' },
    });
    expect(set).toMatchObject({
      state: 'on_time',
      byOwner: true,
      arrivedOn: '2025-02-12',
      bookingDay: '2025-02-10',
    });
    expect((await view(admin, '2025-Q2')).blocks).toEqual([]);
    expect((await view(admin, '2025-Q1')).lateDocuments).toEqual([]);
    // A day before its invoice date or after today is refused.
    await expect(
      apiCall('finance.dossierArrivalSet', { body: { dossierId: uploaded, arrivedOn: '2025-02-01' } }),
    ).rejects.toThrow();
  });
});

/** Puts lines a rule could have made on a draft of the made-up €1,000 invoice, leaving it the rule's own. */
async function placeLines(proposalId: string) {
  await db()
    .update(financeProposals)
    .set({
      lines: [
        line('4200', 100_000, 0, vat('nl_high', 100_000)),
        line('1520', 21_000, 0, vat('nl_high', 100_000)),
        line('1600', 0, 121_000),
      ],
    })
    .where(eq(financeProposals.id, proposalId));
}

/** A draft's row in To do, as an app at `minor` reads it. */
async function todoRow(admin: string, proposalId: string, minor = MINOR) {
  const todo = await apiCall('finance.todo', { query: { administrationId: admin } }, minor);
  return todo.items.find((i: { proposal: { id: string } | null }) => i.proposal?.id === proposalId);
}

/** Approves a draft as an app at `minor` does from To do. */
async function approveAt(proposalId: string, minor: number) {
  const [p] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  return t.commit(IDS.mara, financeApproveProposal, {
    proposalId,
    expectedVersion: p?.version ?? 0,
    idempotencyKey: `approve-${proposalId}-${minor}`,
    protocolMinor: minor,
  });
}

const arrivalRefused = (reason: string) => ({
  extra: { details: expect.objectContaining({ code: 'not_ready', reason }) },
});

describe('late purchase invoices: years, drafts from before and older apps', () => {
  it('keeps a December invoice mailed on 2 January in its own year, and lists it for the accountant', async () => {
    const { admin } = await covered('Year end BV');
    const mailed = new Date('2026-01-02T08:00:00Z');
    const december = await purchaseDossier(admin, '2025-12-15', mailed, 'ready', mailed);
    const day = await t.commit(IDS.mara, draftDay, { dossierId: december });
    expect(day.status === 'ok' && day.result).toBe('2025-12-15');
    expect(await apiCall('finance.dossierArrival', { query: { dossierId: december } })).toMatchObject({
      state: 'late',
      arrivedOn: '2026-01-02',
      bookingDay: '2025-12-15',
    });
    expect((await view(admin, '2025-Q4')).blocks).toEqual([{ kind: 'documents', count: 1 }]);
    expect((await view(admin, '2025-Q4')).lateDocuments).toMatchObject([
      { dossierId: december, arrivedOn: '2026-01-02', asked: false, entryDate: '2025-12-15' },
    ]);
    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2026-01-01', to: '2026-03-31' },
    });
    expect(
      report.items.find((i: { kind: string; dossierId?: string }) => i.dossierId === december),
    ).toMatchObject({ kind: 'vat_late_document', period: '2025-Q4', entryDate: '2025-12-15' });

    // Uploaded in January without a mail: whatever day it came, it stays on its invoice date, and nothing waits.
    const uploaded = await purchaseDossier(admin, '2025-12-16', new Date('2026-01-20T09:00:00Z'));
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: uploaded });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    expect(drafted.result.entryDate).toBe('2025-12-16');
    await placeLines(drafted.result.id);
    expect(await todoRow(admin, drafted.result.id)).toMatchObject({ group: 'ready' });
    // Booked without an answer: nothing asks any more, and it isn't listed as late.
    await approve(drafted.result.id);
    expect(await apiCall('finance.dossierArrival', { query: { dossierId: uploaded } })).toMatchObject({
      state: 'unknown',
      suggested: null,
      bookingDay: '2025-12-16',
    });
    expect(
      (await view(admin, '2025-Q4')).lateDocuments.map((d: { dossierId: string }) => d.dossierId),
    ).toEqual([december]);
  });

  it('leaves a December invoice that arrives after Q4 is filed out of Q4, for the accountant to place', async () => {
    const { admin } = await covered('Filed year BV');
    await sale(admin, '2025-11-10', 500_000);
    const q4 = await view(admin, '2025-Q4');
    const filed = await file(admin, '2025-Q4', q4.fiveGWhole, q4.figuresKey, { filedOn: '2026-01-20' });
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    await approve(filed.result.settlementProposalId as string);
    const mailed = new Date('2026-01-28T08:00:00Z');
    const december = await purchaseDossier(admin, '2025-12-15', mailed, 'ready', mailed);
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: december });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    expect(drafted.result.entryDate).toBe('2025-12-15');
    await placeLines(drafted.result.id);
    await approve(drafted.result.id);
    expect(await balance(admin, '1520')).toBe(21_000);

    // Q4's panel: no correction, and the document says the accountant places its VAT.
    const after = await view(admin, '2025-Q4');
    expect(after.correction).toBeNull();
    expect(after.lateDocuments).toMatchObject([
      { dossierId: december, nextYear: true, asked: false, status: 'booked', entryDate: '2025-12-15' },
    ]);
    const [row] = await db().select().from(financeVatFilings).where(eq(financeVatFilings.adminId, admin));
    expect(row?.changeFoundOn).toBeNull();
    // The accountant's list: the document, and no correction of Q4.
    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: admin, from: '2025-10-01', to: '2026-03-31' },
    });
    const kinds = report.items.map((i: { kind: string }) => i.kind);
    expect(kinds).not.toContain('vat_correction');
    expect(
      report.items.find((i: { kind: string; dossierId?: string }) => i.dossierId === december),
    ).toMatchObject({ kind: 'vat_late_document', period: '2025-Q4', nextYear: true });
    // The document's page says when it arrived, and asks nothing.
    expect(await apiCall('finance.dossierArrival', { query: { dossierId: december } })).toMatchObject({
      state: 'late',
      arrivedOn: '2026-01-28',
      bookingDay: '2025-12-15',
    });
    // Keep aside: Q4 as filed, and nothing to get back from it; its reversal in Q4 changes nothing either.
    expect(await setAside(admin)).toMatchObject({ vat: 500_000, vatRefund: 0 });
    const [posted] = await db()
      .select({ entryId: financeProposals.entryId })
      .from(financeProposals)
      .where(eq(financeProposals.id, drafted.result.id));
    await kit.reverse(posted?.entryId as string, '2025-12-31');
    expect(await setAside(admin)).toMatchObject({ vat: 500_000, vatRefund: 0 });
  });

  it('asks on the page when a late draft waits on a day already known, and the answer dates it again', async () => {
    const { admin } = await covered('Known day BV');
    const mailed = new Date('2025-04-05T08:00:00Z');
    /** A late invoice mailed on 5 April, drafted with lines a rule could place. */
    async function mailedLate(issueDate: string) {
      const late = await purchaseDossier(admin, issueDate, mailed, 'ready', mailed);
      const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: late });
      if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
      await placeLines(drafted.result.id);
      return { late, draftId: drafted.result.id };
    }
    /** After the owner gives the day the page fills in: the draft's day and its line in To do. */
    async function answer(late: string) {
      const page = await apiCall('finance.dossierArrival', { query: { dossierId: late } });
      expect(page).toMatchObject({ state: 'ask', suggested: '2025-04-05' });
      await apiCall('finance.dossierArrivalSet', { body: { dossierId: late, arrivedOn: page.suggested } });
      const live = (
        await db().select().from(financeProposals).where(eq(financeProposals.dossierId, late))
      ).find((p) => p.status === 'draft');
      if (!live) throw new Error('no draft');
      await placeLines(live.id);
      return live;
    }

    // Drafted by the runtime before this one on its invoice date.
    const before = await mailedLate('2025-03-28');
    await db()
      .update(financeProposals)
      .set({ entryDate: '2025-03-28' })
      .where(eq(financeProposals.id, before.draftId));
    expect(await todoRow(admin, before.draftId)).toMatchObject({ group: 'look', waitsOn: 'arrival' });
    const redrafted = await answer(before.late);
    expect(redrafted.entryDate).toBe('2025-04-05');
    expect(await todoRow(admin, redrafted.id)).toMatchObject({ group: 'ready' });
    expect((await approveAt(redrafted.id, MINOR)).status).toBe('ok');

    // Drafted on the day it arrived, and that month closed before it was booked.
    const closing = await mailedLate('2025-03-27');
    const closed = await t.commit(IDS.mara, financeClosePeriod, {
      administrationId: admin,
      period: '2025-04',
    });
    expect(closed.status).toBe('ok');
    expect(await todoRow(admin, closing.draftId)).toMatchObject({ group: 'look', waitsOn: 'arrival' });
    const moved = await answer(closing.late);
    expect(moved.entryDate).toBe('2025-05-01');
    expect(await todoRow(admin, moved.id)).toMatchObject({ group: 'ready' });
  });

  it('holds a draft made before arrivals counted until the owner says when it arrived', async () => {
    const { admin } = await covered('Before BV');
    const uploaded = await purchaseDossier(admin, '2025-03-28', new Date('2025-04-05T09:00:00Z'));
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: uploaded });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    // As the runtime before this one drafted it: on its invoice date.
    await db()
      .update(financeProposals)
      .set({ entryDate: '2025-03-28' })
      .where(eq(financeProposals.id, drafted.result.id));
    await placeLines(drafted.result.id);

    expect(await todoRow(admin, drafted.result.id)).toMatchObject({ group: 'look', waitsOn: 'arrival' });
    expect(await todoRow(admin, drafted.result.id, MINOR - 1)).toMatchObject({ group: 'look' });
    await expect(approveAt(drafted.result.id, MINOR)).rejects.toMatchObject(arrivalRefused('arrival_day'));
    await expect(approveAt(drafted.result.id, MINOR - 1)).rejects.toMatchObject(
      arrivalRefused('arrival_day'),
    );
    expect(await balance(admin, '1520')).toBe(0);

    // The owner says it came on 3 April: drafted again on that day, and it books.
    await apiCall('finance.dossierArrivalSet', { body: { dossierId: uploaded, arrivedOn: '2025-04-03' } });
    const live = (
      await db().select().from(financeProposals).where(eq(financeProposals.dossierId, uploaded))
    ).find((p) => p.status === 'draft');
    if (!live) throw new Error('no new draft');
    expect(live.entryDate).toBe('2025-04-03');
    await placeLines(live.id);
    expect(await todoRow(admin, live.id)).toMatchObject({ group: 'ready' });
    expect((await approveAt(live.id, MINOR)).status).toBe('ok');
    expect(await balance(admin, '1520')).toBe(21_000);
  });

  it('keeps holding a draft from before through new words, until the arrival or a day the owner picks', async () => {
    const { admin } = await covered('Words BV');
    /** A purchase uploaded on 5 April, drafted by the runtime before this one on its invoice date. */
    async function fromBefore(issueDate: string) {
      const uploaded = await purchaseDossier(admin, issueDate, new Date('2025-04-05T09:00:00Z'));
      const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: uploaded });
      if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
      await db()
        .update(financeProposals)
        .set({ entryDate: issueDate })
        .where(eq(financeProposals.id, drafted.result.id));
      await placeLines(drafted.result.id);
      const [row] = await db()
        .select()
        .from(financeProposals)
        .where(eq(financeProposals.id, drafted.result.id));
      if (!row) throw new Error('missing draft');
      return { uploaded, row };
    }

    // New words for the booking and a line, its day left alone: it still waits for the day it arrived.
    const { uploaded, row } = await fromBefore('2025-03-28');
    const reworded = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: row.id,
      expectedVersion: row.version,
      description: 'Office chairs',
      lines: row.lines.map((l, i) => (i === 0 ? { ...l, description: 'Chairs' } : l)),
    });
    expect(reworded.status).toBe('ok');
    await expect(approveAt(row.id, MINOR)).rejects.toMatchObject(arrivalRefused('arrival_day'));
    // The owner says it came on 3 April: the draft keeps their words, moves to that day and books.
    await apiCall('finance.dossierArrivalSet', { body: { dossierId: uploaded, arrivedOn: '2025-04-03' } });
    const [moved] = await db().select().from(financeProposals).where(eq(financeProposals.id, row.id));
    expect(moved).toMatchObject({ status: 'draft', entryDate: '2025-04-03', description: 'Office chairs' });
    expect((await approveAt(row.id, MINOR)).status).toBe('ok');

    // A day the owner picks is theirs.
    const { row: picked } = await fromBefore('2025-03-27');
    const dated = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: picked.id,
      expectedVersion: picked.version,
      entryDate: '2025-03-31',
    });
    expect(dated.status).toBe('ok');
    expect((await approveAt(picked.id, MINOR)).status).toBe('ok');
  });

  it('asks only an app that can, and only where the day moves VAT between returns', async () => {
    const { admin } = await covered('Asks BV');
    const uploaded = await purchaseDossier(admin, '2025-02-10', new Date('2025-06-15T09:00:00Z'));
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: uploaded });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    expect(drafted.result.entryDate).toBe('2025-06-15');
    await placeLines(drafted.result.id);

    // An app that asks: a line of its own, and approval waits for the answer.
    const asked = await todoRow(admin, drafted.result.id);
    expect(asked).toMatchObject({ group: 'look', waitsOn: 'arrival' });
    await expect(approveAt(drafted.result.id, MINOR)).rejects.toMatchObject(arrivalRefused('arrival'));
    // An app from before can't ask: it books on the day the rule gives.
    const older = await todoRow(admin, drafted.result.id, MINOR - 1);
    expect(older).toMatchObject({ group: 'ready' });
    expect(older).not.toHaveProperty('waitsOn');
    expect((await approveAt(drafted.result.id, MINOR - 1)).status).toBe('ok');
    // Booked: nothing asks any more.
    expect(await apiCall('finance.dossierArrival', { query: { dossierId: uploaded } })).toMatchObject({
      state: 'unknown',
      bookingDay: '2025-06-15',
    });
    expect((await view(admin, '2025-Q1')).lateDocuments).toEqual([]);

    // Under KOR no VAT is reclaimed, so the day it arrived changes nothing: drafted on its invoice date, unasked.
    const kor = await createBv('Kor arrival BV');
    await kit.update(kor, { vatSchemes: [{ startsOn: '2025-01-01', endsOn: null, scheme: 'kor' }] });
    const korUpload = await purchaseDossier(kor, '2025-02-10', new Date('2025-06-15T09:00:00Z'));
    const korDay = await t.commit(IDS.mara, draftDay, { dossierId: korUpload });
    expect(korDay.status === 'ok' && korDay.result).toBe('2025-02-10');
    expect(await apiCall('finance.dossierArrival', { query: { dossierId: korUpload } })).toMatchObject({
      applies: false,
    });
  });

  it('drafts an invoice that arrives on a KOR day as that day’s drafts have it', async () => {
    const { admin } = await covered('Kor late BV');
    await kit.update(admin, {
      vatSchemes: [
        { startsOn: '2025-01-01', endsOn: '2025-03-31', scheme: 'standard' },
        { startsOn: '2025-04-01', endsOn: null, scheme: 'kor' },
      ],
    });
    const mailed = new Date('2025-04-05T08:00:00Z');
    const late = await purchaseDossier(admin, '2025-03-28', mailed, 'ready', mailed);
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: late });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    expect(drafted.result.entryDate).toBe('2025-04-05');
    const [row] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, drafted.result.id));
    // No VAT to reclaim under KOR: it is part of the cost.
    expect(row?.vatSetUnder).toEqual({ scheme: 'kor', day: '2025-04-05' });
    expect(row?.lines.map((l) => l.accountCode)).not.toContain('1520');
  });

  it('drafts a late invoice again when a change of scheme moves the day it books on, both ways', async () => {
    const standardTo = (to: string) => [
      { startsOn: '2025-01-01', endsOn: to, scheme: 'standard' },
      { startsOn: addDays(to, 1), endsOn: null, scheme: 'kor' },
    ];
    /** A 28 March invoice mailed on 5 April, drafted by the rule, and its live draft after `change`. */
    async function lateDraft(name: string, start: string | null, change: string) {
      const { admin } = await covered(name);
      if (start) await kit.update(admin, { vatSchemes: standardTo(start) });
      const mailed = new Date('2025-04-05T08:00:00Z');
      const late = await purchaseDossier(admin, '2025-03-28', mailed, 'ready', mailed);
      const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: late });
      if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
      expect(drafted.result.entryDate).toBe('2025-04-05');
      await kit.update(admin, { vatSchemes: standardTo(change) });
      const [live] = await db()
        .select()
        .from(financeProposals)
        .where(and(eq(financeProposals.dossierId, late), eq(financeProposals.status, 'draft')));
      return live;
    }
    // Standard, then KOR from 1 April: the draft on 5 April loses its input VAT.
    const toKor = await lateDraft('Kor from April BV', null, '2025-03-31');
    expect(toKor?.vatSetUnder).toEqual({ scheme: 'kor', day: '2025-04-05' });
    expect(toKor?.lines.map((l) => l.accountCode)).not.toContain('1520');
    // KOR from 1 April, corrected to 1 July: the draft gets its input VAT back.
    const back = await lateDraft('Kor from July BV', '2025-03-31', '2025-06-30');
    expect(back?.lines.map((l) => l.accountCode)).toContain('1520');
  });

  it('leaves a reversed booking out of a late invoice’s booking day', async () => {
    const { admin } = await covered('Reversed late BV');
    const mailed = new Date('2025-04-05T08:00:00Z');
    const late = await purchaseDossier(admin, '2025-03-28', mailed, 'ready', mailed);
    const drafted = await t.commit(IDS.mara, draftDossier, { dossierId: late });
    if (drafted.status !== 'ok' || !drafted.result) throw new Error(JSON.stringify(drafted));
    // The owner dates it themselves.
    await placeLines(drafted.result.id);
    await db()
      .update(financeProposals)
      .set({ entryDate: '2025-04-10', edited: true })
      .where(eq(financeProposals.id, drafted.result.id));
    await approve(drafted.result.id);
    const [posted] = await db()
      .select({ entryId: financeProposals.entryId })
      .from(financeProposals)
      .where(eq(financeProposals.id, drafted.result.id));
    const reversed = await t.commit(IDS.mara, financeReverseEntry, {
      entryId: posted?.entryId as string,
      entryDate: '2025-04-20',
      reason: 'Wrong day',
      idempotencyKey: `reverse-${drafted.result.id}`,
    });
    expect(reversed.status).toBe('ok');
    expect(await apiCall('finance.dossierArrival', { query: { dossierId: late } })).toMatchObject({
      bookingDay: '2025-04-05',
    });
    expect((await view(admin, '2025-Q1')).lateDocuments).toMatchObject([
      { dossierId: late, entryDate: '2025-04-05' },
    ]);
  });
});

describe('what stands in the way of Filed', () => {
  it('counts a document without an invoice date by the day it came in', async () => {
    const { admin } = await covered('Undated BV');
    const unread = await purchaseDossier(admin, '2025-02-10', new Date('2025-02-20T09:00:00Z'), 'error');
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, unread));
    await db()
      .update(financeDossiers)
      .set({
        fields: { ...(row?.fields as object), issueDate: null } as typeof financeDossiers.$inferSelect.fields,
      })
      .where(eq(financeDossiers.id, unread));
    expect((await view(admin, '2025-Q1')).blocks).toEqual([{ kind: 'documents', count: 1 }]);
    expect((await view(admin, '2025-Q2')).blocks).toEqual([]);
  });
});

describe('bank statements for every day', () => {
  it('reads an extract inside a longer statement as covered', async () => {
    const admin = await createBv('Extract BV');
    const bank = await addBank(admin, iban());
    await statement(admin, bank, '2025-01-01', '2025-01-31', { opening: 0, closing: 10_000 });
    await statement(admin, bank, '2025-02-01', '2025-03-31', { opening: 10_000, closing: 30_000 });
    await statement(admin, bank, '2025-02-15', '2025-02-28', { opening: 15_000, closing: 20_000 });
    expect((await view(admin, '2025-Q1')).blocks).toEqual([]);
  });

  it('orders two statements of one day by the bank’s times, not the order they came in', async () => {
    const admin = await createBv('Same Day BV');
    const bank = await addBank(admin, iban());
    await statement(admin, bank, '2025-01-01', '2025-02-09', { opening: 0, closing: 10_000 });
    // The afternoon's export is imported before the morning's.
    await statement(admin, bank, '2025-02-10', '2025-02-10', {
      opening: 15_000,
      closing: 20_000,
      fromAt: new Date('2025-02-10T12:00:00Z'),
      toAt: new Date('2025-02-10T17:00:00Z'),
    });
    await statement(admin, bank, '2025-02-10', '2025-02-10', {
      opening: 10_000,
      closing: 15_000,
      fromAt: new Date('2025-02-10T07:00:00Z'),
      toAt: new Date('2025-02-10T11:00:00Z'),
    });
    await statement(admin, bank, '2025-02-11', '2025-03-31', { opening: 20_000, closing: 20_000 });
    expect((await view(admin, '2025-Q1')).blocks).toEqual([]);
  });

  it.each([
    ['last', '2025-03-31'],
    ['first', '2025-01-01'],
  ])(
    'finds €30 missing between a morning’s and an afternoon’s statement on the return’s %s day',
    async (_, day) => {
      const admin = await createBv(`Same Day Gap ${day} BV`);
      const bank = await addBank(admin, iban());
      if (day > '2025-01-01')
        await statement(admin, bank, '2025-01-01', '2025-03-30', { opening: 0, closing: 10_000 });
      const opening = day > '2025-01-01' ? 10_000 : 0;
      await statement(admin, bank, day, day, {
        opening,
        closing: opening + 5_000,
        fromAt: new Date(`${day}T07:00:00Z`),
        toAt: new Date(`${day}T11:00:00Z`),
      });
      // The afternoon opens €30 above the morning's close.
      await statement(admin, bank, day, day, {
        opening: opening + 8_000,
        closing: opening + 13_000,
        fromAt: new Date(`${day}T12:00:00Z`),
        toAt: new Date(`${day}T17:00:00Z`),
      });
      const next = day > '2025-01-01' ? ['2025-04-01', '2025-06-30'] : ['2025-01-02', '2025-03-31'];
      await statement(admin, bank, next[0] as string, next[1] as string, {
        opening: opening + 13_000,
        closing: opening + 13_000,
      });
      const q1 = await view(admin, '2025-Q1');
      expect(q1.blocks).toMatchObject([
        {
          kind: 'statements',
          bankAccountId: bank,
          gap: 'between',
          after: day,
          before: day,
          confirmable: false,
        },
      ]);
      await refused(file(admin, '2025-Q1', 0, q1.figuresKey), 'not_ready');
    },
  );

  it('keeps the period’s own last day for an account confirmed quiet whose statements start after it', async () => {
    const admin = await createBv('Later Savings BV');
    const bank = await addBank(admin, iban());
    const savings = await addBank(admin, iban());
    await statement(admin, bank, '2025-01-01', '2025-06-30');
    await statement(admin, savings, '2025-05-01', '2025-05-31', { opening: 50_000, closing: 50_000 });
    const q1 = await view(admin, '2025-Q1');
    expect(q1.blocks).toMatchObject([
      { kind: 'statements', bankAccountId: savings, gap: 'before', before: '2025-05-01', confirmable: true },
    ]);
    const filed = await file(admin, '2025-Q1', 0, q1.figuresKey, { quietAccounts: [savings] });
    expect(filed.status).toBe('ok');
    expect((await view(admin, '2025-Q1')).filing.quietAccounts).toMatchObject([
      { bankAccountId: savings, lastDay: '2025-03-31' },
    ]);
  });

  it('lets the owner confirm a quiet savings account, keeps that with the filing, and never a missing statement', async () => {
    const admin = await createBv('Savings BV');
    const bank = await addBank(admin, iban());
    const savings = await addBank(admin, iban());
    await statement(admin, bank, '2025-01-01', '2025-06-30');
    await statement(admin, savings, '2025-01-01', '2025-01-31', { opening: 5_000_000, closing: 5_000_000 });
    const q1 = await view(admin, '2025-Q1');
    expect(q1.blocks).toMatchObject([
      { kind: 'statements', bankAccountId: savings, gap: 'after', after: '2025-01-31', confirmable: true },
    ]);
    await refused(file(admin, '2025-Q1', 0, q1.figuresKey), 'not_ready');
    const filed = await file(admin, '2025-Q1', 0, q1.figuresKey, { quietAccounts: [savings] });
    expect(filed.status).toBe('ok');
    expect((await view(admin, '2025-Q1')).filing.quietAccounts).toMatchObject([
      { bankAccountId: savings, lastDay: '2025-01-31' },
    ]);

    // Balances that don't meet mean a statement is missing: that is for an import, not for the owner to confirm.
    await statement(admin, savings, '2025-04-01', '2025-04-30', { opening: 5_000_000, closing: 5_000_000 });
    await statement(admin, savings, '2025-05-15', '2025-06-30', { opening: 4_000_000, closing: 4_000_000 });
    const q2 = await view(admin, '2025-Q2');
    expect(q2.blocks).toMatchObject([{ kind: 'statements', gap: 'between', confirmable: false }]);
    await refused(file(admin, '2025-Q2', 0, q2.figuresKey, { quietAccounts: [savings] }), 'not_ready');
  });
});

describe('keep aside', () => {
  it('keeps a filed return’s VAT apart from a refund to come', async () => {
    // Q1 filed and settled at €5,000 to pay; on 15 April a machine with €3,150 input VAT.
    const { admin } = await covered('Machine BV');
    await sale(admin, '2025-02-01', 500_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    await purchase(admin, '2025-04-15', 315_000);
    expect(await setAside(admin)).toMatchObject({ vat: 500_000, vatRefund: 315_000 });
  });

  it('never nets an unpaid return against another quarter’s refund, approved or not', async () => {
    const { admin } = await covered('Refund BV');
    await sale(admin, '2025-02-01', 70_000);
    // Q1's settlement still waits for approval; Q2's is approved.
    await fileAsComputed(admin, '2025-Q1');
    await purchase(admin, '2025-05-01', 50_000);
    await approve((await fileAsComputed(admin, '2025-Q2')) as string);
    expect(await setAside(admin)).toMatchObject({ vat: 70_000, vatRefund: 50_000 });

    // The 5g as filed counts, also above the books' own before its settlement is approved.
    const { admin: typed } = await covered('Typed BV');
    await sale(typed, '2025-02-01', 100_000);
    const v = await view(typed, '2025-Q1');
    expect((await file(typed, '2025-Q1', 150_000, v.figuresKey)).status).toBe('ok');
    expect(await setAside(typed)).toMatchObject({ vat: 150_000, vatRefund: 0 });
  });

  it('still shows the assessments when the VAT can’t be read', async () => {
    const { admin } = await covered('Huge BV');
    await t.commit(IDS.mara, financeTaxAssessmentSet, {
      administrationId: admin,
      kind: 'vpb',
      from: '2025-01-01',
      to: '2025-12-31',
      amount: 100_000,
    });
    // Each sale is exact on its own; together their VAT passes 2^53 cents.
    const base = 4_000_000_000_000_000;
    const owed = 840_000_000_000_000;
    for (let day = 1; day <= 11; day++)
      await post(admin, `2025-02-${String(day).padStart(2, '0')}`, [
        line('1300', base + owed, 0),
        line('8000', 0, base, vat('nl_high', base)),
        line('1500', 0, owed, vat('nl_high', base)),
      ]);
    // Read on its own: the Overview's other figures can't add these books up either.
    const [row] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, admin));
    if (!row) throw new Error('missing business');
    expect(await setAsideOf(db(), row, '2025-12-31')).toMatchObject({
      vat: null,
      assessments: [expect.objectContaining({ kind: 'vpb', open: 100_000 })],
    });
  });

  it('leaves unpaid sales out under the cash scheme', async () => {
    const { admin } = await covered('Cash Aside BV', { vatCashScheme: true });
    const base = baseOf(21_000);
    await postImported(admin, '2025-02-01', [
      line('1300', base + 21_000, 0, { itemRef: 'VF-CASH-1' }),
      line('8000', 0, base, vat('nl_high', base)),
      line('1500', 0, 21_000, vat('nl_high', base)),
    ]);
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('takes a partial credit note’s VAT off once under the cash scheme', async () => {
    // €1,210 billed, €605 credited and nothing paid: all of the €105 VAT left is still unpaid.
    const { admin } = await covered('Cash Credit BV', { vatCashScheme: true });
    await postImported(admin, '2025-02-01', [
      line('1300', 121_000, 0, { itemRef: 'VF-CASH-2' }),
      line('8000', 0, 100_000, vat('nl_high', 100_000)),
      line('1500', 0, 21_000, vat('nl_high', 100_000)),
    ]);
    await postImported(admin, '2025-02-10', [
      line('1300', 0, 60_500, { itemRef: 'VF-CASH-2' }),
      line('8000', 50_000, 0, vat('nl_high', -50_000)),
      line('1500', 10_500, 0, vat('nl_high', -50_000)),
    ]);
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });
});

describe('years and the package', () => {
  it('lists every year with a saved assessment, and the year a corporate tax reference names', async () => {
    const admin = await createBv('Years BV');
    const set = await t.commit(IDS.mara, financeTaxAssessmentSet, {
      administrationId: admin,
      kind: 'vpb',
      from: '2021-01-01',
      to: '2021-12-31',
      amount: 100_000,
    });
    expect(set.status).toBe('ok');
    const listed = await apiCall('finance.taxAssessments', { query: { administrationId: admin } });
    expect(listed.years).toContainEqual({ from: '2021-01-01', to: '2021-12-31' });

    // Next year's provisional assessment paid in December: corporate tax (80), the year's last digit 6.
    const bank = await addBank(admin, iban());
    const statementId = await statement(admin, bank, '2025-12-01', '2025-12-31');
    const body = '253586668001230';
    const reference = `${betalingskenmerkCheckDigit(body)}${body}`;
    const lineId = await kit.bankLine(
      admin,
      bank,
      statementId,
      '2025-12-15',
      -100_000,
      `Betalingskenmerk ${reference}`,
    );
    const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } });
    const vpb = answers.choices.find((c: { answer: string }) => c.answer === 'vpb');
    expect(vpb.defaultFiscalYear).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(vpb.fiscalYears).toContainEqual(vpb.defaultFiscalYear);
  });

  it('notes an empty VAT section in the package’s own language', () => {
    const en = vatFilingPackageSection('en').note;
    const nl = vatFilingPackageSection('nl').note;
    expect(nl).toMatch(/btw-aangifte/);
    expect(nl).not.toBe(en);
  });
});

describe('an app from before', () => {
  it('reads what this box answers it with the contracts it was built with', async () => {
    const { admin, bank, statementId } = await covered('Older BV');
    await sale(admin, '2025-02-01', 21_000);
    const v = await view(admin, '2025-Q1');
    const filed = await file(admin, '2025-Q1', 22_000, v.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    await approve(filed.result.settlementProposalId as string);
    const mailed = new Date('2025-04-05T08:00:00Z');
    await purchaseDossier(admin, '2025-03-28', mailed, 'ready', mailed);
    await t.commit(IDS.mara, financeTaxAssessmentSet, {
      administrationId: admin,
      kind: 'vpb',
      from: '2025-01-01',
      to: '2025-12-31',
      amount: 100_000,
    });
    const body = '123456781500210';
    const lineId = await kit.bankLine(
      admin,
      bank,
      statementId,
      '2025-05-10',
      -22_000,
      `Betalingskenmerk ${betalingskenmerkCheckDigit(body)}${body}`,
    );

    // The previous contracts: the same answers without what this release added.
    const added = new Set([
      'vat_opening_balance',
      'vat_settlement_difference',
      'vat_correction',
      'vat_late_document',
    ]);
    const PreviousFigures = FinanceBusinessFigures.omit({ setAside: true }).strict();
    const PreviousAnswers = FinanceBankAnswers.omit({ reference: true }).strict();
    const range = { administrationId: admin, from: '2025-01-01', to: '2025-06-30' };

    const now = await apiCall('finance.reportsAccountant', { query: range });
    expect(now.items.filter((i: { kind: string }) => added.has(i.kind)).length).toBeGreaterThan(1);
    const report = await apiCall('finance.reportsAccountant', { query: range }, MINOR - 1);
    for (const item of report.items) {
      expect(added.has(item.kind), item.kind).toBe(false);
      expect(AccountantReportItem.safeParse(item).success).toBe(true);
    }
    const overview = await apiCall('finance.overview', { query: { administrationId: admin } }, MINOR - 1);
    for (const business of overview.businesses)
      expect(PreviousFigures.safeParse(business).success).toBe(true);
    const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } }, MINOR - 1);
    expect(PreviousAnswers.safeParse(answers).success).toBe(true);
    expect(
      FinanceBankAnswers.safeParse(await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } }))
        .success,
    ).toBe(true);
  });
});
