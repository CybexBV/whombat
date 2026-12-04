/**
 * Copies Finance settles by itself (`copies.ts`, docs/architecture/finance.md): an invoice and its payment receipt from
 * one mail become one live invoice and its copy, whichever came first, without a question; copies an older reader left
 * under one cut number put themselves right in the hourly round, once; a person's copy and an accepted pair stay as
 * they are; a booked receipt keeps its place; and an original whose number changes takes its asking copies along.
 * Needs Postgres: the one-live-invoice rule is a unique index that every swap must keep happy inside one transaction,
 * questions are rows, and every change goes through the commit pipeline.
 */
import { type InvoiceFields, type InvoiceParty, type JsonObject, newId } from '@whombat/core';
import { emptyInvoiceFields, normalizeInvoiceNumber } from '@whombat/core/finance';
import { and, eq, like, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PdfRead } from '../../connectors/pdf-read';
import {
  events,
  financeAcceptedTwinPairs,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { minimalPdfPages } from '../../test/pdf';
import { sessionFor } from '../../test/tokens';
import { financeArchive, storeDocument } from '../archive';
import { draftStrandedDossiers } from '../booking/dossiers';
import { onFinanceHook } from '../hooks';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { financeUpdateDossierFields } from './commands';
import { copyState } from './copies';
import { planCopiesAgain } from './copies-again';
import { financeStoreExtraction } from './intake';
import { copyPlanChanges } from './plan';
import { readStoredAgain } from './read-again';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let shop = '';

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
  name: 'test_store_mailed_copy',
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

const SHOP = {
  ...HOLDING,
  name: 'Shop',
  legalName: 'Voorbeeld Winkel B.V.',
  registrationId: '00099981',
  vatId: 'NL000099981B01',
  addresses: [{ street: 'Voorbeeldstraat 2', postcode: '1012 BB', city: 'Amsterdam', country: 'NL' }],
};

/** A routing whose own evidence names no business. */
const NO_EVIDENCE = {
  decision: 'ask' as const,
  rule: null,
  evidence: [],
  candidates: [] as string[],
  reason: 'no_evidence' as const,
};

/** What Finance read of one document: its number and day, whether it is the payment receipt, and its pages. */
interface Read {
  number: string | null;
  day: string;
  receipt?: boolean;
  gross?: number;
  extra?: string;
  home?: boolean;
  /** An invoice that prints when and how much was paid, as a paid one may. */
  paid?: boolean;
  /** A credit note for this invoice number. */
  credits?: string;
  /** Its page texts, and how many pages the file has (default: one page, read whole). */
  pages?: string[];
  pageCount?: number;
  /** Who sent it (default the same supplier as the others); `supplierVat` its VAT id, `nameless` without its name. */
  supplier?: string;
  supplierVat?: string;
  nameless?: boolean;
  /** Whom it is to, as printed (default the holding, or the owner at home). */
  buyer?: Partial<InvoiceParty>;
  /** The businesses its mail was read for (default the holding). */
  adminIds?: string[];
  /** The invoice's first line (default “Invoice”). */
  head?: string;
}

/** A month's invoice of a supplier that bills through a payment provider, as read. */
function fields(o: Read): InvoiceFields {
  const empty = emptyInvoiceFields();
  const gross = o.gross ?? 18000;
  const vat = Math.round((gross * 21) / 121);
  return {
    ...empty,
    documentType: o.credits ? 'credit_note' : 'invoice',
    creditedInvoiceNumber: o.credits ?? null,
    invoiceNumber: o.number,
    issueDate: o.day,
    currency: 'EUR',
    supplier: {
      ...empty.supplier,
      name: o.nameless ? null : (o.supplier ?? 'Example Cloud B.V.'),
      vatId: o.supplierVat ?? null,
    },
    // Sent to the owner at home, it names no business: it waits for the owner to say which.
    buyer: {
      ...empty.buyer,
      ...(o.home ? { name: 'J. Jansen' } : { name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' }),
      ...o.buyer,
    },
    totalNet: gross - vat,
    totalVat: vat,
    totalGross: gross,
    vat: [{ vatCode: null, rate: '21', base: gross - vat, vat }],
  };
}

/** Page 1 as the payment provider prints it: the invoice says what is due, the receipt what was paid. */
const page = (o: Read) =>
  o.receipt
    ? `Receipt from Example Cloud B.V.\nReceipt #${o.number}-R\nInvoice number ${o.number}\nDate paid ${o.day}\nAmount paid €180.00`
    : `${o.head ?? 'Invoice'}\nExample Cloud B.V.\nInvoice number ${o.number ?? ''}\nDate of issue ${o.day}\nAmount due €180.00${
        o.paid ? `\nDate paid ${o.day}\nAmount paid €180.00` : ''
      }${o.extra ?? ''}`;

let sent = 0;

/**
 * A document that came in `messageId`, read by Finance as `read` says (its number, day and whether it is the payment
 * receipt); `extractor` as an older reader would have stamped it. Returns the dossier id.
 */
async function arrives(messageId: string, read: Read, extractor = 'pdf-text-8'): Promise<string> {
  sent++;
  const name = `${read.receipt ? 'Receipt' : 'Invoice'}-${sent}.pdf`;
  const staged = await financeArchive(t.services).stage(
    [minimalPdfPages([[name, messageId, String(sent)]])],
    name,
  );
  const ref = { connectionId: 'con_copytest0001', messageId, adminIds: read.adminIds ?? [holding], name };
  const stored = await t.commit(IDS.mara, storeMailed, {
    staged: staged.staged,
    mediaType: staged.mediaType,
    name,
    ref,
  });
  if (stored.status !== 'ok') throw new Error('not stored');
  const documentId = stored.result;
  const actorId = await financePrincipal.ensure(t.services, TEST_BURROW_ID);
  const done = await t.services.pipeline.commit(
    financeStoreExtraction,
    {
      documentId,
      format: 'pdf',
      fields: fields(read),
      evidence: {},
      pages: read.pages ?? [page(read)],
      pageCount: read.pageCount ?? read.pages?.length ?? 1,
      problem: null,
      extractor,
    },
    { burrowId: TEST_BURROW_ID, actorId },
  );
  if (done.status !== 'ok' || !done.result.dossierId) throw new Error('not read');
  return done.result.dossierId;
}

async function row(id: string) {
  const [found] = await t.services.db.select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (!found) throw new Error('no dossier');
  return found;
}

async function copyQuestions(id: string) {
  return t.services.db
    .select()
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, id), eq(financeQuestions.reason, 'possible_duplicate')));
}

const openCopyQuestion = async (id: string) => (await copyQuestions(id)).some((q) => q.status === 'open');

/** The reasons of a dossier's open questions. */
const openQuestions = async (id: string) =>
  (
    await t.services.db
      .select({ reason: financeQuestions.reason })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, id), eq(financeQuestions.status, 'open')))
  ).map((q) => q.reason);

async function drafts(id: string) {
  return t.services.db
    .select({ id: financeProposals.id, status: financeProposals.status })
    .from(financeProposals)
    .where(eq(financeProposals.dossierId, id));
}

const live = async (id: string) => (await drafts(id)).filter((p) => p.status === 'draft');

/** The owner acts on a dossier at its version now. */
const act = async (id: string, body: Record<string, unknown>) =>
  call('POST', `/dossiers/${id}/act`, { expectedVersion: (await row(id)).version, ...body });

/** The owner answers “Which business?”. */
const route = async (id: string, administrationId: string) =>
  call('POST', `/dossiers/${id}/route`, { expectedVersion: (await row(id)).version, administrationId });

/** The owner corrects a dossier's fields. */
async function edit(id: string, change: Partial<InvoiceFields>) {
  const now = await row(id);
  const done = await t.services.pipeline.commit(
    financeUpdateDossierFields,
    { dossierId: id, expectedVersion: now.version, fields: { ...now.fields, ...change } },
    { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
  );
  expect(done.status).toBe('ok');
}

/** The owner changes a dossier's kind on its page, its fields as they are. */
async function setKind(id: string, kind: string) {
  const now = await row(id);
  const done = await t.services.pipeline.commit(
    financeUpdateDossierFields,
    { dossierId: id, expectedVersion: now.version, kind, fields: now.fields },
    { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
  );
  expect(done.status).toBe('ok');
}

/** An invoice and its payment receipt from one mail, the invoice first: the receipt its quiet copy. */
async function pair(mail: string, number: string, supplier?: string) {
  const invoice = await arrives(mail, { number, day: '2026-07-01', supplier });
  const receipt = await arrives(mail, { number, day: '2026-07-03', receipt: true, supplier });
  expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
  expect(await openCopyQuestion(receipt)).toBe(false);
  return { invoice, receipt };
}

/** Booking drafts the ready dossiers, as after a restart (its listener isn't running here). */
async function draftReady() {
  await draftStrandedDossiers(t.services, TEST_BURROW_ID);
  await t.services.background.settle();
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', HOLDING);
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;
  const other = await call('POST', '/administrations', SHOP);
  expect(other.statusCode, other.body).toBe(201);
  shop = other.json().administration.id;
});

describe('an invoice and its payment receipt in one mail', () => {
  it('keep the invoice, the receipt its copy without a question, when the invoice came first', async () => {
    const invoice = await arrives('<m-0101@example.com>', { number: 'ACME-0101', day: '2026-03-02' });
    const receipt = await arrives('<m-0101@example.com>', {
      number: 'ACME-0101',
      day: '2026-03-04',
      receipt: true,
    });
    expect(await row(invoice)).toMatchObject({ status: 'ready', duplicateOf: null, adminId: holding });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await openCopyQuestion(receipt)).toBe(false);
    const [kept] = await copyQuestions(receipt);
    expect(kept).toMatchObject({ status: 'withdrawn', answeredBy: null });
    expect(kept?.answer).toMatchObject({ duplicate: true, automatic: 'same_mail', of: invoice });

    await draftReady();
    expect(await live(invoice)).toHaveLength(1);
    expect(await live(receipt)).toHaveLength(0);
  });

  it('let the invoice take the place of a receipt that came first, its draft going too', async () => {
    const receipt = await arrives('<m-0102@example.com>', {
      number: 'ACME-0102',
      day: '2026-03-04',
      receipt: true,
    });
    await draftReady();
    expect(await row(receipt)).toMatchObject({ status: 'proposed' });
    expect(await live(receipt)).toHaveLength(1);

    const invoice = await arrives('<m-0102@example.com>', { number: 'ACME-0102', day: '2026-03-02' });
    expect(await row(invoice)).toMatchObject({ status: 'ready', duplicateOf: null });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await openCopyQuestion(receipt)).toBe(false);
    expect(await openCopyQuestion(invoice)).toBe(false);
    expect(await live(receipt)).toHaveLength(0);

    await draftReady();
    expect(await live(invoice)).toHaveLength(1);
  });

  it('ask which business once when they wait for one, and the copy stays quiet once it is placed', async () => {
    const invoice = await arrives('<m-0104@example.com>', {
      number: 'ACME-0104',
      day: '2026-03-02',
      home: true,
    });
    const receipt = await arrives('<m-0104@example.com>', {
      number: 'ACME-0104',
      day: '2026-03-04',
      receipt: true,
      home: true,
    });
    expect(await row(invoice)).toMatchObject({ adminId: null, status: 'needs_review' });
    expect(await row(receipt)).toMatchObject({ adminId: null, status: 'duplicate', duplicateOf: invoice });
    expect(await openCopyQuestion(receipt)).toBe(false);
    const placed = await call('POST', `/dossiers/${invoice}/route`, {
      expectedVersion: (await row(invoice)).version,
      administrationId: holding,
    });
    expect(placed.statusCode, placed.body).toBe(200);
    expect(await row(invoice)).toMatchObject({ adminId: holding });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    const asked = await t.services.db
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, receipt), eq(financeQuestions.status, 'open')));
    expect(asked).toEqual([]);
  });

  it('still ask when the receipt says another amount', async () => {
    const invoice = await arrives('<m-0103@example.com>', { number: 'ACME-0103', day: '2026-03-02' });
    const receipt = await arrives('<m-0103@example.com>', {
      number: 'ACME-0103',
      day: '2026-03-04',
      receipt: true,
      gross: 354,
    });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await openCopyQuestion(receipt)).toBe(true);
  });
});

describe('copies an older reader left under one cut number', () => {
  it('put themselves right in the round: each month live, its receipt its copy, once', async () => {
    // Mail is read newest first; the older reader cut every month's number to the account's.
    const cut = 'ACME0012';
    const months = [
      { mail: '<m-03@example.com>', number: 'ACME0012 0003', day: '2026-03-01', receiptFirst: false },
      { mail: '<m-02@example.com>', number: 'ACME0012 0002', day: '2026-02-01', receiptFirst: true },
      { mail: '<m-01@example.com>', number: 'ACME0012 0001', day: '2026-01-01', receiptFirst: false },
    ];
    const made: { invoice: string; receipt: string; number: string }[] = [];
    for (const m of months) {
      const pair: Record<string, string> = {};
      for (const receipt of m.receiptFirst ? [true, false] : [false, true])
        pair[receipt ? 'receipt' : 'invoice'] = await arrives(
          m.mail,
          { number: cut, day: m.day, receipt },
          'pdf-text-7',
        );
      made.push({ invoice: pair.invoice as string, receipt: pair.receipt as string, number: m.number });
    }
    const [march, february, january] = made as [(typeof made)[0], (typeof made)[0], (typeof made)[0]];
    expect(await row(february.invoice)).toMatchObject({ status: 'duplicate', duplicateOf: march.invoice });
    expect(await openCopyQuestion(january.receipt)).toBe(true);

    // An older release read them again with their whole numbers, and kept every copy where it was.
    for (const m of made)
      for (const id of [m.invoice, m.receipt]) {
        const before = await row(id);
        await t.services.db
          .update(financeDossiers)
          .set({
            fields: { ...before.fields, invoiceNumber: m.number },
            invoiceNumberNorm: normalizeInvoiceNumber(m.number),
            extractorVersion: 'pdf-text-8',
          })
          .where(eq(financeDossiers.id, id));
      }

    const first = await planCopiesAgain(t.services);
    expect(first.failed).toBe(0);
    expect(first.changed).toBeGreaterThan(0);
    // Each receipt's question closed by Finance's own answer counts as closed, so the owner's apps hear of it.
    const changes = await t.services.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, 'finance.dossier_changed'),
          sql`${events.payload}->>'dossierId' = ${january.receipt}`,
        ),
      );
    expect(changes.some((e) => Number(e.payload.questionsClosed) > 0)).toBe(true);
    for (const m of made) {
      expect(await row(m.invoice)).toMatchObject({ duplicateOf: null });
      expect(['ready', 'proposed']).toContain((await row(m.invoice)).status);
      expect(await row(m.receipt)).toMatchObject({ status: 'duplicate', duplicateOf: m.invoice });
      expect(await openCopyQuestion(m.invoice)).toBe(false);
      expect(await openCopyQuestion(m.receipt)).toBe(false);
    }
    const versions = await Promise.all(
      made.flatMap((m) => [m.invoice, m.receipt]).map(async (id) => (await row(id)).version),
    );

    expect(await planCopiesAgain(t.services)).toMatchObject({ changed: 0, failed: 0 });
    expect(
      await Promise.all(
        made.flatMap((m) => [m.invoice, m.receipt]).map(async (id) => (await row(id)).version),
      ),
    ).toEqual(versions);

    await draftReady();
    for (const m of made) {
      expect(await live(m.invoice)).toHaveLength(1);
      expect(await live(m.receipt)).toHaveLength(0);
    }
  });
});

describe('what Finance never changes by itself', () => {
  it('leaves a person’s “Yes, a copy”, a copy marked on its page and an accepted pair alone', async () => {
    // Another mail, other words: asks. The owner answers it is a copy.
    const original = await arrives('<m-0201@example.com>', { number: 'ACME-0201', day: '2026-04-01' });
    const asked = await arrives('<m-0202@example.com>', {
      number: 'ACME-0201',
      day: '2026-04-01',
      extra: '\nReminder',
    });
    expect(await openCopyQuestion(asked)).toBe(true);
    const yes = await call('POST', `/dossiers/${asked}/act`, {
      action: 'duplicate',
      expectedVersion: (await row(asked)).version,
      of: original,
    });
    expect(yes.statusCode, yes.body).toBe(200);

    // Marked a copy on its page, with no question open.
    const other = await arrives('<m-0203@example.com>', { number: 'ACME-0203', day: '2026-04-02' });
    const marked = await call('POST', `/dossiers/${other}/act`, {
      action: 'duplicate',
      expectedVersion: (await row(other)).version,
      of: original,
    });
    expect(marked.statusCode, marked.body).toBe(200);
    const [record] = await copyQuestions(other);
    expect(record).toMatchObject({ status: 'answered', answeredBy: IDS.mara });

    // A receipt the owner said is not a copy of the invoice with its number: an accepted pair.
    const invoice = await arrives('<m-0204@example.com>', { number: 'ACME-0204', day: '2026-04-03' });
    const paid = await arrives('<m-0205@example.com>', {
      number: 'ACME-0204',
      day: '2026-04-05',
      receipt: true,
    });
    await t.services.db.update(financeDossiers).set({ kind: 'receipt' }).where(eq(financeDossiers.id, paid));
    const keep = await call('POST', `/dossiers/${paid}/act`, {
      action: 'not_duplicate',
      expectedVersion: (await row(paid)).version,
    });
    expect(keep.statusCode, keep.body).toBe(200);
    const pairs = await t.services.db.select().from(financeAcceptedTwinPairs);
    expect(pairs.some((p) => [p.dossierAId, p.dossierBId].includes(paid))).toBe(true);

    const before = await Promise.all([asked, other, invoice, paid].map(row));
    await planCopiesAgain(t.services);
    // The original's number changes: the person's copies still stay theirs.
    const now = await row(original);
    const changed = await t.services.pipeline.commit(
      financeUpdateDossierFields,
      {
        dossierId: original,
        expectedVersion: now.version,
        fields: { ...now.fields, invoiceNumber: 'ACME-0299' },
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(changed.status).toBe('ok');
    const after = await Promise.all([asked, other, invoice, paid].map(row));
    expect(after.map((r) => [r.status, r.duplicateOf, r.version])).toEqual(
      before.map((r) => [r.status, r.duplicateOf, r.version]),
    );
  });

  it('keeps a booked receipt in its place: the invoice from its mail becomes its copy', async () => {
    const receipt = await arrives('<m-0301@example.com>', {
      number: 'ACME-0301',
      day: '2026-05-04',
      receipt: true,
    });
    await t.services.db
      .update(financeDossiers)
      .set({ status: 'booked' })
      .where(eq(financeDossiers.id, receipt));
    const invoice = await arrives('<m-0301@example.com>', { number: 'ACME-0301', day: '2026-05-02' });
    expect(await row(receipt)).toMatchObject({ status: 'booked', duplicateOf: null });
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', duplicateOf: receipt });
    expect(await openCopyQuestion(invoice)).toBe(false);
  });

  it('plans an asking copy again when its original’s number changes', async () => {
    const original = await arrives('<m-0401@example.com>', { number: 'ACME-0401', day: '2026-06-01' });
    const copy = await arrives('<m-0402@example.com>', {
      number: 'ACME-0401',
      day: '2026-06-01',
      extra: '\nSent again',
    });
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original });
    expect(await openCopyQuestion(copy)).toBe(true);
    // A reader reads the original's number again: the copy no longer says the same and is an invoice of its own.
    const before = await row(original);
    await t.services.db
      .update(financeDossiers)
      .set({
        fields: { ...before.fields, invoiceNumber: 'ACME-0400' },
        invoiceNumberNorm: normalizeInvoiceNumber('ACME-0400'),
      })
      .where(eq(financeDossiers.id, original));
    await planCopiesAgain(t.services);
    expect(await row(copy)).toMatchObject({ duplicateOf: null });
    expect((await row(copy)).status).not.toBe('duplicate');
    expect(await openCopyQuestion(copy)).toBe(false);
  });

  it('keeps a guess asking when the owner corrects only its original, and plans it once they correct it', async () => {
    const original = await arrives('<m-0403@example.com>', { number: 'ACME-0403', day: '2026-06-02' });
    const guess = await arrives('<m-0404@example.com>', {
      number: 'ACME-0403',
      day: '2026-06-02',
      extra: '\nSent again',
    });
    expect(await openCopyQuestion(guess)).toBe(true);
    await edit(original, { invoiceNumber: 'ACME-0413' });
    await planCopiesAgain(t.services);
    await draftReady();
    expect(await row(guess)).toMatchObject({ status: 'duplicate', duplicateOf: original });
    expect(await openCopyQuestion(guess)).toBe(true);
    expect(await drafts(guess)).toEqual([]);
    // The owner corrects the guess itself: it is planned from what it says now, an invoice of its own.
    await edit(guess, { invoiceNumber: 'ACME-0423' });
    expect(await row(guess)).toMatchObject({ duplicateOf: null, adminId: holding });
    expect(await openCopyQuestion(guess)).toBe(false);
  });
});

describe('a copy Finance settled follows its invoice and never goes live by itself', () => {
  it('stays a quiet copy when its invoice is made private or called not an invoice', async () => {
    // Another supplier: one the owner called private has its next invoices left alone.
    const a = await pair('<m-1001@example.com>', 'FOLLOW-1001', 'Example Hosting B.V.');
    const b = await pair('<m-1002@example.com>', 'FOLLOW-1002');
    expect((await act(a.invoice, { action: 'private' })).statusCode).toBe(200);
    expect((await act(b.invoice, { action: 'not_invoice' })).statusCode).toBe(200);
    await planCopiesAgain(t.services);
    await draftReady();
    for (const { invoice, receipt } of [a, b]) {
      expect(await row(invoice)).toMatchObject({ status: 'not_invoice' });
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
      expect(await openCopyQuestion(receipt)).toBe(false);
      expect(await drafts(receipt)).toEqual([]);
    }
  });

  it('moves with its invoice to another business', async () => {
    const { invoice, receipt } = await pair('<m-1003@example.com>', 'FOLLOW-1003');
    const moved = await route(invoice, shop);
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice, adminId: shop });
    expect(await openCopyQuestion(receipt)).toBe(false);
  });

  it('asks, still pointing at its invoice, once the invoice’s number is corrected', async () => {
    const { invoice, receipt } = await pair('<m-1004@example.com>', 'FOLLOW-1004');
    await edit(invoice, { invoiceNumber: 'FOLLOW-1094' });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await openCopyQuestion(receipt)).toBe(true);
    await planCopiesAgain(t.services);
    await draftReady();
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await drafts(receipt)).toEqual([]);
  });

  it('points past an invoice that became a copy of another one', async () => {
    const { invoice, receipt } = await pair('<m-1005@example.com>', 'FOLLOW-1005');
    const reissued = await arrives('<m-1006@example.com>', { number: 'FOLLOW-1005-B', day: '2026-07-02' });
    expect((await act(invoice, { action: 'duplicate', of: reissued })).statusCode).toBe(200);
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: reissued });
    // Another mail and number: not surely its copy, so it asks.
    expect(await openCopyQuestion(receipt)).toBe(true);
  });
});

describe('the hourly round', () => {
  it('reaches every copy in a bounded number of rounds, looking at no more than a batch', async () => {
    const pairs: { invoice: string; receipt: string }[] = [];
    for (const n of [1, 2, 3]) pairs.push(await pair(`<m-11${n}@example.com>`, `ROUND-110${n}`));
    // Copies that keep asking, which the round looks at first.
    for (const n of [1, 2, 3]) {
      await arrives(`<m-12${n}a@example.com>`, { number: `ROUND-120${n}`, day: '2026-07-05' });
      await arrives(`<m-12${n}b@example.com>`, {
        number: `ROUND-120${n}`,
        day: '2026-07-05',
        extra: '\nAgain',
      });
    }
    // An older release moved the invoices without taking their copies along.
    for (const p of pairs)
      await t.services.db
        .update(financeDossiers)
        .set({ adminId: shop })
        .where(eq(financeDossiers.id, p.invoice));
    // A mail's receipt and invoice that both keep asking: the receipt's turn takes its invoice along.
    const other = await arrives('<m-1230@example.com>', { number: 'ROUND-1230', day: '2026-07-06' });
    await arrives('<m-1231@example.com>', {
      number: 'ROUND-1230',
      day: '2026-07-06',
      receipt: true,
      gross: 900,
    });
    await arrives('<m-1231@example.com>', { number: 'ROUND-1230', day: '2026-07-06', extra: '\nAgain' });
    expect((await row(other)).status).not.toBe('duplicate');
    let rounds = 0;
    const followed = async () =>
      (await Promise.all(pairs.map(async (p) => (await row(p.receipt)).adminId))).every((a) => a === shop);
    while (!(await followed()) && rounds < 40) {
      const done = await planCopiesAgain(t.services, undefined, { batch: 2 });
      // A batch, and at most the invoice a receipt's turn takes along; the settled walk always gets a place.
      expect(done.looked).toBeLessThanOrEqual(3);
      expect(done.settled).toBeGreaterThanOrEqual(1);
      expect(done.failed).toBe(0);
      rounds++;
    }
    expect(await followed()).toBe(true);
    expect(rounds).toBeLessThan(40);
  });
});

describe('the same text', () => {
  it('asks when a page of either has no text, however alike their first pages are', async () => {
    const cover = 'Invoice\nExample Cloud B.V.\nInvoice number SCAN-0001\nAmount due €180.00';
    const first = await arrives('<m-1301@example.com>', {
      number: 'SCAN-0001',
      day: '2026-07-06',
      pages: [cover, ''],
    });
    const again = await arrives('<m-1302@example.com>', {
      number: 'SCAN-0001',
      day: '2026-07-06',
      pages: [cover, ''],
    });
    expect(await row(again)).toMatchObject({ status: 'duplicate', duplicateOf: first });
    expect(await openCopyQuestion(again)).toBe(true);
  });
});

describe('a paid invoice and its receipt', () => {
  it('keep the invoice, whichever arrived first, when the invoice prints what was paid', async () => {
    const invoice1 = await arrives('<m-1401@example.com>', {
      number: 'PAID-1401',
      day: '2026-07-07',
      paid: true,
    });
    const receipt1 = await arrives('<m-1401@example.com>', {
      number: 'PAID-1401',
      day: '2026-07-07',
      receipt: true,
    });
    const receipt2 = await arrives('<m-1402@example.com>', {
      number: 'PAID-1402',
      day: '2026-07-07',
      receipt: true,
    });
    const invoice2 = await arrives('<m-1402@example.com>', {
      number: 'PAID-1402',
      day: '2026-07-07',
      paid: true,
    });
    for (const [invoice, receipt] of [
      [invoice1, receipt1],
      [invoice2, receipt2],
    ] as const) {
      expect(await row(invoice)).toMatchObject({ status: 'ready', duplicateOf: null });
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    }
  });
});

describe('a person’s copy', () => {
  it('stays one when they correct a field of it', async () => {
    const original = await arrives('<m-1501@example.com>', { number: 'MINE-1501', day: '2026-07-08' });
    const other = await arrives('<m-1502@example.com>', { number: 'MINE-1502', day: '2026-07-08' });
    expect((await act(other, { action: 'duplicate', of: original })).statusCode).toBe(200);
    await edit(other, { dueDate: '2026-08-08' });
    expect(await row(other)).toMatchObject({ status: 'duplicate', duplicateOf: original });
    expect(await openCopyQuestion(other)).toBe(false);
  });
});

describe('one mail across waiting and placed', () => {
  it('settles the waiting receipt as the copy of its invoice placed later', async () => {
    const receipt = await arrives('<m-1601@example.com>', {
      number: 'SPLIT-1601',
      day: '2026-07-11',
      receipt: true,
      home: true,
    });
    expect(await row(receipt)).toMatchObject({ adminId: null, status: 'needs_review' });
    const invoice = await arrives('<m-1601@example.com>', { number: 'SPLIT-1601', day: '2026-07-10' });
    expect(await row(invoice)).toMatchObject({ adminId: holding, status: 'ready', duplicateOf: null });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice, adminId: holding });
    expect(await openQuestions(receipt)).toEqual([]);
  });

  it('lets a waiting invoice take its placed receipt’s place and business, whichever came first', async () => {
    const invoice1 = await arrives('<m-1602@example.com>', {
      number: 'SPLIT-1602',
      day: '2026-07-10',
      home: true,
    });
    const receipt1 = await arrives('<m-1602@example.com>', {
      number: 'SPLIT-1602',
      day: '2026-07-12',
      receipt: true,
    });
    const receipt2 = await arrives('<m-1603@example.com>', {
      number: 'SPLIT-1603',
      day: '2026-07-12',
      receipt: true,
    });
    const invoice2 = await arrives('<m-1603@example.com>', {
      number: 'SPLIT-1603',
      day: '2026-07-10',
      home: true,
    });
    for (const [invoice, receipt] of [
      [invoice1, receipt1],
      [invoice2, receipt2],
    ] as const) {
      expect(await row(invoice)).toMatchObject({ adminId: holding, status: 'ready', duplicateOf: null });
      expect(await row(receipt)).toMatchObject({
        status: 'duplicate',
        duplicateOf: invoice,
        adminId: holding,
      });
      expect(await openQuestions(invoice)).toEqual([]);
      expect(await openQuestions(receipt)).toEqual([]);
    }
    await draftReady();
    expect(await live(invoice1)).toHaveLength(1);
    expect(await live(receipt1)).toHaveLength(0);
  });
});

describe('Not a duplicate on a copy that waits for a business', () => {
  it('is refused for one kind and number, as for a placed copy', async () => {
    await arrives('<m-1701@example.com>', { number: 'WAIT-1701', day: '2026-07-13', home: true });
    const receipt = await arrives('<m-1701@example.com>', {
      number: 'WAIT-1701',
      day: '2026-07-14',
      receipt: true,
      home: true,
    });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', adminId: null });
    for (const action of ['not_duplicate', 'reopen']) {
      const refused = await act(receipt, { action });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.details.code).toBe('duplicate_number');
    }
  });

  it('keeps the owner’s word for a receipt of another kind: it is never settled as the copy again', async () => {
    const invoice = await arrives('<m-1702@example.com>', {
      number: 'WAIT-1702',
      day: '2026-07-13',
      home: true,
    });
    const receipt = await arrives('<m-1702@example.com>', {
      number: 'WAIT-1702',
      day: '2026-07-14',
      receipt: true,
      home: true,
    });
    await t.services.db
      .update(financeDossiers)
      .set({ kind: 'receipt' })
      .where(eq(financeDossiers.id, receipt));
    const kept = await act(receipt, { action: 'not_duplicate' });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(await row(receipt)).toMatchObject({ duplicateOf: null });
    expect((await row(receipt)).status).not.toBe('duplicate');
    await planCopiesAgain(t.services);
    expect((await route(invoice, holding)).statusCode).toBe(200);
    expect((await row(receipt)).status).not.toBe('duplicate');
  });
});

describe('a receipt whose business the owner chose', () => {
  it('still gives way to its invoice in that business', async () => {
    const receipt = await arrives('<m-1801@example.com>', {
      number: 'CHOSE-1801',
      day: '2026-07-16',
      receipt: true,
      home: true,
    });
    expect((await route(receipt, holding)).statusCode).toBe(200);
    await draftReady();
    expect(await live(receipt)).toHaveLength(1);
    const invoice = await arrives('<m-1801@example.com>', { number: 'CHOSE-1801', day: '2026-07-15' });
    expect(await row(invoice)).toMatchObject({ status: 'ready', duplicateOf: null });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await live(receipt)).toHaveLength(0);
  });
});

describe('a credit note', () => {
  it('linked to a receipt that gives way points to the invoice kept', async () => {
    const receipt = await arrives('<m-1901@example.com>', {
      number: 'ACME-1901',
      day: '2026-07-18',
      receipt: true,
    });
    const note = await arrives('<m-1902@example.com>', {
      number: 'ACME-1901-C',
      day: '2026-07-20',
      credits: 'ACME-1901',
    });
    expect(await row(note)).toMatchObject({ relatedDossierId: receipt });
    const changes = async () =>
      (
        await t.services.db
          .select({ id: events.id })
          .from(events)
          .where(
            and(eq(events.type, 'finance.dossier_changed'), sql`${events.payload}->>'dossierId' = ${note}`),
          )
      ).length;
    const before = await changes();
    const invoice = await arrives('<m-1901@example.com>', { number: 'ACME-1901', day: '2026-07-17' });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await row(note)).toMatchObject({ relatedDossierId: invoice });
    // Planned again with its new link, so the owner's apps hear of it and its link isn't asked about.
    expect(await changes()).toBeGreaterThan(before);
    expect(await openQuestions(note)).not.toContain('credit_link');
  });
});

describe('a copy that asks follows its invoice and never goes live by itself', () => {
  /** An invoice, and the same one sent again with other words: a copy that asks. */
  async function asked(n: string, supplier = 'Example Cloud B.V.') {
    const original = await arrives(`<m-21${n}a@example.com>`, {
      number: `ASK-21${n}`,
      day: '2026-08-03',
      supplier,
    });
    const copy = await arrives(`<m-21${n}b@example.com>`, {
      number: `ASK-21${n}`,
      day: '2026-08-03',
      supplier,
      extra: '\nSent again',
    });
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original });
    expect(await openCopyQuestion(copy)).toBe(true);
    return { original, copy };
  }

  it('when its invoice moves to another business, is made private, is called no invoice or set aside', async () => {
    const moved = await asked('1');
    const made = await asked('2', 'Example Mailings B.V.');
    const not = await asked('3');
    const aside = await asked('4');
    // Its own evidence names no business (an older release placed it beside its invoice): it moves with it.
    await t.services.db
      .update(financeDossiers)
      .set({ routing: { ...NO_EVIDENCE, candidates: [holding, shop] } })
      .where(eq(financeDossiers.id, moved.copy));
    expect((await route(moved.original, shop)).statusCode).toBe(200);
    expect((await act(made.original, { action: 'private' })).statusCode).toBe(200);
    expect((await act(not.original, { action: 'not_invoice' })).statusCode).toBe(200);
    // Put aside by Finance itself (an older release didn't take its copies along).
    await t.services.db
      .update(financeDossiers)
      .set({ status: 'not_invoice', setAsideAt: new Date() })
      .where(eq(financeDossiers.id, aside.original));
    await planCopiesAgain(t.services);
    await planCopiesAgain(t.services);
    await draftReady();
    expect(await row(moved.copy)).toMatchObject({ adminId: shop });
    // It keeps its own routing: the owner chose the invoice's business, not this one's.
    expect((await row(moved.copy)).routing).toMatchObject({ rule: null, reason: 'no_evidence' });
    for (const { original, copy } of [moved, made, not, aside]) {
      expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original });
      expect(await openCopyQuestion(copy)).toBe(true);
      expect(await drafts(copy)).toEqual([]);
    }
    // Corrected by the owner, it is an invoice of its own where its own routing puts it: waiting for a business.
    await edit(moved.copy, { invoiceNumber: 'ASK-2191' });
    expect(await row(moved.copy)).toMatchObject({ duplicateOf: null, adminId: null });
    expect(await openQuestions(moved.copy)).toContain('choose_administration');
  });

  it('stays in the business its own evidence names, asking across businesses', async () => {
    const { original, copy } = await asked('6');
    expect((await route(original, shop)).statusCode).toBe(200);
    await planCopiesAgain(t.services);
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: holding });
    expect(await openCopyQuestion(copy)).toBe(true);
    // Across businesses both may be invoices: the owner's *No, keep both* is taken.
    const kept = await act(copy, { action: 'not_duplicate' });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(await row(copy)).toMatchObject({ duplicateOf: null, adminId: holding });
  });

  it('stays where the owner’s edit of its buyer puts it', async () => {
    const both = { adminIds: [holding, shop] };
    const original = await arrives('<m-2107a@example.com>', {
      number: 'ASK-2107',
      day: '2026-08-03',
      ...both,
    });
    const copy = await arrives('<m-2107b@example.com>', {
      number: 'ASK-2107',
      day: '2026-08-03',
      extra: '\nSent again',
      ...both,
    });
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: holding });
    await edit(copy, {
      buyer: { ...(await row(copy)).fields.buyer, name: SHOP.legalName, vatId: SHOP.vatId },
    });
    await planCopiesAgain(t.services);
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: shop });
    expect(await openCopyQuestion(copy)).toBe(true);
  });

  it('stays where the owner placed it when its invoice moves, and goes live there once corrected', async () => {
    const original = await arrives('<m-2108a@example.com>', { number: 'ASK-2108', day: '2026-08-03' });
    const copy = await arrives('<m-2108b@example.com>', {
      number: 'ASK-2108',
      day: '2026-08-03',
      extra: '\nSent again',
      home: true,
    });
    expect(await row(copy)).toMatchObject({ adminId: null, duplicateOf: null });
    expect((await route(copy, holding)).statusCode).toBe(200);
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: holding });
    expect((await route(original, shop)).statusCode).toBe(200);
    await planCopiesAgain(t.services);
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: holding });
    expect(await openCopyQuestion(copy)).toBe(true);
    await edit(copy, { invoiceNumber: 'ASK-2118' });
    expect(await row(copy)).toMatchObject({ duplicateOf: null, adminId: holding });
  });
});

describe('a waiting invoice whose own evidence names another business', () => {
  // Sent to the owner at the shop's address: it may be the shop's, so it asks.
  const toShop = {
    home: true,
    buyer: {
      address: { street: 'Voorbeeldstraat 2', postcode: '1012 BB', city: 'Amsterdam', country: 'NL' },
    },
  };

  it('keeps asking which business, whichever came first, its receipt waiting with it', async () => {
    const both = [holding, shop];
    const invoice1 = await arrives('<m-2201@example.com>', {
      number: 'OWN-2201',
      day: '2026-08-04',
      ...toShop,
      adminIds: both,
    });
    expect(await row(invoice1)).toMatchObject({ adminId: null });
    expect((await row(invoice1)).routing?.candidates).toEqual([shop]);
    const receipt1 = await arrives('<m-2201@example.com>', {
      number: 'OWN-2201',
      day: '2026-08-05',
      receipt: true,
      adminIds: both,
    });
    const receipt2 = await arrives('<m-2202@example.com>', {
      number: 'OWN-2202',
      day: '2026-08-05',
      receipt: true,
      adminIds: both,
    });
    const invoice2 = await arrives('<m-2202@example.com>', {
      number: 'OWN-2202',
      day: '2026-08-04',
      ...toShop,
      adminIds: both,
    });
    await draftReady();
    for (const [invoice, receipt] of [
      [invoice1, receipt1],
      [invoice2, receipt2],
    ] as const) {
      expect(await row(invoice)).toMatchObject({ adminId: null, duplicateOf: null });
      expect(await openQuestions(invoice)).toContain('choose_administration');
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', adminId: null, duplicateOf: invoice });
      expect(await openQuestions(receipt)).toEqual([]);
      expect(await live(receipt)).toEqual([]);
    }
    // One answer places both, wherever the owner says.
    expect((await route(invoice1, shop)).statusCode).toBe(200);
    expect((await route(invoice2, holding)).statusCode).toBe(200);
    await draftReady();
    for (const [invoice, receipt, there] of [
      [invoice1, receipt1, shop],
      [invoice2, receipt2, holding],
    ] as const) {
      expect(await row(invoice)).toMatchObject({ adminId: there, duplicateOf: null });
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice, adminId: there });
      expect(await live(invoice)).toHaveLength(1);
      expect(await live(receipt)).toEqual([]);
    }
  });

  it('asks whether it is a copy of a booked receipt once the owner places it in another business', async () => {
    const receipt = await arrives('<m-2203@example.com>', {
      number: 'OWN-2203',
      day: '2026-08-05',
      receipt: true,
      adminIds: [holding, shop],
    });
    await t.services.db
      .update(financeDossiers)
      .set({ status: 'booked' })
      .where(eq(financeDossiers.id, receipt));
    const invoice = await arrives('<m-2203@example.com>', {
      number: 'OWN-2203',
      day: '2026-08-04',
      ...toShop,
      adminIds: [holding, shop],
    });
    expect(await row(invoice)).toMatchObject({ adminId: null, duplicateOf: null });
    expect((await route(invoice, shop)).statusCode).toBe(200);
    await draftReady();
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', duplicateOf: receipt, adminId: shop });
    expect(await openCopyQuestion(invoice)).toBe(true);
    expect(await drafts(invoice)).toEqual([]);
    expect(await row(receipt)).toMatchObject({ status: 'booked', adminId: holding });
    // The owner's yes is taken across businesses: the copy goes with its receipt.
    const yes = await act(invoice, { action: 'duplicate', of: receipt });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', duplicateOf: receipt, adminId: holding });
  });
});

describe('a waiting invoice never displaces its receipt into a collision', () => {
  it('beside a twin without a number in the receipt’s business, whichever came first', async () => {
    // A phone photo of the purchase, without a number, on the invoice's day.
    const photo1 = await arrives('<m-2301p@example.com>', { number: null, day: '2026-08-06' });
    const receipt1 = await arrives('<m-2301@example.com>', {
      number: 'BESIDE-2301',
      day: '2026-08-08',
      receipt: true,
    });
    expect(await row(receipt1)).toMatchObject({ duplicateOf: null, adminId: holding });
    const invoice1 = await arrives('<m-2301@example.com>', {
      number: 'BESIDE-2301',
      day: '2026-08-06',
      home: true,
    });
    expect(await row(invoice1)).toMatchObject({ status: 'duplicate', duplicateOf: photo1, adminId: holding });
    expect(await openCopyQuestion(invoice1)).toBe(true);
    expect((await row(receipt1)).status).not.toBe('duplicate');

    const photo2 = await arrives('<m-2302p@example.com>', { number: null, day: '2026-08-06' });
    const invoice2 = await arrives('<m-2302@example.com>', {
      number: 'BESIDE-2302',
      day: '2026-08-06',
      home: true,
    });
    const receipt2 = await arrives('<m-2302@example.com>', {
      number: 'BESIDE-2302',
      day: '2026-08-08',
      receipt: true,
    });
    expect((await row(photo2)).status).not.toBe('duplicate');
    expect((await row(receipt2)).status).not.toBe('duplicate');
    expect((await row(invoice2)).status).toBe('duplicate');
  });

  it('takes No, keep both about the photo: the receipt of its mail, nobody’s yet, gives way at once', async () => {
    const photo = await arrives('<m-2306p@example.com>', { number: null, day: '2026-08-16' });
    const receipt = await arrives('<m-2306@example.com>', {
      number: 'BESIDE-2306',
      day: '2026-08-18',
      receipt: true,
    });
    const invoice = await arrives('<m-2306@example.com>', {
      number: 'BESIDE-2306',
      day: '2026-08-16',
      home: true,
    });
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', duplicateOf: photo });
    const kept = await act(invoice, { action: 'not_duplicate' });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(await row(invoice)).toMatchObject({ duplicateOf: null, adminId: holding });
    expect((await row(invoice)).status).not.toBe('duplicate');
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect((await row(photo)).status).not.toBe('duplicate');
  });

  it('refuses No, keep both while a receipt that can’t give way has its number, naming that receipt', async () => {
    const photo = await arrives('<m-2305p@example.com>', { number: null, day: '2026-08-26' });
    const receipt = await arrives('<m-2305@example.com>', {
      number: 'BESIDE-2305',
      day: '2026-08-28',
      receipt: true,
    });
    const invoice = await arrives('<m-2305@example.com>', {
      number: 'BESIDE-2305',
      day: '2026-08-26',
      home: true,
    });
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', duplicateOf: photo });
    expect(await openCopyQuestion(invoice)).toBe(true);
    await t.services.db
      .update(financeDossiers)
      .set({ status: 'booked' })
      .where(eq(financeDossiers.id, receipt));
    const refused = await act(invoice, { action: 'not_duplicate' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'duplicate_number', dossierId: receipt });
    expect(refused.json().error.message).toContain('BESIDE-2305');
    expect(await openCopyQuestion(invoice)).toBe(true);
  });

  it('nor takes the place of a receipt the owner kept beside an invoice of its number', async () => {
    const receipt = await arrives('<m-2303@example.com>', {
      number: 'BESIDE-2303',
      day: '2026-08-08',
      receipt: true,
    });
    const other = await arrives('<m-2304@example.com>', { number: 'BESIDE-2303', day: '2026-08-07' });
    await t.services.db
      .update(financeDossiers)
      .set({ kind: 'receipt' })
      .where(eq(financeDossiers.id, receipt));
    expect((await act(other, { action: 'not_duplicate' })).statusCode).toBe(200);
    expect((await row(other)).status).not.toBe('duplicate');
    // Written live beside `other`, the invoice would break the one-live-invoice rule.
    const invoice = await arrives('<m-2303@example.com>', {
      number: 'BESIDE-2303',
      day: '2026-08-07',
      home: true,
    });
    expect((await row(receipt)).status).not.toBe('duplicate');
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', adminId: holding });
  });
});

describe('a copy Finance settled of an invoice that became a copy', () => {
  it('stays with an invoice that only asks, and asks once that one is a copy of another mail’s', async () => {
    // The same number and day from another mail, in the shop.
    const elsewhere = await arrives('<m-2402@example.com>', {
      number: 'HOP-2401',
      day: '2026-07-01',
      extra: '\nShop copy',
      adminIds: [shop],
      buyer: { name: 'Voorbeeld Winkel B.V.', vatId: 'NL000099981B01' },
    });
    expect(await row(elsewhere)).toMatchObject({ adminId: shop, duplicateOf: null });
    const { invoice, receipt } = await pair('<m-2401@example.com>', 'HOP-2401');
    expect((await route(invoice, shop)).statusCode).toBe(200);
    expect(await row(invoice)).toMatchObject({ status: 'duplicate', duplicateOf: elsewhere });
    expect(await openCopyQuestion(invoice)).toBe(true);
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice, adminId: shop });
    expect(await openCopyQuestion(receipt)).toBe(false);

    expect((await act(invoice, { action: 'duplicate', of: elsewhere })).statusCode).toBe(200);
    await planCopiesAgain(t.services);
    await planCopiesAgain(t.services);
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: elsewhere });
    expect(await openCopyQuestion(receipt)).toBe(true);
  });
});

describe('a paid invoice headed with its number and its receipt', () => {
  it('keep the invoice, whichever arrived first', async () => {
    const head = (n: string) => `Invoice ABC${n} 0012`;
    const invoice1 = await arrives('<m-2501@example.com>', {
      number: 'HEAD-2501',
      day: '2026-08-12',
      paid: true,
      head: head('2501'),
    });
    const receipt1 = await arrives('<m-2501@example.com>', {
      number: 'HEAD-2501',
      day: '2026-08-12',
      receipt: true,
    });
    const receipt2 = await arrives('<m-2502@example.com>', {
      number: 'HEAD-2502',
      day: '2026-08-12',
      receipt: true,
    });
    const invoice2 = await arrives('<m-2502@example.com>', {
      number: 'HEAD-2502',
      day: '2026-08-12',
      paid: true,
      head: 'Invoice   Example Cloud',
    });
    for (const [invoice, receipt] of [
      [invoice1, receipt1],
      [invoice2, receipt2],
    ] as const) {
      expect(await row(invoice)).toMatchObject({ duplicateOf: null });
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    }
  });
});

describe('a person’s copy whose invoice moved to another business', () => {
  it('can be reopened: in two businesses both can be invoices', async () => {
    const original = await arrives('<m-2601@example.com>', { number: 'MOVE-2601', day: '2026-08-14' });
    const copy = await arrives('<m-2602@example.com>', {
      number: 'MOVE-2601',
      day: '2026-08-14',
      extra: '\nSent again',
    });
    expect((await act(copy, { action: 'duplicate', of: original })).statusCode).toBe(200);
    expect((await route(original, shop)).statusCode).toBe(200);
    expect(await row(copy)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: holding });
    const reopened = await act(copy, { action: 'reopen' });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(await row(copy)).toMatchObject({ duplicateOf: null, adminId: holding });
  });
});

describe('the round and a mail’s invoice and receipt', () => {
  it('makes the invoice live before its receipt, and links a credit note waiting for its number', async () => {
    const cut = 'PAIR0012';
    const march = await arrives('<m-2703@example.com>', { number: cut, day: '2026-03-01' }, 'pdf-text-7');
    // February's receipt came first, then its invoice: both ask about March's.
    const receipt = await arrives(
      '<m-2702@example.com>',
      { number: cut, day: '2026-02-01', receipt: true },
      'pdf-text-7',
    );
    const invoice = await arrives('<m-2702@example.com>', { number: cut, day: '2026-02-01' }, 'pdf-text-7');
    for (const id of [receipt, invoice]) {
      expect(await row(id)).toMatchObject({ status: 'duplicate', duplicateOf: march });
      expect(await openCopyQuestion(id)).toBe(true);
    }
    for (const id of [receipt, invoice]) {
      const before = await row(id);
      await t.services.db
        .update(financeDossiers)
        .set({
          fields: { ...before.fields, invoiceNumber: 'PAIR0012 0002' },
          invoiceNumberNorm: normalizeInvoiceNumber('PAIR0012 0002'),
          extractorVersion: 'pdf-text-8',
        })
        .where(eq(financeDossiers.id, id));
    }
    const note = await arrives('<m-2704@example.com>', {
      number: 'PAIR0012 0002-C',
      day: '2026-02-10',
      credits: 'PAIR0012 0002',
      gross: 1000,
    });
    expect(await row(note)).toMatchObject({ relatedDossierId: null });
    // One copy a round: the receipt's turn still takes its invoice first, and the receipt never goes live alone.
    let rounds = 0;
    while ((await row(invoice)).status === 'duplicate' && rounds < 80) {
      await planCopiesAgain(t.services, undefined, { batch: 1 });
      expect((await row(receipt)).status).toBe('duplicate');
      rounds++;
    }
    expect(await row(invoice)).toMatchObject({ duplicateOf: null });
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await row(note)).toMatchObject({ relatedDossierId: invoice });
  });
});

describe('a person’s copy answer', () => {
  it('counts over Finance’s own answer kept a moment later', async () => {
    const original = await arrives('<m-2801@example.com>', { number: 'TIE-2801', day: '2026-08-20' });
    const yes = await arrives('<m-2802@example.com>', {
      number: 'TIE-2801',
      day: '2026-08-20',
      extra: '\nAgain',
    });
    const no = await arrives('<m-2803@example.com>', {
      number: 'TIE-2801',
      day: '2026-08-20',
      extra: '\nOnce more',
    });
    // Finance's own answer, kept just after the person's change starts (a later bump of the same instant).
    const later = new Date(Date.now() + 60_000);
    for (const id of [yes, no])
      await t.services.db.insert(financeQuestions).values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: id,
        adminId: holding,
        reason: 'possible_duplicate',
        status: 'withdrawn',
        dossierVersion: (await row(id)).version,
        answer: { duplicate: true, automatic: 'same_text', of: original },
        createdAt: later,
        answeredAt: later,
        answeredBy: null,
      });
    expect((await act(yes, { action: 'duplicate', of: original })).statusCode).toBe(200);
    expect(await copyState(t.services.db, yes)).toMatchObject({ person: true, settled: null });
    await t.services.db.update(financeDossiers).set({ kind: 'receipt' }).where(eq(financeDossiers.id, no));
    expect((await act(no, { action: 'not_duplicate' })).statusCode).toBe(200);
    const answered = (await copyQuestions(no)).filter((q) => q.answeredBy === IDS.mara);
    expect(answered).toHaveLength(1);
    expect(answered[0]?.answeredAt?.getTime()).toBeGreaterThan(later.getTime());
  });
});

describe('a copy Finance settled whose own file can’t be read', () => {
  it('stays a quiet copy of its invoice', async () => {
    const { invoice, receipt } = await pair('<m-2901@example.com>', 'PROBLEM-2901');
    await t.services.db
      .update(financeDossiers)
      .set({ problem: 'no_text' })
      .where(eq(financeDossiers.id, receipt));
    // Planned again it stays as it is: nothing to change, and nothing that fails.
    const plan = { today: '2026-08-01', promote: true, duplicates: 'keep' as const, settlesCopies: true };
    expect(await copyPlanChanges(t.services.db, await row(receipt), plan)).toBe(false);
    expect((await planCopiesAgain(t.services)).failed).toBe(0);
    await planCopiesAgain(t.services);
    await draftReady();
    expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: invoice });
    expect(await openQuestions(receipt)).toEqual([]);
    expect(await drafts(receipt)).toEqual([]);
  });
});

describe('an invoice that goes live by Finance’s own planning', () => {
  it('is signed as routed when it takes its receipt’s business, and read with AI where it needs that', async () => {
    const wanted: string[] = [];
    const stop = onFinanceHook('dossierNeedsAiRead', async (_services, event) => {
      wanted.push(event.dossierId);
    });
    // A supplier Finance knows by its VAT id; a document whose reader missed the name waits for AI reading.
    const reads = { supplier: 'Example Reading B.V.', supplierVat: 'NL000099970B01' };
    try {
      await arrives('<m-3000@example.com>', { number: 'LIVE-3000', day: '2026-08-20', ...reads });
      // Lifted: it waited for a business and takes its receipt's.
      const lifted = await arrives('<m-3001@example.com>', {
        number: 'LIVE-3001',
        day: '2026-08-21',
        home: true,
        ...reads,
        nameless: true,
      });
      expect(await row(lifted)).toMatchObject({ adminId: null });
      await t.services.background.settle();
      wanted.length = 0;
      const receipt = await arrives('<m-3001@example.com>', {
        number: 'LIVE-3001',
        day: '2026-08-22',
        receipt: true,
        ...reads,
      });
      expect(await row(lifted)).toMatchObject({ adminId: holding, duplicateOf: null });
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', duplicateOf: lifted });
      const signed = await t.services.db
        .select({ payload: events.payload })
        .from(events)
        .where(
          and(eq(events.type, 'finance.dossier_routed'), sql`${events.payload}->>'dossierId' = ${lifted}`),
        );
      expect(signed.map((e) => e.payload.administrationId)).toContain(holding);

      // Made live by the round: a copy an older reader left under its invoice's cut number.
      const kept = await arrives(
        '<m-3002@example.com>',
        { number: 'LIVE3002', day: '2026-08-01', ...reads },
        'pdf-text-7',
      );
      const month = await arrives(
        '<m-3003@example.com>',
        { number: 'LIVE3002', day: '2026-07-01', ...reads, nameless: true },
        'pdf-text-7',
      );
      expect(await row(month)).toMatchObject({ status: 'duplicate', duplicateOf: kept });
      const before = await row(month);
      await t.services.db
        .update(financeDossiers)
        .set({
          fields: { ...before.fields, invoiceNumber: 'LIVE3002 0007' },
          invoiceNumberNorm: normalizeInvoiceNumber('LIVE3002 0007'),
          extractorVersion: 'pdf-text-8',
        })
        .where(eq(financeDossiers.id, month));
      await planCopiesAgain(t.services);
      expect(await row(month)).toMatchObject({ duplicateOf: null });
      await t.services.background.settle();
      expect(wanted).toEqual(expect.arrayContaining([lifted, month]));
    } finally {
      stop();
    }
  });
});

describe('a guess whose invoice’s kind changes', () => {
  it('keeps asking when the owner changes the invoice’s kind, and is planned from its facts when its own', async () => {
    const original = await arrives('<m-3101a@example.com>', { number: 'KIND-3101', day: '2026-08-24' });
    const guess = await arrives('<m-3101b@example.com>', {
      number: 'KIND-3101',
      day: '2026-08-24',
      extra: '\nSent again',
    });
    expect(await openCopyQuestion(guess)).toBe(true);
    await setKind(original, 'purchase_credit_note');
    expect((await row(original)).evidence.documentType).toMatchObject({ source: 'person' });
    await planCopiesAgain(t.services);
    await draftReady();
    expect(await row(guess)).toMatchObject({ status: 'duplicate', duplicateOf: original });
    expect(await openCopyQuestion(guess)).toBe(true);
    expect(await drafts(guess)).toEqual([]);

    // The owner changes the kind of a guess itself: it says something else now, an invoice of its own.
    const other = await arrives('<m-3102a@example.com>', { number: 'KIND-3102', day: '2026-08-24' });
    const own = await arrives('<m-3102b@example.com>', {
      number: 'KIND-3102',
      day: '2026-08-24',
      extra: '\nSent again',
    });
    expect(await openCopyQuestion(own)).toBe(true);
    await setKind(own, 'purchase_credit_note');
    expect(await row(own)).toMatchObject({ duplicateOf: null, kind: 'purchase_credit_note' });
    expect((await row(own)).status).not.toBe('duplicate');
    expect(await openCopyQuestion(own)).toBe(false);
    expect((await row(other)).status).not.toBe('duplicate');
  });
});

describe('reading again a mail’s invoice and its payment receipt', () => {
  /** The Dutch invoice an older reader cut the number of, as today's reader reads it. */
  const text = (number: string, day: string) =>
    [
      'Example Cloud B.V.',
      'Voorbeeldstraat 1',
      '1234 AB Utrecht',
      'Factuur aan:',
      'Voorbeeld Holding B.V.',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      'Uw btw-nummer: NL000099998B57',
      'Factuur',
      `Factuurnummer: ${number}`,
      `Factuurdatum: ${day}`,
      'Btw 21% over EUR 148,76 EUR 31,24',
      'Totaal te betalen EUR 180,00',
    ].join('\n');
  /** Today's reader: each mail's invoice and receipt read with their whole number; anything else can't be read. */
  const reader = (mails: Record<string, string>) => ({
    readPdf: async (bytes: Uint8Array): Promise<PdfRead> => {
      const raw = Buffer.from(bytes).toString('latin1');
      const mail = Object.keys(mails).find((m) => raw.includes(m));
      if (!mail) return { ok: false, why: 'broken' };
      const day = raw.includes('Receipt-') ? '03-02-2026' : '01-02-2026';
      const page = text(mails[mail] as string, day);
      return { ok: true, pages: 1, text: page, pageTexts: [page], truncated: false };
    },
  });

  it('reads the invoice first, so the receipt settles as its copy in the same round, each read once', async () => {
    // Every dossier from before is read by today's reader already: a round's batch starts at this mail's receipt.
    await t.services.db
      .update(financeDossiers)
      .set({ extractorVersion: 'pdf-text-8' })
      .where(like(financeDossiers.extractorVersion, 'pdf-text-%'));
    const cut = 'PAIR0035';
    const march = await arrives('<m-3503@example.com>', { number: cut, day: '2026-03-01' });
    const made: { receipt: string; invoice: string }[] = [];
    for (const mail of ['<m-3502@example.com>', '<m-3501@example.com>'])
      made.push({
        // The receipt came first: it is the older one.
        receipt: await arrives(mail, { number: cut, day: '2026-02-03', receipt: true }, 'pdf-text-7'),
        invoice: await arrives(mail, { number: cut, day: '2026-02-01' }, 'pdf-text-7'),
      });
    for (const { receipt, invoice } of made)
      for (const id of [receipt, invoice]) {
        expect(await row(id)).toMatchObject({ status: 'duplicate', duplicateOf: march });
        expect(await openCopyQuestion(id)).toBe(true);
      }
    const [february, january] = made as [(typeof made)[0], (typeof made)[0]];

    // One a round, the receipt's turn takes its invoice first.
    const reads = reader({
      '<m-3502@example.com>': 'PAIR0035 0002',
      '<m-3501@example.com>': 'PAIR0035 0001',
    });
    const one = await readStoredAgain(t.services, reads, undefined, { batch: 1 });
    expect(await row(february.receipt)).toMatchObject({ status: 'duplicate', duplicateOf: february.invoice });
    expect(await openCopyQuestion(february.receipt)).toBe(false);
    expect(await row(february.invoice)).toMatchObject({ duplicateOf: null, adminId: holding });
    expect((await row(february.invoice)).status).not.toBe('duplicate');
    expect(one).toMatchObject({ looked: 2, changed: 2, failed: 0 });

    // A whole batch: the invoice its receipt's turn read already isn't read again.
    const all = await readStoredAgain(t.services, reads);
    expect((await row(january.invoice)).status).not.toBe('duplicate');
    expect(await row(january.receipt)).toMatchObject({ status: 'duplicate', duplicateOf: january.invoice });
    expect(await openCopyQuestion(january.receipt)).toBe(false);
    expect(all).toMatchObject({ looked: 2, changed: 2, failed: 0 });
  });
});

describe('a copy that goes live by No, keep both', () => {
  it('is signed as routed when it goes back to its own business, and read with AI where it needs that', async () => {
    const wanted: string[] = [];
    const stop = onFinanceHook('dossierNeedsAiRead', async (_services, event) => {
      wanted.push(event.dossierId);
    });
    // A supplier Finance knows by its VAT id; a receipt whose reader missed the name needs AI reading once live.
    const reads = { supplier: 'Example Reading B.V.', supplierVat: 'NL000099970B01' };
    const routedTo = async (id: string) =>
      (
        await t.services.db
          .select({ payload: events.payload })
          .from(events)
          .where(and(eq(events.type, 'finance.dossier_routed'), sql`${events.payload}->>'dossierId' = ${id}`))
      ).filter((e) => e.payload.administrationId === holding).length;
    try {
      const invoice = await arrives('<m-3401@example.com>', {
        number: 'BACK-3401',
        day: '2026-08-28',
        ...reads,
      });
      const receipt = await arrives('<m-3401@example.com>', {
        number: 'BACK-3401',
        day: '2026-08-29',
        receipt: true,
        ...reads,
        nameless: true,
      });
      expect(await row(receipt)).toMatchObject({
        status: 'duplicate',
        duplicateOf: invoice,
        adminId: holding,
      });
      // Typed a receipt, it may stand beside its invoice; it followed the invoice into the shop.
      await t.services.db
        .update(financeDossiers)
        .set({ kind: 'receipt' })
        .where(eq(financeDossiers.id, receipt));
      expect((await route(invoice, shop)).statusCode).toBe(200);
      expect(await row(receipt)).toMatchObject({ status: 'duplicate', adminId: shop });
      await t.services.background.settle();
      wanted.length = 0;
      const before = await routedTo(receipt);

      const kept = await act(receipt, { action: 'not_duplicate' });
      expect(kept.statusCode, kept.body).toBe(200);
      expect(await row(receipt)).toMatchObject({ duplicateOf: null, adminId: holding });
      expect(await routedTo(receipt)).toBe(before + 1);
      await t.services.background.settle();
      expect(wanted).toContain(receipt);
    } finally {
      stop();
    }
  });
});

describe('a guess that goes free in the business it followed its invoice into', () => {
  it('goes back to its own before looking for twins: another invoice there with its number doesn’t hold it', async () => {
    const other = await arrives('<m-3301x@example.com>', { number: 'FREE-3302', day: '2026-09-02' });
    const original = await arrives('<m-3301a@example.com>', { number: 'FREE-3301', day: '2026-09-02' });
    const guess = await arrives('<m-3301b@example.com>', {
      number: 'FREE-3301',
      day: '2026-09-02',
      extra: '\nSent again',
    });
    expect(await row(guess)).toMatchObject({ status: 'duplicate', duplicateOf: original, adminId: holding });
    // Its own evidence names no business (it followed its invoice there), and a newer reader reads its number whole:
    // the other invoice's.
    const before = await row(guess);
    await t.services.db
      .update(financeDossiers)
      .set({
        routing: NO_EVIDENCE,
        fields: { ...before.fields, invoiceNumber: 'FREE-3302' },
        invoiceNumberNorm: normalizeInvoiceNumber('FREE-3302'),
      })
      .where(eq(financeDossiers.id, guess));
    await planCopiesAgain(t.services);
    expect(await row(guess)).toMatchObject({ duplicateOf: null, adminId: null });
    expect((await row(guess)).status).not.toBe('duplicate');
    expect(await openQuestions(guess)).toContain('choose_administration');
    expect(await openCopyQuestion(guess)).toBe(false);
    expect((await row(other)).status).not.toBe('duplicate');
  });
});

describe('a copy that came asking between two businesses', () => {
  it('waits for the owner once reopened, not in the business it followed its invoice into', async () => {
    const { invoice, receipt } = await pair('<m-3201@example.com>', 'BOTH-3201');
    // Its own fields asked between the two businesses when it came (an older release placed it with its invoice).
    await t.services.db
      .update(financeDossiers)
      .set({
        kind: 'receipt',
        routing: {
          decision: 'ask',
          rule: null,
          evidence: [],
          candidates: [holding, shop],
          reason: 'conflict',
        },
      })
      .where(eq(financeDossiers.id, receipt));
    const reopened = await act(receipt, { action: 'reopen' });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(await row(receipt)).toMatchObject({ duplicateOf: null, adminId: null });
    expect(await openQuestions(receipt)).toContain('choose_administration');
    expect(await row(invoice)).toMatchObject({ adminId: holding, duplicateOf: null });
  });
});

describe('the documents stay', () => {
  it('keeps every copy’s file with its dossier', async () => {
    const links = await t.services.db.select().from(financeDossierDocuments);
    const copies = await t.services.db
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(eq(financeDossiers.status, 'duplicate'));
    for (const c of copies) expect(links.some((l) => l.dossierId === c.id)).toBe(true);
  });
});
