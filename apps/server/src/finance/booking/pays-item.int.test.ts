/**
 * Integration tests for release A1 step 2 (*Pays an invoice*, session minor 37):
 * - eligibility on To do and `finance.bankLines` (`canPaysItem`: new lines, unedited `fallback`, pre-A1 v1 owner
 *   2-line bank+suspense placeholder, unedited `answer`, and exclusions for own account, foreign currency, before
 *   start, closed month, open question, edited/non-replaceable drafts);
 * - picker read (`GET /bank/lines/:bankLineId/pay-items`): credit notes waiting for refund, receipts, reservations
 *   subtracted, greyed fully-reserved items naming the draft, ranking, search, pre-tap warnings & ready notes;
 * - tap (`POST /bank/lines/:bankLineId/pay-item`): origin `pays_item`, `madeBy: 'person'`, `linesBy: 'rule'`, line
 *   `proposed`, supersedes fallback or unedited answer in the same command, payment <= open goes to *Book all* (with
 *   `unseen_account` note preserved), overpayment puts excess on suspense in `look`;
 * - stale refusals: tap refuses when a draft appeared after picker loaded, Make a booking refuses with `expectedDraft:
 *   null` when a draft appeared, stale tap refuses after another device's answer replaced the fallback it saw, and
 *   stale tap refuses when the item's open amount or dossier changed;
 * - moving only the date of a *Pays an invoice* draft never makes it hand work (`linesBy` stays `'rule'`, `isHandWork`
 *   stays false);
 * - session minor 36 omits `canPaysItem`, `readyNotes` and minor-37 `lookReasons` while keeping placement accurate.
 *
 * Needs Postgres: open items, reservations, drafts, write-lock stale checks and protocol-minor views all run against
 * real journal rows and the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type FinanceBankPayItems, type FinanceProposal, newId, type ProposalLine } from '@whombat/core';
import { itemRefFor } from '@whombat/core/finance';
import { FINANCE_PAYS_ITEM_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeEntries,
  financeLines,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeApproveProposal, financeBankPayItem, financeUpdateProposal } from '../commands/booking';
import { financeTodo } from '../todo';
import { isHandWork } from './drafts';
import { withProblems } from './proposals';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let adminId = '';
let bankAccountId = '';
let savingsAccountId = '';
let statementId = '';
let accExpenseId = '';
let accRevenueId = '';
let accPayablesId = '';
let accReceivablesId = '';
let suspenseCode = '';
let cpAcmeId = '';
let cpBetaId = '';

const ACME_IBAN = 'NL02BANK0101010101';
const BETA_IBAN = 'NL03BANK0202020202';
const OWN_MAIN_IBAN = 'NL91ABNA0417164300';
const OWN_SAVINGS_IBAN = 'NL55INGB0001234567';
const UNKNOWN_IBAN = 'NL04BANK0999888777';

const db = () => t.services.db;

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

let entrySeq = 10_000;
let lineSeq = 100;

function pLine(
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

async function seedOpenItem(opts: {
  counterpartyId: string;
  invoiceNumber: string;
  side: 'payable' | 'receivable';
  /** Signed in the item's direction: positive for normal invoice, negative for credit note waiting for refund. */
  open: number;
  entryDate?: string;
}): Promise<string> {
  const ref = itemRefFor(opts.counterpartyId, opts.invoiceNumber) as string;
  const entryId = newId('financeEntry');
  const now = new Date();
  const abs = Math.abs(opts.open);
  const isPayable = opts.side === 'payable';
  const itemCredit = (isPayable && opts.open > 0) || (!isPayable && opts.open < 0);
  entrySeq += 100;
  const entryNo = entrySeq;
  await db().transaction(async (tx) => {
    await tx.insert(financeEntries).values({
      id: entryId,
      burrowId: TEST_BURROW_ID,
      adminId,
      postingId: null,
      number: entryNo,
      entryDate: opts.entryDate ?? '2026-03-01',
      kind: isPayable ? 'purchase' : 'sale',
      description: `Invoice ${opts.invoiceNumber}`,
      reversesEntryId: null,
      importId: null,
      lineCount: 2,
      at: now,
      by: IDS.mara,
    });
    await tx.insert(financeLines).values([
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId,
        lineNo: 1,
        accountId: isPayable ? accExpenseId : accRevenueId,
        debit: itemCredit ? abs : 0,
        credit: itemCredit ? 0 : abs,
        description: `Base ${opts.invoiceNumber}`,
      },
      {
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId,
        lineNo: 2,
        accountId: isPayable ? accPayablesId : accReceivablesId,
        debit: itemCredit ? 0 : abs,
        credit: itemCredit ? abs : 0,
        description: `Item ${opts.invoiceNumber}`,
        counterpartyId: opts.counterpartyId,
        itemRef: ref,
      },
    ]);
  });
  return ref;
}

async function seedBankLine(opts: {
  amount: number;
  bookingDate?: string;
  currency?: string;
  counterpartyName?: string | null;
  counterpartyIban?: string | null;
  description?: string;
  status?: 'new' | 'proposed' | 'booked' | 'ignored';
  proposalId?: string | null;
}): Promise<string> {
  const id = newId('financeBankLine');
  const now = new Date();
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate: opts.bookingDate ?? '2026-04-10',
      amount: opts.amount,
      currency: opts.currency ?? 'EUR',
      counterpartyName: opts.counterpartyName === undefined ? 'Acme B.V.' : opts.counterpartyName,
      counterpartyIban: opts.counterpartyIban === undefined ? UNKNOWN_IBAN : opts.counterpartyIban,
      description: opts.description ?? `Bank line ${++lineSeq}`,
      lineHash: `pays-item-line-${++lineSeq}`,
      status: opts.status ?? 'new',
      proposalId: opts.proposalId ?? null,
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);

  const created = await call('POST', '/administrations', {
    name: 'PaysCo',
    legalName: 'PaysCo Example B.V.',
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
    startDate: '2026-02-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(created.statusCode, created.body).toBe(201);
  adminId = created.json().administration.id as string;

  const accountsRes = await call('GET', `/administrations/${adminId}/accounts`);
  const accounts = accountsRes.json().accounts as Array<{
    id: string;
    code: string;
    type: string;
    role: string | null;
  }>;
  function must<T>(value: T | undefined, label: string): T {
    if (value === undefined) throw new Error(`missing ${label}`);
    return value;
  }
  accExpenseId = must(
    accounts.find((a) => a.type === 'expense' && !a.role),
    'expense',
  ).id;
  accRevenueId = must(
    accounts.find((a) => a.type === 'revenue' && !a.role),
    'revenue',
  ).id;
  accPayablesId = must(
    accounts.find((a) => a.role === 'payables'),
    'payables',
  ).id;
  accReceivablesId = must(
    accounts.find((a) => a.role === 'receivables'),
    'receivables',
  ).id;
  suspenseCode = must(
    accounts.find((a) => a.role === 'suspense'),
    'suspense',
  ).code;

  const mainBank = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    name: 'Main Bank',
    iban: OWN_MAIN_IBAN,
    currency: 'EUR',
    accountCode: '1100',
  });
  expect(mainBank.statusCode, mainBank.body).toBe(200);
  bankAccountId = mainBank.json().bankAccount.id as string;

  const savingsAcc = await call('PUT', `/administrations/${adminId}/accounts`, {
    expectedVersion: created.json().administration.version,
    accounts: [{ code: '1110', name: 'Savings', type: 'asset', role: 'bank' }],
  });
  expect(savingsAcc.statusCode, savingsAcc.body).toBe(200);

  const savBank = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    name: 'Savings Bank',
    iban: OWN_SAVINGS_IBAN,
    currency: 'EUR',
    accountCode: '1110',
  });
  expect(savBank.statusCode, savBank.body).toBe(200);
  savingsAccountId = savBank.json().bankAccount.id as string;
  expect(savingsAccountId).toBeTruthy();

  const docId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const now = new Date();
  await db()
    .insert(financeDocuments)
    .values({
      id: docId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 64,
      mediaType: 'application/xml',
      originalName: 'stmt.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now,
      textExtracted: false,
      createdAt: now,
      updatedAt: now,
    });
  statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId: docId,
    statementRef: 'STMT-PAYS-1',
    fromDate: '2026-01-01',
    toDate: '2026-04-30',
    openingBalance: 0,
    closingBalance: 0,
    currency: 'EUR',
    createdAt: now,
  });

  // Close February 2026 so closed-month eligibility can be verified.
  const closedFeb = await call('POST', `/administrations/${adminId}/periods/2026-02/close`, {
    reason: 'Closed month for test',
  });
  expect(closedFeb.statusCode, closedFeb.body).toBe(200);

  cpAcmeId = newId('financeCounterparty');
  cpBetaId = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values([
      {
        id: cpAcmeId,
        burrowId: TEST_BURROW_ID,
        name: 'Acme B.V.',
        nameNorm: 'acme b.v.',
        country: 'NL',
        ibans: [ACME_IBAN],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: cpBetaId,
        burrowId: TEST_BURROW_ID,
        name: 'Beta Studio B.V.',
        nameNorm: 'beta studio b.v.',
        country: 'NL',
        ibans: [BETA_IBAN],
        createdAt: now,
        updatedAt: now,
      },
    ]);
});

describe('Pays an invoice (A1 step 2)', () => {
  it('computes canPaysItem accurately for new, fallback, pre-A1 fallback, unedited answer and every exclusion', async () => {
    const newLine = await seedBankLine({ amount: -10_000 });
    const ownLine = await seedBankLine({ amount: -10_000, counterpartyIban: OWN_SAVINGS_IBAN });
    const foreignLine = await seedBankLine({ amount: -10_000, currency: 'USD' });
    const preStartLine = await seedBankLine({ amount: -10_000, bookingDate: '2026-01-15' });
    const closedLine = await seedBankLine({ amount: -10_000, bookingDate: '2026-02-15' });
    const questionLine = await seedBankLine({ amount: -10_000 });
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: questionLine,
        reason: 'paid_by_other',
        status: 'open',
        createdAt: new Date(),
      });

    // Unedited A1 fallback draft
    const fallbackLine = await seedBankLine({ amount: -10_000, status: 'proposed' });
    const fallbackDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: fallbackDraftId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: fallbackLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'Fallback',
        lines: [
          pLine('1100', 0, 10_000, { bankLineId: fallbackLine }),
          pLine(suspenseCode, 10_000, 0, { bankLineId: fallbackLine, placeholder: true }),
        ],
        madeBy: 'person',
        origin: { kind: 'fallback' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: fallbackDraftId })
      .where(eq(financeBankLines.id, fallbackLine));

    // Pre-A1 v1 owner 2-line bank+suspense placeholder
    const preA1Line = await seedBankLine({ amount: -10_000, status: 'proposed' });
    const preA1DraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: preA1DraftId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: preA1Line,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'Pre-A1 fallback',
        lines: [
          pLine('1100', 0, 10_000, { bankLineId: preA1Line }),
          pLine(suspenseCode, 10_000, 0, { bankLineId: preA1Line, placeholder: true }),
        ],
        madeBy: 'person',
        origin: null,
        edited: false,
        linesBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: preA1DraftId })
      .where(eq(financeBankLines.id, preA1Line));

    // Unedited answer-origin draft (C1 stored directly)
    const answerLine = await seedBankLine({ amount: -10_000, status: 'proposed' });
    const answerDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: answerDraftId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: answerLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'For my accountant',
        lines: [
          pLine('1100', 0, 10_000, { bankLineId: answerLine }),
          pLine(suspenseCode, 10_000, 0, { bankLineId: answerLine }),
        ],
        madeBy: 'person',
        origin: { kind: 'answer', answer: 'for_accountant' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: answerDraftId })
      .where(eq(financeBankLines.id, answerLine));

    // Edited answer draft (excluded)
    const editedAnswerLine = await seedBankLine({ amount: -10_000, status: 'proposed' });
    const editedAnswerId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: editedAnswerId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: editedAnswerLine,
        kind: 'bank',
        status: 'draft',
        version: 2,
        entryDate: '2026-04-10',
        description: 'Edited answer',
        lines: [
          pLine('1100', 0, 10_000, { bankLineId: editedAnswerLine }),
          pLine(suspenseCode, 10_000, 0, { bankLineId: editedAnswerLine }),
        ],
        madeBy: 'person',
        origin: { kind: 'answer', answer: 'for_accountant' },
        edited: true,
        linesBy: 'person',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: editedAnswerId })
      .where(eq(financeBankLines.id, editedAnswerLine));

    const res = await call('GET', `/bank/lines?administrationId=${adminId}&open=true&limit=200`);
    expect(res.statusCode, res.body).toBe(200);
    const byId = new Map(
      (res.json().lines as Array<{ id: string; canPaysItem?: boolean }>).map((l) => [l.id, l.canPaysItem]),
    );
    expect(byId.get(newLine)).toBe(true);
    expect(byId.get(fallbackLine)).toBe(true);
    expect(byId.get(preA1Line)).toBe(true);
    expect(byId.get(answerLine)).toBe(true);

    expect(byId.get(ownLine)).toBe(false);
    expect(byId.get(foreignLine)).toBe(false);
    expect(byId.get(preStartLine)).toBe(false);
    expect(byId.get(closedLine)).toBe(false);
    expect(byId.get(questionLine)).toBe(false);
    expect(byId.get(editedAnswerLine)).toBe(false);

    // Picker read also refuses an own-account line.
    const ownPick = await call('GET', `/bank/lines/${ownLine}/pay-items`);
    expect(ownPick.statusCode).toBe(409);
  });

  it('lists open items including credit notes waiting for refund, applies reservations, and shows pre-tap warnings and ready notes', async () => {
    const invAcme = await seedOpenItem({
      counterpartyId: cpAcmeId,
      invoiceNumber: 'ACME-2026-100',
      side: 'payable',
      open: 12_500,
    });
    const invBetaSameAmt = await seedOpenItem({
      counterpartyId: cpBetaId,
      invoiceNumber: 'BETA-2026-100',
      side: 'payable',
      open: 12_500,
    });
    const creditNoteRefund = await seedOpenItem({
      counterpartyId: cpBetaId,
      invoiceNumber: 'CN-REFUND-55',
      side: 'receivable',
      open: -12_500,
    });
    const takenInv = await seedOpenItem({
      counterpartyId: cpAcmeId,
      invoiceNumber: 'TAKEN-2026-01',
      side: 'payable',
      open: 12_500,
    });

    // Another pending draft takes `takenInv` in full.
    const otherLine = await seedBankLine({ amount: -12_500, status: 'proposed' });
    const otherDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: otherDraftId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: otherLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-03-12',
        description: 'Takes TAKEN-2026-01',
        lines: [
          pLine('1100', 0, 12_500, { bankLineId: otherLine }),
          pLine('1600', 12_500, 0, { counterpartyId: cpAcmeId, itemRef: takenInv }),
        ],
        madeBy: 'rule',
        origin: { kind: 'match' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date('2026-03-12T10:00:00Z'),
        updatedAt: new Date('2026-03-12T10:00:00Z'),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: otherDraftId })
      .where(eq(financeBankLines.id, otherLine));

    // Line with unknown collector name and no IBAN -> same_amount_other_item + unseen_account on exact items.
    const payLine = await seedBankLine({
      amount: -12_500,
      counterpartyName: 'Mollie Payments',
      counterpartyIban: null,
      description: 'Card checkout',
    });
    const pickRes = await call('GET', `/bank/lines/${payLine}/pay-items`);
    expect(pickRes.statusCode, pickRes.body).toBe(200);
    const body = pickRes.json() as FinanceBankPayItems;
    expect(body.currentDraft).toBeNull();

    const acmeChoice = body.items.find((i) => i.itemRef === invAcme);
    expect(acmeChoice).toBeDefined();
    expect(acmeChoice?.applied).toBe(12_500);
    expect(acmeChoice?.open).toBe(12_500);
    expect(acmeChoice?.readyNotes).toEqual([{ code: 'unseen_account', side: 'payable', direction: 'to' }]);
    expect(acmeChoice?.lookReasons.map((r) => r.code)).toContain('same_amount_other_item');
    expect(acmeChoice?.lookReasons.map((r) => r.code)).not.toContain('other_counterparty_name');

    // Sales credit note waiting for refund is included for money-out line!
    const cnChoice = body.items.find((i) => i.itemRef === creditNoteRefund);
    expect(cnChoice).toBeDefined();
    expect(cnChoice?.side).toBe('receivable');
    expect(cnChoice?.applied).toBe(-12_500);

    // Fully reserved item is greyed, naming the draft.
    const takenChoice = body.items.find((i) => i.itemRef === takenInv);
    expect(takenChoice?.open).toBe(0);
    expect(takenChoice?.takenByDraft).toEqual({ proposalId: otherDraftId, entryDate: '2026-03-12' });

    // Search narrows cleanly.
    const searchRes = await call('GET', `/bank/lines/${payLine}/pay-items?q=BETA2026100`);
    expect(searchRes.statusCode).toBe(200);
    expect((searchRes.json() as FinanceBankPayItems).items.map((i) => i.itemRef)).toEqual([invBetaSameAmt]);
  });

  it('taps to draft with origin pays_item (superseding fallback/answer), goes to Book all with unseen_account, keeps overpayment in look, and date edit never becomes hand work', async () => {
    const uniqueInv = await seedOpenItem({
      counterpartyId: cpAcmeId,
      invoiceNumber: 'ACME-UNIQ-777',
      side: 'payable',
      open: 33_300,
    });
    const overInv = await seedOpenItem({
      counterpartyId: cpAcmeId,
      invoiceNumber: 'ACME-OVER-888',
      side: 'payable',
      open: 20_000,
    });

    // 1. Tap replacing an unedited fallback draft, using unknown collector name + unseen IBAN -> ready + Book all!
    const line1 = await seedBankLine({
      amount: -33_300,
      counterpartyName: 'Adyen Collector',
      counterpartyIban: null,
      description: 'Settlement',
      status: 'proposed',
    });
    const fallbackId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: fallbackId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: line1,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'Fallback',
        lines: [
          pLine('1100', 0, 33_300, { bankLineId: line1 }),
          pLine(suspenseCode, 33_300, 0, { bankLineId: line1, placeholder: true }),
        ],
        madeBy: 'person',
        origin: { kind: 'fallback' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db().update(financeBankLines).set({ proposalId: fallbackId }).where(eq(financeBankLines.id, line1));

    const pick1 = (await call('GET', `/bank/lines/${line1}/pay-items`)).json() as FinanceBankPayItems;
    expect(pick1.currentDraft).toEqual({ id: fallbackId, version: 1 });
    const choice1 = pick1.items.find((i) => i.itemRef === uniqueInv);
    expect(choice1).toBeDefined();
    if (!choice1) return;
    expect(choice1.lookReasons).toEqual([]);
    expect(choice1.readyNotes).toEqual([{ code: 'unseen_account', side: 'payable', direction: 'to' }]);

    const tap1 = await call('POST', `/bank/lines/${line1}/pay-item`, {
      itemRef: choice1.itemRef,
      side: choice1.side,
      dossierId: choice1.dossierId,
      applied: choice1.applied,
      open: choice1.open,
      replacesDraft: pick1.currentDraft,
    });
    expect(tap1.statusCode, tap1.body).toBe(200);
    const { line: afterLine1, proposal: draft1 } = tap1.json() as {
      line: { status: string; proposalId: string; canPaysItem?: boolean };
      proposal: FinanceProposal;
    };
    expect(afterLine1.status).toBe('proposed');
    expect(afterLine1.proposalId).toBe(draft1.id);
    expect(afterLine1.canPaysItem).toBe(false);
    expect(draft1.origin).toEqual({ kind: 'pays_item' });
    expect(draft1.madeBy).toBe('person');
    expect(draft1.lookReasons).toEqual([]);
    expect(draft1.readyNotes).toEqual([{ code: 'unseen_account', side: 'payable', direction: 'to' }]);

    // Fallback was superseded in the same transaction.
    const [oldFallback] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, fallbackId));
    expect(oldFallback?.status).toBe('superseded');

    // Stored `linesBy` is `'rule'`. Moving ONLY the date never makes it hand work!
    const [stored1] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft1.id));
    expect(stored1?.linesBy).toBe('rule');
    if (!stored1) return;
    expect(isHandWork(stored1)).toBe(false);

    const movedDate = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draft1.id,
      expectedVersion: draft1.version,
      entryDate: '2026-04-12',
    });
    expect(movedDate.status).toBe('ok');
    const [afterDate] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft1.id));
    expect(afterDate?.edited).toBe(true);
    expect(afterDate?.linesBy).toBe('rule');
    if (!afterDate) return;
    expect(isHandWork(afterDate)).toBe(false);

    // Still goes straight through *Book all* despite `unseen_account` readyNote!
    const todo37 = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: adminId, limit: 100 },
      FINANCE_PAYS_ITEM_MINOR,
    );
    const todoItem1 = todo37.items.find((i) => i.proposal?.id === draft1.id);
    expect(todoItem1?.group).toBe('ready');
    expect(todoItem1?.proposal?.readyNotes).toEqual([
      { code: 'unseen_account', side: 'payable', direction: 'to' },
    ]);

    // Session minor 36 omits `canPaysItem` and `readyNotes`.
    const todo36 = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: adminId, limit: 100 },
      FINANCE_PAYS_ITEM_MINOR - 1,
    );
    const todoItem1Minor36 = todo36.items.find((i) => i.proposal?.id === draft1.id);
    expect(todoItem1Minor36?.group).toBe('ready');
    expect(todoItem1Minor36?.proposal?.readyNotes).toBeUndefined();
    expect(todoItem1Minor36?.bankLine?.canPaysItem).toBeUndefined();

    const booked = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draft1.id,
      expectedVersion: afterDate.version,
      idempotencyKey: 'pays-item-book-all-1',
      bookAll: { pressId: 'press_pays_item_1' },
    });
    expect(booked.status).toBe('ok');

    // 2. Overpayment puts excess on suspense placeholder, places in `look` with `overpayment_suspense`, and minor 36 omits the minor-37 look reason while keeping placement in `look`.
    const overLine = await seedBankLine({
      amount: -25_000,
      counterpartyName: 'Acme B.V.',
      counterpartyIban: ACME_IBAN,
      description: 'Overpaid',
    });
    const overPick = (await call('GET', `/bank/lines/${overLine}/pay-items`)).json() as FinanceBankPayItems;
    const overChoice = overPick.items.find((i) => i.itemRef === overInv);
    expect(overChoice).toBeDefined();
    if (!overChoice) return;
    expect(overChoice.applied).toBe(20_000);
    expect(overChoice.overpayment).toBe(5_000);
    expect(overChoice.lookReasons.map((r) => r.code)).toContain('overpayment_suspense');

    const overTap = await call('POST', `/bank/lines/${overLine}/pay-item`, {
      itemRef: overChoice.itemRef,
      side: overChoice.side,
      dossierId: overChoice.dossierId,
      applied: overChoice.applied,
      open: overChoice.open,
      replacesDraft: null,
    });
    expect(overTap.statusCode, overTap.body).toBe(200);
    const overDraft = overTap.json().proposal as FinanceProposal;
    expect(overDraft.problems).toContain('choose_account');
    expect(overDraft.lookReasons?.map((r) => r.code)).toContain('overpayment_suspense');

    const [overRow] = await db().select().from(financeProposals).where(eq(financeProposals.id, overDraft.id));
    expect(overRow).toBeDefined();
    if (!overRow) return;
    const [minor36View] = await withProblems(db(), [overRow], FINANCE_PAYS_ITEM_MINOR - 1);
    expect(minor36View?.lookReasons?.map((r) => r.code)).not.toContain('overpayment_suspense');

    // 3. Tap replacing an unedited answer-origin draft succeeds and supersedes the answer draft.
    const ansInv = await seedOpenItem({
      counterpartyId: cpAcmeId,
      invoiceNumber: 'ACME-ANS-999',
      side: 'payable',
      open: 14_400,
    });
    const ansLine = await seedBankLine({
      amount: -14_400,
      counterpartyIban: ACME_IBAN,
      status: 'proposed',
    });
    const ansDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: ansDraftId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: ansLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'For my accountant',
        lines: [
          pLine('1100', 0, 14_400, { bankLineId: ansLine }),
          pLine(suspenseCode, 14_400, 0, { bankLineId: ansLine }),
        ],
        madeBy: 'person',
        origin: { kind: 'answer', answer: 'for_accountant' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: ansDraftId })
      .where(eq(financeBankLines.id, ansLine));

    const ansPick = (await call('GET', `/bank/lines/${ansLine}/pay-items`)).json() as FinanceBankPayItems;
    expect(ansPick.currentDraft).toEqual({ id: ansDraftId, version: 1 });
    const ansChoice = ansPick.items.find((i) => i.itemRef === ansInv);
    expect(ansChoice).toBeDefined();
    if (!ansChoice) return;
    const ansTap = await call('POST', `/bank/lines/${ansLine}/pay-item`, {
      itemRef: ansChoice.itemRef,
      side: ansChoice.side,
      dossierId: ansChoice.dossierId,
      applied: ansChoice.applied,
      open: ansChoice.open,
      replacesDraft: ansPick.currentDraft,
    });
    expect(ansTap.statusCode, ansTap.body).toBe(200);
    const [oldAns] = await db().select().from(financeProposals).where(eq(financeProposals.id, ansDraftId));
    expect(oldAns?.status).toBe('superseded');
  });

  it('refuses stale taps and Make a booking when a draft appeared, when an answer replaced a fallback, or when what is open changed', async () => {
    const staleInv = await seedOpenItem({
      counterpartyId: cpAcmeId,
      invoiceNumber: 'ACME-STALE-555',
      side: 'payable',
      open: 18_800,
    });

    // Case 1: picker loaded with no draft, then a draft appeared -> tap refuses `stale`; Make a booking with `expectedDraft: null` also refuses `stale`.
    const raceLine = await seedBankLine({ amount: -18_800, counterpartyIban: ACME_IBAN });
    const pickBefore = (await call('GET', `/bank/lines/${raceLine}/pay-items`)).json() as FinanceBankPayItems;
    expect(pickBefore.currentDraft).toBeNull();
    const choice = pickBefore.items.find((i) => i.itemRef === staleInv);
    expect(choice).toBeDefined();
    if (!choice) return;

    // Another device creates a draft on the line.
    const arrivedId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: arrivedId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: raceLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'Arrived meanwhile',
        lines: [
          pLine('1100', 0, 18_800, { bankLineId: raceLine }),
          pLine(suspenseCode, 18_800, 0, { bankLineId: raceLine, placeholder: true }),
        ],
        madeBy: 'person',
        origin: { kind: 'fallback' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: arrivedId })
      .where(eq(financeBankLines.id, raceLine));

    const staleTap = await call('POST', `/bank/lines/${raceLine}/pay-item`, {
      itemRef: choice.itemRef,
      side: choice.side,
      dossierId: choice.dossierId,
      applied: choice.applied,
      open: choice.open,
      replacesDraft: null,
    });
    expect(staleTap.statusCode).toBe(409);
    expect(staleTap.json().error?.details?.code).toBe('stale');

    const stalePropose = await call('POST', `/bank/lines/${raceLine}/act`, {
      action: 'propose',
      expectedDraft: null,
    });
    expect(stalePropose.statusCode).toBe(409);
    expect(stalePropose.json().error?.details?.code).toBe('stale');

    // Case 2: stale tap saw a fallback (id=arrivedId, version=1), then another device's answer replaced it with a NEW draft (also version 1!) -> tap refuses `stale` because id changed!
    const answerReplacementId = newId('financeProposal');
    await db()
      .update(financeProposals)
      .set({ status: 'superseded', version: 2 })
      .where(eq(financeProposals.id, arrivedId));
    await db()
      .insert(financeProposals)
      .values({
        id: answerReplacementId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: raceLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'Other device answer',
        lines: [
          pLine('1100', 0, 18_800, { bankLineId: raceLine }),
          pLine(suspenseCode, 18_800, 0, { bankLineId: raceLine }),
        ],
        madeBy: 'person',
        origin: { kind: 'answer', answer: 'for_accountant' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: answerReplacementId })
      .where(eq(financeBankLines.id, raceLine));

    const staleAfterAnswer = await call('POST', `/bank/lines/${raceLine}/pay-item`, {
      itemRef: choice.itemRef,
      side: choice.side,
      dossierId: choice.dossierId,
      applied: choice.applied,
      open: choice.open,
      replacesDraft: { id: arrivedId, version: 1 },
    });
    expect(staleAfterAnswer.statusCode).toBe(409);
    expect(staleAfterAnswer.json().error?.details?.code).toBe('stale');

    // Case 3: another draft reserved part of the open item after the picker loaded -> tap refuses `stale`, never silently making a different split.
    const splitLine = await seedBankLine({ amount: -18_800, counterpartyIban: ACME_IBAN });
    const splitPick = (await call('GET', `/bank/lines/${splitLine}/pay-items`)).json() as FinanceBankPayItems;
    const splitChoice = splitPick.items.find((i) => i.itemRef === staleInv);
    expect(splitChoice).toBeDefined();
    if (!splitChoice) return;
    expect(splitChoice.open).toBe(18_800);

    const partialBl = await seedBankLine({ amount: -5_000, status: 'proposed' });
    const partialDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: partialDraftId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: partialBl,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-05',
        description: 'Partial reservation',
        lines: [
          pLine('1100', 0, 5_000, { bankLineId: partialBl }),
          pLine('1600', 5_000, 0, { counterpartyId: cpAcmeId, itemRef: staleInv }),
        ],
        madeBy: 'person',
        origin: { kind: 'pays_item' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date('2026-04-05T08:00:00Z'),
        updatedAt: new Date('2026-04-05T08:00:00Z'),
      });
    await db()
      .update(financeBankLines)
      .set({ proposalId: partialDraftId })
      .where(eq(financeBankLines.id, partialBl));

    const staleSplit = await call('POST', `/bank/lines/${splitLine}/pay-item`, {
      itemRef: splitChoice.itemRef,
      side: splitChoice.side,
      dossierId: splitChoice.dossierId,
      applied: splitChoice.applied,
      open: splitChoice.open,
      replacesDraft: null,
    });
    expect(staleSplit.statusCode).toBe(409);
    expect(staleSplit.json().error?.details?.code).toBe('stale');

    // Also verify financeBankPayItem refuses an agent actor with `owner_only`.
    await expect(
      t.commit(IDS.dusty, financeBankPayItem, {
        bankLineId: splitLine,
        itemRef: splitChoice.itemRef,
        side: splitChoice.side,
        dossierId: splitChoice.dossierId,
        applied: splitChoice.applied,
        open: splitChoice.open,
        replacesDraft: null,
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
  });
});
