/**
 * The national KOR (€20,000) in live `look`, batched per read: one running total in date order over the year's booked
 * sales and every pending draft, counted the way the thresholds report counts them (`korCountedTimeline`), gives the
 * crossing sale and each KOR-day sales draft's `kor_threshold_crossed` reason; a sales draft without VAT after KOR
 * ended gets `kor_ended_no_vat`. Extra queries run only when a draft in the read is a KOR-day sale.
 */
import type {
  FinanceDate,
  KorEndedNoVatReason,
  KorThresholdCrossedReason,
  VatSchemePeriod,
} from '@whombat/core';
import {
  classifyKorDrafts,
  classifyKorEndedNoVat,
  findThresholdCrossing,
  type KorDraftCandidate,
  korCountedTimeline,
  korDraftSaleStats,
  korEndedBefore,
  korReasonBlocksBook,
  NL_KOR_TURNOVER_LIMIT_CENTS,
  settingOn,
  type ThresholdTimelineItem,
  type VatAccountFacts,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lte, or } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeAdministrations, financeProposals } from '../../db/schema/index';
import { loadSettingChanges } from '../dated-settings';
import { loadEnrichedRevenueLines } from '../reports/revenue-lines';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AnswerChartAccount } from './answers';
import type { LookAdminVatFacts, LookDraft } from './look-types';

type Reader = Db | Tx;

export type KorLookReason = KorThresholdCrossedReason | KorEndedNoVatReason;

export interface KorLookSnapshot {
  /** The KOR reason of each draft in the read that has one. */
  reasonByDraft: ReadonlyMap<string, KorLookReason>;
}

type AccountOf = (l: { accountCode: string }) => VatAccountFacts | undefined;

function accountLookup(list: readonly Pick<AnswerChartAccount, 'code' | 'type' | 'role'>[]): AccountOf {
  const byCode = new Map(list.map((a) => [a.code, a]));
  return (l) => {
    const acc = byCode.get(l.accountCode);
    return acc ? { type: acc.type, role: acc.role } : undefined;
  };
}

const dayFacts = (schemes: readonly VatSchemePeriod[], day: FinanceDate, facts: LookAdminVatFacts) => {
  const schemeOnDay = vatSchemeOn(schemes, day, facts.vatFiling);
  return { day, schemeOnDay, korEndedOn: korEndedBefore(schemes, day, schemeOnDay) };
};

/** Loads the KOR reasons of `drafts`; `undefined` when none of them is a sales draft on or after a KOR day. */
export async function loadKorLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  deps: {
    baseCurrencyByAdmin: ReadonlyMap<string, string>;
    adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>;
    accountsByAdmin: ReadonlyMap<string, readonly Pick<AnswerChartAccount, 'code' | 'type' | 'role'>[]>;
  },
): Promise<KorLookSnapshot | undefined> {
  const reasonByDraft = new Map<string, KorLookReason>();
  const buckets = new Map<string, { adminId: string; year: number }>();

  for (const draft of drafts) {
    if (deps.baseCurrencyByAdmin.get(draft.adminId) !== 'EUR') continue;
    const facts = deps.adminVatByAdmin.get(draft.adminId);
    if (!facts) continue;
    const schemes = facts.vatSchemes ?? [];
    const day = dayFacts(schemes, draft.entryDate, facts);
    if (day.schemeOnDay !== 'kor' && day.korEndedOn === null) continue;
    const stats = korDraftSaleStats(
      draft.lines,
      accountLookup(deps.accountsByAdmin.get(draft.adminId) ?? []),
      day,
    );
    if (day.schemeOnDay === 'kor') {
      if (stats.saleAmount > 0) {
        const year = Number(draft.entryDate.slice(0, 4));
        buckets.set(`${draft.adminId}\0${year}`, { adminId: draft.adminId, year });
      }
      continue;
    }
    const ended = classifyKorEndedNoVat({
      isSale: draft.kind === 'sales',
      korEndedOn: day.korEndedOn,
      noVatRevenue: stats.noVatRevenue,
      taxed: stats.taxed,
    });
    if (ended) reasonByDraft.set(draft.id, ended);
  }

  if (buckets.size > 0)
    await classifyCrossings(db, burrowId, drafts, buckets, deps.adminVatByAdmin, reasonByDraft);
  return reasonByDraft.size > 0 || buckets.size > 0 ? { reasonByDraft } : undefined;
}

/** One running total per business and year over booked sales and every pending draft (by date, then creation). */
async function classifyCrossings(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  buckets: ReadonlyMap<string, { adminId: string; year: number }>,
  adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>,
  out: Map<string, KorLookReason>,
): Promise<void> {
  const inRead = new Set(drafts.map((d) => d.id));
  for (const t of await loadKorTimelines(db, burrowId, drafts, buckets, adminVatByAdmin)) {
    for (const [id, reason] of classifyKorDrafts(t)) if (inRead.has(id)) out.set(id, reason);
  }
}

/** The KOR crossing of a business's year as it stands now, over booked sales and pending drafts (null when none). */
export async function korCrossingNow(
  db: Reader,
  burrowId: string,
  adminId: string,
  year: number,
  facts: LookAdminVatFacts,
): Promise<{ entryDate: FinanceDate; posted: boolean } | null> {
  const [t] = await loadKorTimelines(
    db,
    burrowId,
    [],
    new Map([[adminId, { adminId, year }]]),
    new Map([[adminId, facts]]),
  );
  if (!t) return null;
  const crossing = findThresholdCrossing([...t.posted, ...t.drafts], NL_KOR_TURNOVER_LIMIT_CENTS);
  return crossing ? { entryDate: crossing.item.entryDate, posted: crossing.item.posted } : null;
}

/** The booked sales and pending drafts counted for KOR in each business's year. */
async function loadKorTimelines(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  buckets: ReadonlyMap<string, { adminId: string; year: number }>,
  adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>,
): Promise<{ posted: ThresholdTimelineItem[]; drafts: KorDraftCandidate[] }[]> {
  const adminIds = [...new Set([...buckets.values()].map((b) => b.adminId))];
  const years = [...buckets.values()].map((b) => b.year);
  const from = `${String(Math.min(...years) - 1).padStart(4, '0')}-01-01`;
  const to = `${String(Math.max(...years)).padStart(4, '0')}-12-31`;

  const [postedLines, pending, accounts, admins, changesByAdmin] = await Promise.all([
    loadEnrichedRevenueLines(db, adminIds, from, to),
    db
      .select({
        id: financeProposals.id,
        adminId: financeProposals.adminId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.adminId, adminIds),
          eq(financeProposals.status, 'draft'),
          gte(financeProposals.entryDate, `${String(Math.min(...years)).padStart(4, '0')}-01-01`),
          lte(financeProposals.entryDate, to),
        ),
      )
      .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id)),
    // The revenue and VAT accounts of every pending draft counted, not only the accounts of the drafts in this read.
    db
      .select({
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(
        and(
          inArray(financeAccounts.adminId, adminIds),
          or(eq(financeAccounts.type, 'revenue'), inArray(financeAccounts.role, ['vat_payable', 'bank'])),
        ),
      ),
    db
      .select({
        id: financeAdministrations.id,
        startDate: financeAdministrations.startDate,
        distanceSalesForeignVat: financeAdministrations.distanceSalesForeignVat,
        distanceSalesOptedForeign: financeAdministrations.distanceSalesOptedForeign,
      })
      .from(financeAdministrations)
      .where(inArray(financeAdministrations.id, adminIds)),
    loadSettingChanges(db, adminIds),
  ]);

  const accountsByAdmin = new Map<string, (typeof accounts)[number][]>();
  for (const a of accounts) {
    const list = accountsByAdmin.get(a.adminId) ?? [];
    list.push(a);
    accountsByAdmin.set(a.adminId, list);
  }
  const adminById = new Map(admins.map((a) => [a.id, a]));
  const inRead = new Map(drafts.map((d) => [d.id, d]));
  const out: { posted: ThresholdTimelineItem[]; drafts: KorDraftCandidate[] }[] = [];

  for (const { adminId, year } of buckets.values()) {
    const facts = adminVatByAdmin.get(adminId);
    const admin = adminById.get(adminId);
    if (!facts || !admin) continue;
    const schemes = facts.vatSchemes ?? [];
    const changes = changesByAdmin.get(adminId) ?? [];
    const prefix = `${String(year).padStart(4, '0')}-`;
    const prevPrefix = `${String(year - 1).padStart(4, '0')}-`;
    const mine = postedLines.filter((l) => l.adminId === adminId);
    const posted = korCountedTimeline({
      year,
      startDate: admin.startDate,
      schemes,
      vatFiling: facts.vatFiling,
      chosenAbroadOn: (day) =>
        Boolean(settingOn(changes, 'distanceSalesForeignVat', day, admin.distanceSalesForeignVat ?? false)) ||
        Boolean(
          settingOn(changes, 'distanceSalesOptedForeign', day, admin.distanceSalesOptedForeign ?? false),
        ),
      thisYearLines: mine.filter((l) => l.entryDate.startsWith(prefix)),
      previousYearLines: mine.filter((l) => l.entryDate.startsWith(prevPrefix)),
    });

    const accountOf = accountLookup(accountsByAdmin.get(adminId) ?? []);
    const candidates: KorDraftCandidate[] = [];
    const seen = new Set<string>();
    const add = (id: string, entryDate: FinanceDate, lines: LookDraft['lines']) => {
      if (seen.has(id) || !entryDate.startsWith(prefix)) return;
      seen.add(id);
      const day = dayFacts(schemes, entryDate, facts);
      const stats = korDraftSaleStats(lines, accountOf, day);
      if (stats.saleAmount === 0) return;
      candidates.push({
        id,
        posted: false,
        entryNumber: null,
        entryDate,
        seq: candidates.length,
        amount: stats.saleAmount,
        taxed: stats.taxed,
        onKorDay: day.schemeOnDay === 'kor',
      });
    };
    // A draft in this read counts as it is now (it may be newer than the stored row).
    for (const p of pending) {
      if (p.adminId !== adminId) continue;
      const current = inRead.get(p.id);
      add(p.id, current?.entryDate ?? p.entryDate, current?.lines ?? p.lines);
    }
    for (const d of drafts) if (d.adminId === adminId) add(d.id, d.entryDate, d.lines);
    out.push({ posted, drafts: candidates });
  }
  return out;
}

/**
 * The KOR reasons that hold one draft from *Book* as well as from *Book all* (a sale without VAT from the crossing on,
 * or after KOR ended), checked inside the approval's write lock. Empty for a draft that isn't such a sale.
 */
export async function korReasonsHoldingBook(
  tx: Tx,
  row: LookDraft,
  admin: { id: string; startDate: string; baseCurrency: string; vatFiling: string | null },
): Promise<KorLookReason[]> {
  if (admin.baseCurrency !== 'EUR') return [];
  const codes = [...new Set(row.lines.map((l) => l.accountCode))];
  const [schemes, accounts] = await Promise.all([
    loadAdminVatSchemes(tx, admin),
    codes.length === 0
      ? []
      : tx
          .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
          .from(financeAccounts)
          .where(and(eq(financeAccounts.adminId, admin.id), inArray(financeAccounts.code, codes))),
  ]);
  const facts: LookAdminVatFacts = {
    formKind: null,
    vatFiling: (admin.vatFiling as LookAdminVatFacts['vatFiling']) ?? null,
    vatCashScheme: false,
    vatSchemes: schemes,
    startDate: admin.startDate,
  };
  const snapshot = await loadKorLookSnapshot(tx, row.burrowId, [row], {
    baseCurrencyByAdmin: new Map([[admin.id, admin.baseCurrency]]),
    adminVatByAdmin: new Map([[admin.id, facts]]),
    accountsByAdmin: new Map([[admin.id, accounts]]),
  });
  const reason = snapshot?.reasonByDraft.get(row.id);
  return reason && korReasonBlocksBook(reason) ? [reason] : [];
}
