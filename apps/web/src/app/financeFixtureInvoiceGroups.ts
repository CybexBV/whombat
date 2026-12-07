/**
 * Fixture mode's supplier's invoices asked together (`whombat:fixture-finance-invoice-groups`, or
 * `VITE_FIXTURE_FINANCE_INVOICE_GROUPS=1`), beside the seeded world: Holding's hosting invoices of seven months and
 * Trading's three software invoices, booked, none of whose payments is in the bank's statements, each supplier's as one
 * card in To do. Suppliers, numbers and amounts are made up.
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type { FinanceInvoiceGroup, FinanceItemAsk } from '@whombat/core';
import type { FinanceItemAnswersBody, FinanceItemAnswersDone } from '@whombat/core/contracts';
import { addMonths, monthOf } from '@whombat/core/finance';
import { addDossier, dayOf, HOLD, TRADE, type World } from './financeFixtureWorld';

/** The switch: `localStorage['whombat:fixture-finance-invoice-groups']`. */
export const FINANCE_INVOICE_GROUPS_FIXTURE_KEY = 'whombat:fixture-finance-invoice-groups';

/** `option`, else `VITE_FIXTURE_FINANCE_INVOICE_GROUPS`, else the switch in localStorage, else off. */
export function financeInvoiceGroupsSeeded(option?: boolean): boolean {
  if (option !== undefined) return option;
  if (import.meta.env.VITE_FIXTURE_FINANCE_INVOICE_GROUPS)
    return import.meta.env.VITE_FIXTURE_FINANCE_INVOICE_GROUPS === '1';
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_INVOICE_GROUPS_FIXTURE_KEY) === '1'
    );
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

/** Each supplier's invoices still asking, oldest first, until answered. */
export interface FixtureInvoiceGroups {
  groups: FinanceInvoiceGroup[];
}

/** The suppliers: business, supplier id and name, number prefix, how many months back the first one is, totals. */
const SUPPLIERS: readonly [string, string, string, string, number, readonly number[]][] = [
  [HOLD, 'fcp_fxhosting', 'Voorbeeld Hosting GmbH', 'VH', 7, [3025, 3025, 3146, 3146, 3146, 3267, 3267]],
  [TRADE, 'fcp_fxsoftware', 'Example Software Ltd', 'ES', 4, [2420, 2420, 2420]],
];

export function seedInvoiceGroups(world: World, now: number): FixtureInvoiceGroups {
  const thisMonth = monthOf(new Date(now).toISOString().slice(0, 10));
  const groups = SUPPLIERS.map(([administrationId, counterpartyId, name, prefix, back, totals]) => {
    const chart = world.accounts.filter((a) => a.administrationId === administrationId);
    const own = chart.find((a) => a.role === 'current_account' || a.role === 'private_deposits');
    const cash = chart.find((a) => a.role === 'cash');
    const invoices = totals.map((total, i): FinanceItemAsk => {
      const month = addMonths(thisMonth, i - back);
      const key = `ig_${prefix.toLowerCase()}${i + 1}`;
      const number = `${prefix}-${month.replace('-', '')}-${String(101 + i)}`;
      const date = dayOf(month, 3);
      addDossier(world, {
        key,
        sup: name,
        no: number,
        date,
        gross: total,
        rate: '21',
        admin: administrationId,
        status: 'booked',
        kind: 'purchase_invoice',
      });
      return {
        itemRef: `${counterpartyId}:${number}`,
        dossierId: `fds_fx${key}`,
        documentKind: 'purchase_invoice',
        counterpartyName: name,
        invoiceNumber: number,
        documentDate: date,
        dueDate: dayOf(month, 17),
        open: total,
        currency: 'EUR',
        ownMoney: own
          ? {
              role: own.role === 'private_deposits' ? 'private_deposits' : 'current_account',
              accountCode: own.code,
              accountName: own.name,
            }
          : null,
        ownMoneyBlocked: own ? null : 'no_account',
        cashAccount: cash ? { accountCode: cash.code, accountName: cash.name } : null,
        canNotReceipt: false,
        fuelVat: null,
        putOff: false,
        paidBy: null,
      };
    });
    return { administrationId, counterpartyId, name, count: invoices.length, invoices };
  });
  return { groups };
}

/** To do's invoices' cards: on the first page, beside everything or the choices, for their business or every business. */
export function fixtureInvoiceGroups(
  state: FixtureInvoiceGroups,
  query: URLSearchParams,
): { invoiceGroups: FinanceInvoiceGroup[] } | Record<string, never> {
  const only = query.get('administrationId');
  const group = query.get('group');
  const where =
    !query.get('cursor') &&
    !query.get('reason') &&
    !query.get('only') &&
    !query.get('period') &&
    (!group || group === 'choice');
  const shown = where
    ? state.groups.filter((g) => g.invoices.length >= 2 && (!only || only === g.administrationId))
    : [];
  return shown.length > 0
    ? { invoiceGroups: shown.map((g) => ({ ...g, count: g.invoices.length, invoices: [...g.invoices] })) }
    : {};
}

/** Whether an answer for many is about these invoices (else it is the receipts'). */
export function aboutInvoices(state: FixtureInvoiceGroups, body: FinanceItemAnswersBody): boolean {
  return body.items.some((i) =>
    state.groups.some((g) => g.invoices.some((r) => r.dossierId === i.dossierId)),
  );
}

/** One answer for a supplier's invoices: each as shown, else refused as changed; answered ones leave the card. */
export function fixtureInvoiceAnswers(
  state: FixtureInvoiceGroups,
  body: FinanceItemAnswersBody,
): FinanceItemAnswersDone {
  const refused: FinanceItemAnswersDone['refused'] = [];
  let done = 0;
  for (const item of body.items) {
    const group = state.groups.find((g) => g.invoices.some((r) => r.dossierId === item.dossierId));
    const ask = group?.invoices.find((r) => r.dossierId === item.dossierId && r.itemRef === item.itemRef);
    if (!group || !ask || ask.open !== item.open) {
      refused.push({ dossierId: item.dossierId, code: 'stale', reason: null });
      continue;
    }
    group.invoices = group.invoices.filter((r) => r !== ask);
    done++;
  }
  return { done, drafted: body.answer === 'later' ? 0 : done, refused };
}
