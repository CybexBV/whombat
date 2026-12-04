/**
 * The national KOR (€20,000) from the sale that passes it to the end of KOR, against real Postgres: the live `look`
 * of pending sales drafts over booked sales (one crossing in date order), *Book*, *Book all* and the assistant's card
 * refusing a sale without VAT under the write lock, `finance.korEnd` checking the crossing again and setting the dated
 * schemes (or refusing when it can't), older apps seeing a refusal they know, and the Inbox item's time and minors.
 *
 * Needs Postgres: the checks run inside the approval's write lock and read booked lines, pending drafts and the
 * administration's dated schemes and settings history in one transaction.
 */
import type { HomeOverview } from '@whombat/core';
import {
  FINANCE_ICP_MINOR,
  FINANCE_PERIOD_PACKAGE_MINOR,
  FINANCE_VAT_SCHEME_MINOR,
} from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeEntries } from '../db/schema/index';
import { callTool } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { receivableLine, saleLine, salesKit, taxedSale, untaxedSale } from '../test/finance-sales';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeAnswerFor, financeNeedsYou } from './inbox';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall: rawApiCall, adminBody, versionOf, ownerTurn } = kit;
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

const lookOf = async (proposalId: string, minor = FINANCE_ICP_MINOR) =>
  (await apiCall('finance.proposalsGet', { params: { proposalId } }, minor)).proposal.lookReasons;

const book = (proposal: { id: string; version: number }, opts: { all?: boolean; minor?: number } = {}) =>
  apiCall(
    'finance.proposalsApprove',
    {
      params: { proposalId: proposal.id },
      body: {
        expectedVersion: proposal.version,
        idempotencyKey: key(),
        ...(opts.all ? { bookAll: { pressId: `press_${key()}` } } : {}),
      },
    },
    opts.minor,
  );

const endKor = async (adminId: string, crossingDay: string) =>
  apiCall('finance.korEnd', {
    params: { administrationId: adminId },
    body: { expectedVersion: await versionOf(adminId), crossingDay },
  });

describe('a sale that takes KOR turnover past €20,000', () => {
  it('is never booked without VAT: Book, Book all and the card refuse it, before and after KOR ends, until it has VAT', async () => {
    const adminId = await korBusiness('KorCrossingBiz');
    await postSale(adminId, '2025-10-01', untaxedSale(1_500_000));
    await postSale(adminId, '2026-03-01', untaxedSale(1_875_000));
    // Rent counts for KOR (listed to check); a service taxed abroad doesn't.
    await revenueAccount(adminId, '8300', 'Huurontvangsten', 'WOvbHuo');
    await postSale(adminId, '2026-04-01', [receivableLine(100_000), saleLine('8300', 100_000, 'nl_exempt')]);
    await postSale(adminId, '2026-05-01', untaxedSale(400_000, 'eu_services'));

    const before = await apiCall('finance.reportsThresholds', {
      query: { administrationId: adminId, year: 2026, quarter: '2026-Q3' },
    });
    expect(before.kor).toMatchObject({ thisYear: 1_975_000, previousYear: 1_500_000, status: 'near' });
    expect(before.kor.exemptCounted).toMatchObject({ count: 1, amount: 100_000 });
    expect(before.kor.abroadExcluded).toBe(400_000);

    const draft = await draftSale(adminId, '2026-09-16', untaxedSale(50_000));
    expect(await lookOf(draft.id)).toEqual([
      expect.objectContaining({
        code: 'kor_threshold_crossed',
        crossing: 'this',
        turnoverBefore: 1_975_000,
        effectiveFrom: '2026-09-16',
        taxed: false,
      }),
    ]);

    // Book (not only Book all) refuses it; an older app hears a refusal it knows.
    await expect(book(draft)).rejects.toMatchObject({
      extra: {
        details: {
          code: 'needs_look',
          reasons: [expect.objectContaining({ code: 'kor_threshold_crossed' })],
        },
      },
    });
    await expect(book(draft, { minor: FINANCE_PERIOD_PACKAGE_MINOR })).rejects.toMatchObject({
      extra: { details: { code: 'needs_look', reasons: [{ code: 'draft_outdated' }] } },
    });
    expect(await lookOf(draft.id, FINANCE_PERIOD_PACKAGE_MINOR)).toEqual([{ code: 'draft_outdated' }]);
    await expect(book(draft, { all: true })).rejects.toMatchObject({
      extra: { details: { code: 'needs_look' } },
    });
    // The assistant gets no card for it.
    const card = await callTool(t.services, await ownerTurn(), 'finance_post', {
      proposalId: draft.id,
      expectedVersion: draft.version,
      decision: 'post',
    });
    expect(card.isError).toBe(true);
    expect(JSON.stringify(card.content)).toContain('needs VAT');

    // Ending KOR from the crossing day keeps the sale held: it still has no VAT.
    const ended = await endKor(adminId, '2026-09-16');
    expect(ended.administration.vatSchemes).toEqual([
      { startsOn: '2025-01-01', endsOn: '2026-09-15', scheme: 'kor' },
      { startsOn: '2026-09-16', endsOn: null, scheme: 'standard' },
    ]);
    expect(await lookOf(draft.id)).toEqual([{ code: 'kor_ended_no_vat', endedOn: '2026-09-16' }]);
    await expect(book(draft)).rejects.toMatchObject({ extra: { details: { code: 'needs_look' } } });
    await expect(book(draft, { all: true })).rejects.toMatchObject({
      extra: {
        details: { code: 'needs_look', reasons: [{ code: 'kor_ended_no_vat', endedOn: '2026-09-16' }] },
      },
    });

    // With VAT on it, it books.
    const fixed = await apiCall('finance.proposalsUpdate', {
      params: { proposalId: draft.id },
      body: { expectedVersion: draft.version, lines: taxedSale(50_000) },
    });
    expect(await lookOf(draft.id)).toEqual([]);
    await book(fixed.proposal);
  });

  it('is found in date order over booked sales and drafts: after a booked crossing, and before a later one', async () => {
    const adminId = await korBusiness('KorOrderBiz');
    await postSale(adminId, '2026-02-01', untaxedSale(1_900_000));
    const later = await postSale(adminId, '2026-06-01', untaxedSale(80_000));
    const [laterEntry] = await db()
      .select({ number: financeEntries.number })
      .from(financeEntries)
      .where(eq(financeEntries.id, later.entryId));

    // A back-dated draft makes the booked June sale the crossing: it names that sale.
    const backDated = await draftSale(adminId, '2026-03-01', untaxedSale(50_000));
    expect(await lookOf(backDated.id)).toEqual([
      expect.objectContaining({
        crossing: 'later',
        effectiveFrom: '2026-06-01',
        crossingEntryNumber: laterEntry?.number,
      }),
    ]);
    // Booking it is allowed: the sale with the crossing is the booked one.
    await book(backDated);

    // Now the crossing is booked (1 June): a later draft points to that day and is held without VAT.
    const after = await draftSale(adminId, '2026-07-01', untaxedSale(10_000));
    expect(await lookOf(after.id)).toEqual([
      expect.objectContaining({ crossing: 'after', effectiveFrom: '2026-06-01', taxed: false }),
    ]);
    await expect(book(after)).rejects.toMatchObject({ extra: { details: { code: 'needs_look' } } });
  });

  it('checks the crossing again on End KOR: a crossing draft rejected meanwhile is refused with the new day', async () => {
    const adminId = await korBusiness('KorMovedBiz');
    await postSale(adminId, '2026-02-01', untaxedSale(1_990_000));
    const first = await draftSale(adminId, '2026-04-01', taxedSale(20_000));
    const second = await draftSale(adminId, '2026-05-01', taxedSale(20_000));
    expect((await lookOf(first.id))[0]).toMatchObject({ crossing: 'this', effectiveFrom: '2026-04-01' });

    // The owner opens the confirmation for 1 April, and the crossing draft is rejected before they confirm.
    await apiCall('finance.proposalsReject', {
      params: { proposalId: first.id },
      body: { expectedVersion: first.version, reason: 'Wrong customer' },
    });
    await expect(endKor(adminId, '2026-04-01')).rejects.toMatchObject({
      extra: { details: { code: 'kor_end_refused', reason: 'crossing_changed', crossingDay: '2026-05-01' } },
    });
    expect((await lookOf(second.id))[0]).toMatchObject({ crossing: 'this', effectiveFrom: '2026-05-01' });
    await endKor(adminId, '2026-05-01');
  });

  it('ends KOR whatever vatFiling says, and refuses with a reason when it can’t, never a quiet success', async () => {
    // KOR was ended later by hand (vatFiling `returns` today) while the crossing was in March: the end still moves.
    const mirrored = await korBusiness('KorMirrorBiz', {
      vatFiling: 'returns',
      vatSchemes: [
        { startsOn: '2025-01-01', endsOn: '2026-06-30', scheme: 'kor' },
        { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
      ],
    });
    await postSale(mirrored, '2026-02-01', untaxedSale(1_990_000));
    await postSale(mirrored, '2026-03-02', taxedSale(20_000));
    const ended = await endKor(mirrored, '2026-03-02');
    expect(ended.administration.vatSchemes).toEqual([
      { startsOn: '2025-01-01', endsOn: '2026-03-01', scheme: 'kor' },
      { startsOn: '2026-03-02', endsOn: null, scheme: 'standard' },
    ]);
    // Ending it again is refused: KOR no longer applies that day.
    await expect(endKor(mirrored, '2026-03-02')).rejects.toMatchObject({
      extra: { details: { code: 'kor_end_refused', reason: 'not_kor' } },
    });

    // A later exempt period is the owner's to change.
    const exempt = await korBusiness('KorExemptLaterBiz', {
      vatFiling: 'exempt',
      vatSchemes: [
        { startsOn: '2025-01-01', endsOn: '2026-05-31', scheme: 'kor' },
        { startsOn: '2026-06-01', endsOn: null, scheme: 'exempt' },
      ],
    });
    await postSale(exempt, '2026-02-01', untaxedSale(1_990_000));
    await postSale(exempt, '2026-03-02', taxedSale(20_000));
    await expect(endKor(exempt, '2026-03-02')).rejects.toMatchObject({
      extra: { details: { code: 'kor_end_refused', reason: 'later_period' } },
    });

    // A closed month from the crossing day on.
    const closed = await korBusiness('KorClosedBiz');
    await postSale(closed, '2026-02-01', untaxedSale(1_990_000));
    await postSale(closed, '2026-03-02', taxedSale(20_000));
    await apiCall('finance.periodsClose', { params: { administrationId: closed, period: '2026-04' } });
    await expect(endKor(closed, '2026-03-02')).rejects.toMatchObject({
      extra: { details: { code: 'closed_period' } },
    });
  });
});

describe('after End KOR', () => {
  it('holds a later sale without VAT, when KOR ended on its first day and when it ended partway', async () => {
    const first = await korBusiness('KorEndFirstDayBiz', {
      startDate: '2026-01-01',
      vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
    });
    const partway = await korBusiness('KorEndPartwayBiz');
    await postSale(partway, '2026-02-01', untaxedSale(1_990_000));
    for (const [adminId, crossingDay] of [
      [first, '2026-01-01'],
      [partway, '2026-05-01'],
    ] as const) {
      const crossing = await draftSale(adminId, crossingDay, taxedSale(2_100_000));
      await endKor(adminId, crossingDay);
      await book(crossing);
      const later = await draftSale(adminId, '2026-06-01', untaxedSale(50_000));
      const { proposal } = await apiCall('finance.proposalsGet', { params: { proposalId: later.id } });
      expect(proposal.lookReasons, crossingDay).toEqual([{ code: 'kor_ended_no_vat', endedOn: crossingDay }]);
      expect(proposal.refuses, crossingDay).toBe(true);
      await expect(book(later), crossingDay).rejects.toMatchObject({
        extra: { details: { code: 'needs_look' } },
      });
      const report = await apiCall('finance.reportsThresholds', {
        query: { administrationId: adminId, year: 2026, quarter: '2026-Q2' },
      });
      expect(report.kor.korEndedOn, crossingDay).toBe(crossingDay);
    }
  });
});

describe('the Inbox item for a passed threshold', () => {
  it('is dated when the threshold was passed, and left out for apps before the thresholds', async () => {
    const adminId = await korBusiness('KorInboxBiz');
    await postSale(adminId, '2026-02-01', untaxedSale(1_990_000));
    await postSale(adminId, '2026-03-02', taxedSale(20_000));
    const items = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date('2026-10-01T10:00:00Z'),
    });
    const item = items.find((i) => i.id === `finance:${adminId}:vat_threshold`);
    expect(item?.at).toBe('2026-03-02T00:00:00.000Z');
    expect(item?.title).not.toMatch(/€|\d{3,}/);

    const body = { needsYou: items, needsYouList: items } as unknown as HomeOverview;
    const has = (b: unknown) =>
      ((b as HomeOverview).needsYouList ?? []).some((i) => i.id === `finance:${adminId}:vat_threshold`);
    for (const minor of [40, FINANCE_PERIOD_PACKAGE_MINOR, FINANCE_VAT_SCHEME_MINOR, FINANCE_ICP_MINOR - 1]) {
      expect(has(await financeAnswerFor(t.services, 'home.overview', body, minor)), `minor ${minor}`).toBe(
        false,
      );
    }
    expect(has(await financeAnswerFor(t.services, 'home.overview', body, FINANCE_ICP_MINOR))).toBe(true);
    // The same when it is the only Finance item, for the oldest apps too.
    const only = items.filter((i) => i.id === `finance:${adminId}:vat_threshold`);
    const onlyBody = { needsYou: only, needsYouList: only } as unknown as HomeOverview;
    for (const minor of [29, 35, 39]) {
      expect(
        has(await financeAnswerFor(t.services, 'home.overview', onlyBody, minor)),
        `minor ${minor}`,
      ).toBe(false);
    }

    // The Overview says the same, to apps that know the thresholds.
    const overview = (minor?: number) =>
      apiCall('finance.overview', { query: { administrationId: adminId } }, minor ?? FINANCE_ICP_MINOR);
    const korNote = (o: { businesses: { thresholds?: { kind: string }[] }[] }) =>
      o.businesses[0]?.thresholds?.find((n) => n.kind === 'kor');
    expect(korNote(await overview())).toMatchObject({
      status: 'exceeded',
      needsSchemeEnd: true,
      crossingDay: '2026-03-02',
      passedOn: '2026-03-02',
    });
    expect((await overview(FINANCE_ICP_MINOR - 1)).businesses[0]?.thresholds).toBeUndefined();

    await endKor(adminId, '2026-03-02');
    // Once KOR has ended, nothing about it is left to do.
    expect(korNote(await overview())).toBeUndefined();
    const after = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date('2026-10-01T10:00:00Z'),
    });
    expect(after.find((i) => i.id === `finance:${adminId}:vat_threshold`)).toBeUndefined();
  });
});
