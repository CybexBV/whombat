/**
 * The national KOR (€20,000) in live `look`, batched per read: one running total in date order over the year's booked
 * sales and the pending sales drafts, counted the way the thresholds report counts them (`korCountedTimeline`), gives
 * the crossing sale and each KOR-day sales draft's `kor_threshold_crossed` reason; a sales draft with a sales line
 * without its VAT treatment on a standard day after KOR ended gets `kor_ended_no_vat`. Pending credit notes and
 * reversals never make room under the limit, and a draft whose document is a known duplicate isn't counted. Drafts
 * are placed by the same €10,000 rule as booked sales. Extra queries run only when a draft in the read is a sale on a
 * KOR day or after KOR ended.
 */
import type {
  FinanceDate,
  KorEndedNoVatReason,
  KorThresholdCrossedReason,
  VatCode,
  VatSchemePeriod,
} from '@whombat/core';
import {
  classifyKorDrafts,
  classifyKorEndedNoVat,
  findThresholdCrossing,
  isEuCountry,
  type KorDraftCandidate,
  korCountedTimeline,
  korDraftSaleStats,
  korEndedBefore,
  korReasonBlocksBook,
  NL_KOR_TURNOVER_LIMIT_CENTS,
  normalizeEuVatId,
  type RevenueAccountKind,
  type RevenueThresholdLine,
  revenueAccountKind,
  settingOn,
  sumMinor,
  type ThresholdTimelineItem,
  type VatAccountFacts,
  vatIdCountry,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeCounterparties,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { loadSettingChanges } from '../dated-settings';
import { loadEnrichedRevenueLines } from '../reports/revenue-lines';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { LookAdminVatFacts, LookDraft } from './look-types';

type Reader = Db | Tx;

export type KorLookReason = KorThresholdCrossedReason | KorEndedNoVatReason;

export interface KorLookSnapshot {
  /** The KOR reason of each draft in the read that has one. */
  reasonByDraft: ReadonlyMap<string, KorLookReason>;
}

type KorAccount = VatAccountFacts & { kind: RevenueAccountKind };
type AccountOf = (l: { accountCode: string }) => KorAccount | undefined;

/** Pending drafts sort after every booked entry of their day, in the order they were made. */
const DRAFT_ENTRY_NUMBER = 1_000_000_000;

const yearStr = (y: number) => String(y).padStart(4, '0');

/** The revenue, VAT and bank accounts of each business, with what each revenue account tells (one query). */
async function loadKorAccounts(db: Reader, adminIds: readonly string[]): Promise<Map<string, AccountOf>> {
  const rows =
    adminIds.length === 0
      ? []
      : await db
          .select({
            adminId: financeAccounts.adminId,
            code: financeAccounts.code,
            name: financeAccounts.name,
            rgsCode: financeAccounts.rgsCode,
            type: financeAccounts.type,
            role: financeAccounts.role,
          })
          .from(financeAccounts)
          .where(
            and(
              inArray(financeAccounts.adminId, [...adminIds]),
              or(eq(financeAccounts.type, 'revenue'), inArray(financeAccounts.role, ['vat_payable', 'bank'])),
            ),
          );
  const byAdmin = new Map<string, Map<string, KorAccount>>();
  for (const r of rows) {
    const list = byAdmin.get(r.adminId) ?? new Map<string, KorAccount>();
    list.set(r.code, { type: r.type, role: r.role, kind: revenueAccountKind(r) });
    byAdmin.set(r.adminId, list);
  }
  return new Map(adminIds.map((id) => [id, (l) => byAdmin.get(id)?.get(l.accountCode)]));
}

const dayFacts = (schemes: readonly VatSchemePeriod[], day: FinanceDate, facts: LookAdminVatFacts) => {
  const schemeOnDay = vatSchemeOn(schemes, day, facts.vatFiling);
  return { day, schemeOnDay, korEndedOn: korEndedBefore(schemes, day, schemeOnDay) };
};

/** Loads the KOR reasons of `drafts`; `undefined` when none of them is a sale on a KOR day or after KOR ended. */
export async function loadKorLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  deps: {
    baseCurrencyByAdmin: ReadonlyMap<string, string>;
    adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>;
  },
): Promise<KorLookSnapshot | undefined> {
  const relevant: { draft: LookDraft; day: ReturnType<typeof dayFacts> }[] = [];
  for (const draft of drafts) {
    if (deps.baseCurrencyByAdmin.get(draft.adminId) !== 'EUR') continue;
    const facts = deps.adminVatByAdmin.get(draft.adminId);
    if (!facts) continue;
    const day = dayFacts(facts.vatSchemes ?? [], draft.entryDate, facts);
    if (day.schemeOnDay !== 'kor' && day.korEndedOn === null) continue;
    relevant.push({ draft, day });
  }
  if (relevant.length === 0) return undefined;

  const accountsByAdmin = await loadKorAccounts(db, [...new Set(relevant.map((r) => r.draft.adminId))]);
  const reasonByDraft = new Map<string, KorLookReason>();
  const buckets = new Map<string, { adminId: string; year: number }>();
  for (const { draft, day } of relevant) {
    const accountOf = accountsByAdmin.get(draft.adminId) ?? (() => undefined);
    const stats = korDraftSaleStats(draft.lines, accountOf, day);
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
    });
    if (ended) reasonByDraft.set(draft.id, ended);
  }

  if (buckets.size > 0) {
    const inRead = new Set(drafts.map((d) => d.id));
    const timelines = await loadKorTimelines(
      db,
      burrowId,
      drafts,
      buckets,
      deps.adminVatByAdmin,
      accountsByAdmin,
    );
    for (const t of timelines) {
      for (const [id, reason] of classifyKorDrafts(t)) if (inRead.has(id)) reasonByDraft.set(id, reason);
    }
  }
  return { reasonByDraft };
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
    await loadKorAccounts(db, [adminId]),
  );
  if (!t) return null;
  const crossing = findThresholdCrossing([...t.posted, ...t.drafts], NL_KOR_TURNOVER_LIMIT_CENTS);
  return crossing ? { entryDate: crossing.item.entryDate, posted: crossing.item.posted } : null;
}

/** A pending draft as the running total reads it: its day, lines and customer. */
interface PendingDraft {
  id: string;
  adminId: string;
  entryDate: FinanceDate;
  lines: LookDraft['lines'];
  customerCountry: string | null;
  customerVatId: string | null;
  /** Its document is a known duplicate or no live document: it isn't counted. */
  excluded: boolean;
}

/**
 * The pending drafts of these businesses from `from` to `to` (and the drafts in the read), with their customer, in the
 * order they were made, marking a draft whose document is a known duplicate or no live document.
 */
async function loadPendingDrafts(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  readIds: readonly string[],
  from: FinanceDate,
  to: FinanceDate,
): Promise<PendingDraft[]> {
  const rows = await db
    .select({
      id: financeProposals.id,
      adminId: financeProposals.adminId,
      entryDate: financeProposals.entryDate,
      lines: financeProposals.lines,
      counterpartyId: financeProposals.counterpartyId,
      dossierCounterpartyId: financeDossiers.counterpartyId,
      excluded: sql<boolean>`coalesce(${financeDossiers.duplicateOf} is not null
        or ${financeDossiers.status} in ('duplicate', 'not_invoice'), false)`,
      buyer: sql<{
        vatId?: string | null;
        address?: { country?: string | null } | null;
      } | null>`case when ${financeDossiers.kind} in ('sales_invoice', 'sales_credit_note') then ${financeDossiers.fields}->'buyer' end`,
    })
    .from(financeProposals)
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        inArray(financeProposals.adminId, [...adminIds]),
        eq(financeProposals.status, 'draft'),
        or(
          and(gte(financeProposals.entryDate, from), lte(financeProposals.entryDate, to)),
          readIds.length > 0 ? inArray(financeProposals.id, [...readIds]) : sql`false`,
        ),
      ),
    )
    .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id));
  const cpIds = [...new Set(rows.flatMap((r) => r.counterpartyId ?? r.dossierCounterpartyId ?? []))];
  const cps =
    cpIds.length === 0
      ? []
      : await db
          .select({
            id: financeCounterparties.id,
            vatId: financeCounterparties.vatId,
            country: financeCounterparties.country,
          })
          .from(financeCounterparties)
          .where(inArray(financeCounterparties.id, cpIds));
  const cpById = new Map(cps.map((c) => [c.id, c]));
  const country = (raw: string | null | undefined) => {
    const code = raw?.trim().toUpperCase() ?? '';
    if (code === 'EL') return 'GR';
    return /^[A-Z]{2}$/.test(code) ? code : null;
  };
  return rows.map((r) => {
    const cp = cpById.get(r.counterpartyId ?? r.dossierCounterpartyId ?? '');
    const vatId = normalizeEuVatId(r.buyer?.vatId) ? (r.buyer?.vatId ?? null) : (cp?.vatId ?? null);
    const fromId = vatIdCountry(vatId);
    return {
      id: r.id,
      adminId: r.adminId,
      entryDate: r.entryDate,
      lines: r.lines,
      customerCountry:
        country(r.buyer?.address?.country) ??
        country(cp?.country) ??
        (fromId === 'NL' || isEuCountry(fromId) ? fromId : null),
      customerVatId: vatId,
      excluded: r.excluded,
    };
  });
}

/** The booked sales and pending sales drafts counted for KOR in each business's year. */
async function loadKorTimelines(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  buckets: ReadonlyMap<string, { adminId: string; year: number }>,
  adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>,
  accountsByAdmin: ReadonlyMap<string, AccountOf>,
): Promise<{ posted: ThresholdTimelineItem[]; drafts: KorDraftCandidate[] }[]> {
  const adminIds = [...new Set([...buckets.values()].map((b) => b.adminId))];
  const years = [...buckets.values()].map((b) => b.year);
  // Two years back: each year's placement of goods sent abroad reads the year before it.
  const from = `${yearStr(Math.min(...years) - 2)}-01-01`;
  const to = `${yearStr(Math.max(...years))}-12-31`;

  const [postedLines, pending, admins, changesByAdmin] = await Promise.all([
    loadEnrichedRevenueLines(db, adminIds, from, to),
    loadPendingDrafts(
      db,
      burrowId,
      adminIds,
      drafts.map((d) => d.id),
      `${yearStr(Math.min(...years))}-01-01`,
      to,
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

  const adminById = new Map(admins.map((a) => [a.id, a]));
  const inRead = new Map(drafts.map((d) => [d.id, d]));
  const out: { posted: ThresholdTimelineItem[]; drafts: KorDraftCandidate[] }[] = [];

  for (const { adminId, year } of buckets.values()) {
    const facts = adminVatByAdmin.get(adminId);
    const admin = adminById.get(adminId);
    if (!facts || !admin) continue;
    const schemes = facts.vatSchemes ?? [];
    const changes = changesByAdmin.get(adminId) ?? [];
    const accountOf = accountsByAdmin.get(adminId) ?? (() => undefined);
    const prefix = `${yearStr(year)}-`;
    const mine = postedLines.filter((l) => l.adminId === adminId);

    // Each pending draft as it is now (a draft in this read may be newer than its stored row), once, in creation order.
    // Only sales count: a pending credit note or reversal never makes room under the limit before it is booked.
    const current: (PendingDraft & { seq: number })[] = [];
    const stored = new Set(pending.map((p) => p.id));
    const unstored: PendingDraft[] = drafts
      .filter((d) => d.adminId === adminId && !stored.has(d.id))
      .map((d) => ({ ...d, customerCountry: null, customerVatId: null, excluded: false }));
    for (const p of [...pending, ...unstored]) {
      if (p.adminId !== adminId || p.excluded) continue;
      const now = inRead.get(p.id);
      const entryDate = now?.entryDate ?? p.entryDate;
      const lines = now?.lines ?? p.lines;
      if (!entryDate.startsWith(prefix)) continue;
      const revenue = sumMinor(
        lines.filter((l) => accountOf(l)?.type === 'revenue').map((l) => l.credit - l.debit),
      );
      if (revenue <= 0) continue;
      current.push({ ...p, entryDate, lines, seq: current.length });
    }
    const asThresholdLine = (
      d: PendingDraft & { seq: number },
      l: LookDraft['lines'][number],
    ): RevenueThresholdLine => ({
      entryId: d.id,
      entryNumber: DRAFT_ENTRY_NUMBER + d.seq,
      entryDate: d.entryDate,
      reversesEntryId: null,
      vatCode: (l.vatCode as VatCode | null) ?? null,
      amount: l.credit - l.debit,
      entryChargesVat: false,
      customerCountry: d.customerCountry,
      customerVatId: d.customerVatId,
      account: accountOf(l)?.kind,
    });
    const draftLines = current.flatMap((d) =>
      d.lines.filter((l) => accountOf(l)?.type === 'revenue').map((l) => asThresholdLine(d, l)),
    );

    const { posted, isAbroad } = korCountedTimeline({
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
      previousYearLines: mine.filter((l) => l.entryDate.startsWith(`${yearStr(year - 1)}-`)),
      twoYearsAgoLines: mine.filter((l) => l.entryDate.startsWith(`${yearStr(year - 2)}-`)),
      extraLines: draftLines,
    });

    const candidates: KorDraftCandidate[] = [];
    for (const d of current) {
      const day = dayFacts(schemes, d.entryDate, facts);
      const stats = korDraftSaleStats(d.lines, accountOf, day, (l) => isAbroad(asThresholdLine(d, l)));
      if (stats.saleAmount <= 0) continue;
      candidates.push({
        id: d.id,
        posted: false,
        entryNumber: null,
        entryDate: d.entryDate,
        seq: d.seq,
        amount: stats.saleAmount,
        taxed: stats.taxed,
        onKorDay: day.schemeOnDay === 'kor',
      });
    }
    out.push({ posted, drafts: candidates });
  }
  return out;
}

/**
 * The KOR reasons that hold one draft from *Book* as well as from *Book all* (a sale with a line without its VAT
 * treatment from the crossing on, or after KOR ended), checked inside the approval's write lock over booked sales and
 * the pending sales (never a pending credit). Empty for a draft that isn't such a sale.
 */
export async function korReasonsHoldingBook(
  tx: Tx,
  row: LookDraft,
  admin: { id: string; startDate: string; baseCurrency: string; vatFiling: string | null },
): Promise<KorLookReason[]> {
  if (admin.baseCurrency !== 'EUR') return [];
  const schemes = await loadAdminVatSchemes(tx, admin);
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
  });
  const reason = snapshot?.reasonByDraft.get(row.id);
  return reason && korReasonBlocksBook(reason) ? [reason] : [];
}
