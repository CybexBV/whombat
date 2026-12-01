/**
 * Finance's settings routes (docs/architecture/finance.md): status and the switch (the only two that answer while
 * Finance is off), administrations, the chart of accounts, bank accounts and closed months. Owner only
 * (`financeRoute`); every change goes through a command (`../commands/settings`).
 */
import { api, FINANCE_LIST_MAX, type FinanceAdministrationChange, type JsonValue } from '@whombat/core';
import { and, asc, desc, eq, gt, gte, isNull, lte, not, or, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeBankAccounts,
  financePeriods,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import {
  financeApplyTemplate,
  financeClosePeriod,
  financeCreateAdministration,
  financeReopenPeriod,
  financeSetEnabled,
  financeUpdateAdministration,
  financeUpsertAccounts,
  financeUpsertBankAccount,
} from '../commands/settings';
import { dayIn, fiscalYearMonths, fiscalYearOf, monthRange } from '../dates';
import { financeRoute } from '../module';
import { financeStatus } from '../status';
import {
  type AdministrationRow,
  toFinanceAccount,
  toFinanceAdministration,
  toFinanceBankAccount,
  toFinancePeriod,
} from '../views';

const F = api.finance;

/** An administration of the burrow, or `not_found`. */
export async function administrationOf(db: Db, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await db
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

export const financeSettingsRoutes: RouteDef[] = [
  financeRoute(F.status, async ({ access, services }) => financeStatus(services, access.burrow.id), {
    whileOff: true,
  }),

  financeRoute(
    F.setEnabled,
    async (ctx) => {
      await commitAs(ctx, financeSetEnabled, ctx.body);
      return financeStatus(ctx.services, ctx.access.burrow.id);
    },
    { whileOff: true },
  ),

  financeRoute(F.administrationsList, async ({ access, services }) => {
    const rows = await services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, access.burrow.id))
      .orderBy(asc(financeAdministrations.name));
    return { administrations: rows.map(toFinanceAdministration) };
  }),

  financeRoute(F.administrationsGet, async ({ access, services, params }) => {
    const row = await administrationOf(services.db, access.burrow.id, params.administrationId);
    const changes = await services.db
      .select()
      .from(financeAdminChanges)
      .where(eq(financeAdminChanges.adminId, row.id))
      .orderBy(desc(financeAdminChanges.version), desc(financeAdminChanges.at))
      .limit(FINANCE_LIST_MAX);
    return {
      administration: toFinanceAdministration(row),
      changes: changes.map(
        (c): FinanceAdministrationChange => ({
          id: c.id,
          administrationId: c.adminId,
          version: c.version,
          effectiveFrom: c.effectiveFrom,
          changed: c.changed as Record<string, { from: JsonValue; to: JsonValue }>,
          at: c.at.toISOString(),
        }),
      ),
    };
  }),

  financeRoute(F.administrationsCreate, async (ctx) => {
    const row = await commitAs(ctx, financeCreateAdministration, ctx.body);
    return { administration: toFinanceAdministration(row) };
  }),

  financeRoute(F.administrationsUpdate, async (ctx) => {
    const row = await commitAs(ctx, financeUpdateAdministration, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    });
    return { administration: toFinanceAdministration(row) };
  }),

  financeRoute(F.accountsList, async ({ access, services, params, query }) => {
    const admin = await administrationOf(services.db, access.burrow.id, params.administrationId);
    const today = dayIn(services.clock(), access.burrow.timeZone);
    const open = and(
      or(isNull(financeAccounts.activeFrom), lte(financeAccounts.activeFrom, today)),
      or(isNull(financeAccounts.activeUntil), gte(financeAccounts.activeUntil, today)),
    ) as SQL;
    const rows = await services.db
      .select()
      .from(financeAccounts)
      .where(
        and(
          eq(financeAccounts.adminId, admin.id),
          ...(query.cursor ? [gt(financeAccounts.code, query.cursor)] : []),
          ...(query.active === true ? [open] : query.active === false ? [not(open)] : []),
        ),
      )
      .orderBy(asc(financeAccounts.code))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    return {
      administrationVersion: admin.version,
      accounts: page.map(toFinanceAccount),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.code ?? null) : null,
    };
  }),

  financeRoute(F.accountsUpsert, async (ctx) => {
    const out = await commitAs(ctx, financeUpsertAccounts, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    });
    return {
      administrationVersion: out.administration.version,
      accounts: out.accounts.map(toFinanceAccount),
    };
  }),

  financeRoute(F.accountsApplyTemplate, async (ctx) => {
    const out = await commitAs(ctx, financeApplyTemplate, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    });
    return {
      administrationVersion: out.administration.version,
      accounts: out.accounts.map(toFinanceAccount),
    };
  }),

  financeRoute(F.bankAccountsList, async ({ access, services, query }) => {
    const rows = await services.db
      .select({ bank: financeBankAccounts, code: financeAccounts.code })
      .from(financeBankAccounts)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
      .where(
        and(
          eq(financeBankAccounts.burrowId, access.burrow.id),
          ...(query.administrationId ? [eq(financeBankAccounts.adminId, query.administrationId)] : []),
        ),
      )
      .orderBy(asc(financeBankAccounts.name), asc(financeBankAccounts.id))
      .limit(FINANCE_LIST_MAX);
    return { bankAccounts: rows.map((r) => toFinanceBankAccount(r.bank, r.code)) };
  }),

  financeRoute(F.bankAccountsUpsert, async (ctx) => {
    const out = await commitAs(ctx, financeUpsertBankAccount, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    });
    return { bankAccount: toFinanceBankAccount(out.bankAccount, out.accountCode) };
  }),

  financeRoute(F.periodsList, async ({ access, services, params, query }) => {
    const admin = await administrationOf(services.db, access.burrow.id, params.administrationId);
    const today = dayIn(services.clock(), access.burrow.timeZone);
    const year = query.year ?? fiscalYearOf(today, admin.fiscalYearStartMonth);
    const months = fiscalYearMonths(year, admin.fiscalYearStartMonth);
    const rows = await services.db
      .select()
      .from(financePeriods)
      .where(
        and(
          eq(financePeriods.adminId, admin.id),
          gte(financePeriods.startsOn, months[0]?.startsOn as string),
          lte(financePeriods.startsOn, months.at(-1)?.startsOn as string),
        ),
      );
    const byStart = new Map(rows.map((r) => [r.startsOn, r]));
    return {
      administrationId: admin.id,
      year,
      periods: months.map((m) => toFinancePeriod(admin.id, m, byStart.get(m.startsOn) ?? null)),
    };
  }),

  financeRoute(F.periodsClose, async (ctx) => {
    const out = await commitAs(ctx, financeClosePeriod, {
      administrationId: ctx.params.administrationId,
      period: ctx.params.period,
    });
    return { period: toFinancePeriod(ctx.params.administrationId, out.month, out.row), proposalsToDraft: 0 };
  }),

  financeRoute(F.periodsReopen, async (ctx) => {
    const out = await commitAs(ctx, financeReopenPeriod, {
      administrationId: ctx.params.administrationId,
      period: ctx.params.period,
      reason: ctx.body.reason,
    });
    return {
      period: toFinancePeriod(ctx.params.administrationId, monthRange(ctx.params.period), out.row),
      proposalsToDraft: out.proposalsToDraft,
    };
  }),
];
