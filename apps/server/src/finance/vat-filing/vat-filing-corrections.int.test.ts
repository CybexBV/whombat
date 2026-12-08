/**
 * What a VAT return marked filed takes in of earlier returns' corrections, and the statements it counts as read:
 * - *Mark as filed* offers the earlier corrections up to €1,000 that no other return took in, takes in only those the
 *   owner ticked (none ticked, none taken), refuses one found after the day it was filed, and a return that took one in
 *   leaves nothing of it for the panel or the accountant's list to carry forward;
 * - a statement whose import didn't finish covers none of its days, and its account can't be confirmed as quiet;
 * - a statement that stops partway through its last day, or ends at the midnight that starts it, covers up to the day
 *   before.
 * Needs Postgres: the corrections come from bookings made after filing through the commit pipeline, and coverage reads
 * the statements beside their imports.
 */
import { newId } from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankStatements,
  financeImports,
  financeVatFilings,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { vatAccountantItems } from './accountant';
import { financeVatFile, financeVatFilingUndo } from './commands';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const { db, view, file, approve, sale, covered, createBv, addBank, iban, statement, refused } = kit;

beforeAll(() => kit.init());

/** Marks Q2 2025 filed on `filedOn` at a 5g of zero, with the corrections the owner ticked (left out: an older app). */
async function fileQ2(admin: string, filedOn: string, picked?: string[]) {
  const v = await view(admin, '2025-Q2');
  return t.commit(IDS.mara, financeVatFile, {
    administrationId: admin,
    period: '2025-Q2',
    filedOn,
    filedBy: 'owner',
    fiveG: 0,
    manual: [],
    figuresKey: v.figuresKey,
    ...(picked ? { includedCorrectionPeriods: picked } : {}),
  });
}

/** What the live Q2 filing took in. */
async function takenIn(admin: string) {
  const [row] = await db()
    .select({ included: financeVatFilings.includedCorrections })
    .from(financeVatFilings)
    .where(
      and(
        eq(financeVatFilings.adminId, admin),
        eq(financeVatFilings.periodKey, '2025-Q2'),
        isNull(financeVatFilings.withdrawnAt),
      ),
    );
  return row?.included;
}

const undoQ2 = (admin: string) =>
  t.commit(IDS.mara, financeVatFilingUndo, { administrationId: admin, period: '2025-Q2' });

describe('earlier corrections a return takes in', () => {
  it('takes in only the ticked ones found by the day it was filed, and none is carried forward again', async () => {
    const { admin } = await covered('TakeIn BV');
    await sale(admin, '2025-02-01', 21_000);
    await kit.at('2025-04-20T09:00:00Z', async () => {
      const v = await view(admin, '2025-Q1');
      const filed = await file(admin, '2025-Q1', v.fiveGWhole, v.figuresKey, { filedOn: '2025-04-20' });
      if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
      await approve(filed.result.settlementProposalId as string);
    });
    // 10 July: €500 of Q1's VAT found missing, which goes in the next return.
    await kit.at('2025-07-10T09:00:00Z', () => sale(admin, '2025-03-20', 50_000));
    await kit.at('2025-07-20T09:00:00Z', async () => {
      expect((await view(admin, '2025-Q1')).correction).toMatchObject({
        rule: 'next_return',
        difference: 50_000,
      });
      expect((await view(admin, '2025-Q2')).eligibleCorrections).toEqual([
        { period: '2025-Q1', vat: 50_000, foundOn: '2025-07-10' },
      ]);

      // Filed on 5 July, before it was found: ticking it is refused, and an older app takes none in.
      await expect(fileQ2(admin, '2025-07-05', ['2025-Q1'])).rejects.toThrow();
      expect((await fileQ2(admin, '2025-07-05')).status).toBe('ok');
      expect(await takenIn(admin)).toEqual([]);
      await undoQ2(admin);

      // Filed after it was found but left unticked: nothing taken in, and Q1 still says to carry it.
      expect((await fileQ2(admin, '2025-07-15', [])).status).toBe('ok');
      expect(await takenIn(admin)).toEqual([]);
      expect((await view(admin, '2025-Q1')).correction).toMatchObject({ rule: 'next_return' });
      await undoQ2(admin);

      // Ticked: taken in, and neither the panel nor the accountant's list carries it forward again.
      expect((await fileQ2(admin, '2025-07-15', ['2025-Q1'])).status).toBe('ok');
      expect(await takenIn(admin)).toEqual([{ period: '2025-Q1', vat: 50_000 }]);
      expect((await view(admin, '2025-Q1')).correction).toBeNull();
      const [row] = await db()
        .select()
        .from(financeAdministrations)
        .where(eq(financeAdministrations.id, admin));
      if (!row) throw new Error('admin');
      const { items } = await vatAccountantItems(
        db(),
        TEST_BURROW_ID,
        row,
        '2025-01-01',
        '2025-12-31',
        '2025-07-20',
      );
      expect(items.filter((i) => i.kind === 'vat_correction')).toEqual([]);
      expect((await view(admin, '2025-Q3')).eligibleCorrections).toBeUndefined();
    });
  });
});

describe('statements a return counts as read', () => {
  it('counts none of a statement whose import didn’t finish, and lets nobody confirm its account as quiet', async () => {
    const admin = await createBv('Importing BV');
    const bank = await addBank(admin, iban());
    const statementId = await statement(admin, bank, '2025-01-01', '2025-06-30');
    const [s] = await db()
      .select()
      .from(financeBankStatements)
      .where(eq(financeBankStatements.id, statementId));
    await db()
      .insert(financeImports)
      .values({
        id: newId('financeImport'),
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        kind: 'camt053',
        documentId: s?.documentId as string,
        target: 'books',
        status: 'running',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const v = await view(admin, '2025-Q1');
    const statements = v.blocks.filter((b: { kind: string }) => b.kind === 'statements');
    expect(statements).toContainEqual(
      expect.objectContaining({ bankAccountId: bank, incompleteImport: true, confirmable: false }),
    );
    expect(statements.every((b: { confirmable: boolean }) => !b.confirmable)).toBe(true);
    await refused(
      file(admin, '2025-Q1', v.fiveGWhole, v.figuresKey, { filedOn: '2025-04-20', quietAccounts: [bank] }),
      'not_ready',
    );
  });

  it('covers a statement’s last day only to its end: one stopping at noon or ending at midnight covers the day before', async () => {
    const admin = await createBv('Partway BV');
    const noon = await addBank(admin, iban());
    await statement(admin, noon, '2025-01-01', '2025-03-31', {
      closing: 10_000,
      toAt: new Date('2025-03-31T12:00:00Z'),
    });
    const midnight = await addBank(admin, iban());
    await statement(admin, midnight, '2025-01-01', '2025-04-01', {
      closing: 10_000,
      toAt: new Date('2025-04-01T00:00:00Z'),
    });
    // Left at a balance, so the days after it are unknown rather than those of a closed account.
    const after = (blocks: { kind: string; bankAccountId?: string }[], bank: string) =>
      blocks.find((b) => b.kind === 'statements' && b.bankAccountId === bank);
    const q1 = await view(admin, '2025-Q1');
    expect(after(q1.blocks, noon)).toMatchObject({ gap: 'after', after: '2025-03-30', confirmable: true });
    expect(after(q1.blocks, midnight)).toBeUndefined();
    const q2 = await view(admin, '2025-Q2');
    expect(after(q2.blocks, midnight)).toMatchObject({ gap: 'after', after: '2025-03-31' });
  });
});
