/**
 * What counts towards the national KOR (€20,000) and what holds a sale, line by line, against real Postgres:
 * - each sales line's VAT treatment: a line without VAT is held even beside a taxed one, and a crossing sale with a
 *   documented normal treatment (reverse charge, 0% export) ends KOR instead;
 * - pending credits and drafts marked as duplicates don't make room under the write lock;
 * - *Book* and *Book all* agree on an exempt day after KOR;
 * - only turnover that counts: rent counts, other exemptions go to check, interest isn't a sale;
 * - a pending sale to a private customer abroad is placed as it will be once booked, and each year's €10,000 reads the
 *   year before it.
 *
 * Needs Postgres: the checks read booked lines, pending drafts with their dossiers, accounts with their reference codes
 * and the dated schemes inside the approval's write lock.
 */
import { FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers } from '../db/schema/index';
import { callTool } from '../mcp/server';
import {
  receivableLine,
  saleLine,
  salesKit,
  taxedSale,
  untaxedSale,
  vatPayableLine,
} from '../test/finance-sales';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const {
  db,
  key,
  apiCall: rawApiCall,
  adminBody,
  versionOf,
  ownerTurn,
  seedParty,
  seedDossier,
  draftForDossier,
  pendingDraftOf,
} = kit;
const { draftSale, postSale, revenueAccount } = salesKit(t, key);
const apiCall: typeof rawApiCall = (id, input, minor = FINANCE_ICP_MINOR) => rawApiCall(id, input, minor);

beforeAll(() => kit.init());

async function korBusiness(name: string, over: Record<string, unknown> = {}) {
  const created = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, {
      formKind: 'eenmanszaak',
      legalForm: 'Eenmanszaak',
      startDate: '2025-01-01',
      vatFiling: 'kor',
      vatSchemes: [{ startsOn: '2025-01-01', endsOn: null, scheme: 'kor' }],
      ...over,
    }),
  });
  return created.administration.id as string;
}

/** KOR until 31 March 2026, then `scheme` (standard: VAT returns; exempt: a full exemption). */
const korUntilMarch = (name: string, scheme: 'standard' | 'exempt') =>
  korBusiness(name, {
    vatFiling: scheme === 'standard' ? 'returns' : 'exempt',
    vatSchemes: [
      { startsOn: '2025-01-01', endsOn: '2026-03-31', scheme: 'kor' },
      { startsOn: '2026-04-01', endsOn: null, scheme },
    ],
  });

const lookOf = async (proposalId: string) =>
  (await apiCall('finance.proposalsGet', { params: { proposalId } })).proposal.lookReasons;

const book = (proposal: { id: string; version: number }, opts: { all?: boolean } = {}) =>
  apiCall('finance.proposalsApprove', {
    params: { proposalId: proposal.id },
    body: {
      expectedVersion: proposal.version,
      idempotencyKey: key(),
      ...(opts.all ? { bookAll: { pressId: `press_${key()}` } } : {}),
    },
  });

const cardBooks = async (proposal: { id: string; version: number }) => {
  const card = await callTool(t.services, await ownerTurn(), 'finance_post', {
    proposalId: proposal.id,
    expectedVersion: proposal.version,
    decision: 'approve',
  });
  return card.isError !== true;
};

const thresholdsOf = (adminId: string, year = 2026) =>
  apiCall('finance.reportsThresholds', { query: { administrationId: adminId, year, quarter: `${year}-Q2` } });

const endKor = async (adminId: string, crossingDay: string) =>
  apiCall('finance.korEnd', {
    params: { administrationId: adminId },
    body: { expectedVersion: await versionOf(adminId), crossingDay },
  });

const held = { extra: { details: { code: 'needs_look' } } };

describe('each sales line’s VAT treatment', () => {
  it('holds a line without VAT after KOR ended, even beside a taxed line', async () => {
    const adminId = await korUntilMarch('KorSplitLineBiz', 'standard');
    // €100 at 21% with its VAT, and €400 still without VAT.
    const split = await draftSale(adminId, '2026-05-01', [
      receivableLine(52_100),
      saleLine('8000', 10_000, 'nl_high', null, '21'),
      vatPayableLine(2_100, 10_000, 'nl_high', '21'),
      saleLine('8000', 40_000, 'none'),
    ]);
    expect(await lookOf(split.id)).toEqual([{ code: 'kor_ended_no_vat', endedOn: '2026-04-01' }]);
    await expect(book(split)).rejects.toMatchObject(held);
    await expect(book(split, { all: true })).rejects.toMatchObject(held);
    expect(await cardBooks(split)).toBe(false);

    // A revenue line with no code at all is held the same way.
    const uncoded = await draftSale(adminId, '2026-05-02', [
      receivableLine(52_100),
      saleLine('8000', 10_000, 'nl_high', null, '21'),
      vatPayableLine(2_100, 10_000, 'nl_high', '21'),
      saleLine('8000', 40_000, null),
    ]);
    expect(await lookOf(uncoded.id)).toEqual([{ code: 'kor_ended_no_vat', endedOn: '2026-04-01' }]);
  });

  it('lets a crossing sale with reverse charge or 0% export end KOR, then books it', async () => {
    for (const vatCode of ['nl_reverse_charge', 'non_eu_goods'] as const) {
      const adminId = await korBusiness(`KorDocumented_${vatCode}`);
      await postSale(adminId, '2026-02-01', untaxedSale(1_990_000));
      const crossing = await draftSale(adminId, '2026-05-01', untaxedSale(50_000, vatCode));
      // It waits to end KOR, never to add VAT (a VAT code on a KOR day waits too, until KOR ends).
      expect(await lookOf(crossing.id), vatCode).toContainEqual(
        expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'this', taxed: true }),
      );
      await expect(book(crossing, { all: true })).rejects.toMatchObject(held);
      await endKor(adminId, '2026-05-01');
      expect(await lookOf(crossing.id), vatCode).toEqual([]);
      await book(crossing);
    }
  });
});

describe('what makes room under the write lock', () => {
  it('never counts a pending credit: Book, Book all and the card refuse the crossing sale', async () => {
    const adminId = await korBusiness('KorPendingCreditBiz');
    await postSale(adminId, '2026-03-01', untaxedSale(1_975_000));
    // A €1,000 credit still waiting, dated before the sale.
    await draftSale(adminId, '2026-04-01', untaxedSale(-100_000));
    const sale = await draftSale(adminId, '2026-05-01', untaxedSale(50_000));
    expect(await lookOf(sale.id)).toEqual([
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'this', turnoverBefore: 1_975_000 }),
    ]);
    await expect(book(sale)).rejects.toMatchObject(held);
    await expect(book(sale, { all: true })).rejects.toMatchObject(held);
    expect(await cardBooks(sale)).toBe(false);
  });

  it('leaves out a draft whose document is a known duplicate', async () => {
    const adminId = await korBusiness('KorDuplicateDraftBiz');
    await postSale(adminId, '2026-03-01', untaxedSale(1_975_000));
    const original = await seedDossier({
      adminId,
      kind: 'sales_invoice',
      issueDate: '2026-04-01',
      invoiceNumber: 'V-2026-001',
      net: 50_000,
      vat: 0,
      vatRate: null,
    });
    const copy = await seedDossier({
      adminId,
      kind: 'sales_invoice',
      issueDate: '2026-04-01',
      invoiceNumber: 'V-2026-001-copy',
      net: 50_000,
      vat: 0,
      vatRate: null,
    });
    await draftSale(adminId, '2026-04-01', untaxedSale(50_000), null, copy);
    await db().update(financeDossiers).set({ duplicateOf: original }).where(eq(financeDossiers.id, copy));
    const sale = await draftSale(adminId, '2026-05-01', untaxedSale(20_000));
    expect(await lookOf(sale.id)).toEqual([]);
  });
});

describe('an exempt day after KOR', () => {
  it('lets Book and Book all agree: a sale without VAT books by either button', async () => {
    const adminId = await korUntilMarch('KorThenExemptBiz', 'exempt');
    const one = await draftSale(adminId, '2026-05-01', untaxedSale(50_000));
    const two = await draftSale(adminId, '2026-05-02', untaxedSale(50_000));
    expect(await lookOf(one.id)).toEqual([]);
    expect(await lookOf(two.id)).toEqual([]);
    await book(one);
    await book(two, { all: true });
    expect((await thresholdsOf(adminId)).kor.needsVat.count).toBe(0);
  });
});

describe('only turnover that counts', () => {
  it('counts exempt rent, and lists other exempt sales such as care to check without a crossing', async () => {
    const care = await korBusiness('KorCareBiz');
    await postSale(care, '2026-02-01', untaxedSale(500_000));
    await postSale(care, '2026-03-01', [receivableLine(1_800_000), saleLine('8030', 1_800_000, 'nl_exempt')]);
    const careReport = await thresholdsOf(care);
    expect(careReport.kor).toMatchObject({ thisYear: 500_000, crossingSale: null });
    expect(careReport.kor.exemptToCheck).toMatchObject({ count: 1, amount: 1_800_000 });
    const careDraft = await draftSale(care, '2026-05-01', untaxedSale(50_000));
    expect(await lookOf(careDraft.id)).toEqual([]);

    const rent = await korBusiness('KorRentBiz');
    await revenueAccount(rent, '8300', 'Huurontvangsten', 'WOvbHuo');
    await postSale(rent, '2026-02-01', untaxedSale(500_000));
    await postSale(rent, '2026-03-01', [receivableLine(1_800_000), saleLine('8300', 1_800_000, 'nl_exempt')]);
    const rentReport = await thresholdsOf(rent);
    expect(rentReport.kor).toMatchObject({ thisYear: 2_300_000 });
    expect(rentReport.kor.exemptCounted.count).toBe(1);
    expect(rentReport.kor.crossingSale).toMatchObject({ entryDate: '2026-03-01' });
  });

  it('leaves bank interest out on a KOR day and never holds it for VAT', async () => {
    const interest = (amount: number) => [receivableLine(amount), saleLine('8100', amount, 'none')];
    const adminId = await korBusiness('KorInterestBiz');
    await postSale(adminId, '2026-02-01', untaxedSale(1_990_000));
    const onKorDay = await draftSale(adminId, '2026-05-01', interest(20_000));
    expect(await lookOf(onKorDay.id)).toEqual([]);
    await book(onKorDay);
    expect((await thresholdsOf(adminId)).kor).toMatchObject({ thisYear: 1_990_000, crossingSale: null });

    const ended = await korUntilMarch('KorInterestEndedBiz', 'standard');
    const afterKor = await draftSale(ended, '2026-05-01', interest(20_000));
    expect(await lookOf(afterKor.id)).toEqual([]);
    await book(afterKor);
    expect((await thresholdsOf(ended)).kor.needsVat.count).toBe(0);
  });
});

describe('sales to private customers abroad', () => {
  it('places a pending sale as it will be once booked', async () => {
    const adminId = await korBusiness('KorDistanceDraftBiz');
    const consumer = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    // Last year's sales to private customers in Belgium passed €10,000: this year's are taxed there.
    await postSale(adminId, '2025-03-01', untaxedSale(1_100_000, 'none', consumer), consumer);
    await postSale(adminId, '2026-02-01', untaxedSale(1_900_000));
    const abroad = await draftSale(adminId, '2026-06-01', untaxedSale(300_000, 'none', consumer), consumer);
    expect(await lookOf(abroad.id)).toEqual([]);
    await book(abroad);
    expect((await thresholdsOf(adminId)).kor).toMatchObject({ thisYear: 1_900_000, abroadExcluded: 300_000 });
  });

  it('reads the year before last, so a year after a passed €10,000 isn’t counted as Dutch', async () => {
    const adminId = await korBusiness('KorDistanceYearsBiz', {
      startDate: '2024-01-01',
      vatSchemes: [{ startsOn: '2024-01-01', endsOn: null, scheme: 'kor' }],
    });
    const consumer = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    await postSale(adminId, '2024-03-01', untaxedSale(1_100_000, 'none', consumer), consumer);
    await postSale(adminId, '2025-03-01', untaxedSale(200_000, 'none', consumer), consumer);
    await postSale(adminId, '2025-04-01', untaxedSale(1_900_000));
    const report = await thresholdsOf(adminId);
    expect(report.kor).toMatchObject({ previousYear: 1_900_000, previousYearExceeded: false });
    expect(report.distanceSales.previousYear).toBe(200_000);
  });
});

describe('ending KOR', () => {
  it('makes untouched purchase drafts again with the VAT that can be claimed back', async () => {
    const adminId = await korBusiness('KorEndPurchaseBiz');
    await postSale(adminId, '2026-02-01', untaxedSale(1_990_000));
    await draftSale(adminId, '2026-05-01', taxedSale(50_000));
    const purchase = await seedDossier({
      adminId,
      issueDate: '2026-06-10',
      invoiceNumber: 'IN-2026-061',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    // 1520 is the VAT to claim back: under KOR the purchase is booked with its VAT in the cost.
    const claimsVat = (lines: readonly { accountCode: string }[] | undefined) =>
      (lines ?? []).some((l) => l.accountCode === '1520');
    expect(claimsVat((await draftForDossier(purchase)).lines)).toBe(false);
    const ended = await endKor(adminId, '2026-05-01');
    expect(ended.redraftedDrafts).toBe(1);
    expect(claimsVat((await pendingDraftOf(purchase))?.lines)).toBe(true);
  });
});

// A taxed sale still books on a KOR business's standard day: the checks above don't hold what has its VAT.
describe('a sale with its VAT', () => {
  it('books after KOR ended', async () => {
    const adminId = await korUntilMarch('KorTaxedAfterBiz', 'standard');
    const sale = await draftSale(adminId, '2026-05-01', taxedSale(50_000));
    expect(await lookOf(sale.id)).toEqual([]);
    await book(sale);
  });
});
