/**
 * The national KOR (€20,000) in live `look`, batched per read, counted the way the thresholds report counts them
 * (`korCountedTimeline`):
 * - the forecast: one running total in date order over the year's booked sales and every pending sales draft gives the
 *   crossing sale and each KOR-day draft's `kor_threshold_crossed` reason, shown as a note;
 * - a sale held from the crossing on by either of two counts is a refusal, in `look` as at *Book*, *Book all* and the
 *   assistant's card: booked sales plus only this draft, placed by the €10,000 rule with that draft alone (so another
 *   pending draft never moves it abroad or makes room), or booked sales plus the pending drafts dated before it (so a
 *   pending crossing sale before it holds it too);
 * - a draft of any kind that credits a sales account without VAT on a standard day after KOR ended gets
 *   `kor_ended_no_vat`, a refusal, unless the €10,000 places that sale in the customer's country (booked sales plus
 *   this draft).
 * Each revenue line has its own customer: the line's, then the draft's, as the reports read a booked entry. Pending
 * credit notes and reversals never make room under the limit, and a draft whose document is a known duplicate isn't
 * counted. Extra queries run only when a draft in the read is a sale on a KOR day, or a goods or digital sale without
 * VAT after KOR ended.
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
  settlesVat,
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

/**
 * The revenue, VAT and bank accounts of each business, with what each revenue account tells (one query): the VAT
 * accounts tell a VAT settlement, which is no sale.
 */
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
              or(
                eq(financeAccounts.type, 'revenue'),
                inArray(financeAccounts.role, [
                  'vat_payable',
                  'vat_receivable',
                  'vat_reverse_charge',
                  'bank',
                ]),
              ),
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

/** Whether a draft sells goods or digital services without VAT, which the €10,000 may place in the customer's country. */
const mayBeDistanceSale = (lines: LookDraft['lines'], accountOf: AccountOf) =>
  lines.some((l) => {
    const account = accountOf(l);
    const supply = account?.type === 'revenue' ? account.kind.supply : null;
    return l.vatCode === 'none' && l.credit > l.debit && (supply === 'goods' || supply === 'digital');
  });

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
  const refuses = new Set<string>();
  const hold = (id: string, reason: KorLookReason) => {
    reasonByDraft.set(id, reason);
    refuses.add(id);
  };
  const buckets = new Map<string, { adminId: string; year: number }>();
  const countYearOf = (draft: LookDraft) => {
    const year = Number(draft.entryDate.slice(0, 4));
    buckets.set(`${draft.adminId}\0${year}`, { adminId: draft.adminId, year });
  };
  // A sale after KOR ended that the €10,000 may place in the customer's country is decided once it is placed.
  const endedToPlace = new Map<string, Parameters<typeof classifyKorEndedNoVat>[0]>();
  for (const { draft, day } of relevant) {
    const accountOf = accountsByAdmin.get(draft.adminId) ?? (() => undefined);
    // The VAT return's settlement (or one by hand) moves VAT, whatever account its rounding is on: no sale.
    if (settlesVat(draft.lines, accountOf)) continue;
    const stats = korDraftSaleStats(draft.lines, accountOf, day);
    if (day.schemeOnDay === 'kor') {
      if (stats.saleAmount > 0) countYearOf(draft);
      continue;
    }
    // Whatever its kind: a cash sale booked as a memorial or a receipt booked straight to revenue is a sale too.
    const input = {
      isSale: draft.kind !== 'opening',
      korEndedOn: day.korEndedOn,
      noVatRevenue: stats.noVatRevenue,
    };
    const ended = classifyKorEndedNoVat(input);
    if (!ended) continue;
    if (mayBeDistanceSale(draft.lines, accountOf)) {
      countYearOf(draft);
      endedToPlace.set(draft.id, input);
    } else hold(draft.id, ended);
  }
  if (buckets.size === 0) return { reasonByDraft, refuses };

  const timelines = await loadKorTimelines(
    db,
    burrowId,
    drafts,
    buckets,
    deps.adminVatByAdmin,
    accountsByAdmin,
  );
  const placedNoVat = new Map<string, number>();
  for (const t of timelines) {
    for (const [id, own] of t.read) {
      if (endedToPlace.has(id)) {
        placedNoVat.set(id, own.noVatRevenue);
        continue;
      }
      const blocking = [own.alone, own.before].find((r) => r !== undefined && korReasonBlocksBook(r));
      if (blocking) hold(id, blocking);
      else {
        const shown = t.forecast.get(id);
        if (shown) reasonByDraft.set(id, shown);
      }
    }
  }
  for (const [id, input] of endedToPlace) {
    const ended = classifyKorEndedNoVat({
      ...input,
      noVatRevenue: placedNoVat.get(id) ?? input.noVatRevenue,
    });
    if (ended) hold(id, ended);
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
  );
  if (!t) return null;
  const crossing = findThresholdCrossing([...t.posted, ...t.drafts], NL_KOR_TURNOVER_LIMIT_CENTS);
  return crossing ? { entryDate: crossing.item.entryDate, posted: crossing.item.posted } : null;
}

/** A pending draft as the running total reads it: its day, lines, customer and document. */
interface PendingDraft {
  id: string;
  adminId: string;
  entryDate: FinanceDate;
  lines: LookDraft['lines'];
  counterpartyId: string | null;
  dossierCounterpartyId: string | null;
  /** A sales document's buyer, which says who it was sold to. */
  buyer: { vatId?: string | null; address?: { country?: string | null } | null } | null;
  /** Its document is a known duplicate or no live document: it isn't counted. */
  excluded: boolean;
}

type CustomerOf = (
  draft: PendingDraft,
  line: LookDraft['lines'][number],
) => { country: string | null; vatId: string | null };

/**
 * The pending drafts of these businesses from `from` to `to` and the drafts in the read, in the order they were made,
 * marking a draft whose document is a known duplicate or no live document, and the customer of each revenue line.
 */
async function loadPendingDrafts(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  read: readonly LookDraft[],
  range: { from: FinanceDate; to: FinanceDate },
): Promise<{ pending: PendingDraft[]; customerOf: CustomerOf }> {
  const inRead =
    read.length > 0
      ? inArray(
          financeProposals.id,
          read.map((d) => d.id),
        )
      : sql`false`;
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
      buyer: sql<
        PendingDraft['buyer']
      >`case when ${financeDossiers.kind} in ('sales_invoice', 'sales_credit_note') then ${financeDossiers.fields}->'buyer' end`,
    })
    .from(financeProposals)
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        inArray(financeProposals.adminId, [...adminIds]),
        eq(financeProposals.status, 'draft'),
        or(
          and(gte(financeProposals.entryDate, range.from), lte(financeProposals.entryDate, range.to)),
          inRead,
        ),
      ),
    )
    .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id));
  const cpIds = new Set<string>();
  for (const d of [...rows, ...read]) {
    for (const id of [d.counterpartyId, ...d.lines.map((l) => l.counterpartyId)]) if (id) cpIds.add(id);
  }
  for (const r of rows) if (r.dossierCounterpartyId) cpIds.add(r.dossierCounterpartyId);
  const cps =
    cpIds.size === 0
      ? []
      : await db
          .select({
            id: financeCounterparties.id,
            vatId: financeCounterparties.vatId,
            country: financeCounterparties.country,
          })
          .from(financeCounterparties)
          .where(inArray(financeCounterparties.id, [...cpIds]));
  const cpById = new Map(cps.map((c) => [c.id, c]));
  const country = (raw: string | null | undefined) => {
    const code = raw?.trim().toUpperCase() ?? '';
    if (code === 'EL') return 'GR';
    return /^[A-Z]{2}$/.test(code) ? code : null;
  };
  // The customer as a booked entry's line finds it: its own, then the draft's (a line's, then its own), then its
  // document's; a sales document's buyer says who it was sold to.
  const customerOf: CustomerOf = (d, line) => {
    const partyId =
      line.counterpartyId ??
      d.lines.find((l) => l.counterpartyId)?.counterpartyId ??
      d.counterpartyId ??
      d.dossierCounterpartyId;
    const cp = partyId ? cpById.get(partyId) : undefined;
    const vatId = normalizeEuVatId(d.buyer?.vatId) ? (d.buyer?.vatId ?? null) : (cp?.vatId ?? null);
    const fromId = vatIdCountry(vatId);
    return {
      country:
        country(d.buyer?.address?.country) ??
        country(cp?.country) ??
        (fromId === 'NL' || isEuCountry(fromId) ? fromId : null),
      vatId,
    };
  };
  return { pending: rows.map((r) => ({ ...r, buyer: r.buyer ?? null })), customerOf };
}

/** What one draft of the read counts on its own: approval's two counts and its sales without VAT. */
interface KorReadDraft {
  /** Its reason over booked sales and only this draft, placed with it alone. */
  alone?: KorThresholdCrossedReason | undefined;
  /** Its reason over booked sales and the pending drafts dated before it. */
  before?: KorThresholdCrossedReason | undefined;
  /** Its sales revenue without VAT, placed with it alone. */
  noVatRevenue: number;
}

/** One business's year: the forecast over booked sales and pending drafts, and each draft of the read on its own. */
interface KorYear {
  posted: ThresholdTimelineItem[];
  drafts: KorDraftCandidate[];
  /** The forecast's reason of each draft. */
  forecast: Map<string, KorThresholdCrossedReason>;
  read: Map<string, KorReadDraft>;
}

/** The booked sales and pending sales drafts counted for KOR in each business's year. */
async function loadKorTimelines(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  buckets: ReadonlyMap<string, { adminId: string; year: number }>,
  adminVatByAdmin: ReadonlyMap<string, LookAdminVatFacts>,
  accountsByAdmin: ReadonlyMap<string, AccountOf>,
): Promise<KorYear[]> {
  const adminIds = [...new Set([...buckets.values()].map((b) => b.adminId))];
  const years = [...buckets.values()].map((b) => b.year);
  // Two years back: each year's placement of goods sent abroad reads the year before it.
  const from = `${yearStr(Math.min(...years) - 2)}-01-01`;
  const to = `${yearStr(Math.max(...years))}-12-31`;

  const [postedLines, { pending, customerOf }, admins, changesByAdmin] = await Promise.all([
    loadEnrichedRevenueLines(db, adminIds, from, to),
    loadPendingDrafts(db, burrowId, adminIds, drafts, { from: `${yearStr(Math.min(...years))}-01-01`, to }),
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
    type Current = PendingDraft & { seq: number };
    const current: Current[] = [];
    const stored = new Set(pending.map((p) => p.id));
    const unstored: PendingDraft[] = drafts
      .filter((d) => d.adminId === adminId && !stored.has(d.id))
      .map((d) => ({ ...d, dossierCounterpartyId: null, buyer: null, excluded: false }));
    for (const p of [...pending, ...unstored]) {
      if (p.adminId !== adminId || p.excluded) continue;
      const now = inRead.get(p.id);
      const entryDate = now?.entryDate ?? p.entryDate;
      const lines = now?.lines ?? p.lines;
      if (!entryDate.startsWith(prefix) || settlesVat(lines, accountOf)) continue;
      const revenue = sumMinor(
        lines.filter((l) => accountOf(l)?.type === 'revenue').map((l) => l.credit - l.debit),
      );
      if (revenue <= 0) continue;
      const counterpartyId = now ? now.counterpartyId : p.counterpartyId;
      current.push({ ...p, entryDate, lines, counterpartyId, seq: current.length });
    }
    const asThresholdLine = (d: Current, l: LookDraft['lines'][number]): RevenueThresholdLine => {
      const customer = customerOf(d, l);
      return {
        entryId: d.id,
        entryNumber: DRAFT_ENTRY_NUMBER + d.seq,
        entryDate: d.entryDate,
        reversesEntryId: null,
        vatCode: (l.vatCode as VatCode | null) ?? null,
        amount: l.credit - l.debit,
        entryChargesVat: false,
        customerCountry: customer.country,
        customerVatId: customer.vatId,
        account: accountOf(l)?.kind,
      };
    };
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
    const statsOf = (d: Current, isAbroad: (line: RevenueThresholdLine) => boolean) =>
      korDraftSaleStats(d.lines, accountOf, dayFacts(schemes, d.entryDate, facts), (l) =>
        isAbroad(asThresholdLine(d, l)),
      );
    const candidateOf = (
      d: Current,
      isAbroad: (line: RevenueThresholdLine) => boolean,
    ): KorDraftCandidate | null => {
      const stats = statsOf(d, isAbroad);
      if (stats.saleAmount <= 0) return null;
      return {
        id: d.id,
        posted: false,
        entryNumber: null,
        entryDate: d.entryDate,
        seq: d.seq,
        amount: stats.saleAmount,
        taxed: stats.taxed,
        onKorDay: vatSchemeOn(schemes, d.entryDate, facts.vatFiling) === 'kor',
      };
    };
    /** `d`'s reason over booked sales and the pending drafts `others`, each placed with them. */
    const countWith = (d: Current, others: readonly Current[]) => {
      const ids = new Set([d.id, ...others.map((o) => o.id)]);
      const placed = timeline(draftLines.filter((l) => ids.has(l.entryId)));
      const candidates = [...others, d].flatMap((x) => candidateOf(x, placed.isAbroad) ?? []);
      return {
        reason: classifyKorDrafts({ posted: placed.posted, drafts: candidates }).get(d.id),
        isAbroad: placed.isAbroad,
      };
    };

    const forecast = timeline(draftLines);
    const candidates = current.flatMap((d) => candidateOf(d, forecast.isAbroad) ?? []);
    const read: KorYear['read'] = new Map();
    for (const d of current) {
      if (!inRead.has(d.id)) continue;
      const alone = countWith(d, []);
      const earlier = current.filter(
        (e) => e.entryDate < d.entryDate || (e.entryDate === d.entryDate && e.seq < d.seq),
      );
      read.set(d.id, {
        alone: alone.reason,
        before: earlier.length > 0 ? countWith(d, earlier).reason : alone.reason,
        noVatRevenue: statsOf(d, alone.isAbroad).noVatRevenue,
      });
    }
    out.push({
      posted: forecast.posted,
      drafts: candidates,
      forecast: classifyKorDrafts({ posted: forecast.posted, drafts: candidates }),
      read,
    });
  }
  return out;
}

/**
 * The KOR reasons that hold one draft from *Book* as well as from *Book all* (a sale with a line without its VAT
 * treatment from the crossing on, or after KOR ended), checked inside the approval's write lock, or the assistant's
 * snapshot, on approval's two counts: booked sales plus this draft, or plus the pending drafts dated before it. Empty
 * for a draft that isn't such a sale.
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
  const snapshot = await loadKorLookSnapshot(db, row.burrowId, [row], {
    baseCurrencyByAdmin: new Map([[admin.id, admin.baseCurrency]]),
    adminVatByAdmin: new Map([[admin.id, facts]]),
  });
  const reason = snapshot?.reasonByDraft.get(row.id);
  return reason && snapshot?.refuses.has(row.id) ? [reason] : [];
}
