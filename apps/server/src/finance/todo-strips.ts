/**
 * To do's business setup strips: one per business in scope with a `new` bank line or a draft in To do, with what
 * its books still miss (kept apart from `todo.ts` to keep that file small).
 */
import type { AccountRole, FinanceTodoStrip, FormKind } from '@whombat/core';
import { stripRolesFor, type TodoDraftFacts, type TodoPlace } from '@whombat/core/finance';
import { and, asc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeLines,
} from '../db/schema/index';
import { exactCents } from './reports/balances';
import { roleVisibleTo } from './roles';
import { hasPostedPurchaseDocument } from './vat-schemes';
import { readsFinanceVatScheme } from './views';

type Reader = Db | Tx;

/** Builds To do's business setup strips for businesses in scope with a `new` bank line or a draft in To do. */
export async function buildTodoStrips(
  db: Reader,
  burrowId: string,
  scoped: readonly TodoPlace[],
  draftFacts: readonly TodoDraftFacts[],
  rolesReady: boolean,
  protocolMinor?: number,
): Promise<FinanceTodoStrip[]> {
  // Businesses that have a `new` bank line or a draft in To do (dormant businesses wait in Settings).
  const activeAdminIds = [
    ...new Set(
      scoped.flatMap((i) =>
        i.administrationId && (i.kind === 'bank_line' || i.kind === 'draft') ? [i.administrationId] : [],
      ),
    ),
  ];
  if (activeAdminIds.length === 0) return [];

  const [admins, accounts, bankAccounts] = await Promise.all([
    db
      .select({
        id: financeAdministrations.id,
        name: financeAdministrations.name,
        formKind: financeAdministrations.formKind,
        vatFiling: financeAdministrations.vatFiling,
        skippedRoles: financeAdministrations.skippedRoles,
      })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.burrowId, burrowId),
          inArray(financeAdministrations.id, activeAdminIds),
        ),
      )
      .orderBy(asc(financeAdministrations.name)),
    db
      .select({
        id: financeAccounts.id,
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(inArray(financeAccounts.adminId, activeAdminIds)),
    db
      .select({
        adminId: financeBankAccounts.adminId,
        accountId: financeBankAccounts.accountId,
      })
      .from(financeBankAccounts)
      .where(inArray(financeBankAccounts.adminId, activeAdminIds)),
  ]);

  const accountsByAdmin = new Map<string, (typeof accounts)[number][]>();
  for (const a of accounts) {
    const list = accountsByAdmin.get(a.adminId) ?? [];
    list.push(a);
    accountsByAdmin.set(a.adminId, list);
  }
  const bankMappedByAdmin = new Map<string, Set<string>>();
  for (const b of bankAccounts) {
    const set = bankMappedByAdmin.get(b.adminId) ?? new Set<string>();
    set.add(b.accountId);
    bankMappedByAdmin.set(b.adminId, set);
  }

  // Filter down to businesses that actually need the strip (unconfirmed form/VAT filing or missing unskipped strip roles).
  const needed: {
    admin: (typeof admins)[number];
    needsForm: boolean;
    missingRoles: AccountRole[];
    accounts: (typeof accounts)[number][];
  }[] = [];
  for (const admin of admins) {
    const chart = accountsByAdmin.get(admin.id) ?? [];
    const needsForm = admin.formKind === null || admin.vatFiling === null;
    const assigned = new Set(chart.flatMap((a) => (a.role ? [a.role] : [])));
    const skipped = new Set(admin.skippedRoles ?? []);
    const missingRoles = needsForm
      ? []
      : stripRolesFor(admin.formKind as FormKind | null).filter(
          (role) => !assigned.has(role) && !skipped.has(role) && roleVisibleTo(role, protocolMinor),
        );
    if (!needsForm && missingRoles.length === 0) continue;
    needed.push({ admin, needsForm, missingRoles, accounts: chart });
  }
  if (needed.length === 0) return [];

  const neededAssetIds = needed.flatMap((n) => n.accounts.filter((a) => a.type === 'asset').map((a) => a.id));
  const code0700Ids = needed.flatMap((n) => {
    if (n.admin.formKind !== null && n.admin.formKind !== 'eenmanszaak') return [];
    const a = n.accounts.find((x) => x.code === '0700');
    return a ? [a.id] : [];
  });

  // A first KOR or exempt answer asks from which day it counts only once a purchase is booked (minor 61).
  const asksSchemeStart = readsFinanceVatScheme(protocolMinor);
  const [vatLineAccounts, balance0700Rows, purchasePosted] = await Promise.all([
    neededAssetIds.length === 0
      ? []
      : db
          .selectDistinct({ accountId: financeLines.accountId })
          .from(financeLines)
          .where(
            and(
              inArray(financeLines.accountId, neededAssetIds),
              or(
                and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
                isNotNull(financeLines.vatBase),
              ),
            ),
          ),
    code0700Ids.length === 0
      ? []
      : db
          .select({
            accountId: financeLines.accountId,
            debit: sql<string>`coalesce(sum(${financeLines.debit}), 0)::text`,
            credit: sql<string>`coalesce(sum(${financeLines.credit}), 0)::text`,
          })
          .from(financeLines)
          .where(inArray(financeLines.accountId, code0700Ids))
          .groupBy(financeLines.accountId),
    Promise.all(
      needed.map(async (n) =>
        asksSchemeStart && n.needsForm && n.admin.vatFiling === null
          ? [n.admin.id, await hasPostedPurchaseDocument(db, n.admin.id)]
          : [n.admin.id, null],
      ),
    ).then((pairs) => new Map(pairs as [string, boolean | null][])),
  ]);

  const vatBlockedIds = new Set(vatLineAccounts.map((r) => r.accountId));
  const balanceByAccountId = new Map(
    balance0700Rows.map((r) => [r.accountId, exactCents(r.debit) - exactCents(r.credit)]),
  );

  const vatHeldByAdmin = new Map<string, number>();
  for (const d of draftFacts) {
    if (d.lookReasons?.some((r) => r.code === 'vat_unconfirmed')) {
      vatHeldByAdmin.set(d.administrationId, (vatHeldByAdmin.get(d.administrationId) ?? 0) + 1);
    }
  }

  return needed.map(({ admin, needsForm, missingRoles, accounts: chart }): FinanceTodoStrip => {
    const mappedIds = bankMappedByAdmin.get(admin.id) ?? new Set<string>();
    const vatBlockedCodes = chart
      .filter((a) => vatBlockedIds.has(a.id))
      .map((a) => a.code)
      .slice(0, 200);
    const bankMappedCodes = chart
      .filter((a) => mappedIds.has(a.id))
      .map((a) => a.code)
      .slice(0, 200);
    const acc0700 = chart.find((a) => a.code === '0700');
    const bal0700 = acc0700 ? (balanceByAccountId.get(acc0700.id) ?? 0) : 0;
    return {
      administrationId: admin.id,
      name: admin.name,
      needsForm,
      vatHeldCount: vatHeldByAdmin.get(admin.id) ?? 0,
      missingRoles,
      rolesReady,
      vatBlockedCodes,
      bankMappedCodes,
      ...(bal0700 !== 0 ? { balance0700: bal0700 } : {}),
      ...(typeof purchasePosted.get(admin.id) === 'boolean'
        ? { purchasePosted: purchasePosted.get(admin.id) as boolean }
        : {}),
    };
  });
}
