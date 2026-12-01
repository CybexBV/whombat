/**
 * A booking's one link to a bank statement (docs/architecture/finance.md): the proposal's bank line. A line naming any
 * other bank line loses it when the draft is saved, and a draft that still names one, or whose bank line no longer waits
 * on it, isn't posted. Only a booking of an invoice teaches a counterparty's default account, never a bank booking
 * labelled as a purchase. Bank lines a restart left before matching are matched at the start. Needs Postgres: drafts,
 * statement lines and the trail are rows, and approving reads the bank line under lock.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeLines,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { matchStrandedBankLines } from './bank-lines';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let bankAccount = '';
let acme = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const db = () => t.services.db;
const now = () => new Date();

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

/** One statement with one line, as an import stores it. */
async function seedBankLine(amount: number, description: string, currency = 'EUR'): Promise<string> {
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
    adminId: holding,
    bankAccountId: bankAccount,
    documentId,
    statementRef: statementId,
    fromDate: '2027-03-03',
    toDate: '2027-03-03',
    openingBalance: 0,
    closingBalance: amount,
    currency,
    createdAt: now(),
  });
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId: bankAccount,
      adminId: holding,
      bookingDate: '2027-03-03',
      amount,
      currency,
      counterpartyName: null,
      counterpartyIban: null,
      description,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

const lineOf = async (id: string) =>
  (await db().select().from(financeBankLines).where(eq(financeBankLines.id, id)))[0];

async function draft(body: Record<string, unknown>) {
  const res = await call('POST', '/proposals', {
    administrationId: holding,
    kind: 'memorial',
    entryDate: '2027-03-03',
    description: 'Test',
    ...body,
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json().proposal as { id: string; version: number; lines: ProposalLine[] };
}

const approve = (id: string, expectedVersion: number) =>
  call('POST', `/proposals/${id}/approve`, { expectedVersion, idempotencyKey: `approve-${id}` });

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = (
    await call('POST', '/administrations', {
      name: 'Holding',
      legalName: 'Voorbeeld Holding B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: '12345678',
      vatId: 'NL000099998B57',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    })
  ).json().administration.id;
  const bank = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    iban: 'NL91ABNA0417164300',
    name: 'Zakelijke rekening',
    accountCode: '1100',
  });
  expect(bank.statusCode, bank.body).toBe(200);
  bankAccount = bank.json().bankAccount.id;
  acme = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: acme,
      burrowId: TEST_BURROW_ID,
      name: 'Acme Supplies B.V.',
      nameNorm: 'acme supplies',
      country: 'NL',
      defaultAccountCode: { [holding]: '4220' },
      createdAt: now(),
      updatedAt: now(),
    });
});

describe('a booking’s one link to a statement', () => {
  it('takes a bank line off a line of a draft that books no bank line', async () => {
    const elsewhere = await seedBankLine(-1500, 'Kantoorartikelen');
    const saved = await draft({
      lines: [line('4220', 1500, 0), line('1100', 0, 1500, { bankLineId: elsewhere })],
    });
    expect(saved.lines.map((l) => l.bankLineId)).toEqual([null, null]);
    const posted = await approve(saved.id, saved.version);
    expect(posted.statusCode, posted.body).toBe(200);
    expect(await lineOf(elsewhere)).toMatchObject({ status: 'new', proposalId: null });
    const trail = await db()
      .select({ bankLineId: financeLines.bankLineId })
      .from(financeLines)
      .where(eq(financeLines.entryId, posted.json().entry.id));
    expect(trail.every((l) => l.bankLineId === null)).toBe(true);
  });

  it('refuses a draft that names another bank line than its own, and one its bank line no longer waits on', async () => {
    const own = await seedBankLine(-2500, 'Drukwerk');
    const other = await seedBankLine(-2500, 'Drukwerk nogmaals');
    const asked = await call('POST', `/bank/lines/${own}/act`, { action: 'propose' });
    expect(asked.statusCode, asked.body).toBe(200);
    const proposal = asked.json().proposal as { id: string; version: number };
    const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposal.id));
    // A line naming another statement line, as a draft stored before saving cleared it would have.
    const named = (row?.lines ?? []).map((l, i) => (i === 0 ? { ...l, bankLineId: other } : l));
    await db().update(financeProposals).set({ lines: named }).where(eq(financeProposals.id, proposal.id));
    const mismatch = await approve(proposal.id, proposal.version);
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json().error.details).toMatchObject({ code: 'bank_line_mismatch' });

    // Its own lines back, but the statement line waits on another draft now.
    await db()
      .update(financeProposals)
      .set({ lines: row?.lines ?? [] })
      .where(eq(financeProposals.id, proposal.id));
    await db()
      .update(financeBankLines)
      .set({ proposalId: newId('financeProposal') })
      .where(eq(financeBankLines.id, own));
    const outdated = await approve(proposal.id, proposal.version);
    expect(outdated.statusCode, outdated.body).toBe(409);
    expect(outdated.json().error.details).toMatchObject({ code: 'draft_outdated' });
    expect(await lineOf(own)).toMatchObject({ status: 'proposed' });
    expect(await lineOf(other)).toMatchObject({ status: 'new' });
  });
});

describe('a bank line in another currency', () => {
  it('is proposed only at the rate the owner gives', async () => {
    const dollars = await seedBankLine(10000, 'Dollar transfer', 'USD');
    const act = (body: object) => call('POST', `/bank/lines/${dollars}/act`, body);
    const without = await act({ action: 'propose' });
    expect(without.statusCode, without.body).toBe(409);
    expect(without.json().error.details).toMatchObject({ missing: ['fx_rate'] });
    expect((await act({ action: 'propose', fxRate: '0' })).statusCode).toBe(400);
    const made = await act({ action: 'propose', fxRate: '0.9' });
    expect(made.statusCode, made.body).toBe(200);
    const onBank = (made.json().proposal.lines as ProposalLine[]).find((l) => l.accountCode === '1100');
    expect(onBank).toMatchObject({
      debit: 9000,
      sourceCurrency: 'USD',
      sourceAmount: 10000,
      fxRate: '0.9',
      fxSource: 'manual',
      bankLineId: dollars,
    });
  });
});

describe('what teaches a counterparty’s default account', () => {
  it('never a bank booking labelled as a purchase', async () => {
    const paid = await seedBankLine(-4840, 'Acme Supplies');
    const saved = await draft({
      kind: 'purchase',
      bankLineId: paid,
      counterpartyId: acme,
      lines: [line('4500', 4840, 0), line('1100', 0, 4840)],
    });
    expect((await approve(saved.id, saved.version)).statusCode).toBe(200);
    const [party] = await db().select().from(financeCounterparties).where(eq(financeCounterparties.id, acme));
    expect(party?.defaultAccountCode).toEqual({ [holding]: '4220' });
  });
});

describe('bank lines a restart left unmatched', () => {
  /** A line as a chunk stores it, before its hand-off ran: untouched since it was stored. */
  const stored = async (amount: number, description: string) => {
    const id = await seedBankLine(amount, description);
    const row = await lineOf(id);
    await db().update(financeBankLines).set({ updatedAt: row?.createdAt }).where(eq(financeBankLines.id, id));
    return id;
  };

  it('matches them at the start, and leaves a line matching looked at alone', async () => {
    const costs = await stored(-990, 'Kosten betaalverkeer maart');
    const unsure = await stored(-4321, 'Overboeking');
    expect(await matchStrandedBankLines(t.services, TEST_BURROW_ID)).toBeGreaterThanOrEqual(2);
    await t.services.background.settle();
    expect(await lineOf(costs)).toMatchObject({ status: 'proposed' });
    // Nothing sure about it: it waits for the owner, and the next catch-up doesn't take it again.
    const waiting = await lineOf(unsure);
    expect(waiting?.status).toBe('new');
    expect(waiting?.updatedAt.getTime()).toBeGreaterThan(waiting?.createdAt.getTime() ?? 0);
    expect(await matchStrandedBankLines(t.services, TEST_BURROW_ID)).toBe(0);
  });
});
