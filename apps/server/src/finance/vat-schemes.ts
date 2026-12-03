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
  applyVatSchemeChange,
  classifyNoReturnsVatDraft,
  classifyPurchaseBooking,
  draftTouchesVatReturn,
  isNoVatScheme,
  type PurchaseBookingMode,
  periodRange,
  reconstructVatSchemesFromChanges,
  type VatAccountFacts,
  type VatFilingChangeRecord,
  validateVatSchemes,
  vatFilingForScheme,
  vatSchemeForRange,
  vatSchemeOfFiling,
  vatSchemeOn,
  vatSchemePeriodOn,
} from '@whombat/core/finance';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeVatSchemes,
} from '../db/schema/index';
import { badRequest } from '../lib/errors';
import { creditedInvoiceCandidates } from './booking/facts';
import type { LookDraft, LookSnapshot } from './booking/look-types';
import { bankLedgerAccountIds, checkedRole } from './ledger/bank-accounts';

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
        adminId: financeAdminChanges.adminId,
        effectiveFrom: financeAdminChanges.effectiveFrom,
        changed: financeAdminChanges.changed,
        at: financeAdminChanges.at,
      })
      .from(financeAdminChanges)
      .where(
        and(
          inArray(financeAdminChanges.adminId, adminIds),
          sql`${financeAdminChanges.changed} ? 'vatFiling'`,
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

  for (const admin of admins) {
    const stored = rowsByAdmin.get(admin.id) ?? [];
    const rawChanges = changesByAdmin.get(admin.id) ?? [];
    const currentFiling = asFiling(admin.vatFiling);

    if (stored.length > 0) {
      let periods: VatSchemePeriod[] = stored.map((r) => ({
        startsOn: r.startsOn,
        endsOn: r.endsOn,
        scheme: r.scheme,
      }));
      const latestSchemeAt = stored.reduce(
        (max, r) => (r.updatedAt > max ? r.updatedAt : max),
        stored[0]?.updatedAt as Date,
      );
      // Reconcile any `vatFiling`-only edits made after a rollback to an older runtime that didn't touch `finance_vat_schemes`.
      for (const ch of rawChanges) {
        const diff = ch.changed as Record<string, { from?: unknown; to?: unknown }>;
        if ('vatSchemes' in diff || ch.at <= latestSchemeAt) continue;
        const nextFiling = asFiling(diff.vatFiling?.to);
        const nextScheme = vatSchemeOfFiling(nextFiling);
        if (!nextScheme) continue;
        periods = applyVatSchemeChange(periods, {
          startDate: admin.startDate,
          nextScheme,
          effectiveFrom: ch.effectiveFrom ?? admin.startDate,
          previousFiling: asFiling(diff.vatFiling?.from),
        });
      }
      out.set(admin.id, periods);
      continue;
    }

    const records: VatFilingChangeRecord[] = [];
    for (const ch of rawChanges) {
      const diff = ch.changed as Record<string, { from?: unknown; to?: unknown }>;
      if (!('vatFiling' in diff)) continue;
      records.push({
        effectiveFrom: ch.effectiveFrom ?? admin.startDate,
        oldFiling: asFiling(diff.vatFiling?.from),
        newFiling: asFiling(diff.vatFiling?.to),
      });
    }
    out.set(admin.id, reconstructVatSchemesFromChanges(admin.startDate, currentFiling, records));
  }

  return out;
}

/** Convenience wrapper for loading one administration's dated VAT scheme periods. */
export async function loadAdminVatSchemes(db: Reader, admin: VatSchemeAdminRef): Promise<VatSchemePeriod[]> {
  return (await loadVatSchemes(db, [admin])).get(admin.id) ?? [];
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
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        isNull(financeEntries.reversesEntryId),
        sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        or(
          inArray(financeDossiers.kind, ['purchase_invoice', 'purchase_credit_note', 'receipt']),
          and(isNull(financeProposals.dossierId), eq(financeEntries.kind, 'purchase')),
        ),
      ),
    )
    .limit(1);
  return Boolean(row);
}

function throwInvalidVatSchemes(error: 'invalid_date' | 'end_before_start' | 'overlap'): never {
  if (error === 'invalid_date') throw badRequest('Enter a real calendar date for each VAT scheme period.');
  if (error === 'end_before_start')
    throw badRequest('A VAT scheme period’s end date can’t be before its start.');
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
    const validated = validateVatSchemes(input.vatSchemes);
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
    const todayScheme = vatSchemeOn(validated.periods, input.today, input.vatFiling) ?? 'standard';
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
  },
): Promise<{
  periods: VatSchemePeriod[] | null;
  syncedVatFiling: VatFiling | null | undefined;
  schemeEffectiveFrom: FinanceDate | null;
}> {
  const prevFiling = asFiling(row.vatFiling);

  if (input.nextVatSchemes !== undefined) {
    const validated = validateVatSchemes(input.nextVatSchemes);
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
      return { periods: [], syncedVatFiling: input.nextVatFiling, schemeEffectiveFrom: null };
    }
    const todayScheme = vatSchemeOn(periods, input.today, prevFiling) ?? 'standard';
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
    let effectiveDay: FinanceDate;
    if (input.explicitEffectiveFrom !== undefined) {
      effectiveDay = input.explicitEffectiveFrom;
    } else if (prevFiling === null) {
      if (isNoVatScheme(nextScheme)) {
        const hasPurchases = await hasPostedPurchaseDocument(tx, row.id);
        effectiveDay = hasPurchases ? input.today : input.nextStartDate;
      } else {
        effectiveDay = input.nextStartDate;
      }
    } else {
      effectiveDay = input.today;
    }
    const periods = applyVatSchemeChange(existing, {
      startDate: input.nextStartDate,
      nextScheme,
      effectiveFrom: effectiveDay,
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

/**
 * Batch-classifies how each `purchase_credit_note` dossier's credited invoice was booked (`gross`, `standard`,
 * `reverse_charge_no_input`, or `unknown` when unlinked, ambiguous, or the credited invoice isn't booked yet).
 */
export async function creditedInvoiceBookings(
  db: Reader,
  dossiers: readonly CreditNoteLookupRow[],
): Promise<Map<string, PurchaseBookingMode>> {
  const out = new Map<string, PurchaseBookingMode>();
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
      const candidates = await creditedInvoiceCandidates(db, note as never);
      if (candidates.length === 1 && candidates[0]) {
        targetInvoiceByNote.set(note.id, { adminId, invoiceDossierId: candidates[0] });
      } else {
        out.set(note.id, 'unknown');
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
      out.set(noteId, 'unknown');
      continue;
    }
    const entryId = latestEntryByDossierAdmin.get(`${target.adminId}\0${inv.id}`);
    if (!entryId) {
      out.set(noteId, 'unknown');
      continue;
    }
    const lines = linesByEntry.get(entryId) ?? [];
    const mode = classifyPurchaseBooking(
      lines,
      (l): VatAccountFacts => ({
        type: l.type,
        role: checkedRole({ id: l.accountId, role: l.role as AccountRole | null }, bankAccounts),
      }),
    );
    out.set(noteId, mode);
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

/**
 * Evaluates step 9 of live `look` for one draft against the administration's dated VAT schemes and `vatFiling`:
 * unconfirmed VAT, KOR/exempt purchases/sales/credit notes/reverse charge, fiscal unity and cash scheme.
 */
export function evaluateVatSchemeLook(
  draft: LookDraft,
  snapshot: LookSnapshot,
): { notes: DraftLookReason[]; readyNotes: DraftReadyNote[] } {
  const notes: DraftLookReason[] = [];
  const readyNotes: DraftReadyNote[] = [];
  const adminVat = snapshot.adminVatByAdmin?.get(draft.adminId);
  if (!adminVat) return { notes, readyNotes };

  const schemes = adminVat.vatSchemes ?? [];
  const adminAccounts = snapshot.accountsByAdmin?.get(draft.adminId);
  if (adminAccounts) {
    const accountByCode = new Map(adminAccounts.map((a) => [a.code, a]));
    const accountOf = (l: { accountCode: string }): VatAccountFacts | undefined => {
      const acc = accountByCode.get(l.accountCode);
      return acc ? { type: acc.type, role: acc.role } : undefined;
    };
    const schemeOnDay = vatSchemeOn(schemes, draft.entryDate, adminVat.vatFiling);
    if (schemeOnDay === null) {
      if (draftTouchesVatReturn(draft.lines, accountOf)) {
        notes.push({ code: 'vat_unconfirmed' });
      }
    } else if (isNoVatScheme(schemeOnDay)) {
      const period = vatSchemePeriodOn(schemes, draft.entryDate);
      const dossier = draft.dossierId ? snapshot.dossiers.get(draft.dossierId) : undefined;
      const out = classifyNoReturnsVatDraft({
        scheme: schemeOnDay,
        draftKind: draft.kind as ProposalKind,
        dossierKind: (dossier?.kind as DossierKind | undefined) ?? null,
        creditedBooking: dossier?.creditedBooking ?? null,
        lines: draft.lines,
        accountOf,
        periodEndedAt: period?.endsOn ?? null,
        currentScheme: vatSchemeOfFiling(adminVat.vatFiling),
      });
      notes.push(...out.lookReasons);
      readyNotes.push(...out.readyNotes);
    }
  }

  if (draft.origin?.kind === 'answer' && draft.origin.answer === 'vat') {
    if (adminVat.vatFiling === 'unity') {
      notes.push({ code: 'vat_unity' });
    } else if (adminVat.vatCashScheme) {
      const period = draft.origin.vatPeriod;
      const span = period ? periodRange(period) : null;
      const periodScheme = span
        ? vatSchemeForRange(schemes, span.from, span.to, adminVat.vatFiling)
        : vatSchemeOfFiling(adminVat.vatFiling);
      if (!isNoVatScheme(periodScheme)) {
        if (!period || !snapshot.referenceVat5g?.has(`${draft.adminId}\0${period}`)) {
          notes.push({ code: 'vat_cash_scheme' });
        }
      }
    }
  }

  return { notes, readyNotes };
}
