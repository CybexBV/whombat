/**
 * A VAT return marked filed, its settlement and payment, and *Set aside* (docs/architecture/finance.md, “VAT return:
 * filed, settled, paid”). Needs Postgres: the settlement is read from posted entries, hand settlements and statements,
 * drafted through the commit pipeline and approved into the journal, and the period package, the list for the
 * accountant and the Overview read the stored filing.
 */
import { randomBytes } from 'node:crypto';
import { newId } from '@whombat/core';
import { betalingskenmerkCheckDigit } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankLines,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { draftDay, line, MINOR, postWith, vat, vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { financeTaxAssessmentSet, financeVatFilingUndo } from './commands';
import { vatFilingPackageSection } from './package';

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
  update,
} = kit;

beforeAll(() => kit.init());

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

    // A purchase invoice of the filed quarter that arrived by mail after it is booked on the day it arrived.
    const mailed = new Date('2025-04-25T10:00:00Z');
    const late = await purchaseDossier(admin, '2025-03-20', mailed, 'ready', mailed);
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
    // Its deadline, eight weeks from the day it was found, is checked on a fixed clock with the correction's day.
    expect(changed.correction).toMatchObject({
      difference: 210_000,
      rule: 'suppletie',
      lastDay: '2030-12-31',
    });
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
      timeZone: 'Europe/Amsterdam',
      exp: 2,
      locale: 'en',
    } as const;
    const section = vatFilingPackageSection('en');
    const snapshot = await section.readSnapshot(db(), ctx);
    const files = new Map<string, string>();
    for await (const entry of section.entries(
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

  it('needs statements of a business that stopped within the period only up to its stop day', async () => {
    // Statements through the stop day, then one from after it whose opening doesn't meet: no gap counts.
    const admin = await createBv('Stopped BV');
    const bank = await addBank(admin, 'NL02EXMP0123456791');
    await statement(admin, bank, '2025-10-01', '2025-11-15', { opening: 0, closing: 50_000 });
    await statement(admin, bank, '2025-12-01', '2025-12-20', { opening: 90_000, closing: 90_000 });
    // A second account whose statements start only after the stop day: the owner may confirm it was quiet.
    const later = await addBank(admin, 'NL61EXMP0123456792');
    await statement(admin, later, '2025-11-20', '2025-12-20', { opening: 30_000, closing: 30_000 });
    const before = await view(admin, '2025-Q4');
    expect(
      before.blocks.filter(
        (b: { kind: string; confirmable?: boolean }) => b.kind === 'statements' && !b.confirmable,
      ),
    ).toHaveLength(2);

    await update(admin, { endedOn: '2025-11-15' });
    const [stopped] = await db()
      .select({ endedOn: financeAdministrations.endedOn })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, admin));
    expect(stopped?.endedOn).toBe('2025-11-15');
    const waiting = await view(admin, '2025-Q4');
    expect(waiting.unavailable).toBeNull();
    expect(waiting.blocks).toEqual([
      expect.objectContaining({ kind: 'statements', bankAccountId: later, gap: 'before', confirmable: true }),
    ]);
    await refused(file(admin, '2025-Q4', 0, waiting.figuresKey, { filedOn: '2026-01-10' }), 'not_ready');
    const filed = await file(admin, '2025-Q4', waiting.fiveGWhole, waiting.figuresKey, {
      filedOn: '2026-01-10',
      quietAccounts: [later],
    });
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    // The confirmation is kept up to the stop day, not past it.
    const kept = await view(admin, '2025-Q4');
    expect(kept.filing.quietAccounts).toEqual([
      expect.objectContaining({ bankAccountId: later, lastDay: '2025-11-15' }),
    ]);
  });

  it('files the first quarter of a business that starts within it, needing statements from its own first day', async () => {
    // The books start on 1 February with money already in the bank: the first statement opens that day, not at zero.
    const admin = await createBv('Started Feb BV', { startDate: '2025-02-01' });
    const bank = await addBank(admin, 'NL24EXMP0123456793');
    await statement(admin, bank, '2025-02-01', '2025-03-31', { opening: 50_000, closing: 50_000 });
    const ready = await view(admin, '2025-Q1');
    expect(ready.unavailable).toBeNull();
    expect(ready.blocks).toEqual([]);
    const filed = await file(admin, '2025-Q1', ready.fiveGWhole, ready.figuresKey, { filedOn: '2025-04-20' });
    expect(filed.status).toBe('ok');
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
