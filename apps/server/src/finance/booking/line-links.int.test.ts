/**
 * Where a draft's lines point (docs/architecture/finance.md, Posting): a line's counterparty is one of this box's, its
 * open item is its business's (or the draft's own new one) and names the line's counterparty, and its document is one
 * of the draft's dossier, or for the owner's own entry, one of the business's. Saving refuses anything else, and
 * posting refuses a draft whose links stopped fitting after it was saved. Needs Postgres: drafts, dossiers, statements
 * and the journal are rows, and both checks read them in the command's transaction.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let trading = '';
let acme = '';
let tradingFile = '';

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

const save = (administrationId: string, body: Record<string, unknown>) =>
  call('POST', '/proposals', {
    administrationId,
    kind: 'memorial',
    entryDate: '2027-03-03',
    description: 'Test',
    ...body,
  });

async function saved(administrationId: string, body: Record<string, unknown>) {
  const res = await save(administrationId, body);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json().proposal as { id: string; version: number };
}

const approve = (id: string, expectedVersion: number) =>
  call('POST', `/proposals/${id}/approve`, { expectedVersion, idempotencyKey: `approve-${id}` });

async function business(name: string, legalName: string, vatId: string): Promise<string> {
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
  return res.json().administration.id;
}

async function storedFile(name: string): Promise<string> {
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

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = await business('Holding', 'Voorbeeld Holding B.V.', 'NL000099998B57');
  trading = await business('Trading', 'Example Trading B.V.', 'NL000099981B01');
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
  // A statement file of Trading's.
  const bank = await call('PUT', `/administrations/${trading}/bank-accounts`, {
    iban: 'NL02RABO0123456789',
    name: 'Zakelijke rekening',
    accountCode: '1100',
  });
  expect(bank.statusCode, bank.body).toBe(200);
  tradingFile = await storedFile('afschrift.xml');
  await db()
    .insert(financeBankStatements)
    .values({
      id: newId('financeStatement'),
      burrowId: TEST_BURROW_ID,
      adminId: trading,
      bankAccountId: bank.json().bankAccount.id,
      documentId: tradingFile,
      statementRef: 'S-1',
      fromDate: '2027-03-03',
      toDate: '2027-03-03',
      openingBalance: 0,
      closingBalance: 0,
      currency: 'EUR',
      createdAt: now(),
    });
  // Acme's invoice INV-1, booked at Trading only.
  const invoice = await saved(trading, {
    counterpartyId: acme,
    invoiceNumber: 'INV-1',
    lines: [
      line('4220', 1210, 0),
      line('1600', 0, 1210, { counterpartyId: acme, itemRef: itemRefFor(acme, 'INV-1') }),
    ],
  });
  expect((await approve(invoice.id, invoice.version)).statusCode).toBe(200);
});

describe('where a draft’s lines point', () => {
  it('refuses a counterparty this box doesn’t know', async () => {
    const res = await save(holding, {
      lines: [line('4220', 1000, 0, { counterpartyId: 'fcp_aaaaaaaaaaaa' }), line('1100', 0, 1000)],
    });
    expect(res.statusCode, res.body).toBe(400);
  });

  it('refuses another business’s open item, and an item of another counterparty than the line’s', async () => {
    const paysTrading = await save(holding, {
      lines: [
        line('1600', 1210, 0, { counterpartyId: acme, itemRef: itemRefFor(acme, 'INV-1') }),
        line('1100', 0, 1210),
      ],
    });
    expect(paysTrading.statusCode, paysTrading.body).toBe(400);
    const otherParty = await save(trading, {
      lines: [
        line('1600', 1210, 0, { counterpartyId: acme, itemRef: 'fcp_bbbbbbbbbbbb:INV1' }),
        line('1100', 0, 1210),
      ],
    });
    expect(otherParty.statusCode, otherParty.body).toBe(400);
    // Trading pays its own item; Holding books its own invoice that happens to have the same number.
    await saved(trading, {
      lines: [
        line('1600', 1210, 0, { counterpartyId: acme, itemRef: itemRefFor(acme, 'INV-1') }),
        line('1100', 0, 1210),
      ],
    });
    await saved(holding, {
      counterpartyId: acme,
      invoiceNumber: 'INV-1',
      lines: [
        line('4220', 500, 0),
        line('1600', 0, 500, { counterpartyId: acme, itemRef: itemRefFor(acme, 'INV-1') }),
      ],
    });
  });

  it('takes a document of the business on the owner’s own entry, and only the dossier’s on a dossier’s draft', async () => {
    const elsewhere = await save(holding, {
      lines: [line('4220', 1000, 0, { documentId: tradingFile }), line('1100', 0, 1000)],
    });
    expect(elsewhere.statusCode, elsewhere.body).toBe(400);
    await saved(trading, {
      lines: [line('4220', 1000, 0, { documentId: tradingFile }), line('1100', 0, 1000)],
    });
    // A dossier of Trading's with a file of its own: its draft names that file, not the statement's.
    const dossierId = newId('financeDossier');
    const invoiceFile = await storedFile('factuur.pdf');
    await db().insert(financeDossiers).values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: trading,
      kind: 'purchase_invoice',
      status: 'ready',
      fields: emptyInvoiceFields(),
      createdAt: now(),
      updatedAt: now(),
    });
    await db().insert(financeDossierDocuments).values({
      burrowId: TEST_BURROW_ID,
      dossierId,
      documentId: invoiceFile,
      role: 'original',
      createdAt: now(),
    });
    const notTheDossiers = await save(trading, {
      kind: 'purchase',
      dossierId,
      lines: [line('4220', 1000, 0, { documentId: tradingFile }), line('1100', 0, 1000)],
    });
    expect(notTheDossiers.statusCode, notTheDossiers.body).toBe(400);
    await saved(trading, {
      kind: 'purchase',
      dossierId,
      lines: [line('4220', 1000, 0, { documentId: invoiceFile }), line('1100', 0, 1000)],
    });
  });

  it('checks again when posting: a draft whose link stopped fitting isn’t posted', async () => {
    const draft = await saved(trading, {
      lines: [line('4220', 1000, 0, { documentId: tradingFile }), line('1100', 0, 1000)],
    });
    // As a draft saved before these checks could be: its line names a counterparty this box doesn’t know.
    await db()
      .update(financeProposals)
      .set({
        lines: [line('4220', 1000, 0, { counterpartyId: 'fcp_aaaaaaaaaaaa' }), line('1100', 0, 1000)],
      })
      .where(eq(financeProposals.id, draft.id));
    const posted = await approve(draft.id, draft.version);
    expect(posted.statusCode, posted.body).toBe(409);
    expect(posted.json().error.details.code).toBe('draft_outdated');
  });
});
