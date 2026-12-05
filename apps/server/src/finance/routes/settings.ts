/**
 * Finance's settings routes (docs/architecture/finance.md): status and the switch (the only two that answer while
 * Finance is off), administrations (and the look-up of a Dutch address for their form), the chart of accounts, bank
 * accounts and closed months. Owner only (`financeRoute`); every change goes through a command (`../commands/settings`).
 */
import { api, FINANCE_LIST_MAX, type FinanceAdministrationChange, type JsonValue } from '@whombat/core';
import { asc, desc, eq } from 'drizzle-orm';
import { financeAdminChanges, financeAdministrations } from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { addressFinderFor } from '../address';
import { financeKorEnd } from '../commands/kor-end';
import { financeClosePeriod, financeReopenPeriod } from '../commands/periods';
import {
  financeApplyTemplate,
  financeCreateAdministration,
  financeSetEnabled,
  financeUpdateAdministration,
  financeUpsertAccounts,
  financeUpsertBankAccount,
} from '../commands/settings';
import { dayIn, monthRange } from '../dates';
import { stripIcpHistoryFields } from '../icp-settings';
import { financeRoute } from '../module';
import { administrationOf, listAccounts, listBankAccounts, listPeriods } from '../reads';
import { inSnapshot } from '../reports/balances';
import { maskAccount, roleVisibleTo } from '../roles';
import { financeStatus } from '../status';
import { loadAdminVatSchemes, loadVatSchemes } from '../vat-schemes';
import {
  readsFinanceBusinessStop,
  readsFinanceForms,
  readsFinanceVatScheme,
  toFinanceAccount,
  toFinanceAdministration,
  toFinanceBankAccount,
  toFinancePeriod,
} from '../views';

const F = api.finance;

export const financeSettingsRoutes: RouteDef[] = [
  financeRoute(
    F.status,
    async ({ access, services, protocolMinor }) => financeStatus(services, access.burrow.id, protocolMinor),
    { whileOff: true },
  ),

  financeRoute(
    F.setEnabled,
    async (ctx) => {
      await commitAs(ctx, financeSetEnabled, ctx.body);
      return financeStatus(ctx.services, ctx.access.burrow.id, ctx.protocolMinor);
    },
    { whileOff: true },
  ),

  financeRoute(F.administrationsList, async ({ access, services, protocolMinor }) => {
    const rows = await services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, access.burrow.id))
      .orderBy(asc(financeAdministrations.name));
    const schemes = await loadVatSchemes(services.db, rows);
    return {
      administrations: rows.map((row) =>
        toFinanceAdministration(row, protocolMinor, schemes.get(row.id) ?? []),
      ),
    };
  }),

  // Only the postcode and number leave the box, for the business form's address (`../address`).
  financeRoute(F.addressFind, async ({ services, query }) => ({
    address: await addressFinderFor(services).find(query),
  })),

  financeRoute(F.administrationsGet, async ({ access, services, params, protocolMinor }) => {
    const row = await administrationOf(services.db, access.burrow.id, params.administrationId);
    const [changes, schemes] = await Promise.all([
      services.db
        .select()
        .from(financeAdminChanges)
        .where(eq(financeAdminChanges.adminId, row.id))
        .orderBy(desc(financeAdminChanges.version), desc(financeAdminChanges.at))
        .limit(FINANCE_LIST_MAX),
      loadAdminVatSchemes(services.db, row),
    ]);
    // An app before dated schemes or business stop knows neither field: its history leaves them out.
    const knowsSchemes = readsFinanceVatScheme(protocolMinor);
    const knowsBusinessStop = readsFinanceBusinessStop(protocolMinor);
    return {
      administration: toFinanceAdministration(row, protocolMinor, schemes),
      changes: changes.flatMap((c): FinanceAdministrationChange[] => {
        const changed = { ...(c.changed as Record<string, { from: JsonValue; to: JsonValue }>) };
        if (!knowsSchemes) delete changed.vatSchemes;
        if (!knowsBusinessStop) delete changed.endedOn;
        stripIcpHistoryFields(changed, protocolMinor);
        if (Object.keys(changed).length === 0) return [];
        return [
          {
            id: c.id,
            administrationId: c.adminId,
            version: c.version,
            effectiveFrom: c.effectiveFrom,
            changed,
            at: c.at.toISOString(),
          },
        ];
      }),
    };
  }),

  financeRoute(F.administrationsCreate, async (ctx) => {
    const row = await commitAs(ctx, financeCreateAdministration, ctx.body);
    const schemes = await loadAdminVatSchemes(ctx.services.db, row);
    return { administration: toFinanceAdministration(row, ctx.protocolMinor, schemes) };
  }),

  financeRoute(F.administrationsUpdate, async (ctx) => {
    const out = await commitAs(ctx, financeUpdateAdministration, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
      ...(ctx.protocolMinor !== undefined ? { protocolMinor: ctx.protocolMinor } : {}),
    });
    return {
      administration: toFinanceAdministration(out.administration, ctx.protocolMinor, out.vatSchemes),
      ...(readsFinanceForms(ctx.protocolMinor) ? { freedAnswerDrafts: out.freedAnswerDrafts } : {}),
    };
  }),

  financeRoute(F.korEnd, async (ctx) => {
    const out = await commitAs(ctx, financeKorEnd, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
      ...(ctx.protocolMinor !== undefined ? { protocolMinor: ctx.protocolMinor } : {}),
    });
    return {
      administration: toFinanceAdministration(out.administration, ctx.protocolMinor, out.vatSchemes),
      redraftedDrafts: out.redraftedDrafts,
    };
  }),

  financeRoute(F.accountsList, async ({ access, services, params, query, protocolMinor }) => {
    const today = dayIn(services.clock(), access.burrow.timeZone);
    // The version a change is sent with is the one these accounts were read at: a change made between the two reads
    // would otherwise go through against accounts the screen never showed.
    return inSnapshot(services.db, async (db) => {
      const admin = await administrationOf(db, access.burrow.id, params.administrationId);
      return {
        administrationVersion: admin.version,
        ...(await listAccounts(db, admin, today, query, protocolMinor)),
      };
    });
  }),

  financeRoute(F.accountsUpsert, async (ctx) => {
    const out = await commitAs(ctx, financeUpsertAccounts, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
      ...(ctx.protocolMinor !== undefined ? { protocolMinor: ctx.protocolMinor } : {}),
    });
    return {
      administrationVersion: out.administration.version,
      accounts: out.accounts.map((a) => maskAccount(toFinanceAccount(a), ctx.protocolMinor)),
      ...(readsFinanceForms(ctx.protocolMinor)
        ? {
            freedAnswerDrafts: out.freedAnswerDrafts,
            leftBehindBalances: out.leftBehindBalances.filter((b) =>
              roleVisibleTo(b.role, ctx.protocolMinor),
            ),
          }
        : {}),
    };
  }),

  financeRoute(F.accountsApplyTemplate, async (ctx) => {
    const out = await commitAs(ctx, financeApplyTemplate, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
      ...(ctx.protocolMinor !== undefined ? { protocolMinor: ctx.protocolMinor } : {}),
    });
    return {
      administrationVersion: out.administration.version,
      accounts: out.accounts.map((a) => maskAccount(toFinanceAccount(a), ctx.protocolMinor)),
    };
  }),

  financeRoute(F.bankAccountsList, async ({ access, services, query }) => ({
    bankAccounts: await listBankAccounts(services.db, access.burrow.id, query.administrationId),
  })),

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
    return { administrationId: admin.id, ...(await listPeriods(services.db, admin, today, query.year)) };
  }),

  financeRoute(F.periodsClose, async (ctx) => {
    const out = await commitAs(ctx, financeClosePeriod, {
      administrationId: ctx.params.administrationId,
      period: ctx.params.period,
      ...(ctx.body?.evenIfLinkBehind ? { evenIfLinkBehind: true } : {}),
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
