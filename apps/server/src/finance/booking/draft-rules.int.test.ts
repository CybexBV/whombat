/**
 * What a booking draft may be made of (`proposals.ts`, `bank-lines.ts`, docs/architecture/finance.md): only a checked
 * dossier with no question open gets a draft, by the owner's route or the assistant's tool, and only such a one is
 * posted; a rejected or reversed booking gives its dossier back to where its questions leave it; the assistant's new
 * draft for a source that has one keeps Whombat's guess; a bank line drafted again is matched without the draft it
 * replaces. Needs Postgres: dossiers, questions, drafts and open items are rows, written through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../../commands/messages';
import {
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
import { matchStoredBankLines } from './bank-lines';
import { draftReadyDossiers } from './dossiers';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let bank = '';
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

const approve = (proposalId: string, expectedVersion = 1) =>
  call('POST', `/proposals/${proposalId}/approve`, {
    expectedVersion,
    idempotencyKey: `approve-${proposalId}-${expectedVersion}`,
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

/** An invoice from Acme of €121 (€100 and €21 VAT); `gross` other than that makes its sums fail. */
function invoice(number: string, gross = 12100): InvoiceFields {
  const empty = emptyInvoiceFields();
  return {
    ...empty,
    documentType: 'invoice',
    currency: 'EUR',
    invoiceNumber: number,
    issueDate: '2026-11-10',
    supplier: { ...empty.supplier, name: 'Acme Supplies B.V.' },
    totalNet: 10000,
    totalVat: 2100,
    totalGross: gross,
    vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
  };
}

async function seedDossier(status: string, fields: InvoiceFields): Promise<string> {
  const sha = randomBytes(32).toString('hex');
  const documentId = newId('financeDocument');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: 'factuur.pdf',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const dossierId = newId('financeDossier');
  await db().insert(financeDossiers).values({
    id: dossierId,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    kind: 'purchase_invoice',
    status,
    fields,
    counterpartyId: acme,
    createdAt: now(),
    updatedAt: now(),
  });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId, role: 'pdf', createdAt: now() });
  return dossierId;
}

async function ask(dossierId: string, reason: string): Promise<string> {
  const id = newId('financeQuestion');
  await db().insert(financeQuestions).values({
    id,
    burrowId: TEST_BURROW_ID,
    dossierId,
    adminId: holding,
    reason,
    status: 'open',
    dossierVersion: 1,
    createdAt: now(),
  });
  return id;
}

async function dossier(id: string) {
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (!row) throw new Error('no dossier');
  return row;
}

async function question(id: string) {
  const [row] = await db().select().from(financeQuestions).where(eq(financeQuestions.id, id));
  return row;
}

async function seedBankLine(amount: number, description: string): Promise<string> {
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
    bankAccountId: bank,
    documentId,
    statementRef: statementId,
    fromDate: '2026-11-20',
    toDate: '2026-11-20',
    openingBalance: 0,
    closingBalance: amount,
    currency: 'EUR',
    createdAt: now(),
  });
  const bankLineId = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id: bankLineId,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId: bank,
      adminId: holding,
      bookingDate: '2026-11-20',
      amount,
      currency: 'EUR',
      counterpartyName: null,
      counterpartyIban: null,
      description,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return bankLineId;
}

/** The owner's own draft for a dossier, by the route. */
const draftFor = (dossierId: string, number: string) =>
  call('POST', '/proposals', {
    administrationId: holding,
    kind: 'purchase',
    entryDate: '2026-11-10',
    description: 'Booked by hand',
    counterpartyId: acme,
    invoiceNumber: number,
    dossierId,
    lines: [line('4220', 12100, 0), line('1600', 0, 12100, { itemRef: itemRefFor(acme, number) })],
  });

/** A turn of Dusty's for the owner in their Chat, where Finance's tools run. */
async function ownersTurn() {
  const sent = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.dmDusty, text: 'Book these?' });
  if (sent.status !== 'ok') throw new Error('not sent');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: sent.result.id,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', {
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
    startDate: '2026-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;
  const account = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    iban: 'NL91ABNA0417164300',
    name: 'Zakelijke rekening',
    accountCode: '1100',
  });
  expect(account.statusCode, account.body).toBe(200);
  bank = account.json().bankAccount.id;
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

describe('a draft waits for the dossier’s questions', () => {
  it('refuses a draft for a dossier the owner still has to check, by the route and by the assistant', async () => {
    const auth = await ownersTurn();
    for (const [status, reason] of [
      ['needs_review', 'amounts_mismatch'],
      ['new', 'check_fields'],
      ['error', 'unreadable'],
    ] as const) {
      const number = `2027-1${status.length}`;
      const id = await seedDossier(status, invoice(number, 99999));
      const asked = await ask(id, reason);
      const byRoute = await draftFor(id, number);
      expect(byRoute.statusCode, byRoute.body).toBe(409);
      expect(byRoute.json().error.details.code).toBe('not_ready');
      const byTool = await callTool(t.services, auth, 'finance_propose', {
        administrationId: holding,
        kind: 'purchase',
        entryDate: '2026-11-10',
        dossierId: id,
        lines: [
          { accountCode: '4220', debit: 12100 },
          { accountCode: '1600', credit: 12100 },
        ],
      });
      expect(byTool.isError).toBe(true);
      expect(JSON.stringify(byTool.structuredContent)).toContain('not_ready');
      expect((await dossier(id)).status).toBe(status);
      expect((await question(asked))?.status).toBe('open');
      expect(await db().select().from(financeProposals).where(eq(financeProposals.dossierId, id))).toEqual(
        [],
      );
    }
  });

  it('refuses a draft for a ready dossier with a question still open, and makes one once it has none', async () => {
    const id = await seedDossier('ready', invoice('2027-201'));
    const asked = await ask(id, 'paid_by_other');
    expect((await draftFor(id, '2027-201')).json().error.details.code).toBe('not_ready');
    await db().update(financeQuestions).set({ status: 'answered' }).where(eq(financeQuestions.id, asked));
    const made = await draftFor(id, '2027-201');
    expect(made.statusCode, made.body).toBe(201);
    expect((await dossier(id)).status).toBe('proposed');
  });
});

describe('a draft made while a question was open', () => {
  /** A dossier that got its draft with a question open, as an earlier release allowed. */
  async function draftedWithQuestion(number: string) {
    const id = await seedDossier('ready', invoice(number));
    const made = await draftFor(id, number);
    expect(made.statusCode, made.body).toBe(201);
    // Its sums don't add up after all, and the owner was asked about them.
    await db()
      .update(financeDossiers)
      .set({ fields: invoice(number, 99999) })
      .where(eq(financeDossiers.id, id));
    const asked = await ask(id, 'amounts_mismatch');
    return { id, asked, proposal: made.json().proposal as { id: string; version: number } };
  }

  it('is never posted: the question would stay open for good', async () => {
    const { id, asked, proposal } = await draftedWithQuestion('2027-301');
    const refused = await approve(proposal.id, proposal.version);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details.code).toBe('not_ready');
    expect((await dossier(id)).status).toBe('proposed');
    expect((await question(asked))?.status).toBe('open');
  });

  it('gives its dossier back to its questions when rejected, never straight to ready', async () => {
    const { id, asked, proposal } = await draftedWithQuestion('2027-302');
    const rejected = await call('POST', `/proposals/${proposal.id}/reject`, {
      expectedVersion: proposal.version,
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect((await dossier(id)).status).toBe('needs_review');
    expect((await question(asked))?.status).toBe('open');
  });

  it('gives a settled dossier back ready when its booking is reversed, with no draft by itself', async () => {
    const id = await seedDossier('ready', invoice('2027-303'));
    const made = await draftFor(id, '2027-303');
    const posted = await approve(made.json().proposal.id);
    expect(posted.statusCode, posted.body).toBe(200);
    const reversed = await call('POST', `/entries/${posted.json().entry.id}/reverse`, {
      entryDate: '2026-11-11',
      reason: 'Twice',
      idempotencyKey: 'reverse-2027-303',
    });
    expect(reversed.statusCode, reversed.body).toBe(200);
    expect((await dossier(id)).status).toBe('ready');
    // Nothing drafts it again by itself: the owner asks with Propose a booking.
    const proposals = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, id));
    expect(proposals.map((p) => p.status)).toEqual(['posted']);
  });
});

describe('the assistant’s new draft for a source that has one', () => {
  it('keeps Whombat’s guess on the suspense account, so the owner still chooses', async () => {
    const bankLineId = await seedBankLine(-2000, 'Onbekend');
    const made = await call('POST', `/bank/lines/${bankLineId}/act`, { action: 'propose' });
    expect(made.statusCode, made.body).toBe(200);
    expect(
      made.json().proposal.lines.some((l: ProposalLine) => l.accountCode === '1990' && l.placeholder),
    ).toBe(true);
    const res = await callTool(t.services, await ownersTurn(), 'finance_propose', {
      administrationId: holding,
      kind: 'bank',
      entryDate: '2026-11-20',
      bankLineId,
      lines: [
        { accountCode: '1100', credit: 2000 },
        { accountCode: '1990', debit: 2000 },
      ],
    });
    expect(res.isError, JSON.stringify(res.structuredContent)).toBeFalsy();
    const proposal = (res.structuredContent as { proposal: { problems: string[]; lines: ProposalLine[] } })
      .proposal;
    expect(proposal.problems).toContain('choose_account');
    expect(proposal.lines.find((l) => l.accountCode === '1990')?.placeholder).toBe(true);
  });
});

describe('a bank line drafted again', () => {
  it('is matched with what is open without the draft it replaces', async () => {
    const id = await seedDossier('ready', invoice('2027-401'));
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [id] });
    const [draft] = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, id));
    if (!draft) throw new Error('no draft');
    expect((await approve(draft.id)).statusCode).toBe(200);
    const bankLineId = await seedBankLine(-12100, 'Factuur 2027-401');
    await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [bankLineId] });
    const ref = itemRefFor(acme, '2027-401');
    const settles = (lines: readonly ProposalLine[]) =>
      lines.filter((l) => l.itemRef === ref).map((l) => [l.accountCode, l.debit, l.credit]);
    const [first] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.bankLineId, bankLineId));
    expect(settles(first?.lines ?? [])).toEqual([['1600', 12100, 0]]);

    const again = await call('POST', `/bank/lines/${bankLineId}/act`, { action: 'propose' });
    expect(again.statusCode, again.body).toBe(200);
    const lines = again.json().proposal.lines as ProposalLine[];
    expect(settles(lines)).toEqual([['1600', 12100, 0]]);
    expect(lines.some((l) => l.accountCode === '1990')).toBe(false);
  });
});
