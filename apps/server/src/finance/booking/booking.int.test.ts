/**
 * Finance's bookings (docs/architecture/finance.md): a ready dossier gets one draft from its counterparty's account,
 * or the suspense account with its VAT to review; a stored bank line is matched with the open item it pays, the
 * bank's costs go to the costs account, and an invoice another administration paid is asked about; the owner makes,
 * changes, rejects and approves proposals, and approving books the dossier and the bank line; every entry leads to its
 * documents, dossier, bank line, proposal and approval; a closed month refuses a posting. A bank line's draft books
 * the statement line as it is, a reversal stays reversed, and open items keep each side's own invoice. Events say ids,
 * counts and versions only, and only the owner gets in. Needs Postgres: drafts, postings, open items and questions are rows,
 * written through the commit pipeline, and the journal holds itself to its rules with triggers.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { and, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../../channels/testing';
import { sendMessage } from '../../commands/messages';
import {
  events,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor, sessionFor } from '../../test/tokens';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import { matchStoredBankLines, matchStrandedBankLines } from './bank-lines';
import { draftReadyDossiers, draftStrandedDossiers, listenForReadyDossiers } from './dossiers';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let memberCookie = '';
let adminCookie = '';

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const ADMINISTRATION = {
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
};

/** Holding (A) keeps the invoices; Trading (B) has a bank account that pays one of A's by mistake. */
let holding = '';
let trading = '';
let holdingBank = '';
let tradingBank = '';
let acme = '';
let customer = '';

const db = () => t.services.db;
const now = () => new Date();

async function seedDocument(name: string): Promise<string> {
  const id = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: name,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

function invoice(over: Partial<InvoiceFields>): InvoiceFields {
  const empty = emptyInvoiceFields();
  return { ...empty, documentType: 'invoice', currency: 'EUR', ...over };
}

/** A dossier the documents part made ready, with its PDF. */
async function seedDossier(
  kind: 'purchase_invoice' | 'sales_invoice',
  counterpartyId: string,
  fields: InvoiceFields,
): Promise<{ dossierId: string; documentId: string }> {
  const documentId = await seedDocument('factuur.pdf');
  const dossierId = newId('financeDossier');
  await db().insert(financeDossiers).values({
    id: dossierId,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    kind,
    status: 'ready',
    fields,
    counterpartyId,
    createdAt: now(),
    updatedAt: now(),
  });
  await db().insert(financeDossierDocuments).values({
    burrowId: TEST_BURROW_ID,
    dossierId,
    documentId,
    role: 'pdf',
    createdAt: now(),
  });
  return { dossierId, documentId };
}

/** One statement with one line, as an import stores it. */
async function seedBankLine(
  admin: 'holding' | 'trading',
  line: {
    amount: number;
    bookingDate: string;
    description: string;
    counterpartyName?: string;
    currency?: string;
  },
): Promise<{ bankLineId: string; documentId: string }> {
  const currency = line.currency ?? 'EUR';
  const adminId = admin === 'holding' ? holding : trading;
  const bankAccountId = admin === 'holding' ? holdingBank : tradingBank;
  const documentId = await seedDocument('afschrift.xml');
  const statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId,
    statementRef: statementId,
    fromDate: line.bookingDate,
    toDate: line.bookingDate,
    openingBalance: 0,
    closingBalance: line.amount,
    currency,
    createdAt: now(),
  });
  const bankLineId = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id: bankLineId,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate: line.bookingDate,
      amount: line.amount,
      currency,
      counterpartyName: line.counterpartyName ?? null,
      counterpartyIban: null,
      description: line.description,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return { bankLineId, documentId };
}

async function proposalsOf(where: { dossierId?: string; bankLineId?: string }) {
  return db()
    .select()
    .from(financeProposals)
    .where(
      where.dossierId
        ? eq(financeProposals.dossierId, where.dossierId)
        : eq(financeProposals.bankLineId, where.bankLineId as string),
    );
}

const approve = (proposalId: string, expectedVersion = 1) =>
  call('POST', `/proposals/${proposalId}/approve`, {
    expectedVersion,
    idempotencyKey: `approve-${proposalId}`,
  });

/** Lines as `[account, debit, credit]`, sorted: the facts a booking is about. */
const brief = (lines: readonly Pick<ProposalLine, 'accountCode' | 'debit' | 'credit'>[]) =>
  lines.map((l) => [l.accountCode, l.debit, l.credit]).sort((a, b) => String(a).localeCompare(String(b)));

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

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const member = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const admin = await addTestMember(t, 'Ada', 'work', IDS.mara);
  await t.services.sql`update principals set member_role = 'admin' where id = ${admin}`;
  memberCookie = (await sessionFor(t.services, member)).cookie;
  adminCookie = (await sessionFor(t.services, admin)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = (await call('POST', '/administrations', ADMINISTRATION)).json().administration.id;
  trading = (
    await call('POST', '/administrations', {
      ...ADMINISTRATION,
      name: 'Trading',
      legalName: 'Example Trading B.V.',
    })
  ).json().administration.id;
  const bankOf = async (adminId: string, iban: string) => {
    const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      iban,
      name: 'Zakelijke rekening',
      accountCode: '1100',
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().bankAccount.id as string;
  };
  holdingBank = await bankOf(holding, 'NL91ABNA0417164300');
  tradingBank = await bankOf(trading, 'NL02RABO0123456789');
  acme = newId('financeCounterparty');
  customer = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values([
      {
        id: acme,
        burrowId: TEST_BURROW_ID,
        name: 'Acme Supplies B.V.',
        nameNorm: 'acme supplies',
        // Saved as Dutch: the evidence its invoices' Dutch VAT is booked on when they don't say themselves.
        country: 'NL',
        defaultAccountCode: { [holding]: '4220' },
        createdAt: now(),
        updatedAt: now(),
      },
      {
        id: customer,
        burrowId: TEST_BURROW_ID,
        name: 'Example Trading B.V.',
        nameNorm: 'example trading',
        createdAt: now(),
        updatedAt: now(),
      },
    ]);
});

describe('drafts from ready dossiers', () => {
  let first: { dossierId: string; documentId: string };
  let proposalId = '';
  const ref = () => itemRefFor(acme, '2027-001') as string;

  it('drafts a ready dossier once, on its counterparty’s account with that account’s VAT', async () => {
    first = await seedDossier(
      'purchase_invoice',
      acme,
      invoice({
        invoiceNumber: '2027-001',
        issueDate: '2027-02-10',
        dueDate: '2027-03-12',
        supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
        totalNet: 10000,
        totalVat: 2100,
        totalGross: 12100,
        vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
      }),
    );
    const event = { burrowId: TEST_BURROW_ID, dossierIds: [first.dossierId] };
    expect(await draftReadyDossiers(t.services, event)).toEqual({ drafts: 1 });
    // The same hand-off again (a retry, a second listener run) drafts nothing new.
    expect(await draftReadyDossiers(t.services, event)).toEqual({ drafts: 0 });
    const drafts = await proposalsOf({ dossierId: first.dossierId });
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    if (!draft) throw new Error('no draft');
    proposalId = draft.id;
    expect(draft).toMatchObject({ status: 'draft', madeBy: 'rule', kind: 'purchase', adminId: holding });
    expect(brief(draft.lines)).toEqual([
      ['1520', 2100, 0],
      ['1600', 0, 12100],
      ['4220', 10000, 0],
    ]);
    expect(draft.lines.find((l) => l.accountCode === '4220')).toMatchObject({
      vatCode: 'nl_high',
      documentId: first.documentId,
    });
    expect(draft.lines.find((l) => l.accountCode === '1600')?.itemRef).toBe(ref());
    const [dossier] = await db()
      .select()
      .from(financeDossiers)
      .where(eq(financeDossiers.id, first.dossierId));
    expect(dossier).toMatchObject({ status: 'proposed', version: 2 });
    const shown = await call('GET', `/proposals/${proposalId}`);
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json().proposal).toMatchObject({ id: proposalId, problems: [] });
  });

  it('approving books the dossier, and the entry leads to its documents, dossier and approval', async () => {
    const posted = await approve(proposalId);
    expect(posted.statusCode, posted.body).toBe(200);
    const entryId = posted.json().entry.id as string;
    const [dossier] = await db()
      .select()
      .from(financeDossiers)
      .where(eq(financeDossiers.id, first.dossierId));
    expect(dossier?.status).toBe('booked');
    const detail = await call('GET', `/entries/${entryId}`);
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().trail).toMatchObject({
      proposal: { id: proposalId, status: 'posted' },
      dossierId: first.dossierId,
      documentIds: [first.documentId],
      bankLineIds: [],
      approval: { by: IDS.mara, version: 1 },
    });
    const list = await call('GET', `/entries?administrationId=${holding}`);
    expect(list.json().entries.map((e: { id: string }) => e.id)).toContain(entryId);
  });

  it('puts a dossier without a known account on the suspense account, its VAT to review', async () => {
    const sale = await seedDossier(
      'sales_invoice',
      customer,
      invoice({
        invoiceNumber: 'V-2027-010',
        issueDate: '2027-02-12',
        buyer: { ...emptyInvoiceFields().buyer, name: 'Example Trading B.V.' },
        totalNet: 20000,
        totalVat: 4200,
        totalGross: 24200,
        vat: [{ vatCode: null, rate: '21', base: 20000, vat: 4200 }],
      }),
    );
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [sale.dossierId] });
    const [draft] = await proposalsOf({ dossierId: sale.dossierId });
    if (!draft) throw new Error('no draft');
    expect(draft.lines.find((l) => l.accountCode === '1990')).toMatchObject({
      credit: 20000,
      vatCode: 'review',
      placeholder: true,
    });
    // Whombat's guess of the account holds the draft back, even once its VAT is chosen.
    const refused = await approve(draft.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'proposal_problems',
      problems: ['choose_account', 'vat_review'],
    });
    const vatOnly = draft.lines.map((l) =>
      l.vatCode === 'review' ? { ...l, vatCode: 'nl_high' as const } : l,
    );
    const halfway = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: 1, lines: vatOnly });
    expect(halfway.json().proposal).toMatchObject({ version: 2, problems: ['choose_account'] });
    expect((await approve(draft.id, 2)).json().error.details.problems).toEqual(['choose_account']);

    // The owner chooses the turnover account: the draft can be posted, and the customer remembers the choice.
    const lines = draft.lines.map((l) =>
      l.accountCode === '1990' ? { ...l, accountCode: '8000', vatCode: 'nl_high' as const } : l,
    );
    const stale = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: 9, lines });
    expect(stale.json().error.details).toMatchObject({
      code: 'stale',
      current: { id: draft.id, version: 2 },
    });
    const changed = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: 2, lines });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json().proposal).toMatchObject({ version: 3, problems: [] });
    expect((await approve(draft.id, 3)).statusCode).toBe(200);
    const [party] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, customer));
    expect(party?.defaultAccountCode).toEqual({ [holding]: '8000' });
    expect(party?.defaultVatCode).toEqual({ [holding]: 'nl_high' });
  });

  it('gives a rejected draft’s dossier back, and keeps the owner’s own draft from a rule', async () => {
    const next = await seedDossier(
      'purchase_invoice',
      acme,
      invoice({
        invoiceNumber: '2027-002',
        issueDate: '2027-02-15',
        totalNet: 1000,
        totalVat: 210,
        totalGross: 1210,
        vat: [{ vatCode: null, rate: '21', base: 1000, vat: 210 }],
      }),
    );
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [next.dossierId] });
    const [draft] = await proposalsOf({ dossierId: next.dossierId });
    if (!draft) throw new Error('no draft');
    const rejected = await call('POST', `/proposals/${draft.id}/reject`, {
      expectedVersion: 1,
      reason: 'Not ours',
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
    // The owner's reason stays on the proposal to read.
    expect(rejected.json().proposal).toMatchObject({ status: 'rejected', rejectReason: 'Not ours' });
    expect((await call('GET', `/proposals/${draft.id}`)).json().proposal.rejectReason).toBe('Not ours');
    const [dossier] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, next.dossierId));
    expect(dossier?.status).toBe('ready');

    const own = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2027-02-15',
      description: 'Booked by hand',
      counterpartyId: acme,
      invoiceNumber: '2027-002',
      dossierId: next.dossierId,
      lines: [line('4200', 1210, 0), line('1600', 0, 1210, { itemRef: itemRefFor(acme, '2027-002') })],
    });
    expect(own.statusCode, own.body).toBeLessThan(300);
    expect(own.json().proposal).toMatchObject({ madeBy: 'person', status: 'draft' });
    // The dossier stays ready while the owner's draft waits; a rule run leaves it alone.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [next.dossierId] });
    const live = (await proposalsOf({ dossierId: next.dossierId })).filter((p) => p.status === 'draft');
    expect(live.map((p) => p.madeBy)).toEqual(['person']);
    const listed = await call('GET', `/proposals?dossierId=${next.dossierId}`);
    expect(
      listed
        .json()
        .proposals.map((p: { status: string }) => p.status)
        .sort(),
    ).toEqual(['draft', 'rejected']);
  });
});

describe('drafts from bank lines', () => {
  const ref = () => itemRefFor(acme, '2027-001') as string;
  let partial: { bankLineId: string; documentId: string };

  it('books a part payment against the invoice it names, and leaves the rest open', async () => {
    partial = await seedBankLine('holding', {
      amount: -5000,
      bookingDate: '2027-02-20',
      description: 'Factuur 2027-001 deel',
    });
    const event = { burrowId: TEST_BURROW_ID, bankLineIds: [partial.bankLineId] };
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 1, questions: 0 });
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 0, questions: 0 });
    const drafts = await proposalsOf({ bankLineId: partial.bankLineId });
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    if (!draft) throw new Error('no draft');
    expect(draft).toMatchObject({ kind: 'bank', madeBy: 'rule' });
    expect(brief(draft.lines)).toEqual([
      ['1100', 0, 5000],
      ['1600', 5000, 0],
    ]);
    expect(draft.lines.find((l) => l.accountCode === '1600')?.itemRef).toBe(ref());
    const [proposed] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, partial.bankLineId));
    expect(proposed).toMatchObject({ status: 'proposed', proposalId: draft.id });

    const posted = await approve(draft.id);
    expect(posted.statusCode, posted.body).toBe(200);
    const [booked] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, partial.bankLineId));
    expect(booked?.status).toBe('booked');
    const open = await call(
      'GET',
      `/reports/open-items?administrationId=${holding}&side=payable&at=2027-12-31`,
    );
    expect(open.statusCode, open.body).toBe(200);
    expect(open.json().items.find((i: { itemRef: string }) => i.itemRef === ref())).toMatchObject({
      original: 12100,
      open: 7100,
      invoiceNumber: '2027-001',
      counterpartyName: 'Acme Supplies B.V.',
      dueDate: '2027-03-12',
    });
    // The payment's entry leads to its bank line and the statement it came in.
    const trail = (await call('GET', `/entries/${posted.json().entry.id}`)).json().trail;
    expect(trail).toMatchObject({ bankLineIds: [partial.bankLineId], documentIds: [partial.documentId] });
  });

  it('books the bank’s own costs on the costs account', async () => {
    const costs = await seedBankLine('holding', {
      amount: -1250,
      bookingDate: '2027-02-28',
      description: 'Kosten betaalverkeer februari',
    });
    await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [costs.bankLineId] });
    const [draft] = await proposalsOf({ bankLineId: costs.bankLineId });
    if (!draft) throw new Error('no draft');
    expect(brief(draft.lines)).toEqual([
      ['1100', 0, 1250],
      ['4900', 1250, 0],
    ]);
    expect(draft.lines.find((l) => l.accountCode === '4900')?.vatCode).toBe('nl_exempt');
  });

  it('leaves the invoice where it was booked when another administration pays it, and asks once', async () => {
    const paid = await seedBankLine('trading', {
      amount: -7100,
      bookingDate: '2027-03-01',
      description: 'Factuur 2027-001',
    });
    const event = { burrowId: TEST_BURROW_ID, bankLineIds: [paid.bankLineId] };
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 0, questions: 1 });
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 0, questions: 0 });
    const asked = await db()
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.reason, 'paid_by_other'), eq(financeQuestions.status, 'open')));
    expect(asked).toHaveLength(1);
    const [dossier] = await db()
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(eq(financeDossiers.counterpartyId, acme));
    expect(asked[0]).toMatchObject({ adminId: holding, bankLineId: paid.bankLineId });
    expect(asked[0]?.dossierId).toBe(dossier?.id);
    const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, paid.bankLineId));
    expect(line?.status).toBe('new');
    expect(await proposalsOf({ bankLineId: paid.bankLineId })).toEqual([]);
    // The questions list names the payment and brings its line along.
    const listed = (await call('GET', `/questions?administrationId=${holding}&reason=paid_by_other`)).json();
    expect(listed.questions.map((q: { bankLineId: string }) => q.bankLineId)).toEqual([paid.bankLineId]);
    expect(listed.bankLines.map((l: { id: string; amount: number }) => [l.id, l.amount])).toEqual([
      [paid.bankLineId, -7100],
    ]);
    // Once the owner decides what the payment is (here: set aside at its own business), the question is answered.
    const aside = await call('POST', `/bank/lines/${paid.bankLineId}/act`, { action: 'ignore' });
    expect(aside.statusCode, aside.body).toBe(200);
    const [answered] = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.id, asked[0]?.id ?? ''));
    expect(answered?.status).toBe('answered');
  });

  it('asks about a payment of an invoice without a dossier once per bank line', async () => {
    // An invoice open at the start (booked by hand, no dossier), paid in two parts from the other business's bank.
    const opening = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-01-01',
      description: 'Open at the start',
      lines: [
        line('0999', 5000, 0),
        line('1600', 0, 5000, { counterpartyId: acme, itemRef: itemRefFor(acme, 'OB-2077') }),
      ],
    });
    expect(opening.statusCode, opening.body).toBeLessThan(300);
    expect((await approve(opening.json().proposal.id)).statusCode).toBe(200);
    const twice = [
      await seedBankLine('trading', {
        amount: -2500,
        bookingDate: '2027-03-03',
        description: 'Factuur OB2077',
      }),
      await seedBankLine('trading', {
        amount: -2500,
        bookingDate: '2027-03-04',
        description: 'Factuur OB2077',
      }),
    ];
    const event = { burrowId: TEST_BURROW_ID, bankLineIds: twice.map((l) => l.bankLineId) };
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 0, questions: 2 });
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 0, questions: 0 });
    const asked = await db()
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.reason, 'paid_by_other'), eq(financeQuestions.status, 'open')));
    expect(asked.map((q) => [q.dossierId, q.bankLineId]).sort()).toEqual(
      twice.map((l) => [null, l.bankLineId]).sort(),
    );
  });

  it('leaves an unsure line for the owner, who can ask for a draft, set it aside and bring it back', async () => {
    const unknown = await seedBankLine('holding', {
      amount: 3000,
      bookingDate: '2027-03-02',
      description: 'Storting',
    });
    const event = { burrowId: TEST_BURROW_ID, bankLineIds: [unknown.bankLineId] };
    expect(await matchStoredBankLines(t.services, event)).toEqual({ drafts: 0, questions: 0 });
    const act = (action: string) => call('POST', `/bank/lines/${unknown.bankLineId}/act`, { action });
    const proposed = await act('propose');
    expect(proposed.statusCode, proposed.body).toBe(200);
    expect(proposed.json()).toMatchObject({
      line: { id: unknown.bankLineId, status: 'proposed' },
      proposal: { kind: 'bank', madeBy: 'person', status: 'draft' },
    });
    expect(brief(proposed.json().proposal.lines)).toEqual([
      ['1100', 3000, 0],
      ['1990', 0, 3000],
    ]);
    // Asked for, it is still Whombat's guess of where the money goes: not to be booked unseen.
    const asked = await call('GET', `/proposals/${proposed.json().proposal.id}`);
    expect(asked.json().proposal.problems).toEqual(['choose_account']);
    const ignored = await act('ignore');
    expect(ignored.json()).toMatchObject({ line: { status: 'ignored', proposalId: null }, proposal: null });
    const draft = await call('GET', `/proposals/${proposed.json().proposal.id}`);
    expect(draft.json().proposal.status).toBe('rejected');
    expect((await act('propose')).statusCode).toBe(409);
    expect((await act('restore')).json().line.status).toBe('new');
    const booked = await call('POST', `/bank/lines/${partial.bankLineId}/act`, { action: 'ignore' });
    expect(booked.statusCode).toBe(409);
  });
});

describe('bank lines a restart left unmatched', () => {
  /** A line as a chunk stores it, before its hand-off ran: untouched since it was stored. */
  const stored = async (line: Parameters<typeof seedBankLine>[1]) => {
    const seeded = await seedBankLine('holding', line);
    const [row] = await db()
      .select({ createdAt: financeBankLines.createdAt })
      .from(financeBankLines)
      .where(eq(financeBankLines.id, seeded.bankLineId));
    await db()
      .update(financeBankLines)
      .set({ updatedAt: row?.createdAt })
      .where(eq(financeBankLines.id, seeded.bankLineId));
    return seeded.bankLineId;
  };
  const lineOf = async (id: string) =>
    (await db().select().from(financeBankLines).where(eq(financeBankLines.id, id)))[0];

  it('matches them at the start, and leaves a line matching looked at alone', async () => {
    const costs = await stored({
      amount: -990,
      bookingDate: '2027-03-31',
      description: 'Kosten betaalverkeer maart',
    });
    const unsure = await stored({ amount: -4321, bookingDate: '2027-03-31', description: 'Overboeking' });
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

describe('a draft and its dossier', () => {
  /** When the owner changes the dossiers here: their March invoices aren't dated in the future then. */
  const asOwner = { burrowId: TEST_BURROW_ID, actorId: IDS.mara, now: new Date('2027-03-20T10:00:00Z') };
  const march = (invoiceNumber: string) =>
    invoice({
      invoiceNumber,
      issueDate: '2027-03-10',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
      totalNet: 2000,
      totalVat: 420,
      totalGross: 2420,
      vat: [{ vatCode: null, rate: '21', base: 2000, vat: 420 }],
    });
  async function dossier(id: string) {
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
    if (!row) throw new Error('no dossier');
    return row;
  }
  const liveDrafts = async (dossierId: string) =>
    (await proposalsOf({ dossierId })).filter((p) => p.status === 'draft');
  let moved = '';

  it('drops Whombat’s own draft when its dossier moves to another business', async () => {
    const { dossierId } = await seedDossier('purchase_invoice', acme, march('2027-060'));
    moved = dossierId;
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [draft] = await liveDrafts(dossierId);
    if (!draft) throw new Error('no draft');
    const out = await t.services.pipeline.commit(
      financeRouteDossier,
      { dossierId, expectedVersion: (await dossier(dossierId)).version, administrationId: trading },
      asOwner,
    );
    expect(out.status).toBe('ok');
    expect(await dossier(dossierId)).toMatchObject({ adminId: trading, status: 'ready' });
    expect((await proposalsOf({ dossierId })).map((p) => [p.id, p.status])).toEqual([
      [draft.id, 'superseded'],
    ]);
    // Booking drafts again, in the business the dossier is in now.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    expect((await liveDrafts(dossierId)).map((p) => p.adminId)).toEqual([trading]);
  });

  it('keeps the dossier where it is while the owner’s own draft waits', async () => {
    const [draft] = await liveDrafts(moved);
    if (!draft) throw new Error('no draft');
    const item = { counterpartyId: acme, itemRef: itemRefFor(acme, '2027-060') };
    const vat = { vatCode: 'nl_high' as const, vatRate: '21' };
    const changed = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      lines: [
        line('4200', 2000, 0, { ...vat, vatBase: 2000 }),
        line('1520', 420, 0, vat),
        line('1600', 0, 2420, item),
      ],
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const row = await dossier(moved);
    const refused = { extra: { details: { code: 'has_draft' } } };
    await expect(
      t.services.pipeline.commit(
        financeRouteDossier,
        { dossierId: moved, expectedVersion: row.version, administrationId: holding },
        asOwner,
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      t.services.pipeline.commit(
        financeUpdateDossierFields,
        { dossierId: moved, expectedVersion: row.version, fields: { ...row.fields, dueDate: '2027-04-09' } },
        asOwner,
      ),
    ).rejects.toMatchObject(refused);
    expect(await dossier(moved)).toMatchObject({
      adminId: trading,
      status: 'proposed',
      version: row.version,
    });
  });

  it('refuses to post a draft its dossier no longer waits on', async () => {
    const [draft] = await liveDrafts(moved);
    if (!draft) throw new Error('no draft');
    // As a dossier that moved on before its draft followed it: the draft is for Trading, the dossier in Holding.
    await db().update(financeDossiers).set({ adminId: holding }).where(eq(financeDossiers.id, moved));
    const refused = await approve(draft.id, draft.version);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'draft_outdated' });
    expect((await liveDrafts(moved)).map((p) => p.id)).toEqual([draft.id]);
    expect((await dossier(moved)).status).toBe('proposed');
  });

  it('drafts an invoice in another currency at the rate the owner gives', async () => {
    const { dossierId } = await seedDossier('purchase_invoice', acme, {
      ...march('2027-062'),
      currency: 'USD',
    });
    // Booking can't draft it on its own: it has no rate.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    expect(await liveDrafts(dossierId)).toEqual([]);
    const out = await t.services.pipeline.commit(
      financeActOnDossier,
      {
        dossierId,
        act: { action: 'ready', expectedVersion: (await dossier(dossierId)).version, fxRate: '0.9' },
      },
      asOwner,
    );
    expect(out.status).toBe('ok');
    expect(out.status === 'ok' && out.result.status).toBe('proposed');
    const [draft] = await liveDrafts(dossierId);
    if (!draft) throw new Error('no draft');
    expect(draft.madeBy).toBe('person');
    // $24.20 at 0.9 is €21.78, every line keeping its dollars and the owner's rate.
    expect(draft.lines.find((l) => l.accountCode === '1600')).toMatchObject({
      credit: 2178,
      sourceAmount: 2420,
    });
    expect(draft.lines.map((l) => [l.sourceCurrency, l.fxRate, l.fxSource])).toEqual(
      draft.lines.map(() => ['USD', '0.9', 'manual']),
    );
    // Booking's own run afterwards leaves the owner's draft alone.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    expect((await liveDrafts(dossierId)).map((p) => p.id)).toEqual([draft.id]);
  });

  it('asks whom a sales invoice is for when it names no customer', async () => {
    const { dossierId } = await seedDossier('sales_invoice', customer, {
      ...march('V-2027-061'),
      supplier: { ...emptyInvoiceFields().supplier, name: 'Voorbeeld Holding B.V.' },
    });
    await db()
      .update(financeDossiers)
      .set({ status: 'needs_review', counterpartyId: null })
      .where(eq(financeDossiers.id, dossierId));
    const row = await dossier(dossierId);
    const out = await t.services.pipeline.commit(
      financeUpdateDossierFields,
      { dossierId, expectedVersion: row.version, fields: { ...row.fields, dueDate: '2027-04-09' } },
      asOwner,
    );
    expect(out.status).toBe('ok');
    const shown = (await call('GET', `/dossiers/${dossierId}`)).json().dossier;
    expect(shown).toMatchObject({ status: 'needs_review', counterpartyId: null });
    expect(
      shown.questions
        .filter((q: { status: string }) => q.status === 'open')
        .map((q: { reason: string }) => q.reason),
    ).toEqual(['check_fields']);
  });

  it('counts a document Whombat couldn’t read among those to check', async () => {
    const toCheck = async () =>
      (await call('GET', '')).json().administrations.find((a: { id: string }) => a.id === trading).counts
        .dossiersToReview as number;
    const before = await toCheck();
    const { dossierId } = await seedDossier('purchase_invoice', acme, march('2027-062'));
    await db()
      .update(financeDossiers)
      .set({ adminId: trading, status: 'error', problem: 'pdf_broken' })
      .where(eq(financeDossiers.id, dossierId));
    expect(await toCheck()).toBe(before + 1);
  });
});

describe('a payment against what is open now', () => {
  it('refuses a second payment’s draft once the first settled the invoice', async () => {
    const { dossierId } = await seedDossier(
      'purchase_invoice',
      acme,
      invoice({
        invoiceNumber: '2027-070',
        issueDate: '2027-04-01',
        supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
        totalNet: 3000,
        totalVat: 630,
        totalGross: 3630,
        vat: [{ vatCode: null, rate: '21', base: 3000, vat: 630 }],
      }),
    );
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [invoiceDraft] = await proposalsOf({ dossierId });
    if (!invoiceDraft) throw new Error('no draft');
    expect((await approve(invoiceDraft.id)).statusCode).toBe(200);

    const first = await seedBankLine('holding', {
      amount: -3630,
      bookingDate: '2027-04-10',
      description: 'Factuur 2027-070',
    });
    await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [first.bankLineId] });
    const [matched] = await proposalsOf({ bankLineId: first.bankLineId });
    if (!matched) throw new Error('no draft');
    // A second payment the owner drafts by hand against the same invoice, while the first draft still waits.
    const second = await seedBankLine('holding', {
      amount: -3630,
      bookingDate: '2027-04-11',
      description: 'Factuur 2027-070 nogmaals',
    });
    const byHand = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'bank',
      entryDate: '2027-04-11',
      description: 'Second payment',
      counterpartyId: acme,
      invoiceNumber: '2027-070',
      bankLineId: second.bankLineId,
      lines: [
        line('1100', 0, 3630, { bankLineId: second.bankLineId }),
        line('1600', 3630, 0, { counterpartyId: acme, itemRef: itemRefFor(acme, '2027-070') }),
      ],
    });
    expect(byHand.statusCode, byHand.body).toBeLessThan(300);

    expect((await approve(matched.id)).statusCode).toBe(200);
    const refused = await approve(byHand.json().proposal.id);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'draft_outdated' });
    const open = await call(
      'GET',
      `/reports/open-items?administrationId=${holding}&side=payable&at=2027-12-31`,
    );
    expect(
      open.json().items.find((i: { invoiceNumber: string }) => i.invoiceNumber === '2027-070'),
    ).toBeUndefined();
  });

  /** An invoice of Acme's for 50.00, booked by hand, so it is open as a payable. */
  const openPayable = async (invoiceNumber: string) => {
    const ref = { counterpartyId: acme, itemRef: itemRefFor(acme, invoiceNumber) };
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2027-05-01',
      description: 'Invoice',
      counterpartyId: acme,
      invoiceNumber,
      lines: [line('4220', 5000, 0), line('1600', 0, 5000, ref)],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    expect((await approve(made.json().proposal.id)).statusCode).toBe(200);
    return ref;
  };

  /** The owner's draft for a bank line saved as a memorial entry, paying `amount` of an item. */
  const memorialPayment = async (bankLineId: string, amount: number, ref: Partial<ProposalLine>) => {
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-05-10',
      description: 'Payment',
      bankLineId,
      lines: [line('1100', 0, amount), line('1600', amount, 0, ref)],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    return made.json().proposal.id as string;
  };

  it('refuses a bank line’s draft of another kind that pays more than is open', async () => {
    const ref = await openPayable('2027-080');
    const { bankLineId } = await seedBankLine('holding', {
      amount: -8000,
      bookingDate: '2027-05-10',
      description: 'Factuur 2027-080',
    });
    const refused = await approve(await memorialPayment(bankLineId, 8000, ref));
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'draft_outdated' });
  });

  it('counts a bank line’s draft of another kind as what is paid already when matching', async () => {
    const ref = await openPayable('2027-081');
    const first = await seedBankLine('holding', {
      amount: -5000,
      bookingDate: '2027-05-10',
      description: 'Factuur 2027-081',
    });
    await memorialPayment(first.bankLineId, 5000, ref);
    const second = await seedBankLine('holding', {
      amount: -5000,
      bookingDate: '2027-05-11',
      description: 'Factuur 2027-081',
    });
    await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [second.bankLineId] });
    // The invoice is paid by the waiting draft: the second line doesn't settle it again.
    const drafts = await proposalsOf({ bankLineId: second.bankLineId });
    const settling = drafts.flatMap((d) => d.lines).filter((l) => l.itemRef === ref.itemRef && l.debit > 0);
    expect(settling).toEqual([]);
  });
});

describe('the list of proposals', () => {
  it('refuses a page cursor it never gave', async () => {
    for (const cursor of ['nonsense', 'not-a-date|fpr_x', '2027-01-01T00:00:00.000Z|'])
      expect((await call('GET', `/proposals?cursor=${encodeURIComponent(cursor)}`)).statusCode).toBe(400);
    const first = await call('GET', '/proposals?limit=1');
    expect(first.statusCode, first.body).toBe(200);
    const next = first.json().nextCursor as string;
    expect((await call('GET', `/proposals?limit=1&cursor=${encodeURIComponent(next)}`)).statusCode).toBe(200);
  });
});

describe('closed months', () => {
  it('refuses to post into a closed month through approve, and says so on the proposal', async () => {
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-06-15',
      description: 'Correction',
      lines: [line('4200', 500, 0), line('1990', 0, 500)],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const proposalId = made.json().proposal.id as string;
    const closed = await call('POST', `/administrations/${holding}/periods/2027-06/close`);
    expect(closed.statusCode, closed.body).toBe(200);
    const refused = await approve(proposalId);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'proposal_problems' });
    expect(refused.json().error.details.problems).toContain('closed_period');
    const shown = await call('GET', `/proposals/${proposalId}`);
    expect(shown.json().proposal.problems).toContain('closed_period');
    const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
    expect(row?.status).toBe('draft');
  });
});

describe('ready dossiers without a draft', () => {
  const april = (invoiceNumber: string) =>
    invoice({
      invoiceNumber,
      issueDate: '2027-04-10',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
      totalNet: 3000,
      totalVat: 630,
      totalGross: 3630,
      vat: [{ vatCode: null, rate: '21', base: 3000, vat: 630 }],
    });
  const live = async (dossierId: string) =>
    (await proposalsOf({ dossierId })).filter((p) => p.status === 'draft').map((p) => p.madeBy);
  let rejected = '';

  it('drafts what a restart left at start and when Finance is turned on, never one the owner rejected', async () => {
    const left = await seedDossier('purchase_invoice', acme, april('2027-070'));
    rejected = (await seedDossier('purchase_invoice', acme, april('2027-071'))).dossierId;
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [rejected] });
    const [draft] = await proposalsOf({ dossierId: rejected });
    if (!draft) throw new Error('no draft');
    expect((await call('POST', `/proposals/${draft.id}/reject`, { expectedVersion: 1 })).statusCode).toBe(
      200,
    );

    // As at the server's start.
    expect(await draftStrandedDossiers(t.services)).toBeGreaterThanOrEqual(1);
    await t.services.background.settle();
    expect(await live(left.dossierId)).toEqual(['rule']);
    expect(await live(rejected)).toEqual([]);

    // A dossier that became ready while the switch was off gets its draft once Finance is on again.
    const whileOff = await seedDossier('purchase_invoice', acme, april('2027-072'));
    expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    await t.services.background.settle();
    expect(await live(whileOff.dossierId)).toEqual(['rule']);
    expect(await live(rejected)).toEqual([]);
  });

  it('drafts again when the owner asks after rejecting the last draft', async () => {
    const stop = listenForReadyDossiers();
    try {
      const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, rejected));
      // Propose booking on the dossier's page: the owner says the fields are right again, after its April date.
      const asked = await t.services.pipeline.commit(
        financeActOnDossier,
        { dossierId: rejected, act: { action: 'ready', expectedVersion: row?.version ?? 0 } },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara, now: new Date('2027-05-01T10:00:00Z') },
      );
      expect(asked.status).toBe('ok');
      await t.services.background.settle();
      expect(await live(rejected)).toEqual(['rule']);
    } finally {
      stop();
    }
  });
});

describe('who may book, and what Finance signs', () => {
  it('refuses a member and an admin', async () => {
    // Valid requests, so it is who asks that is refused, not what they sent.
    const create = {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-03-01',
      description: 'x',
      lines: [line('4200', 1, 0), line('1990', 0, 1)],
    };
    for (const who of [memberCookie, adminCookie]) {
      for (const [method, path, body] of [
        ['GET', '/proposals', undefined],
        ['POST', '/proposals', create],
        ['GET', `/entries?administrationId=${holding}`, undefined],
        ['POST', '/bank/lines/fbn_aaaaaaaaaaaa/act', { action: 'ignore' }],
      ] as const) {
        const res = await call(method, path, body, who);
        expect(res.statusCode, `${method} ${path}`).toBe(403);
        expect(res.json().error.details.code).toBe('owner_only');
      }
    }
  });

  it('puts ids, counts and versions in its events, never amounts, names or invoice numbers', async () => {
    const rows = await db()
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), like(events.type, 'finance.%')));
    const types = new Set(rows.map((r) => r.type));
    expect(types).toContain('finance.drafts_made');
    expect(types).toContain('finance.bank_line_changed');
    const said = JSON.stringify(rows.map((r) => r.payload));
    for (const secret of [
      'Acme',
      'Example Trading',
      'Voorbeeld',
      'NL91ABNA0417164300',
      'NL02RABO0123456789',
      '2027-001',
      'V-2027-010',
      'Factuur',
      'Kosten',
      'Storting',
    ])
      expect(said).not.toContain(secret);
    const numbers: number[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'number') numbers.push(v);
      else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
    };
    for (const r of rows) walk(r.payload);
    for (const amount of [12100, 10000, 2100, 24200, 20000, 4200, 5000, 7100, 1250, 3000, 1210, 500])
      expect(numbers).not.toContain(amount);
  });
});

describe('a bank line’s draft books the statement as it is', () => {
  const change = async (id: string, expectedVersion: number, lines: ProposalLine[]) => {
    const res = await call('PATCH', `/proposals/${id}`, { expectedVersion, lines });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().proposal as { id: string; version: number; problems: string[]; lines: ProposalLine[] };
  };
  async function proposed(amount: number, description: string) {
    const statement = await seedBankLine('holding', { amount, bookingDate: '2027-03-03', description });
    const res = await call('POST', `/bank/lines/${statement.bankLineId}/act`, { action: 'propose' });
    expect(res.statusCode, res.body).toBe(200);
    return {
      bankLineId: statement.bankLineId,
      proposal: res.json().proposal as { id: string; version: number },
    };
  }

  it('refuses a draft changed to another amount, off the bank account or the other way round', async () => {
    const { bankLineId, proposal } = await proposed(3000, 'Storting kas');
    const onBank = { bankLineId };
    let version = proposal.version;
    for (const lines of [
      [line('1100', 2500, 0, onBank), line('1990', 0, 2500, onBank)],
      [line('1000', 3000, 0, onBank), line('1990', 0, 3000, onBank)],
      [line('1100', 0, 3000, onBank), line('1990', 3000, 0, onBank)],
    ]) {
      version = (await change(proposal.id, version, lines)).version;
      const refused = await approve(proposal.id, version);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().error.details).toMatchObject({ code: 'bank_line_mismatch' });
    }
    const [statementLine] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, bankLineId));
    expect(statementLine?.status).toBe('proposed');
    version = (
      await change(proposal.id, version, [line('1100', 3000, 0, onBank), line('1990', 0, 3000, onBank)])
    ).version;
    expect((await approve(proposal.id, version)).statusCode).toBe(200);
  });

  it('refuses a foreign bank line’s draft whose euro amount isn’t the bank’s at its rate', async () => {
    // $100.00 came in; at 0.9 that is €90.00 on the bank account, nothing else.
    const { bankLineId } = await seedBankLine('holding', {
      amount: 10000,
      bookingDate: '2027-03-03',
      description: 'Dollar transfer',
      currency: 'USD',
    });
    const usd = (fxRate: string) => ({
      bankLineId,
      sourceCurrency: 'USD',
      sourceAmount: 10000,
      fxRate,
      fxSource: 'manual' as const,
    });
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'bank',
      entryDate: '2027-03-03',
      description: 'Dollar transfer',
      bankLineId,
      lines: [line('1100', 20000, 0, usd('0.9')), line('1990', 0, 20000, { bankLineId })],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const { id } = made.json().proposal as { id: string };
    let { version } = made.json().proposal as { version: number };
    // €200 for the $100: refused.
    const twice = await approve(id, version);
    expect(twice.json().error.details).toMatchObject({ code: 'bank_line_mismatch' });
    // €90 without a rate above zero: refused too.
    version = (
      await change(id, version, [line('1100', 9000, 0, usd('0')), line('1990', 0, 9000, { bankLineId })])
    ).version;
    const noRate = await approve(id, version);
    expect(noRate.json().error.details).toMatchObject({ code: 'bank_line_mismatch' });
    version = (
      await change(id, version, [line('1100', 9000, 0, usd('0.9')), line('1990', 0, 9000, { bankLineId })])
    ).version;
    const posted = await approve(id, version);
    expect(posted.statusCode, posted.body).toBe(200);
  });

  it('asks for the VAT of money from the bank booked on a VAT account', async () => {
    // The tax office pays back VAT: booked on the input VAT account without a code, it would lower 5b unseen.
    const { bankLineId, proposal } = await proposed(5000, 'Teruggaaf');
    const onBank = { bankLineId };
    const bare = await change(proposal.id, proposal.version, [
      line('1100', 5000, 0, onBank),
      line('1520', 0, 5000),
    ]);
    expect(bare.problems).toEqual(['vat_review']);
    expect((await approve(proposal.id, bare.version)).json().error.details).toMatchObject({
      code: 'proposal_problems',
    });
    const settled = await change(proposal.id, bare.version, [
      line('1100', 5000, 0, onBank),
      line('1520', 0, 5000, { vatCode: 'none' }),
    ]);
    expect(settled.problems).toEqual([]);
    expect((await approve(proposal.id, settled.version)).statusCode).toBe(200);
  });

  it('knows a bank line’s booking by its proposal when the lines carry no link', async () => {
    // Lines as the owner's editor or the assistant writes them: no bank line on any of them.
    const { bankLineId, proposal } = await proposed(4000, 'Teruggaaf zonder koppeling');
    const bare = await change(proposal.id, proposal.version, [line('1100', 4000, 0), line('1520', 0, 4000)]);
    expect(bare.problems).toEqual(['vat_review']);
    // The line on the statement's bank account is stamped with the bank line it books.
    expect(bare.lines.map((l) => [l.accountCode, l.bankLineId])).toEqual([
      ['1100', bankLineId],
      ['1520', null],
    ]);
    const refused = await approve(proposal.id, bare.version);
    expect(refused.json().error.details).toMatchObject({ code: 'proposal_problems' });
  });

  it('keeps Whombat’s guess when the assistant changes the draft, until it chooses an account', async () => {
    const { bankLineId, proposal } = await proposed(-2000, 'Onbekend');
    const sent = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Look at the bank?',
    });
    if (sent.status !== 'ok') throw new Error('not sent');
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      trigger: 'dm',
      messageId: sent.result.id,
    });
    const auth = { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const propose = async (version: number, accountCode: string) => {
      const res = await callTool(t.services, auth, 'finance_propose', {
        proposalId: proposal.id,
        expectedVersion: version,
        description: 'To check',
        lines: [
          { accountCode: '1100', credit: 2000, bankLineId },
          { accountCode, debit: 2000, bankLineId },
        ],
      });
      expect(res.isError, JSON.stringify(res.structuredContent)).toBeFalsy();
      const view = await call('GET', `/proposals/${proposal.id}`);
      return view.json().proposal as { version: number; problems: string[]; lines: ProposalLine[] };
    };
    const kept = await propose(proposal.version, '1990');
    expect(kept.problems).toEqual(['choose_account']);
    expect(kept.lines.map((l) => [l.accountCode, !!l.placeholder])).toEqual([
      ['1100', false],
      ['1990', true],
    ]);
    const chosen = await propose(kept.version, '4220');
    expect(chosen.problems).toEqual([]);
  });

  it('keeps Whombat’s guess on whichever account is the suspense account now', async () => {
    const statement = await seedBankLine('trading', {
      amount: -1800,
      bookingDate: '2027-03-03',
      description: 'Onbekend',
    });
    const made = await call('POST', `/bank/lines/${statement.bankLineId}/act`, { action: 'propose' });
    expect(made.statusCode, made.body).toBe(200);
    const proposal = made.json().proposal as { id: string; version: number; lines: ProposalLine[] };
    expect(proposal.lines.some((l) => l.accountCode === '1990' && l.placeholder)).toBe(true);
    // The owner moves the suspense role to another account while the draft waits.
    const chart = await call('GET', `/administrations/${trading}/accounts`);
    const moved = await call('PUT', `/administrations/${trading}/accounts`, {
      expectedVersion: chart.json().administrationVersion,
      accounts: [
        { code: '1990', name: 'Vraagposten oud', type: 'asset', role: null },
        { code: '1995', name: 'Vraagposten', type: 'asset', role: 'suspense' },
      ],
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const sent = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Park it on the new suspense account?',
    });
    if (sent.status !== 'ok') throw new Error('not sent');
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      trigger: 'dm',
      messageId: sent.result.id,
    });
    const res = await callTool(
      t.services,
      { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId },
      'finance_propose',
      {
        proposalId: proposal.id,
        expectedVersion: proposal.version,
        lines: [
          { accountCode: '1100', credit: 1800 },
          { accountCode: '1995', debit: 1800 },
        ],
      },
    );
    expect(res.isError, JSON.stringify(res.structuredContent)).toBeFalsy();
    const view = (await call('GET', `/proposals/${proposal.id}`)).json().proposal;
    expect(view.problems).toEqual(['choose_account']);
  });

  it('refuses to post a purchase under reverse charge whose VAT stayed at an earlier amount', async () => {
    const rc = (accountCode: string, debit: number, credit: number) =>
      line(accountCode, debit, credit, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 });
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2027-03-06',
      description: 'EU service',
      lines: [rc('4220', 10000, 0), rc('1520', 2100, 0), rc('1530', 0, 2100), line('1600', 0, 10000)],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const proposal = made.json().proposal as { id: string; version: number; problems: string[] };
    expect(proposal.problems).toEqual([]);
    // The amount doubled and the VAT pair stayed: 4b would show €200 with €21 VAT due.
    const changed = await call('PATCH', `/proposals/${proposal.id}`, {
      expectedVersion: proposal.version,
      lines: [
        line('4220', 20000, 0, { vatCode: 'eu_services', vatRate: '21' }),
        rc('1520', 2100, 0),
        rc('1530', 0, 2100),
        line('1600', 0, 20000),
      ],
    });
    expect(changed.json().proposal.problems).toEqual(['vat_review']);
    const refused = await approve(proposal.id, changed.json().proposal.version);
    expect(refused.json().error.details).toMatchObject({
      code: 'proposal_problems',
      problems: ['vat_review'],
    });
  });

  it('refuses to reverse a reversal', async () => {
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-03-04',
      description: 'Correction',
      lines: [line('4220', 1500, 0), line('1990', 0, 1500)],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const posted = await approve(made.json().proposal.id);
    const undo = (entryId: string, key: string) =>
      call('POST', `/entries/${entryId}/reverse`, {
        entryDate: '2027-03-05',
        reason: 'Twice',
        idempotencyKey: key,
      });
    const reversed = await undo(posted.json().entry.id, 'undo-correction-1');
    expect(reversed.statusCode, reversed.body).toBe(200);
    const again = await undo(reversed.json().reversal.id, 'undo-correction-2');
    expect(again.statusCode, again.body).toBe(409);
  });
});

describe('open items', () => {
  const postItem = async (invoiceNumber: string, lines: ProposalLine[], administrationId = holding) => {
    const made = await call('POST', '/proposals', {
      administrationId,
      kind: 'memorial',
      entryDate: '2027-03-06',
      description: 'Opening item',
      invoiceNumber,
      lines,
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    expect((await approve(made.json().proposal.id)).statusCode).toBe(200);
  };

  it('gives a counterparty’s receivable and payable of the same number each their own invoice', async () => {
    const ref = { counterpartyId: customer, itemRef: itemRefFor(customer, '77') };
    await postItem('S-77', [line('1300', 1000, 0, ref), line('8000', 0, 1000)]);
    await postItem('P-77', [line('4220', 700, 0), line('1600', 0, 700, ref)]);
    const open = await call('GET', `/reports/open-items?administrationId=${holding}&at=2027-12-31`);
    expect(open.statusCode, open.body).toBe(200);
    const mine = open
      .json()
      .items.filter((i: { itemRef: string }) => i.itemRef === ref.itemRef)
      .map((i: { side: string; invoiceNumber: string }) => [i.side, i.invoiceNumber])
      .sort();
    expect(mine).toEqual([
      ['payable', 'P-77'],
      ['receivable', 'S-77'],
    ]);
  });

  it('refuses sums past what a number holds to the cent, rather than round them', async () => {
    const huge = (
      await call('POST', '/administrations', {
        ...ADMINISTRATION,
        name: 'Huge',
        legalName: 'Huge Example B.V.',
      })
    ).json().administration.id as string;
    const ref = { counterpartyId: acme, itemRef: itemRefFor(acme, '99') };
    for (const n of ['H-1', 'H-2'])
      await postItem(
        n,
        [line('4220', 5_000_000_000_000_001, 0), line('1600', 0, 5_000_000_000_000_001, ref)],
        huge,
      );
    const open = await call('GET', `/reports/open-items?administrationId=${huge}&at=2027-12-31`);
    expect(open.statusCode, open.body).toBe(413);
    expect(open.json().error.details.code).toBe('too_large');
  });

  it('refuses to post a payment against an item past what a number holds to the cent', async () => {
    const huge = (
      await call('POST', '/administrations', {
        ...ADMINISTRATION,
        name: 'Huger',
        legalName: 'Huger Example B.V.',
      })
    ).json().administration.id as string;
    // Two invoices on one item, an odd sum past the exact range: a rounded sum would look like any other.
    const ref = { counterpartyId: acme, itemRef: itemRefFor(acme, '98') };
    await postItem(
      'G-1',
      [line('4220', 5_000_000_000_000_001, 0), line('1600', 0, 5_000_000_000_000_001, ref)],
      huge,
    );
    await postItem(
      'G-2',
      [line('4220', 5_000_000_000_000_002, 0), line('1600', 0, 5_000_000_000_000_002, ref)],
      huge,
    );
    const made = await call('POST', '/proposals', {
      administrationId: huge,
      kind: 'bank',
      entryDate: '2027-03-07',
      description: 'Part payment',
      lines: [line('1100', 0, 100), line('1600', 100, 0, ref)],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const refused = await approve(made.json().proposal.id);
    expect(refused.statusCode, refused.body).toBe(413);
    expect(refused.json().error.details.code).toBe('too_large');
  });
});

describe('bank statements', () => {
  it('refuses a statement whose lines add up past what a number holds to the cent, rather than round it', async () => {
    const huge = (
      await call('POST', '/administrations', {
        ...ADMINISTRATION,
        name: 'Hugest',
        legalName: 'Hugest Example B.V.',
      })
    ).json().administration.id as string;
    const bank = await call('PUT', `/administrations/${huge}/bank-accounts`, {
      iban: 'NL20INGB0001234567',
      name: 'Zakelijke rekening',
      accountCode: '1100',
    });
    expect(bank.statusCode, bank.body).toBe(200);
    const bankAccountId = bank.json().bankAccount.id as string;
    const documentId = await seedDocument('afschrift.xml');
    const statementId = newId('financeStatement');
    await db().insert(financeBankStatements).values({
      id: statementId,
      burrowId: TEST_BURROW_ID,
      adminId: huge,
      bankAccountId,
      documentId,
      statementRef: statementId,
      fromDate: '2027-02-01',
      toDate: '2027-02-01',
      openingBalance: 0,
      closingBalance: 0,
      currency: 'EUR',
      createdAt: now(),
    });
    // Two lines, each exact, whose odd sum is past the exact range: rounded, it could read as balanced.
    for (const amount of [5_000_000_000_000_001, 5_000_000_000_000_002])
      await db()
        .insert(financeBankLines)
        .values({
          id: newId('financeBankLine'),
          burrowId: TEST_BURROW_ID,
          statementId,
          bankAccountId,
          adminId: huge,
          bookingDate: '2027-02-01',
          amount,
          currency: 'EUR',
          counterpartyName: null,
          counterpartyIban: null,
          description: 'Huge',
          lineHash: randomBytes(16).toString('hex'),
          createdAt: now(),
          updatedAt: now(),
        });
    const list = await call('GET', `/bank/statements?administrationId=${huge}`);
    expect(list.statusCode, list.body).toBe(413);
    expect(list.json().error.details.code).toBe('too_large');
  });
});
