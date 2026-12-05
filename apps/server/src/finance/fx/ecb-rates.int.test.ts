/**
 * The ECB's reference rates for euro books (docs/architecture/finance.md, “ECB rates”): the box asks the ECB nothing
 * while Finance is off or no invoice or receipt in another currency waits; the first foreign invoice or receipt brings
 * its currency's history once, in pages, then the rates while a day is due, a day counting only once an answer holds
 * its quote; an answer it can't read, or a failed one, stores nothing; one round at a time per box, none after Finance
 * is switched off; a ready invoice in that currency is drafted at its invoice date's rate (the last one before a
 * weekend), with the day kept on the draft and shown in its note; a currency the ECB doesn't quote keeps the owner's
 * question; the owner changes the rate on the draft, refused when the draft can't be converted exactly; a credit note
 * takes its invoice's rate and never takes back more euros than are open; approval books at the rate the draft holds.
 * The ECB is answered from recorded answers, never the network. Needs Postgres: the rates, states, drafts and the
 * entries they post are rows written through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import {
  convertMinor,
  emptyInvoiceFields,
  invertEcbRate,
  percentOf,
  withReverseChargeVat,
} from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeFxCurrencies,
  financeFxRates,
  financeLines,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { type OpenDataAnswer, type OpenDataOptions, useOpenDataForTests } from '../../lib/open-data';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { draftReadyDossiers, listenForReadyDossiers } from '../booking/dossiers';
import { financeSigner } from '../principal';
import { ECB_DEADLINE_MS, ECB_FIRST_DAY, ECB_TIMEOUT_MS, ecbPages } from './ecb';
import { financeStoreFxRates } from './rates';
import { fxRefreshSoon, listenForRatesWanted, refreshAllFxRates, refreshFxRates } from './refresh';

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
/** How long each request was told to wait, in the order asked. */
const waits: (OpenDataOptions | undefined)[] = [];
/** The pages of a currency's whole history up to the test's Thursday. */
const HISTORY_PAGES = ecbPages(ECB_FIRST_DAY, '2026-12-03', 1).length;
const answer = (status: number, body: Buffer | string): OpenDataAnswer => ({
  status,
  headers: {},
  body: Buffer.from(body),
});
const HEADER = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE';
const ecbRow = (currency: string, day: string, quote: string) =>
  `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${quote}`;

/**
 * What the stand-in ECB has, per currency: the recorded US dollar answer, and the rows a test adds. It answers as the
 * real one did when asked on 3 December 2026: the rows of the period asked, an empty 200 for a period without any, a
 * 404 for a series it doesn't have.
 */
const ecbHas = new Map<string, string[]>();
/** A test's own answer for a request, before the stand-in's; null lets the stand-in answer. */
let before: ((u: URL) => Promise<OpenDataAnswer | null>) | null = null;
const askedFor = (currency: string) => asked.filter((u) => u.includes(`D.${currency}.EUR`)).length;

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

/** A ready document (an invoice unless said) in `currency`, dated `issueDate`, with its PDF. */
async function readyDossier(
  currency: string,
  issueDate: string,
  number: string,
  more: {
    kind?: string;
    fields?: Partial<InvoiceFields>;
    relatedDossierId?: string;
    counterpartyId?: string;
  } = {},
): Promise<string> {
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
      kind: (more.kind ?? 'purchase_invoice') as 'purchase_invoice',
      status: 'ready',
      fields: invoice({ currency, issueDate, invoiceNumber: number, ...more.fields }),
      counterpartyId: more.counterpartyId ?? supplier,
      relatedDossierId: more.relatedDossierId ?? null,
      createdAt: at,
      updatedAt: at,
    });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId, role: 'pdf', createdAt: at });
  return dossierId;
}
const readyInvoice = (currency: string, issueDate: string, number: string) =>
  readyDossier(currency, issueDate, number);

const drafts = async (dossierId: string) =>
  (await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId))).filter(
    (p) => p.status === 'draft',
  );

async function refresh(): Promise<number> {
  const stored = await refreshFxRates(t.services, TEST_BURROW_ID);
  await t.services.background.settle();
  return stored;
}

const stateOf = async (currency: string) =>
  (
    await db()
      .select()
      .from(financeFxCurrencies)
      .where(
        and(eq(financeFxCurrencies.burrowId, TEST_BURROW_ID), eq(financeFxCurrencies.currency, currency)),
      )
  )[0];
const usdState = () => stateOf('USD');
const ratesOf = async (currency: string) =>
  db()
    .select()
    .from(financeFxRates)
    .where(and(eq(financeFxRates.burrowId, TEST_BURROW_ID), eq(financeFxRates.currency, currency)));

let approvals = 0;
const approve = (id: string, version: number) =>
  call('POST', `/proposals/${id}/approve`, {
    expectedVersion: version,
    idempotencyKey: `approve-ecb-${++approvals}-${id}`.slice(0, 64),
  });

beforeAll(async () => {
  t.services.clock = () => THURSDAY;
  ecbHas.set(
    'USD',
    recorded('ecb-usd-2026-11.csv')
      .toString('utf8')
      .split(/\r?\n/)
      .slice(1)
      .filter((l) => l.trim() !== ''),
  );
  useOpenDataForTests(t.services, async (url, _headers, options) => {
    asked.push(url);
    waits.push(options);
    const u = new URL(url);
    if (u.hostname !== 'data-api.ecb.europa.eu') return answer(404, '');
    const own = before ? await before(u) : null;
    if (own) return own;
    const currencies = (u.pathname.split('/').at(-1) ?? '').split('.')[1]?.split('+') ?? [];
    if (!currencies.some((c) => ecbHas.has(c))) return answer(404, recorded('ecb-404.txt'));
    const from = u.searchParams.get('startPeriod') ?? '0000-00-00';
    const to = u.searchParams.get('endPeriod') ?? '9999-99-99';
    const rows = currencies
      .flatMap((c) => ecbHas.get(c) ?? [])
      .filter((l) => {
        const day = l.split(',')[6] ?? '';
        return day >= from && day <= to;
      });
    return answer(200, rows.length > 0 ? [HEADER, ...rows].join('\r\n') : '');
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
  supplier = await newSupplier('Example Tools Inc.');
});

/**
 * A supplier saved as Dutch: its invoices' 21% is booked as Dutch VAT, so the drafts here can be approved. A test whose
 * approval teaches booking another account or VAT for its supplier has one of its own.
 */
async function newSupplier(name: string): Promise<string> {
  const id = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: name.toLowerCase(),
      country: 'NL',
      defaultAccountCode: { [holding]: '4220' },
      createdAt: THURSDAY,
      updatedAt: THURSDAY,
    });
  return id;
}

afterAll(() => {
  t.services.clock = realClock;
});

let receipt = '';

describe('asking the ECB', () => {
  it('asks nothing while no document in another currency waits, nor while Finance is off', async () => {
    await readyInvoice('EUR', '2026-12-01', '2026-E1');
    expect(await refresh()).toBe(0);
    expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
    // While Finance is off, neither a foreign receipt nor a foreign invoice makes the box talk to the ECB.
    receipt = await readyDossier('USD', '2026-12-01', '2026-R1', {
      kind: 'receipt',
      fields: { documentType: 'receipt' },
    });
    await readyInvoice('USD', '2026-11-20', '2026-0');
    expect(await refresh()).toBe(0);
    expect(asked).toEqual([]);
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    expect((await call('GET', `/dossiers/${receipt}`)).json().ecbRate).toBeNull();
  });

  it('brings a currency’s history once, in pages, and drafts the waiting invoice at its date’s rate', async () => {
    const dossierId = await readyInvoice('USD', '2026-12-03', '2026-1001');
    // Without a rate booking drafts nothing: the owner's question stays until the rates are in.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    expect(await drafts(dossierId)).toEqual([]);

    expect(await refresh()).toBe(24);
    // From the ECB's first day, in pages, each given the ECB's own longer wait.
    expect(asked).toHaveLength(HISTORY_PAGES);
    expect(new URL(asked[0] as string).searchParams.get('startPeriod')).toBe(ECB_FIRST_DAY);
    expect(new URL(asked.at(-1) as string).searchParams.get('endPeriod')).toBe('2026-12-03');
    expect(waits).toEqual(asked.map(() => ({ timeoutMs: ECB_TIMEOUT_MS, deadlineMs: ECB_DEADLINE_MS })));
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
    expect(asked).toHaveLength(HISTORY_PAGES);

    // The receipt in dollars still waits for the owner's rate, with the rates in.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [receipt] });
    expect(await drafts(receipt)).toEqual([]);
    expect((await call('GET', `/dossiers/${receipt}`)).json().ecbRate).toBeNull();
  });

  it('leaves a day open until an answer holds its quote, and asks again every round', async () => {
    // 17:30 in Frankfurt on Friday 4 December: Friday's rates are due, but the ECB's answer stops at Thursday.
    t.services.clock = () => new Date('2026-12-04T16:30:00Z');
    const friday = await readyInvoice('USD', '2026-12-04', '2026-1007');
    await refresh();
    expect(asked).toHaveLength(HISTORY_PAGES + 1);
    expect(new URL(asked.at(-1) as string).searchParams.get('startPeriod')).toBe('2026-11-26');
    expect((await usdState())?.coveredThrough).toBe('2026-12-03');
    // Thursday's rate is never taken for Friday's invoice: it waits.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [friday] });
    expect(await drafts(friday)).toEqual([]);

    // An hour later the round asks again, and this time Friday's quote is there (a stand-in quote).
    t.services.clock = () => new Date('2026-12-04T17:30:00Z');
    ecbHas.get('USD')?.push(ecbRow('USD', '2026-12-04', '1.0841'));
    await refresh();
    expect(asked).toHaveLength(HISTORY_PAGES + 2);
    expect((await usdState())?.coveredThrough).toBe('2026-12-04');
    const [draft] = await drafts(friday);
    expect(draft).toMatchObject({ fxDate: '2026-12-04' });
    expect(draft?.lines.find((l) => l.itemRef)?.fxRate).toBe(invertEcbRate('1.0841'));
    t.services.clock = () => THURSDAY;
  });

  it('drafts a weekend invoice at Friday’s rate at once, and never takes the rate before a skipped working day', async () => {
    // 10:00 in Frankfurt on Saturday 5 December: Friday's quote is in, and nothing is published on a weekend.
    t.services.clock = () => new Date('2026-12-05T09:00:00Z');
    const saturday = await readyInvoice('USD', '2026-12-05', '2026-1008');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [saturday] });
    expect((await drafts(saturday))[0]).toMatchObject({ fxDate: '2026-12-04' });
    // Saturday evening nothing is due: the ECB isn't asked.
    const was = asked.length;
    t.services.clock = () => new Date('2026-12-05T17:30:00Z');
    await refresh();
    expect(asked.length).toBe(was);

    // Wednesday 9 December in the evening, the answer has Monday's and Wednesday's quotes, not Tuesday's.
    t.services.clock = () => new Date('2026-12-09T17:30:00Z');
    const tuesday = await readyInvoice('USD', '2026-12-08', '2026-1010');
    ecbHas.get('USD')?.push(ecbRow('USD', '2026-12-07', '1.0850'), ecbRow('USD', '2026-12-09', '1.0870'));
    await refresh();
    expect(asked.length).toBe(was + 1);
    expect((await usdState())?.coveredThrough).toBe('2026-12-07');
    // Monday's rate is never taken for Tuesday's invoice: it waits.
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [tuesday] });
    expect(await drafts(tuesday)).toEqual([]);

    // The next round asks from a week before Monday, and Tuesday's quote is there now.
    t.services.clock = () => new Date('2026-12-09T18:30:00Z');
    ecbHas.get('USD')?.push(ecbRow('USD', '2026-12-08', '1.0860'));
    await refresh();
    expect(new URL(asked.at(-1) as string).searchParams.get('startPeriod')).toBe('2026-11-30');
    expect((await usdState())?.coveredThrough).toBe('2026-12-09');
    const [draft] = await drafts(tuesday);
    expect(draft).toMatchObject({ fxDate: '2026-12-08' });
    expect(draft?.lines.find((l) => l.itemRef)?.fxRate).toBe(invertEcbRate('1.0860'));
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
    const was = asked.length;
    await refresh();
    // The first page's 404 says the ECB has no such series: no other page is asked.
    expect(asked.length).toBe(was + 1);
    expect(asked.at(-1)).toContain('/D.AED.EUR.SP00.A');
    expect(await stateOf('AED')).toMatchObject({ state: 'missing', coveredThrough: null });
    expect(await drafts(dossierId)).toEqual([]);
    expect((await call('GET', `/dossiers/${dossierId}`)).json().ecbRate).toBeNull();
    // Not asked again within the week.
    await refresh();
    expect(asked.length).toBe(was + 1);
  });

  it('stores nothing from a failed answer or one it can’t read, and asks again at the next round', async () => {
    const dossierId = await readyInvoice('CHF', '2026-12-02', '2026-C1');
    ecbHas.set('CHF', [ecbRow('CHF', '2026-12-02', '0.9201'), ecbRow('CHF', '2026-12-03', '0.9187')]);
    const bad = [
      answer(500, ''),
      answer(200, '<html><body>Service unavailable</body></html>'),
      answer(200, HEADER),
      answer(200, [HEADER, ecbRow('CHF', '2026-12-02', 'abc')].join('\n')),
    ];
    for (const [i, reply] of bad.entries()) {
      before = async (u) => (u.pathname.includes('CHF') ? reply : null);
      await refresh();
      expect(askedFor('CHF'), `answer ${i}`).toBe(i + 1);
      expect(await stateOf('CHF'), `answer ${i}`).toBeUndefined();
      expect(await ratesOf('CHF')).toEqual([]);
      expect(await drafts(dossierId)).toEqual([]);
    }
    before = null;
    await refresh();
    expect(await stateOf('CHF')).toMatchObject({ state: 'known', coveredThrough: '2026-12-03' });
    expect(await drafts(dossierId)).toHaveLength(1);
  });

  it('runs one round at a time per box: the hourly and the soon round never ask the same twice', async () => {
    await readyInvoice('GBP', '2026-12-02', '2026-G1');
    ecbHas.set('GBP', [ecbRow('GBP', '2026-12-02', '0.83543'), ecbRow('GBP', '2026-12-03', '0.8361')]);
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let arrived = () => {};
    const first = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    before = async (u) => {
      if (u.pathname.includes('GBP')) {
        arrived();
        await gate;
      }
      return null;
    };
    const hourly = refreshAllFxRates(t.services);
    fxRefreshSoon(t.services, TEST_BURROW_ID, ['GBP']);
    await first;
    expect(askedFor('GBP')).toBe(1);
    open();
    await hourly;
    await t.services.background.settle();
    before = null;
    // The history's pages, once: the second round found the currency known.
    expect(askedFor('GBP')).toBe(HISTORY_PAGES);
    expect(await stateOf('GBP')).toMatchObject({ state: 'known', coveredThrough: '2026-12-03' });
  });

  it('asks nothing more once Finance is switched off during a request, and stores nothing of it', async () => {
    await readyInvoice('JPY', '2026-12-02', '2026-J1');
    ecbHas.set('JPY', [ecbRow('JPY', '2026-12-02', '174.37')]);
    before = async (u) => {
      if (u.pathname.includes('JPY'))
        expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
      return null;
    };
    await refresh();
    before = null;
    expect(askedFor('JPY')).toBe(1);
    expect(await stateOf('JPY')).toBeUndefined();
    expect(await ratesOf('JPY')).toEqual([]);
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    await refresh();
    expect(await stateOf('JPY')).toMatchObject({ state: 'known' });
  });

  it('never lets a late answer overwrite what a newer one stored, and only fills the days the box lacks', async () => {
    const was = await usdState();
    if (!was) throw new Error('no state');
    const late = await t.services.pipeline.commit(
      financeStoreFxRates,
      {
        // Sent before the box last asked, and answered after.
        askedAt: new Date(was.checkedAt.getTime() - 60_000).toISOString(),
        quotes: [
          { currency: 'USD', day: '2026-12-03', quote: '9.99' },
          { currency: 'USD', day: '2026-10-30', quote: '1.0861' },
        ],
        currencies: [{ currency: 'USD', state: 'known', coveredThrough: '2026-12-01' }],
      },
      { burrowId: TEST_BURROW_ID, actorId: await financeSigner(t.services, TEST_BURROW_ID) },
    );
    expect(late.status).toBe('ok');
    const quotes = new Map((await ratesOf('USD')).map((r) => [r.day, r.quote]));
    expect(quotes.get('2026-12-03')).toBe('1.0827');
    expect(quotes.get('2026-10-30')).toBe('1.0861');
    expect(await usdState()).toEqual(was);
  });

  it('asks soon for a second currency’s first invoice, not an hour later', async () => {
    await readyInvoice('SEK', '2026-12-02', '2026-S1');
    await readyInvoice('NOK', '2026-12-02', '2026-N1');
    ecbHas.set('SEK', [ecbRow('SEK', '2026-12-02', '11.196')]);
    ecbHas.set('NOK', [ecbRow('NOK', '2026-12-02', '10.6863')]);
    // Only the currency each hand-off names is new: the other waits for its own.
    before = async (u) => (u.pathname.includes('NOK') ? answer(503, '') : null);
    fxRefreshSoon(t.services, TEST_BURROW_ID, ['SEK']);
    await t.services.background.settle();
    expect(await stateOf('SEK')).toMatchObject({ state: 'known' });
    before = null;
    // Within the same ten minutes, the second currency's hand-off still asks.
    fxRefreshSoon(t.services, TEST_BURROW_ID, ['NOK']);
    await t.services.background.settle();
    expect(await stateOf('NOK')).toMatchObject({ state: 'known' });
    // Its own second hand-off in those minutes doesn't.
    const was = asked.length;
    fxRefreshSoon(t.services, TEST_BURROW_ID, ['NOK']);
    await t.services.background.settle();
    expect(asked.length).toBe(was);
  });

  it('fetches rates for a currency only receipts use without drafting the receipt, so a suggestion and later invoice have it', async () => {
    const stop = listenForRatesWanted();
    try {
      ecbHas.set('HUF', [ecbRow('HUF', '2026-12-02', '384.95')]);
      const huf = await readyDossier('HUF', '2026-12-02', '2026-HR1', {
        kind: 'receipt',
        fields: { documentType: 'receipt' },
      });
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [huf] });
      await t.services.background.settle();
      expect(askedFor('HUF')).toBeGreaterThan(0);
      expect(await stateOf('HUF')).toMatchObject({ state: 'known' });
      // The receipt itself is never auto-drafted, yet now offers the ECB rate as a one-tap suggestion.
      expect(await drafts(huf)).toEqual([]);
      const page = (await call('GET', `/dossiers/${huf}`)).json();
      expect(page.ecbRate).toBeNull();
      expect(page.suggestedRate).toMatchObject({ source: 'ecb', currency: 'HUF', date: '2026-12-02' });
      // An invoice in forints minutes later drafts immediately from the stored HUF rates.
      const invoiceId = await readyInvoice('HUF', '2026-12-02', '2026-H1');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      await t.services.background.settle();
      expect(await drafts(invoiceId)).toHaveLength(1);
    } finally {
      stop();
    }
  });
});

describe('the rate on a draft', () => {
  const ecbDraft = async (
    number: string,
    fields: Partial<InvoiceFields> = {},
    currency = 'USD',
    counterpartyId = supplier,
  ) => {
    const dossierId = await readyDossier(currency, '2026-12-02', number, { fields, counterpartyId });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [draft] = await drafts(dossierId);
    if (!draft) throw new Error('no draft');
    return draft;
  };
  const sum = (lines: readonly ProposalLine[]) => lines.reduce((a, l) => a + l.debit - l.credit, 0);
  const reason = (res: { json: () => { error?: { details?: { reason?: unknown } } } }) =>
    res.json().error?.details?.reason;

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

    const approved = await approve(draft.id, proposal.version);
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

  it('refuses a rate that is none, one too large for its amounts, and lines with a rate together', async () => {
    const draft = await ecbDraft('2026-1004');
    const zero = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0',
    });
    expect(zero.statusCode).toBe(400);
    const tiny = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0.00001',
    });
    expect([tiny.statusCode, reason(tiny)]).toEqual([400, 'fx_too_small']);
    const both = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0.95',
      lines: draft.lines,
    });
    expect(both.statusCode).toBe(400);
    expect((await drafts(draft.dossierId as string))[0]?.version).toBe(draft.version);

    const big = await ecbDraft('2026-1009', {
      totalNet: 10_000_000,
      totalVat: 2_100_000,
      totalGross: 12_100_000,
      vat: [{ vatCode: null, rate: '21', base: 10_000_000, vat: 2_100_000 }],
    });
    const huge = await call('PATCH', `/proposals/${big.id}`, {
      expectedVersion: big.version,
      fxRate: '999999999',
    });
    expect([huge.statusCode, reason(huge)]).toEqual([400, 'fx_too_large']);
  });

  it('refuses a rate on a draft whose line was split in euros, and books it at the rate it holds', async () => {
    const draft = await ecbDraft('2026-1012', {}, 'USD', await newSupplier('Example Parts Ltd.'));
    // As the draft's form saves a changed amount: the line no longer names its dollars.
    const expense = draft.lines.find((l) => l.accountCode === '4220') as ProposalLine;
    const euros = { sourceCurrency: null, sourceAmount: null, fxRate: null, fxSource: null };
    const lines = draft.lines.flatMap((l) =>
      l === expense
        ? [
            { ...l, ...euros, debit: 4000 },
            { ...l, ...euros, accountCode: '4230', debit: expense.debit - 4000 },
          ]
        : [l],
    );
    const split = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, lines });
    expect(split.statusCode, split.body).toBe(200);
    const saved = split.json().proposal;
    const refused = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: saved.version,
      fxRate: '1',
    });
    expect([refused.statusCode, reason(refused)]).toEqual([400, 'fx_not_faithful']);
    expect((await drafts(draft.dossierId as string))[0]?.version).toBe(saved.version);
    const approved = await approve(draft.id, saved.version);
    expect(approved.statusCode, approved.body).toBe(200);
  });

  it('converts a reverse-charge pair chosen on the draft with its purchase, and books it', async () => {
    const draft = await ecbDraft(
      '2026-1013',
      {
        totalNet: 10000,
        totalVat: 0,
        totalGross: 10000,
        vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }],
      },
      'USD',
      await newSupplier('Example Cloud LLC'),
    );
    const accounts = await db()
      .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, holding));
    // As Choose VAT makes it: the purchase under reverse charge, its pair in dollars beside it.
    const index = draft.lines.findIndex((l) => !l.itemRef);
    const chosen = draft.lines.map((l, i) =>
      i === index ? { ...l, vatCode: 'non_eu_services' as const, vatRate: '21' } : l,
    );
    const paired = withReverseChargeVat(chosen, index, { accounts, rate: '21', baseCurrency: 'EUR' });
    if (!paired.ok) throw new Error(paired.missing.join(','));
    const saved = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      lines: paired.lines,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const changed = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: saved.json().proposal.version,
      fxRate: '0.95',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const proposal = changed.json().proposal;
    const lines = proposal.lines as ProposalLine[];
    const vat = convertMinor(percentOf(10000, '21'), '0.95');
    expect(lines.find((l) => l.accountCode === '1520')).toMatchObject({ debit: vat, vatBase: 9500 });
    expect(lines.find((l) => l.accountCode === '1530')).toMatchObject({ credit: vat, vatBase: 9500 });
    expect(proposal.problems).toEqual([]);
    const approved = await approve(draft.id, proposal.version);
    expect(approved.statusCode, approved.body).toBe(200);
  });

  it('brings back a VAT line a rate left out, when the draft is as booking made it', async () => {
    // ₩20 and ₩4 VAT at the ECB's won rate: the VAT is a quarter of a cent, so drafting leaves it out.
    ecbHas.set('KRW', [ecbRow('KRW', '2026-12-02', '1447.85')]);
    await readyInvoice('KRW', '2026-12-01', '2026-K0');
    await refresh();
    const draft = await ecbDraft(
      '2026-K1',
      { totalNet: 20, totalVat: 4, totalGross: 24, vat: [{ vatCode: null, rate: '21', base: 20, vat: 4 }] },
      'KRW',
    );
    expect(draft.lines.some((l) => l.accountCode === '1520')).toBe(false);
    const changed = await call('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0.01',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const lines = changed.json().proposal.lines as ProposalLine[];
    // At a cent a won: €0.20, €0.04 VAT, €0.24 to pay, and nothing in rounding.
    expect(lines.find((l) => l.accountCode === '1520')).toMatchObject({ debit: 4, sourceAmount: 4 });
    expect(lines.find((l) => l.itemRef)).toMatchObject({ credit: 24 });
    expect(lines.some((l) => l.accountCode === '4990')).toBe(false);
    const approved = await approve(draft.id, changed.json().proposal.version);
    expect(approved.statusCode, approved.body).toBe(200);
  });

  it('drafts nothing for an invoice that comes to nothing at the ECB’s rate', async () => {
    ecbHas.set('KRW', [ecbRow('KRW', '2026-12-02', '1447.85')]);
    await readyInvoice('KRW', '2026-12-01', '2026-K2');
    await refresh();
    // ₩5 at the ECB's won rate is a third of a cent: a draft of it would have no lines.
    const dossierId = await readyDossier('KRW', '2026-12-02', '2026-K3', {
      fields: {
        totalNet: 5,
        totalVat: 0,
        totalGross: 5,
        vat: [{ vatCode: null, rate: '0', base: 5, vat: 0 }],
      },
    });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    expect(await drafts(dossierId)).toEqual([]);
    // Its page offers no rate that drafts nothing, says why, and the owner's own rate drafts it.
    const page = (await call('GET', `/dossiers/${dossierId}`)).json();
    expect([page.ecbRate, page.invoiceRate, page.rateRefused]).toEqual([null, null, 'fx_too_small']);
    const ready = await call('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: page.dossier.version,
      fxRate: '0.01',
    });
    expect(ready.statusCode, ready.body).toBe(200);
    expect(ready.json().dossier.status).toBe('proposed');
    const [own] = await drafts(dossierId);
    expect(own?.lines.find((l) => l.itemRef)).toMatchObject({ credit: 5, fxRate: '0.01' });
  });

  it('reads a draft whose line holds a rate of nothing as a problem, never a failure', async () => {
    const usd = (amount: number, fxRate: string) => ({
      sourceCurrency: 'USD',
      sourceAmount: amount,
      fxRate,
      fxSource: 'manual' as const,
    });
    const line = (accountCode: string, debit: number, credit: number, more: Partial<ProposalLine>) => ({
      accountCode,
      debit,
      credit,
      description: 'Hosting',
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
      ...more,
    });
    // A purchase under reverse charge without its pair, its dollars at a rate of 0, as an API caller could send it.
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2026-12-02',
      description: 'Hosting',
      counterpartyId: supplier,
      invoiceNumber: '2026-1040',
      lines: [
        line('4220', 9500, 0, {
          vatCode: 'non_eu_services',
          vatRate: '21',
          vatBase: 9500,
          ...usd(10000, '0'),
        }),
        line('1600', 0, 9500, { counterpartyId: supplier, ...usd(10000, '0.95') }),
      ],
    });
    expect(made.statusCode, made.body).toBe(201);
    const proposal = made.json().proposal;
    expect(proposal.problems.length).toBeGreaterThan(0);
    const shown = await call('GET', `/proposals/${proposal.id}`);
    expect(shown.statusCode, shown.body).toBe(200);
    const todo = await call('GET', '/todo');
    expect(todo.statusCode, todo.body).toBe(200);
    const rejected = await call('POST', `/proposals/${proposal.id}/reject`, {
      expectedVersion: proposal.version,
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
  });

  it('proposes at the owner’s own rate after they rejected the draft at the ECB’s', async () => {
    const draft = await ecbDraft('2026-1015');
    const rejected = await call('POST', `/proposals/${draft.id}/reject`, { expectedVersion: draft.version });
    expect(rejected.statusCode, rejected.body).toBe(200);
    const dossierId = draft.dossierId as string;
    const page = (await call('GET', `/dossiers/${dossierId}`)).json();
    // The ECB's rate is still there: the owner's wins all the same.
    expect(page.ecbRate).toMatchObject({ currency: 'USD', date: '2026-12-02' });
    const dossier = page.dossier;
    const ready = await call('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: dossier.version,
      fxRate: '0.95',
    });
    expect(ready.statusCode, ready.body).toBe(200);
    const [own] = await drafts(dossierId);
    expect(own).toMatchObject({ fxDate: null });
    expect(
      new Set(own?.lines.filter((l) => l.sourceCurrency).map((l) => `${l.fxRate} ${l.fxSource}`)),
    ).toEqual(new Set(['0.95 manual']));
  });

  it('refuses an own rate so small the invoice would come to nothing, rather than an empty draft', async () => {
    const draft = await ecbDraft('2026-1016');
    await call('POST', `/proposals/${draft.id}/reject`, { expectedVersion: draft.version });
    const dossierId = draft.dossierId as string;
    const dossier = (await call('GET', `/dossiers/${dossierId}`)).json().dossier;
    const tiny = await call('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: dossier.version,
      fxRate: '0.00001',
    });
    expect([tiny.statusCode, reason(tiny)]).toEqual([400, 'fx_too_small']);
    expect(await drafts(dossierId)).toEqual([]);
  });

  it('keeps the ECB day on a VAT correction of a booking at the ECB’s rate', async () => {
    const draft = await ecbDraft('2026-1014', {}, 'USD', await newSupplier('Example Office Ltd.'));
    const posted = await approve(draft.id, draft.version);
    expect(posted.statusCode, posted.body).toBe(200);
    const entry = posted.json().entry as { id: string; lines: (ProposalLine & { id: string })[] };
    const cost = entry.lines.find((l) => l.accountCode === '4220');
    const corrected = await call('POST', `/entries/${entry.id}/vat`, {
      lineId: cost?.id,
      vatCode: 'nl_other',
      idempotencyKey: `set-vat-ecb-${entry.id}`,
    });
    expect(corrected.statusCode, corrected.body).toBe(200);
    const [copy] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, corrected.json().correction.proposalId));
    expect(copy?.fxDate).toBe('2026-12-02');
  });

  it('books at the rate the draft holds, whatever the box stores later', async () => {
    const draft = await ecbDraft('2026-1005');
    // A quote the ECB corrected afterwards doesn't move the draft.
    await db()
      .update(financeFxRates)
      .set({ quote: '1.2' })
      .where(and(eq(financeFxRates.currency, 'USD'), eq(financeFxRates.day, '2026-12-02')));
    const approved = await approve(draft.id, draft.version);
    expect(approved.statusCode, approved.body).toBe(200);
    // Every line in dollars keeps the draft's rate; a cent's rounding is in euros only.
    const dollars = (approved.json().entry.lines as ProposalLine[]).filter((l) => l.sourceCurrency === 'USD');
    expect(dollars.length).toBeGreaterThan(0);
    expect(new Set(dollars.map((l) => `${l.fxRate} ${l.fxSource}`))).toEqual(
      new Set([`${invertEcbRate('1.0856')} ecb`]),
    );
    await db()
      .update(financeFxRates)
      .set({ quote: '1.0856' })
      .where(and(eq(financeFxRates.currency, 'USD'), eq(financeFxRates.day, '2026-12-02')));
  });
});

describe('a credit note in another currency', () => {
  /** A booked dollar invoice of 27 November: its ECB rate is 1 ÷ 1.0957. */
  async function bookedInvoice(number: string) {
    const dossierId = await readyInvoice('USD', '2026-11-27', number);
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [draft] = await drafts(dossierId);
    if (!draft) throw new Error('no draft');
    const posted = await approve(draft.id, draft.version);
    expect(posted.statusCode, posted.body).toBe(200);
    const item = (posted.json().entry.lines as ProposalLine[]).find((l) => l.itemRef);
    return { dossierId, itemRef: item?.itemRef as string, owed: item?.credit as number };
  }
  /**
   * A credit note of 2 December for `gross` cents of dollars (or of `currency`; 21% VAT in them unless said), linked to
   * its invoice.
   */
  const creditNote = (
    invoiceId: string,
    number: string,
    gross: number,
    credited: string,
    more: { counterpartyId?: string; fields?: Partial<InvoiceFields>; currency?: string } = {},
  ) =>
    readyDossier(more.currency ?? 'USD', '2026-12-02', number, {
      kind: 'purchase_credit_note',
      relatedDossierId: invoiceId,
      ...(more.counterpartyId ? { counterpartyId: more.counterpartyId } : {}),
      fields: {
        documentType: 'credit_note',
        creditedInvoiceNumber: credited,
        totalNet: Math.round(gross / 1.21),
        totalVat: gross - Math.round(gross / 1.21),
        totalGross: gross,
        vat: [
          {
            vatCode: null,
            rate: '21',
            base: Math.round(gross / 1.21),
            vat: gross - Math.round(gross / 1.21),
          },
        ],
        ...more.fields,
      },
    });
  /** A foreign service's amounts: no VAT on them, the buyer accounts for it under reverse charge. */
  const noVat = (gross: number): Partial<InvoiceFields> => ({
    totalNet: gross,
    totalVat: 0,
    totalGross: gross,
    vat: [{ vatCode: null, rate: '0', base: gross, vat: 0 }],
  });
  const openOn = async (itemRef: string) => {
    const lines = await db()
      .select({ debit: financeLines.debit, credit: financeLines.credit })
      .from(financeLines)
      .where(and(eq(financeLines.adminId, holding), eq(financeLines.itemRef, itemRef)));
    return lines.reduce((a, l) => a + Number(l.credit) - Number(l.debit), 0);
  };
  /** Pays `cents` of the invoice's item from the bank, booked by hand. */
  async function pay(itemRef: string, cents: number, number: string) {
    const line = (accountCode: string, debit: number, credit: number, more: Partial<ProposalLine> = {}) => ({
      accountCode,
      debit,
      credit,
      description: 'Payment',
      vatCode: null,
      vatRate: null,
      vatBase: null,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
      fxSource: null,
      counterpartyId: supplier,
      itemRef: null,
      documentId: null,
      bankLineId: null,
      ...more,
    });
    const made = await call('POST', '/proposals', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2026-12-02',
      description: 'Payment',
      counterpartyId: supplier,
      invoiceNumber: number,
      lines: [line('1600', cents, 0, { itemRef }), line('1100', 0, cents)],
    });
    expect(made.statusCode, made.body).toBe(201);
    const proposal = made.json().proposal;
    const posted = await approve(proposal.id, proposal.version);
    expect(posted.statusCode, posted.body).toBe(200);
  }

  it('takes its invoice’s rate, so a full credit clears the invoice to the cent', async () => {
    const invoiceRate = invertEcbRate('1.0957');
    const { dossierId, itemRef, owed } = await bookedInvoice('2026-1020');
    expect(owed).toBe(convertMinor(12100, invoiceRate as string));
    const note = await creditNote(dossierId, '2026-CN20', 12100, '2026-1020');
    // Its page names the rate it takes as its invoice's, which is the ECB's of the invoice's day.
    const page = (await call('GET', `/dossiers/${note}`)).json();
    expect(page.invoiceRate).toEqual({ currency: 'USD', rate: invoiceRate });
    expect(page.ecbRate).toEqual({ currency: 'USD', rate: invoiceRate, date: '2026-11-27' });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    const [draft] = await drafts(note);
    if (!draft) throw new Error('no draft');
    // Not its own day's rate (2 December's), the invoice's, with the invoice's ECB day.
    expect(draft.fxDate).toBe('2026-11-27');
    expect(new Set(draft.lines.filter((l) => l.sourceCurrency).map((l) => l.fxRate))).toEqual(
      new Set([invoiceRate]),
    );
    const posted = await approve(draft.id, draft.version);
    expect(posted.statusCode, posted.body).toBe(200);
    expect(await openOn(itemRef)).toBe(0);
  });

  it('asks before a credit that would pass what is still open after a payment, and approval checks it again', async () => {
    const { dossierId, itemRef, owed } = await bookedInvoice('2026-1021');
    await pay(itemRef, owed - 1000, '2026-1021');
    expect(await openOn(itemRef)).toBe(1000);
    // $20.00 at the invoice's rate is €18.25: more than the €10.00 still open. The owner is asked.
    const tooMuch = await creditNote(dossierId, '2026-CN21', 2000, '2026-1021');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [tooMuch] });
    expect(await drafts(tooMuch)).toEqual([]);
    const [asking] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, tooMuch));
    expect(asking?.status).toBe('needs_review');
    const questions = await db()
      .select({ reason: financeQuestions.reason, status: financeQuestions.status })
      .from(financeQuestions)
      .where(eq(financeQuestions.dossierId, tooMuch));
    expect(questions).toContainEqual({ reason: 'credit_link', status: 'open' });

    // $10.00 is €9.13: it fits, and is drafted. Paid down further before it is approved, it no longer does.
    const fits = await creditNote(dossierId, '2026-CN22', 1000, '2026-1021');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [fits] });
    const [draft] = await drafts(fits);
    if (!draft) throw new Error('no draft');
    await pay(itemRef, 500, '2026-1021');
    const refused = await approve(draft.id, draft.version);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details.code).toBe('draft_outdated');
    expect(await openOn(itemRef)).toBe(500);
  });

  /** Whether the draft's live check refuses it, and whether because it is outdated. */
  const live = async (proposalId: string) => {
    const shown = (await call('GET', `/proposals/${proposalId}`)).json().proposal;
    const reasons = (shown.lookReasons ?? []) as { code: string }[];
    return { refuses: shown.refuses as boolean, outdated: reasons.some((r) => r.code === 'draft_outdated') };
  };
  const ratesOn = (lines: readonly ProposalLine[]) =>
    new Set(lines.filter((l) => l.sourceCurrency).map((l) => l.fxRate));
  const outdated = (res: Awaited<ReturnType<typeof approve>>) => [
    res.statusCode,
    res.json().error?.details?.code,
  ];
  async function setRate(draft: { id: string; version: number }, fxRate: string) {
    const res = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, fxRate });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().proposal as { id: string; version: number; lines: ProposalLine[] };
  }
  async function onlyDraft(dossierId: string) {
    const [draft] = await drafts(dossierId);
    if (!draft) throw new Error('no draft');
    return draft;
  }
  /** A draft's lines saved as *Edit draft* saves them. */
  async function saveLines(draft: { id: string; version: number }, lines: readonly ProposalLine[]) {
    const res = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, lines });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().proposal as { id: string; version: number; lines: ProposalLine[] };
  }
  /** As Choose VAT makes it: the purchase line under reverse charge, its pair in dollars beside it. */
  async function chooseReverseCharge(draft: { id: string; version: number; lines: ProposalLine[] }) {
    const accounts = await db()
      .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, holding));
    const index = draft.lines.findIndex((l) => !l.itemRef);
    const chosen = draft.lines.map((l, i) =>
      i === index ? { ...l, vatCode: 'non_eu_services' as const, vatRate: '21' } : l,
    );
    const paired = withReverseChargeVat(chosen, index, { accounts, rate: '21', baseCurrency: 'EUR' });
    if (!paired.ok) throw new Error(paired.missing.join(','));
    return saveLines(draft, paired.lines);
  }
  /** The owner's *Propose a booking* on a document, at their rate when given; the dossier as it is afterwards. */
  async function propose(dossierId: string, fxRate?: string) {
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
    const res = await call('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: row?.version,
      ...(fxRate ? { fxRate } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    await t.services.background.settle();
    return res.json().dossier as { status: string };
  }
  const itemOf = (posted: Awaited<ReturnType<typeof approve>>) =>
    (posted.json().entry.lines as ProposalLine[]).find((l) => l.itemRef)?.itemRef as string;

  it('measures a credit by the euros its own draft takes off the item, in the live check as at approval', async () => {
    const { dossierId, itemRef, owed } = await bookedInvoice('2026-1030');
    const note = await creditNote(dossierId, '2026-CN30', 12100, '2026-1030');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    // A raised rate takes back €114.95 of the €110.43 open: To do shows it outdated, and approval refuses it.
    const raised = await setRate(await onlyDraft(note), '0.95');
    expect(await live(raised.id)).toEqual({ refuses: true, outdated: true });
    expect(outdated(await approve(raised.id, raised.version))).toEqual([409, 'draft_outdated']);
    // Paid down to €100.00: at 0.8 it takes back €96.80, which fits, though the invoice's rate would take €110.43.
    await pay(itemRef, owed - 10000, '2026-1030');
    const lowered = await setRate(raised, '0.8');
    expect(await live(lowered.id)).toEqual({ refuses: false, outdated: false });
    const posted = await approve(lowered.id, lowered.version);
    expect(posted.statusCode, posted.body).toBe(200);
    expect(await openOn(itemRef)).toBe(10000 - 9680);
  });

  it('measures a credit note whose amounts were typed in euros by those euros', async () => {
    const { dossierId, itemRef, owed } = await bookedInvoice('2026-1031');
    const note = await creditNote(dossierId, '2026-CN31', 12100, '2026-1031');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    const draft = await onlyDraft(note);
    // As the draft's form saves changed amounts: every line in euros alone, €5.00 more than is open.
    const euros = { sourceCurrency: null, sourceAmount: null, fxRate: null, fxSource: null };
    const lines = draft.lines.map((l) => ({
      ...l,
      ...euros,
      ...(l.itemRef ? { debit: owed + 500 } : {}),
      ...(l.accountCode === '4220' ? { credit: l.credit + 500 } : {}),
    }));
    const saved = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, lines });
    expect(saved.statusCode, saved.body).toBe(200);
    const proposal = saved.json().proposal;
    expect(await live(proposal.id)).toMatchObject({ outdated: true });
    expect(outdated(await approve(proposal.id, proposal.version))).toEqual([409, 'draft_outdated']);
    expect(await openOn(itemRef)).toBe(owed);
  });

  it('measures a credit note proposed at the owner’s rate at that rate, both ways', async () => {
    const stop = listenForReadyDossiers();
    try {
      const { dossierId, itemRef, owed } = await bookedInvoice('2026-1035');
      const note = await creditNote(dossierId, '2026-CN35', 12100, '2026-1035');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
      const first = await onlyDraft(note);
      const rejected = await call('POST', `/proposals/${first.id}/reject`, {
        expectedVersion: first.version,
      });
      expect(rejected.statusCode, rejected.body).toBe(200);
      // At its invoice's rate it fits the €110.43 open; at 0.95 it is €114.95, which doesn't: the owner is asked, and
      // nothing is drafted at the invoice's rate behind their back.
      expect((await propose(note, '0.95')).status).toBe('needs_review');
      expect(await drafts(note)).toEqual([]);
      // Paid down to €100.00, more than the invoice's rate leaves room for: at 0.8 it is €96.80, which fits. It is
      // drafted at that rate, as the owner's, without counting as a yes to a credit past what is open.
      await pay(itemRef, owed - 10000, '2026-1035');
      expect((await propose(note, '0.8')).status).toBe('proposed');
      const own = await onlyDraft(note);
      expect(ratesOn(own.lines)).toEqual(new Set(['0.8']));
      expect(own.fxFrom).toBe('person');
      const answers = await db()
        .select({ answer: financeQuestions.answer })
        .from(financeQuestions)
        .where(and(eq(financeQuestions.dossierId, note), eq(financeQuestions.reason, 'credit_link')));
      expect(answers.some((q) => q.answer?.accepted === true)).toBe(false);
      expect((await approve(own.id, own.version)).statusCode).toBe(200);
      expect(await openOn(itemRef)).toBe(10000 - 9680);
    } finally {
      stop();
    }
  });

  it('refuses a credit note’s draft that takes nothing off its invoice, or adds to it', async () => {
    const { dossierId, itemRef, owed } = await bookedInvoice('2026-1036');
    const note = await creditNote(dossierId, '2026-CN36', 12100, '2026-1036');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    const draft = await onlyDraft(note);
    // Its sides swapped in *Edit draft*: posting it would put the invoice's euros on its item a second time.
    const swapped = await saveLines(
      draft,
      draft.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
    );
    expect(await live(swapped.id)).toEqual({ refuses: true, outdated: true });
    expect(outdated(await approve(swapped.id, swapped.version))).toEqual([409, 'draft_outdated']);
    // The item's line moved to an expense account: the invoice would stay open.
    const moved = await saveLines(
      swapped,
      draft.lines.map((l) => (l.itemRef ? { ...l, accountCode: '4230', itemRef: null } : l)),
    );
    expect(await live(moved.id)).toEqual({ refuses: true, outdated: true });
    expect(outdated(await approve(moved.id, moved.version))).toEqual([409, 'draft_outdated']);
    expect(await openOn(itemRef)).toBe(owed);
  });

  it('asks the owner for a credit note’s rate when its invoice’s booking holds none on its item', async () => {
    const invoiceId = await readyInvoice('USD', '2026-11-27', '2026-1037');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
    const draft = await onlyDraft(invoiceId);
    // The item's amount saved in euros alone, as *Edit draft* saves a changed amount; its other lines keep their rate.
    const euros = { sourceCurrency: null, sourceAmount: null, fxRate: null, fxSource: null };
    const saved = await saveLines(
      draft,
      draft.lines.map((l) => (l.itemRef ? { ...l, ...euros } : l)),
    );
    expect((await approve(saved.id, saved.version)).statusCode).toBe(200);
    // The rate the invoice's other lines hold is none its item was booked at: the credit note waits for the owner's.
    const note = await creditNote(invoiceId, '2026-CN37', 12100, '2026-1037');
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
    expect(await drafts(note)).toEqual([]);
    const page = (await call('GET', `/dossiers/${note}`)).json();
    expect([page.ecbRate, page.invoiceRate]).toEqual([null, null]);
    expect((await propose(note, '0.9')).status).toBe('proposed');
    expect(ratesOn((await onlyDraft(note)).lines)).toEqual(new Set(['0.9']));
  });

  it('drafts a credit note again when its invoice’s rate changes, and keeps one the owner gave its own rate', async () => {
    const stop = listenForReadyDossiers();
    try {
      const invoiceId = await readyInvoice('USD', '2026-11-27', '2026-1032');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      const invoiceDraft = await onlyDraft(invoiceId);
      // Two credit notes drafted while the invoice waits: one as Whombat drafted it, one at a rate the owner gave.
      const whombat = await creditNote(invoiceId, '2026-CN32', 5000, '2026-1032');
      const owners = await creditNote(invoiceId, '2026-CN33', 2100, '2026-1032');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [whombat, owners] });
      const first = await onlyDraft(whombat);
      expect(ratesOn(first.lines)).toEqual(new Set([invertEcbRate('1.0957')]));
      const own = await setRate(await onlyDraft(owners), '0.9');

      // The owner books the invoice at their bank's rate.
      const changed = await setRate(invoiceDraft, '0.95');
      await t.services.background.settle();
      const again = await onlyDraft(whombat);
      expect(again.id).not.toBe(first.id);
      expect(ratesOn(again.lines)).toEqual(new Set(['0.95']));
      expect(await onlyDraft(owners)).toMatchObject({ id: own.id, version: own.version });
      expect((await call('GET', `/dossiers/${whombat}`)).json().invoiceRate).toEqual({
        currency: 'USD',
        rate: '0.95',
      });

      const posted = await approve(invoiceDraft.id, changed.version);
      expect(posted.statusCode, posted.body).toBe(200);
      await t.services.background.settle();
      const itemRef = (posted.json().entry.lines as ProposalLine[]).find((l) => l.itemRef)?.itemRef as string;
      expect((await approve(again.id, again.version)).statusCode).toBe(200);
      expect((await approve(own.id, own.version)).statusCode).toBe(200);
      // €114.95 owed, less $50.00 at 0.95 and $21.00 at the owner's 0.9.
      expect(await openOn(itemRef)).toBe(11495 - 4750 - 1890);
    } finally {
      stop();
    }
  });

  it('keeps a credit note out of Book all and approval until its invoice is booked, then books it at that rate', async () => {
    const stop = listenForReadyDossiers();
    try {
      const invoiceId = await readyInvoice('USD', '2026-11-27', '2026-1038');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      const invoiceDraft = await onlyDraft(invoiceId);
      const note = await creditNote(invoiceId, '2026-CN38', 12100, '2026-1038');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
      const early = await onlyDraft(note);
      // Its invoice isn't booked yet: To do says so, and neither Book nor Book all posts it.
      const shown = (await call('GET', `/proposals/${early.id}`)).json().proposal;
      expect(shown.refuses).toBe(true);
      expect(shown.lookReasons).toContainEqual({ code: 'invoice_not_booked', dossierId: invoiceId });
      const refused = await approve(early.id, early.version);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.details).toMatchObject({ code: 'not_ready', reason: 'invoice_not_booked' });
      const all = await call('POST', `/proposals/${early.id}/approve`, {
        expectedVersion: early.version,
        idempotencyKey: `approve-ecb-all-${early.id}`.slice(0, 64),
        bookAll: { pressId: 'press-cn38' },
      });
      expect(all.json().error?.details?.code).toBe('not_ready');

      // The owner changes the invoice's rate to their bank's and books it: the credit note follows, and then books.
      const changed = await setRate(invoiceDraft, '0.95');
      const posted = await approve(invoiceDraft.id, changed.version);
      expect(posted.statusCode, posted.body).toBe(200);
      await t.services.background.settle();
      const again = await onlyDraft(note);
      expect(ratesOn(again.lines)).toEqual(new Set(['0.95']));
      expect((await approve(again.id, again.version)).statusCode).toBe(200);
      expect(await openOn(itemOf(posted))).toBe(0);
    } finally {
      stop();
    }
  });

  it('keeps a rate a credit note took from its invoice through Choose VAT and an account, and converts it when the invoice’s changes', async () => {
    const stop = listenForReadyDossiers();
    try {
      const cloud = await newSupplier('Example Cloud Inc.');
      const invoiceId = await readyDossier('USD', '2026-11-27', '2026-1039', {
        counterpartyId: cloud,
        fields: noVat(10000),
      });
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      const invoiceDraft = await chooseReverseCharge(await onlyDraft(invoiceId));
      const more = { counterpartyId: cloud, fields: noVat(5000) };
      const vatNote = await creditNote(invoiceId, '2026-CN39', 5000, '2026-1039', more);
      const accountNote = await creditNote(invoiceId, '2026-CN40', 2000, '2026-1039', {
        counterpartyId: cloud,
      });
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [vatNote, accountNote] });
      // Choose VAT on one, another expense account on the other: neither gives the credit note a rate of its own.
      const vatChosen = await chooseReverseCharge(await onlyDraft(vatNote));
      const accountDraft = await onlyDraft(accountNote);
      const accountChosen = await saveLines(
        accountDraft,
        accountDraft.lines.map((l) => (l.accountCode === '4220' ? { ...l, accountCode: '4230' } : l)),
      );
      expect((await onlyDraft(vatNote)).fxFrom).toBe('invoice');
      expect((await onlyDraft(accountNote)).fxFrom).toBe('invoice');

      // The owner books the invoice at their bank's rate: both follow it, converted where they are, their edits kept.
      const changed = await setRate(invoiceDraft, '0.95');
      const vatNow = await onlyDraft(vatNote);
      const accountNow = await onlyDraft(accountNote);
      expect(vatNow).toMatchObject({ id: vatChosen.id, version: vatChosen.version + 1 });
      expect(accountNow).toMatchObject({ id: accountChosen.id, version: accountChosen.version + 1 });
      expect(ratesOn(vatNow.lines)).toEqual(new Set(['0.95']));
      expect(ratesOn(accountNow.lines)).toEqual(new Set(['0.95']));
      expect(vatNow.lines.filter((l) => l.vatCode === 'non_eu_services').length).toBeGreaterThan(1);
      expect(accountNow.lines.some((l) => l.accountCode === '4230')).toBe(true);

      const posted = await approve(invoiceDraft.id, changed.version);
      expect(posted.statusCode, posted.body).toBe(200);
      await t.services.background.settle();
      for (const d of [await onlyDraft(vatNote), await onlyDraft(accountNote)]) {
        const res = await approve(d.id, d.version);
        expect(res.statusCode, res.body).toBe(200);
      }
      // €95.00 owed, less $50.00 and $20.00 at 0.95.
      expect(await openOn(itemOf(posted))).toBe(9500 - 4750 - 1900);
    } finally {
      stop();
    }
  });

  it('drafts a credit note again when Whombat drafts its invoice again at a corrected date', async () => {
    const stop = listenForReadyDossiers();
    try {
      const invoiceId = await readyInvoice('USD', '2026-11-27', '2026-1034');
      // Placed in its business by the owner, so a corrected date doesn't move it.
      await db()
        .update(financeDossiers)
        .set({
          routing: {
            decision: 'assigned',
            rule: 'person',
            evidence: [],
            candidates: [holding],
            reason: null,
          },
        })
        .where(eq(financeDossiers.id, invoiceId));
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      const note = await creditNote(invoiceId, '2026-CN34', 12100, '2026-1034');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
      const first = await onlyDraft(note);
      expect(ratesOn(first.lines)).toEqual(new Set([invertEcbRate('1.0957')]));

      // The owner corrects the invoice's date to 30 November: Whombat drafts it again at that day's rate, and its
      // credit note with it, rather than leave it outdated.
      const [invoice] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, invoiceId));
      if (!invoice) throw new Error('no invoice');
      const corrected = await call('PATCH', `/dossiers/${invoiceId}/fields`, {
        expectedVersion: invoice.version,
        fields: { ...invoice.fields, issueDate: '2026-11-30' },
      });
      expect(corrected.statusCode, corrected.body).toBe(200);
      await t.services.background.settle();
      const invoiceDraft = await onlyDraft(invoiceId);
      expect(invoiceDraft.fxDate).toBe('2026-11-30');
      const again = await onlyDraft(note);
      expect(again.id).not.toBe(first.id);
      expect(ratesOn(again.lines)).toEqual(new Set([invertEcbRate('1.0894')]));
      expect(again.fxDate).toBe('2026-11-30');

      const posted = await approve(invoiceDraft.id, invoiceDraft.version);
      expect(posted.statusCode, posted.body).toBe(200);
      await t.services.background.settle();
      const booked = await onlyDraft(note);
      expect((await approve(booked.id, booked.version)).statusCode).toBe(200);
      expect(await openOn(itemOf(posted))).toBe(0);
    } finally {
      stop();
    }
  });

  it('asks for a rate when the invoice its credit notes follow is booked holding none, never booking them at their old one', async () => {
    const stop = listenForReadyDossiers();
    try {
      const invoiceId = await readyInvoice('USD', '2026-11-27', '2026-1090');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      const invoiceDraft = await onlyDraft(invoiceId);
      // Two credit notes drafted while the invoice waits, at its ECB rate: one as Whombat drafted it, one on another
      // expense account.
      const whombat = await creditNote(invoiceId, '2026-CN90', 10000, '2026-1090');
      const edited = await creditNote(invoiceId, '2026-CN91', 2100, '2026-1090');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [whombat, edited] });
      const first = await onlyDraft(whombat);
      const account = await onlyDraft(edited);
      const accountChosen = await saveLines(
        account,
        account.lines.map((l) => (l.accountCode === '4220' ? { ...l, accountCode: '4230' } : l)),
      );

      // The owner books the invoice for the €114.95 their card was charged, typed in euros on its item and cost lines:
      // the editor leaves those lines without a rate, so the booking holds none on its item.
      const euros = { sourceCurrency: null, sourceAmount: null, fxRate: null, fxSource: null };
      const more = 11495 - (invoiceDraft.lines.find((l) => l.itemRef)?.credit ?? 0);
      const saved = await saveLines(
        invoiceDraft,
        invoiceDraft.lines.map((l) =>
          l.itemRef
            ? { ...l, ...euros, credit: l.credit + more }
            : l.accountCode === '4220'
              ? { ...l, ...euros, debit: l.debit + more }
              : l,
        ),
      );
      const posted = await approve(saved.id, saved.version);
      expect(posted.statusCode, posted.body).toBe(200);
      await t.services.background.settle();
      const itemRef = itemOf(posted);
      expect(await openOn(itemRef)).toBe(11495);

      // Whombat's draft at the old rate is gone, and the page asks the owner's rate; the edited one is refused.
      expect((await drafts(whombat)).map((d) => d.id)).not.toContain(first.id);
      expect(await drafts(whombat)).toEqual([]);
      const page = (await call('GET', `/dossiers/${whombat}`)).json();
      expect([page.ecbRate, page.invoiceRate]).toEqual([null, null]);
      const kept = await onlyDraft(edited);
      expect(kept.id).toBe(accountChosen.id);
      expect(await live(kept.id)).toEqual({ refuses: true, outdated: true });
      expect(outdated(await approve(kept.id, kept.version))).toEqual([409, 'draft_outdated']);

      // At the rate the invoice was booked at, both clear it.
      expect((await propose(whombat, '0.95')).status).toBe('proposed');
      const own = await onlyDraft(whombat);
      expect((await approve(own.id, own.version)).statusCode).toBe(200);
      const given = await setRate(kept, '0.95');
      expect(await live(given.id)).toEqual({ refuses: false, outdated: false });
      expect((await approve(given.id, given.version)).statusCode).toBe(200);
      expect(await openOn(itemRef)).toBe(0);
    } finally {
      stop();
    }
  });

  it('books a credit note at the rate the owner confirms beside the question about its link', async () => {
    const stop = listenForReadyDossiers();
    try {
      const { dossierId, itemRef, owed } = await bookedInvoice('2026-1092');
      const note = await creditNote(dossierId, '2026-CN92', 12100, '2026-1092');
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [note] });
      const first = await onlyDraft(note);
      await call('POST', `/proposals/${first.id}/reject`, { expectedVersion: first.version });
      // At 0.95 it takes back €114.95 of the €110.43 open: the box asks. Looks right sends the rate kept beside the
      // question, and the credit note is drafted at it, on the owner's yes.
      expect((await propose(note, '0.95')).status).toBe('needs_review');
      expect((await propose(note, '0.95')).status).toBe('proposed');
      const own = await onlyDraft(note);
      expect(ratesOn(own.lines)).toEqual(new Set(['0.95']));
      expect(own.fxFrom).toBe('person');
      expect((await approve(own.id, own.version)).statusCode).toBe(200);
      expect(await openOn(itemRef)).toBe(owed - 11495);
    } finally {
      stop();
    }
  });

  it('takes its invoice’s corrected day onto a credit note when both days have the same quote, an edit kept', async () => {
    const stop = listenForReadyDossiers();
    try {
      // Canadian dollars quoted the same on 1 and 2 December.
      ecbHas.set('CAD', [ecbRow('CAD', '2026-12-01', '1.6120'), ecbRow('CAD', '2026-12-02', '1.6120')]);
      const invoiceId = await readyInvoice('CAD', '2026-12-01', '2026-1093');
      // Placed in its business by the owner, so a corrected date doesn't move it.
      await db()
        .update(financeDossiers)
        .set({
          routing: {
            decision: 'assigned',
            rule: 'person',
            evidence: [],
            candidates: [holding],
            reason: null,
          },
        })
        .where(eq(financeDossiers.id, invoiceId));
      await refresh();
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [invoiceId] });
      expect((await onlyDraft(invoiceId)).fxDate).toBe('2026-12-01');
      const cad = { currency: 'CAD' };
      const whombat = await creditNote(invoiceId, '2026-CN93', 10000, '2026-1093', cad);
      const edited = await creditNote(invoiceId, '2026-CN94', 2100, '2026-1093', cad);
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [whombat, edited] });
      const first = await onlyDraft(whombat);
      expect(first.fxDate).toBe('2026-12-01');
      const account = await onlyDraft(edited);
      const accountChosen = await saveLines(
        account,
        account.lines.map((l) => (l.accountCode === '4220' ? { ...l, accountCode: '4230' } : l)),
      );

      // The owner corrects the invoice's date to 2 December: the same rate, another ECB day, on both credit notes.
      const [invoice] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, invoiceId));
      if (!invoice) throw new Error('no invoice');
      const corrected = await call('PATCH', `/dossiers/${invoiceId}/fields`, {
        expectedVersion: invoice.version,
        fields: { ...invoice.fields, issueDate: '2026-12-02' },
      });
      expect(corrected.statusCode, corrected.body).toBe(200);
      await t.services.background.settle();
      const invoiceDraft = await onlyDraft(invoiceId);
      expect(invoiceDraft.fxDate).toBe('2026-12-02');
      expect(ratesOn(invoiceDraft.lines)).toEqual(ratesOn(first.lines));
      const again = await onlyDraft(whombat);
      expect(again.id).not.toBe(first.id);
      expect(again.fxDate).toBe('2026-12-02');
      const converted = await onlyDraft(edited);
      expect(converted).toMatchObject({ id: accountChosen.id, fxDate: '2026-12-02' });
      expect(converted.lines.some((l) => l.accountCode === '4230')).toBe(true);

      const posted = await approve(invoiceDraft.id, invoiceDraft.version);
      expect(posted.statusCode, posted.body).toBe(200);
      await t.services.background.settle();
      for (const d of [await onlyDraft(whombat), await onlyDraft(edited)]) {
        const res = await approve(d.id, d.version);
        expect(res.statusCode, res.body).toBe(200);
      }
      expect(await openOn(itemOf(posted))).toBe(0);
    } finally {
      stop();
    }
  });
});
