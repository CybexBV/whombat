/**
 * Finance's settings as commands (docs/architecture/finance.md): the switch, administrations, their chart of accounts,
 * bank accounts and closed months. A change to an administration or its chart goes up one version and is refused
 * against an older one (`stale`, with the administration as it is now); what changed is kept in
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
  MonthKey,
  newId,
  type VatFiling,
} from '@whombat/core';
import {
  addDays,
  chartTemplate,
  FORM_SPECIFIC_ROLES,
  MULTI_ROLES,
  ROLE_ACCOUNT_TYPES,
  roleFitsAccountType,
  rolesFor,
  templateAccountsToAdd,
  templateForForm,
  vatFilingFromSchemes,
} from '@whombat/core/finance';
import { and, count, eq, gte, inArray, isNotNull, lt, lte, ne, or, sql } from 'drizzle-orm';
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
  financePeriods,
  financeProposals,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, badRequest, conflict, notFound } from '../../lib/errors';
import {
  askAccounts,
  askAddAdministration,
  askBankAccount,
  askCloseMonth,
  askReopenMonth,
  askUpdateAdministration,
} from '../assistant/cards';
import { closeOwnAccountQuestionsNow } from '../bank/own-accounts';
import {
  LEFT_BEHIND_BALANCE_ROLES,
  leftBehindAccountBalances,
  supersedeUnfittingAnswerDrafts,
} from '../booking/answers';
import { reopenBankLinesForMatching } from '../booking/bank-lines';
import { draftStrandedDossiers } from '../booking/dossiers';
import { redraftForSchemeChange } from '../booking/vat-redraft';
import { redraftForVatSchemesOnce } from '../booking/vat-update-redraft';
import { normalizeIban } from '../counterparties';
import { dayIn, monthRange } from '../dates';
import { resumeImportsWhenOn } from '../imports/runner';
import {
  financeCommand,
  financeError,
  publishFinanceChanged,
  staleError,
  stopFinanceDownloads,
} from '../module';
import { fiscalYearStart } from '../reports/balances';
import { allowedTemplateRoles, NEW_RELEASE_B_ROLES, resolveAccountSave, roleVisibleTo } from '../roles';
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
import { refuseWhileYearEndSaved } from './year-end';

/** The fields of an administration whose change counts from a day: they decide how bookings and returns are made. */
const DATED_FIELDS = new Set(['vatPeriod', 'vatId', 'vatTaxNumber', 'vatFiling']);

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

/** Asset roles that cannot move onto or off an asset account carrying posted VAT-coded lines. */
const ASSET_VAT_GUARD_ROLES: ReadonlySet<string> = new Set(['transit', 'vat_settlement', 'current_account']);

/** Roles that may be given from no role to an account a closed month carries (once the VAT check passes). */
const CLOSED_MONTH_ASSIGNABLE_ROLES: ReadonlySet<string> = new Set([
  'transit',
  'vat_settlement',
  'vpb_payable',
  'private_withdrawals',
  'private_deposits',
  'current_account',
]);

const CLOSED_MONTH_PAYROLL_ROLES: ReadonlySet<string> = new Set([
  'payroll_payable',
  'wage_tax_payable',
  'pension_payable',
]);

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

async function refuseWhileOpeningUnfinished(tx: Tx, adminId: string): Promise<void> {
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
    await tx
      .insert(financeModule)
      .values({
        burrowId: ctx.burrow.id,
        enabled: input.enabled,
        changedAt: ctx.now,
        changedBy: ctx.actor.id,
      })
      .onConflictDoUpdate({
        target: financeModule.burrowId,
        set: { enabled: input.enabled, changedAt: ctx.now, changedBy: ctx.actor.id },
      });
    await ctx.emit({
      type: 'finance.enabled',
      kind: 'System',
      text: null,
      where: null,
      payload: { enabled: input.enabled },
    });
    publishFinanceChanged(ctx, ownerId, null, ['module']);
    if (!input.enabled) {
      // A document still downloading stops: from the switch-off on, nothing of Finance leaves the box.
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      ctx.after(async () => stopFinanceDownloads(services, burrowId));
    }
    if (input.enabled) {
      resumeImportsWhenOn(ctx, ctx.burrow.id);
      // A dossier that became ready while the switch refused its draft gets it now, and any open `paid_by_other`
      // questions on lines naming another of the business's own accounts are closed.
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      ctx.background('finance stranded dossiers', async () => {
        await draftStrandedDossiers(services, burrowId);
      });
      ctx.background(
        'finance own-account questions',
        async () => {
          await closeOwnAccountQuestionsNow(services, burrowId);
        },
        `finance-hook:${burrowId}`,
      );
      // The startup's catch-up of an older release's drafts passed this box over while Finance was off.
      ctx.background('finance drafts after dated VAT schemes', async () => {
        await redraftForVatSchemesOnce(services, burrowId);
      });
    }
    return { enabled: input.enabled };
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
    publishFinanceChanged(ctx, ownerId, row.id, ['administrations', 'accounts']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return row;
  },
});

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
    const nextChanges = { ...restChanges };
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
      return { administration: row, vatSchemes: existingSchemes, freedAnswerDrafts: 0 };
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
    const redrafted =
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
    await recordChange(tx, ctx, row, updated.version, changed, from);
    // Moving the books' first day earlier opens `new` bank lines in the newly open span for matching.
    if (changed.startDate && updated.startDate < row.startDate) {
      await reopenBankLinesForMatching(tx, ctx, row.id, {
        from: updated.startDate,
        to: addDays(row.startDate, -1),
      });
    }
    // Changing the form supersedes unedited pending answer drafts that no longer fit.
    let freedAnswerDrafts = 0;
    if (changed.formKind) {
      const adminAccounts = await tx
        .select()
        .from(financeAccounts)
        .where(eq(financeAccounts.adminId, row.id));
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
        ...(redrafted > 0 ? { redraftedDrafts: redrafted } : {}),
      },
    });
    publishFinanceChanged(ctx, ownerId, row.id, ['administrations']);
    if (
      changed.startDate ||
      changed.vatFiling ||
      changed.vatPeriod ||
      changed.formKind ||
      changed.officialFiler
    ) {
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { administration: updated, vatSchemes: finalSchemes, freedAnswerDrafts };
  },
});

/* The chart of accounts ----------------------------------------------------------------------------------------- */

/** Roles open items read an account's lines by, through their open-item reference. */
const ITEM_ROLES: ReadonlySet<string> = new Set(['receivables', 'payables']);
/** Roles the VAT return reads every line of an account by. */
const VAT_RETURN_ROLES: ReadonlySet<string> = new Set([
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
]);

type AccountEdit = { before: AccountRow; type: string; role: string | null };

/**
 * A ledger account a bank account is booked on stays what a bank account may be booked on: an asset with the bank
 * role or none. Its statements' lines are booked there, and posting and the VAT return count every such account as
 * the bank, whether or not anything is booked on it yet.
 */
async function refuseUnbankingMappedAccounts(
  tx: Tx,
  adminId: string,
  edits: readonly AccountEdit[],
): Promise<void> {
  const leaving = edits.filter((e) => e.type !== 'asset' || (e.role !== null && e.role !== 'bank'));
  if (leaving.length === 0) return;
  const [mapped] = await tx
    .select({ accountId: financeBankAccounts.accountId, bankAccountId: financeBankAccounts.id })
    .from(financeBankAccounts)
    .where(
      and(
        eq(financeBankAccounts.adminId, adminId),
        inArray(
          financeBankAccounts.accountId,
          leaving.map((e) => e.before.id),
        ),
      ),
    )
    .orderBy(financeBankAccounts.accountId)
    .limit(1);
  if (!mapped) return;
  const edit = leaving.find((e) => e.before.id === mapped.accountId) as AccountEdit;
  throw financeError(
    'in_use',
    'A bank account is booked on this account, so it stays an asset with the bank role or no role. Book the bank account on another account first.',
    {
      accountCode: edit.before.code,
      field: edit.type !== 'asset' ? 'type' : 'role',
      bankAccountId: mapped.bankAccountId,
    },
  );
}

/**
 * The VAT return reads none of the bank's lines (money in the bank is never a sale or a purchase), and every account
 * a bank account books on is the bank. So whether an account is the bank (a bank account booked on it, or the chart's
 * bank role) changes only while it holds no posted line the return would read: one with a VAT code or a VAT base, or
 * any line of revenue. Otherwise returns already counted, closed months too, would lose those purchases or sales, or
 * gain them. Posting keeps a VAT code off the bank, so an account stops being the bank freely, unless the chart gave
 * revenue the bank role. `bank` is what the change would make the accounts.
 */
async function refuseBankingVatAccounts(
  tx: Tx,
  adminId: string,
  accounts: readonly Pick<AccountRow, 'id' | 'code'>[],
  field: 'role' | 'accountCode',
  bank = true,
): Promise<void> {
  if (accounts.length === 0) return;
  const [read] = await tx
    .select({ accountId: financeLines.accountId })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          accounts.map((a) => a.id),
        ),
        or(
          and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
          isNotNull(financeLines.vatBase),
          eq(financeAccounts.type, 'revenue'),
        ),
      ),
    )
    .limit(1);
  if (!read) return;
  throw financeError(
    'in_use',
    bank
      ? 'Something with VAT is booked on this account, so it can’t become the bank: the VAT return counts those bookings. Choose another account for the bank.'
      : 'This account is the bank, and the VAT return would start counting what is booked on it. Keep its role, or make a new account.',
    {
      accountCode: accounts.find((a) => a.id === read.accountId)?.code ?? null,
      field,
      vatBooked: true,
      bank,
    },
  );
}

/** The ids of these ledger accounts a bank account is booked on now. */
async function mappedAccountIds(
  tx: Tx,
  adminId: string,
  accountIds: readonly string[],
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const rows = await tx
    .select({ accountId: financeBankAccounts.accountId })
    .from(financeBankAccounts)
    .where(
      and(eq(financeBankAccounts.adminId, adminId), inArray(financeBankAccounts.accountId, [...accountIds])),
    );
  return new Set(rows.map((r) => r.accountId));
}

function inUse(account: Pick<AccountRow, 'code'>, field: 'type' | 'role'): never {
  throw financeError(
    'in_use',
    field === 'type'
      ? 'This account has bookings, so its type stays as it is: reports read every booking by it. Make a new account for what comes next.'
      : 'This account has bookings that reports read by this role, so the role stays where it is. Make a new account for what comes next.',
    { accountCode: account.code, field },
  );
}

/**
 * Reports read an account's type and role as they are now, never as they were when a line was posted: the trial
 * balance (revenue and expense start each year at zero; earlier years' result goes to the retained earnings account),
 * the VAT return (by type and the VAT roles) and open items (the receivables and payables roles). So a change that
 * would make them say something else about days already booked is refused, whether or not a month is closed: an
 * account with lines keeps its type; the receivables and payables roles neither leave nor come to an account with
 * open-item lines, nor a VAT role to one with any line; and retained earnings stays on its account once a fiscal year
 * that has ended had a result. A role nothing reads back (suspense, the payroll accounts) may move; the bank role comes
 * to an account only while the return reads none of its lines (`refuseBankingVatAccounts`).
 */
async function refuseRewritingReports(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'burrow'>,
  admin: AdministrationRow,
  edits: readonly AccountEdit[],
): Promise<void> {
  if (edits.length === 0) return;
  const used = new Map(
    (
      await tx
        .select({
          accountId: financeLines.accountId,
          lines: count(),
          items: count(financeLines.itemRef),
        })
        .from(financeLines)
        .where(
          and(
            eq(financeLines.adminId, admin.id),
            inArray(
              financeLines.accountId,
              edits.map((e) => e.before.id),
            ),
          ),
        )
        .groupBy(financeLines.accountId)
    ).map((u) => [u.accountId, u]),
  );
  for (const { before, type, role } of edits) {
    const u = used.get(before.id);
    if (type !== before.type && u) inUse(before, 'type');
    if (role === before.role) continue;
    for (const r of [before.role, role]) {
      if (r && ITEM_ROLES.has(r) && (u?.items ?? 0) > 0) inUse(before, 'role');
      if (r && VAT_RETURN_ROLES.has(r) && u) inUse(before, 'role');
    }
    if (before.role === 'retained_earnings' && (await earlierYearResult(tx, ctx, admin)))
      inUse(before, 'role');
  }
}

/** Whether a fiscal year that has ended has revenue or expense lines: its result is on the retained earnings account. */
async function earlierYearResult(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'burrow'>,
  admin: AdministrationRow,
): Promise<boolean> {
  const yearStart = fiscalYearStart(today(ctx), admin.fiscalYearStartMonth);
  const [line] = await tx
    .select({ id: financeLines.id })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, admin.id),
        inArray(financeAccounts.type, ['revenue', 'expense']),
        lt(financeEntries.entryDate, yearStart),
      ),
    )
    .limit(1);
  return !!line;
}

/**
 * Giving or taking `transit`, `vat_settlement` or `current_account` on an asset account is refused in any month when
 * that account carries a posted line with a VAT code other than `none` or a non-null VAT base, so no posted line
 * leaves or enters the VAT return.
 */
async function refuseRoleVatAccounts(tx: Tx, adminId: string, edits: readonly AccountEdit[]): Promise<void> {
  const candidates: { account: AccountRow; role: string; giving: boolean }[] = [];
  for (const edit of edits) {
    if (edit.role === edit.before.role) continue;
    const giving = edit.role !== null && ASSET_VAT_GUARD_ROLES.has(edit.role) && edit.type === 'asset';
    const taking =
      edit.before.role !== null &&
      ASSET_VAT_GUARD_ROLES.has(edit.before.role) &&
      edit.before.type === 'asset';
    if (giving) candidates.push({ account: edit.before, role: edit.role as string, giving: true });
    else if (taking)
      candidates.push({ account: edit.before, role: edit.before.role as string, giving: false });
  }
  if (candidates.length === 0) return;
  const [hit] = await tx
    .select({ accountId: financeLines.accountId })
    .from(financeLines)
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          candidates.map((c) => c.account.id),
        ),
        or(
          and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
          isNotNull(financeLines.vatBase),
        ),
      ),
    )
    .limit(1);
  if (!hit) return;
  const match = candidates.find((c) => c.account.id === hit.accountId);
  if (!match) return;
  throw financeError(
    'in_use',
    match.giving
      ? 'Something with VAT is booked on this account, so it can’t take this role: the VAT return counts those bookings. Choose or make another account.'
      : 'Something with VAT is booked on this account, so this role stays where it is: the VAT return would start counting those bookings. Make a new account instead.',
    {
      reason: 'vat_role_in_use',
      accountCode: match.account.code,
      field: 'role',
      role: match.role,
      vatBooked: true,
      giving: match.giving,
    },
  );
}

/** Whether a chart edit may assign a role from no role to an account carried by a closed month. */
function mayAssignInClosedMonth(edit: { before: AccountRow; type: string; role: string | null }): boolean {
  if (edit.type !== edit.before.type) return false;
  if (edit.before.role !== null || edit.role === null) return false;
  if (CLOSED_MONTH_ASSIGNABLE_ROLES.has(edit.role)) return true;
  if (CLOSED_MONTH_PAYROLL_ROLES.has(edit.role) && edit.type === 'liability') return true;
  return false;
}

/**
 * Refuses a change of role to an account whose bookings a closed month shows: lines in it, or before it, which its
 * trial balance carries as opening balances. The owner reopens those months first, or makes a new account.
 */
async function refuseReclassifyingClosedMonths(
  tx: Tx,
  adminId: string,
  accounts: readonly Pick<AccountRow, 'id' | 'code'>[],
): Promise<void> {
  if (accounts.length === 0) return;
  const [last] = await tx
    .select({ day: sql<string | null>`max(${financePeriods.endsOn})::text` })
    .from(financePeriods)
    .where(and(eq(financePeriods.adminId, adminId), eq(financePeriods.status, 'closed')));
  if (!last?.day) return;
  const [hit] = await tx
    .select({ accountId: financeLines.accountId, day: financeEntries.entryDate })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          accounts.map((a) => a.id),
        ),
        lte(financeEntries.entryDate, last.day),
      ),
    )
    .orderBy(financeEntries.entryDate)
    .limit(1);
  if (!hit) return;
  // The first closed month that shows the line: its own, or a later one that carries it.
  const [month] = await tx
    .select({ startsOn: financePeriods.startsOn })
    .from(financePeriods)
    .where(
      and(
        eq(financePeriods.adminId, adminId),
        eq(financePeriods.status, 'closed'),
        gte(financePeriods.endsOn, hit.day),
      ),
    )
    .orderBy(financePeriods.startsOn)
    .limit(1);
  throw financeError(
    'account_in_closed_month',
    'This account has bookings a closed month shows, so its role stays as it is. Reopen that month, or make a new account.',
    {
      accountCode: accounts.find((a) => a.id === hit.accountId)?.code ?? null,
      month: (month?.startsOn ?? hit.day).slice(0, 7),
    },
  );
}

const ACCOUNT_FIELDS = [
  'name',
  'type',
  'rgsCode',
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
    const accounts = input.accounts.map((a) => ({
      raw: a,
      ...resolveAccountSave(a, byCode.get(a.code), input.protocolMinor),
    }));
    // Check release gate, account type and legal form whenever a role is being given/changed or an account's type changes.
    // Renaming or closing an existing account that already holds an odd role is never refused.
    let rolesReady: boolean | null = null;
    const adminFormKind = (admin.formKind as FormKind | null) ?? null;
    const allowedForForm = new Set(rolesFor(adminFormKind));
    for (const { account: a } of accounts) {
      const before = byCode.get(a.code);
      const roleChanged = !before || before.role !== a.role;
      const typeChanged = Boolean(before && before.type !== a.type);
      if (a.role === null || (!roleChanged && !typeChanged)) continue;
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

/* Closed months ------------------------------------------------------------------------------------------------- */

const PeriodInput = z.object({ administrationId: FinanceAdministrationId, period: MonthKey });

export const financeClosePeriod = financeCommand({
  name: 'finance_close_period',
  schema: PeriodInput,
  assistant: askCloseMonth,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    const month = monthRange(input.period);
    const [before] = await tx
      .select()
      .from(financePeriods)
      .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.startsOn, month.startsOn)));
    if (before?.status === 'closed') return { month, row: before };
    // A closed month keeps what it shows. While an opening balance is half imported, every month would keep half of it
    // (the opening month its lines, the later ones what they carry), and the rest could no longer be posted.
    await refuseWhileOpeningUnfinished(tx, admin.id);
    const values = { status: 'closed' as const, closedAt: ctx.now, closedBy: ctx.actor.id };
    const [row] = before
      ? await tx
          .update(financePeriods)
          .set(values)
          .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.startsOn, month.startsOn)))
          .returning()
      : await tx
          .insert(financePeriods)
          .values({ burrowId: ctx.burrow.id, adminId: admin.id, ...month, ...values })
          .returning();
    if (!row) throw new Error('period not stored');
    await ctx.emit({
      type: 'finance.period_closed',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, period: input.period },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['periods', 'reports']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { month, row };
  },
});

export const financeReopenPeriod = financeCommand({
  name: 'finance_reopen_period',
  schema: PeriodInput.extend({ reason: z.string().trim().min(1).max(300) }),
  assistant: askReopenMonth,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    const month = monthRange(input.period);
    const where = and(eq(financePeriods.adminId, admin.id), eq(financePeriods.startsOn, month.startsOn));
    const [before] = await tx.select().from(financePeriods).where(where);
    if (before?.status !== 'closed') throw conflict('That month isn’t closed.');
    const [row] = await tx
      .update(financePeriods)
      .set({ status: 'reopened', reopenedAt: ctx.now, reopenedBy: ctx.actor.id, reason: input.reason })
      .where(where)
      .returning();
    if (!row) throw new Error('period not stored');
    // Approved but not posted bookings dated in the month are looked at again: they go back to draft.
    const back = await tx
      .update(financeProposals)
      .set({
        status: 'draft',
        version: sql`${financeProposals.version} + 1`,
        approvedSnapshot: null,
        approvedAt: null,
        approvedBy: null,
        decisionRef: null,
        updatedAt: ctx.now,
      })
      .where(
        and(
          eq(financeProposals.adminId, admin.id),
          eq(financeProposals.status, 'approved'),
          gte(financeProposals.entryDate, month.startsOn),
          lte(financeProposals.entryDate, month.endsOn),
        ),
      )
      .returning({ id: financeProposals.id });
    // `new` bank lines in the reopened month (on or after the books' first day) that never had a rejected or reversed
    // draft have their looked-at mark cleared and go back to matching.
    await reopenBankLinesForMatching(tx, ctx, admin.id, {
      from: month.startsOn > admin.startDate ? month.startsOn : admin.startDate,
      to: month.endsOn,
    });
    await ctx.emit({
      type: 'finance.period_reopened',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, period: input.period, proposalsToDraft: back.length },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['periods', 'proposals', 'reports']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { month, row, proposalsToDraft: back.length };
  },
});

export const FINANCE_SETTINGS_COMMANDS = [
  financeSetEnabled,
  financeCreateAdministration,
  financeUpdateAdministration,
  financeUpsertAccounts,
  financeApplyTemplate,
  financeUpsertBankAccount,
  financeClosePeriod,
  financeReopenPeriod,
];
