/**
 * Copies Finance settles by itself (`copies.ts`, docs/architecture/finance.md): an invoice and its payment receipt from
 * one mail become one live invoice and its copy, whichever came first, without a question; copies an older reader left
 * under one cut number put themselves right in the hourly round, once; a person's copy and an accepted pair stay as
 * they are; a booked receipt keeps its place; and an original whose number changes takes its asking copies along.
 * Needs Postgres: the one-live-invoice rule is a unique index that every swap must keep happy inside one transaction,
 * questions are rows, and every change goes through the commit pipeline.
 */
import type { InvoiceFields, JsonObject } from '@whombat/core';
import { emptyInvoiceFields, normalizeInvoiceNumber } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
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
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { financeUpdateDossierFields } from './commands';
import { planCopiesAgain } from './copies-again';
import { financeStoreExtraction } from './intake';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';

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

/** A month's invoice of a supplier that bills through a payment provider, as read. */
function fields(o: {
  number: string;
  day: string;
  gross?: number;
  receipt?: boolean;
  home?: boolean;
}): InvoiceFields {
  const empty = emptyInvoiceFields();
  const gross = o.gross ?? 18000;
  const vat = Math.round((gross * 21) / 121);
  return {
    ...empty,
    documentType: 'invoice',
    invoiceNumber: o.number,
    issueDate: o.day,
    currency: 'EUR',
    supplier: { ...empty.supplier, name: 'Example Cloud B.V.' },
    // Sent to the owner at home, it names no business: it waits for the owner to say which.
    buyer: o.home
      ? { ...empty.buyer, name: 'J. Jansen' }
      : { ...empty.buyer, name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' },
    totalNet: gross - vat,
    totalVat: vat,
    totalGross: gross,
    vat: [{ vatCode: null, rate: '21', base: gross - vat, vat }],
  };
}

/** Page 1 as the payment provider prints it: the invoice says what is due, the receipt what was paid. */
const page = (o: { number: string; day: string; receipt?: boolean; extra?: string }) =>
  o.receipt
    ? `Receipt from Example Cloud B.V.\nReceipt #${o.number}-R\nInvoice number ${o.number}\nDate paid ${o.day}\nAmount paid €180.00`
    : `Invoice\nExample Cloud B.V.\nInvoice number ${o.number}\nDate of issue ${o.day}\nAmount due €180.00${o.extra ?? ''}`;

let sent = 0;

/**
 * A document that came in `messageId`, read by Finance as `read` says (its number, day and whether it is the payment
 * receipt); `extractor` as an older reader would have stamped it. Returns the dossier id.
 */
async function arrives(
  messageId: string,
  read: { number: string; day: string; receipt?: boolean; gross?: number; extra?: string; home?: boolean },
  extractor = 'pdf-text-8',
): Promise<string> {
  sent++;
  const name = `${read.receipt ? 'Receipt' : 'Invoice'}-${sent}.pdf`;
  const staged = await financeArchive(t.services).stage(
    [minimalPdfPages([[name, messageId, String(sent)]])],
    name,
  );
  const ref = { connectionId: 'con_copytest0001', messageId, adminIds: [holding], name };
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
      pages: [page(read)],
      pageCount: 1,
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

async function drafts(id: string) {
  return t.services.db
    .select({ id: financeProposals.id, status: financeProposals.status })
    .from(financeProposals)
    .where(eq(financeProposals.dossierId, id));
}

const live = async (id: string) => (await drafts(id)).filter((p) => p.status === 'draft');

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
    const now = await row(original);
    const changed = await t.services.pipeline.commit(
      financeUpdateDossierFields,
      {
        dossierId: original,
        expectedVersion: now.version,
        fields: { ...now.fields, invoiceNumber: 'ACME-0400' },
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(changed.status).toBe('ok');
    expect(await row(copy)).toMatchObject({ duplicateOf: null });
    expect((await row(copy)).status).not.toBe('duplicate');
    expect(await openCopyQuestion(copy)).toBe(false);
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
