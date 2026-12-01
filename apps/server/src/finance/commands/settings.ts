/**
 * Finance's settings as commands (docs/architecture/finance.md): the switch, administrations, their chart of accounts,
 * bank accounts and closed months. A change to an administration or its chart goes up one version and is refused
 * against an older one (`stale`, with the administration as it is now); what changed is kept in
 * `finance_admin_changes` with the day it counts from (today for VAT settings and the chart, unless the person says
 * an earlier day: never a later one). Events carry ids, counts and versions only.
 */
import {
  FINANCE_ADMINISTRATIONS_MAX,
  FinanceAccountInput,
  FinanceAdministrationCreateBody,
  FinanceAdministrationId,
  FinanceAdministrationInput,
  FinanceBankAccountUpsertBody,
  FinanceChartTemplateId,
  FinanceDate,
  type JsonObject,
  type JsonValue,
  MonthKey,
  newId,
} from '@whombat/core';
import { chartTemplate, MULTI_ROLES, templateAccountsToAdd } from '@whombat/core/finance';
import { and, count, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeBankAccounts,
  financeEntries,
  financeLines,
  financeModule,
  financePeriods,
  financeProposals,
} from '../../db/schema/index';
import { badRequest, conflict, notFound } from '../../lib/errors';
import {
  askAccounts,
  askAddAdministration,
  askBankAccount,
  askCloseMonth,
  askReopenMonth,
  askUpdateAdministration,
} from '../assistant/cards';
import { draftStrandedDossiers } from '../booking/dossiers';
import { normalizeIban } from '../counterparties';
import { dayIn, monthRange } from '../dates';
import { resumeImportsWhenOn } from '../imports/runner';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import { type AccountRow, type AdministrationRow, toFinanceAdministration } from '../views';

/** The fields of an administration whose change counts from a day: they decide how bookings and returns are made. */
const DATED_FIELDS = new Set(['vatPeriod', 'vatId', 'vatTaxNumber']);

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

function checkVersion(row: AdministrationRow, expected: number): void {
  if (row.version !== expected) throw staleError(toFinanceAdministration(row) as unknown as JsonObject);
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
  also: { chartTemplate?: string } = {},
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
) =>
  templateAccountsToAdd(
    existing.map((a) => ({ code: a.code, role: a.role as never })),
    chartTemplate(id),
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
    if (input.enabled) {
      resumeImportsWhenOn(ctx, ctx.burrow.id);
      // A dossier that became ready while the switch refused its draft gets it now.
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      ctx.background('finance stranded dossiers', async () => {
        await draftStrandedDossiers(services, burrowId);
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
    const { chart, ...facts } = input;
    const [row] = await tx
      .insert(financeAdministrations)
      .values({
        id: newId('financeAdministration'),
        burrowId,
        ...facts,
        ledgerOfRecord: { kind: 'whombat' },
        chartTemplate: chart === 'empty' ? null : chart,
        status: 'active',
        version: 1,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
    if (!row) throw new Error('administration not stored');
    const accounts =
      chart === 'empty' ? [] : await insertAccounts(tx, ctx, row.id, templateInputs(chart, []));
    await ctx.emit({
      type: 'finance.administration_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: row.id, version: row.version, created: true, accounts: accounts.length },
    });
    publishFinanceChanged(ctx, ownerId, row.id, ['administrations', 'accounts']);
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
  }),
  assistant: askUpdateAdministration,
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    checkVersion(row, input.expectedVersion);
    const current = toFinanceAdministration(row) as unknown as Record<string, JsonValue>;
    const changed: Record<string, { from: JsonValue; to: JsonValue }> = {};
    for (const [field, to] of Object.entries(input.changes)) {
      if (to === undefined) continue;
      const from = current[field] ?? null;
      if (JSON.stringify(from) !== JSON.stringify(to)) changed[field] = { from, to: to as JsonValue };
    }
    if (Object.keys(changed).length === 0) return row;
    if (changed.name && (await nameTaken(tx, ctx.burrow.id, input.changes.name as string, row.id)))
      throw financeError('name_taken', 'Another administration has that name.');
    // The books' currency and their years are what every entry was booked in.
    if (changed.baseCurrency || changed.fiscalYearStartMonth) {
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
            : 'The month the fiscal year starts in can’t change once something is booked.',
        );
    }
    const dated = Object.keys(changed).some((f) => DATED_FIELDS.has(f));
    const from = dated ? countsFrom(ctx, input.effectiveFrom) : null;
    const [updated] = await tx
      .update(financeAdministrations)
      .set({ ...input.changes, version: row.version + 1, updatedAt: ctx.now })
      .where(eq(financeAdministrations.id, row.id))
      .returning();
    if (!updated) throw notFound('Administration');
    await recordChange(tx, ctx, row, updated.version, changed, from);
    await ctx.emit({
      type: 'finance.administration_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: row.id, version: updated.version, fields: Object.keys(changed).length },
    });
    publishFinanceChanged(ctx, ownerId, row.id, ['administrations']);
    return updated;
  },
});

/* The chart of accounts ----------------------------------------------------------------------------------------- */

/**
 * Refuses a change of type or role to an account with lines in a closed month. Reports read an account's type and
 * role as they are now, so the change would rewrite a closed month's trial balance and VAT return; the owner reopens
 * the month first, or makes a new account for what comes next.
 */
async function refuseReclassifyingClosedMonths(
  tx: Tx,
  adminId: string,
  accounts: readonly Pick<AccountRow, 'id' | 'code'>[],
): Promise<void> {
  if (accounts.length === 0) return;
  const [hit] = await tx
    .select({ accountId: financeLines.accountId, day: financeEntries.entryDate })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(
      financePeriods,
      and(
        eq(financePeriods.adminId, financeLines.adminId),
        eq(financePeriods.status, 'closed'),
        lte(financePeriods.startsOn, financeEntries.entryDate),
        gte(financePeriods.endsOn, financeEntries.entryDate),
      ),
    )
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          accounts.map((a) => a.id),
        ),
      ),
    )
    .limit(1);
  if (!hit) return;
  throw financeError(
    'account_in_closed_month',
    'This account has bookings in a closed month, so its type and role stay as they are. Reopen that month, or make a new account.',
    { accountCode: accounts.find((a) => a.id === hit.accountId)?.code ?? null, month: hit.day.slice(0, 7) },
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
  }),
  assistant: askAccounts,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    checkVersion(admin, input.expectedVersion);
    const from = countsFrom(ctx, input.effectiveFrom);
    const codes = input.accounts.map((a) => a.code);
    if (new Set(codes).size !== codes.length) throw badRequest('Each account code may appear once.');
    for (const a of input.accounts)
      if (a.activeFrom && a.activeUntil && a.activeUntil < a.activeFrom)
        throw badRequest(`Account ${a.code} closes before it opens.`);
    const existing = await tx.select().from(financeAccounts).where(eq(financeAccounts.adminId, admin.id));
    const byCode = new Map(existing.map((a) => [a.code, a]));
    // One account per role (a bank account may be several): the chart as it will be, checked before writing.
    const roleOf = new Map(existing.map((a) => [a.code, a.role]));
    for (const a of input.accounts) roleOf.set(a.code, a.role);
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
    const edits = input.accounts.flatMap((a) => {
      const before = byCode.get(a.code);
      if (!before) {
        added.push(a);
        return [];
      }
      const diff = ACCOUNT_FIELDS.filter((f) => (before[f] ?? null) !== (a[f] ?? null));
      return diff.length === 0 ? [] : [{ a, before, diff }];
    });
    await refuseReclassifyingClosedMonths(
      tx,
      admin.id,
      edits.filter((e) => e.diff.includes('type') || e.diff.includes('role')).map((e) => e.before),
    );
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
    if (saved.length === 0) return { administration: admin, accounts: [] as AccountRow[] };
    const updated = await bumpVersion(tx, ctx, admin);
    await recordChange(tx, ctx, admin, updated.version, changed, from);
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
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['accounts', 'administrations']);
    return { administration: updated, accounts: saved.sort((x, y) => x.code.localeCompare(y.code)) };
  },
});

export const financeApplyTemplate = financeCommand({
  name: 'finance_apply_chart_template',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    expectedVersion: z.number().int().min(1),
    template: FinanceChartTemplateId,
    effectiveFrom: FinanceDate.optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    checkVersion(admin, input.expectedVersion);
    const from = countsFrom(ctx, input.effectiveFrom);
    const existing = await tx
      .select({ code: financeAccounts.code, role: financeAccounts.role })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, admin.id));
    const accounts = await insertAccounts(tx, ctx, admin.id, templateInputs(input.template, existing));
    if (accounts.length === 0) return { administration: admin, accounts };
    // A chart that started empty is now this template's; one that started from a template keeps that name.
    const updated = await bumpVersion(
      tx,
      ctx,
      admin,
      admin.chartTemplate ? {} : { chartTemplate: input.template },
    );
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
    const [holder] = await tx
      .select({ id: financeBankAccounts.id })
      .from(financeBankAccounts)
      .where(and(eq(financeBankAccounts.burrowId, ctx.burrow.id), eq(financeBankAccounts.iban, iban)));
    if (holder && holder.id !== input.id)
      throw financeError('iban_taken', 'That IBAN belongs to another bank account in Finance.');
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
    await ctx.emit({
      type: 'finance.period_reopened',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, period: input.period, proposalsToDraft: back.length },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['periods', 'proposals', 'reports']);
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
