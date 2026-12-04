/**
 * The national KOR (€20,000) in live `look`, batched per read, counted the way the thresholds report counts them
 * (`korCountedTimeline`):
 * - the forecast: one running total in date order over the year's booked sales and every pending sales draft gives the
 *   crossing sale and each KOR-day draft's `kor_threshold_crossed` reason, shown as a note;
 * - approval's basis: booked sales plus only the draft being booked, placed by the €10,000 rule with that draft alone,
 *   so another pending draft never moves a sale abroad or makes room. A sale this basis holds from the crossing on is a
 *   refusal, in `look` as at *Book*, *Book all* and the assistant's card;
 * - a draft of any kind that credits a sales account without VAT on a standard day after KOR ended gets
 *   `kor_ended_no_vat`, a refusal.
 * Pending credit notes and reversals never make room under the limit, and a draft whose document is a known duplicate
 * isn't counted. Extra queries run only when a draft in the read is a sale on a KOR day or after KOR ended.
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
  /** The drafts approval refuses for that reason (approval's basis), a refusal in `look` too. */
  refuses: ReadonlySet<string>;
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
            revenueKind: financeAccounts.revenueKind,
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
  return {
    day,
    schemeOnDay,
    korEndedOn: korEndedBefore(schemes, day, schemeOnDay, facts.korEndedOn ?? null),
  };
};

/**
 * Loads the KOR reasons of `drafts`; `undefined` when none of them is a sale on a KOR day or after KOR ended. For
 * `approval` (the draft about to be booked) no other pending draft is read: the forecast is approval's basis.
 */
export async function loadKorLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  deps: {
    baseCurrencyByAdmin: ReadonlyMap<string, string>;
    adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>;
  },
  options: { approval?: boolean } = {},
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
  const refuses = new Set<string>();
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
    // Whatever its kind: a cash sale booked as a memorial or a receipt booked straight to revenue is a sale too.
    const ended = classifyKorEndedNoVat({
      isSale: draft.kind !== 'opening',
      korEndedOn: day.korEndedOn,
      noVatRevenue: stats.noVatRevenue,
    });
    if (ended) {
      reasonByDraft.set(draft.id, ended);
      refuses.add(draft.id);
    }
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
      {
        onlyRead: options.approval === true,
      },
    );
    for (const t of timelines) {
      const forecast = classifyKorDrafts(t);
      for (const id of inRead) {
        const alone = t.alone.get(id);
        const own = alone
          ? classifyKorDrafts({ posted: alone.posted, drafts: [alone.draft] }).get(id)
          : undefined;
        if (own && korReasonBlocksBook(own)) {
          reasonByDraft.set(id, own);
          refuses.add(id);
          continue;
        }
        const shown = forecast.get(id);
        if (shown) reasonByDraft.set(id, shown);
      }
    }
  }
  return { reasonByDraft, refuses };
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
    { onlyRead: false },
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
 * The pending drafts of these businesses from `from` to `to` (and the drafts in the read; only those with `onlyRead`),
 * with their customer, in the order they were made, marking a draft whose document is a known duplicate or no live
 * document.
 */
async function loadPendingDrafts(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  readIds: readonly string[],
  range: { from: FinanceDate; to: FinanceDate; onlyRead: boolean },
): Promise<PendingDraft[]> {
  const inRead = readIds.length > 0 ? inArray(financeProposals.id, [...readIds]) : sql`false`;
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
        range.onlyRead
          ? inRead
          : or(
              and(gte(financeProposals.entryDate, range.from), lte(financeProposals.entryDate, range.to)),
              inRead,
            ),
      ),
    )
    .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id));
  // The customer as a booked entry finds it: a line's own first, then the draft's, then its document's.
  const partyOf = (r: (typeof rows)[number]) =>
    r.lines.find((l) => l.counterpartyId)?.counterpartyId ??
    r.counterpartyId ??
    r.dossierCounterpartyId ??
    null;
  const cpIds = [...new Set(rows.flatMap((r) => partyOf(r) ?? []))];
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
    const cp = cpById.get(partyOf(r) ?? '');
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

/** One business's year: the forecast over booked sales and pending drafts, and each draft of the read alone. */
interface KorYear {
  posted: ThresholdTimelineItem[];
  drafts: KorDraftCandidate[];
  /** Each sales draft of the read over booked sales alone, placed with only its own lines (approval's basis). */
  alone: Map<string, { posted: ThresholdTimelineItem[]; draft: KorDraftCandidate }>;
}

/** The booked sales and pending sales drafts counted for KOR in each business's year. */
async function loadKorTimelines(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  buckets: ReadonlyMap<string, { adminId: string; year: number }>,
  adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>,
  accountsByAdmin: ReadonlyMap<string, AccountOf>,
  options: { onlyRead: boolean },
): Promise<KorYear[]> {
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
      { from: `${yearStr(Math.min(...years))}-01-01`, to, onlyRead: options.onlyRead },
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
  const out: KorYear[] = [];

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

    const timeline = (extraLines: RevenueThresholdLine[]) =>
      korCountedTimeline({
        year,
        startDate: admin.startDate,
        schemes,
        vatFiling: facts.vatFiling,
        korEndedOn: facts.korEndedOn ?? null,
        chosenAbroadOn: (day) =>
          Boolean(
            settingOn(changes, 'distanceSalesForeignVat', day, admin.distanceSalesForeignVat ?? false),
          ) ||
          Boolean(
            settingOn(changes, 'distanceSalesOptedForeign', day, admin.distanceSalesOptedForeign ?? false),
          ),
        thisYearLines: mine.filter((l) => l.entryDate.startsWith(prefix)),
        previousYearLines: mine.filter((l) => l.entryDate.startsWith(`${yearStr(year - 1)}-`)),
        twoYearsAgoLines: mine.filter((l) => l.entryDate.startsWith(`${yearStr(year - 2)}-`)),
        extraLines,
      });
    const candidateOf = (
      d: PendingDraft & { seq: number },
      isAbroad: (line: RevenueThresholdLine) => boolean,
    ): KorDraftCandidate | null => {
      const day = dayFacts(schemes, d.entryDate, facts);
      const stats = korDraftSaleStats(d.lines, accountOf, day, (l) => isAbroad(asThresholdLine(d, l)));
      if (stats.saleAmount <= 0) return null;
      return {
        id: d.id,
        posted: false,
        entryNumber: null,
        entryDate: d.entryDate,
        seq: d.seq,
        amount: stats.saleAmount,
        taxed: stats.taxed,
        onKorDay: day.schemeOnDay === 'kor',
      };
    };

    const forecast = timeline(draftLines);
    const candidates = current.flatMap((d) => candidateOf(d, forecast.isAbroad) ?? []);
    const alone: KorYear['alone'] = new Map();
    for (const d of current) {
      if (!inRead.has(d.id)) continue;
      const own = timeline(draftLines.filter((l) => l.entryId === d.id));
      const draft = candidateOf(d, own.isAbroad);
      if (draft) alone.set(d.id, { posted: own.posted, draft });
    }
    out.push({ posted: forecast.posted, drafts: candidates, alone });
  }
  return out;
}

/**
 * The KOR reasons that hold one draft from *Book* as well as from *Book all* (a sale with a line without its VAT
 * treatment from the crossing on, or after KOR ended), checked inside the approval's write lock, or the assistant's
 * snapshot, on approval's basis: booked sales plus this draft, never another pending draft. Empty for a draft that
 * isn't such a sale.
 */
export async function korReasonsHoldingBook(
  db: Reader,
  row: LookDraft,
  admin: {
    id: string;
    startDate: string;
    baseCurrency: string;
    vatFiling: string | null;
    korEndedOn: string | null;
  },
): Promise<KorLookReason[]> {
  if (admin.baseCurrency !== 'EUR') return [];
  const schemes = await loadAdminVatSchemes(db, admin);
  const facts: LookAdminVatFacts = {
    formKind: null,
    vatFiling: (admin.vatFiling as LookAdminVatFacts['vatFiling']) ?? null,
    vatCashScheme: false,
    vatSchemes: schemes,
    startDate: admin.startDate,
    korEndedOn: admin.korEndedOn,
  };
  const snapshot = await loadKorLookSnapshot(
    db,
    row.burrowId,
    [row],
    {
      baseCurrencyByAdmin: new Map([[admin.id, admin.baseCurrency]]),
      adminVatByAdmin: new Map([[admin.id, facts]]),
    },
    { approval: true },
  );
  const reason = snapshot?.reasonByDraft.get(row.id);
  return reason && snapshot?.refuses.has(row.id) ? [reason] : [];
}
