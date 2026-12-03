/**
 * Catch-up timing test at release A1's stated scale (build sheet item 11):
 * - 50 administrations on one box: 1 busy business with 5,000 bank lines (4,000 already handled + 1,000 unmarked `new`
 *   lines for the catch-up), 1,000 open items, 200 pending bank-line drafts and 200 settled items in the last two
 *   years, plus 49 other businesses with 100 bank lines each.
 * - The 1,000-line catch-up (with the settled-items read) must finish under 30 s.
 *
 * Needs Postgres: exercises the real SQL queries, GIN/B-tree indexes, snapshots and commit pipeline at full scale.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { itemRefFor } from '@whombat/core/finance';
import { and, eq, gt } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeEntries,
  financeLines,
  financeModule,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { matchStrandedBankLines } from './bank-lines';

const t = useTestServer({ seed: true, app: false });
const db = () => t.services.db;

function propLine(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: '',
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

let busyAdminId = '';
let busyBankId = '';
let busyStmtId = '';
let matchedCount = 0;

beforeAll(async () => {
  const now = new Date();
  const earlier = new Date(now.getTime() - 10_000);
  const lookedAt = new Date(earlier.getTime() + 1000);

  await db()
    .insert(financeModule)
    .values({ burrowId: TEST_BURROW_ID, enabled: true, changedAt: now, changedBy: IDS.mara })
    .onConflictDoUpdate({
      target: financeModule.burrowId,
      set: { enabled: true, changedAt: now, changedBy: IDS.mara },
    });

  // One shared archive document for statements in the timing world.
  const docId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: docId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: 'timing.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'import',
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
    });

  // Create 50 administrations (0 = busy business, 1..49 = 49 smaller businesses with 100 lines each).
  const adminIds: string[] = [];
  const adminRows = Array.from({ length: 50 }, (_, i) => {
    const id = newId('financeAdministration');
    adminIds.push(id);
    return {
      id,
      burrowId: TEST_BURROW_ID,
      name: i === 0 ? 'Busy BV' : `Biz ${i}`,
      legalName: i === 0 ? 'Busy Voorbeeld B.V.' : `Biz ${i} B.V.`,
      legalForm: 'B.V.',
      country: 'NL',
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter' as const,
      ledgerOfRecord: { kind: 'whombat' as const },
      officialFiler: 'accountant' as const,
      status: 'active' as const,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
  });
  await db().insert(financeAdministrations).values(adminRows);
  busyAdminId = adminIds[0] as string;

  // Minimal chart accounts per administration (bank 1100, receivables 1300, payables 1600, suspense 2999, expense 4100, bank_costs 4900).
  const bankAccIdByAdmin = new Map<string, string>();
  const payableAccIdByAdmin = new Map<string, string>();
  const expenseAccIdByAdmin = new Map<string, string>();
  const accountRows: (typeof financeAccounts.$inferInsert)[] = [];
  for (const adminId of adminIds) {
    const defs = [
      { code: '1100', name: 'Bank', type: 'asset' as const, role: 'bank' },
      { code: '1300', name: 'Debiteuren', type: 'asset' as const, role: 'receivables' },
      { code: '1600', name: 'Crediteuren', type: 'liability' as const, role: 'payables' },
      { code: '2999', name: 'Kruisposten', type: 'asset' as const, role: 'suspense' },
      { code: '4100', name: 'Kosten', type: 'expense' as const, role: null },
      { code: '4900', name: 'Bankkosten', type: 'expense' as const, role: 'bank_costs' },
    ];
    for (const d of defs) {
      const id = newId('financeAccount');
      if (d.code === '1100') bankAccIdByAdmin.set(adminId, id);
      if (d.code === '1600') payableAccIdByAdmin.set(adminId, id);
      if (d.code === '4100') expenseAccIdByAdmin.set(adminId, id);
      accountRows.push({
        id,
        burrowId: TEST_BURROW_ID,
        adminId,
        code: d.code,
        name: d.name,
        type: d.type,
        defaultVatCode: d.code === '4900' ? 'nl_exempt' : null,
        role: d.role,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  await db().insert(financeAccounts).values(accountRows);

  // One bank account + one statement per administration.
  const bankIds: string[] = [];
  const stmtIds: string[] = [];
  const bankRows = adminIds.map((adminId, i) => {
    const id = newId('financeBankAccount');
    bankIds.push(id);
    return {
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      iban: `NL01ABNA${String(1000000000 + i)}`,
      name: `Main ${i}`,
      currency: 'EUR',
      accountId: bankAccIdByAdmin.get(adminId) as string,
      createdAt: now,
      updatedAt: now,
    };
  });
  await db().insert(financeBankAccounts).values(bankRows);
  busyBankId = bankIds[0] as string;

  const stmtRows = adminIds.map((adminId, i) => {
    const id = newId('financeStatement');
    stmtIds.push(id);
    return {
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId: bankIds[i] as string,
      documentId: docId,
      statementRef: `TIMING-${i}`,
      fromDate: '2026-01-01',
      toDate: '2027-06-30',
      openingBalance: 10_000_000,
      closingBalance: 10_000_000,
      currency: 'EUR',
      createdAt: earlier,
    };
  });
  await db().insert(financeBankStatements).values(stmtRows);
  busyStmtId = stmtIds[0] as string;

  // 50 counterparties for the busy business.
  const partyIds: string[] = [];
  const partyRows = Array.from({ length: 50 }, (_, i) => {
    const id = newId('financeCounterparty');
    partyIds.push(id);
    return {
      id,
      burrowId: TEST_BURROW_ID,
      name: `Timing Supplier ${i}`,
      nameNorm: `timing supplier ${i}`,
      ibans: [`NL02RABO${String(2000000000 + i)}`],
      country: 'NL',
      defaultAccountCode: {},
      defaultVatCode: {},
      createdAt: now,
      updatedAt: now,
    };
  });
  await db().insert(financeCounterparties).values(partyRows);

  // Busy business: 1,000 open items + 200 settled items in the last two years (written as balanced journal entries).
  const busyPayable = payableAccIdByAdmin.get(busyAdminId) as string;
  const busyExpense = expenseAccIdByAdmin.get(busyAdminId) as string;
  const busyBankLedger = bankAccIdByAdmin.get(busyAdminId) as string;

  let entryNo = 0;
  const entryBatch: (typeof financeEntries.$inferInsert)[] = [];
  const lineBatch: (typeof financeLines.$inferInsert)[] = [];
  const openRefs: { ref: string; inv: string; amount: number; partyId: string; iban: string }[] = [];
  const settledRefs: { ref: string; inv: string; amount: number; partyId: string; iban: string }[] = [];

  for (let i = 0; i < 1000; i++) {
    const partyIdx = i % partyIds.length;
    const partyId = partyIds[partyIdx] as string;
    const iban = `NL02RABO${String(2000000000 + partyIdx)}`;
    const inv = `OPEN-2027-${String(i).padStart(4, '0')}`;
    const ref = itemRefFor(partyId, inv) as string;
    const amount = 10_000 + i * 10;
    openRefs.push({ ref, inv, amount, partyId, iban });
    const entryId = newId('financeEntry');
    entryBatch.push({
      id: entryId,
      burrowId: TEST_BURROW_ID,
      adminId: busyAdminId,
      number: ++entryNo,
      entryDate: '2027-01-15',
      kind: 'purchase',
      description: inv,
      lineCount: 2,
      at: now,
      by: IDS.mara,
    });
    lineBatch.push(
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId: busyAdminId,
        lineNo: 1,
        accountId: busyExpense,
        debit: amount,
        credit: 0,
        description: inv,
      },
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId: busyAdminId,
        lineNo: 2,
        accountId: busyPayable,
        debit: 0,
        credit: amount,
        description: inv,
        counterpartyId: partyId,
        itemRef: ref,
      },
    );
  }

  for (let i = 0; i < 200; i++) {
    const partyIdx = i % partyIds.length;
    const partyId = partyIds[partyIdx] as string;
    const iban = `NL02RABO${String(2000000000 + partyIdx)}`;
    const inv = `PAID-2027-${String(i).padStart(4, '0')}`;
    const ref = itemRefFor(partyId, inv) as string;
    const amount = 25_000 + i * 10;
    settledRefs.push({ ref, inv, amount, partyId, iban });
    const invEntryId = newId('financeEntry');
    const payEntryId = newId('financeEntry');
    entryBatch.push(
      {
        id: invEntryId,
        burrowId: TEST_BURROW_ID,
        adminId: busyAdminId,
        number: ++entryNo,
        entryDate: '2027-01-05',
        kind: 'purchase',
        description: inv,
        lineCount: 2,
        at: now,
        by: IDS.mara,
      },
      {
        id: payEntryId,
        burrowId: TEST_BURROW_ID,
        adminId: busyAdminId,
        number: ++entryNo,
        entryDate: '2027-01-20',
        kind: 'bank',
        description: `Pay ${inv}`,
        lineCount: 2,
        at: now,
        by: IDS.mara,
      },
    );
    lineBatch.push(
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId: invEntryId,
        adminId: busyAdminId,
        lineNo: 1,
        accountId: busyExpense,
        debit: amount,
        credit: 0,
        description: inv,
      },
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId: invEntryId,
        adminId: busyAdminId,
        lineNo: 2,
        accountId: busyPayable,
        debit: 0,
        credit: amount,
        description: inv,
        counterpartyId: partyId,
        itemRef: ref,
      },
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId: payEntryId,
        adminId: busyAdminId,
        lineNo: 1,
        accountId: busyPayable,
        debit: amount,
        credit: 0,
        description: `Pay ${inv}`,
        counterpartyId: partyId,
        itemRef: ref,
      },
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId: payEntryId,
        adminId: busyAdminId,
        lineNo: 2,
        accountId: busyBankLedger,
        debit: 0,
        credit: amount,
        description: `Pay ${inv}`,
      },
    );
  }

  // Insert entries and lines inside one transaction so the deferred balance trigger sees balanced entries.
  await db().transaction(async (tx) => {
    for (let i = 0; i < entryBatch.length; i += 400) {
      await tx.insert(financeEntries).values(entryBatch.slice(i, i + 400));
    }
    for (let i = 0; i < lineBatch.length; i += 600) {
      await tx.insert(financeLines).values(lineBatch.slice(i, i + 600));
    }
  });

  // Busy business: 5,000 bank lines total:
  // - 3,800 already booked / looked-at lines
  // - 200 proposed lines with 200 pending bank-line drafts (taking open items 0..199)
  // - 1,000 unmarked `new` lines for the catch-up (200 matching open items 200..399, 100 hitting settled items
  //   PAID-2027-0000..0099, 100 bank fees, 600 unmatched).
  const busyBankLineRows: (typeof financeBankLines.$inferInsert)[] = [];
  const pendingDraftRows: (typeof financeProposals.$inferInsert)[] = [];

  for (let i = 0; i < 3800; i++) {
    busyBankLineRows.push({
      id: newId('financeBankLine'),
      burrowId: TEST_BURROW_ID,
      statementId: busyStmtId,
      bankAccountId: busyBankId,
      adminId: busyAdminId,
      bookingDate: '2027-01-25',
      valueDate: '2027-01-25',
      amount: -500,
      currency: 'EUR',
      description: `Earlier line ${i}`,
      lineHash: randomBytes(32).toString('hex'),
      status: 'booked',
      createdAt: earlier,
      updatedAt: lookedAt,
    });
  }

  for (let i = 0; i < 200; i++) {
    const target = openRefs[i] as NonNullable<(typeof openRefs)[number]>;
    const blId = newId('financeBankLine');
    const propId = newId('financeProposal');
    busyBankLineRows.push({
      id: blId,
      burrowId: TEST_BURROW_ID,
      statementId: busyStmtId,
      bankAccountId: busyBankId,
      adminId: busyAdminId,
      bookingDate: '2027-02-01',
      valueDate: '2027-02-01',
      amount: -target.amount,
      currency: 'EUR',
      counterpartyIban: target.iban,
      description: `Factuur ${target.inv}`,
      lineHash: randomBytes(32).toString('hex'),
      status: 'proposed',
      proposalId: propId,
      createdAt: earlier,
      updatedAt: lookedAt,
    });
    pendingDraftRows.push({
      id: propId,
      burrowId: TEST_BURROW_ID,
      adminId: busyAdminId,
      bankLineId: blId,
      kind: 'bank',
      status: 'draft',
      version: 1,
      entryDate: '2027-02-01',
      description: target.inv,
      counterpartyId: target.partyId,
      invoiceNumber: target.inv,
      lines: [
        propLine('1100', 0, target.amount, { bankLineId: blId }),
        propLine('1600', target.amount, 0, {
          bankLineId: blId,
          counterpartyId: target.partyId,
          itemRef: target.ref,
        }),
      ],
      madeBy: 'rule',
      createdAt: earlier,
      updatedAt: earlier,
    });
  }

  for (let i = 0; i < 1000; i++) {
    let amount = -7777;
    let description = `Unmatched payment ${i}`;
    let counterpartyIban: string | null = null;
    if (i < 200) {
      const target = openRefs[200 + i] as NonNullable<(typeof openRefs)[number]>;
      amount = -target.amount;
      description = `Betaling ${target.inv}`;
      counterpartyIban = target.iban;
      matchedCount++;
    } else if (i < 300) {
      // Reference hits a settled item → must stay `new` (drafts nothing).
      const target = settledRefs[i - 200] as NonNullable<(typeof settledRefs)[number]>;
      amount = -target.amount;
      description = `Factuur ${target.inv}`;
      counterpartyIban = target.iban;
    } else if (i < 400) {
      amount = -1500;
      description = `Kosten betaalverkeer ${i}`;
      matchedCount++;
    }
    busyBankLineRows.push({
      id: newId('financeBankLine'),
      burrowId: TEST_BURROW_ID,
      statementId: busyStmtId,
      bankAccountId: busyBankId,
      adminId: busyAdminId,
      bookingDate: '2027-02-15',
      valueDate: '2027-02-15',
      amount,
      currency: 'EUR',
      counterpartyIban,
      description,
      lineHash: randomBytes(32).toString('hex'),
      status: 'new',
      createdAt: now,
      updatedAt: now,
    });
  }

  for (let i = 0; i < busyBankLineRows.length; i += 500) {
    await db()
      .insert(financeBankLines)
      .values(busyBankLineRows.slice(i, i + 500));
  }
  await db().insert(financeProposals).values(pendingDraftRows);

  // 49 other businesses with 100 lines each (already looked-at, 4,900 lines).
  const otherLines: (typeof financeBankLines.$inferInsert)[] = [];
  for (let b = 1; b < 50; b++) {
    const adminId = adminIds[b] as string;
    const bankId = bankIds[b] as string;
    const stmtId = stmtIds[b] as string;
    for (let k = 0; k < 100; k++) {
      otherLines.push({
        id: newId('financeBankLine'),
        burrowId: TEST_BURROW_ID,
        statementId: stmtId,
        bankAccountId: bankId,
        adminId,
        bookingDate: '2027-02-10',
        valueDate: '2027-02-10',
        amount: -1000,
        currency: 'EUR',
        description: `Biz ${b} line ${k}`,
        lineHash: randomBytes(32).toString('hex'),
        status: 'new',
        createdAt: earlier,
        updatedAt: lookedAt,
      });
    }
  }
  for (let i = 0; i < otherLines.length; i += 500) {
    await db()
      .insert(financeBankLines)
      .values(otherLines.slice(i, i + 500));
  }
}, 60_000);

describe('11. 1,000-line catch-up timing at full scale (50 businesses, 1,000 open items, 200 pending drafts, settled read)', () => {
  it('completes a 1,000-line catch-up with settled-items read under 30 s', async () => {
    const start = performance.now();
    const queued = await matchStrandedBankLines(t.services, TEST_BURROW_ID);
    expect(queued).toBe(1000);
    await t.services.background.settle();
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(30_000);

    // Every one of the 1,000 lines was either drafted (200 open matches + 100 fees = 300) or marked looked-at (700).
    const drafted = await db()
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, busyAdminId),
          eq(financeBankLines.bookingDate, '2027-02-15'),
          eq(financeBankLines.status, 'proposed'),
        ),
      );
    expect(drafted).toHaveLength(matchedCount);

    const remainingUnmarked = await db()
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, busyAdminId),
          eq(financeBankLines.status, 'new'),
          eq(financeBankLines.updatedAt, financeBankLines.createdAt),
        ),
      );
    expect(remainingUnmarked).toHaveLength(0);

    const stampedNew = await db()
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, busyAdminId),
          eq(financeBankLines.bookingDate, '2027-02-15'),
          eq(financeBankLines.status, 'new'),
          gt(financeBankLines.updatedAt, financeBankLines.createdAt),
        ),
      );
    expect(stampedNew).toHaveLength(1000 - matchedCount);
  }, 45_000);
});
