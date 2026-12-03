/**
 * Batched live `look` snapshot for Dutch KOR €20,000 crossing sales: computes `turnoverBefore` (posted calendar-year
 * KOR turnover + earlier pending sales drafts in the same business and year) only when at least one pending draft
 * in the read is a positive revenue sale on a `kor` day on a EUR business. Zero extra DB queries otherwise.
 */
import {
  addMinor,
  computeKorTurnover,
  korDraftSaleStats,
  type VatAccountFacts,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeProposals } from '../../db/schema/index';
import { loadEnrichedRevenueLines } from '../reports/icp';
import type { AnswerChartAccount } from './answers';
import type { LookAdminVatFacts, LookDraft } from './look-types';

type Reader = Db | Tx;

export interface KorLookSnapshot {
  /** Calendar-year KOR-countable turnover before each candidate sales draft on a `kor` day (cents). */
  turnoverBeforeByDraft: ReadonlyMap<string, number>;
}

/**
 * Loads posted + earlier pending calendar-year KOR turnover for any EUR sales draft whose `entryDate` falls on a
 * `kor` day. Returns `undefined` with zero DB queries when no draft in `drafts` is a KOR-day sale.
 */
export async function loadKorLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  deps: {
    baseCurrencyByAdmin: ReadonlyMap<string, string>;
    adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>;
    accountsByAdmin: ReadonlyMap<string, readonly AnswerChartAccount[]>;
  },
): Promise<KorLookSnapshot | undefined> {
  const candidatesByAdminYear = new Map<string, { adminId: string; year: number; draftIds: Set<string> }>();
  const accountLookupByAdmin = new Map<string, (l: { accountCode: string }) => VatAccountFacts | undefined>();

  const accountOfFor = (adminId: string) => {
    let fn = accountLookupByAdmin.get(adminId);
    if (!fn) {
      const list = deps.accountsByAdmin.get(adminId) ?? [];
      const byCode = new Map(list.map((a) => [a.code, a]));
      fn = (l: { accountCode: string }) => {
        const acc = byCode.get(l.accountCode);
        return acc ? { type: acc.type, role: acc.role } : undefined;
      };
      accountLookupByAdmin.set(adminId, fn);
    }
    return fn;
  };

  for (const draft of drafts) {
    if (deps.baseCurrencyByAdmin.get(draft.adminId) !== 'EUR') continue;
    const adminVat = deps.adminVatByAdmin.get(draft.adminId);
    if (!adminVat) continue;
    const scheme = vatSchemeOn(adminVat.vatSchemes ?? [], draft.entryDate, adminVat.vatFiling);
    if (scheme !== 'kor') continue;
    const { saleAmount } = korDraftSaleStats(draft.lines, accountOfFor(draft.adminId));
    if (saleAmount <= 0) continue;

    const year = Number(draft.entryDate.slice(0, 4));
    const key = `${draft.adminId}\0${year}`;
    const bucket = candidatesByAdminYear.get(key) ?? {
      adminId: draft.adminId,
      year,
      draftIds: new Set<string>(),
    };
    bucket.draftIds.add(draft.id);
    candidatesByAdminYear.set(key, bucket);
  }

  if (candidatesByAdminYear.size === 0) return undefined;

  const neededAdminIds = [...new Set([...candidatesByAdminYear.values()].map((b) => b.adminId))];
  const years = [...candidatesByAdminYear.values()].map((b) => b.year);
  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  const from = `${String(minYear).padStart(4, '0')}-01-01`;
  const to = `${String(maxYear).padStart(4, '0')}-12-31`;

  const [postedLines, pendingSales] = await Promise.all([
    loadEnrichedRevenueLines(db, neededAdminIds, from, to),
    db
      .select({
        id: financeProposals.id,
        adminId: financeProposals.adminId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
        createdAt: financeProposals.createdAt,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.adminId, neededAdminIds),
          eq(financeProposals.status, 'draft'),
          gte(financeProposals.entryDate, from),
          lte(financeProposals.entryDate, to),
        ),
      )
      .orderBy(asc(financeProposals.entryDate), asc(financeProposals.createdAt), asc(financeProposals.id)),
  ]);

  const postedByAdminYear = new Map<string, typeof postedLines>();
  for (const line of postedLines) {
    const key = `${line.adminId}\0${line.entryDate.slice(0, 4)}`;
    const list = postedByAdminYear.get(key);
    if (list) list.push(line);
    else postedByAdminYear.set(key, [line]);
  }

  const pendingByAdminYear = new Map<string, typeof pendingSales>();
  for (const p of pendingSales) {
    const key = `${p.adminId}\0${p.entryDate.slice(0, 4)}`;
    if (!candidatesByAdminYear.has(key)) continue;
    const list = pendingByAdminYear.get(key);
    if (list) list.push(p);
    else pendingByAdminYear.set(key, [p]);
  }

  const turnoverBeforeByDraft = new Map<string, number>();

  for (const [key, bucket] of candidatesByAdminYear) {
    const adminVat = deps.adminVatByAdmin.get(bucket.adminId);
    if (!adminVat) continue;
    const schemes = adminVat.vatSchemes ?? [];
    const posted = computeKorTurnover({
      year: bucket.year,
      today: `${String(bucket.year).padStart(4, '0')}-12-31`,
      startDate: adminVat.startDate ?? `${String(bucket.year).padStart(4, '0')}-01-01`,
      schemes,
      vatFiling: adminVat.vatFiling,
      thisYearLines: postedByAdminYear.get(key) ?? [],
      previousYearLines: [],
    }).thisYear;

    let running = posted;
    const accountOf = accountOfFor(bucket.adminId);
    const orderedPending = pendingByAdminYear.get(key) ?? [];
    const seen = new Set<string>();
    for (const p of orderedPending) {
      const scheme = vatSchemeOn(schemes, p.entryDate, adminVat.vatFiling);
      if (scheme !== 'kor') continue;
      const { saleAmount } = korDraftSaleStats(p.lines, accountOf);
      if (saleAmount <= 0) continue;
      if (bucket.draftIds.has(p.id)) {
        turnoverBeforeByDraft.set(p.id, running);
        seen.add(p.id);
      }
      running = addMinor(running, saleAmount);
    }
    // Any draft evaluated in memory before persistence still gets the current running total.
    for (const id of bucket.draftIds) {
      if (!seen.has(id)) turnoverBeforeByDraft.set(id, running);
    }
  }

  return { turnoverBeforeByDraft };
}
