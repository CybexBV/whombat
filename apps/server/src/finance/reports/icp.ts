/**
 * Dutch ICP listing (`Opgaaf intracommunautaire prestaties` / `Opgaaf ICP`) and shared revenue-with-customer loader
 * used by both ICP reports and VAT turnover threshold counters (`./thresholds`).
 *
 * Official Belastingdienst rules verified on 2026-12-03:
 * - https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/opgaaf_icp
 * - https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp/tijdvak_opgaaf_icp
 * - https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp/toestemming_aanvragen_voor_jaaropgaaf_icp
 * - https://download.belastingdienst.nl/belastingdienst/docs/toelichting-digitale-opgaaf-intracomm-pres-ob1291t62fd.pdf (Juni 2026)
 */
import {
  type AccountRole,
  type FinanceDate,
  type IcpReport,
  type PeriodKey,
  type QuarterKey,
  toCsv,
  type VatCode,
  type VatFiling,
  type VatPeriod,
} from '@whombat/core';
import {
  addMinor,
  buildIcpListing,
  evaluateIcpCadence,
  type IcpSupplyLineInput,
  isEuCountry,
  minorToDecimal,
  normalizeEuVatId,
  periodKind,
  periodRange,
  previousQuartersOf,
  quarterOfPeriod,
  type RevenueThresholdLine,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { bankLedgerAccountIds, checkedRole } from '../ledger/bank-accounts';
import { inSnapshot } from '../ledger/snapshot';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { requireEuroBooks, vatReturnWhole } from './vat';

type Reader = Db | Tx;

const VAT_ACCOUNT_ROLES: ReadonlySet<string> = new Set([
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
]);

/** SQL filter excluding imported opening balances (and their reversals), identical to `reports/vat.ts`. */
export const EXCLUDE_IMPORTED_OPENINGS = sql`not (${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
  select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId}
    and brought.import_id is not null)))`;

/** One posted revenue line enriched with resolved customer VAT id, name, country and entry-level VAT status. */
export interface EnrichedRevenueLine extends RevenueThresholdLine {
  adminId: string;
  lineId: string;
  lineNo: number;
  counterpartyId: string | null;
  counterpartyName: string | null;
}

/** Derives an ISO country code from a normalized VAT id prefix (`EL` -> `GR`, `NL` -> `NL`, etc.). */
function countryFromVatId(vatId: string | null | undefined): string | null {
  const norm = normalizeEuVatId(vatId);
  if (!norm || norm.length < 2) return null;
  const prefix = norm.slice(0, 2);
  if (prefix === 'EL') return 'GR';
  if (prefix === 'XI') return 'GB';
  if (prefix === 'NL' || isEuCountry(prefix)) return prefix;
  return null;
}

function normalizeCountryCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  if (code === 'EL') return 'GR';
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/**
 * Batch-loads all posted non-opening revenue lines across `adminIds` in `[from, to]`, enriched with customer
 * counterparty id, name, VAT id and country (from line counterparty -> sibling line counterparty -> linked dossier
 * buyer) and whether the entry carries any Dutch VAT due. Shared by ICP, thresholds and Overview with zero N+1.
 */
export async function loadEnrichedRevenueLines(
  db: Reader,
  adminIds: readonly string[],
  from: FinanceDate,
  to: FinanceDate,
): Promise<EnrichedRevenueLine[]> {
  if (adminIds.length === 0) return [];
  const raw = await db
    .select({
      adminId: financeLines.adminId,
      lineId: financeLines.id,
      entryId: financeLines.entryId,
      entryDate: financeEntries.entryDate,
      entryNumber: financeEntries.number,
      reversesEntryId: financeEntries.reversesEntryId,
      lineNo: financeLines.lineNo,
      vatCode: financeLines.vatCode,
      debit: financeLines.debit,
      credit: financeLines.credit,
      counterpartyId: financeLines.counterpartyId,
      accountId: financeAccounts.id,
      accountType: financeAccounts.type,
      accountRole: financeAccounts.role,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        inArray(financeLines.adminId, [...adminIds]),
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
        EXCLUDE_IMPORTED_OPENINGS,
        or(
          eq(financeAccounts.type, 'revenue'),
          eq(financeAccounts.role, 'vat_payable'),
          sql`${financeLines.counterpartyId} is not null`,
        ),
      ),
    )
    .orderBy(financeEntries.entryDate, financeEntries.number, financeLines.lineNo);

  if (raw.length === 0) return [];
  const bank = await bankLedgerAccountIds(db, adminIds);

  // Pass 1: find which entries charge Dutch VAT and collect sibling counterpartyIds on each entry.
  const entryChargesVat = new Set<string>();
  const entryCounterparty = new Map<string, string>();
  const revenueRows: typeof raw = [];

  for (const r of raw) {
    const role = checkedRole({ id: r.accountId, role: r.accountRole as AccountRole | null }, bank);
    if (role === 'bank') continue;
    if (r.counterpartyId && !entryCounterparty.has(r.entryId)) {
      entryCounterparty.set(r.entryId, r.counterpartyId);
    }
    if (role === 'vat_payable' && r.vatCode !== 'none' && r.debit !== r.credit) {
      entryChargesVat.add(r.entryId);
      continue;
    }
    if (r.accountType === 'revenue' && !(role && VAT_ACCOUNT_ROLES.has(role))) {
      revenueRows.push(r);
    }
  }

  if (revenueRows.length === 0) return [];

  // Pass 2: resolve linked dossiers for revenue entries (and original entries for reversals) so buyer VAT id /
  // country / counterparty are found even when a revenue line left counterpartyId empty.
  const revenueEntryIds = [...new Set(revenueRows.map((r) => r.entryId))];
  const reversalOriginals = [
    ...new Set(revenueRows.flatMap((r) => (r.reversesEntryId ? [r.reversesEntryId] : []))),
  ];
  const lookupEntryIds = [...new Set([...revenueEntryIds, ...reversalOriginals])];

  const entryDocs =
    lookupEntryIds.length === 0
      ? []
      : await db
          .select({
            entryId: financeEntries.id,
            proposalCounterpartyId: financeProposals.counterpartyId,
            dossierCounterpartyId: financeDossiers.counterpartyId,
            fields: financeDossiers.fields,
          })
          .from(financeEntries)
          .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
          .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
          .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
          .where(inArray(financeEntries.id, lookupEntryIds));

  const docByEntry = new Map(entryDocs.map((d) => [d.entryId, d]));

  const allCounterpartyIds = new Set<string>();
  for (const r of revenueRows) {
    const doc =
      docByEntry.get(r.entryId) ?? (r.reversesEntryId ? docByEntry.get(r.reversesEntryId) : undefined);
    const cid =
      r.counterpartyId ??
      entryCounterparty.get(r.entryId) ??
      doc?.proposalCounterpartyId ??
      doc?.dossierCounterpartyId ??
      null;
    if (cid) allCounterpartyIds.add(cid);
  }

  const cpRows =
    allCounterpartyIds.size === 0
      ? []
      : await db
          .select({
            id: financeCounterparties.id,
            name: financeCounterparties.name,
            vatId: financeCounterparties.vatId,
            country: financeCounterparties.country,
          })
          .from(financeCounterparties)
          .where(inArray(financeCounterparties.id, [...allCounterpartyIds]));
  const cpById = new Map(cpRows.map((c) => [c.id, c]));

  return revenueRows.map((r): EnrichedRevenueLine => {
    const doc =
      docByEntry.get(r.entryId) ?? (r.reversesEntryId ? docByEntry.get(r.reversesEntryId) : undefined);
    const cid =
      r.counterpartyId ??
      entryCounterparty.get(r.entryId) ??
      doc?.proposalCounterpartyId ??
      doc?.dossierCounterpartyId ??
      null;
    const cp = cid ? cpById.get(cid) : undefined;
    const buyer = doc?.fields?.buyer;
    const vatId = cp?.vatId ?? buyer?.vatId ?? null;
    const country =
      normalizeCountryCode(cp?.country) ??
      normalizeCountryCode(buyer?.address?.country) ??
      countryFromVatId(vatId);

    return {
      adminId: r.adminId,
      lineId: r.lineId,
      entryId: r.entryId,
      entryNumber: r.entryNumber,
      entryDate: r.entryDate,
      reversesEntryId: r.reversesEntryId,
      lineNo: r.lineNo,
      vatCode: (r.vatCode as VatCode | null) ?? null,
      amount: r.credit - r.debit,
      entryChargesVat: entryChargesVat.has(r.entryId),
      counterpartyId: cid,
      counterpartyName: cp?.name ?? buyer?.name ?? null,
      customerCountry: country,
      customerVatId: vatId,
    };
  });
}

/** Reads the complete Dutch ICP listing for `admin` and `period` inside one repeatable-read snapshot. */
export async function icpReport(
  db: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
  protocolMinor?: number,
): Promise<IcpReport> {
  requireEuroBooks(admin);
  return inSnapshot(db, (tx) => readIcpReport(tx, admin, period, protocolMinor));
}

/** Reads the Dutch ICP listing inside an existing snapshot transaction. */
export async function readIcpReport(
  tx: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
  protocolMinor?: number,
): Promise<IcpReport> {
  requireEuroBooks(admin);
  const kind = periodKind(period);
  if (kind === null) throw new RangeError('not a period');
  const { from, to } = periodRange(period);
  const year = Number(period.slice(0, 4));
  const yearStart = `${String(year).padStart(4, '0')}-01-01`;
  const yearEnd = `${String(year).padStart(4, '0')}-12-31`;

  const firstTargetQuarter: QuarterKey = kind === 'year' ? `${year}-Q1` : quarterOfPeriod(period);
  const lookbackQuarters = previousQuartersOf(firstTargetQuarter);
  const lookbackFrom = periodRange(lookbackQuarters[0] as QuarterKey).from;
  const lastTargetQuarter: QuarterKey = kind === 'year' ? `${year}-Q4` : quarterOfPeriod(period);
  const targetTo = periodRange(lastTargetQuarter).to;

  const queryFrom = lookbackFrom < yearStart ? lookbackFrom : yearStart;
  const queryTo = targetTo > yearEnd ? targetTo : yearEnd;

  const [{ report: vat }, allLines, schemes] = await Promise.all([
    vatReturnWhole(tx, admin, period, protocolMinor),
    loadEnrichedRevenueLines(tx, [admin.id], queryFrom, queryTo),
    loadAdminVatSchemes(tx, admin),
  ]);

  const box3bRow = vat.rubrics.find((r) => r.rubric === '3b');
  const box3bBase = box3bRow?.base ?? 0;
  const box3bWhole = box3bRow?.baseWhole ?? 0;

  // Build period ICP lines (goods vs services), monthly EU goods across lookback + target quarters, and yearly totals.
  const periodSupplyLines: IcpSupplyLineInput[] = [];
  const goodsByMonth = new Map<PeriodKey, number>();
  let yearlyTotalTurnover = 0;
  let yearlyEuSupplies = 0;

  for (const line of allLines) {
    const inPeriod = line.entryDate >= from && line.entryDate <= to;
    const inYear = line.entryDate >= yearStart && line.entryDate <= yearEnd;

    if (line.vatCode === 'eu_goods') {
      const month = line.entryDate.slice(0, 7) as PeriodKey;
      goodsByMonth.set(month, addMinor(goodsByMonth.get(month) ?? 0, line.amount));
    }

    if (inYear && line.vatCode !== null && line.vatCode !== 'review' && line.vatCode !== 'nl_private_use') {
      yearlyTotalTurnover = addMinor(yearlyTotalTurnover, line.amount);
      if (line.vatCode === 'eu_goods' || line.vatCode === 'eu_services') {
        yearlyEuSupplies = addMinor(yearlyEuSupplies, line.amount);
      }
    }

    if (inPeriod && (line.vatCode === 'eu_goods' || line.vatCode === 'eu_services')) {
      periodSupplyLines.push({
        lineId: line.lineId,
        entryId: line.entryId,
        entryNumber: line.entryNumber,
        entryDate: line.entryDate,
        kind: line.vatCode === 'eu_goods' ? 'goods' : 'services',
        amount: line.amount,
        counterpartyId: line.counterpartyId,
        counterpartyName: line.counterpartyName,
        vatId: line.customerVatId,
      });
    }
  }

  const listing = buildIcpListing(periodSupplyLines, box3bBase, box3bWhole);
  const periodScheme = vatSchemeForRange(
    schemes,
    from,
    to,
    (admin.vatFiling as VatFiling | null) ?? null,
    admin.startDate,
  );
  const cadence = evaluateIcpCadence({
    period,
    chosenCadence: (admin.icpPeriod as VatPeriod | null) ?? null,
    vatPeriod: admin.vatPeriod,
    yearlyPermit: admin.icpYearlyPermit ?? false,
    yearlyPermitDue: admin.icpYearlyPermitDue ?? null,
    periodScheme,
    goodsByMonth,
    yearlyTotalTurnover,
    yearlyEuSupplies,
  });

  const hasSupplies =
    listing.goods.length > 0 || listing.services.length > 0 || listing.issues.length > 0 || box3bBase !== 0;

  return {
    administrationId: admin.id,
    period,
    from,
    to,
    closed: vat.closed,
    hasSupplies,
    vatFiling: (admin.vatFiling as VatFiling | null) ?? null,
    vatScheme: periodScheme,
    cadence,
    goods: listing.goods,
    services: listing.services,
    issues: listing.issues,
    box3b: listing.box3b,
    overPortalRowLimit: listing.overPortalRowLimit,
  };
}

/** Formats an `IcpReport` as CSV (English headers, plain decimal amounts, formula-neutralized via `toCsv`). */
export function formatIcpCsv(report: IcpReport, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const rows: (string | number | null)[][] = [
    [
      'section',
      'country',
      'vat id',
      'vat number',
      'counterparty',
      'amount',
      'whole euros',
      'lines',
      'entry',
      'date',
      'note',
    ],
  ];

  const cadenceNote = report.cadence.due
    ? `Cadence: ${report.cadence.effective}; due ${report.cadence.due}`
    : !report.hasSupplies
      ? `Cadence: ${report.cadence.effective}; no ICP filing needed for a period with no EU supplies`
      : `Cadence: ${report.cadence.effective}`;
  rows.push(['cadence', null, null, null, null, null, null, null, null, report.cadence.due, cadenceNote]);

  if (report.cadence.crossingQuarter) {
    for (const f of report.cadence.crossingQuarter.filings) {
      rows.push([
        'crossing quarter filing',
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        f.due,
        `${f.kind}: ${f.months.join(', ')} (due ${f.due}) — shown for guidance, not auto-split`,
      ]);
    }
  }

  for (const r of report.goods) {
    rows.push([
      'goods',
      r.countryCode,
      r.vatId,
      r.vatNumber,
      r.counterpartyName,
      money(r.amount),
      r.amountWhole,
      r.lineCount,
      null,
      null,
      null,
    ]);
  }
  for (const r of report.services) {
    rows.push([
      'services',
      r.countryCode,
      r.vatId,
      r.vatNumber,
      r.counterpartyName,
      money(r.amount),
      r.amountWhole,
      r.lineCount,
      null,
      null,
      null,
    ]);
  }
  for (const i of report.issues) {
    rows.push([
      'issue',
      null,
      i.vatId,
      null,
      i.counterpartyName,
      money(i.amount),
      null,
      1,
      i.entryNumber,
      i.entryDate,
      `${i.kind}: ${i.reason}`,
    ]);
  }

  rows.push([
    'total icp',
    null,
    null,
    null,
    null,
    money(report.box3b.icpTotalBase),
    report.box3b.icpTotalWhole,
    report.goods.length + report.services.length,
    null,
    null,
    report.box3b.matchesBox3b
      ? 'Matches VAT return box 3b'
      : `Differs from box 3b by ${money(report.box3b.differenceCents)}`,
  ]);
  rows.push([
    'vat return box 3b',
    null,
    null,
    null,
    null,
    money(report.box3b.box3bBase),
    report.box3b.box3bWhole,
    null,
    null,
    null,
    null,
  ]);

  return toCsv(rows);
}
