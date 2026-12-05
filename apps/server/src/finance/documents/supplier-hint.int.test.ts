/**
 * Who a purchase is from when its text doesn't say (`supplier-hint.ts`, `supplier-fill.ts`, docs/architecture/finance.md):
 * an invoice whose name is only in its logo is named by the business's payment of exactly that invoice, when the
 * statement comes after it (the listener), before it (at arrival) or already waited (the hourly round, once); its mail
 * alone is only a suggestion, read live by its page and To do from the session minor that knows it; two copies of one
 * invoice end as one live dossier; and the same text sent twice waits for its business once, its copy following it.
 * Needs Postgres: the hints read the bank lines, documents and mail sources together, and every fill goes through the
 * commit pipeline.
 */
import type { InvoiceFields, JsonObject } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_SUPPLIER_HINT_MINOR } from '@whombat/protocol/session';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { financeDossiers, financeQuestions } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { minimalPdfPages } from '../../test/pdf';
import { sessionFor } from '../../test/tokens';
import { financeArchive, storeDocument } from '../archive';
import { emitFinanceHook } from '../hooks';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { financeUpdateDossierFields } from './commands';
import { financeStoreExtraction } from './intake';
import { fillSuppliersEverywhere, listenForSupplierPayments } from './supplier-fill';

const t = useTestServer({ seed: true, app: true });
const kit = financeVatKit(t);
const BASE = '/api/v1/burrows/burrow-hq/finance';
const MINOR = FINANCE_SUPPLIER_HINT_MINOR;
let owner = '';
let holding = '';
let holdingBank = '';
let stopListening: () => void = () => {};

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const HOLDING = {
  legalForm: 'B.V.',
  country: 'NL',
  vatTaxNumber: null,
  formerNames: [],
  baseCurrency: 'EUR',
  fiscalYearStartMonth: 1,
  startDate: '2026-01-01',
  vatPeriod: 'quarter',
  officialFiler: 'accountant',
  officialFilerNote: null,
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  registrationId: '00099998',
  vatId: 'NL000099998B57',
  tradeNames: [],
  addresses: [{ street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' }],
};

/** Stores bytes as if mail intake had found them in a message (only for this test). */
const storeMailed = financeCommand({
  name: 'test_store_mailed_hint',
  schema: z.object({
    staged: z.object({ token: z.string(), size: z.number(), sha256: z.string() }),
    mediaType: z.string(),
    name: z.string(),
    ref: z.record(z.string(), z.unknown()),
  }),
  async apply(tx, ctx, input) {
    const { document } = await storeDocument(
      tx,
      ctx,
      { staged: input.staged, mediaType: input.mediaType, name: input.name },
      { kind: 'mail', ref: input.ref as JsonObject },
    );
    return document.id;
  },
});

/** Tells the listeners that these bank lines were stored, as an import does after its chunk (only for this test). */
const linesStored = financeCommand({
  name: 'test_bank_lines_stored_hint',
  schema: z.object({ bankLineIds: z.array(z.string()) }),
  async apply(_tx, ctx, input) {
    emitFinanceHook(ctx, 'bankLinesStored', { burrowId: ctx.burrow.id, bankLineIds: input.bankLineIds });
    return null;
  },
});

/** One monthly invoice of a supplier whose name is only in its logo. */
interface Bill {
  number: string;
  day: string;
  gross?: number;
  /** Sent to the owner at home: it names no business and waits for “Which business?”. */
  home?: boolean;
  /** Its own words on page 1 (default the same for every copy of one number). */
  text?: string;
  sender?: string;
  fileName?: string;
}

const SENDER = 'administratie@fibrelink.example';
const fileOf = (b: Bill) => `${b.number} factuur Fibrelink 4471 maart 2026.pdf`;

function fields(b: Bill): InvoiceFields {
  const empty = emptyInvoiceFields();
  const gross = b.gross ?? 6_050;
  const vat = Math.round((gross * 21) / 121);
  return {
    ...empty,
    documentType: 'invoice',
    invoiceNumber: b.number,
    issueDate: b.day,
    currency: 'EUR',
    supplier: { ...empty.supplier, name: null },
    buyer: {
      ...empty.buyer,
      ...(b.home ? { name: 'J. Jansen' } : { name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' }),
    },
    totalNet: gross - vat,
    totalVat: vat,
    totalGross: gross,
    vat: [{ vatCode: null, rate: '21', base: gross - vat, vat }],
  };
}

let sent = 0;

/** A bill that came in its own mail, read without a supplier's name. Returns the dossier id. */
async function arrives(b: Bill): Promise<string> {
  sent++;
  const name = b.fileName ?? fileOf(b);
  const staged = await financeArchive(t.services).stage([minimalPdfPages([[name, String(sent)]])], name);
  const ref = {
    connectionId: 'con_hinttest00001',
    messageId: `<hint-${sent}@example.com>`,
    sender: b.sender ?? SENDER,
    adminIds: [holding],
    name,
  };
  const stored = await t.commit(IDS.mara, storeMailed, {
    staged: staged.staged,
    mediaType: staged.mediaType,
    name,
    ref,
  });
  if (stored.status !== 'ok') throw new Error('not stored');
  const actorId = await financePrincipal.ensure(t.services, TEST_BURROW_ID);
  const done = await t.services.pipeline.commit(
    financeStoreExtraction,
    {
      documentId: stored.result,
      format: 'pdf',
      fields: fields(b),
      evidence: {},
      pages: [b.text ?? `Factuur\nFactuurnummer ${b.number}\nDatum ${b.day}\nTotaal € 60,50`],
      pageCount: 1,
      problem: null,
      extractor: 'pdf-text-8',
    },
    { burrowId: TEST_BURROW_ID, actorId },
  );
  if (done.status !== 'ok' || !done.result.dossierId) throw new Error('not read');
  return done.result.dossierId;
}

/** The business's payment of a bill, as its statement says: the payee and the number in its text. */
const payment = (b: Bill, day: string, payee = 'Fibrelink B.V.') =>
  kit.seedBankLine({
    adminId: holding,
    bankAccountId: holdingBank,
    amount: -(b.gross ?? 6_050),
    bookingDate: day,
    counterpartyName: payee,
    counterpartyIban: 'NL20INGB0001234567',
    description: `HOLDING/${b.number}`,
  });

/** A statement stored after the bills: the listener looks at the waiting ones. */
async function statement(...lineIds: string[]) {
  const done = await t.commit(IDS.mara, linesStored, { bankLineIds: lineIds });
  expect(done.status).toBe('ok');
  await t.services.background.settle();
}

async function row(id: string) {
  const [found] = await t.services.db.select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (!found) throw new Error('no dossier');
  return found;
}

const openQuestions = async (id: string) =>
  (
    await t.services.db
      .select({ reason: financeQuestions.reason })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, id), eq(financeQuestions.status, 'open')))
  )
    .map((q) => q.reason)
    .sort();

// biome-ignore lint/suspicious/noExplicitAny: the answers are checked against the contract by `apiCall`
const get = (dossierId: string, minor = MINOR): Promise<any> =>
  kit.apiCall('finance.dossiersGet', { params: { dossierId } }, minor);
// biome-ignore lint/suspicious/noExplicitAny: the answers are checked against the contract by `apiCall`
const todoItemOf = async (dossierId: string, minor = MINOR): Promise<any> =>
  (await kit.apiCall('finance.todo', { query: {} }, minor)).items.find(
    (i: { dossier: { id: string } | null }) => i.dossier?.id === dossierId,
  );

beforeAll(async () => {
  await kit.init();
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const made = await call('POST', '/administrations', HOLDING);
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;
  const bank = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    iban: 'NL44RABO0123456789',
    name: 'Zakelijke rekening',
    accountCode: '1100',
  });
  expect(bank.statusCode, bank.body).toBe(200);
  holdingBank = bank.json().bankAccount.id;
  stopListening = listenForSupplierPayments();
});

afterAll(() => stopListening());

describe('a purchase whose text names no supplier', () => {
  it('waits with a suggestion from its mail, and is named and planned once its payment is stored', async () => {
    const bill = { number: '26100042', day: '2026-03-02' };
    const id = await arrives(bill);
    expect(await row(id)).toMatchObject({ status: 'needs_review', counterpartyId: null });
    expect((await row(id)).fields.supplier.name).toBeNull();
    expect(await openQuestions(id)).toContain('check_fields');

    // Its mail and file name alone make a suggestion, read live from the minor that knows it.
    const page = await get(id);
    expect(page.supplierHint).toMatchObject({ name: 'Fibrelink', from: 'mail', payment: null });
    expect(page.supplierHint.domain).toBe('fibrelink.example');
    expect((await get(id, MINOR - 1)).supplierHint).toBeUndefined();
    const item = await todoItemOf(id);
    expect(item.whoFrom).toMatchObject({ hint: { name: 'Fibrelink', from: 'mail' } });
    expect((await todoItemOf(id, MINOR - 1)).whoFrom).toBeUndefined();

    await statement(await payment(bill, '2026-03-20'));
    const named = await row(id);
    expect(named.fields.supplier.name).toBe('Fibrelink B.V.');
    expect(named.counterpartyId).not.toBeNull();
    expect(named.status).toBe('ready');
    expect(await openQuestions(id)).toEqual([]);
    const evidence = named.evidence['supplier.name'];
    expect(evidence?.source).toBe('payment');
    expect(evidence?.text).toContain('26100042');
    expect(evidence?.text).not.toContain('NL20INGB');

    // An app from before reads the name without the evidence it doesn't know.
    expect((await get(id)).dossier.evidence['supplier.name']?.source).toBe('payment');
    const older = await get(id, MINOR - 1);
    expect(older.dossier.fields.supplier.name).toBe('Fibrelink B.V.');
    expect(older.dossier.evidence['supplier.name']).toBeUndefined();
  });

  it('is named when it arrives after its payment', async () => {
    const bill = { number: '26100043', day: '2026-04-02' };
    await payment(bill, '2026-04-03');
    const id = await arrives(bill);
    const named = await row(id);
    expect(named.fields.supplier.name).toBe('Fibrelink B.V.');
    expect(named.evidence['supplier.name']?.source).toBe('payment');
    expect(named.status).toBe('ready');
  });

  it('stays waiting when two payments could be it', async () => {
    const bill = { number: '26100044', day: '2026-05-02', gross: 7_260 };
    const id = await arrives(bill);
    await statement(await payment(bill, '2026-05-10'), await payment(bill, '2026-05-11'));
    expect((await row(id)).fields.supplier.name).toBeNull();
    expect((await get(id)).supplierHint).toMatchObject({ from: 'mail' });
  });

  it('never takes the name of a payee a payment provider collected for', async () => {
    const bill = { number: '26100051', day: '2026-05-04', gross: 8_470 };
    const id = await arrives(bill);
    await statement(await payment(bill, '2026-05-12', 'Fibrelink via Stichting Mollie Payments'));
    expect((await row(id)).fields.supplier.name).toBeNull();
    expect((await get(id)).supplierHint).toMatchObject({ from: 'mail' });
  });

  it('is named by the hourly round when its payment came in before the update, and only once', async () => {
    const bill = { number: '26100045', day: '2026-06-02' };
    const id = await arrives(bill);
    // Stored without the listener, as before the update.
    await payment(bill, '2026-06-15');
    expect((await row(id)).fields.supplier.name).toBeNull();
    expect(await fillSuppliersEverywhere(t.services)).toBeGreaterThanOrEqual(1);
    expect((await row(id)).fields.supplier.name).toBe('Fibrelink B.V.');
    const version = (await row(id)).version;
    await fillSuppliersEverywhere(t.services);
    expect((await row(id)).version).toBe(version);
  });

  it('never takes the place of a name the owner gave', async () => {
    const bill = { number: '26100046', day: '2026-07-02' };
    const id = await arrives(bill);
    const now = await row(id);
    const typed = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId: id,
      expectedVersion: now.version,
      fields: { ...now.fields, supplier: { ...now.fields.supplier, name: 'Example Fibre Services' } },
    });
    expect(typed.status).toBe('ok');
    await statement(await payment(bill, '2026-07-10'));
    expect((await row(id)).fields.supplier.name).toBe('Example Fibre Services');
    expect((await row(id)).evidence['supplier.name']?.source).toBe('person');
  });
});

describe('copies without a supplier', () => {
  it('end as one live dossier once their payment names the oldest', async () => {
    const bill = { number: '26100047', day: '2026-08-02' };
    const first = await arrives(bill);
    const second = await arrives({ ...bill, text: `Factuur (kopie)\nFactuurnummer ${bill.number}` });
    expect((await row(second)).status).toBe('needs_review');
    await statement(await payment(bill, '2026-08-12'));
    expect(await row(first)).toMatchObject({ status: 'ready', duplicateOf: null });
    expect(await row(second)).toMatchObject({ status: 'duplicate', duplicateOf: first });
    const live = await t.services.db
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.invoiceNumberNorm, (await row(first)).invoiceNumberNorm as string),
          inArray(financeDossiers.status, ['new', 'needs_review', 'ready', 'proposed', 'booked']),
        ),
      );
    expect(live.map((l) => l.id)).toEqual([first]);
  });

  it('settle by themselves when the same text came twice, and stay quiet when the original is named', async () => {
    const bill = { number: '26100048', day: '2026-09-02' };
    const first = await arrives(bill);
    const again = await arrives(bill);
    expect(await row(again)).toMatchObject({ status: 'duplicate', duplicateOf: first });
    expect(await openQuestions(again)).toEqual([]);
    await statement(await payment(bill, '2026-09-12'));
    expect((await row(first)).status).toBe('ready');
    expect(await row(again)).toMatchObject({ status: 'duplicate', duplicateOf: first });
    expect(await openQuestions(again)).toEqual([]);
  });

  it('ask “Which business?” once in staging, the copy following its original', async () => {
    const bill = { number: '26100049', day: '2026-10-02', home: true };
    const first = await arrives(bill);
    const again = await arrives(bill);
    expect(await row(first)).toMatchObject({ status: 'needs_review', adminId: null });
    expect(await openQuestions(first)).toContain('choose_administration');
    expect(await row(again)).toMatchObject({ status: 'duplicate', duplicateOf: first, adminId: null });
    expect(await openQuestions(again)).toEqual([]);

    const routed = await call('POST', `/dossiers/${first}/route`, {
      expectedVersion: (await row(first)).version,
      administrationId: holding,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    expect(await row(again)).toMatchObject({ status: 'duplicate', duplicateOf: first, adminId: holding });
    expect(await openQuestions(again)).toEqual([]);
  });

  it('make a nameless copy of the same text that waited before the update the original’s copy in the round', async () => {
    const bill = {
      number: '26100050',
      day: '2026-11-02',
      sender: 'billing@example.com',
      fileName: 'scan.pdf',
    };
    const first = await arrives(bill);
    const again = await arrives(bill);
    // As before the update: both wait, neither a copy.
    await t.services.db
      .update(financeDossiers)
      .set({ status: 'needs_review', duplicateOf: null })
      .where(eq(financeDossiers.id, again));
    await t.services.db.delete(financeQuestions).where(eq(financeQuestions.dossierId, again));
    await fillSuppliersEverywhere(t.services);
    expect(await row(again)).toMatchObject({ status: 'duplicate', duplicateOf: first });
    expect(await row(first)).toMatchObject({ status: 'needs_review', duplicateOf: null });
  });
});
