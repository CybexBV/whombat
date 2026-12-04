/**
 * What counts towards the national KOR (€20,000) and what holds a sale, line by line, against real Postgres:
 * - each sales line's VAT treatment: a line without VAT is held even beside a taxed one, and a crossing sale with a
 *   documented normal treatment (reverse charge, 0% export) ends KOR instead;
 * - approval holds a sale when either count does: booked sales with this draft alone, or with the drafts dated before
 *   it; each revenue line is placed by its own customer, and a sale the €10,000 places abroad after KOR isn't held;
 * - pending credits and drafts marked as duplicates don't make room under the write lock;
 * - *Book* and *Book all* agree on an exempt day after KOR;
 * - only turnover that counts: rent and financial services count, other exemptions go to check, interest isn't a sale;
 * - what the owner says an account holds: goods and digital services count towards €10,000, other services stay Dutch,
 *   an account that doesn't say is listed by name, and an app below the minor keeps the saved choice, also when it
 *   saves the chart the way the receipts' apps do;
 * - a pending sale to a private customer abroad is placed as it will be once booked, and each year's €10,000 reads the
 *   year before it.
 *
 * Needs Postgres: the checks read booked lines, pending drafts with their dossiers, accounts with their reference codes
 * and the dated schemes inside the approval's write lock.
 */
import { FINANCE_COST_ANSWERS_MINOR, FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers } from '../db/schema/index';
import { callTool } from '../mcp/server';
import {
  debitLine,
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

const proposalOf = async (proposalId: string, minor = FINANCE_ICP_MINOR) =>
  (await apiCall('finance.proposalsGet', { params: { proposalId } }, minor)).proposal;
const lookOf = async (proposalId: string, minor?: number) =>
  (await proposalOf(proposalId, minor)).lookReasons;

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

describe('a revenue line without a VAT code on a KOR day', () => {
  it('counts, so it is held once €20,000 is passed, through Look and Book', async () => {
    const adminId = await korBusiness('KorUncodedKorDayBiz');
    await postSale(adminId, '2026-02-01', untaxedSale(1_990_000));
    // The crossing sale charges its VAT, as it should, so it books.
    await postSale(adminId, '2026-04-01', taxedSale(50_000));
    const uncoded = await draftSale(adminId, '2026-05-01', untaxedSale(50_000, null));
    const proposal = await proposalOf(uncoded.id);
    expect(proposal.lookReasons).toEqual([
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'after', taxed: false }),
    ]);
    expect(proposal.refuses).toBe(true);
    await expect(book(uncoded)).rejects.toMatchObject(held);

    // At €19,800: €100 at 21% and €400 without a code are €500 of turnover, so this sale crosses.
    const near = await korBusiness('KorUncodedCrossingBiz');
    await postSale(near, '2026-02-01', untaxedSale(1_980_000));
    const mixed = await draftSale(near, '2026-05-01', [
      receivableLine(52_100),
      saleLine('8000', 10_000, 'nl_high', null, '21'),
      vatPayableLine(2_100, 10_000, 'nl_high', '21'),
      saleLine('8000', 40_000, null),
    ]);
    expect(await lookOf(mixed.id)).toEqual([
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'this', saleAmount: 50_000 }),
    ]);
    await expect(book(mixed)).rejects.toMatchObject(held);
  });
});

describe('every booking that credits a sales account after KOR ended', () => {
  it('holds a cash sale as a memorial, a receipt booked to revenue and an invoice, and Look refuses them', async () => {
    const adminId = await korUntilMarch('KorAnyKindBiz', 'standard');
    const cases = [
      { kind: 'memorial', lines: [debitLine('1000', 50_000), saleLine('8000', 50_000, 'none')] },
      { kind: 'bank', lines: [debitLine('1100', 50_000), saleLine('8000', 50_000, 'none')] },
      { kind: 'sales', lines: untaxedSale(50_000) },
    ] as const;
    for (const c of cases) {
      const draft = await draftSale(adminId, '2026-05-01', [...c.lines], null, null, c.kind);
      const proposal = await proposalOf(draft.id);
      expect(proposal.lookReasons, c.kind).toEqual([{ code: 'kor_ended_no_vat', endedOn: '2026-04-01' }]);
      expect(proposal.refuses, c.kind).toBe(true);
      await expect(book(draft), c.kind).rejects.toMatchObject(held);
      await expect(book(draft, { all: true }), c.kind).rejects.toMatchObject(held);
      expect(await cardBooks(draft), c.kind).toBe(false);
    }
  });
});

describe('the KOR day’s own note beside a crossing', () => {
  it('gives way to the crossing from this sale on, stays before a later one, and older apps keep only their own', async () => {
    // €100 at 21% and €400 without VAT at €19,800: KOR ends from this sale, so “don't charge VAT” no longer holds.
    const split = await korBusiness('KorSplitCrossingNoteBiz');
    await postSale(split, '2026-02-01', untaxedSale(1_980_000));
    const splitDraft = await draftSale(split, '2026-05-01', [
      receivableLine(52_100),
      saleLine('8000', 10_000, 'nl_high', null, '21'),
      vatPayableLine(2_100, 10_000, 'nl_high', '21'),
      saleLine('8000', 40_000, 'none'),
    ]);
    expect(await lookOf(splitDraft.id)).toEqual([
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'this', taxed: false }),
    ]);

    // A sale at 21% dated before a booked sale it makes the crossing is still under KOR: its note stays.
    const later = await korBusiness('KorLaterCrossingNoteBiz');
    await postSale(later, '2026-05-01', untaxedSale(1_500_000));
    const early = await draftSale(later, '2026-04-01', taxedSale(600_000));
    expect(await lookOf(early.id)).toEqual([
      { code: 'vat_sale_in_no_returns', vatScheme: 'kor' },
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'later' }),
    ]);

    // A reverse-charge crossing sale charges no Dutch VAT: older apps never hear “don't charge VAT” for it.
    const rc = await korBusiness('KorReverseChargeOlderBiz');
    await postSale(rc, '2026-02-01', untaxedSale(1_990_000));
    const rcDraft = await draftSale(rc, '2026-05-01', untaxedSale(50_000, 'nl_reverse_charge'));
    expect(await lookOf(rcDraft.id)).toEqual([
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'this', taxed: true }),
    ]);
    const older = await lookOf(rcDraft.id, FINANCE_ICP_MINOR - 1);
    expect(older.map((r: { code: string }) => r.code)).not.toContain('vat_sale_in_no_returns');
    expect(older.map((r: { code: string }) => r.code)).not.toContain('kor_threshold_crossed');
    // A crossing at 21% does charge it: there they keep the note they know.
    const taxed = await draftSale(rc, '2026-05-02', taxedSale(50_000));
    expect(await lookOf(taxed.id, FINANCE_ICP_MINOR - 1)).toContainEqual({
      code: 'vat_sale_in_no_returns',
      vatScheme: 'kor',
    });
  });
});

describe('approval refuses when either count does: booked sales with this draft, or with the drafts before it', () => {
  it('holds a sale another pending sale would move abroad: Book, Book all and the card, April still pending', async () => {
    const adminId = await korBusiness('KorApprovalBasisBiz');
    // Its sales account says it holds goods, so April's shipment would place May abroad by the €10,000.
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
    const consumer = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    await postSale(adminId, '2026-02-01', untaxedSale(1_900_000));
    // With April's €9,000 still waiting, May's €3,000 would pass €10,000 abroad and leave Dutch KOR turnover. Booked
    // alone it is Dutch turnover, and it takes it past €20,000.
    await draftSale(adminId, '2026-04-01', untaxedSale(900_000, 'none', consumer), consumer);
    const may = await draftSale(adminId, '2026-05-01', untaxedSale(300_000, 'none', consumer), consumer);
    const proposal = await proposalOf(may.id);
    expect(proposal.lookReasons).toEqual([
      expect.objectContaining({
        code: 'kor_threshold_crossed',
        crossing: 'this',
        turnoverBefore: 1_900_000,
        taxed: false,
      }),
    ]);
    expect(proposal.refuses).toBe(true);
    await expect(book(may)).rejects.toMatchObject(held);
    await expect(book(may, { all: true })).rejects.toMatchObject(held);
    expect(await cardBooks(may)).toBe(false);
  });

  it('holds a sale after a pending crossing sale: Book, Book all and the card, April still pending', async () => {
    const adminId = await korBusiness('KorPendingCrossingBiz');
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
    await postSale(adminId, '2026-02-01', untaxedSale(1_900_000));
    // April's €2,000 still waiting passes €20,000. Booked alone, May's €500 stays under it.
    await draftSale(adminId, '2026-04-01', untaxedSale(200_000));
    const may = await draftSale(adminId, '2026-05-01', untaxedSale(50_000));
    const proposal = await proposalOf(may.id);
    expect(proposal.lookReasons).toEqual([
      expect.objectContaining({ code: 'kor_threshold_crossed', crossing: 'after', taxed: false }),
    ]);
    expect(proposal.refuses).toBe(true);
    await expect(book(may)).rejects.toMatchObject(held);
    await expect(book(may, { all: true })).rejects.toMatchObject(held);
    expect(await cardBooks(may)).toBe(false);
  });
});

describe('each revenue line’s own customer', () => {
  it('places a Belgian and a Dutch line of one memorial each by its own customer, in either order', async () => {
    for (const belgianFirst of [true, false]) {
      const label = belgianFirst ? 'Belgian first' : 'Dutch first';
      const adminId = await korBusiness(`KorLineCustomers_${belgianFirst}`);
      await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
      const belgian = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
      const dutch = await seedParty(adminId, 'Eva Voorbeeld', { vatId: null, country: 'NL' });
      // Last year's sales to private customers in Belgium passed €10,000: this year's are taxed there.
      await postSale(adminId, '2025-03-01', untaxedSale(1_100_000, 'none', belgian), belgian);
      await postSale(adminId, '2026-02-01', untaxedSale(1_975_000));
      const sales = [saleLine('8000', 10_000, 'none', belgian), saleLine('8000', 50_000, 'none', dutch)];
      const memorial = await draftSale(
        adminId,
        '2026-05-01',
        [debitLine('1000', 60_000), ...(belgianFirst ? sales : sales.reverse())],
        null,
        null,
        'memorial',
      );
      // Only the Dutch €500 is Dutch turnover, and it passes €20,000.
      const proposal = await proposalOf(memorial.id);
      expect(proposal.lookReasons, label).toEqual([
        expect.objectContaining({
          code: 'kor_threshold_crossed',
          crossing: 'this',
          saleAmount: 50_000,
          taxed: false,
        }),
      ]);
      expect(proposal.refuses, label).toBe(true);
      await expect(book(memorial), label).rejects.toMatchObject(held);
      await expect(book(memorial, { all: true }), label).rejects.toMatchObject(held);
      expect(await cardBooks(memorial), label).toBe(false);
    }
  });
});

describe('a sale the €10,000 places abroad after KOR ended', () => {
  it('isn’t held as a Dutch sale without VAT, in Look, approval and the panel', async () => {
    const adminId = await korUntilMarch('KorEndedAbroadBiz', 'standard');
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
    const consumer = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    // Last year's sales to private customers in Belgium passed €10,000: this year's are taxed there.
    await postSale(adminId, '2025-03-01', untaxedSale(1_100_000, 'none', consumer), consumer);
    const abroad = await draftSale(adminId, '2026-05-01', untaxedSale(50_000, 'none', consumer), consumer);
    const proposal = await proposalOf(abroad.id);
    expect(proposal.lookReasons).toEqual([]);
    expect(proposal.refuses).toBe(false);
    await book(abroad, { all: true });
    const report = await thresholdsOf(adminId);
    expect(report.kor.needsVat.count).toBe(0);
    expect(report.kor.abroadExcluded).toBe(50_000);
    // The same sale to a customer in the Netherlands still needs its VAT.
    const dutch = await draftSale(adminId, '2026-05-02', untaxedSale(50_000));
    expect(await lookOf(dutch.id)).toEqual([{ code: 'kor_ended_no_vat', endedOn: '2026-04-01' }]);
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

describe('what an account holds', () => {
  it('counts a shipment on a goods account towards €10,000, keeps a photo shoot on a services account Dutch, and lists an account that doesn’t say', async () => {
    const adminId = await korBusiness('KorAccountKindsBiz');
    const consumer = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    await revenueAccount(adminId, '8040', 'Omzet webshop', null, 'goods');
    await revenueAccount(adminId, '8050', 'Fotografie', null, 'services');
    await revenueAccount(adminId, '8060', 'Omzet overig', null);
    const sale = (code: string) => [
      receivableLine(600_000, consumer),
      saleLine(code, 600_000, 'none', consumer),
    ];
    await postSale(adminId, '2026-02-01', sale('8040'), consumer);
    await postSale(adminId, '2026-03-01', sale('8050'), consumer);
    await postSale(adminId, '2026-04-01', sale('8060'), consumer);
    const report = await thresholdsOf(adminId);
    expect(report.distanceSales).toMatchObject({ thisYear: 600_000, status: 'ok' });
    expect(report.distanceSales.toCheck).toMatchObject({
      count: 1,
      amount: 600_000,
      accounts: [{ code: '8060', name: 'Omzet overig' }],
    });
    // The shoot and the untold sale stay Dutch KOR turnover.
    expect(report.kor).toMatchObject({ thisYear: 1_800_000, abroadExcluded: 0 });
    // A second shipment passes €10,000: only it leaves KOR.
    await postSale(adminId, '2026-05-01', sale('8040'), consumer);
    expect((await thresholdsOf(adminId)).kor).toMatchObject({ thisYear: 1_800_000, abroadExcluded: 600_000 });
  });

  it('counts insurance brokerage like rent, lists care, and lists a grant on 8900 after KOR ended without holding it', async () => {
    const adminId = await korUntilMarch('KorBrokerageBiz', 'standard');
    await revenueAccount(adminId, '8300', 'Huurontvangsten', 'WOvbHuo');
    await revenueAccount(adminId, '8310', 'Provisie verzekeringen', null, 'financial');
    const exempt = (code: string, amount: number) => [
      receivableLine(amount),
      saleLine(code, amount, 'nl_exempt'),
    ];
    await postSale(adminId, '2026-01-10', exempt('8300', 800_000));
    await postSale(adminId, '2026-02-10', exempt('8310', 700_000));
    await postSale(adminId, '2026-03-10', exempt('8030', 900_000));
    // A grant after KOR ended, on the template's other income: maybe not a sale, so not held.
    const grant = await draftSale(
      adminId,
      '2026-05-01',
      [debitLine('1100', 300_000), saleLine('8900', 300_000, 'none')],
      null,
      null,
      'bank',
    );
    expect(await lookOf(grant.id)).toEqual([]);
    await book(grant);
    const report = await thresholdsOf(adminId);
    expect(report.kor).toMatchObject({ thisYear: 1_500_000 });
    expect(report.kor.exemptCounted).toMatchObject({ count: 2, amount: 1_500_000 });
    expect(report.kor.exemptToCheck.accounts).toEqual([{ code: '8030', name: 'Omzet vrijgesteld' }]);
    expect(report.kor.incomeToCheck).toMatchObject({
      count: 1,
      amount: 300_000,
      accounts: [{ code: '8900', name: 'Overige opbrengsten' }],
    });
    expect(report.kor.needsVat.count).toBe(0);
  });

  it('keeps the choice when an app below the minor saves the account, and hides it from that app', async () => {
    const adminId = await korBusiness('KorKindOlderAppBiz');
    await revenueAccount(adminId, '8040', 'Omzet webshop', null, 'goods');
    const older = FINANCE_ICP_MINOR - 1;
    await rawApiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await versionOf(adminId),
          accounts: [
            {
              code: '8040',
              name: 'Omzet winkel',
              type: 'revenue',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      older,
    );
    const chartAt = async (minor: number) =>
      (
        await rawApiCall('finance.accountsList', { params: { administrationId: adminId } }, minor)
      ).accounts.find((a: { code: string }) => a.code === '8040');
    expect(await chartAt(FINANCE_ICP_MINOR)).toMatchObject({ name: 'Omzet winkel', revenueKind: 'goods' });
    expect(await chartAt(older)).not.toHaveProperty('revenueKind');
  });

  it('keeps the choice when the newest app before it gives the cash box its role in the same save', async () => {
    const adminId = await korBusiness('KorKindCashBoxBiz');
    await revenueAccount(adminId, '8040', 'Omzet webshop', null, 'goods');
    // The receipts', bank link's and cost answers' apps know the cash box but not what an account holds.
    const before = FINANCE_COST_ANSWERS_MINOR;
    expect(before).toBeLessThan(FINANCE_ICP_MINOR);
    const plain = { rgsCode: null, defaultVatCode: null, activeFrom: null, activeUntil: null };
    await rawApiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await versionOf(adminId),
          accounts: [
            { code: '8040', name: 'Omzet winkel', type: 'revenue', role: null, ...plain },
            { code: '1000', name: 'Kas', type: 'asset', role: 'cash', ...plain },
          ],
        },
      },
      before,
    );
    const chartAt = async (minor: number) =>
      (await rawApiCall('finance.accountsList', { params: { administrationId: adminId } }, minor)).accounts;
    const now = await chartAt(FINANCE_ICP_MINOR);
    expect(now.find((a: { code: string }) => a.code === '8040')).toMatchObject({
      name: 'Omzet winkel',
      revenueKind: 'goods',
    });
    expect(now.find((a: { code: string }) => a.code === '1000')).toMatchObject({ role: 'cash' });
    expect((await chartAt(before)).find((a: { code: string }) => a.code === '8040')).not.toHaveProperty(
      'revenueKind',
    );
  });
});

describe('sales to private customers abroad', () => {
  it('places a pending sale as it will be once booked', async () => {
    const adminId = await korBusiness('KorDistanceDraftBiz');
    // Its sales account says it holds goods, which count towards €10,000.
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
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
    // Its sales account says it holds goods, which count towards €10,000.
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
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
