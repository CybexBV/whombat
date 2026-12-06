/**
 * Finance's settings as commands (docs/architecture/finance.md): the switch, administrations, their chart of accounts
 * and bank accounts (closed months are in `periods.ts`). A change to an administration or its chart goes up one version
 * and is refused against an older one (`stale`, with the administration as it is now); what changed is kept in
 * `finance_admin_changes` with the day it counts from (today for VAT settings and the chart, unless the person says
 * an earlier day: never a later one). Events carry ids, counts and versions only.
 */
import {
  type AccountRole,
  FINANCE_ADMINISTRATIONS_MAX,
  FinanceAccountInput,
  FinanceAdministrationCreateBody,
  FinanceAdministrationId,
  FinanceAdministrationInput,
  FinanceBankAccountUpsertBody,
  FinanceChartTemplateId,
  FinanceDate,
  type FinanceLeftBehindBalance,
  type FormKind,
  type JsonObject,
  type JsonValue,
  newId,
  type VatFiling,
} from '@whombat/core';
import {
  addDays,
  chartTemplate,
  FORM_SPECIFIC_ROLES,
  isAllowedDeadlineYear,
  isCalendarDate,
  MULTI_ROLES,
  planDefaultRoles,
  ROLE_ACCOUNT_TYPES,
  roleFitsAccountType,
  rolesFor,
  stripRolesFor,
  templateAccountsToAdd,
  templateForForm,
  vatFilingFromSchemes,
} from '@whombat/core/finance';
import { and, count, eq, inArray, isNotNull, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeBankAccounts,
  financeBankStatements,
  financeEntries,
  financeImports,
  financeLines,
  financeModule,
  financeOpeningGaps,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, badRequest, conflict, notFound } from '../../lib/errors';
import {
  askAccounts,
  askAddAdministration,
  askBankAccount,
  askUpdateAdministration,
} from '../assistant/cards';
import { closeOwnAccountQuestionsNow } from '../bank/own-accounts';
import {
  LEFT_BEHIND_BALANCE_ROLES,
  leftBehindAccountBalances,
  supersedeUnfittingAnswerDrafts,
} from '../booking/answers';
import { reopenBankLinesForMatching } from '../booking/bank-lines';
import { reopenDossiersForDrafting } from '../booking/dossiers';
import { markLearnedDefaultsCaughtUp } from '../booking/learned-update-redraft';
import { redraftForSchemeChange } from '../booking/vat-redraft';
import { normalizeIban } from '../counterparties';
import { dayIn } from '../dates';
import { reopenBeforeStartDossiers } from '../documents/before-start';
import { routeWaitingAgainAfter } from '../documents/route-again';
import { defaultIcpKorColumns, HOME_REFRESH_ADMIN_FIELDS, resolveIcpKorSettings } from '../icp-settings';
import {
  financeCommand,
  financeError,
  publishFinanceChanged,
  staleError,
  stopFinanceDownloads,
} from '../module';
import {
  allowedTemplateRoles,
  NEW_RELEASE_B_ROLES,
  RECEIPT_ROLES,
  resolveAccountSave,
  roleVisibleTo,
  savedRevenueKind,
} from '../roles';
import { storeSettledPeriods } from '../vat-filing/refresh';
import {
  loadAdminVatSchemes,
  replaceVatSchemes,
  resolveVatSchemesOnCreate,
  resolveVatSchemesOnUpdate,
} from '../vat-schemes';
import {
  type AccountRow,
  type AdministrationRow,
  toFinanceAdministration,
  toFinanceBankAccount,
} from '../views';
import {
  closedMonthLine,
  mappedAccountIds,
  mayAssignInClosedMonth,
  refuseBankingVatAccounts,
  refuseReclassifyingClosedMonths,
  refuseRewritingReports,
  refuseRoleVatAccounts,
  refuseUnbankingMappedAccounts,
} from './chart-guards';
import { enableFinanceModuleInTx } from './enable';
import { refuseWhileYearEndSaved } from './year-end';

export { closedMonthLine, mayAssignInClosedMonth };

/** The fields of an administration whose change counts from a day: they decide how bookings and returns are made. */
const DATED_FIELDS = new Set([
  'vatPeriod',
  'vatId',
  'vatTaxNumber',
  'vatFiling',
  'icpPeriod',
  'icpYearlyPermit',
  'icpYearlyPermitDue',
  'euKor',
  'euKorCountries',
  'distanceSalesForeignVat',
  'distanceSalesOptedForeign',
]);

const UNTOUCHED_LEGAL_FORMS = new Set(['', 'B.V.', 'Eenmanszaak']);

/** Standard free-text legal form for a confirmed `formKind` (empty for `other`, where the owner types their own). */
export function defaultLegalFormFor(formKind: FormKind): string | null {
  if (formKind === 'bv') return 'B.V.';
  if (formKind === 'eenmanszaak') return 'Eenmanszaak';
  return null;
}

/**
 * Resolves free-text `legalForm` when `formKind` is confirmed or changed without an explicit `legalForm`:
 * custom text (like `V.O.F.`) stays as typed; empty or an untouched standard default takes the confirmed form's words
 * (and clears for `other`).
 */
export function resolveLegalFormForKind(
  currentLegalForm: string | null | undefined,
  nextFormKind: FormKind | null | undefined,
  explicitLegalForm: string | null | undefined,
): string | null | undefined {
  if (explicitLegalForm !== undefined || !nextFormKind) return explicitLegalForm;
  const trimmed = (currentLegalForm ?? '').trim();
  return UNTOUCHED_LEGAL_FORMS.has(trimmed) ? defaultLegalFormFor(nextFormKind) : undefined;
}

/** The fields of an administration that stay as they are once something is booked. */
const BOOKED_FIELDS = new Set(['baseCurrency', 'fiscalYearStartMonth', 'startDate']);

const OPENING_KINDS = ['xaf', 'opening_csv'];

/**
 * An import of the opening balance into the books that hasn't finished: one that runs, or a part of the opening (its
 * balances or its open items) an import posted only partly (`finance_opening_gaps`). That record stays, whatever the
 * import's status says later (a new preview of the file makes it `previewed` again, and its entries stay), until an
 * import of that same part posts its last range: an import of the other part finishing leaves it. Until then the books
 * hold half an opening.
 */
export async function unfinishedOpeningImport(
  tx: Tx,
  adminId: string,
): Promise<{ importId: string; part: string | null } | null> {
  const [running] = await tx
    .select({ id: financeImports.id })
    .from(financeImports)
    .where(
      and(
        eq(financeImports.adminId, adminId),
        eq(financeImports.target, 'books'),
        inArray(financeImports.kind, OPENING_KINDS),
        eq(financeImports.status, 'running'),
      ),
    )
    .limit(1);
  if (running) return { importId: running.id, part: null };
  const [gap] = await tx
    .select({ importId: financeOpeningGaps.importId, part: financeOpeningGaps.part })
    .from(financeOpeningGaps)
    .where(eq(financeOpeningGaps.adminId, adminId))
    .orderBy(financeOpeningGaps.part)
    .limit(1);
  return gap ?? null;
}

export async function refuseWhileOpeningUnfinished(tx: Tx, adminId: string): Promise<void> {
  const unfinished = await unfinishedOpeningImport(tx, adminId);
  if (unfinished)
    throw financeError(
      'import_unfinished',
      'An import of the opening balance hasn’t finished. Run it again to the end first.',
      { importId: unfinished.importId, ...(unfinished.part ? { part: unfinished.part } : {}) },
    );
}

const today = (ctx: Pick<ApplyContext, 'now' | 'burrow'>) => dayIn(ctx.now, ctx.burrow.timeZone);

/**
 * The day a change counts from, never after today: a change acts as soon as it is saved (routing, VAT and reports read
 * the settings as they are now), so a later day would be a promise nothing keeps. The owner saves it on that day.
 */
function countsFrom(ctx: Pick<ApplyContext, 'now' | 'burrow'>, day: string | undefined): string {
  const now = today(ctx);
  if (day && day > now)
    throw badRequest('A change counts from today or an earlier day. Save it on the day it starts.');
  return day ?? now;
}

/** An administration of this burrow, locked for the change. */
export async function lockAdministration(tx: Tx, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)))
    .for('update');
  if (!row) throw notFound('Administration');
  return row;
}

async function checkVersion(
  tx: Tx,
  row: AdministrationRow,
  expected: number,
  protocolMinor?: number,
): Promise<void> {
  if (row.version !== expected) {
    const schemes = await loadAdminVatSchemes(tx, row);
    throw staleError(toFinanceAdministration(row, protocolMinor, schemes) as unknown as JsonObject);
  }
}

async function recordChange(
  tx: Tx,
  ctx: ApplyContext,
  admin: { id: string },
  version: number,
  changed: Record<string, { from: JsonValue; to: JsonValue }>,
  effectiveFrom: string | null,
): Promise<void> {
  await tx.insert(financeAdminChanges).values({
    id: newId('financeAdminChange'),
    burrowId: ctx.burrow.id,
    adminId: admin.id,
    version,
    effectiveFrom,
    changed: changed as JsonObject,
    at: ctx.now,
    by: ctx.actor.id,
  });
}

async function bumpVersion(
  tx: Tx,
  ctx: ApplyContext,
  row: AdministrationRow,
  also: { chartTemplate?: string; skippedRoles?: string[] } = {},
): Promise<AdministrationRow> {
  const [updated] = await tx
    .update(financeAdministrations)
    .set({ ...also, version: row.version + 1, updatedAt: ctx.now })
    .where(eq(financeAdministrations.id, row.id))
    .returning();
  if (!updated) throw notFound('Administration');
  return updated;
}

/**
 * A chart change Finance makes while doing what the owner asked (a receipt's account added, the cash box's role given):
 * the business's version goes up and the change is in its history, as for the owner's own chart changes.
 */
export async function recordChartChange(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  changed: Record<string, { from: JsonValue; to: JsonValue }>,
): Promise<AdministrationRow> {
  const admin = await lockAdministration(tx, ctx.burrow.id, adminId);
  const updated = await bumpVersion(tx, ctx, admin);
  await recordChange(tx, ctx, admin, updated.version, changed, today(ctx));
  return updated;
}

/** Inserts accounts into an administration's chart. */
async function insertAccounts(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  accounts: readonly z.output<typeof FinanceAccountInput>[],
): Promise<AccountRow[]> {
  if (accounts.length === 0) return [];
  return tx
    .insert(financeAccounts)
    .values(
      accounts.map((a) => ({
        id: newId('financeAccount'),
        burrowId: ctx.burrow.id,
        adminId,
        code: a.code,
        name: a.name,
        type: a.type,
        rgsCode: a.rgsCode,
        revenueKind: a.revenueKind ?? null,
        defaultVatCode: a.defaultVatCode,
        role: a.role,
        activeFrom: a.activeFrom,
        activeUntil: a.activeUntil,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })),
    )
    .returning();
}

const templateInputs = (
  id: z.output<typeof FinanceChartTemplateId>,
  existing: Pick<AccountRow, 'code' | 'role'>[],
  allowedRoles: ReadonlySet<AccountRole>,
) =>
  templateAccountsToAdd(
    existing.map((a) => ({ code: a.code, role: a.role as never })),
    chartTemplate(id),
    allowedRoles,
  ).map((a) => ({
    code: a.code,
    name: a.name,
    type: a.type,
    rgsCode: null,
    defaultVatCode: a.defaultVatCode,
    role: a.role,
    activeFrom: null,
    activeUntil: null,
  }));

/* The switch ---------------------------------------------------------------------------------------------------- */

export const financeSetEnabled = financeCommand({
  name: 'finance_set_enabled',
  schema: z.object({ enabled: z.boolean() }),
  whileOff: true,
  async apply(tx, ctx, input, { ownerId }) {
    if (input.enabled) {
      await enableFinanceModuleInTx(tx, ctx, ownerId);
      return { enabled: true };
    }
    await tx
      .insert(financeModule)
      .values({
        burrowId: ctx.burrow.id,
        enabled: false,
        changedAt: ctx.now,
        changedBy: ctx.actor.id,
      })
      .onConflictDoUpdate({
        target: financeModule.burrowId,
        set: { enabled: false, changedAt: ctx.now, changedBy: ctx.actor.id },
      });
    await ctx.emit({
      type: 'finance.enabled',
      kind: 'System',
      text: null,
      where: null,
      payload: { enabled: false },
    });
    publishFinanceChanged(ctx, ownerId, null, ['module']);
    // A document still downloading stops: from the switch-off on, nothing of Finance leaves the box.
    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => stopFinanceDownloads(services, burrowId));
    return { enabled: false };
  },
});

/* Administrations ----------------------------------------------------------------------------------------------- */

async function nameTaken(tx: Tx, burrowId: string, name: string, except: string | null): Promise<boolean> {
  const [row] = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.burrowId, burrowId),
        eq(financeAdministrations.name, name),
        ...(except ? [ne(financeAdministrations.id, except)] : []),
      ),
    );
  return Boolean(row);
}

export const financeCreateAdministration = financeCommand({
  name: 'finance_create_administration',
  schema: FinanceAdministrationCreateBody,
  assistant: askAddAdministration,
  async apply(tx, ctx, input, { ownerId }) {
    const burrowId = ctx.burrow.id;
    const [have] = await tx
      .select({ n: count() })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId));
    if ((have?.n ?? 0) >= FINANCE_ADMINISTRATIONS_MAX)
      throw conflict(`Finance keeps at most ${FINANCE_ADMINISTRATIONS_MAX} administrations.`);
    if (await nameTaken(tx, burrowId, input.name, null))
      throw financeError('name_taken', 'Another administration has that name.');
    if (input.endedOn !== undefined && input.endedOn !== null) {
      if (!isCalendarDate(input.endedOn) || !isAllowedDeadlineYear(Number(input.endedOn.slice(0, 4))))
        throw badRequest('The stopped-on date isn’t a real calendar date.');
    }
    const { chart: rawChart, vatSchemes: inputVatSchemes, ...facts } = input;
    const resolvedSchemes = resolveVatSchemesOnCreate({
      startDate: facts.startDate,
      vatFiling: facts.vatFiling ?? null,
      vatSchemes: inputVatSchemes,
      today: today(ctx),
    });
    const formKind = facts.formKind ?? null;
    // Keep explicit empty-chart creation; otherwise always pick the template matching this business's legal form,
    // so an older app sending `nl_small_business` on a new eenmanszaak never adds BV-only accounts.
    const chart = rawChart === 'empty' ? 'empty' : templateForForm(formKind);
    const adjustedLegalForm = resolveLegalFormForKind(facts.legalForm, formKind, undefined);
    const legalForm = adjustedLegalForm !== undefined ? adjustedLegalForm : facts.legalForm;
    const [row] = await tx
      .insert(financeAdministrations)
      .values({
        id: newId('financeAdministration'),
        burrowId,
        ...facts,
        ...defaultIcpKorColumns(facts),
        endedOn: facts.endedOn ?? null,
        legalForm,
        formKind,
        vatFiling: resolvedSchemes.vatFiling,
        vatCashScheme: facts.vatCashScheme ?? false,
        skippedRoles: facts.skippedRoles ?? [],
        // Its drafts are all made by this release: there is no older release's draft to catch up.
        vatSchemesCaughtUpAt: ctx.now,
        ledgerOfRecord: { kind: 'whombat' },
        chartTemplate: chart === 'empty' ? null : chart,
        status: 'active',
        version: 1,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
    if (!row) throw new Error('administration not stored');
    await markLearnedDefaultsCaughtUp(tx, row.id, ctx.now);
    if (resolvedSchemes.periods.length > 0) {
      await replaceVatSchemes(tx, burrowId, row.id, resolvedSchemes.periods, ctx.now);
    }
    const rolesReady = await ctx.services.newerAutomations.financeRolesReady();
    const accounts =
      chart === 'empty'
        ? []
        : await insertAccounts(
            tx,
            ctx,
            row.id,
            templateInputs(chart, [], allowedTemplateRoles(formKind, rolesReady)),
          );
    await ctx.emit({
      type: 'finance.administration_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: row.id, version: row.version, created: true, accounts: accounts.length },
    });
    // Invoices waiting for a business may be this one's.
    routeWaitingAgainAfter(ctx);
    publishFinanceChanged(ctx, ownerId, row.id, ['administrations', 'accounts']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return row;
  },
});

/** What routing reads of a business: a change to one routes the invoices that wait for a business again. */
const ROUTING_FIELDS: ReadonlySet<string> = new Set([
  'legalName',
  'legalForm',
  'formerNames',
  'tradeNames',
  'vatId',
  'vatTaxNumber',
  'registrationId',
  'addresses',
  'matchByAddress',
  'endedOn',
]);

export const financeUpdateAdministration = financeCommand({
  name: 'finance_update_administration',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    expectedVersion: z.number().int().min(1),
    changes: FinanceAdministrationInput.partial(),
    effectiveFrom: FinanceDate.optional(),
    /** The saving app's session minor (absent for the assistant or tests). */
    protocolMinor: z.number().int().min(0).optional(),
  }),
  assistant: askUpdateAdministration,
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    await checkVersion(tx, row, input.expectedVersion, input.protocolMinor);
    const existingSchemes = await loadAdminVatSchemes(tx, row);
    const { vatSchemes: inputVatSchemes, ...restChanges } = input.changes;
    if (restChanges.endedOn !== undefined && restChanges.endedOn !== null) {
      if (
        !isCalendarDate(restChanges.endedOn) ||
        !isAllowedDeadlineYear(Number(restChanges.endedOn.slice(0, 4)))
      )
        throw badRequest('The stopped-on date isn’t a real calendar date.');
    }
    const nextChanges = { ...restChanges, ...resolveIcpKorSettings(row, restChanges) };
    // Free-text legalForm rule: untouched default or empty takes the confirmed form's words (cleared for Other).
    if (nextChanges.formKind !== undefined && nextChanges.formKind !== row.formKind) {
      const autoLegalForm = resolveLegalFormForKind(
        row.legalForm,
        nextChanges.formKind,
        nextChanges.legalForm,
      );
      if (autoLegalForm !== undefined) nextChanges.legalForm = autoLegalForm;
      // Changing the legal form clears skipped roles unless this update explicitly supplied a new list.
      if (nextChanges.skippedRoles === undefined && (row.skippedRoles?.length ?? 0) > 0) {
        nextChanges.skippedRoles = [];
      }
    }
    // Preserve any hidden future roles stored in skippedRoles when updating skippedRoles without changing the form.
    if (nextChanges.skippedRoles !== undefined) {
      const hidden =
        nextChanges.formKind !== undefined && nextChanges.formKind !== row.formKind
          ? []
          : (row.skippedRoles ?? []).filter((r) => !roleVisibleTo(r, input.protocolMinor));
      nextChanges.skippedRoles = [...new Set([...hidden, ...nextChanges.skippedRoles])] as AccountRole[];
    }
    const nowDay = today(ctx);
    const nextStartDate = nextChanges.startDate ?? row.startDate;
    // A business set up ahead of its first day may say its scheme counts from that day.
    const explicitFrom =
      input.effectiveFrom === undefined
        ? undefined
        : input.effectiveFrom === nextStartDate
          ? input.effectiveFrom
          : countsFrom(ctx, input.effectiveFrom);
    const schemeResolution = await resolveVatSchemesOnUpdate(tx, row, existingSchemes, {
      nextStartDate,
      nextVatFiling: nextChanges.vatFiling as VatFiling | null | undefined,
      nextVatSchemes: inputVatSchemes,
      explicitEffectiveFrom: explicitFrom,
      today: nowDay,
      protocolMinor: input.protocolMinor,
    });
    if (schemeResolution.syncedVatFiling !== undefined) {
      nextChanges.vatFiling = schemeResolution.syncedVatFiling;
    } else if (nextChanges.vatFiling === undefined && row.vatFiling !== null) {
      // The mirror older runtimes read follows the dated schemes (rebuilt from history after a rollback).
      const mirrored = vatFilingFromSchemes(row.vatFiling as VatFiling, existingSchemes);
      if (mirrored !== row.vatFiling) nextChanges.vatFiling = mirrored;
    }
    const current = toFinanceAdministration(row, undefined, existingSchemes) as unknown as Record<
      string,
      JsonValue
    >;
    // Compare against the full stored skippedRoles (including hidden ones) so no spurious diff appears.
    current.skippedRoles = (row.skippedRoles ?? []) as JsonValue;
    const changed: Record<string, { from: JsonValue; to: JsonValue }> = {};
    for (const [field, to] of Object.entries(nextChanges)) {
      if (to === undefined) continue;
      const from = current[field] ?? null;
      if (JSON.stringify(from) !== JSON.stringify(to)) changed[field] = { from, to: to as JsonValue };
    }
    const schemesChanged =
      schemeResolution.periods !== null &&
      JSON.stringify(existingSchemes) !== JSON.stringify(schemeResolution.periods);
    if (schemesChanged) {
      changed.vatSchemes = {
        from: existingSchemes as unknown as JsonValue,
        to: schemeResolution.periods as unknown as JsonValue,
      };
    }
    if (Object.keys(changed).length === 0) {
      return { administration: row, vatSchemes: existingSchemes, freedAnswerDrafts: 0, redraftedDrafts: 0 };
    }
    if (changed.name && (await nameTaken(tx, ctx.burrow.id, nextChanges.name as string, row.id)))
      throw financeError('name_taken', 'Another administration has that name.');
    // The books' currency, their years and their first day are what every entry was booked in: an opening balance is
    // posted on the first day, and a new first day would let a second one be posted beside it.
    if (changed.baseCurrency || changed.fiscalYearStartMonth || changed.startDate) {
      const [booked] = await tx
        .select({ id: financeEntries.id })
        .from(financeEntries)
        .where(eq(financeEntries.adminId, row.id))
        .limit(1);
      if (booked)
        throw financeError(
          'in_use',
          changed.baseCurrency
            ? 'The base currency can’t change once something is booked.'
            : changed.fiscalYearStartMonth
              ? 'The month the fiscal year starts in can’t change once something is booked.'
              : 'The first day of the books can’t change once something is booked.',
          { field: Object.keys(changed).find((f) => BOOKED_FIELDS.has(f)) ?? null },
        );
      // An opening import that runs posts on the first day it was planned with.
      if (changed.startDate) await refuseWhileOpeningUnfinished(tx, row.id);
      // Saved year-end answers belong to the years and the currency as they are.
      await refuseWhileYearEndSaved(tx, row, {
        baseCurrency: changed.baseCurrency !== undefined,
        fiscalYearStartMonth: changed.fiscalYearStartMonth !== undefined,
        startDate: changed.startDate ? (nextChanges.startDate as string) : undefined,
      });
    }
    const dated = Object.keys(changed).some((f) => DATED_FIELDS.has(f));
    const from = schemeResolution.schemeEffectiveFrom ?? (dated ? (explicitFrom ?? nowDay) : null);
    // Settlements booked by hand keep the VAT period they count for under the cadence that held so far.
    if (changed.vatPeriod) await storeSettledPeriods(tx, ctx, row.id);
    const [updated] = await tx
      .update(financeAdministrations)
      .set({ ...nextChanges, version: row.version + 1, updatedAt: ctx.now })
      .where(eq(financeAdministrations.id, row.id))
      .returning();
    if (!updated) throw notFound('Administration');
    const finalSchemes = schemeResolution.periods ?? existingSchemes;
    if (schemesChanged || (schemeResolution.periods !== null && existingSchemes.length === 0)) {
      await replaceVatSchemes(tx, ctx.burrow.id, row.id, finalSchemes, ctx.now);
    }
    // Purchase drafts nobody changed follow the scheme of their day.
    const redraftedDrafts =
      schemesChanged || changed.vatFiling
        ? await redraftForSchemeChange(
            tx,
            ctx,
            ownerId,
            row.id,
            { schemes: existingSchemes, vatFiling: (row.vatFiling as VatFiling | null) ?? null },
            { schemes: finalSchemes, vatFiling: (updated.vatFiling as VatFiling | null) ?? null },
          )
        : 0;
    // When a business's legal form is confirmed or changed on a non-empty chart, apply the chart template's standard
    // accounts for any missing strip roles automatically so the owner never has to pick account roles.
    let rolesApplied = false;
    let adminAccountsAfterForm: AccountRow[] | null = null;
    if (changed.formKind && updated.formKind) {
      const formKind = updated.formKind as FormKind;
      adminAccountsAfterForm = await tx
        .select()
        .from(financeAccounts)
        .where(eq(financeAccounts.adminId, row.id));
      if (adminAccountsAfterForm.length > 0 || updated.chartTemplate !== null) {
        const rolesReady = await ctx.services.newerAutomations.financeRolesReady();
        const allowed = allowedTemplateRoles(formKind, rolesReady);
        const skipped = new Set(updated.skippedRoles ?? []);
        const targetRoles = stripRolesFor(formKind).filter(
          (r) => allowed.has(r) && !skipped.has(r) && roleVisibleTo(r, input.protocolMinor),
        );
        if (targetRoles.length > 0) {
          const accountIds = adminAccountsAfterForm.map((a) => a.id);
          const assetIds = adminAccountsAfterForm.filter((a) => a.type === 'asset').map((a) => a.id);
          const [mappedIds, vatBlockedRows] = await Promise.all([
            mappedAccountIds(tx, row.id, accountIds),
            assetIds.length === 0
              ? []
              : tx
                  .selectDistinct({ accountId: financeLines.accountId })
                  .from(financeLines)
                  .where(
                    and(
                      eq(financeLines.adminId, row.id),
                      inArray(financeLines.accountId, assetIds),
                      or(
                        and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
                        isNotNull(financeLines.vatBase),
                      ),
                    ),
                  ),
          ]);
          const vatBlockedIds = new Set(vatBlockedRows.map((r) => r.accountId));
          const bankMappedCodes = new Set(
            adminAccountsAfterForm.filter((a) => mappedIds.has(a.id)).map((a) => a.code),
          );
          const vatBlockedCodes = new Set(
            adminAccountsAfterForm.filter((a) => vatBlockedIds.has(a.id)).map((a) => a.code),
          );
          const plan = planDefaultRoles({
            formKind,
            roles: targetRoles,
            accounts: adminAccountsAfterForm.map((a) => ({
              code: a.code,
              name: a.name,
              type: a.type as AccountRow['type'] & ('asset' | 'liability' | 'equity' | 'revenue' | 'expense'),
              role: (a.role as AccountRole | null) ?? null,
            })),
            bankMappedCodes,
            vatBlockedCodes,
          });
          if (plan.length > 0) {
            rolesApplied = true;
            const toInsert: z.output<typeof FinanceAccountInput>[] = [];
            for (const step of plan) {
              if (step.kind === 'assign') {
                await tx
                  .update(financeAccounts)
                  .set({ role: step.role, updatedAt: ctx.now })
                  .where(and(eq(financeAccounts.adminId, row.id), eq(financeAccounts.code, step.code)));
                changed[`accounts.${step.code}`] = { from: { role: null }, to: { role: step.role } };
              } else {
                const accountInput: z.output<typeof FinanceAccountInput> = {
                  code: step.code,
                  name: step.name,
                  type: step.type,
                  rgsCode: null,
                  defaultVatCode: step.defaultVatCode,
                  role: step.role,
                  activeFrom: null,
                  activeUntil: null,
                };
                toInsert.push(accountInput);
                changed[`accounts.${step.code}`] = {
                  from: null,
                  to: accountInput as unknown as JsonValue,
                };
              }
            }
            if (toInsert.length > 0) await insertAccounts(tx, ctx, row.id, toInsert);
            adminAccountsAfterForm = await tx
              .select()
              .from(financeAccounts)
              .where(eq(financeAccounts.adminId, row.id));
          }
        }
      }
    }
    await recordChange(tx, ctx, row, updated.version, changed, from);
    // Moving the books' first day earlier opens `new` bank lines and `ready` dossiers in the newly open span, and brings
    // back what was set aside as before the books and is inside them now. That goes last: each that comes back ready is
    // handed to booking as it is saved, so the step before mustn't hand it over a second time. A stopped business opens
    // only up to its stop day; a document after it that comes back is routed again rather than drafted there.
    let routeAgain = Object.keys(changed).some((f) => ROUTING_FIELDS.has(f));
    if (changed.startDate && updated.startDate < row.startDate) {
      const dayBefore = addDays(row.startDate, -1);
      const openedRange = {
        from: updated.startDate,
        to: updated.endedOn && updated.endedOn < dayBefore ? updated.endedOn : dayBefore,
      };
      await reopenBankLinesForMatching(tx, ctx, row.id, openedRange);
      await reopenDossiersForDrafting(tx, ctx, row.id, openedRange);
      const back = await reopenBeforeStartDossiers(
        tx,
        ctx,
        ownerId,
        row.id,
        updated.startDate,
        updated.endedOn,
      );
      if (back.afterStop > 0) routeAgain = true;
    }
    // Clearing or moving `endedOn` later opens `new` bank lines in the newly open span for matching.
    if (
      changed.endedOn &&
      row.endedOn !== null &&
      (updated.endedOn === null || updated.endedOn > row.endedOn)
    ) {
      const openFrom = addDays(row.endedOn, 1);
      await reopenBankLinesForMatching(tx, ctx, row.id, {
        from: openFrom < updated.startDate ? updated.startDate : openFrom,
        to: updated.endedOn,
      });
    }
    // Changing the form supersedes unedited pending answer drafts that no longer fit.
    let freedAnswerDrafts = 0;
    if (changed.formKind) {
      const adminAccounts =
        adminAccountsAfterForm ??
        (await tx.select().from(financeAccounts).where(eq(financeAccounts.adminId, row.id)));
      freedAnswerDrafts = await supersedeUnfittingAnswerDrafts(
        tx,
        ctx,
        row.id,
        ownerId,
        (updated.formKind as FormKind | null) ?? null,
        adminAccounts,
      );
    }
    await ctx.emit({
      type: 'finance.administration_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: row.id,
        version: updated.version,
        fields: Object.keys(changed).length,
        ...(freedAnswerDrafts > 0 ? { freedAnswerDrafts } : {}),
        ...(redraftedDrafts > 0 ? { redraftedDrafts } : {}),
      },
    });
    const areas: ('administrations' | 'accounts' | 'bank' | 'reports')[] = changed.endedOn
      ? ['administrations', 'bank', 'reports']
      : ['administrations'];
    if (rolesApplied) areas.push('accounts');
    publishFinanceChanged(ctx, ownerId, row.id, areas);
    if (routeAgain) routeWaitingAgainAfter(ctx);
    if (Object.keys(changed).some((f) => HOME_REFRESH_ADMIN_FIELDS.has(f))) {
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { administration: updated, vatSchemes: finalSchemes, freedAnswerDrafts, redraftedDrafts };
  },
});

/* The chart of accounts ----------------------------------------------------------------------------------------- */

const ACCOUNT_FIELDS = [
  'name',
  'type',
  'rgsCode',
  'revenueKind',
  'defaultVatCode',
  'role',
  'activeFrom',
  'activeUntil',
] as const;

export const financeUpsertAccounts = financeCommand({
  name: 'finance_upsert_accounts',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    expectedVersion: z.number().int().min(1),
    accounts: z.array(FinanceAccountInput).min(1).max(200),
    effectiveFrom: FinanceDate.optional(),
    /** The saving app's session minor (absent for the assistant or tests): a role it can't see stays as stored. */
    protocolMinor: z.number().int().min(0).optional(),
  }),
  assistant: askAccounts,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    await checkVersion(tx, admin, input.expectedVersion, input.protocolMinor);
    const from = countsFrom(ctx, input.effectiveFrom);
    const codes = input.accounts.map((a) => a.code);
    if (new Set(codes).size !== codes.length) throw badRequest('Each account code may appear once.');
    for (const a of input.accounts)
      if (a.activeFrom && a.activeUntil && a.activeUntil < a.activeFrom)
        throw badRequest(`Account ${a.code} closes before it opens.`);
    const existing = await tx.select().from(financeAccounts).where(eq(financeAccounts.adminId, admin.id));
    const byCode = new Map(existing.map((a) => [a.code, a]));
    // Before any diff or check: keep a stored role the saving app or this runtime doesn't know when the save sends
    // none, and refuse replacing that role or changing that account's type.
    const accounts = input.accounts.map((a) => {
      const before = byCode.get(a.code);
      const revenueKind = savedRevenueKind(a.revenueKind, before, input.protocolMinor);
      return { raw: a, ...resolveAccountSave({ ...a, revenueKind }, before, input.protocolMinor) };
    });
    // Check release gate, account type and legal form whenever a role is being given/changed or an account's type changes.
    // Renaming or closing an existing account that already holds an odd role is never refused.
    let rolesReady: boolean | null = null;
    let receiptsReady: boolean | null = null;
    const adminFormKind = (admin.formKind as FormKind | null) ?? null;
    const allowedForForm = new Set(rolesFor(adminFormKind));
    for (const { account: a } of accounts) {
      const before = byCode.get(a.code);
      const roleChanged = !before || before.role !== a.role;
      const typeChanged = Boolean(before && before.type !== a.type);
      if (a.role === null || (!roleChanged && !typeChanged)) continue;
      if (roleChanged && RECEIPT_ROLES.has(a.role)) {
        // The cash box's role waits for its own release's marker, not release B's.
        receiptsReady ??= await ctx.services.newerAutomations.financeReceiptsReady();
        if (!receiptsReady) {
          throw financeError('not_built', 'This role comes with the next update.', {
            reason: 'roles_not_ready',
            accountCode: a.code,
            role: a.role,
          });
        }
      }
      if (roleChanged && NEW_RELEASE_B_ROLES.has(a.role)) {
        rolesReady ??= await ctx.services.newerAutomations.financeRolesReady();
        if (!rolesReady) {
          throw financeError('not_built', 'This role comes with the next update.', {
            reason: 'roles_not_ready',
            accountCode: a.code,
            role: a.role,
          });
        }
      }
      if (!roleFitsAccountType(a.role as AccountRole, a.type)) {
        throw new ApiError('bad_request', `An account of kind ${a.type} can’t hold the ${a.role} role.`, {
          details: {
            code: 'invalid_role',
            reason: 'role_account_type',
            accountCode: a.code,
            role: a.role,
            type: a.type,
            allowedTypes: [...(ROLE_ACCOUNT_TYPES[a.role as AccountRole] ?? [])],
          },
        });
      }
      if (adminFormKind === null && FORM_SPECIFIC_ROLES.has(a.role as AccountRole)) {
        throw financeError('in_use', 'Confirm this business’s legal form first before setting this role.', {
          reason: 'form_unconfirmed',
          accountCode: a.code,
          role: a.role,
        });
      }
      if (!allowedForForm.has(a.role as AccountRole)) {
        throw new ApiError('bad_request', 'This role isn’t used for this business’s legal form.', {
          details: {
            code: 'invalid_role',
            reason: 'role_not_for_form',
            accountCode: a.code,
            role: a.role,
            formKind: adminFormKind,
          },
        });
      }
    }
    // One account per role (a bank account may be several): the chart as it will be, checked before writing.
    const roleOf = new Map(existing.map((a) => [a.code, a.role]));
    for (const { account } of accounts) roleOf.set(account.code, account.role);
    const seen = new Map<string, string>();
    for (const [code, role] of roleOf) {
      if (!role || MULTI_ROLES.has(role as never)) continue;
      const other = seen.get(role);
      if (other)
        throw financeError('role_taken', 'Another account plays that role already.', {
          role,
          accountCode: other,
        });
      seen.set(role, code);
    }
    const changed: Record<string, { from: JsonValue; to: JsonValue }> = {};
    const added: z.output<typeof FinanceAccountInput>[] = [];
    const saved: AccountRow[] = [];
    const edits = accounts.flatMap(({ raw, account: a }) => {
      const before = byCode.get(a.code);
      if (!before) {
        added.push(raw);
        return [];
      }
      const diff = ACCOUNT_FIELDS.filter((f) => (before[f] ?? null) !== (a[f] ?? null));
      return diff.length === 0 ? [] : [{ a, before, diff }];
    });
    const reclassified = edits.filter((e) => e.diff.includes('type') || e.diff.includes('role'));
    const reclassifiedEdits = reclassified.map((e) => ({
      before: e.before,
      type: e.a.type,
      role: e.a.role ?? null,
    }));
    await refuseUnbankingMappedAccounts(tx, admin.id, reclassifiedEdits);
    await refuseRewritingReports(tx, ctx, admin, reclassifiedEdits);
    // An account given the bank role becomes the bank, and one losing it stops being the bank, unless a bank account is
    // booked on it either way.
    const bankMoves = reclassified.filter((e) => (e.a.role === 'bank') !== (e.before.role === 'bank'));
    const mapped = await mappedAccountIds(
      tx,
      admin.id,
      bankMoves.map((e) => e.before.id),
    );
    const moving = bankMoves.filter((e) => !mapped.has(e.before.id));
    await refuseBankingVatAccounts(
      tx,
      admin.id,
      moving.filter((e) => e.a.role === 'bank').map((e) => e.before),
      'role',
    );
    await refuseBankingVatAccounts(
      tx,
      admin.id,
      moving.filter((e) => e.a.role !== 'bank').map((e) => e.before),
      'role',
      false,
    );
    await refuseRoleVatAccounts(tx, admin.id, reclassifiedEdits);
    await refuseReclassifyingClosedMonths(
      tx,
      admin.id,
      reclassifiedEdits.filter((e) => !mayAssignInClosedMonth(e)).map((e) => e.before),
    );
    const losingBalanceWatch = edits.flatMap(({ a, before }) =>
      before.role && LEFT_BEHIND_BALANCE_ROLES.has(before.role as AccountRole) && a.role !== before.role
        ? [{ accountId: before.id, code: before.code, name: a.name, role: before.role as AccountRole }]
        : [],
    );
    const leftBehindBalances = await leftBehindAccountBalances(tx, admin.id, losingBalanceWatch);
    // Roles are unique per administration, so two accounts swapping one in a single save let go of theirs first.
    const roleMoves = edits.filter((e) => e.diff.includes('role') && e.before.role !== null);
    if (roleMoves.length > 0)
      await tx
        .update(financeAccounts)
        .set({ role: null })
        .where(
          inArray(
            financeAccounts.id,
            roleMoves.map((e) => e.before.id),
          ),
        );
    for (const a of added) changed[`accounts.${a.code}`] = { from: null, to: a as unknown as JsonValue };
    for (const { a, before, diff } of edits) {
      const set = Object.fromEntries(diff.map((f) => [f, a[f]]));
      const [row] = await tx
        .update(financeAccounts)
        .set({ ...set, updatedAt: ctx.now })
        .where(eq(financeAccounts.id, before.id))
        .returning();
      if (row) saved.push(row);
      changed[`accounts.${a.code}`] = {
        from: Object.fromEntries(diff.map((f) => [f, before[f] ?? null])) as JsonValue,
        to: set as JsonValue,
      };
    }
    saved.push(...(await insertAccounts(tx, ctx, admin.id, added)));
    if (saved.length === 0)
      return {
        administration: admin,
        accounts: [] as AccountRow[],
        freedAnswerDrafts: 0,
        leftBehindBalances: [] as FinanceLeftBehindBalance[],
      };
    // Setting a skipped role on an account clears its skip.
    const newlySetRoles = new Set(saved.flatMap((a) => (a.role ? [a.role] : [])));
    const beforeSkipped = admin.skippedRoles ?? [];
    const nextSkipped = beforeSkipped.filter((r) => !newlySetRoles.has(r));
    const skippedChanged = nextSkipped.length !== beforeSkipped.length;
    const updated = await bumpVersion(tx, ctx, admin, skippedChanged ? { skippedRoles: nextSkipped } : {});
    if (skippedChanged) changed.skippedRoles = { from: beforeSkipped, to: nextSkipped };
    await recordChange(tx, ctx, admin, updated.version, changed, from);
    // Answers follow the chart: supersede unedited pending answer / own-transfer drafts that no longer fit.
    const allAccountsNow = await tx
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, admin.id));
    const freedAnswerDrafts = await supersedeUnfittingAnswerDrafts(
      tx,
      ctx,
      admin.id,
      ownerId,
      adminFormKind,
      allAccountsNow,
    );
    await ctx.emit({
      type: 'finance.account_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        version: updated.version,
        added: added.length,
        changed: saved.length - added.length,
        ...(freedAnswerDrafts > 0 ? { freedAnswerDrafts } : {}),
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['accounts', 'administrations']);
    return {
      administration: updated,
      accounts: saved.sort((x, y) => x.code.localeCompare(y.code)),
      freedAnswerDrafts,
      leftBehindBalances,
    };
  },
});

export const financeApplyTemplate = financeCommand({
  name: 'finance_apply_chart_template',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    expectedVersion: z.number().int().min(1),
    template: FinanceChartTemplateId,
    effectiveFrom: FinanceDate.optional(),
    /** The saving app's session minor (absent for the assistant or tests). */
    protocolMinor: z.number().int().min(0).optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    await checkVersion(tx, admin, input.expectedVersion, input.protocolMinor);
    const from = countsFrom(ctx, input.effectiveFrom);
    const existing = await tx
      .select({ code: financeAccounts.code, role: financeAccounts.role })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, admin.id));
    const formKind = (admin.formKind as FormKind | null) ?? null;
    // Always resolve from the locked administration's form so an older app sending `nl_small_business` on an
    // eenmanszaak never adds BV-only accounts (0500, 0700, 1800, 9000).
    const resolvedTemplate = templateForForm(formKind);
    const rolesReady = await ctx.services.newerAutomations.financeRolesReady();
    const allowed = allowedTemplateRoles(formKind, rolesReady);
    const accounts = await insertAccounts(
      tx,
      ctx,
      admin.id,
      templateInputs(resolvedTemplate, existing, allowed),
    );
    if (accounts.length === 0) return { administration: admin, accounts };
    const addedRoles = new Set(accounts.flatMap((a) => (a.role ? [a.role] : [])));
    const beforeSkipped = admin.skippedRoles ?? [];
    const nextSkipped = beforeSkipped.filter((r) => !addedRoles.has(r));
    const skippedChanged = nextSkipped.length !== beforeSkipped.length;
    // A chart that started empty is now this template's; one that started from a template keeps that name.
    const updated = await bumpVersion(tx, ctx, admin, {
      ...(admin.chartTemplate ? {} : { chartTemplate: resolvedTemplate }),
      ...(skippedChanged ? { skippedRoles: nextSkipped } : {}),
    });
    await recordChange(
      tx,
      ctx,
      admin,
      updated.version,
      Object.fromEntries(
        accounts.map((a) => [`accounts.${a.code}`, { from: null, to: { name: a.name, type: a.type } }]),
      ),
      from,
    );
    await ctx.emit({
      type: 'finance.account_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, version: updated.version, added: accounts.length, changed: 0 },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['accounts', 'administrations']);
    return { administration: updated, accounts };
  },
});

/* Bank accounts ------------------------------------------------------------------------------------------------- */

/** A bank account as Finance shows it, with the code of the ledger account it is booked on. */
async function bankAccountNow(tx: Tx, adminId: string, id: string) {
  const [found] = await tx
    .select({ row: financeBankAccounts, accountCode: financeAccounts.code })
    .from(financeBankAccounts)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(and(eq(financeBankAccounts.id, id), eq(financeBankAccounts.adminId, adminId)));
  if (!found) throw notFound('Bank account');
  return toFinanceBankAccount(found.row, found.accountCode);
}

/**
 * A change to a bank account: refused as `stale` when it isn't the one the device showed any more, and as `in_use`
 * when it would change what its statements are, once it has some. Their lines were read in its currency from its IBAN
 * and are booked, and their drafts drafted, on its ledger account; a new IBAN, currency or ledger account would put
 * other facts behind them. Its name may change; for the rest the owner adds a new bank account.
 */
async function refuseBankAccountChange(
  tx: Tx,
  adminId: string,
  id: string,
  change: Pick<FinanceBankAccountUpsertBody, 'iban' | 'name' | 'currency' | 'accountCode' | 'expected'>,
): Promise<string> {
  const now = await bankAccountNow(tx, adminId, id);
  const seen = change.expected;
  if (
    seen &&
    (normalizeIban(seen.iban) !== now.iban ||
      seen.name !== now.name ||
      seen.currency !== now.currency ||
      seen.accountCode !== now.accountCode)
  )
    throw staleError(now as unknown as JsonObject);
  const field = (['iban', 'currency', 'accountCode'] as const).find((f) => change[f] !== now[f]);
  if (!field) return now.iban;
  const [statement] = await tx
    .select({ id: financeBankStatements.id })
    .from(financeBankStatements)
    .where(eq(financeBankStatements.bankAccountId, id))
    .limit(1);
  if (statement)
    throw financeError(
      'in_use',
      'This bank account has statements, so its IBAN, currency and ledger account stay as they are. Add a new bank account for what comes next.',
      { field },
    );
  return now.iban;
}

export const financeUpsertBankAccount = financeCommand({
  name: 'finance_upsert_bank_account',
  schema: FinanceBankAccountUpsertBody.extend({ administrationId: FinanceAdministrationId }),
  assistant: askBankAccount,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    const iban = normalizeIban(input.iban);
    const [account] = await tx
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, admin.id), eq(financeAccounts.code, input.accountCode)));
    if (!account) throw badRequest('That administration has no account with that code.');
    // Its lines are booked on that account: money in the bank, never an account that plays another part.
    if (account.type !== 'asset' || (account.role !== null && account.role !== 'bank'))
      throw badRequest('A bank account is booked on an asset account with the bank role, or with no role.');
    const [holder] = await tx
      .select({ id: financeBankAccounts.id })
      .from(financeBankAccounts)
      .where(and(eq(financeBankAccounts.burrowId, ctx.burrow.id), eq(financeBankAccounts.iban, iban)));
    if (holder && holder.id !== input.id)
      throw financeError('iban_taken', 'That IBAN belongs to another bank account in Finance.');
    const previousIban = input.id
      ? await refuseBankAccountChange(tx, admin.id, input.id, { ...input, iban })
      : null;
    // Booked on an account that isn't the bank yet (no bank role, no bank account on it, this one as it was included),
    // it makes it the bank.
    if (account.role !== 'bank' && (await mappedAccountIds(tx, admin.id, [account.id])).size === 0)
      await refuseBankingVatAccounts(tx, admin.id, [account], 'accountCode');
    let row: typeof financeBankAccounts.$inferSelect | undefined;
    if (input.id) {
      [row] = await tx
        .update(financeBankAccounts)
        .set({ iban, name: input.name, currency: input.currency, accountId: account.id, updatedAt: ctx.now })
        .where(and(eq(financeBankAccounts.id, input.id), eq(financeBankAccounts.adminId, admin.id)))
        .returning();
      if (!row) throw notFound('Bank account');
    } else {
      [row] = await tx
        .insert(financeBankAccounts)
        .values({
          id: newId('financeBankAccount'),
          burrowId: ctx.burrow.id,
          adminId: admin.id,
          iban,
          name: input.name,
          currency: input.currency,
          accountId: account.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .returning();
    }
    if (!row) throw new Error('bank account not stored');
    await ctx.emit({
      type: 'finance.bank_account_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, bankAccountId: row.id },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['bank_accounts']);
    // Adding a bank account or changing its IBAN can turn existing lines into own-account lines: withdraw any open
    // `paid_by_other` questions on them through Finance's signer.
    if (previousIban === null || previousIban !== iban) {
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      const adminId = admin.id;
      ctx.background(
        'finance own-account questions',
        async () => {
          await closeOwnAccountQuestionsNow(services, burrowId, adminId);
        },
        `finance-hook:${burrowId}`,
      );
    }
    return { bankAccount: row, accountCode: account.code };
  },
});

export const FINANCE_SETTINGS_COMMANDS = [
  financeSetEnabled,
  financeCreateAdministration,
  financeUpdateAdministration,
  financeUpsertAccounts,
  financeApplyTemplate,
  financeUpsertBankAccount,
];
