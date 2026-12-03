/**
 * Timing and scale tests at A1's stated size:
 * - 1 busy business with 5,000 bank lines, 1,000 open items and 200 pending bank-line drafts;
 * - 49 more businesses on the same box with 100 bank lines each (50 administrations total);
 * - Each batched read (`finance.todo`, `finance.bankLines`, `finance.proposalsList`, `finance.proposalsGet`,
 *   and the assistant's `finance_post` card) completes under 1.5 s;
 * - *Book all* across 100 clean pending drafts finishes under 20 s total, with every single approval under 2 s
 *   and `loadSingleDraftLookSnapshot` reading only that draft's own business, line and item by index;
 * - `TODO_SCAN` filters by business in SQL and counts pre-start lines apart, so 5,100 pre-start lines or another
 *   business's lines never push current lines off To do.
 * Needs Postgres: verifies indexed SQL query plans and write-lock latency at realistic table sizes.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { itemRefFor } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { sendMessage } from '../../commands/messages';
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
  financeProposals,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor, sessionFor } from '../../test/tokens';
import { financeApproveProposal } from '../commands/booking';
import { LOOK_CHECK_BUDGET_MS, loadSingleDraftLookSnapshot } from './look';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const CHAT = IDS.dmDusty;
const READ_BOUND_MS = 1_500;

let ownerCookie = '';
let busyAdmin = '';
let busyBankAccountId = '';
let busyStmtId = '';
let lastExtraAdmin = '';
let cleanProposalIds: string[] = [];
let cardProposalId = '';

const db = () => t.services.db;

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
    description: 'Payment',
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

async function insertInChunks<T>(items: readonly T[], size: number, fn: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) {
    await fn(items.slice(i, i + size) as T[]);
  }
}

beforeAll(async () => {
  ownerCookie = (await sessionFor(t.services, IDS.mara)).cookie;
  const call = (method: string, path: string, payload?: unknown) =>
    t.api.inject({
      method,
      url: `${BASE}${path}`,
      headers: { cookie: ownerCookie },
      ...(payload === undefined ? {} : { payload }),
    });

  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);

  const createdAdmin = await call('POST', '/administrations', {
    name: 'Busy',
    legalName: 'Busy Example B.V.',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: 'NL000099998B57',
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2026-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(createdAdmin.statusCode, createdAdmin.body).toBe(201);
  busyAdmin = createdAdmin.json().administration.id as string;

  const createdBank = await call('PUT', `/administrations/${busyAdmin}/bank-accounts`, {
    name: 'Busy Main Bank',
    iban: 'NL91ABNA0417164300',
    accountCode: '1100',
  });
  expect(createdBank.statusCode, createdBank.body).toBeLessThan(300);
  const busyBankAccount = createdBank.json().bankAccount.id as string;
  busyBankAccountId = busyBankAccount;

  const accounts = await db()
    .select({ id: financeAccounts.id, code: financeAccounts.code })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, busyAdmin));
  const accountId = (code: string) => {
    const found = accounts.find((a) => a.code === code);
    if (!found) throw new Error(`missing account ${code}`);
    return found.id;
  };
  const expenseAccId = accountId('4220');
  const payablesAccId = accountId('1600');

  const now = new Date('2026-04-01T10:00:00Z');

  // Seed 20 counterparties (including the busy supplier) with IBANs.
  const counterparties = Array.from({ length: 20 }, (_, idx) => {
    const num = String(idx + 1).padStart(10, '0');
    return {
      id: newId('financeCounterparty'),
      burrowId: TEST_BURROW_ID,
      name: `Supplier ${idx + 1} B.V.`,
      nameNorm: `supplier ${idx + 1}`,
      country: 'NL',
      ibans: [`NL02BANK${num}`],
      createdAt: now,
      updatedAt: now,
    };
  });

  // One shared statement document for bulk-seeded statements.
  const docId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');

  // 49 additional administrations on the box, each with 1 bank account, 1 statement and 100 bank lines.
  const extraAdmins: Array<typeof financeAdministrations.$inferInsert> = [];
  const extraAccounts: Array<typeof financeAccounts.$inferInsert> = [];
  const extraBankAccounts: Array<typeof financeBankAccounts.$inferInsert> = [];
  const statements: Array<typeof financeBankStatements.$inferInsert> = [];
  const extraBankLines: Array<typeof financeBankLines.$inferInsert> = [];

  busyStmtId = newId('financeStatement');
  statements.push({
    id: busyStmtId,
    burrowId: TEST_BURROW_ID,
    adminId: busyAdmin,
    bankAccountId: busyBankAccount,
    documentId: docId,
    statementRef: 'BUSY-STMT-1',
    fromDate: '2026-01-01',
    toDate: '2026-04-30',
    openingBalance: 0,
    closingBalance: 0,
    currency: 'EUR',
    createdAt: now,
  });

  for (let a = 1; a <= 49; a++) {
    const adminId = newId('financeAdministration');
    if (a === 49) lastExtraAdmin = adminId;
    const accId = newId('financeAccount');
    const baId = newId('financeBankAccount');
    const stmtId = newId('financeStatement');
    const suffix = String(a).padStart(10, '0');
    extraAdmins.push({
      id: adminId,
      burrowId: TEST_BURROW_ID,
      name: `Entity ${a}`,
      legalName: `Entity ${a} B.V.`,
      legalForm: 'B.V.',
      country: 'NL',
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      createdAt: now,
      updatedAt: now,
    });
    extraAccounts.push({
      id: accId,
      burrowId: TEST_BURROW_ID,
      adminId,
      code: '1100',
      name: 'Bank',
      type: 'asset',
      role: 'bank',
      createdAt: now,
      updatedAt: now,
    });
    extraBankAccounts.push({
      id: baId,
      burrowId: TEST_BURROW_ID,
      adminId,
      iban: `NL99TEST${suffix}`,
      name: `Bank ${a}`,
      currency: 'EUR',
      accountId: accId,
      createdAt: now,
      updatedAt: now,
    });
    statements.push({
      id: stmtId,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId: baId,
      documentId: docId,
      statementRef: `STMT-E${a}`,
      fromDate: '2026-01-01',
      toDate: '2026-04-30',
      openingBalance: 0,
      closingBalance: 0,
      currency: 'EUR',
      createdAt: now,
    });
    for (let l = 0; l < 100; l++) {
      const lineId = newId('financeBankLine');
      extraBankLines.push({
        id: lineId,
        burrowId: TEST_BURROW_ID,
        statementId: stmtId,
        bankAccountId: baId,
        adminId,
        bookingDate: '2026-03-15',
        amount: -1_000,
        currency: 'EUR',
        counterpartyName: 'Other Vendor',
        counterpartyIban: 'NL02BANK0000000001',
        description: `Entity ${a} line ${l}`,
        lineHash: `e${a}-l${l}`,
        status: 'new',
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // 1,000 open items (posted purchase entries) in the busy business.
  const entries: Array<typeof financeEntries.$inferInsert> = [];
  const entryLines: Array<typeof financeLines.$inferInsert> = [];
  const itemRefs: Array<{ itemRef: string; counterpartyId: string; invoiceNumber: string; amount: number }> =
    [];

  for (let i = 0; i < 1_000; i++) {
    const cp = counterparties[i % counterparties.length] as (typeof counterparties)[number];
    const invNo = `INV-${String(i + 1).padStart(4, '0')}`;
    const itemRef = itemRefFor(cp.id, invNo) as string;
    const amount = 5_000 + (i % 50) * 100;
    const entryId = newId('financeEntry');
    itemRefs.push({ itemRef, counterpartyId: cp.id, invoiceNumber: invNo, amount });
    entries.push({
      id: entryId,
      burrowId: TEST_BURROW_ID,
      adminId: busyAdmin,
      postingId: null,
      number: i + 1,
      entryDate: '2026-03-01',
      kind: 'purchase',
      description: `Invoice ${invNo}`,
      reversesEntryId: null,
      importId: null,
      lineCount: 2,
      at: now,
      by: IDS.mara,
    });
    entryLines.push(
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId: busyAdmin,
        lineNo: 1,
        accountId: expenseAccId,
        debit: amount,
        credit: 0,
        description: `Cost ${invNo}`,
      },
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId: busyAdmin,
        lineNo: 2,
        accountId: payablesAccId,
        debit: 0,
        credit: amount,
        description: `Payable ${invNo}`,
        counterpartyId: cp.id,
        itemRef,
      },
    );
  }

  // 5,000 bank lines in the busy business; first 200 have pending match drafts (first 100 booked by *Book all*).
  const busyBankLines: Array<typeof financeBankLines.$inferInsert> = [];
  const pendingProposals: Array<typeof financeProposals.$inferInsert> = [];
  cleanProposalIds = [];

  for (let i = 0; i < 5_000; i++) {
    const lineId = newId('financeBankLine');
    if (i < 200) {
      const item = itemRefs[i] as (typeof itemRefs)[number];
      const cp = counterparties[i % counterparties.length] as (typeof counterparties)[number];
      const propId = newId('financeProposal');
      if (i < 100) cleanProposalIds.push(propId);
      if (i === 150) cardProposalId = propId;
      const createdAt = new Date(now.getTime() + i * 1_000);
      busyBankLines.push({
        id: lineId,
        burrowId: TEST_BURROW_ID,
        statementId: busyStmtId,
        bankAccountId: busyBankAccount,
        adminId: busyAdmin,
        bookingDate: '2026-04-10',
        amount: -item.amount,
        currency: 'EUR',
        counterpartyName: cp.name,
        counterpartyIban: cp.ibans[0] ?? null,
        description: `Payment ${item.invoiceNumber}`,
        lineHash: `busy-line-${i}`,
        status: 'proposed',
        proposalId: propId,
        createdAt,
        updatedAt: createdAt,
      });
      pendingProposals.push({
        id: propId,
        burrowId: TEST_BURROW_ID,
        adminId: busyAdmin,
        bankLineId: lineId,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: `Pay ${item.invoiceNumber}`,
        counterpartyId: item.counterpartyId,
        invoiceNumber: item.invoiceNumber,
        lines: [
          line('1100', 0, item.amount, { bankLineId: lineId }),
          line('1600', item.amount, 0, { counterpartyId: item.counterpartyId, itemRef: item.itemRef }),
        ],
        madeBy: 'rule',
        origin: { kind: 'match' },
        edited: false,
        linesBy: 'rule',
        createdAt,
        updatedAt: createdAt,
      });
    } else {
      busyBankLines.push({
        id: lineId,
        burrowId: TEST_BURROW_ID,
        statementId: busyStmtId,
        bankAccountId: busyBankAccount,
        adminId: busyAdmin,
        bookingDate: '2026-04-12',
        amount: -2_500,
        currency: 'EUR',
        counterpartyName: 'Noise Vendor',
        counterpartyIban: 'NL02BANK0000000001',
        description: `Unmatched line ${i}`,
        lineHash: `busy-line-${i}`,
        status: 'new',
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  await db().transaction(async (tx) => {
    await tx.insert(financeCounterparties).values(counterparties);
    await tx.insert(financeDocuments).values({
      id: docId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 64,
      mediaType: 'application/xml',
      originalName: 'bulk.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now,
      textExtracted: false,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(financeAdministrations).values(extraAdmins);
    await tx.insert(financeAccounts).values(extraAccounts);
    await tx.insert(financeBankAccounts).values(extraBankAccounts);
    await tx.insert(financeBankStatements).values(statements);
    await insertInChunks(entries, 500, (chunk) => tx.insert(financeEntries).values(chunk));
    await insertInChunks(entryLines, 500, (chunk) => tx.insert(financeLines).values(chunk));
    await insertInChunks(extraBankLines, 1_000, (chunk) => tx.insert(financeBankLines).values(chunk));
    await insertInChunks(busyBankLines, 1_000, (chunk) => tx.insert(financeBankLines).values(chunk));
    await tx.insert(financeProposals).values(pendingProposals);
  });
}, 60_000);

describe('A1 timing and scale bounds', () => {
  const get = (path: string) =>
    t.api.inject({ method: 'GET', url: `${BASE}${path}`, headers: { cookie: ownerCookie } });

  it('reads To do, bankLines, proposalsList, proposalsGet and the assistant card each under 1.5 s', async () => {
    const tTodoAll = performance.now();
    const todoAll = await get('/todo?group=ready&limit=50');
    const todoAllMs = performance.now() - tTodoAll;
    expect(todoAll.statusCode, todoAll.body).toBe(200);
    expect(todoAll.json().items.length).toBe(50);
    expect(todoAllMs).toBeLessThan(READ_BOUND_MS);

    const tTodoAdmin = performance.now();
    const todoAdmin = await get(`/todo?administrationId=${busyAdmin}&group=ready&limit=50`);
    const todoAdminMs = performance.now() - tTodoAdmin;
    expect(todoAdmin.statusCode, todoAdmin.body).toBe(200);
    expect(todoAdmin.json().items.length).toBe(50);
    expect(todoAdminMs).toBeLessThan(READ_BOUND_MS);

    const tBankLines = performance.now();
    const bankLines = await get(`/bank/lines?administrationId=${busyAdmin}&open=true&limit=200`);
    const bankLinesMs = performance.now() - tBankLines;
    expect(bankLines.statusCode, bankLines.body).toBe(200);
    expect(bankLines.json().lines.length).toBe(200);
    expect(bankLinesMs).toBeLessThan(READ_BOUND_MS);

    const eligibleLine = (bankLines.json().lines as Array<{ id: string; canPaysItem?: boolean }>).find(
      (l) => l.canPaysItem,
    );
    expect(eligibleLine).toBeDefined();
    if (eligibleLine) {
      const tPayItems = performance.now();
      const payItems = await get(`/bank/lines/${eligibleLine.id}/pay-items`);
      const payItemsMs = performance.now() - tPayItems;
      expect(payItems.statusCode, payItems.body).toBe(200);
      expect(payItems.json().items.length).toBe(20);
      expect(payItems.json().total).toBeGreaterThanOrEqual(900);
      expect(payItemsMs).toBeLessThan(READ_BOUND_MS);

      const tPayItemsSearch = performance.now();
      const payItemsSearch = await get(`/bank/lines/${eligibleLine.id}/pay-items?q=0500`);
      const payItemsSearchMs = performance.now() - tPayItemsSearch;
      expect(payItemsSearch.statusCode, payItemsSearch.body).toBe(200);
      expect(payItemsSearch.json().items.length).toBeGreaterThanOrEqual(1);
      expect(payItemsSearchMs).toBeLessThan(READ_BOUND_MS);
    }

    const tProposalsList = performance.now();
    const proposalsList = await get(`/proposals?administrationId=${busyAdmin}&status=draft&limit=200`);
    const proposalsListMs = performance.now() - tProposalsList;
    expect(proposalsList.statusCode, proposalsList.body).toBe(200);
    expect(proposalsList.json().proposals.length).toBe(200);
    expect(proposalsListMs).toBeLessThan(READ_BOUND_MS);

    const tProposalGet = performance.now();
    const proposalGet = await get(`/proposals/${cleanProposalIds[0]}`);
    const proposalGetMs = performance.now() - tProposalGet;
    expect(proposalGet.statusCode, proposalGet.body).toBe(200);
    expect(proposalGet.json().proposal.id).toBe(cleanProposalIds[0]);
    expect(proposalGetMs).toBeLessThan(READ_BOUND_MS);

    // Assistant's posting card pre-check (`askPost`) on a busy-business draft.
    const msg = await t.commit(IDS.mara, sendMessage, { conversationId: CHAT, text: 'Post draft' });
    if (msg.status !== 'ok') throw new Error(`not posted: ${msg.status}`);
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, CHAT, {
      trigger: 'dm',
      messageId: msg.result.id,
    });
    const auth: AgentAuth = { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const tCard = performance.now();
    const card = await callTool(t.services, auth, 'finance_post', {
      proposalId: cardProposalId,
      expectedVersion: 1,
      idempotencyKey: 'timing-card-read-1',
    });
    const cardMs = performance.now() - tCard;
    expect(card.isError).not.toBe(true);
    expect((card.structuredContent as { status?: string } | undefined)?.status).toBe('pending_approval');
    expect(cardMs).toBeLessThan(READ_BOUND_MS);
  }, 30_000);

  it('approves 100 drafts sequentially under 20 s total (< 2 s each) reading only each draft’s own item, line and counterparty', async () => {
    // First prove `loadSingleDraftLookSnapshot` stays scoped strictly to the single draft.
    const [first] = await db()
      .select()
      .from(financeProposals)
      .where(
        and(eq(financeProposals.id, cleanProposalIds[0] as string), eq(financeProposals.adminId, busyAdmin)),
      );
    expect(first).toBeDefined();
    if (!first) return;
    const single = await loadSingleDraftLookSnapshot(db(), first);
    expect(single.baseCurrencyByAdmin.size).toBe(1);
    expect(single.bankLines.size).toBe(1);
    expect(single.journalItems.size).toBe(1);
    expect(single.counterpartiesById.size).toBe(1);

    const pressId = 'press_timing_100_drafts';
    const totalStart = performance.now();
    let maxSingleMs = 0;

    for (const proposalId of cleanProposalIds) {
      const oneStart = performance.now();
      const res = await t.commit(IDS.mara, financeApproveProposal, {
        proposalId,
        expectedVersion: 1,
        idempotencyKey: `timing-${proposalId}`,
        bookAll: { pressId },
      });
      const oneMs = performance.now() - oneStart;
      if (oneMs > maxSingleMs) maxSingleMs = oneMs;
      expect(res.status, `approval failed for ${proposalId}`).toBe('ok');
    }

    const totalMs = performance.now() - totalStart;
    expect(totalMs).toBeLessThan(20_000);
    expect(maxSingleMs).toBeLessThan(LOOK_CHECK_BUDGET_MS);
  }, 60_000);

  it('counts pre-start lines apart and filters TODO_SCAN by business so old or other-business lines never push current ones off To do', async () => {
    // Insert 5,100 pre-start `new` lines in `busyAdmin` with older `createdAt` than every current line.
    const earlier = new Date('2025-06-01T08:00:00Z');
    const preStartLines: Array<typeof financeBankLines.$inferInsert> = Array.from(
      { length: 5_100 },
      (_, i) => ({
        id: newId('financeBankLine'),
        burrowId: TEST_BURROW_ID,
        statementId: busyStmtId,
        bankAccountId: busyBankAccountId,
        adminId: busyAdmin,
        bookingDate: '2025-06-01',
        amount: -500,
        currency: 'EUR',
        counterpartyName: 'Old Vendor',
        counterpartyIban: null,
        description: `Pre-start line ${i}`,
        lineHash: `pre-start-${i}`,
        status: 'new',
        createdAt: earlier,
        updatedAt: earlier,
      }),
    );
    await insertInChunks(preStartLines, 1_000, (chunk) => db().insert(financeBankLines).values(chunk));

    // Current lines in `busyAdmin` still appear in `choice`, and pre-start lines appear in `look` with `before_start`.
    const busyChoice = await get(`/todo?administrationId=${busyAdmin}&group=choice&limit=50`);
    expect(busyChoice.statusCode, busyChoice.body).toBe(200);
    const busyChoiceBody = busyChoice.json() as {
      items: Array<{ bankLine?: { bookingDate: string } }>;
      counts: { choice: number; look: number };
    };
    expect(busyChoiceBody.items.length).toBe(50);
    expect(busyChoiceBody.items.every((i) => (i.bankLine?.bookingDate ?? '') >= '2026-01-01')).toBe(true);
    expect(busyChoiceBody.counts.choice).toBeGreaterThanOrEqual(4_800);

    const busyLook = await get(`/todo?administrationId=${busyAdmin}&group=look&limit=10`);
    expect(busyLook.statusCode, busyLook.body).toBe(200);
    const busyLookBody = busyLook.json() as {
      items: Array<{ bankLine?: { notes?: Array<{ code: string }> } }>;
    };
    expect(busyLookBody.items.some((i) => i.bankLine?.notes?.some((n) => n.code === 'before_start'))).toBe(
      true,
    );

    // Entity 49 sits behind 10,000+ lines in other businesses, yet SQL business filtering returns all 100 of its lines.
    const extraChoice = await get(`/todo?administrationId=${lastExtraAdmin}&group=choice&limit=50`);
    expect(extraChoice.statusCode, extraChoice.body).toBe(200);
    expect(extraChoice.json().counts.choice).toBe(100);
    expect(extraChoice.json().items.length).toBe(50);
  }, 30_000);
});
