/**
 * Settling a VAT return never twice and never lost (docs/architecture/finance.md, “VAT return: filed, settled, paid”): a
 * settlement by hand keeps the period it settled whatever is booked later, an undone filing's posted settlement holds its
 * days, an edited settlement draft posts only as a settlement, a correction's day clears when the figures are whole
 * again, and *Keep aside* and the accountant's list follow the entries in force. Needs Postgres: each case books,
 * files, reverses and approves through the commit pipeline and reads the journal back.
 */

import type { ProposalLine } from '@whombat/core';
import { betalingskenmerkCheckDigit } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeLines,
  financeProposals,
  financeVatFilings,
  financeVatSettledPeriods,
} from '../../db/schema/index';
import { IDS } from '../../seed/test-world';
import { baseOf, line, net, postWith, vat, vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeSetEntryVat, financeUpdateProposal } from '../commands/booking';
import { financeClosePeriod } from '../commands/periods';
import { financeTaxAssessmentSet, financeVatFilingUndo } from './commands';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const { db, apiCall, post, view, file, refused, balance, approve, sale, purchase, handSettlement, covered } =
  kit;
const { fileAsComputed, setAside } = kit;

beforeAll(() => kit.init());

const proposal = async (id: string) => {
  const [p] = await db().select().from(financeProposals).where(eq(financeProposals.id, id));
  if (!p) throw new Error('missing proposal');
  return p;
};

const entryOf = async (proposalId: string) => (await proposal(proposalId)).entryId as string;

const undo = (admin: string, period: string) =>
  t.commit(IDS.mara, financeVatFilingUndo, { administrationId: admin, period });

/** Pays VAT through a bank line the owner answers with *VAT* for the period. */
async function payVat(
  where: { admin: string; bank: string; statementId: string },
  day: string,
  amount: number,
  period: string,
  description = 'Omzetbelasting',
) {
  const lineId = await kit.bankLine(where.admin, where.bank, where.statementId, day, -amount, description);
  const answered = await apiCall('finance.bankAnswer', {
    params: { bankLineId: lineId },
    body: { answer: 'vat', vatPeriod: period, expectedDraft: null },
  });
  await approve(answered.proposal.id);
  return answered.proposal.id as string;
}

const accountantItems = async (admin: string, from: string, to: string) =>
  (await apiCall('finance.reportsAccountant', { query: { administrationId: admin, from, to } })).items.map(
    (i: { kind: string; entryId?: string | null }) => ({ kind: i.kind, entryId: i.entryId ?? null }),
  );

describe('a settlement by hand keeps the period it settled', () => {
  it('stays the filed quarter’s after a correction, so no second settlement is drafted or posted', async () => {
    const { admin } = await covered('Kept BV');
    await sale(admin, '2025-02-10', 21_000);
    const draft = (await fileAsComputed(admin, '2025-Q1')) as string;
    // 30 April: the accountant settles the quarter by hand; the waiting draft goes.
    await handSettlement(admin, '2025-04-30', 21_000);
    expect((await proposal(draft)).status).toBe('superseded');

    // July: a forgotten Q1 sale with €1,300 VAT.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 130_000));
    const q1 = await view(admin, '2025-Q1');
    expect(q1.handSettlements.map((h: { entryDate: string }) => h.entryDate)).toEqual(['2025-04-30']);
    expect(q1.filing.settlement.proposalId).toBeNull();
    expect(q1.correction).toMatchObject({ difference: 130_000 });
    expect((await view(admin, '2025-Q2')).handSettlements).toEqual([]);

    // The old draft, made to wait again, is refused: the books hold one settlement.
    await db().update(financeProposals).set({ status: 'draft' }).where(eq(financeProposals.id, draft));
    await db()
      .update(financeVatFilings)
      .set({ settlementProposalId: draft })
      .where(eq(financeVatFilings.adminId, admin));
    await refused(approve(draft), 'draft_outdated');
    expect(await balance(admin, '1540')).toBe(-21_000);
  });

  it('leaves each month its own settlement when the same VAT comes two months running', async () => {
    const where = await covered('Monthly BV', { vatPeriod: 'month' });
    const { admin } = where;
    await sale(admin, '2025-01-15', 105_000);
    await sale(admin, '2025-02-15', 105_000);
    // January filed, settled and paid; February settled by hand on its last day.
    await approve((await fileAsComputed(admin, '2025-01')) as string);
    await payVat(where, '2025-02-20', 105_000, '2025-01');
    await handSettlement(admin, '2025-02-28', 105_000);

    const february = await view(admin, '2025-02');
    expect(february.handSettlements.map((h: { entryDate: string }) => h.entryDate)).toEqual(['2025-02-28']);
    expect(february.preview.kind).toBe('nothing');
    const january = await view(admin, '2025-01');
    expect(january.handSettlements).toEqual([]);
    expect(january.filing).toMatchObject({ payment: 'paid', settled: true });
    expect(await setAside(admin)).toMatchObject({ vat: 105_000, vatRefund: 0 });
  });

  it('counts an opening balance settled by hand in January as settled before the books', async () => {
    const { admin, bank, statementId } = await covered('Before BV');
    // The import's opening balance holds last year's Q4 VAT; the accountant settles it on 31 January.
    const opened = await t.commit(IDS.mara, postWith, {
      adminId: admin,
      entryDate: '2025-01-01',
      kind: 'opening',
      lines: [line('1300', 300_000, 0), line('1500', 0, 300_000)],
      origin: null,
      imported: true,
    });
    expect(opened.status).toBe('ok');
    await handSettlement(admin, '2025-01-31', 300_000);
    await sale(admin, '2025-02-10', 100_000);

    const q1 = await view(admin, '2025-Q1');
    expect(q1.handSettlements).toEqual([]);
    expect(q1.openingBalance).toBeNull();
    expect(net(q1.preview.lines, '1500')).toBe(100_000);
    expect(net(q1.preview.lines, '1540')).toBe(-100_000);
    // Q4 unpaid and Q1: €4,000 to keep aside, nothing to get back.
    expect(await setAside(admin)).toMatchObject({ vat: 400_000, vatRefund: 0 });

    // One €1,000 settlement for Q1; then Q4's €3,000 paid by a booking without a period.
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    expect(await balance(admin, '1500')).toBe(0);
    expect(await balance(admin, '1540')).toBe(-400_000);
    const lineId = await kit.bankLine(admin, bank, statementId, '2025-04-10', -300_000);
    expect(lineId).toBeTruthy();
    await post(admin, '2025-04-10', [line('1540', 300_000, 0), line('1100', 0, 300_000)]);
    expect(await setAside(admin)).toMatchObject({ vat: 100_000, vatRefund: 0 });
  });
});

describe('undo and the days it settled', () => {
  it('refuses a filing over the days of an undone return whose settlement still stands, until it is reversed', async () => {
    const { admin } = await covered('Undone BV');
    await sale(admin, '2025-01-20', 21_000);
    const draft = (await fileAsComputed(admin, '2025-Q1')) as string;
    await approve(draft);
    expect((await undo(admin, '2025-Q1')).status).toBe('ok');
    await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');

    const january = await view(admin, '2025-01');
    expect(january.unavailable).toBe('settled_undone');
    await refused(file(admin, '2025-01', january.fiveGWhole, january.figuresKey), 'not_ready');

    await kit.reverse(await entryOf(draft), '2025-05-01');
    const free = await view(admin, '2025-01');
    expect(free.unavailable).toBeNull();
    expect((await file(admin, '2025-01', free.fiveGWhole, free.figuresKey)).status).toBe('ok');
  });
  it('holds the days of an undone return settled by hand too, until that is reversed, through approval', async () => {
    const { admin } = await covered('Undone Hand BV');
    await sale(admin, '2025-01-20', 21_000);
    const draft = (await fileAsComputed(admin, '2025-Q1')) as string;
    // 30 April: the accountant settles Q1 by hand; the waiting draft goes.
    const hand = await handSettlement(admin, '2025-04-30', 21_000);
    expect((await proposal(draft)).status).toBe('superseded');
    expect((await undo(admin, '2025-Q1')).status).toBe('ok');
    await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');

    const january = await view(admin, '2025-01');
    expect(january.unavailable).toBe('settled_undone');
    await refused(file(admin, '2025-01', january.fiveGWhole, january.figuresKey), 'not_ready');

    await kit.reverse(hand, '2025-05-01');
    const free = await view(admin, '2025-01');
    expect(free.unavailable).toBeNull();
    const filed = await file(admin, '2025-01', free.fiveGWhole, free.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    await approve(filed.result.settlementProposalId as string);
    // One settlement in force: January's.
    expect(await balance(admin, '1500')).toBe(0);
    expect(await balance(admin, '1540')).toBe(-21_000);
  });
});

describe('a settlement by hand in force holds its days, filed or not', () => {
  /** As a settlement booked before this update: no period stored for it yet. */
  const forgetStored = (admin: string) =>
    db().delete(financeVatSettledPeriods).where(eq(financeVatSettledPeriods.adminId, admin));

  it('keeps one booked before the update with its quarter through Filed, Undo and a switch to months', async () => {
    const { admin } = await covered('Before Update BV');
    await sale(admin, '2025-01-20', 21_000);
    await handSettlement(admin, '2025-04-30', 21_000);
    await forgetStored(admin);
    expect(await fileAsComputed(admin, '2025-Q1')).toBeNull();
    expect((await undo(admin, '2025-Q1')).status).toBe('ok');
    await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');

    const january = await view(admin, '2025-01');
    expect(january.unavailable).toBe('settled_undone');
    await refused(file(admin, '2025-01', january.fiveGWhole, january.figuresKey), 'not_ready');
    expect(await balance(admin, '1500')).toBe(0);
  });

  it('keeps the accountant’s quarter with nothing marked filed through a switch to months dated back', async () => {
    for (const [name, stored] of [
      ['Accountant BV', true],
      ['Accountant Before BV', false],
    ] as const) {
      const { admin } = await covered(name);
      await sale(admin, '2025-01-20', 21_000);
      await handSettlement(admin, '2025-04-30', 21_000);
      if (!stored) await forgetStored(admin);
      await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');

      const january = await view(admin, '2025-01');
      expect(january.unavailable, name).toBe('settled_undone');
      await refused(file(admin, '2025-01', january.fiveGWhole, january.figuresKey), 'not_ready');
      expect(await balance(admin, '1500')).toBe(0);
    }
  });

  it('refuses a filed quarter’s waiting settlement once January is settled by hand under months', async () => {
    const { admin } = await covered('Month Hand BV');
    await sale(admin, '2025-01-20', 21_000);
    const draft = (await fileAsComputed(admin, '2025-Q1')) as string;
    await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');
    await handSettlement(admin, '2025-02-28', 21_000);
    await expect(approve(draft)).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'not_ready', reason: 'vat_settled_elsewhere' }) },
    });
    expect(await balance(admin, '1500')).toBe(0);
  });
});

describe('an edited settlement draft', () => {
  it('is refused when an edit codes a line, and approved when an edit only moves its day', async () => {
    // A quarter with €210 to get back.
    const { admin } = await covered('Coded BV');
    await purchase(admin, '2025-02-10', 21_000);
    const draftId = (await fileAsComputed(admin, '2025-Q1')) as string;
    const draft = await proposal(draftId);
    const updated = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draftId,
      expectedVersion: draft.version,
      lines: draft.lines.map((l) => (l.accountCode === '1520' ? { ...l, vatCode: null } : l)),
    });
    expect(updated.status).toBe('ok');
    await expect(approve(draftId)).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'not_ready', reason: 'vat_settlement_codes' }) },
    });
    expect(await balance(admin, '1520')).toBe(21_000);

    const { admin: dated } = await covered('Dated BV');
    await purchase(dated, '2025-02-10', 21_000);
    const datedId = (await fileAsComputed(dated, '2025-Q1')) as string;
    const before = await proposal(datedId);
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: datedId,
      expectedVersion: before.version,
      entryDate: '2025-04-15',
    });
    expect(moved.status).toBe('ok');
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: datedId,
      expectedVersion: before.version + 1,
      idempotencyKey: `approve-${datedId}`,
    });
    expect(approved.status).toBe('ok');
    expect(await balance(dated, '1520')).toBe(0);
    expect((await view(dated, '2025-Q1')).filing.settlement).toMatchObject({
      state: 'posted',
      entryDate: '2025-04-15',
    });
  });
  it('is refused when an edit moves the difference to another account, through update and approve', async () => {
    // Filed at €220 against €210 in the books: €10 on suspense, which the edit moves to an expense account.
    const { admin } = await covered('Moved Difference BV');
    await sale(admin, '2025-02-01', 21_000);
    const v = await view(admin, '2025-Q1');
    const filed = await file(admin, '2025-Q1', 22_000, v.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    const draftId = filed.result.settlementProposalId as string;
    const draft = await proposal(draftId);
    const parts = (await view(admin, '2025-Q1')).filing.settlement.lines;
    const differenceCode = parts.find((l: { part: string }) => l.part === 'difference')?.accountCode;
    const suspense = draft.lines.find((l) => l.accountCode === differenceCode);
    expect(suspense).toMatchObject({ debit: 1_000 });
    const updated = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draftId,
      expectedVersion: draft.version,
      lines: draft.lines.map((l) => (l === suspense ? { ...l, accountCode: '4200' } : l)),
    });
    expect(updated.status).toBe('ok');
    await expect(approve(draftId)).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'not_ready', reason: 'vat_settlement_amounts' }) },
    });
    expect(await balance(admin, '1500')).toBe(-21_000);

    // Back on suspense, but as €1,010 debit and €1,000 credit: the same net, with €1,000 nobody filed.
    const edited = await proposal(draftId);
    const offset = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draftId,
      expectedVersion: edited.version,
      lines: [
        ...draft.lines.filter((l) => l !== suspense),
        { ...(suspense as ProposalLine), debit: 101_000, credit: 0 },
        { ...(suspense as ProposalLine), debit: 0, credit: 100_000 },
      ],
    });
    expect(offset.status).toBe('ok');
    await expect(approve(draftId)).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'not_ready', reason: 'vat_settlement_amounts' }) },
    });
    expect(await balance(admin, '1500')).toBe(-21_000);
  });
});

describe('a correction’s day', () => {
  it('clears when a mistake is reversed, so a later correction dates its own deadline', async () => {
    const { admin } = await covered('Whole BV');
    await sale(admin, '2025-02-01', 21_000);
    await kit.at('2025-04-20T09:00:00Z', async () => {
      const v = await view(admin, '2025-Q1');
      const filed = await file(admin, '2025-Q1', v.fiveGWhole, v.figuresKey, { filedOn: '2025-04-20' });
      if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
      await approve(filed.result.settlementProposalId as string);
    });
    // 1 May: a duplicate with €10 VAT, reversed into the quarter on 2 May.
    const mistake = await kit.at('2025-05-01T09:00:00Z', () => sale(admin, '2025-03-15', 1_000));
    await kit.at('2025-05-02T09:00:00Z', () => kit.reverse(mistake, '2025-03-15'));
    const [row] = await db().select().from(financeVatFilings).where(eq(financeVatFilings.adminId, admin));
    expect(row?.changeFoundOn).toBeNull();
    // 10 July: the real error.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 130_000));
    expect((await view(admin, '2025-Q1')).correction).toMatchObject({
      foundOn: '2025-07-10',
      deadline: '2025-09-04',
    });
  });

  it('keeps its day through a VAT code changed on a line, while VAT stays to correct', async () => {
    const { admin } = await covered('Recode BV');
    await sale(admin, '2025-02-01', 21_000);
    await kit.at('2025-04-20T09:00:00Z', async () => {
      const v = await view(admin, '2025-Q1');
      const filed = await file(admin, '2025-Q1', v.fiveGWhole, v.figuresKey, { filedOn: '2025-04-20' });
      if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
      await approve(filed.result.settlementProposalId as string);
    });
    // 1 July: a forgotten March sale with €1,300 VAT and a line at 0%, in one entry.
    const base = baseOf(130_000);
    const forgotten = await kit.at('2025-07-01T09:00:00Z', () =>
      post(admin, '2025-03-20', [
        line('1300', base + 130_000 + 50_000, 0),
        line('8000', 0, base, vat('nl_high', base)),
        line('1500', 0, 130_000, vat('nl_high', base)),
        line('8000', 0, 50_000, vat('nl_zero', 50_000)),
      ]),
    );
    // 10 July: the line at 0% was exempt. The VAT to correct stays, and so does the day it was found.
    const [zero] = await db()
      .select({ id: financeLines.id })
      .from(financeLines)
      .where(and(eq(financeLines.entryId, forgotten), eq(financeLines.vatCode, 'nl_zero')));
    const recoded = await kit.at('2025-07-10T09:00:00Z', () =>
      t.commit(IDS.mara, financeSetEntryVat, {
        entryId: forgotten,
        lineId: zero?.id as string,
        vatCode: 'nl_exempt',
        idempotencyKey: 'recode-vat-000001',
        reason: 'VAT code changed',
      }),
    );
    expect(recoded.status).toBe('ok');
    expect((await view(admin, '2025-Q1')).correction).toMatchObject({
      foundOn: '2025-07-01',
      deadline: '2025-08-26',
    });
  });

  it('counts a change in any box, not only the VAT to pay', async () => {
    const { admin } = await covered('Box BV');
    await sale(admin, '2025-02-01', 21_000);
    await kit.at('2025-04-20T09:00:00Z', async () => {
      const v = await view(admin, '2025-Q1');
      await file(admin, '2025-Q1', v.fiveGWhole, v.figuresKey, { filedOn: '2025-04-20' });
    });
    // A sale at 0% changes a box and leaves the VAT alone.
    await kit.at('2025-05-01T09:00:00Z', () =>
      post(admin, '2025-03-01', [line('1300', 50_000, 0), line('8000', 0, 50_000, vat('nl_zero', 50_000))]),
    );
    const [row] = await db().select().from(financeVatFilings).where(eq(financeVatFilings.adminId, admin));
    expect(row?.changeFoundOn).toBe('2025-05-01');
  });
});

/** A made-up VAT payment reference for the first quarter of 2025: its return (`1`) or an additional assessment (`5`). */
const q1Reference = (kind: '1' | '5') => {
  const body = `12345678${kind}500210`;
  return `${betalingskenmerkCheckDigit(body)}${body}`;
};

describe('keep aside', () => {
  it('counts a paid additional assessment against its period’s correction, once', async () => {
    const where = await covered('Assessed BV');
    const { admin } = where;
    await sale(admin, '2025-02-01', 100_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    await payVat(where, '2025-04-28', 100_000, '2025-Q1', `Betalingskenmerk ${q1Reference('1')}`);
    // July: a forgotten Q1 sale with €1,300 VAT; in September the additional assessment is paid.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 130_000));
    const assessed = await payVat(
      where,
      '2025-09-15',
      130_000,
      '2025-Q1',
      `Betalingskenmerk ${q1Reference('5')}`,
    );
    const [paid] = await db().select().from(financeProposals).where(eq(financeProposals.id, assessed));
    expect(paid?.origin).toEqual({
      kind: 'answer',
      answer: 'vat',
      vatPeriod: '2025-Q1',
      vatFor: 'additional_assessment',
    });
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
    // The return itself was paid once.
    expect((await view(admin, '2025-Q1')).filing.paid).toBe(100_000);
  });

  it('pays an unpaid return first with its additional assessment’s payment', async () => {
    const where = await covered('Late Payer BV');
    const { admin } = where;
    await sale(admin, '2025-02-01', 100_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    // Not paid by 30 April: in July the tax office's additional assessment for the return is paid.
    await payVat(where, '2025-07-15', 100_000, '2025-Q1', `Betalingskenmerk ${q1Reference('5')}`);
    expect((await view(admin, '2025-Q1')).filing).toMatchObject({
      paid: 100_000,
      payment: 'paid',
      settled: true,
    });
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('counts an additional assessment for a period not marked filed as its own VAT', async () => {
    const where = await covered('Unfiled Assessed BV');
    const { admin } = where;
    await sale(admin, '2025-02-01', 100_000);
    await handSettlement(admin, '2025-04-30', 100_000);
    await payVat(where, '2025-04-28', 100_000, '2025-Q1', `Betalingskenmerk ${q1Reference('1')}`);
    // July: a forgotten Q1 sale with €1,300 VAT; in September its additional assessment is paid.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 130_000));
    expect(await setAside(admin)).toMatchObject({ vat: 130_000, vatRefund: 0 });
    await payVat(where, '2025-09-15', 130_000, '2025-Q1', `Betalingskenmerk ${q1Reference('5')}`);
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('counts a small correction taken into the next return once, before and after paying that return', async () => {
    const where = await covered('Taken In BV');
    const { admin } = where;
    await sale(admin, '2025-02-01', 100_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    await payVat(where, '2025-04-28', 100_000, '2025-Q1');
    // July: a missed March sale with €210 VAT, which the Q1 panel says goes in the next return.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 21_000));
    expect((await view(admin, '2025-Q1')).correction).toMatchObject({ rule: 'next_return' });
    // Q2 has €500 of its own: it is filed at €710.
    await sale(admin, '2025-05-10', 50_000);
    const q2 = await view(admin, '2025-Q2');
    expect((await file(admin, '2025-Q2', 71_000, q2.figuresKey)).status).toBe('ok');
    expect(await setAside(admin)).toMatchObject({ vat: 71_000, vatRefund: 0 });
    await payVat(where, '2025-07-28', 71_000, '2025-Q2');
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('counts cash-scheme sales VAT in the period its money came in, and a credit note where it offsets', async () => {
    /** An entry as read from an imported file, whose open-item links are the file's own. */
    const imported = async (admin: string, day: string, lines: ProposalLine[]) => {
      const r = await t.commit(IDS.mara, postWith, {
        adminId: admin,
        entryDate: day,
        kind: 'memorial',
        lines,
        origin: null,
        imported: true,
      });
      expect(r.status).toBe('ok');
    };
    const invoice = (admin: string, itemRef: string) =>
      imported(admin, '2025-02-01', [
        line('1300', 121_000, 0, { itemRef }),
        line('8000', 0, 100_000, vat('nl_high', 100_000)),
        line('1500', 0, 21_000, vat('nl_high', 100_000)),
      ]);

    // A February invoice collected in April: its VAT is Q2's, and paid with Q2 nothing is left either way.
    const where = await covered('Cash Later BV', { vatCashScheme: true });
    await invoice(where.admin, 'VF-CASH-L1');
    expect(await setAside(where.admin)).toMatchObject({ vat: 0, vatRefund: 0 });
    await imported(where.admin, '2025-04-15', [
      line('1100', 121_000, 0),
      line('1300', 0, 121_000, { itemRef: 'VF-CASH-L1' }),
    ]);
    expect(await setAside(where.admin)).toMatchObject({ vat: 21_000, vatRefund: 0 });
    await payVat(where, '2025-07-28', 21_000, '2025-Q2');
    expect(await setAside(where.admin)).toMatchObject({ vat: 0, vatRefund: 0 });

    // The same invoice half credited in April and nothing collected: nothing owed, nothing to get back.
    const { admin } = await covered('Cash Later Credit BV', { vatCashScheme: true });
    await invoice(admin, 'VF-CASH-L2');
    await imported(admin, '2025-04-10', [
      line('1300', 0, 60_500, { itemRef: 'VF-CASH-L2' }),
      line('8000', 50_000, 0, vat('nl_high', -50_000)),
      line('1500', 10_500, 0, vat('nl_high', -50_000)),
    ]);
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('counts a payment the VAT answer named for its own period, before the return is filed', async () => {
    const where = await covered('Paid BV');
    await sale(where.admin, '2025-02-01', 21_000);
    await payVat(where, '2025-04-28', 21_000, '2025-Q1');
    expect(await setAside(where.admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('keeps a settlement and its reversal in a later quarter with the period they settled', async () => {
    const where = await covered('Reversal BV');
    const { admin } = where;
    await sale(admin, '2025-02-01', 100_000);
    const hand = await handSettlement(admin, '2025-03-31', 100_000);
    await payVat(where, '2025-04-28', 100_000, '2025-Q1');
    // March is closed, so the reversal is dated in Q2; Q1 is then filed and settled again.
    await kit.reverse(hand, '2025-05-15');
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('counts a filed quarter once after a switch to months from its first day, before and after paying it', async () => {
    const where = await covered('Switched Aside BV');
    const { admin } = where;
    await sale(admin, '2025-01-20', 21_000);
    await approve((await fileAsComputed(admin, '2025-Q1')) as string);
    await kit.update(admin, { vatPeriod: 'month' }, '2025-01-01');
    expect(await setAside(admin)).toMatchObject({ vat: 21_000, vatRefund: 0 });
    await payVat(where, '2025-04-28', 21_000, '2025-Q1');
    expect(await setAside(admin)).toMatchObject({ vat: 0, vatRefund: 0 });
  });

  it('doesn’t count a settlement dated after today yet', async () => {
    // Q1 filed; March and April closed, so its settlement is booked on 1 May. On 20 April it isn't in the books yet.
    const { admin } = await covered('Later BV');
    await sale(admin, '2025-02-01', 100_000);
    await fileAsComputed(admin, '2025-Q1');
    for (const period of ['2025-03', '2025-04'])
      expect((await t.commit(IDS.mara, financeClosePeriod, { administrationId: admin, period })).status).toBe(
        'ok',
      );
    const moved = await kit.settlementOf(admin, '2025-Q1');
    expect(moved?.entryDate).toBe('2025-05-01');
    await approve(moved?.id as string);
    const aside = await kit.at('2025-04-20T09:00:00Z', () => setAside(admin));
    expect(aside).toMatchObject({ vat: 100_000, vatRefund: 0 });
  });
});

describe('the accountant’s suspense list', () => {
  /** Q1 filed at €220 against €210 in the books, its settlement posted with €10 on suspense. */
  async function settledWithDifference(name: string) {
    const { admin } = await covered(name);
    await sale(admin, '2025-02-01', 21_000);
    const v = await view(admin, '2025-Q1');
    const filed = await file(admin, '2025-Q1', 22_000, v.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    const draft = filed.result.settlementProposalId as string;
    await approve(draft);
    return { admin, entryId: await entryOf(draft) };
  }

  it('keeps a posted settlement’s difference after the return is marked not filed', async () => {
    const { admin, entryId } = await settledWithDifference('Kept Difference BV');
    expect((await undo(admin, '2025-Q1')).status).toBe('ok');
    expect(await accountantItems(admin, '2025-01-01', '2025-12-31')).toContainEqual({
      kind: 'vat_settlement_difference',
      entryId,
    });
  });

  it('drops a reversed settlement’s difference', async () => {
    const { admin, entryId } = await settledWithDifference('Reversed Difference BV');
    await kit.reverse(entryId, '2025-12-21');
    // The panel says it was reversed, not that the owner rejected it.
    expect((await view(admin, '2025-Q1')).filing.settlement.state).toBe('reversed');
    const kinds = (await accountantItems(admin, '2025-01-01', '2025-12-31')).map(
      (i: { kind: string }) => i.kind,
    );
    expect(kinds).not.toContain('vat_settlement_difference');
    expect(kinds).not.toContain('suspense_unpaired_memorial');
  });
});

describe('assessments after a change of legal form', () => {
  it('stop counting once the business has the other form', async () => {
    const admin = await kit.createBv('Form BV');
    const set = await t.commit(IDS.mara, financeTaxAssessmentSet, {
      administrationId: admin,
      kind: 'vpb',
      from: '2025-01-01',
      to: '2025-12-31',
      amount: 500_000,
    });
    expect(set.status).toBe('ok');
    expect((await setAside(admin)).assessments).toHaveLength(1);
    await kit.update(admin, { formKind: 'eenmanszaak', legalForm: 'Eenmanszaak' });
    const aside = await setAside(admin);
    expect(aside?.assessments ?? []).toEqual([]);
    const list = await apiCall('finance.taxAssessments', { query: { administrationId: admin } });
    expect(list.items).toEqual([]);
  });
});
