/**
 * The booked revenue lines the ICP listing and the VAT threshold counters read, with their customer: only revenue
 * lines, the VAT and counterparty lines of those same entries, and only the buyer, dates and kind of sales documents.
 * One set of queries for many businesses, so the Overview and the Inbox stay cheap.
 */
import type { FinanceDate, VatCode } from '@whombat/core';
import {
  isEuCountry,
  normalizeEuVatId,
  type RevenueThresholdLine,
  revenueAccountKind,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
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

type Reader = Db | Tx;

const VAT_ACCOUNT_ROLES: ReadonlySet<string> = new Set([
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
]);
const SALES_DOSSIERS = ['sales_invoice', 'sales_credit_note'];

/** SQL filter excluding imported opening balances (and their reversals), identical to `reports/vat.ts`. */
export const EXCLUDE_IMPORTED_OPENINGS = sql`not (${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
  select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId}
    and brought.import_id is not null)))`;

/**
 * An entry that settles VAT, as the VAT return counts one (`vat-filing/attribution.ts`): it moves VAT off the VAT
 * accounts with lines coded `none` and touches no bank account. Its rounding is no sale, whatever account it is on.
 */
const SETTLES_VAT = sql`exists (select 1 from finance_lines sl join finance_accounts sa on sa.id = sl.account_id
    where sl.entry_id = ${financeEntries.id} and sl.vat_code = 'none'
      and sa.role in ('vat_payable', 'vat_receivable', 'vat_reverse_charge'))
  and not exists (select 1 from finance_lines bl join finance_bank_accounts ba on ba.account_id = bl.account_id
    where bl.entry_id = ${financeEntries.id})`;

/**
 * One booked revenue line with its customer (the invoice's own buyer first), its account's kind, the sale a credit
 * belongs to, its document's dates and whether its entry charges Dutch VAT.
 */
export interface EnrichedRevenueLine extends RevenueThresholdLine {
  adminId: string;
  lineId: string;
  lineNo: number;
  counterpartyId: string | null;
  counterpartyName: string | null;
  /** The invoice's date: its document's issue date, else the booking day. */
  invoiceDate: FinanceDate;
  /** When its document says the goods or services were supplied. */
  supplyDate: FinanceDate | null;
  /**
   * For a reversal or a credit note linked to its invoice: the invoice and supply dates of what it credits (the ICP
   * listing reports a credit of an earlier filing as a correction of that filing).
   */
  credits: { invoiceDate: FinanceDate; supplyDate: FinanceDate | null } | null;
}

/** Derives an ISO country code from a VAT id prefix (`EL` -> `GR`, `XI` -> `GB`). */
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

const asDate = (v: unknown): FinanceDate | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;

interface DocFacts {
  proposalCounterpartyId: string | null;
  dossierCounterpartyId: string | null;
  relatedDossierId: string | null;
  buyer: { name?: string | null; vatId?: string | null; address?: { country?: string | null } | null } | null;
  issueDate: FinanceDate | null;
  supplyDate: FinanceDate | null;
}

/** Each entry's document facts (sales documents only carry a buyer). */
async function docsByEntry(db: Reader, entryIds: readonly string[]): Promise<Map<string, DocFacts>> {
  if (entryIds.length === 0) return new Map();
  const rows = await db
    .select({
      entryId: financeEntries.id,
      proposalCounterpartyId: financeProposals.counterpartyId,
      dossierCounterpartyId: financeDossiers.counterpartyId,
      relatedDossierId: financeDossiers.relatedDossierId,
      buyer: sql<
        DocFacts['buyer']
      >`case when ${financeDossiers.kind} in ('sales_invoice', 'sales_credit_note') then ${financeDossiers.fields}->'buyer' end`,
      issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
      supplyDate: sql<string | null>`${financeDossiers.fields}->>'supplyDate'`,
    })
    .from(financeEntries)
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(inArray(financeEntries.id, [...entryIds]));
  return new Map(
    rows.map((r) => [
      r.entryId,
      {
        proposalCounterpartyId: r.proposalCounterpartyId,
        dossierCounterpartyId: r.dossierCounterpartyId,
        relatedDossierId: r.relatedDossierId,
        buyer: r.buyer ?? null,
        issueDate: asDate(r.issueDate),
        supplyDate: asDate(r.supplyDate),
      },
    ]),
  );
}

interface CreditedInvoice {
  invoiceDate: FinanceDate | null;
  supplyDate: FinanceDate | null;
  /** The entry the sales invoice was booked as (a credit note is placed where that sale was). */
  entryId: string | null;
}

/** The sales invoices credit notes point to: their invoice and supply dates, and the entry each was booked as. */
async function creditedInvoices(
  db: Reader,
  dossierIds: readonly string[],
): Promise<Map<string, CreditedInvoice>> {
  if (dossierIds.length === 0) return new Map();
  const rows = await db
    .select({
      dossierId: financeDossiers.id,
      issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
      supplyDate: sql<string | null>`${financeDossiers.fields}->>'supplyDate'`,
      entry: sql<{
        id: string;
        date: string;
      } | null>`(select json_build_object('id', e.id, 'date', e.entry_date::text)
        from finance_proposals p join finance_entries e on e.id = p.entry_id
        where p.dossier_id = finance_dossiers.id and p.status = 'posted'
        order by e.entry_date desc, e.number desc limit 1)`,
    })
    .from(financeDossiers)
    .where(and(inArray(financeDossiers.id, [...dossierIds]), inArray(financeDossiers.kind, SALES_DOSSIERS)));
  const out = new Map<string, CreditedInvoice>();
  for (const r of rows) {
    out.set(r.dossierId, {
      invoiceDate: asDate(r.issueDate) ?? asDate(r.entry?.date),
      supplyDate: asDate(r.supplyDate),
      entryId: r.entry?.id ?? null,
    });
  }
  return out;
}

/**
 * Loads every booked revenue line of `adminIds` in `[from, to]`, leaving out imported openings and VAT settlements,
 * with its customer (line counterparty, else a counterparty on the same entry, else its document's) and whether its
 * entry charges Dutch VAT. With `withCredits`, also what a reversal or credit note credits (for the ICP listing's
 * corrections).
 */
export async function loadEnrichedRevenueLines(
  db: Reader,
  adminIds: readonly string[],
  from: FinanceDate,
  to: FinanceDate,
  options: { withCredits?: boolean } = {},
): Promise<EnrichedRevenueLine[]> {
  if (adminIds.length === 0) return [];
  const inRange = and(
    inArray(financeLines.adminId, [...adminIds]),
    gte(financeEntries.entryDate, from),
    lte(financeEntries.entryDate, to),
    EXCLUDE_IMPORTED_OPENINGS,
  );
  const [raw, siblings] = await Promise.all([
    db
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
        accountRole: financeAccounts.role,
        accountCode: financeAccounts.code,
        accountName: financeAccounts.name,
        accountRgs: financeAccounts.rgsCode,
        accountRevenueKind: financeAccounts.revenueKind,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .where(and(inRange, eq(financeAccounts.type, 'revenue'), sql`not (${SETTLES_VAT})`))
      .orderBy(financeEntries.entryDate, financeEntries.number, financeLines.lineNo),
    // Only the VAT and counterparty lines of entries that have a revenue line.
    db
      .select({
        entryId: financeLines.entryId,
        counterpartyId: financeLines.counterpartyId,
        vatCode: financeLines.vatCode,
        debit: financeLines.debit,
        credit: financeLines.credit,
        accountRole: financeAccounts.role,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .where(
        and(
          inRange,
          sql`(${financeAccounts.role} = 'vat_payable' or ${financeLines.counterpartyId} is not null)`,
          sql`exists (select 1 from finance_lines r join finance_accounts ra on ra.id = r.account_id
            where r.entry_id = ${financeLines.entryId} and ra.type = 'revenue')`,
        ),
      )
      .orderBy(financeLines.entryId, financeLines.lineNo),
  ]);

  const revenueRows = raw.filter((r) => !(r.accountRole && VAT_ACCOUNT_ROLES.has(r.accountRole)));
  if (revenueRows.length === 0) return [];

  const entryChargesVat = new Set<string>();
  const entryCounterparty = new Map<string, string>();
  for (const s of siblings) {
    if (s.counterpartyId && !entryCounterparty.has(s.entryId))
      entryCounterparty.set(s.entryId, s.counterpartyId);
    if (s.accountRole === 'vat_payable' && s.vatCode !== 'none' && s.debit !== s.credit)
      entryChargesVat.add(s.entryId);
  }

  const revenueEntryIds = [...new Set(revenueRows.map((r) => r.entryId))];
  const reversalOriginals = [
    ...new Set(revenueRows.flatMap((r) => (r.reversesEntryId ? [r.reversesEntryId] : []))),
  ];
  const docs = await docsByEntry(db, [...new Set([...revenueEntryIds, ...reversalOriginals])]);
  const originalDates = options.withCredits
    ? await originalEntryDates(
        db,
        reversalOriginals.filter((id) => !revenueEntryIds.includes(id)),
      )
    : new Map<string, FinanceDate>();
  // Always read: a credit note is placed where the sale it credits was, whatever report reads it.
  const related = await creditedInvoices(db, [
    ...new Set(revenueEntryIds.flatMap((id) => docs.get(id)?.relatedDossierId ?? [])),
  ]);
  const entryDateOf = new Map(revenueRows.map((r) => [r.entryId, r.entryDate]));

  const docOf = (r: (typeof revenueRows)[number]) =>
    docs.get(r.entryId) ?? (r.reversesEntryId ? docs.get(r.reversesEntryId) : undefined);
  const counterpartyOf = (r: (typeof revenueRows)[number]) => {
    const doc = docOf(r);
    return (
      r.counterpartyId ??
      entryCounterparty.get(r.entryId) ??
      doc?.proposalCounterpartyId ??
      doc?.dossierCounterpartyId ??
      null
    );
  };
  const counterpartyIds = [...new Set(revenueRows.flatMap((r) => counterpartyOf(r) ?? []))];
  const cpRows =
    counterpartyIds.length === 0
      ? []
      : await db
          .select({
            id: financeCounterparties.id,
            name: financeCounterparties.name,
            vatId: financeCounterparties.vatId,
            country: financeCounterparties.country,
          })
          .from(financeCounterparties)
          .where(inArray(financeCounterparties.id, counterpartyIds));
  const cpById = new Map(cpRows.map((c) => [c.id, c]));

  const creditsOf = (r: (typeof revenueRows)[number]) => {
    if (!options.withCredits) return null;
    if (r.reversesEntryId) {
      const original = docs.get(r.reversesEntryId);
      const bookedOn = entryDateOf.get(r.reversesEntryId) ?? originalDates.get(r.reversesEntryId);
      const invoiceDate = original?.issueDate ?? bookedOn ?? null;
      return invoiceDate ? { invoiceDate, supplyDate: original?.supplyDate ?? null } : null;
    }
    const relatedId = docs.get(r.entryId)?.relatedDossierId;
    const credited = relatedId ? related.get(relatedId) : undefined;
    return credited?.invoiceDate
      ? { invoiceDate: credited.invoiceDate, supplyDate: credited.supplyDate }
      : null;
  };
  const creditsEntryOf = (r: (typeof revenueRows)[number]) => {
    if (r.reversesEntryId) return r.reversesEntryId;
    const relatedId = docs.get(r.entryId)?.relatedDossierId;
    return (relatedId ? related.get(relatedId)?.entryId : null) ?? null;
  };

  return revenueRows.map((r): EnrichedRevenueLine => {
    const doc = docOf(r);
    const cid = counterpartyOf(r);
    const cp = cid ? cpById.get(cid) : undefined;
    const buyer = doc?.buyer ?? null;
    // The booked invoice's own buyer says who it was sold to; the customer record, edited later, only when it doesn't.
    const vatId = normalizeEuVatId(buyer?.vatId) ? (buyer?.vatId ?? null) : (cp?.vatId ?? null);
    const own = docs.get(r.entryId);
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
      customerCountry:
        normalizeCountryCode(buyer?.address?.country) ??
        normalizeCountryCode(cp?.country) ??
        countryFromVatId(vatId),
      customerVatId: vatId,
      account: revenueAccountKind({
        code: r.accountCode,
        name: r.accountName,
        rgsCode: r.accountRgs,
        revenueKind: r.accountRevenueKind,
      }),
      creditsEntryId: creditsEntryOf(r),
      invoiceDate: own?.issueDate ?? r.entryDate,
      supplyDate: own?.supplyDate ?? null,
      credits: creditsOf(r),
    };
  });
}

/** Booking days of reversed entries outside the loaded range. */
async function originalEntryDates(
  db: Reader,
  entryIds: readonly string[],
): Promise<Map<string, FinanceDate>> {
  if (entryIds.length === 0) return new Map();
  const rows = await db
    .select({ id: financeEntries.id, entryDate: financeEntries.entryDate })
    .from(financeEntries)
    .where(inArray(financeEntries.id, [...entryIds]));
  return new Map(rows.map((r) => [r.id, r.entryDate]));
}
