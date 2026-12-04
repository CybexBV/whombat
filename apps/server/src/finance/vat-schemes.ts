/**
 * Server persistence, batched loading, settings sync, credit-note lookup and live `look` evaluation for dated VAT
 * schemes (`finance_vat_schemes`, docs/architecture/finance.md).
 *
 * `finance_vat_schemes` is the authoritative source of which scheme (`standard`, `kor`, `exempt`) applies on any day.
 * `finance_administrations.vat_filing` mirrors today's active scheme so older runtimes stay read-write compatible; when
 * an administration has no `finance_vat_schemes` rows yet (or an older runtime updated `vat_filing` after the last
 * scheme edit), its periods are reconstructed deterministically from `vat_filing` and `finance_admin_changes`.
 */
import type {
  AccountRole,
  AccountType,
  DossierKind,
  DraftLookReason,
  DraftReadyNote,
  FinanceDate,
  ProposalKind,
  VatFiling,
  VatScheme,
  VatSchemePeriod,
} from '@whombat/core';
import {
  applyVatFilingRecords,
  applyVatSchemeChange,
  booksReverseChargeDue,
  classifyNoReturnsVatDraft,
  classifyPurchaseBooking,
  creditNoteBookingMisfit,
  documentVatTotal,
  draftTouchesVatReturn,
  isGrossDraftOfTaxedPurchase,
  isNoVatScheme,
  type PurchaseBookingMode,
  periodRange,
  reconstructVatSchemesFromChanges,
  type VatAccountFacts,
  type VatFilingChangeRecord,
  type VatSchemesValidationError,
  validateVatSchemes,
  vatFilingForScheme,
  vatFilingFromSchemes,
  vatSchemeForRange,
  vatSchemeOfFiling,
  vatSchemeOn,
  vatSchemePeriodOn,
  vatSchemeRefDay,
} from '@whombat/core/finance';
import { FINANCE_FORMS_MINOR, FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeVatSchemes,
  type VatSetUnder,
} from '../db/schema/index';
import { badRequest } from '../lib/errors';
import { creditedInvoiceCandidates } from './booking/facts';
import type { LookDossier, LookDraft, LookSnapshot } from './booking/look-types';
import { bankLedgerAccountIds, checkedRole } from './ledger/bank-accounts';
import type { ProposalRow } from './views';

type Reader = Db | Tx;

export interface VatSchemeAdminRef {
  id: string;
  startDate: string;
  vatFiling?: string | null | undefined;
}

const VALID_FILINGS = new Set<string>(['returns', 'mixed', 'unity', 'kor', 'exempt']);
const asFiling = (v: unknown): VatFiling | null =>
  typeof v === 'string' && VALID_FILINGS.has(v) ? (v as VatFiling) : null;

/**
 * Whether a purchase document stood posted in the business's books at `finance_admin_changes.at`: posted before it and
 * not reversed by then. A later reversal doesn't change what the books held when a first KOR answer was saved. Named in
 * full, as a query of that one table writes its columns without the table's name.
 */
const purchasePostedAtChange = sql<boolean>`exists (
  select 1 from finance_entries e
  left join finance_postings po on po.id = e.posting_id
  left join finance_proposals pr on pr.id = po.proposal_id
  left join finance_dossiers d on d.id = pr.dossier_id
  where e.admin_id = finance_admin_changes.admin_id
    and e.reverses_entry_id is null
    and e.at < finance_admin_changes.at
    and not exists (
      select 1 from finance_entries rev where rev.reverses_entry_id = e.id and rev.at <= finance_admin_changes.at
    )
    and (
      d.kind in ('purchase_invoice', 'purchase_credit_note', 'receipt')
      or (pr.dossier_id is null and e.kind = 'purchase')
    )
)`;

/**
 * Batch-loads dated VAT scheme periods for `admins`, reconstructing from `vat_filing` + `finance_admin_changes` when
 * no `finance_vat_schemes` rows exist yet and reconciling any `vatFiling`-only change written by an older runtime.
 */
export async function loadVatSchemes(
  db: Reader,
  admins: readonly VatSchemeAdminRef[],
): Promise<Map<string, VatSchemePeriod[]>> {
  const out = new Map<string, VatSchemePeriod[]>();
  if (admins.length === 0) return out;
  const adminIds = [...new Set(admins.map((a) => a.id))];

  const [schemeRows, changeRows] = await Promise.all([
    db
      .select({
        adminId: financeVatSchemes.adminId,
        startsOn: financeVatSchemes.startsOn,
        endsOn: financeVatSchemes.endsOn,
        scheme: financeVatSchemes.scheme,
        updatedAt: financeVatSchemes.updatedAt,
      })
      .from(financeVatSchemes)
      .where(inArray(financeVatSchemes.adminId, adminIds))
      .orderBy(asc(financeVatSchemes.adminId), asc(financeVatSchemes.startsOn)),
    db
      .select({
        id: financeAdminChanges.id,
        adminId: financeAdminChanges.adminId,
        effectiveFrom: financeAdminChanges.effectiveFrom,
        changed: financeAdminChanges.changed,
        at: financeAdminChanges.at,
      })
      .from(financeAdminChanges)
      .where(
        and(
          inArray(financeAdminChanges.adminId, adminIds),
          sql`(${financeAdminChanges.changed} ? 'vatFiling' or ${financeAdminChanges.changed} ? 'vatSchemes')`,
        ),
      )
      .orderBy(asc(financeAdminChanges.version), asc(financeAdminChanges.at)),
  ]);

  const rowsByAdmin = new Map<string, typeof schemeRows>();
  for (const r of schemeRows) {
    const list = rowsByAdmin.get(r.adminId) ?? [];
    list.push(r);
    rowsByAdmin.set(r.adminId, list);
  }
  const changesByAdmin = new Map<string, typeof changeRows>();
  for (const c of changeRows) {
    const list = changesByAdmin.get(c.adminId) ?? [];
    list.push(c);
    changesByAdmin.set(c.adminId, list);
  }

  // The `vatFiling` changes each business's periods are made from: all of them while none are stored, else only those
  // an older runtime saved after the stored periods.
  const replayed = new Map<string, typeof changeRows>();
  for (const admin of admins) {
    const stored = rowsByAdmin.get(admin.id) ?? [];
    const filingChanges = (changesByAdmin.get(admin.id) ?? []).filter(
      (ch) => 'vatFiling' in (ch.changed as object),
    );
    if (stored.length === 0) {
      replayed.set(admin.id, filingChanges);
      continue;
    }
    const latestSchemeAt = stored.reduce(
      (max, r) => (r.updatedAt > max ? r.updatedAt : max),
      stored[0]?.updatedAt as Date,
    );
    replayed.set(
      admin.id,
      filingChanges.filter((ch) => !('vatSchemes' in (ch.changed as object)) && ch.at > latestSchemeAt),
    );
  }

  // Only a first KOR or exempt answer that is replayed asks whether a purchase was posted before it: never on a read of
  // a business whose periods are stored and current.
  const asked = [...replayed.values()].flat().filter((ch) => {
    const to = asFiling((ch.changed as Record<string, { to?: unknown }>).vatFiling?.to);
    return isNoVatScheme(vatSchemeOfFiling(to));
  });
  const postedBefore = new Set(
    asked.length === 0
      ? []
      : (
          await db
            .select({ id: financeAdminChanges.id, posted: purchasePostedAtChange })
            .from(financeAdminChanges)
            .where(
              inArray(
                financeAdminChanges.id,
                asked.map((ch) => ch.id),
              ),
            )
        ).flatMap((r) => (r.posted ? [r.id] : [])),
  );

  const recordsOf = (rows: typeof changeRows, startDate: string): VatFilingChangeRecord[] =>
    rows.map((ch) => {
      const diff = ch.changed as Record<string, { from?: unknown; to?: unknown }>;
      return {
        effectiveFrom: ch.effectiveFrom ?? startDate,
        oldFiling: asFiling(diff.vatFiling?.from),
        newFiling: asFiling(diff.vatFiling?.to),
        purchasePostedBefore: postedBefore.has(ch.id),
      };
    });

  for (const admin of admins) {
    const stored = rowsByAdmin.get(admin.id) ?? [];
    const records = recordsOf(replayed.get(admin.id) ?? [], admin.startDate);
    if (stored.length > 0) {
      const periods: VatSchemePeriod[] = stored.map((r) => ({
        startsOn: r.startsOn,
        endsOn: r.endsOn,
        scheme: r.scheme,
      }));
      // Reconcile any `vatFiling`-only edits made after a rollback to an older runtime that didn't touch
      // `finance_vat_schemes`.
      out.set(admin.id, applyVatFilingRecords(periods, admin.startDate, records));
      continue;
    }
    out.set(admin.id, reconstructVatSchemesFromChanges(admin.startDate, asFiling(admin.vatFiling), records));
  }

  return out;
}

/** Convenience wrapper for loading one administration's dated VAT scheme periods. */
export async function loadAdminVatSchemes(db: Reader, admin: VatSchemeAdminRef): Promise<VatSchemePeriod[]> {
  return (await loadVatSchemes(db, [admin])).get(admin.id) ?? [];
}

/** The scheme `day` has in a business's books now, for a draft whose VAT is set on that day. */
export async function vatSetUnderOn(db: Reader, adminId: string, day: FinanceDate): Promise<VatSetUnder> {
  const [admin] = await db
    .select({
      id: financeAdministrations.id,
      startDate: financeAdministrations.startDate,
      vatFiling: financeAdministrations.vatFiling,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  if (!admin) return { scheme: null, day };
  const schemes = await loadAdminVatSchemes(db, admin);
  return { scheme: vatSchemeOn(schemes, day, asFiling(admin.vatFiling)), day };
}

/** Replaces all stored `finance_vat_schemes` rows for `adminId` inside the caller's transaction. */
export async function replaceVatSchemes(
  tx: Tx,
  burrowId: string,
  adminId: string,
  periods: readonly VatSchemePeriod[],
  now: Date,
): Promise<void> {
  await tx.delete(financeVatSchemes).where(eq(financeVatSchemes.adminId, adminId));
  if (periods.length === 0) return;
  await tx.insert(financeVatSchemes).values(
    periods.map((p) => ({
      burrowId,
      adminId,
      startsOn: p.startsOn,
      endsOn: p.endsOn,
      scheme: p.scheme,
      createdAt: now,
      updatedAt: now,
    })),
  );
}

/** Active (non-reversed) posted purchase documents: a purchase invoice, credit note or receipt, or a purchase entry. */
const postedPurchase = and(
  isNull(financeEntries.reversesEntryId),
  sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
  or(
    inArray(financeDossiers.kind, ['purchase_invoice', 'purchase_credit_note', 'receipt']),
    and(isNull(financeProposals.dossierId), eq(financeEntries.kind, 'purchase')),
  ),
);

/**
 * Whether this business already has any active (non-reversed) posted purchase document (`purchase_invoice`,
 * `purchase_credit_note`, `receipt`, or a direct `purchase` journal entry). Confirming `kor` or `exempt` before any
 * purchase document is posted starts the scheme on the business's `startDate`.
 */
export async function hasPostedPurchaseDocument(db: Reader, adminId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(and(eq(financeEntries.adminId, adminId), postedPurchase))
    .limit(1);
  return Boolean(row);
}

/** Said when a period list would be emptied while VAT filing stays confirmed, as Settings says it. */
export const EMPTY_PERIODS = 'Add at least one VAT scheme period, or clear VAT filing.';

/** Said when a change would count from a day after today (as a dated settings change says it). */
export const AFTER_TODAY = 'A change counts from today or an earlier day. Save it on the day it starts.';

function throwInvalidVatSchemes(error: VatSchemesValidationError): never {
  if (error === 'invalid_date') throw badRequest('Enter a real calendar date for each VAT scheme period.');
  if (error === 'end_before_start')
    throw badRequest('A VAT scheme period’s end date can’t be before its start.');
  if (error === 'future') throw badRequest(AFTER_TODAY);
  throw badRequest('VAT scheme periods can’t overlap.');
}

/** Resolves and validates dated VAT schemes when creating a new administration. */
export function resolveVatSchemesOnCreate(input: {
  startDate: FinanceDate;
  vatFiling: VatFiling | null;
  vatSchemes: readonly VatSchemePeriod[] | undefined;
  today: FinanceDate;
}): { periods: VatSchemePeriod[]; vatFiling: VatFiling | null } {
  if (input.vatSchemes !== undefined) {
    const validated = validateVatSchemes(input.vatSchemes, {
      today: input.today,
      startDate: input.startDate,
    });
    if (!validated.ok) throwInvalidVatSchemes(validated.error);
    if (validated.periods.length === 0) {
      if (input.vatFiling) {
        const scheme = vatSchemeOfFiling(input.vatFiling) as VatScheme;
        return {
          periods: [{ startsOn: input.startDate, endsOn: null, scheme }],
          vatFiling: input.vatFiling,
        };
      }
      return { periods: [], vatFiling: null };
    }
    const refDay = vatSchemeRefDay(input.today, input.startDate);
    const todayScheme = vatSchemeOn(validated.periods, refDay, input.vatFiling) ?? 'standard';
    if (input.vatFiling && vatSchemeOfFiling(input.vatFiling) !== todayScheme) {
      throw badRequest('VAT filing must match the VAT scheme active today.');
    }
    return {
      periods: validated.periods,
      vatFiling: input.vatFiling ?? vatFilingForScheme(todayScheme, null),
    };
  }
  if (input.vatFiling) {
    const scheme = vatSchemeOfFiling(input.vatFiling) as VatScheme;
    return {
      periods: [{ startsOn: input.startDate, endsOn: null, scheme }],
      vatFiling: input.vatFiling,
    };
  }
  return { periods: [], vatFiling: null };
}

/** Whether a saving app reads VAT filing but can't ask when a scheme starts (minors 39–60). */
const cannotAskSchemeStart = (minor: number | undefined): boolean =>
  minor !== undefined && minor >= FINANCE_FORMS_MINOR && minor < FINANCE_VAT_SCHEME_MINOR;

/** Resolves, validates and syncs dated VAT schemes and `vatFiling` when updating an administration. */
export async function resolveVatSchemesOnUpdate(
  tx: Tx,
  row: { id: string; startDate: string; vatFiling: string | null },
  existing: readonly VatSchemePeriod[],
  input: {
    nextStartDate: string;
    nextVatFiling: VatFiling | null | undefined;
    nextVatSchemes: readonly VatSchemePeriod[] | undefined;
    explicitEffectiveFrom: FinanceDate | undefined;
    today: FinanceDate;
    protocolMinor?: number | undefined;
  },
): Promise<{
  periods: VatSchemePeriod[] | null;
  syncedVatFiling: VatFiling | null | undefined;
  schemeEffectiveFrom: FinanceDate | null;
}> {
  // Today's filing as the periods give it, which the stored mirror may lag after a rollback.
  const prevFiling = vatFilingFromSchemes(asFiling(row.vatFiling), existing);
  const refDay = vatSchemeRefDay(input.today, input.nextStartDate);

  if (input.nextVatSchemes !== undefined) {
    const validated = validateVatSchemes(input.nextVatSchemes, {
      today: input.today,
      startDate: input.nextStartDate,
    });
    if (!validated.ok) throwInvalidVatSchemes(validated.error);
    const periods = validated.periods;
    if (periods.length === 0) {
      if (input.nextVatFiling !== undefined && input.nextVatFiling !== null) {
        const scheme = vatSchemeOfFiling(input.nextVatFiling) as VatScheme;
        return {
          periods: [{ startsOn: input.nextStartDate, endsOn: null, scheme }],
          syncedVatFiling: input.nextVatFiling,
          schemeEffectiveFrom: input.explicitEffectiveFrom ?? input.nextStartDate,
        };
      }
      // No periods without clearing VAT filing too: a read would rebuild them from the change records.
      if (input.nextVatFiling === undefined) throw badRequest(EMPTY_PERIODS);
      return { periods: [], syncedVatFiling: input.nextVatFiling, schemeEffectiveFrom: null };
    }
    const todayScheme = vatSchemeOn(periods, refDay, prevFiling) ?? 'standard';
    if (input.nextVatFiling === null) {
      throw badRequest('Clear dated VAT scheme periods before clearing VAT filing.');
    }
    if (input.nextVatFiling !== undefined && vatSchemeOfFiling(input.nextVatFiling) !== todayScheme) {
      throw badRequest('VAT filing must match the VAT scheme active today.');
    }
    const synced =
      input.nextVatFiling !== undefined ? input.nextVatFiling : vatFilingForScheme(todayScheme, prevFiling);
    return { periods, syncedVatFiling: synced, schemeEffectiveFrom: null };
  }

  if (input.nextVatFiling !== undefined && input.nextVatFiling !== prevFiling) {
    if (input.nextVatFiling === null) {
      return { periods: [], syncedVatFiling: null, schemeEffectiveFrom: null };
    }
    const nextScheme = vatSchemeOfFiling(input.nextVatFiling) as VatScheme;
    // `returns`, `mixed` and `unity` are all standard VAT: switching between them keeps every dated period.
    if (prevFiling !== null && vatSchemeOfFiling(prevFiling) === nextScheme && existing.length > 0) {
      return { periods: null, syncedVatFiling: input.nextVatFiling, schemeEffectiveFrom: null };
    }
    let effectiveDay: FinanceDate;
    if (input.explicitEffectiveFrom !== undefined) {
      effectiveDay = input.explicitEffectiveFrom;
    } else if (prevFiling === null) {
      // A first KOR or exempt answer covers the books from their first day unless a purchase was booked already:
      // then the owner says from when, as an app at this minor asks. An app that can't ask keeps the first day.
      if (
        isNoVatScheme(nextScheme) &&
        !cannotAskSchemeStart(input.protocolMinor) &&
        (await hasPostedPurchaseDocument(tx, row.id))
      ) {
        throw badRequest(
          'Something is booked already: say from which day this counts, since the books’ first day or a later day.',
        );
      }
      effectiveDay = input.nextStartDate;
    } else {
      effectiveDay = input.today;
    }
    if (effectiveDay > refDay) throw badRequest(AFTER_TODAY);
    const periods = applyVatSchemeChange(existing, {
      startDate: input.nextStartDate,
      nextScheme,
      effectiveFrom: effectiveDay < input.nextStartDate ? input.nextStartDate : effectiveDay,
      previousFiling: prevFiling,
    });
    return { periods, syncedVatFiling: input.nextVatFiling, schemeEffectiveFrom: effectiveDay };
  }

  // Shifting `startDate` (only allowed before anything is booked) aligns a single initial open period.
  if (
    input.nextStartDate !== row.startDate &&
    existing.length === 1 &&
    existing[0]?.startsOn === row.startDate &&
    existing[0]?.endsOn === null
  ) {
    return {
      periods: [{ startsOn: input.nextStartDate, endsOn: null, scheme: existing[0].scheme }],
      syncedVatFiling: undefined,
      schemeEffectiveFrom: null,
    };
  }

  return { periods: null, syncedVatFiling: undefined, schemeEffectiveFrom: null };
}

export interface CreditNoteLookupRow {
  id: string;
  burrowId: string;
  adminId: string | null;
  kind: string;
  counterpartyId: string | null;
  relatedDossierId: string | null;
  fields: { creditedInvoiceNumber: string | null };
}

/** How a credit note's invoice is booked, and whether it booked reverse-charge VAT due, also beside input VAT. */
export interface CreditedInvoiceVat {
  mode: PurchaseBookingMode;
  reverseChargeDue: boolean;
}

const UNKNOWN_INVOICE: CreditedInvoiceVat = { mode: 'unknown', reverseChargeDue: false };

/**
 * Batch-classifies how each `purchase_credit_note` dossier's credited invoice was booked (`gross`, `standard`,
 * `reverse_charge_no_input`, or `unknown` when unlinked, ambiguous, or the credited invoice isn't booked yet).
 */
export async function creditedInvoiceBookings(
  db: Reader,
  dossiers: readonly CreditNoteLookupRow[],
): Promise<Map<string, PurchaseBookingMode>> {
  const vats = await creditedInvoiceVats(db, dossiers);
  return new Map([...vats].map(([id, v]) => [id, v.mode]));
}

/** `creditedInvoiceBookings` with whether each credited invoice booked reverse-charge VAT due. */
export async function creditedInvoiceVats(
  db: Reader,
  dossiers: readonly CreditNoteLookupRow[],
): Promise<Map<string, CreditedInvoiceVat>> {
  const out = new Map<string, CreditedInvoiceVat>();
  const creditNotes = dossiers.filter((d) => d.kind === 'purchase_credit_note' && d.adminId);
  if (creditNotes.length === 0) return out;

  const targetInvoiceByNote = new Map<string, { adminId: string; invoiceDossierId: string }>();
  await Promise.all(
    creditNotes.map(async (note) => {
      const adminId = note.adminId as string;
      if (note.relatedDossierId) {
        targetInvoiceByNote.set(note.id, { adminId, invoiceDossierId: note.relatedDossierId });
        return;
      }
      const candidates = await creditedInvoiceCandidates(db, note);
      if (candidates.length === 1 && candidates[0]) {
        targetInvoiceByNote.set(note.id, { adminId, invoiceDossierId: candidates[0] });
      } else {
        out.set(note.id, UNKNOWN_INVOICE);
      }
    }),
  );

  if (targetInvoiceByNote.size === 0) return out;

  const invoiceIds = [...new Set([...targetInvoiceByNote.values()].map((t) => t.invoiceDossierId))];
  const adminIds = [...new Set([...targetInvoiceByNote.values()].map((t) => t.adminId))];

  const [invoiceRows, postedRows, bankAccounts] = await Promise.all([
    db
      .select({ id: financeDossiers.id, adminId: financeDossiers.adminId, kind: financeDossiers.kind })
      .from(financeDossiers)
      .where(inArray(financeDossiers.id, invoiceIds)),
    db
      .select({
        dossierId: financeProposals.dossierId,
        adminId: financeProposals.adminId,
        entryId: financeProposals.entryId,
        approvedAt: financeProposals.approvedAt,
        createdAt: financeProposals.createdAt,
        id: financeProposals.id,
      })
      .from(financeProposals)
      .where(
        and(
          inArray(financeProposals.dossierId, invoiceIds),
          inArray(financeProposals.adminId, adminIds),
          eq(financeProposals.status, 'posted'),
          isNotNull(financeProposals.entryId),
          sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
        ),
      )
      .orderBy(
        desc(financeProposals.approvedAt),
        desc(financeProposals.createdAt),
        desc(financeProposals.id),
      ),
    bankLedgerAccountIds(db, adminIds),
  ]);

  const invoiceById = new Map(invoiceRows.map((r) => [r.id, r]));
  const latestEntryByDossierAdmin = new Map<string, string>();
  for (const p of postedRows) {
    if (!p.dossierId || !p.entryId) continue;
    const key = `${p.adminId}\0${p.dossierId}`;
    if (!latestEntryByDossierAdmin.has(key)) latestEntryByDossierAdmin.set(key, p.entryId);
  }

  const entryIds = [...new Set(latestEntryByDossierAdmin.values())];
  const lineRows =
    entryIds.length === 0
      ? []
      : await db
          .select({
            entryId: financeLines.entryId,
            vatCode: financeLines.vatCode,
            debit: financeLines.debit,
            credit: financeLines.credit,
            accountId: financeAccounts.id,
            type: financeAccounts.type,
            role: financeAccounts.role,
          })
          .from(financeLines)
          .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
          .where(inArray(financeLines.entryId, entryIds));

  const linesByEntry = new Map<string, typeof lineRows>();
  for (const l of lineRows) {
    const list = linesByEntry.get(l.entryId) ?? [];
    list.push(l);
    linesByEntry.set(l.entryId, list);
  }

  for (const [noteId, target] of targetInvoiceByNote) {
    const inv = invoiceById.get(target.invoiceDossierId);
    if (
      !inv ||
      inv.adminId !== target.adminId ||
      (inv.kind !== 'purchase_invoice' && inv.kind !== 'receipt')
    ) {
      out.set(noteId, UNKNOWN_INVOICE);
      continue;
    }
    const entryId = latestEntryByDossierAdmin.get(`${target.adminId}\0${inv.id}`);
    if (!entryId) {
      out.set(noteId, UNKNOWN_INVOICE);
      continue;
    }
    const lines = linesByEntry.get(entryId) ?? [];
    const accountOf = (l: (typeof lines)[number]): VatAccountFacts => ({
      type: l.type,
      role: checkedRole({ id: l.accountId, role: l.role as AccountRole | null }, bankAccounts),
    });
    out.set(noteId, {
      mode: classifyPurchaseBooking(lines, accountOf),
      reverseChargeDue: booksReverseChargeDue(lines, accountOf),
    });
  }

  return out;
}

/** Single-dossier helper for `creditedInvoiceBookings`. */
export async function creditedInvoiceBooking(
  db: Reader,
  dossier: CreditNoteLookupRow,
): Promise<PurchaseBookingMode> {
  if (dossier.kind !== 'purchase_credit_note' || !dossier.adminId) return 'unknown';
  return (await creditedInvoiceBookings(db, [dossier])).get(dossier.id) ?? 'unknown';
}

/** What a draft's VAT holds it on: approval refuses it, wherever it is pressed, until the owner settles its VAT. */
export type VatHold = Extract<DraftLookReason, { code: 'vat_gross_in_returns' | 'vat_credit_note_booking' }>;

/** What the VAT checks of one draft read: its business's dated schemes, its chart and its dossier. */
export interface VatDraftFacts {
  schemes: readonly VatSchemePeriod[];
  vatFiling: VatFiling | null;
  accountOf: (line: { accountCode: string }) => VatAccountFacts | undefined;
  dossier: Pick<LookDossier, 'kind' | 'creditedBooking' | 'creditedReverseChargeDue' | 'documentVat'> | null;
}

/**
 * The scheme a draft's VAT was set under. A document draft made before the record was kept (an older release's, or an
 * older runtime's after a rollback) counts as set under KOR when the business has a KOR or exempt period.
 */
function vatSetUnderScheme(draft: LookDraft, schemes: readonly VatSchemePeriod[]): VatScheme | null {
  if (draft.vatSetUnder) return draft.vatSetUnder.scheme;
  return draft.dossierId && schemes.some((p) => isNoVatScheme(p.scheme)) ? 'kor' : null;
}

/**
 * The day-bound VAT checks of one draft: whether its VAT holds it (`hold`), and its other reasons and ready notes for
 * unconfirmed VAT and KOR or exempt days.
 */
export function vatSchemeDraftCheck(
  draft: LookDraft,
  facts: VatDraftFacts,
): { hold: VatHold | null; notes: DraftLookReason[]; readyNotes: DraftReadyNote[] } {
  const { schemes, vatFiling, accountOf, dossier } = facts;
  const notes: DraftLookReason[] = [];
  const schemeOnDay = vatSchemeOn(schemes, draft.entryDate, vatFiling);
  const dossierKind = (dossier?.kind as DossierKind | undefined) ?? null;
  const creditedBooking = dossier?.creditedBooking ?? null;
  const gross = isGrossDraftOfTaxedPurchase({
    dossierKind,
    creditedBooking,
    documentVat: dossier?.documentVat ?? 0,
    lines: draft.lines,
    accountOf,
  });
  // A credit note follows how the invoice it credits is booked now, its input VAT and its VAT due, whoever drafted or
  // edited it, on any day.
  const misfit =
    dossierKind === 'purchase_credit_note'
      ? creditNoteBookingMisfit({
          creditedBooking,
          creditedReverseChargeDue: dossier?.creditedReverseChargeDue,
          documentVat: dossier?.documentVat ?? 0,
          lines: draft.lines,
          accountOf,
        })
      : null;
  if (schemeOnDay === null) {
    // VAT put in the cost waits for the confirmation as much as VAT split off does.
    if (draftTouchesVatReturn(draft.lines, accountOf) || gross) notes.push({ code: 'vat_unconfirmed' });
    return { hold: null, notes, readyNotes: [] };
  }
  if (isNoVatScheme(schemeOnDay)) {
    // Crediting an invoice booked with VAT on such a day keeps its own reason below.
    if (misfit && creditedBooking !== 'standard')
      return { hold: { code: 'vat_credit_note_booking', why: misfit }, notes, readyNotes: [] };
    const period = vatSchemePeriodOn(schemes, draft.entryDate);
    const out = classifyNoReturnsVatDraft({
      scheme: schemeOnDay,
      draftKind: draft.kind as ProposalKind,
      dossierKind,
      creditedBooking,
      lines: draft.lines,
      accountOf,
      periodEndedAt: period?.endsOn ?? null,
      currentScheme: vatSchemeOfFiling(vatFiling),
    });
    return { hold: null, notes: out.lookReasons, readyNotes: out.readyNotes };
  }
  if (misfit) return { hold: { code: 'vat_credit_note_booking', why: misfit }, notes, readyNotes: [] };
  const followsInvoice =
    dossierKind === 'purchase_credit_note' && creditedBooking !== null && creditedBooking !== 'unknown';
  // Its VAT went into the cost for a KOR or exempt day, and its day is standard now (the dates changed, or the draft was
  // moved): it would lose input VAT this business may deduct. VAT the owner put in the cost on a standard day (foreign
  // VAT, food and drink) is theirs, and cost on any day.
  if (!followsInvoice && gross && isNoVatScheme(vatSetUnderScheme(draft, schemes)))
    return { hold: { code: 'vat_gross_in_returns' }, notes, readyNotes: [] };
  return { hold: null, notes, readyNotes: [] };
}

/**
 * Evaluates step 9 of live `look` for one draft against the administration's dated VAT schemes and `vatFiling`:
 * unconfirmed VAT, KOR/exempt purchases/sales/credit notes/reverse charge, a purchase drafted at the full amount on a
 * standard day, fiscal unity and cash scheme. What its VAT holds it on is a refusal, as approval refuses it.
 */
export function evaluateVatSchemeLook(
  draft: LookDraft,
  snapshot: LookSnapshot,
): { refusals: DraftLookReason[]; notes: DraftLookReason[]; readyNotes: DraftReadyNote[] } {
  const refusals: DraftLookReason[] = [];
  const notes: DraftLookReason[] = [];
  const readyNotes: DraftReadyNote[] = [];
  const adminVat = snapshot.adminVatByAdmin?.get(draft.adminId);
  if (!adminVat) return { refusals, notes, readyNotes };

  const schemes = adminVat.vatSchemes ?? [];
  const adminAccounts = snapshot.accountsByAdmin?.get(draft.adminId);
  if (adminAccounts) {
    const accountByCode = new Map(adminAccounts.map((a) => [a.code, a]));
    const out = vatSchemeDraftCheck(draft, {
      schemes,
      vatFiling: adminVat.vatFiling,
      accountOf: (l) => {
        const acc = accountByCode.get(l.accountCode);
        return acc ? { type: acc.type, role: acc.role } : undefined;
      },
      dossier: (draft.dossierId ? snapshot.dossiers.get(draft.dossierId) : undefined) ?? null,
    });
    if (out.hold) refusals.push(out.hold);
    const schemeOnDay = vatSchemeOn(schemes, draft.entryDate, adminVat.vatFiling);
    const korReason = snapshot.korLook?.reasonByDraft.get(draft.id);
    if (korReason?.code === 'kor_threshold_crossed' && isNoVatScheme(schemeOnDay)) {
      // A crossing sale that already charges VAT, as the tax office requires, replaces `vat_sale_in_no_returns`
      // with `kor_threshold_crossed`, so the owner sees why it's taxed and ends KOR from the crossing day.
      for (const r of out.notes) {
        if (korReason.taxed && r.code === 'vat_sale_in_no_returns') continue;
        notes.push(r);
      }
      notes.push(korReason);
    } else {
      notes.push(...out.notes);
      // A sale without VAT from the day KOR ended needs VAT before it is booked.
      if (korReason?.code === 'kor_ended_no_vat' && schemeOnDay !== null && !isNoVatScheme(schemeOnDay)) {
        notes.push(korReason);
      }
    }
    readyNotes.push(...out.readyNotes);
  }

  if (draft.origin?.kind === 'answer' && draft.origin.answer === 'vat') {
    const period = draft.origin.vatPeriod;
    const span = period ? periodRange(period) : null;
    const periodScheme = span
      ? vatSchemeForRange(schemes, span.from, span.to, adminVat.vatFiling, adminVat.startDate)
      : vatSchemeOfFiling(adminVat.vatFiling);
    // A KOR or exempt period has no regular return, so neither the fiscal unity's nor the cash scheme's applies.
    if (!isNoVatScheme(periodScheme)) {
      if (adminVat.vatFiling === 'unity') {
        notes.push({ code: 'vat_unity' });
      } else if (adminVat.vatCashScheme) {
        if (!period || !snapshot.referenceVat5g?.has(`${draft.adminId}\0${period}`)) {
          notes.push({ code: 'vat_cash_scheme' });
        }
      }
    }
  }

  return { refusals, notes, readyNotes };
}

/**
 * What a document draft's VAT holds it on now, read under the approval's lock: the same check live `look` makes, so
 * *Approve and book* refuses what *Book all* skips and the page shows as held.
 */
export async function vatHoldForApproval(db: Reader, row: ProposalRow): Promise<VatHold | null> {
  if (!row.dossierId) return null;
  const [[admin], [dossier], accounts] = await Promise.all([
    db
      .select({
        id: financeAdministrations.id,
        startDate: financeAdministrations.startDate,
        vatFiling: financeAdministrations.vatFiling,
      })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, row.adminId)),
    db
      .select({
        id: financeDossiers.id,
        burrowId: financeDossiers.burrowId,
        adminId: financeDossiers.adminId,
        kind: financeDossiers.kind,
        counterpartyId: financeDossiers.counterpartyId,
        relatedDossierId: financeDossiers.relatedDossierId,
        fields: financeDossiers.fields,
      })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, row.dossierId)),
    db
      .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, row.adminId)),
  ]);
  if (!admin || !dossier) return null;
  const [schemes, credited] = await Promise.all([
    loadAdminVatSchemes(db, admin),
    dossier.kind === 'purchase_credit_note'
      ? creditedInvoiceVats(db, [dossier as CreditNoteLookupRow])
      : Promise.resolve(new Map<string, CreditedInvoiceVat>()),
  ]);
  const accountByCode = new Map(accounts.map((a) => [a.code, a]));
  const invoice = credited.get(dossier.id);
  return vatSchemeDraftCheck(row, {
    schemes,
    vatFiling: asFiling(admin.vatFiling),
    accountOf: (l) => {
      const acc = accountByCode.get(l.accountCode);
      return acc ? { type: acc.type as AccountType, role: acc.role as AccountRole | null } : undefined;
    },
    dossier: {
      kind: dossier.kind,
      creditedBooking: invoice?.mode ?? null,
      creditedReverseChargeDue: invoice?.reverseChargeDue,
      documentVat: dossierDocumentVat(dossier.fields),
    },
  }).hold;
}

/** The VAT a dossier's document shows, for `look`'s check of a gross draft on a standard day. */
export const dossierDocumentVat = (fields: unknown): number =>
  documentVatTotal(fields as { totalVat: number | null; vat: readonly { vat: number }[] } | null);
