/**
 * Which invoice a credit note reduces (`booking/facts.ts` `creditItem`, docs/architecture/finance.md): the one the owner
 * linked it to, not the number its file names; a link that can't settle its invoice safely makes the dossier ask before
 * any draft, and a draft that names another item never posts. Needs Postgres: dossiers, questions, drafts and the open
 * items they post are rows, written through the commit pipeline, and the open items are sums over the journal.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor, normalizeInvoiceNumber } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { draftReadyDossiers, listenForReadyDossiers } from './dossiers';
import { openItems } from './facts';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let acme = '';
let other = '';
let stopListening = () => {};

const db = () => t.services.db;
const now = () => new Date();

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const approve = async (proposalId: string) => {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  return call('POST', `/proposals/${proposalId}/approve`, {
    expectedVersion: row?.version ?? 1,
    idempotencyKey: `approve-${proposalId}-${row?.version ?? 1}`,
  });
};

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

/** An invoice of €121 (€100 and €21 VAT), or a credit note of €24.20 (€20 and €4.20) naming `credited`. */
function fields(number: string, credited: string | null = null): InvoiceFields {
  const empty = emptyInvoiceFields();
  const [net, vat] = credited ? [2000, 420] : [10000, 2100];
  return {
    ...empty,
    documentType: credited ? 'credit_note' : 'invoice',
    currency: 'EUR',
    invoiceNumber: number,
    creditedInvoiceNumber: credited,
    issueDate: '2026-11-10',
    supplier: { ...empty.supplier, name: 'Acme Supplies B.V.' },
    totalNet: net,
    totalVat: vat,
    totalGross: net + vat,
    vat: [{ vatCode: null, rate: '21', base: net, vat }],
  };
}

async function seedDossier(
  kind: 'purchase_invoice' | 'purchase_credit_note',
  values: InvoiceFields,
  extra: { counterpartyId?: string; relatedDossierId?: string | null } = {},
): Promise<string> {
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
  const counterpartyId = extra.counterpartyId ?? acme;
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      kind,
      status: 'ready',
      fields: values,
      counterpartyId,
      invoiceNumberNorm: normalizeInvoiceNumber(values.invoiceNumber),
      relatedDossierId: extra.relatedDossierId ?? null,
      createdAt: now(),
      updatedAt: now(),
    });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId, role: 'pdf', createdAt: now() });
  return dossierId;
}

/** The live draft of a dossier, made by whom and the items its payables lines name. */
async function liveDraft(dossierId: string) {
  await t.services.background.settle();
  const rows = await db()
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
  if (rows.length > 1) throw new Error('more than one live draft');
  const row = rows[0];
  return row ? { id: row.id, items: row.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : [])) } : null;
}

/** A ready invoice, drafted by booking and posted. */
async function bookedInvoice(number: string, counterpartyId = acme): Promise<string> {
  const id = await seedDossier('purchase_invoice', fields(number), { counterpartyId });
  await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [id] });
  const draft = await liveDraft(id);
  if (!draft) throw new Error('no draft');
  const posted = await approve(draft.id);
  expect(posted.statusCode, posted.body).toBe(200);
  return id;
}

/** The item key an invoice of Acme's opens. */
function itemOf(number: string): string {
  const ref = itemRefFor(acme, number);
  if (!ref) throw new Error('no item');
  return ref;
}

/** What is open on each of these items (zero once settled). */
async function open(...refs: string[]): Promise<number[]> {
  const items = await openItems(db(), [holding], { side: 'payable' });
  return refs.map((ref) => items.find((i) => i.itemRef === ref)?.open ?? 0);
}

/** The whole of an invoice's item paid from the cash account, by the owner's own entry. */
async function payInCash(item: string) {
  const payment = await call('POST', '/proposals', {
    administrationId: holding,
    kind: 'memorial',
    entryDate: '2026-11-12',
    description: 'Paid in cash',
    counterpartyId: acme,
    invoiceNumber: null,
    dossierId: null,
    lines: [line('1600', 12100, 0, { itemRef: item, counterpartyId: acme }), line('1000', 0, 12100)],
  });
  expect(payment.statusCode, payment.body).toBe(201);
  expect((await approve(payment.json().proposal.id)).statusCode).toBe(200);
  expect(await open(item)).toEqual([0]);
}

async function dossierView(id: string) {
  await t.services.background.settle();
  const got = await call('GET', `/dossiers/${id}`);
  expect(got.statusCode, got.body).toBe(200);
  return got.json().dossier as {
    version: number;
    status: string;
    relatedDossierId: string | null;
    questions: { reason: string; status: string }[];
  };
}

const openReasons = (d: { questions: { reason: string; status: string }[] }) =>
  d.questions.filter((q) => q.status === 'open').map((q) => q.reason);

async function act(id: string, body: Record<string, unknown>) {
  const at = await dossierView(id);
  return call('POST', `/dossiers/${id}/act`, { expectedVersion: at.version, ...body });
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
  acme = newId('financeCounterparty');
  other = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values([
      {
        id: acme,
        burrowId: TEST_BURROW_ID,
        name: 'Acme Supplies B.V.',
        nameNorm: 'acme supplies',
        country: 'NL',
        defaultAccountCode: { [holding]: '4220' },
        createdAt: now(),
        updatedAt: now(),
      },
      {
        id: other,
        burrowId: TEST_BURROW_ID,
        name: 'Example Trading B.V.',
        nameNorm: 'example trading',
        country: 'NL',
        defaultAccountCode: { [holding]: '4220' },
        createdAt: now(),
        updatedAt: now(),
      },
    ]);
  // Booking drafts a dossier that became ready, as on a running box.
  stopListening = listenForReadyDossiers();
});

afterAll(() => stopListening());

describe('a credit note linked to an invoice', () => {
  it('reduces the invoice the owner linked it to, not the one its file names', async () => {
    const first = await bookedInvoice('LNK/A01');
    const second = await bookedInvoice('LNK/A02');
    const [firstItem, secondItem] = [itemOf('LNK/A01'), itemOf('LNK/A02')];
    expect(await open(firstItem, secondItem)).toEqual([12100, 12100]);

    // Whombat linked it by the number it names, and drafted it on that invoice.
    const note = await seedDossier('purchase_credit_note', fields('LNK/C01', 'LNK/A01'), {
      relatedDossierId: first,
    });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    expect((await liveDraft(note))?.items).toEqual([firstItem]);

    // The owner's yes to the assistant's card links it to the second: the draft is made again on that one.
    const linked = await act(note, { action: 'link', relatedDossierId: second });
    expect(linked.statusCode, linked.body).toBe(200);
    const draft = await liveDraft(note);
    expect(draft?.items).toEqual([secondItem]);
    const posted = await approve(draft?.id ?? '');
    expect(posted.statusCode, posted.body).toBe(200);
    expect(await open(firstItem, secondItem)).toEqual([12100, 12100 - 2420]);
    // The number the file names stays on it as what the document says.
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, note));
    expect(row?.fields.creditedInvoiceNumber).toBe('LNK/A01');
  });

  it('never posts a draft that names another item than its linked invoice’s', async () => {
    const first = await bookedInvoice('LNK/B01');
    const second = await bookedInvoice('LNK/B02');
    const [firstItem, secondItem] = [itemOf('LNK/B01'), itemOf('LNK/B02')];
    const note = await seedDossier('purchase_credit_note', fields('LNK/C02', 'LNK/B01'), {
      relatedDossierId: second,
    });
    // The owner's own draft (the assistant's alike) on the number the file names.
    const own = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'credit_note',
      entryDate: '2026-11-10',
      description: 'Booked by hand',
      counterpartyId: acme,
      invoiceNumber: 'LNK/C02',
      dossierId: note,
      lines: [
        line('4220', 0, 2000, { vatCode: 'nl_high', vatRate: '21', vatBase: -2000 }),
        line('1520', 0, 420, { vatCode: 'nl_high', vatRate: '21', vatBase: -2000 }),
        line('1600', 2420, 0, { itemRef: firstItem, counterpartyId: acme }),
      ],
    });
    expect(own.statusCode, own.body).toBe(201);
    const refused = await approve(own.json().proposal.id);
    expect(refused.json().error.details.code).toBe('draft_outdated');
    expect(await open(firstItem, secondItem)).toEqual([12100, 12100]);
    // A link changed under the owner's own draft is refused until they reject it.
    const relink = await act(note, { action: 'link', relatedDossierId: first });
    expect(relink.json().error.details.code).toBe('has_draft');
  });

  it('asks the owner before any draft when the linked invoice is another supplier’s, then carries on', async () => {
    const own = await bookedInvoice('LNK/D01');
    const theirs = await bookedInvoice('LNK/D02', other);
    const note = await seedDossier('purchase_credit_note', fields('LNK/C03', 'LNK/D01'), {
      relatedDossierId: own,
    });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    expect((await liveDraft(note))?.items).toEqual([itemOf('LNK/D01')]);

    const linked = await act(note, { action: 'link', relatedDossierId: theirs });
    expect(linked.statusCode, linked.body).toBe(200);
    const asking = await dossierView(note);
    expect(asking.status).toBe('needs_review');
    expect(openReasons(asking)).toEqual(['credit_link']);
    expect(await liveDraft(note)).toBeNull();
    // The owner's yes on the fields doesn't book it on another supplier's invoice: the question stays as it was.
    expect((await act(note, { action: 'ready' })).statusCode).toBe(200);
    expect(openReasons(await dossierView(note))).toEqual(['credit_link']);
    const asked = await db()
      .select({ status: financeQuestions.status })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, note), eq(financeQuestions.reason, 'credit_link')));
    expect(asked.map((q) => q.status)).toEqual(['open']);
    expect(await liveDraft(note)).toBeNull();

    const back = await act(note, { action: 'link', relatedDossierId: own });
    expect(back.statusCode, back.body).toBe(200);
    expect(openReasons(await dossierView(note))).toEqual([]);
    expect((await liveDraft(note))?.items).toEqual([itemOf('LNK/D01')]);
  });

  it('asks when its invoice is paid, and books it there once the owner says so', async () => {
    const paid = await bookedInvoice('LNK/E01');
    const item = itemOf('LNK/E01');
    await payInCash(item);

    const note = await seedDossier('purchase_credit_note', fields('LNK/C04', 'LNK/E01'), {
      relatedDossierId: paid,
    });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    expect(await liveDraft(note)).toBeNull();
    expect(openReasons(await dossierView(note))).toEqual(['credit_link']);

    // “The fields are right”: the other side owes the money back, on that invoice's item.
    expect((await act(note, { action: 'ready' })).statusCode).toBe(200);
    const draft = await liveDraft(note);
    expect(draft?.items).toEqual([item]);
    expect((await approve(draft?.id ?? '')).statusCode).toBe(200);
    expect(await open(item)).toEqual([-2420]);
    const [answered] = await db()
      .select({ status: financeQuestions.status })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, note), eq(financeQuestions.reason, 'credit_link')));
    expect(answered?.status).toBe('answered');
  });
});

describe('a credit note drafted before its invoice was paid', () => {
  it('isn’t posted on the paid invoice: the draft is outdated', async () => {
    const invoice = await bookedInvoice('LNK/G01');
    const item = itemOf('LNK/G01');
    const note = await seedDossier('purchase_credit_note', fields('LNK/C06', 'LNK/G01'), {
      relatedDossierId: invoice,
    });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    const draft = await liveDraft(note);
    expect(draft?.items).toEqual([item]);
    await payInCash(item);
    const refused = await approve(draft?.id ?? '');
    expect(refused.json().error.details.code).toBe('draft_outdated');
    expect(await open(item)).toEqual([0]);
  });
});

describe('a credit note without a link', () => {
  it('books on the invoice its file names, as before', async () => {
    await bookedInvoice('LNK/F01');
    const item = itemOf('LNK/F01');
    const note = await seedDossier('purchase_credit_note', fields('LNK/C05', 'LNK/F01'));
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    const draft = await liveDraft(note);
    expect(draft?.items).toEqual([item]);
    expect((await approve(draft?.id ?? '')).statusCode).toBe(200);
    expect(await open(item)).toEqual([12100 - 2420]);
  });
});
