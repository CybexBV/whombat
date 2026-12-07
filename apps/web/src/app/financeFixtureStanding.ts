/**
 * Where a booked document stands in the fixture world, as its page reads it (`finance.dossiersGet`'s `item`; Whombat
 * finance.md, the document page): the question how it was paid as To do asks it, a payment waiting as a draft, or the day
 * it was paid. With the item payment's switch it also adds a hosting company's booked invoice whose payment isn't in the
 * statements, so To do and its page ask how it was paid, with own money, cash and *Later*.
 *
 * i18n-ignore-file: the fixture world's own made-up documents.
 */
import type {
  FinanceDossier,
  FinanceDossierItem,
  FinanceItemAsk,
  FinanceProposal,
  FinanceTodoPair,
} from '@whombat/core';
import { addMonths, bankLinePaidOn, monthOf, type TodoItemAskFacts } from '@whombat/core/finance';
import { fixtureItemAsks, ITEM_PAID } from './financeFixtureItemPayment';
import { addDossier, dayOf, TRADE, type World } from './financeFixtureWorld';

/** The hosting company's invoice, made up: booked last month, its payment nowhere in the statements. */
export const ITEM_UNPAID = { key: 'hostunpaid', shop: 'Voorbeeld Hosting B.V.', no: 'VH-31207', gross: 3215 };

/** Adds the hosting company's booked invoice. */
export function seedUnpaidItem(world: World, now: number): void {
  if (!world.admins.some((a) => a.id === TRADE)) return;
  const last = addMonths(monthOf(new Date(now).toISOString().slice(0, 10)), -1);
  addDossier(world, {
    key: ITEM_UNPAID.key,
    sup: ITEM_UNPAID.shop,
    no: ITEM_UNPAID.no,
    date: dayOf(last, 1),
    gross: ITEM_UNPAID.gross,
    rate: '21',
    admin: TRADE,
    status: 'booked',
  });
}

/** The last day the business's statements cover. */
function statementsThrough(world: World, administrationId: string): string | null {
  const days = world.statements.filter((s) => s.administrationId === administrationId).map((s) => s.toDate);
  return days.length ? days.reduce((a, b) => (a > b ? a : b)) : null;
}

/** The hosting invoice's question how it was paid, while nobody answered it: own money, cash, *Later*. */
function unpaidAsks(world: World): { facts: TodoItemAskFacts; ask: FinanceItemAsk; pair: null }[] {
  const dossier = world.dossiers.find((x) => x.id === `fds_fx${ITEM_UNPAID.key}`);
  if (!dossier?.administrationId || dossier.status !== 'booked') return [];
  const chart = world.accounts.filter((a) => a.administrationId === dossier.administrationId);
  const own = chart.find((a) => a.role === 'current_account' || a.role === 'private_deposits');
  const cash = chart.find((a) => a.role === 'cash');
  const through = statementsThrough(world, dossier.administrationId);
  const ask: FinanceItemAsk = {
    itemRef: `fcp_fxhost:${ITEM_UNPAID.no}`,
    dossierId: dossier.id,
    documentKind: 'purchase_invoice',
    counterpartyName: ITEM_UNPAID.shop,
    invoiceNumber: ITEM_UNPAID.no,
    documentDate: dossier.fields.issueDate,
    dueDate: dossier.fields.dueDate,
    open: ITEM_UNPAID.gross,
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
    ...(through ? { statementsThrough: through } : {}),
  };
  const facts = {
    key: `i:${dossier.id}`,
    administrationId: dossier.administrationId,
    dossierId: dossier.id,
    date: dossier.fields.issueDate,
  };
  return [{ facts, ask, pair: null }];
}

/** Every booked invoice asking how it was paid, as To do lists them. */
export function fixtureStandingAsks(
  world: World,
): { facts: TodoItemAskFacts; ask: FinanceItemAsk; pair: FinanceTodoPair | null }[] {
  return [...fixtureItemAsks(world), ...unpaidAsks(world)];
}

/** The kinds a page speaks of the money of. */
const ITEM_KINDS = new Set(['purchase_invoice', 'receipt', 'sales_invoice']);

/**
 * A booked document's money: its question how it was paid, the payment the bank shows (`payment`, as the page finds
 * it), the card payment booked with the print shop's invoice, or still open. A receipt the fixture booked without a
 * payment opened no item.
 */
export function fixtureDossierItem(
  world: World,
  d: FinanceDossier,
  payment: { bankLine: World['lines'][number]; proposal: FinanceProposal | null } | null,
): FinanceDossierItem | null {
  if (d.status !== 'booked' || !d.administrationId || !ITEM_KINDS.has(d.kind)) return null;
  const side = d.kind === 'sales_invoice' ? 'receivable' : 'payable';
  const gross = d.fields.totalGross ?? 0;
  const base = {
    side,
    currency: d.fields.currency ?? 'EUR',
    paymentDrafted: false,
    ask: null,
    pair: null,
  } as const;
  const asked = fixtureStandingAsks(world).find((a) => a.ask.dossierId === d.id);
  if (asked) return { ...base, open: asked.ask.open, paid: null, ask: asked.ask, pair: asked.pair };
  const card = d.id === `fds_fx${ITEM_PAID.key}` ? world.lines.find((l) => l.id === ITEM_PAID.line) : null;
  const line = card?.proposalId ? card : payment?.bankLine;
  const proposal = line?.proposalId ? world.proposals.find((p) => p.id === line.proposalId) : null;
  if (line && proposal?.status === 'draft') return { ...base, open: 0, paymentDrafted: true, paid: null };
  if (line && proposal) return { ...base, open: 0, paid: { on: bankLinePaidOn(line), by: 'bank' } };
  if (d.kind === 'receipt') return null;
  return { ...base, open: gross, paid: null };
}
