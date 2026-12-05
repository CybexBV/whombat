/**
 * Finance's documents in Files (`shelf.ts`): every business shows (one without documents too), an invoice sits in its
 * business's year under its kind, a second copy of it stays out, a document uploaded to keep becomes an other document
 * of the business it was added in (asking nothing, in no Inbox item) or waits in staging without one, a dossier moved to
 * another business goes with it, folders page newest day first, and only the owner reads any of it. Needs Postgres:
 * where a document sits is worked out by one query over the dossiers, imports and documents, grouped and paged there.
 */
import { writeFile } from 'node:fs/promises';
import type { FinanceArchiveTree } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { burrows, financeDossierDocuments, principals } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { READ_IN_THREAD } from '../test/finance-read';
import { useTestServer } from '../test/harness';
import { minimalPdfPages } from '../test/pdf';
import { sessionFor } from '../test/tokens';
import { financeNeedsYou } from './inbox';
import { startFinance } from './start';
import { financeUploadTarget } from './uploads';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let memberCookie = '';
let holding = '';
let trading = '';
let stop: () => void = () => {};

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
  tradeNames: [],
};
const HOLDING = {
  ...ADMIN,
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  registrationId: '00099998',
  vatId: 'NL000099998B57',
  addresses: [{ street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' }],
};
const TRADING = {
  ...ADMIN,
  name: 'Trading',
  legalName: 'Example Trading B.V.',
  registrationId: '00099981',
  vatId: 'NL000099981B01',
  addresses: [{ street: 'Handelsweg 5', postcode: '5678 CD', city: 'Rotterdam', country: 'NL' }],
};

/** A made-up supplier's invoice to Holding as PDF text; `copy` changes the bytes, not the invoice. */
function invoicePdf(number: string, copy = '', day = '01-12-2026'): Buffer {
  return minimalPdfPages([
    [
      'Acme Supplies B.V.',
      'Voorbeeldstraat 1',
      '1234 AB Utrecht',
      'Factuur aan:',
      'Voorbeeld Holding B.V.',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      'Uw btw-nummer: NL000099998B57',
      `Factuur${copy}`,
      `Factuurnummer: ${number}`,
      `Factuurdatum: ${day}`,
    ],
    [
      'Subtotaal EUR 1.000,00',
      'Btw 21% over EUR 1.000,00 EUR 210,00',
      'Totaal te betalen EUR 1.210,00',
      'Gelieve te betalen op NL91 ABNA 0417 1643 00 t.n.v. Acme Supplies B.V.',
    ],
  ]);
}

const contractPdf = (title: string) =>
  minimalPdfPages([[title, 'Huurovereenkomst kantoorruimte', 'Ingangsdatum 1 januari 2026']]);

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

async function dossierOf(documentId: string) {
  const [link] = await t.services.db
    .select({ id: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, documentId));
  if (!link) throw new Error('no dossier');
  const got = await call('GET', `/dossiers/${link.id}`);
  expect(got.statusCode, got.body).toBe(200);
  return got.json().dossier;
}

async function tree(): Promise<FinanceArchiveTree> {
  const got = await call('GET', '/archive');
  expect(got.statusCode, got.body).toBe(200);
  return got.json();
}

/** How many documents a business (null: staging) holds in a year's folder. */
function countIn(tree: FinanceArchiveTree, adminId: string | null, year: number, folder: string): number {
  const business = tree.businesses.find((b) => b.administrationId === adminId);
  return business?.years.find((y) => y.year === year)?.folders.find((f) => f.folder === folder)?.count ?? 0;
}

const list = (query: string) => call('GET', `/archive/documents?${query}`);
const thisYear = () => Number(new Date().toISOString().slice(0, 4));

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const memberId = await addTestMember(t, 'Noor', 'work', IDS.mara);
  memberCookie = (await sessionFor(t.services, memberId)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', HOLDING);
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;
  const other = await call('POST', '/administrations', TRADING);
  expect(other.statusCode, other.body).toBe(201);
  trading = other.json().administration.id;
  stop = startFinance(t.services, READ_IN_THREAD);
});

afterAll(() => stop());

describe('Finance’s documents in Files', () => {
  let first = '';
  let second = '';
  let invoiceYear = 0;

  it('files an invoice in its business’s year under purchases, and leaves a second copy of it out', async () => {
    first = await upload('acme-1001.pdf', invoicePdf('SHELF-1001'));
    const dossier = await dossierOf(first);
    expect(dossier.administrationId).toBe(holding);
    invoiceYear = Number((dossier.fields.issueDate ?? new Date().toISOString()).slice(0, 4));
    const copy = await upload('acme-1001-copy.pdf', invoicePdf('SHELF-1001', ' (kopie)'));
    expect((await dossierOf(copy)).status).toBe('duplicate');
    const got = await tree();
    expect(countIn(got, holding, invoiceYear, 'purchases')).toBe(1);
    const business = got.businesses.find((b) => b.administrationId === holding);
    expect(business?.name).toBe('Holding');
    // A business without documents shows too, so a first one can be added there.
    expect(got.businesses.find((b) => b.administrationId === trading)).toMatchObject({
      count: 0,
      lastAddedAt: null,
      years: [],
    });

    const page = await list(`administrationId=${holding}&year=${invoiceYear}&folder=purchases`);
    expect(page.statusCode, page.body).toBe(200);
    const [entry] = page.json().documents;
    expect(entry).toMatchObject({
      dossierId: dossier.id,
      importId: null,
      counterpartyName: expect.stringContaining('Acme'),
      invoiceNumber: 'SHELF-1001',
    });
    expect(entry.document.id).toBe(first);
  });

  it('pages a folder newest day first', async () => {
    second = await upload('acme-1002.pdf', invoicePdf('SHELF-1002', '', '02-12-2026'));
    expect(countIn(await tree(), holding, invoiceYear, 'purchases')).toBe(2);
    const one = await list(`administrationId=${holding}&year=${invoiceYear}&folder=purchases&limit=1`);
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json().documents).toHaveLength(1);
    const cursor = one.json().nextCursor as string;
    expect(cursor).toBeTruthy();
    const two = await list(
      `administrationId=${holding}&year=${invoiceYear}&folder=purchases&limit=1&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(two.statusCode, two.body).toBe(200);
    expect(one.json().documents[0].document.id).toBe(second);
    expect(two.json().documents[0].document.id).toBe(first);
    expect(two.json().nextCursor).toBeNull();
  });

  it('keeps a document that isn’t an invoice in the business it was added in, asking nothing', async () => {
    const before = await financeNeedsYou({
      db: t.services.db,
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date(),
      locale: 'en',
    });
    const kept = await upload('huurcontract.pdf', contractPdf('Huurcontract Trading'), {
      purpose: 'keep',
      administrationId: trading,
    });
    const dossier = await dossierOf(kept);
    expect(dossier).toMatchObject({ status: 'not_invoice', kind: 'other', administrationId: trading });
    expect(dossier.questions.filter((q: { status: string }) => q.status === 'open')).toEqual([]);
    const after = await financeNeedsYou({
      db: t.services.db,
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date(),
      locale: 'en',
    });
    expect(after.length).toBe(before.length);
    expect(countIn(await tree(), trading, thisYear(), 'other')).toBe(1);
  });

  it('keeps one without a business in staging, which comes last', async () => {
    await upload('brief-belastingdienst.pdf', contractPdf('Brief van de Belastingdienst'), {
      purpose: 'keep',
    });
    const got = await tree();
    expect(countIn(got, null, thisYear(), 'other')).toBe(1);
    expect(got.businesses.at(-1)?.administrationId).toBeNull();
    const page = await list(`staging=true&year=${thisYear()}&folder=other`);
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().documents).toHaveLength(1);
  });

  it('moves a dossier the owner puts in another business along with it', async () => {
    const dossier = await dossierOf(second);
    const routed = await call('POST', `/dossiers/${dossier.id}/route`, {
      administrationId: trading,
      expectedVersion: dossier.version,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    const got = await tree();
    expect(countIn(got, holding, invoiceYear, 'purchases')).toBe(1);
    expect(countIn(got, trading, invoiceYear, 'purchases')).toBe(1);
  });

  it('asks which business, and answers only the owner', async () => {
    expect((await list(`year=${thisYear()}&folder=other`)).statusCode).toBe(400);
    const member = await call('GET', '/archive', undefined, memberCookie);
    expect(member.statusCode).toBe(403);
    expect(member.json().error.details.code).toBe('owner_only');
  });
});
