/**
 * From a stored document to a dossier (docs/architecture/finance.md): a broken PDF or XML file becomes a dossier that
 * says why, a scan waits for the owner, the PDF and the UBL file of one invoice make one dossier, the same supplier and
 * number at two businesses stay apart while a second copy at one business is flagged, a credit note finds its invoice,
 * and a document Whombat can't place waits in staging under one grouped Inbox item until the owner answers; then it
 * moves on and Finance's next part hears it is ready. A change against an older version is refused with the dossier as
 * it is now; an invoice an older reader read and nobody touched is read again; events say ids, counts and versions
 * only; members and admins get nothing. Needs Postgres: documents,
 * dossiers, questions and counterparties are rows, the one-live-invoice rule is a unique index, and every change goes
 * through the commit pipeline.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type JsonObject, type NeedsYouItem, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_MINOR, FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { and, eq, like, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addTestMember } from '../../channels/testing';
import {
  burrows,
  events,
  financeCounterparties,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeUploads,
  principals,
  sessionUploads,
} from '../../db/schema/index';
import { ignoreNeedsYou } from '../../home/snoozes';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { minimalPdfPages } from '../../test/pdf';
import { sessionFor } from '../../test/tokens';
import { financeArchive, storeDocument } from '../archive';
import { draftStrandedDossiers } from '../booking/dossiers';
import { financeStoreUpload } from '../commands/documents';
import { normalizeCounterpartyName } from '../counterparties';
import { onFinanceHook } from '../hooks';
import { financeAnswerFor, financeNeedsYou } from '../inbox';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { routeFor, routingAdministrations, sourceHints } from '../routing/facts';
import { startFinance } from '../start';
import { financeUploadTarget } from '../uploads';
import { financeUpdateDossierFields } from './commands';
import { financeStoreExtraction } from './intake';
import { sweepFinanceUploads } from './leftovers';
import { readWaitingDocuments } from './process';
import { EXTRACTORS } from './read';
import { readStoredAgain } from './read-again';
import { routeWaitingAgainEverywhere } from './route-again';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let memberCookie = '';
let adminCookie = '';
let memberId = '';
let holding = '';
let trading = '';
let stop: () => void = () => {};
let unhookReady: () => void = () => {};
const ready: string[][] = [];

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const ADMIN = {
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
};
const HOLDING = {
  ...ADMIN,
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  registrationId: '00099998',
  vatId: 'NL000099998B57',
  tradeNames: ['Voorbeeld Studio'],
  addresses: [{ street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' }],
};
const TRADING = {
  ...ADMIN,
  name: 'Trading',
  legalName: 'Example Trading B.V.',
  registrationId: '00099981',
  vatId: 'NL000099981B01',
  tradeNames: [],
  addresses: [{ street: 'Handelsweg 5', postcode: '5678 CD', city: 'Rotterdam', country: 'NL' }],
};

/** A made-up supplier's invoice as PDF text: `buyer` is the block under “Factuur aan:”. */
function invoicePdf(o: {
  supplier?: string;
  number: string;
  buyer: string[];
  total?: string;
  title?: string;
}): Buffer {
  const total = o.total ?? '1.428,00';
  const supplier = o.supplier ?? 'Acme Supplies B.V.';
  return minimalPdfPages([
    [
      supplier,
      'Voorbeeldstraat 1',
      '1234 AB Utrecht',
      'Factuur aan:',
      ...o.buyer,
      o.title ?? 'Factuur',
      `Factuurnummer: ${o.number}`,
      'Factuurdatum: 01-12-2026',
    ],
    [
      'Subtotaal EUR 1.200,00',
      'Btw 21% over EUR 1.000,00 EUR 210,00',
      'Btw 9% over EUR 200,00 EUR 18,00',
      `Totaal te betalen EUR ${total}`,
      supplier === 'Acme Supplies B.V.'
        ? 'Gelieve te betalen op NL91 ABNA 0417 1643 00 t.n.v. Acme Supplies B.V.'
        : `Gelieve te betalen op NL13 TEST 0123 4567 89 t.n.v. ${supplier}`,
    ],
  ]);
}
const TO_HOLDING = [
  'Voorbeeld Holding B.V.',
  'Voorbeeldlaan 10',
  '1011 AA Amsterdam',
  'Uw btw-nummer: NL000099998B57',
];
const TO_TRADING = [
  'Example Trading B.V.',
  'Handelsweg 5',
  '5678 CD Rotterdam',
  'Uw btw-nummer: NL000099981B01',
];

async function access() {
  const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed');
  return { burrow, principal: person };
}

/** Uploads `bytes` as the owner and waits until Finance has read it; the stored document's id. */
async function upload(name: string, bytes: Uint8Array, extra: Record<string, unknown> = {}): Promise<string> {
  const reserved = await call('POST', '/document-uploads', { name, size: bytes.length, ...extra });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const target = await financeUploadTarget(t.services, await access(), reserved.json().upload.id, {
    size: bytes.length,
  });
  await writeFile(target.path, bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  return stored.document.id;
}

/** Stores bytes as if mail intake had found them in a message (only for this test). */
const storeMailed = financeCommand({
  name: 'test_store_mailed_document',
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

async function mailed(name: string, bytes: Uint8Array, ref: JsonObject): Promise<string> {
  const staged = await financeArchive(t.services).stage([bytes], name);
  const result = await t.commit(IDS.mara, storeMailed, {
    staged: staged.staged,
    mediaType: staged.mediaType,
    name,
    ref: { ...ref, name },
  });
  if (result.status !== 'ok') throw new Error('not stored');
  await t.services.background.settle();
  return result.result;
}

/** The dossier's draft proposals that are still live (booking's, made after the dossier became ready). */
async function liveProposals(dossierId: string) {
  return t.services.db
    .select({ id: financeProposals.id, madeBy: financeProposals.madeBy })
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
}

async function dossierOf(documentId: string) {
  const [link] = await t.services.db
    .select({ id: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, documentId));
  if (!link) return null;
  const got = await call('GET', `/dossiers/${link.id}`);
  expect(got.statusCode, got.body).toBe(200);
  return got.json().dossier;
}

const openReasons = (dossier: { questions: { reason: string; status: string }[] }) =>
  dossier.questions
    .filter((q) => q.status === 'open')
    .map((q) => q.reason)
    .sort();

const inbox = (personId: string = IDS.mara): Promise<NeedsYouItem[]> =>
  financeNeedsYou({ db: t.services.db, burrowId: TEST_BURROW_ID, personId, now: new Date(), locale: 'en' });

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  memberId = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const adminId = await addTestMember(t, 'Ada', 'work', IDS.mara);
  await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, adminId));
  memberCookie = (await sessionFor(t.services, memberId)).cookie;
  adminCookie = (await sessionFor(t.services, adminId)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', HOLDING);
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;
  const other = await call('POST', '/administrations', TRADING);
  expect(other.statusCode, other.body).toBe(201);
  trading = other.json().administration.id;
  stop = startFinance(t.services);
  // Taken off after the file: the test files of a worker share their modules, so a listener left on hears the next file.
  unhookReady = onFinanceHook('dossiersReady', async (_services, event) => {
    ready.push(event.dossierIds);
  });
});

afterAll(() => {
  stop();
  unhookReady();
});

describe('documents Whombat can’t read', () => {
  it('makes a dossier that says why for a broken PDF or XML file, and never crashes', async () => {
    const pdf = await dossierOf(
      await upload('kapot.pdf', new TextEncoder().encode('%PDF-1.4\nnot really\n')),
    );
    expect(pdf).toMatchObject({ status: 'error', problem: 'pdf_broken', administrationId: null });
    expect(openReasons(pdf)).toEqual(['unreadable']);
    const xml = await dossierOf(
      await upload(
        'factuur.xml',
        new TextEncoder().encode('<?xml version="1.0"?><Invoice><cbc:ID>1</Invoice'),
      ),
    );
    expect(xml).toMatchObject({ status: 'error', problem: 'xml_malformed' });
    const camt = await dossierOf(
      await upload('afschrift.xml', await readBytes('camt053-two-statements.xml')),
    );
    expect(camt).toMatchObject({ status: 'error', problem: 'not_ubl' });
  });

  it('lets a scan wait for the owner’s fields, keeping its page count', async () => {
    const id = await upload('scan.pdf', minimalPdfPages([[], []]));
    const scan = await dossierOf(id);
    expect(scan).toMatchObject({ status: 'needs_review', problem: 'no_text' });
    expect(openReasons(scan)).toEqual(['unreadable']);
    const content = await call('GET', `/documents/${id}/content`);
    expect(content.json()).toMatchObject({ pageCount: 2, pages: [] });
  });

  it('leaves a document meant for an import alone', async () => {
    const id = await upload('beginbalans.pdf', invoicePdf({ number: 'IMP-1', buyer: TO_HOLDING }), {
      purpose: 'import',
    });
    expect(await dossierOf(id)).toBeNull();
  });
});

let invoiceId = '';
let tradingInvoiceId = '';
let noteId = '';

describe('invoices', () => {
  it('reads a sales invoice’s supply date from its UBL file, and lets the owner change it before posting', async () => {
    // The made-up invoice, sent by the holding instead of to it, with the day the goods were delivered.
    const xml = Buffer.from(await readBytes('ubl-invoice.xml')).toString('utf8');
    const block = (role: string) =>
      (xml.match(new RegExp(`<cac:${role}>[\\s\\S]*</cac:${role}>`)) as RegExpMatchArray)[0];
    const seller = block('AccountingSupplierParty');
    const buyer = block('AccountingCustomerParty');
    const sale = xml
      .replace(seller, '@SELLER@')
      .replace(buyer, '@BUYER@')
      .replace('@SELLER@', buyer.replaceAll('AccountingCustomerParty', 'AccountingSupplierParty'))
      .replace(
        '@BUYER@',
        `${seller.replaceAll('AccountingSupplierParty', 'AccountingCustomerParty')}
  <cac:Delivery><cbc:ActualDeliveryDate>2026-11-28</cbc:ActualDeliveryDate></cac:Delivery>`,
      )
      .replace('<cbc:ID>INV-2026-0042</cbc:ID>', '<cbc:ID>V-2026-0099</cbc:ID>');
    const dossier = await dossierOf(await upload('V-2026-0099.xml', Buffer.from(sale)));
    expect(dossier).toMatchObject({ administrationId: holding, kind: 'sales_invoice' });
    expect(dossier.fields.supplyDate).toBe('2026-11-28');
    expect(dossier.evidence.supplyDate).toMatchObject({ source: 'ubl' });

    const edited = await call('PATCH', `/dossiers/${dossier.id}/fields`, {
      expectedVersion: dossier.version,
      fields: { ...dossier.fields, supplyDate: '2026-11-27' },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json().dossier.fields.supplyDate).toBe('2026-11-27');
    expect(edited.json().dossier.evidence.supplyDate).toMatchObject({ source: 'person' });
  });

  it('makes one dossier of an invoice’s PDF and its UBL file, drafted for its business from the UBL file', async () => {
    const ref = { connectionId: 'con_mailtest0001', messageId: 'msg-0001', adminIds: [holding, trading] };
    const pdf = await dossierOf(
      await mailed('INV-2026-0042.pdf', invoicePdf({ number: 'INV-2026-0042', buyer: TO_HOLDING }), ref),
    );
    expect(pdf).toMatchObject({ administrationId: holding, kind: 'purchase_invoice', status: 'proposed' });
    const fromPdf = await liveProposals(pdf.id);
    const ubl = await dossierOf(await mailed('INV-2026-0042.xml', await readBytes('ubl-invoice.xml'), ref));
    expect(ubl.id).toBe(pdf.id);
    expect(ubl.documents.map((d: { role: string }) => d.role).sort()).toEqual(['pdf', 'ubl']);
    // Booking drafted from the PDF's text; the UBL file's fields take over and booking drafts again from them.
    expect(ubl).toMatchObject({
      status: 'proposed',
      administrationId: holding,
      fields: { invoiceNumber: 'INV-2026-0042', supplier: { vatId: 'NL000099995B12' } },
    });
    expect(ubl.evidence.invoiceNumber).toMatchObject({ source: 'ubl' });
    expect(openReasons(ubl)).toEqual([]);
    expect(ready.flat()).toContain(ubl.id);
    const fromUbl = await liveProposals(ubl.id);
    expect(fromPdf).toHaveLength(1);
    expect(fromUbl).toHaveLength(1);
    expect(fromUbl[0]?.id).not.toBe(fromPdf[0]?.id);
    invoiceId = ubl.id;
  });

  it('keeps the same supplier and number at another business apart', async () => {
    const other = await dossierOf(
      await upload('trading.pdf', invoicePdf({ number: 'INV-2026-0042', buyer: TO_TRADING })),
    );
    expect(other.id).not.toBe(invoiceId);
    tradingInvoiceId = other.id;
    expect(other).toMatchObject({ administrationId: trading, duplicateOf: null });
    expect(other.status).not.toBe('duplicate');
  });

  it('flags a second invoice with the same number at one business', async () => {
    const copy = await dossierOf(
      await upload(
        'nog-een-keer.pdf',
        invoicePdf({ number: 'INV-2026-0042', buyer: TO_HOLDING, title: 'Herinnering factuur' }),
      ),
    );
    expect(copy).toMatchObject({ status: 'duplicate', duplicateOf: invoiceId, administrationId: holding });
    expect(openReasons(copy)).toEqual(['possible_duplicate']);
    const items = await inbox();
    expect(items.find((i) => i.id === `finance:${holding}:possible_duplicate`)).toBeTruthy();
    const confirmed = await call('POST', `/dossiers/${copy.id}/act`, {
      action: 'duplicate',
      expectedVersion: copy.version,
      of: invoiceId,
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(openReasons(confirmed.json().dossier)).toEqual([]);
    expect((await inbox()).find((i) => i.id === `finance:${holding}:possible_duplicate`)).toBeUndefined();
  });

  it('links a credit note to the invoice it corrects', async () => {
    const note = await dossierOf(
      await upload('credit-note-0007.xml', await readBytes('ubl-credit-note.xml')),
    );
    expect(note).toMatchObject({
      kind: 'purchase_credit_note',
      administrationId: holding,
      relatedDossierId: invoiceId,
    });
    noteId = note.id;
  });

  it('links a credit note, or marks a copy, only within one business and to an invoice of its side', async () => {
    const act = async (id: string, body: Record<string, unknown>) => {
      await t.services.background.settle();
      const now = (await call('GET', `/dossiers/${id}`)).json().dossier;
      return call('POST', `/dossiers/${id}/act`, { expectedVersion: now.version, ...body });
    };
    const elsewhere = await act(noteId, { action: 'link', relatedDossierId: tradingInvoiceId });
    expect(elsewhere.statusCode).toBe(409);
    expect(elsewhere.json().error.details.code).toBe('not_ready');
    // A credit note isn't the invoice another credit note corrects.
    expect((await act(noteId, { action: 'link', relatedDossierId: noteId })).statusCode).toBe(409);
    const copy = await dossierOf(
      await upload(
        'kopie-0042.pdf',
        invoicePdf({ number: 'INV-2026-0042', buyer: TO_HOLDING, title: 'Kopie' }),
      ),
    );
    const across = await act(copy.id, { action: 'duplicate', of: tradingInvoiceId });
    expect(across.statusCode).toBe(409);
    expect((await act(noteId, { action: 'link', relatedDossierId: invoiceId })).statusCode).toBe(200);
  });

  it('links a credit note moved to another business to the invoice it names there, not the one it left', async () => {
    await t.services.background.settle();
    const linked = (await call('GET', `/dossiers/${noteId}`)).json().dossier;
    expect(linked).toMatchObject({ administrationId: holding, relatedDossierId: invoiceId });
    const now = linked;
    const moved = await call('POST', `/dossiers/${noteId}/route`, {
      expectedVersion: now.version,
      administrationId: trading,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().dossier).toMatchObject({
      administrationId: trading,
      relatedDossierId: tradingInvoiceId,
    });
  });
});

describe('a document Whombat can’t place', () => {
  let first: { id: string; version: number } = { id: '', version: 0 };
  let second: { id: string; version: number } = { id: '', version: 0 };

  it('waits in staging under one Inbox item for all of them', async () => {
    first = await dossierOf(
      await upload(
        'bolt-1.pdf',
        invoicePdf({ supplier: 'Bolt Office B.V.', number: 'BO-1001', buyer: ['Voorbeeld Studio'] }),
      ),
    );
    second = await dossierOf(
      await upload(
        'bolt-2.pdf',
        invoicePdf({ supplier: 'Bolt Office B.V.', number: 'BO-1002', buyer: ['Voorbeeld Studio'] }),
      ),
    );
    for (const d of [first, second]) {
      expect(d).toMatchObject({ administrationId: null, status: 'needs_review' });
      expect(openReasons(d as never)).toEqual(['choose_administration']);
    }
    const staging = await call('GET', '/dossiers?staging=true');
    expect(staging.json().dossiers.map((d: { id: string }) => d.id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
    const items = (await inbox()).filter((i) => i.id === 'finance:staging:choose_administration');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      href: '/finance/todo?admin=staging&reason=choose_administration',
      actions: [{ id: 'open', kind: 'open' }],
    });
    expect(items[0]?.title).toMatch(/\b2\b/);
    const said = JSON.stringify(items);
    for (const secret of ['Bolt', 'BO-100', '1.428', '1428', 'Voorbeeld']) expect(said).not.toContain(secret);
    const questions = await call('GET', '/questions?staging=true&reason=choose_administration');
    expect(questions.json().questions).toHaveLength(2);
  });

  it('can’t be ignored, and an app from before Finance or To do gets an item it understands', async () => {
    await expect(
      t.services.pipeline.commit(
        ignoreNeedsYou,
        { ref: { kind: 'finance', id: 'staging:choose_administration' }, ignored: true },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    const items = await inbox();
    const older = (await financeAnswerFor(
      t.services,
      'home.overview',
      { needsYou: items },
      FINANCE_MINOR - 1,
    )) as {
      needsYou: NeedsYouItem[];
    };
    const item = older.needsYou.find((i) => i.ref.kind === 'finance');
    expect(item?.actions).toEqual([]);
    expect(item?.href).toBeUndefined();
    // An app from before To do opens its Questions page with the same business and reason.
    const before = (await financeAnswerFor(
      t.services,
      'home.overview',
      { needsYou: items },
      FINANCE_MINOR,
    )) as {
      needsYou: NeedsYouItem[];
    };
    const questions = before.needsYou.find((i) => i.id === 'finance:staging:choose_administration');
    expect(questions?.href).toBe('/finance/questions?admin=staging&reason=choose_administration');
    expect(questions?.actions).toEqual([expect.objectContaining({ id: 'open', href: questions?.href })]);
    expect(
      await financeAnswerFor(t.services, 'home.overview', { needsYou: items }, FINANCE_TODO_MINOR),
    ).toEqual({ needsYou: items });
  });

  it('moves on once the owner says which business it is for, and tells the next part it is ready', async () => {
    const routed = await call('POST', `/dossiers/${first.id}/route`, {
      expectedVersion: first.version,
      administrationId: holding,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    const dossier = routed.json().dossier;
    expect(dossier).toMatchObject({
      administrationId: holding,
      status: 'ready',
      routing: { rule: 'person' },
    });
    expect(
      dossier.questions.find((q: { reason: string }) => q.reason === 'choose_administration'),
    ).toMatchObject({
      status: 'answered',
    });
    await t.services.background.settle();
    expect(ready.flat()).toContain(first.id);
    const items = (await inbox()).filter((i) => i.id === 'finance:staging:choose_administration');
    expect(items[0]?.title).toMatch(/\b1\b/);
  });

  it('refuses a change made against an older version, with the dossier as it is now', async () => {
    const stale = await call('PATCH', `/dossiers/${first.id}/fields`, {
      expectedVersion: first.version,
      fields: { ...(first as unknown as { fields: object }).fields, invoiceNumber: 'BO-9999' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details).toMatchObject({ code: 'stale' });
    expect(JSON.stringify(stale.json())).toContain(first.id);
  });

  it('stays where it is when the assistant fills in whom it is for: choosing the business is the owner’s', async () => {
    const now = (await call('GET', `/dossiers/${second.id}`)).json().dossier;
    const fields = { ...now.fields, buyer: { ...now.fields.buyer, vatId: 'NL000099998B57' } };
    // The assistant says where it read it: words on the document's first page.
    const sources = {
      'buyer.vatId': { documentId: now.documents[0].document.id, page: 1, text: 'Factuur aan:' },
    };
    const out = await t.services.pipeline.commit(
      financeUpdateDossierFields,
      { dossierId: second.id, expectedVersion: now.version, fields, sources },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara } },
    );
    expect(out.status).toBe('ok');
    const after = (await call('GET', `/dossiers/${second.id}`)).json().dossier;
    expect(after).toMatchObject({ administrationId: null, status: 'needs_review' });
    expect(after.evidence['buyer.vatId']).toMatchObject({ source: 'assistant' });
    expect(openReasons(after)).toEqual(['choose_administration']);
  });

  it('is routed again when the owner corrects whom it is for', async () => {
    const now = (await call('GET', `/dossiers/${second.id}`)).json().dossier;
    const fields = { ...now.fields, buyer: { ...now.fields.buyer, vatId: 'NL000099981B01' } };
    const changed = await call('PATCH', `/dossiers/${second.id}/fields`, {
      expectedVersion: now.version,
      fields,
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json().dossier).toMatchObject({ administrationId: trading, status: 'ready' });
    expect(changed.json().dossier.evidence['buyer.vatId']).toMatchObject({ source: 'person' });
    expect((await inbox()).find((i) => i.id === 'finance:staging:choose_administration')).toBeUndefined();
  });
});

describe('a placed document the assistant corrects', () => {
  it('stays in its business and asks the owner when the assistant’s fields point to another one', async () => {
    const placed = await dossierOf(
      await upload('acme-placed.pdf', invoicePdf({ number: 'AC-3001', buyer: TO_TRADING })),
    );
    expect(placed).toMatchObject({ administrationId: trading });
    await t.services.background.settle();
    const now = (await call('GET', `/dossiers/${placed.id}`)).json().dossier;
    const fields = { ...now.fields, buyer: { ...now.fields.buyer, vatId: 'NL000099998B57' } };
    const sources = {
      'buyer.vatId': { documentId: now.documents[0].document.id, page: 1, text: 'Factuur aan:' },
    };
    const out = await t.services.pipeline.commit(
      financeUpdateDossierFields,
      { dossierId: placed.id, expectedVersion: now.version, fields, sources },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara } },
    );
    expect(out.status).toBe('ok');
    const after = (await call('GET', `/dossiers/${placed.id}`)).json().dossier;
    expect(after).toMatchObject({
      administrationId: trading,
      status: 'needs_review',
      routing: { decision: 'ask', reason: 'conflict' },
    });
    expect([...after.routing.candidates].sort()).toEqual([holding, trading].sort());
    expect(openReasons(after)).toEqual(['choose_administration']);
    expect(await liveProposals(placed.id)).toEqual([]);

    // The owner keeps it where it was: the question is answered and it carries on.
    const kept = await call('POST', `/dossiers/${placed.id}/route`, {
      expectedVersion: after.version,
      administrationId: trading,
    });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(kept.json().dossier).toMatchObject({ administrationId: trading, status: 'ready' });
    expect(openReasons(kept.json().dossier)).toEqual([]);
  });
});

describe('a business whose VAT id changed', () => {
  // V1 until 1 June, then V3: first saved as V2 from 1 November, then corrected to V3 from 1 June.
  const [V1, V2, V3] = ['NL000099950B01', 'NL000099951B01', 'NL000099952B01'];
  let dated = '';

  beforeAll(async () => {
    const made = await call('POST', '/administrations', {
      ...ADMIN,
      name: 'Dated',
      legalName: 'Voorbeeld Dated B.V.',
      registrationId: '00099950',
      vatId: V1,
      tradeNames: [],
      addresses: [{ street: 'Voorbeeldweg 3', postcode: '3511 AA', city: 'Utrecht', country: 'NL' }],
    });
    expect(made.statusCode, made.body).toBe(201);
    dated = made.json().administration.id;
    for (const [version, vatId, effectiveFrom] of [
      [1, V2, '2026-11-01'],
      [2, V3, '2026-06-01'],
    ] as const) {
      const changed = await call('PATCH', `/administrations/${dated}`, {
        expectedVersion: version,
        changes: { vatId },
        effectiveFrom,
      });
      expect(changed.statusCode, changed.body).toBe(200);
    }
  });

  it('is known by the VAT id it had on the invoice’s day, whatever order the changes were saved in', async () => {
    const admins = await routingAdministrations(t.services.db, TEST_BURROW_ID);
    const to = (vatId: string, issueDate: string) => {
      const fields = emptyInvoiceFields();
      return routeFor(
        'purchase_invoice',
        { ...fields, documentType: 'invoice', issueDate, buyer: { ...fields.buyer, vatId } },
        admins,
        sourceHints([]),
      );
    };
    expect(to(V1, '2026-05-15')).toMatchObject({ decision: 'assigned', candidates: [dated] });
    expect(to(V3, '2026-07-15')).toMatchObject({ decision: 'assigned', candidates: [dated] });
    expect(to(V1, '2026-07-15').decision).toBe('ask');
    expect(to(V3, '2026-12-01')).toMatchObject({ decision: 'assigned', candidates: [dated] });
  });

  it('is routed again when the owner corrects the invoice’s day', async () => {
    const placed = await dossierOf(
      await upload('acme-dated.pdf', invoicePdf({ number: 'AC-4001', buyer: TO_HOLDING })),
    );
    expect(placed).toMatchObject({ administrationId: holding });
    const save = async (patch: Record<string, unknown>) => {
      await t.services.background.settle();
      const now = (await call('GET', `/dossiers/${placed.id}`)).json().dossier;
      const res = await call('PATCH', `/dossiers/${placed.id}/fields`, {
        expectedVersion: now.version,
        fields: { ...now.fields, ...patch },
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().dossier;
    };
    const buyer = { ...emptyInvoiceFields().buyer, vatId: V1 };
    expect(await save({ buyer, issueDate: '2026-05-15' })).toMatchObject({ administrationId: dated });
    // On 15 July the business's VAT id was V3: V1 names none of the owner's businesses that day.
    const corrected = await save({ issueDate: '2026-07-15' });
    expect(corrected).toMatchObject({ administrationId: null, routing: { decision: 'ask' } });
    expect(openReasons(corrected)).toContain('choose_administration');
  });
});

describe('a mail’s PDF and UBL file', () => {
  const ubl = async (number: string) =>
    Buffer.from(
      Buffer.from(await readBytes('ubl-invoice.xml'))
        .toString('utf8')
        .replaceAll('INV-2026-0042', number),
    );

  it('are one invoice only when nothing they say differs: not in another currency', async () => {
    const ref = { connectionId: 'con_mailtest0001', messageId: 'msg-0101', adminIds: [holding] };
    const lines = [
      ['Acme Supplies B.V.', 'Voorbeeldstraat 1', '1234 AB Utrecht', 'Factuur aan:', ...TO_HOLDING],
      ['Factuurnummer: INV-2026-0101', 'Factuurdatum: 01-12-2026', 'Totaal te betalen USD 1,428.00'],
    ];
    const pdf = await dossierOf(await mailed('INV-2026-0101.pdf', minimalPdfPages(lines), ref));
    expect(pdf.fields).toMatchObject({ currency: 'USD', invoiceNumber: 'INV-2026-0101', totalGross: 142800 });
    const xml = await dossierOf(await mailed('INV-2026-0101.xml', await ubl('INV-2026-0101'), ref));
    expect(xml.fields).toMatchObject({ currency: 'EUR', totalGross: 142800 });
    expect(xml.id).not.toBe(pdf.id);
  });

  it('are paired without a number to compare only when the mail holds nothing else', async () => {
    const ref = { connectionId: 'con_mailtest0001', messageId: 'msg-0102', adminIds: [holding] };
    const scan = await dossierOf(await mailed('scan-0102.pdf', minimalPdfPages([[], [], []]), ref));
    const another = await dossierOf(
      await mailed('INV-2026-0199.pdf', invoicePdf({ number: 'INV-2026-0199', buyer: TO_HOLDING }), ref),
    );
    const xml = await dossierOf(await mailed('INV-2026-0102.xml', await ubl('INV-2026-0102'), ref));
    expect([scan.id, another.id]).not.toContain(xml.id);
    // A scan and the UBL file alone in their mail are the one invoice.
    const alone = { connectionId: 'con_mailtest0001', messageId: 'msg-0103', adminIds: [holding] };
    const lone = await dossierOf(await mailed('scan-0103.pdf', minimalPdfPages([[], [], [], []]), alone));
    const paired = await dossierOf(await mailed('INV-2026-0103.xml', await ubl('INV-2026-0103'), alone));
    expect(paired.id).toBe(lone.id);
  });
});

describe('an invoice whose currency is corrected', () => {
  it('is refused when only the currency changes to one with other decimals, so no amount is read anew', async () => {
    const placed = await dossierOf(
      await upload('acme-yen.pdf', invoicePdf({ number: 'AC-5001', buyer: TO_HOLDING })),
    );
    await t.services.background.settle();
    const now = (await call('GET', `/dossiers/${placed.id}`)).json().dossier;
    expect(now.fields).toMatchObject({ currency: 'EUR', totalGross: 142800 });
    const alone = await call('PATCH', `/dossiers/${placed.id}/fields`, {
      expectedVersion: now.version,
      fields: { ...now.fields, currency: 'JPY' },
    });
    expect(alone.statusCode, alone.body).toBe(400);
    // Dollars have cents too: the amounts mean the same.
    const dollars = await call('PATCH', `/dossiers/${placed.id}/fields`, {
      expectedVersion: now.version,
      fields: { ...now.fields, currency: 'USD' },
    });
    expect(dollars.statusCode, dollars.body).toBe(200);
    expect(dollars.json().dossier.fields).toMatchObject({ currency: 'USD', totalGross: 142800 });
  });

  it('is refused when one amount is given anew and another keeps the old number', async () => {
    const placed = await dossierOf(
      await upload('acme-yen-2.pdf', invoicePdf({ number: 'AC-5002', buyer: TO_HOLDING })),
    );
    await t.services.background.settle();
    const now = (await call('GET', `/dossiers/${placed.id}`)).json().dossier;
    const save = (fields: Record<string, unknown>) =>
      call('PATCH', `/dossiers/${placed.id}/fields`, { expectedVersion: now.version, fields });
    // ¥1,428 given anew, the other amounts left as cent numbers that would be read as yen.
    const mixed = await save({ ...now.fields, currency: 'JPY', totalGross: 1428 });
    expect(mixed.statusCode, mixed.body).toBe(400);
    expect((await call('GET', `/dossiers/${placed.id}`)).json().dossier.fields).toMatchObject({
      currency: 'EUR',
      totalGross: 142800,
    });
    // Every amount in yen: saved.
    const yen = (cents: number | null) => (cents === null ? null : cents / 100);
    const f = now.fields;
    const whole = await save({
      ...f,
      currency: 'JPY',
      totalNet: yen(f.totalNet),
      totalVat: yen(f.totalVat),
      totalGross: yen(f.totalGross),
      amountDue: yen(f.amountDue),
      vat: f.vat.map((v: { base: number; vat: number }) => ({ ...v, base: yen(v.base), vat: yen(v.vat) })),
      lines: f.lines.map((l: { net: number }) => ({ ...l, net: yen(l.net) })),
    });
    expect(whole.statusCode, whole.body).toBe(200);
    expect(whole.json().dossier.fields).toMatchObject({ currency: 'JPY', totalGross: 1428 });
  });
});

describe('after a restart and for abandoned uploads', () => {
  it('reads a document stored while nobody listened', async () => {
    stop();
    const id = await upload('later.pdf', invoicePdf({ number: 'LATE-1', buyer: TO_HOLDING }));
    expect(await dossierOf(id)).toBeNull();
    expect(await readWaitingDocuments(t.services)).toMatchObject({ read: 1, failed: 0 });
    expect(await dossierOf(id)).toMatchObject({ administrationId: holding });
    stop = startFinance(t.services);
  });

  it('removes what an expired upload left behind', async () => {
    const reserved = await call('POST', '/document-uploads', { name: 'half.pdf', size: 1000 });
    const uploadId = reserved.json().upload.id;
    const target = await financeUploadTarget(t.services, await access(), uploadId, { size: 1000 });
    await mkdir(dirname(target.path), { recursive: true });
    await writeFile(target.path, Buffer.alloc(100));
    await t.services.db
      .update(financeUploads)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(financeUploads.id, uploadId));
    const swept = await sweepFinanceUploads(t.services);
    expect(swept.partial).toBeGreaterThanOrEqual(1);
    await expect(stat(target.path)).rejects.toThrow();
    const left = await t.services.db
      .select()
      .from(sessionUploads)
      .where(eq(sessionUploads.attachmentId, uploadId));
    expect(left).toEqual([]);
  });

  it('refuses to store an upload whose reservation ran out while its bytes were staged', async () => {
    const bytes = invoicePdf({ number: 'SLOW-1', buyer: TO_HOLDING });
    const reserved = await call('POST', '/document-uploads', { name: 'slow.pdf', size: bytes.length });
    const uploadId = reserved.json().upload.id;
    const archive = financeArchive(t.services);
    const staged = await archive.stage([bytes], 'slow.pdf', bytes.length);
    // The reservation runs out after the bytes were staged and before the commit.
    await t.services.db
      .update(financeUploads)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(financeUploads.id, uploadId));
    try {
      await expect(
        t.services.pipeline.commit(
          financeStoreUpload,
          {
            uploadId,
            staged: { token: staged.staged.token, size: staged.staged.size, sha256: staged.staged.sha256 },
            mediaType: staged.mediaType,
          },
          { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
        ),
      ).rejects.toMatchObject({ extra: { details: { code: 'upload_mismatch' } } });
    } finally {
      await archive.discard(staged);
    }
    const [row] = await t.services.db.select().from(financeUploads).where(eq(financeUploads.id, uploadId));
    expect(row?.status).toBe('uploading');
  });
});

describe('an invoice an older reader read', () => {
  afterEach(() => {
    stop();
    stop = startFinance(t.services);
  });

  /** Sent to the owner's home: the business's full name above an address that isn't its own, no heading. */
  const sentHome = (number: string) =>
    minimalPdfPages([
      [
        'Acme Supplies B.V.',
        'Voorbeeldstraat 1',
        '1234 AB Utrecht',
        'Voorbeeld Holding B.V.',
        'Thuisweg 3',
        '9999 ZZ Ergens',
        `Factuurnummer : ${number} FACTUUR Factuurdatum : 01-12-2026`,
        'Aan u geleverd:',
        '1,00 Aanhangwagen 1.000,00',
      ],
      ['Btw 21% over EUR 1.000,00 EUR 210,00', 'Totaal te betalen EUR 1.210,00'],
    ]);

  /**
   * Stores `bytes` as an older reader read them: the sentence under the address as whom it is for. Finance stays
   * stopped, so its hourly rounds don't run beside the test's own call; it starts again after each test.
   */
  async function readByOlderReader(name: string, bytes: Uint8Array): Promise<string> {
    stop();
    const documentId = await upload(name, bytes);
    const empty = emptyInvoiceFields();
    const stored = await t.services.pipeline.commit(
      financeStoreExtraction,
      {
        documentId,
        format: 'pdf',
        fields: { ...empty, documentType: 'invoice', buyer: { ...empty.buyer, name: 'u geleverd:' } },
        evidence: {},
        pages: ['Acme Supplies B.V.\nVoorbeeld Holding B.V.\nThuisweg 3\nAan u geleverd:'],
        pageCount: 1,
        problem: null,
        extractor: 'pdf-text-4',
      },
      { burrowId: TEST_BURROW_ID, actorId: await financePrincipal.ensure(t.services, TEST_BURROW_ID) },
    );
    expect(stored.status).toBe('ok');
    return documentId;
  }

  it('is read again and goes where it would go now, by Finance’s own signer, once', async () => {
    const documentId = await readByOlderReader('home-1.pdf', sentHome('HM-1001'));
    const before = await dossierOf(documentId);
    expect(before).toMatchObject({ administrationId: null, status: 'needs_review' });
    expect(openReasons(before)).toContain('choose_administration');

    expect(await readStoredAgain(t.services)).toMatchObject({ looked: 1, changed: 1, moved: 1, failed: 0 });
    await t.services.background.settle();
    const after = await dossierOf(documentId);
    expect(after).toMatchObject({ administrationId: holding, routing: { rule: 'buyer_legal_name' } });
    expect(after.fields.buyer.name).toBe('Voorbeeld Holding B.V.');
    expect(after.fields.invoiceNumber).toBe('HM-1001');
    expect(openReasons(after)).not.toContain('choose_administration');
    const [signed] = await t.services.db
      .select()
      .from(events)
      .where(
        and(eq(events.type, 'finance.dossier_routed'), sql`${events.payload}->>'dossierId' = ${after.id}`),
      );
    const [signer] = await t.services.db
      .select()
      .from(principals)
      .where(eq(principals.id, signed?.actorId ?? ''));
    expect(signer?.system).toBe('finance');
    expect(await readStoredAgain(t.services)).toMatchObject({ looked: 0 });
  });

  it('leaves one a person placed alone, and only marks one that reads the same', async () => {
    const placedId = await readByOlderReader('home-2.pdf', sentHome('HM-1002'));
    const placed = await dossierOf(placedId);
    const routed = await call('POST', `/dossiers/${placed.id}/route`, {
      expectedVersion: placed.version,
      administrationId: trading,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    stop = startFinance(t.services);
    const sameId = await upload('studio.pdf', invoicePdf({ number: 'HM-1003', buyer: ['Voorbeeld Studio'] }));
    stop();
    const same = await dossierOf(sameId);
    expect(same).toMatchObject({ administrationId: null, status: 'needs_review' });
    await t.services.db
      .update(financeDossiers)
      .set({ extractorVersion: 'pdf-text-4' })
      .where(eq(financeDossiers.id, same.id));

    expect(await readStoredAgain(t.services)).toMatchObject({ looked: 1, changed: 0, moved: 0 });
    const [row] = await t.services.db.select().from(financeDossiers).where(eq(financeDossiers.id, same.id));
    expect(row).toMatchObject({ version: same.version, extractorVersion: EXTRACTORS.pdf });
    const kept = await dossierOf(placedId);
    expect(kept).toMatchObject({ administrationId: trading, routing: { rule: 'person' } });
    expect(kept.fields.buyer.name).toBe('u geleverd:');
  });

  it('reads one booking drafted by its own rules again: that draft goes, and booking drafts it again', async () => {
    const documentId = await upload('drafted.pdf', invoicePdf({ number: 'HM-1006', buyer: TO_HOLDING }));
    const drafted = await dossierOf(documentId);
    expect(drafted).toMatchObject({ administrationId: holding, status: 'proposed' });
    const [first] = await liveProposals(drafted.id);
    expect(first?.madeBy).toBe('rule');
    stop();
    // As an older reader read it: the number without its last digit.
    await t.services.db
      .update(financeDossiers)
      .set({ extractorVersion: 'pdf-text-4', fields: { ...drafted.fields, invoiceNumber: 'HM-100' } })
      .where(eq(financeDossiers.id, drafted.id));

    expect(await readStoredAgain(t.services)).toMatchObject({ failed: 0 });
    expect(await dossierOf(documentId)).toMatchObject({ status: 'ready' });
    expect(await liveProposals(drafted.id)).toEqual([]);
    // Booking drafts it again: here as after a restart, since Finance is stopped while the test reads.
    expect(await draftStrandedDossiers(t.services, TEST_BURROW_ID)).toBeGreaterThanOrEqual(1);
    await t.services.background.settle();
    const after = await dossierOf(documentId);
    expect(after).toMatchObject({ status: 'proposed', fields: { invoiceNumber: 'HM-1006' } });
    const again = await liveProposals(after.id);
    expect(again).toHaveLength(1);
    expect(again[0]?.id).not.toBe(first?.id);
  });

  it('is routed again by the hourly round when routing now places it, never on the assistant’s word', async () => {
    // Fields that routing places now, though it didn't when the dossier was made: a company's name without its form.
    const waitingId = await readByOlderReader('home-4.pdf', sentHome('HM-1004'));
    const waiting = await dossierOf(waitingId);
    await t.services.db
      .update(financeDossiers)
      .set({ fields: { ...waiting.fields, buyer: { ...waiting.fields.buyer, name: 'Example Trading' } } })
      .where(eq(financeDossiers.id, waiting.id));
    // The assistant fills in the same name on another one: that one stays for the owner to choose.
    const askedId = await readByOlderReader('home-5.pdf', sentHome('HM-1005'));
    const asked = await dossierOf(askedId);
    const said = await t.services.pipeline.commit(
      financeUpdateDossierFields,
      {
        dossierId: asked.id,
        expectedVersion: asked.version,
        fields: { ...asked.fields, buyer: { ...asked.fields.buyer, name: 'Example Trading' } },
        sources: { 'buyer.name': { documentId: askedId, page: 1, text: 'Aan u geleverd:' } },
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara } },
    );
    expect(said.status).toBe('ok');
    expect(await dossierOf(askedId)).toMatchObject({ administrationId: null });

    expect(await routeWaitingAgainEverywhere(t.services)).toBe(1);
    expect(await dossierOf(waitingId)).toMatchObject({
      administrationId: trading,
      routing: { rule: 'buyer_legal_name' },
    });
    expect(await dossierOf(askedId)).toMatchObject({ administrationId: null, routing: { decision: 'ask' } });
    expect(await routeWaitingAgainEverywhere(t.services)).toBe(0);
  });
});

describe('who sees what', () => {
  it('refuses members and admins, and shows them nothing in the Inbox', async () => {
    for (const who of [memberCookie, adminCookie]) {
      for (const path of ['/dossiers', `/dossiers/${invoiceId}`, '/questions']) {
        const refused = await call('GET', path, undefined, who);
        expect(refused.statusCode, path).toBe(403);
        expect(refused.json().error.details.code).toBe('owner_only');
      }
      const act = await call(
        'POST',
        `/dossiers/${invoiceId}/act`,
        { action: 'reopen', expectedVersion: 1 },
        who,
      );
      expect(act.statusCode).toBe(403);
    }
    expect(await inbox(memberId)).toEqual([]);
  });

  it('signs ids, counts and versions only', async () => {
    const rows = await t.services.db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), like(events.type, 'finance.%')));
    const types = new Set(rows.map((r) => r.type));
    expect([...types]).toEqual(
      expect.arrayContaining(['finance.dossier_changed', 'finance.question_answered']),
    );
    const said = JSON.stringify(rows.map((r) => r.payload));
    for (const secret of [
      'Acme',
      'Voorbeeld',
      'Bolt',
      'INV-2026',
      'INV20260042',
      'BO-100',
      'NL000099995B12',
      'NL000099998B57',
      'NL91ABNA0417164300',
      '142800',
      '1428',
    ])
      expect(said, secret).not.toContain(secret);
  });
});

describe('an invoice under reverse charge in a KOR period', () => {
  type Line = { accountCode: string; vatCode: string | null; debit: number; credit: number };
  const proposalOf = async (dossierId: string) => {
    const [live] = await liveProposals(dossierId);
    if (!live) throw new Error('no draft');
    const got = await call('GET', `/proposals/${live.id}`);
    expect(got.statusCode, got.body).toBe(200);
    return got.json().proposal as { lines: Line[] };
  };

  /** The owner's answer to “Which business is this for?” when the invoice doesn't say. */
  const placedInHolding = async (dossier: {
    id: string;
    version: number;
    administrationId: string | null;
  }) => {
    if (dossier.administrationId !== null) return dossier;
    const routed = await call('POST', `/dossiers/${dossier.id}/route`, {
      expectedVersion: dossier.version,
      administrationId: holding,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    await t.services.background.settle();
    return routed.json().dossier;
  };

  beforeAll(async () => {
    const got = await call('GET', `/administrations/${holding}`);
    const changed = await call('PATCH', `/administrations/${holding}`, {
      expectedVersion: got.json().administration.version,
      changes: {
        formKind: 'bv',
        vatFiling: 'kor',
        vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
      },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    // A supplier booked before, so its invoices go to its own account rather than waiting on suspense.
    await t.services.db.insert(financeCounterparties).values({
      id: newId('financeCounterparty'),
      burrowId: TEST_BURROW_ID,
      name: 'Voorbeeld Bouw B.V.',
      nameNorm: normalizeCounterpartyName('Voorbeeld Bouw B.V.'),
      country: 'NL',
      vatId: null,
      ibans: ['NL62TEST0987654321'],
      defaultAccountCode: { [holding]: '4100' },
      defaultVatCode: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it('keeps “btw verlegd” on a Dutch supplier’s PDF to the draft: cost, VAT due and no input VAT', async () => {
    const pdf = minimalPdfPages([
      [
        'Voorbeeld Bouw B.V.',
        'Bouwweg 3',
        '1234 AB Utrecht',
        'Factuur aan:',
        ...TO_HOLDING,
        'Factuur',
        'Factuurnummer: RC-2026-0001',
        'Factuurdatum: 01-12-2026',
      ],
      [
        'Subtotaal EUR 1.000,00',
        'Btw 21% verlegd EUR 0,00',
        'Totaal te betalen EUR 1.000,00',
        'Gelieve te betalen op NL62 TEST 0987 6543 21 t.n.v. Voorbeeld Bouw B.V.',
      ],
    ]);
    const ref = { connectionId: 'con_mailtest0091', messageId: 'msg-0091', adminIds: [holding] };
    const dossier = await dossierOf(await mailed('RC-2026-0001.pdf', pdf, ref));
    expect(dossier).toMatchObject({ administrationId: holding, kind: 'purchase_invoice' });
    expect(dossier.fields.vat).toEqual([expect.objectContaining({ vatCode: 'nl_reverse_charge', vat: 0 })]);
    const draft = await proposalOf(dossier.id);
    const codes = draft.lines.map((l) => l.vatCode);
    expect(codes).toContain('nl_reverse_charge');
    expect(codes).toContain('none');
    expect(draft.lines.some((l) => l.accountCode === '1520')).toBe(false);
    const [live] = await liveProposals(dossier.id);
    const todo = await call('GET', `/todo?administrationId=${holding}&limit=50`);
    expect(todo.statusCode, todo.body).toBe(200);
    const row = todo.json().items.find((i: { proposal?: { id: string } }) => i.proposal?.id === live?.id) as
      | { proposal: { readyNotes?: { code: string }[] } }
      | undefined;
    expect(row?.proposal.readyNotes).toContainEqual(
      expect.objectContaining({ code: 'incidental_vat_return' }),
    );
  });

  it('waits on review for “Reverse charge” from abroad, whatever VAT-free code the supplier taught', async () => {
    await t.services.db.insert(financeCounterparties).values({
      id: newId('financeCounterparty'),
      burrowId: TEST_BURROW_ID,
      name: 'Example Software GmbH',
      nameNorm: normalizeCounterpartyName('Example Software GmbH'),
      country: 'DE',
      vatId: 'DE123456789',
      ibans: ['DE89370400440532013000'],
      defaultAccountCode: { [holding]: '4100' },
      defaultVatCode: { [holding]: 'none' },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const pdf = minimalPdfPages([
      [
        'Example Software GmbH',
        'USt-IdNr. DE123456789',
        'Rechnung an:',
        ...TO_HOLDING,
        'Invoice number: ES-2026-0042',
        'Invoice date: 01-12-2026',
      ],
      [
        'Subtotal EUR 1.000,00',
        'VAT 0% EUR 0,00',
        'Reverse charge',
        'Total EUR 1.000,00',
        'Pay to DE89 3704 0044 0532 0130 00',
      ],
    ]);
    const ref = { connectionId: 'con_mailtest0093', messageId: 'msg-0093', adminIds: [holding] };
    const dossier = await dossierOf(await mailed('ES-2026-0042.pdf', pdf, ref));
    expect(dossier).toMatchObject({ administrationId: holding, kind: 'purchase_invoice' });
    expect(dossier.fields.vat).toEqual([expect.objectContaining({ vatCode: 'review', vat: 0 })]);
    expect(dossier.evidence['vat.0.vatCode']?.text).toMatch(/reverse charge/i);
    const draft = await proposalOf(dossier.id);
    expect(draft.lines.map((l) => l.vatCode)).toContain('review');
    // Not drafted at the full amount as if VAT-free: the owner says what it is, and the incidental return follows.
    expect(draft.lines.filter((l) => l.accountCode === '4100').every((l) => l.vatCode !== 'none')).toBe(true);
  });

  it('drafts a Dutch subcontractor’s “Btw 21% verlegd” that doesn’t place the buyer, asking about its VAT', async () => {
    const pdf = minimalPdfPages([
      [
        'Voorbeeld Bouw B.V.',
        'Bouwweg 3',
        '1234 AB Utrecht',
        'Btw-nummer: NL000099995B12',
        'Factuur',
        'Factuurnummer: RC-2026-0002',
        'Factuurdatum: 02-12-2026',
      ],
      [
        'Subtotaal EUR 1.000,00',
        'Btw 21% verlegd EUR 0,00',
        'Totaal te betalen EUR 1.000,00',
        'Gelieve te betalen op NL62 TEST 0987 6543 21 t.n.v. Voorbeeld Bouw B.V.',
      ],
    ]);
    const ref = { connectionId: 'con_mailtest0095', messageId: 'msg-0095', adminIds: [holding] };
    const dossier = await placedInHolding(await dossierOf(await mailed('RC-2026-0002.pdf', pdf, ref)));
    expect(dossier).toMatchObject({ administrationId: holding, kind: 'purchase_invoice' });
    expect(dossier.fields.vat).toEqual([expect.objectContaining({ vatCode: 'review', rate: '21', vat: 0 })]);
    // The sums agree: a draft asks about its VAT, rather than “The VAT doesn’t match its rate”.
    const draft = await proposalOf(dossier.id);
    expect(draft.lines).toContainEqual(expect.objectContaining({ accountCode: '4100', vatCode: 'review' }));
  });

  it('takes a German contractor’s “Btw 21% verlegd” to a KOR buyer to the incidental return', async () => {
    await t.services.db.insert(financeCounterparties).values({
      id: newId('financeCounterparty'),
      burrowId: TEST_BURROW_ID,
      name: 'Example Montage GmbH',
      nameNorm: normalizeCounterpartyName('Example Montage GmbH'),
      country: 'DE',
      vatId: 'DE111222333',
      ibans: ['DE62370400440532013001'],
      defaultAccountCode: { [holding]: '4100' },
      defaultVatCode: { [holding]: 'eu_services' },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const pdf = minimalPdfPages([
      [
        'Example Montage GmbH',
        'USt-IdNr. DE111222333',
        'Invoice to:',
        ...TO_HOLDING,
        'Invoice number: EM-2026-0007',
        'Invoice date: 02-12-2026',
      ],
      [
        'Subtotal EUR 1.000,00',
        'Btw 21% verlegd EUR 0,00',
        'Total EUR 1.000,00',
        'Pay to DE62 3704 0044 0532 0130 01',
      ],
    ]);
    const ref = { connectionId: 'con_mailtest0096', messageId: 'msg-0096', adminIds: [holding] };
    const dossier = await placedInHolding(await dossierOf(await mailed('EM-2026-0007.pdf', pdf, ref)));
    expect(dossier).toMatchObject({ administrationId: holding, kind: 'purchase_invoice' });
    expect(dossier.fields.vat).toEqual([expect.objectContaining({ vatCode: 'review', rate: '21', vat: 0 })]);
    const draft = await proposalOf(dossier.id);
    expect(draft.lines.map((l) => l.vatCode)).toContain('eu_services');
    expect(draft.lines.some((l) => l.accountCode === '1520')).toBe(false);
    const [live] = await liveProposals(dossier.id);
    const todo = await call('GET', `/todo?administrationId=${holding}&limit=50`);
    expect(todo.statusCode, todo.body).toBe(200);
    const row = todo.json().items.find((i: { proposal?: { id: string } }) => i.proposal?.id === live?.id) as
      | { proposal: { readyNotes?: { code: string }[] } }
      | undefined;
    expect(row?.proposal.readyNotes).toContainEqual(
      expect.objectContaining({ code: 'incidental_vat_return' }),
    );
  });

  it('keeps a UBL reverse-charge group it can’t place on review, whatever VAT-free code the supplier taught', async () => {
    await t.services.db.insert(financeCounterparties).values({
      id: newId('financeCounterparty'),
      burrowId: TEST_BURROW_ID,
      name: 'Example Hosting GmbH',
      nameNorm: normalizeCounterpartyName('Example Hosting GmbH'),
      country: 'DE',
      vatId: 'DE987654321',
      ibans: ['DE35370400440532013002'],
      defaultAccountCode: { [holding]: '4100' },
      defaultVatCode: { [holding]: 'none' },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // A German supplier's AE invoice whose buyer has no country and no VAT id.
    const xml = new TextDecoder()
      .decode(await readBytes('ubl-reverse-charge.xml'))
      .replace('RC-2026-0007', 'DE-2026-0011')
      .replace('Acme Supplies B.V.', 'Example Hosting GmbH')
      .replace('Acme Supplies', 'Example Hosting GmbH')
      .replace('NL000099995B12', 'DE987654321')
      .replace(
        '<cbc:IdentificationCode>NL</cbc:IdentificationCode>',
        '<cbc:IdentificationCode>DE</cbc:IdentificationCode>',
      )
      .replace('NL91ABNA0417164300', 'DE35370400440532013002')
      .replace(/(<cac:AccountingCustomerParty>[\s\S]*?)<cac:Country>[\s\S]*?<\/cac:Country>/, '$1')
      .replace(
        /(<cac:AccountingCustomerParty>[\s\S]*?)<cac:PartyTaxScheme>[\s\S]*?<\/cac:PartyTaxScheme>/,
        '$1',
      );
    const ref = { connectionId: 'con_mailtest0094', messageId: 'msg-0094', adminIds: [holding] };
    const dossier = await dossierOf(await mailed('DE-2026-0011.xml', new TextEncoder().encode(xml), ref));
    expect(dossier).toMatchObject({ administrationId: holding, kind: 'purchase_invoice' });
    expect(dossier.fields.buyer.vatId ?? null).toBeNull();
    expect(dossier.fields.vat).toEqual([expect.objectContaining({ vatCode: 'review', vat: 0 })]);
    expect(dossier.evidence['vat.0.vatCode']).toBeTruthy();
    const draft = await proposalOf(dossier.id);
    expect(draft.lines.map((l) => l.vatCode)).toContain('review');
    expect(draft.lines.filter((l) => l.accountCode === '4100').every((l) => l.vatCode !== 'none')).toBe(true);
  });

  it('asks the rate of a UBL invoice under reverse charge at 0% rather than booking it VAT-free', async () => {
    const ref = { connectionId: 'con_mailtest0092', messageId: 'msg-0092', adminIds: [holding] };
    const dossier = await dossierOf(
      await mailed('RC-2026-0007.xml', await readBytes('ubl-reverse-charge.xml'), ref),
    );
    expect(dossier.fields.vat).toEqual([
      expect.objectContaining({ vatCode: 'nl_reverse_charge', rate: '0' }),
    ]);
    const draft = await proposalOf(dossier.id);
    expect(draft.lines.map((l) => l.vatCode)).toContain('review');
    expect(draft.lines.map((l) => l.vatCode)).not.toContain('none');
  });
});

async function readBytes(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(new URL(`../formats/fixtures/${name}`, import.meta.url)));
}
