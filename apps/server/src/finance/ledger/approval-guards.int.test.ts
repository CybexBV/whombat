/**
 * Approval's two new open-item checks and Postgres reservations in matching (docs/architecture/finance.md):
 * - any bank-line draft whose item isn't in the journal for that business and side is refused (`draft_outdated`,
 *   `item_not_in_books`), including through the assistant's payment card pre-check, and posts once the invoice is booked;
 * - any bank-line draft except `manual` hand work whose item no longer has anything open in the payment's direction
 *   (e.g. an edited match draft after a credit note larger than open) is refused (`draft_outdated`, `item_not_open`),
 *   while `manual` hand work stays exempt (money back on an open item);
 * - pending drafts (credit notes and payments alike) reserve per business, side and item in matching, including the
 *   other-business search, and never flip sign.
 * Needs Postgres: drafts, postings, open items and assistant cards are rows checked in the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { itemRefFor } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { sendMessage } from '../../commands/messages';
import {
  approvals,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor, sessionFor } from '../../test/tokens';
import { matchStoredBankLines } from '../booking/bank-lines';
import { financeCreateProposal } from '../commands/booking';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let trading = '';
let holdingBank = '';
let tradingBank = '';
let acme = '';

const db = () => t.services.db;
const now = () => new Date();

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const approve = (id: string, expectedVersion = 1) =>
  call('POST', `/proposals/${id}/approve`, {
    expectedVersion,
    idempotencyKey: `approve-${id}-v${expectedVersion}`,
  });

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

async function seedBankLine(
  admin: 'holding' | 'trading',
  input: { amount: number; bookingDate: string; description: string },
): Promise<string> {
  const adminId = admin === 'holding' ? holding : trading;
  const bankAccountId = admin === 'holding' ? holdingBank : tradingBank;
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: 'afschrift.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId,
    statementRef: statementId,
    fromDate: input.bookingDate,
    toDate: input.bookingDate,
    openingBalance: 0,
    closingBalance: input.amount,
    currency: 'EUR',
    createdAt: now(),
  });
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate: input.bookingDate,
      amount: input.amount,
      currency: 'EUR',
      counterpartyName: null,
      counterpartyIban: null,
      description: input.description,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function postInvoice(
  adminId: string,
  invoiceNumber: string,
  amount: number,
  side: 'payable' | 'receivable' = 'payable',
): Promise<string> {
  const ref = itemRefFor(acme, invoiceNumber) as string;
  const lines =
    side === 'payable'
      ? [line('4220', amount, 0), line('1600', 0, amount, { counterpartyId: acme, itemRef: ref })]
      : [line('1300', amount, 0, { counterpartyId: acme, itemRef: ref }), line('8000', 0, amount)];
  const res = await call('POST', '/proposals', {
    administrationId: adminId,
    kind: side === 'payable' ? 'purchase' : 'sales',
    entryDate: '2027-04-01',
    description: `Invoice ${invoiceNumber}`,
    counterpartyId: acme,
    invoiceNumber,
    lines,
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  const id = res.json().proposal.id as string;
  expect((await approve(id, 1)).statusCode).toBe(200);
  return ref;
}

/** An owner's own DM turn auth for testing the assistant's pre-check. */
async function ownersTurn(): Promise<AgentAuth> {
  const sent = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Post this payment please',
  });
  if (sent.status !== 'ok') throw new Error(`dm failed: ${sent.status}`);
  const { dispatchId } = await agentTokenFor(t.services, TEST_BURROW_ID, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: sent.result.id,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: TEST_BURROW_ID };
}

async function callAssistant(auth: AgentAuth, tool: string, args: Record<string, unknown>) {
  const res = await callTool(t.services, auth, tool, args);
  return {
    isError: res.isError === true,
    // biome-ignore lint/suspicious/noExplicitAny: a tool's structured answer, checked by the test
    body: (res.structuredContent ?? {}) as any,
  };
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const makeAdmin = async (name: string, legalName: string, vatId: string) => {
    const res = await call('POST', '/administrations', {
      name,
      legalName,
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().administration.id as string;
  };
  holding = await makeAdmin('Holding', 'Voorbeeld Holding B.V.', 'NL000099998B57');
  trading = await makeAdmin('Trading', 'Example Trading B.V.', 'NL000099981B01');
  const b1 = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    iban: 'NL91ABNA0417164300',
    name: 'Holding bank',
    accountCode: '1100',
  });
  holdingBank = b1.json().bankAccount.id;
  const b2 = await call('PUT', `/administrations/${trading}/bank-accounts`, {
    iban: 'NL02RABO0123456789',
    name: 'Trading bank',
    accountCode: '1100',
  });
  tradingBank = b2.json().bankAccount.id;
  acme = newId('financeCounterparty');
  await db().insert(financeCounterparties).values({
    id: acme,
    burrowId: TEST_BURROW_ID,
    name: 'Acme Supplies B.V.',
    nameNorm: 'acme supplies',
    country: 'NL',
    createdAt: now(),
    updatedAt: now(),
  });
});

describe('approval open-item checks', () => {
  it('refuses an edited match draft after a credit note larger than what is open flips the item', async () => {
    const ref = await postInvoice(holding, 'CN-FLIP-1', 10_000);
    const blId = await seedBankLine('holding', {
      amount: -10_000,
      bookingDate: '2027-04-05',
      description: 'Factuur CN-FLIP-1',
    });
    await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [blId] });
    const [matched] = await db().select().from(financeProposals).where(eq(financeProposals.bankLineId, blId));
    if (!matched) throw new Error('no matched draft');
    expect(matched.origin).toEqual({ kind: 'match' });

    // Owner edits the match draft's lines (becomes hand work, NOT manual hand work).
    const edited = await call('PATCH', `/proposals/${matched.id}`, {
      expectedVersion: matched.version,
      lines: [
        line('1100', 0, 10_000, { bankLineId: blId }),
        line('1600', 8_000, 0, { counterpartyId: acme, itemRef: ref }),
        line('4220', 2_000, 0),
      ],
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const editedVersion = edited.json().proposal.version as number;

    // A credit note larger than open (€150 against €100) flips open to -€50.
    const cn = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'credit_note',
      entryDate: '2027-04-06',
      description: 'Large credit note',
      counterpartyId: acme,
      invoiceNumber: 'CN-FLIP-1',
      lines: [line('1600', 15_000, 0, { counterpartyId: acme, itemRef: ref }), line('4220', 0, 15_000)],
    });
    expect(cn.statusCode, cn.body).toBeLessThan(300);
    expect((await approve(cn.json().proposal.id, 1)).statusCode).toBe(200);

    // Approving the edited match draft would push the negative item further away from zero -> refused!
    const refused = await approve(matched.id, editedVersion);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'draft_outdated', reason: 'item_not_open' });
  });

  it('exempts only owner manual hand work from the direction check (money back on an open item)', async () => {
    const ref = await postInvoice(holding, 'MB-1', 10_000);
    // Assistant creates manual draft crediting payables on an already-open payable (moves away from zero) -> refused!
    const blAsst = await seedBankLine('holding', {
      amount: 2_000,
      bookingDate: '2027-04-07',
      description: 'Money back asst',
    });
    const asstRes = await t.services.pipeline.commit(
      financeCreateProposal,
      {
        administrationId: holding,
        kind: 'bank',
        entryDate: '2027-04-07',
        description: 'Money back',
        counterpartyId: acme,
        invoiceNumber: 'MB-1',
        dossierId: null,
        bankLineId: blAsst,
        lines: [
          line('1100', 2_000, 0, { bankLineId: blAsst }),
          line('1600', 0, 2_000, { counterpartyId: acme, itemRef: ref }),
        ],
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara } },
    );
    expect(asstRes.status).toBe('ok');
    if (asstRes.status !== 'ok') throw new Error('expected ok');
    const refusedAsst = await approve(asstRes.result.id, 1);
    expect(refusedAsst.statusCode, refusedAsst.body).toBe(409);
    expect(refusedAsst.json().error.details).toMatchObject({
      code: 'draft_outdated',
      reason: 'item_not_open',
    });

    // Owner creates manual hand work draft for money back on the same open item -> allowed!
    const blOwn = await seedBankLine('holding', {
      amount: 2_000,
      bookingDate: '2027-04-08',
      description: 'Money back owner',
    });
    const own = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'bank',
      entryDate: '2027-04-08',
      description: 'Money back',
      counterpartyId: acme,
      invoiceNumber: 'MB-1',
      bankLineId: blOwn,
      lines: [
        line('1100', 2_000, 0, { bankLineId: blOwn }),
        line('1600', 0, 2_000, { counterpartyId: acme, itemRef: ref }),
      ],
    });
    expect(own.statusCode, own.body).toBeLessThan(300);
    const posted = await approve(own.json().proposal.id, 1);
    expect(posted.statusCode, posted.body).toBe(200);
  });

  it('refuses a pending deposit draft naming an unbooked item (and via assistant card), then posts once the invoice is booked', async () => {
    const ref = itemRefFor(acme, 'DEPOSIT-1') as string;
    const blId = await seedBankLine('holding', {
      amount: -5_000,
      bookingDate: '2027-04-10',
      description: 'Deposit DEPOSIT-1',
    });
    const draftRes = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'bank',
      entryDate: '2027-04-10',
      description: 'Deposit',
      counterpartyId: acme,
      invoiceNumber: 'DEPOSIT-1',
      bankLineId: blId,
      lines: [
        line('1100', 0, 5_000, { bankLineId: blId }),
        line('1600', 5_000, 0, { counterpartyId: acme, itemRef: ref }),
      ],
    });
    expect(draftRes.statusCode, draftRes.body).toBeLessThan(300);
    const draftId = draftRes.json().proposal.id as string;

    // 1. Direct approval is refused with draft_outdated (item_not_in_books), even for owner manual hand work.
    const refused = await approve(draftId, 1);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'draft_outdated',
      reason: 'item_not_in_books',
    });

    // 2. Assistant's payment card pre-check (`askPost` -> `checkDraftFits`) refuses before opening a card.
    const token = await ownersTurn();
    const cardsBefore = (await db().select({ id: approvals.id }).from(approvals)).length;
    const asked = await callAssistant(token, 'finance_post', { proposalId: draftId, expectedVersion: 1 });
    expect(asked.isError).toBe(true);
    expect(asked.body.error.details).toMatchObject({
      code: 'draft_outdated',
      reason: 'item_not_in_books',
    });
    expect(asked.body.error.message).toContain('in the books yet');
    expect((await db().select({ id: approvals.id }).from(approvals)).length).toBe(cardsBefore);

    // 3. Booking the invoice on the OTHER side (receivables) still refuses the payable draft!
    await postInvoice(holding, 'DEPOSIT-1', 5_000, 'receivable');
    const wrongSide = await approve(draftId, 1);
    expect(wrongSide.statusCode, wrongSide.body).toBe(409);
    expect(wrongSide.json().error.details).toMatchObject({
      code: 'draft_outdated',
      reason: 'item_not_in_books',
    });

    // 4. Once the purchase invoice is booked on payables, the same deposit draft posts cleanly!
    await postInvoice(holding, 'DEPOSIT-1', 5_000, 'payable');
    const posted = await approve(draftId, 1);
    expect(posted.statusCode, posted.body).toBe(200);
  });
});

describe('reservations in matching across own business and other-business search', () => {
  it('counts a pending credit-note dossier draft in own business and prevents another business from asking paid_by_other', async () => {
    const ref = await postInvoice(holding, 'RES-MATCH-1', 6_000);
    // A pending credit note draft in Holding reserves the entire €60 (even if larger than open, never flips!).
    const cnDraft = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'credit_note',
      entryDate: '2027-04-12',
      description: 'Credit note draft',
      counterpartyId: acme,
      invoiceNumber: 'RES-MATCH-1',
      lines: [line('1600', 8_000, 0, { counterpartyId: acme, itemRef: ref }), line('4220', 0, 8_000)],
    });
    expect(cnDraft.statusCode, cnDraft.body).toBeLessThan(300);

    // A bank line in Holding naming RES-MATCH-1 (or even a refund in the opposite direction!) drafts nothing.
    const ownPay = await seedBankLine('holding', {
      amount: -6_000,
      bookingDate: '2027-04-13',
      description: 'Factuur RES-MATCH-1',
    });
    const ownRefund = await seedBankLine('holding', {
      amount: 2_000,
      bookingDate: '2027-04-13',
      description: 'Terugbetaling RES-MATCH-1',
    });
    // A bank line in Trading naming Holding's RES-MATCH-1 asks no paid_by_other because Holding's pending draft took it.
    const otherPay = await seedBankLine('trading', {
      amount: -6_000,
      bookingDate: '2027-04-13',
      description: 'Factuur RES-MATCH-1',
    });

    await matchStoredBankLines(t.services, {
      burrowId: TEST_BURROW_ID,
      bankLineIds: [ownPay, ownRefund, otherPay],
    });

    for (const id of [ownPay, ownRefund]) {
      const drafts = await db().select().from(financeProposals).where(eq(financeProposals.bankLineId, id));
      expect(drafts).toEqual([]);
    }
    const questions = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.bankLineId, otherPay));
    expect(questions).toEqual([]);
  });
});
