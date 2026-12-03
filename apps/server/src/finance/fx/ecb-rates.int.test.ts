/**
 * The ECB's reference rates for euro books (docs/architecture/finance.md, “ECB rates”): the box asks the ECB nothing
 * while Finance is off or no document in another currency waits; the first one brings its currency's history once,
 * then the rates once a day; a ready invoice in that currency is drafted at its invoice date's rate (the last one
 * before a weekend), with the day kept on the draft and shown in its note; a currency the ECB doesn't quote keeps the
 * owner's question; the owner changes the rate on the draft; approval books at the rate the draft holds. The ECB is
 * answered from recorded answers, never the network. Needs Postgres: the rates, states and drafts are rows written
 * through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, invertEcbRate } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeFxCurrencies,
  financeFxRates,
  financeProposals,
} from '../../db/schema/index';
import { type OpenDataAnswer, useOpenDataForTests } from '../../lib/open-data';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { draftReadyDossiers } from '../booking/dossiers';
import { refreshFxRates } from './refresh';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let supplier = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });
const db = () => t.services.db;

/** What the ECB answered on 3 December 2026, kept beside the unit test. */
const recorded = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name));
const asked: string[] = [];
const answer = (status: number, body: Buffer): OpenDataAnswer => ({ status, headers: {}, body });

/** 18:30 in Frankfurt on Thursday 3 December 2026: that day's rates are out. */
const THURSDAY = new Date('2026-12-03T17:30:00Z');
const realClock = () => new Date();

function invoice(over: Partial<InvoiceFields>): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    supplier: { ...emptyInvoiceFields().supplier, name: 'Example Tools Inc.' },
    totalNet: 10000,
    totalVat: 2100,
    totalGross: 12100,
    vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
    ...over,
  };
}

/** A ready invoice in `currency`, dated `issueDate`, with its PDF. */
async function readyInvoice(currency: string, issueDate: string, number: string): Promise<string> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const at = t.services.clock();
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: 'invoice.pdf',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: at,
      createdAt: at,
      updatedAt: at,
    });
  const dossierId = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      kind: 'purchase_invoice',
      status: 'ready',
      fields: invoice({ currency, issueDate, invoiceNumber: number }),
      counterpartyId: supplier,
      createdAt: at,
      updatedAt: at,
    });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId, role: 'pdf', createdAt: at });
  return dossierId;
}

const drafts = async (dossierId: string) =>
  (await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId))).filter(
    (p) => p.status === 'draft',
  );

async function refresh(): Promise<number> {
  const stored = await refreshFxRates(t.services, TEST_BURROW_ID);
  await t.services.background.settle();
  return stored;
}

const usdState = async () =>
  (
    await db()
      .select()
      .from(financeFxCurrencies)
      .where(and(eq(financeFxCurrencies.burrowId, TEST_BURROW_ID), eq(financeFxCurrencies.currency, 'USD')))
  )[0];

beforeAll(async () => {
  t.services.clock = () => THURSDAY;
  useOpenDataForTests(t.services, async (url) => {
    asked.push(url);
    const u = new URL(url);
    if (u.hostname !== 'data-api.ecb.europa.eu') return answer(404, Buffer.from(''));
    // The history and the daily answers both stand in for what the ECB had on 3 December.
    if (u.pathname.endsWith('/D.USD.EUR.SP00.A')) return answer(200, recorded('ecb-usd-2026-11.csv'));
    return answer(404, recorded('ecb-404.txt'));
  });
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const created = await call('POST', '/administrations', {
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
  expect(created.statusCode, created.body).toBe(201);
  holding = created.json().administration.id;
  supplier = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: supplier,
      burrowId: TEST_BURROW_ID,
      name: 'Example Tools Inc.',
      nameNorm: 'example tools',
      // Saved as Dutch: its invoices' 21% is booked as Dutch VAT, so the drafts here can be approved.
      country: 'NL',
      defaultAccountCode: { [holding]: '4220' },
      createdAt: THURSDAY,
      updatedAt: THURSDAY,
    });
});

afterAll(() => {
  t.services.clock = realClock;
});

describe('asking the ECB', () => {
  it('asks nothing while no document in another currency waits, nor while Finance is off', async () => {
    await readyInvoice('EUR', '2026-12-01', '2026-E1');
    expect(await refresh()).toBe(0);
    expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
    await readyInvoice('USD', '2026-11-20', '2026-0');
    expect(await refresh()).toBe(0);
    expect(asked).toEqual([]);
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  });

  it('brings a currency’s history once and drafts the waiting invoice at its date’s rate', async () => {
    const dossierId = await readyInvoice('USD', '2026-12-03', '2026-1001');
    // Without a rate booking drafts nothing: the owner's question stays until the rates are in.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    expect(await drafts(dossierId)).toEqual([]);

    expect(await refresh()).toBe(24);
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0] as string).searchParams.has('startPeriod')).toBe(false);
    expect(await usdState()).toMatchObject({ state: 'known', coveredThrough: '2026-12-03' });

    const [draft] = await drafts(dossierId);
    if (!draft) throw new Error('no draft');
    const rate = invertEcbRate('1.0827');
    expect(draft).toMatchObject({ madeBy: 'rule', fxDate: '2026-12-03' });
    expect(new Set(draft.lines.map((l) => `${l.sourceCurrency} ${l.fxRate} ${l.fxSource}`))).toEqual(
      new Set([`USD ${rate} ecb`]),
    );
    // $121.00 at 0.9236168837 is €111.76.
    expect(draft.lines.find((l) => l.itemRef)).toMatchObject({ credit: 11176, sourceAmount: 12100 });

    // The draft says which rate and which day, read from the draft itself.
    const shown = (await call('GET', `/proposals/${draft.id}`)).json().proposal;
    expect(shown.fxDate).toBe('2026-12-03');
    expect(shown.readyNotes).toContainEqual({
      code: 'ecb_rate',
      currency: 'USD',
      rate,
      date: '2026-12-03',
    });

    // Asked again the same evening: nothing new to ask.
    expect(await refresh()).toBe(0);
    expect(asked).toHaveLength(1);
  });

  it('asks once a day after that, from a week before the last day it has', async () => {
    t.services.clock = () => new Date('2026-12-04T16:30:00Z');
    await refresh();
    expect(asked).toHaveLength(2);
    expect(new URL(asked[1] as string).searchParams.get('startPeriod')).toBe('2026-11-26');
    expect((await usdState())?.coveredThrough).toBe('2026-12-04');
    t.services.clock = () => THURSDAY;
  });

  it('takes the last rate before a weekend, and the document page names it', async () => {
    // Sunday 29 November: the ECB's last rate before it is Friday 27 November's.
    const dossierId = await readyInvoice('USD', '2026-11-29', '2026-1002');
    const page = (await call('GET', `/dossiers/${dossierId}`)).json();
    expect(page.ecbRate).toEqual({ currency: 'USD', rate: invertEcbRate('1.0957'), date: '2026-11-27' });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [draft] = await drafts(dossierId);
    expect(draft?.fxDate).toBe('2026-11-27');
  });

  it('keeps the owner’s question for a currency the ECB doesn’t quote', async () => {
    const dossierId = await readyInvoice('AED', '2026-12-02', '2026-A1');
    const before = asked.length;
    await refresh();
    expect(asked.length).toBe(before + 1);
    expect(asked.at(-1)).toContain('/D.AED.EUR.SP00.A');
    const [state] = await db()
      .select()
      .from(financeFxCurrencies)
      .where(and(eq(financeFxCurrencies.burrowId, TEST_BURROW_ID), eq(financeFxCurrencies.currency, 'AED')));
    expect(state).toMatchObject({ state: 'missing', coveredThrough: null });
    expect(await drafts(dossierId)).toEqual([]);
    expect((await call('GET', `/dossiers/${dossierId}`)).json().ecbRate).toBeNull();
    // Not asked again within the week.
    await refresh();
    expect(asked.length).toBe(before + 1);
  });
});

describe('the rate on a draft', () => {
  const ecbDraft = async (number: string) => {
    const dossierId = await readyInvoice('USD', '2026-12-02', number);
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [draft] = await drafts(dossierId);
    if (!draft) throw new Error('no draft');
    return draft;
  };
  const sum = (lines: readonly ProposalLine[]) => lines.reduce((a, l) => a + l.debit - l.credit, 0);

  it('changes to the owner’s rate on the draft, every amount in dollars converted again', async () => {
    const draft = await ecbDraft('2026-1003');
    expect(draft.fxDate).toBe('2026-12-02');
    const changed = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0.95',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const proposal = changed.json().proposal;
    expect(proposal).toMatchObject({ fxDate: null, edited: true, madeBy: 'person' });
    expect(proposal.readyNotes ?? []).not.toContainEqual(expect.objectContaining({ code: 'ecb_rate' }));
    const foreign = (proposal.lines as ProposalLine[]).filter((l) => l.sourceAmount !== null);
    expect(new Set(foreign.map((l) => `${l.fxRate} ${l.fxSource}`))).toEqual(new Set(['0.95 manual']));
    expect(foreign.find((l) => l.itemRef)).toMatchObject({ credit: 11495, sourceAmount: 12100 });
    expect(sum(proposal.lines)).toBe(0);

    const approved = await call('POST', `/proposals/${draft.id}/approve`, {
      expectedVersion: proposal.version,
      idempotencyKey: `approve-${draft.id}`,
    });
    expect(approved.statusCode, approved.body).toBe(200);
  });

  it('goes back to the ECB’s rate and day when the owner gives that rate again', async () => {
    const draft = await ecbDraft('2026-1006');
    const own = (
      await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, fxRate: '0.95' })
    ).json().proposal;
    const ecb = invertEcbRate('1.0856') as string;
    const back = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: own.version,
      fxRate: ecb,
    });
    expect(back.statusCode, back.body).toBe(200);
    const proposal = back.json().proposal;
    expect(proposal.fxDate).toBe('2026-12-02');
    const foreign = (proposal.lines as ProposalLine[]).filter((l) => l.sourceAmount !== null);
    expect(new Set(foreign.map((l) => `${l.fxRate} ${l.fxSource}`))).toEqual(new Set([`${ecb} ecb`]));
    expect(proposal.readyNotes).toContainEqual(
      expect.objectContaining({ code: 'ecb_rate', date: '2026-12-02' }),
    );
  });

  it('refuses a rate that is none, and lines with a rate together', async () => {
    const draft = await ecbDraft('2026-1004');
    const zero = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0',
    });
    expect(zero.statusCode).toBe(400);
    const both = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0.95',
      lines: draft.lines,
    });
    expect(both.statusCode).toBe(400);
    expect((await drafts(draft.dossierId as string))[0]?.version).toBe(draft.version);
  });

  it('books at the rate the draft holds, whatever the box stores later', async () => {
    const draft = await ecbDraft('2026-1005');
    // A quote the ECB corrected afterwards doesn't move the draft.
    await db()
      .update(financeFxRates)
      .set({ quote: '1.2' })
      .where(and(eq(financeFxRates.currency, 'USD'), eq(financeFxRates.day, '2026-12-02')));
    const approved = await call('POST', `/proposals/${draft.id}/approve`, {
      expectedVersion: draft.version,
      idempotencyKey: `approve-${draft.id}`,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    // Every line in dollars keeps the draft's rate; a cent's rounding is in euros only.
    const dollars = (approved.json().entry.lines as ProposalLine[]).filter((l) => l.sourceCurrency === 'USD');
    expect(dollars.length).toBeGreaterThan(0);
    expect(new Set(dollars.map((l) => `${l.fxRate} ${l.fxSource}`))).toEqual(
      new Set([`${invertEcbRate('1.0856')} ecb`]),
    );
  });
});
