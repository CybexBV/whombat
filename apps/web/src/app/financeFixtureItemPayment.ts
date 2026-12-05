/**
 * The fixture world's booked invoice and the one payment that waits under its row (Whombat finance.md, To do): a print
 * shop's invoice Trading booked last month, and a card payment of its amount that came without a name from the bank.
 * To do shows the two as one row with one press, as the box does for an app that reads it; booking the pair settles
 * both, so the row goes. Switched on like the groups (`whombat:fixture-finance-item-payment`), so the mock's own counts
 * stay as drawn.
 *
 * i18n-ignore-file: the fixture world's own made-up documents.
 */
import type { FinanceItemAsk, FinanceTodoPair } from '@whombat/core';
import { addMonths, monthOf, type TodoItemAskFacts } from '@whombat/core/finance';
import { addDossier, dayOf, summary, TRADE, type World } from './financeFixtureWorld';

/** The print shop's invoice and its payment, made up. */
export const ITEM_PAID = {
  key: 'printpaid',
  shop: 'Voorbeeld Print B.V.',
  no: 'VP-2207',
  gross: 36300,
  line: 'fbn_fxprintcard',
};

/** The words a card payment carries at the bank, in their shape: the shop, the card's day, the terminal and card. */
const cardWords = (day: string) => {
  const [y, m, d] = day.split('-');
  return `VOORBEELD PRINT UTRECHT NLD ${d}-${m}-${y} 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345`;
};

/** Adds the booked invoice and the card payment, last month's as the rest. */
export function seedItemPayment(world: World, now: number): void {
  if (!world.admins.some((a) => a.id === TRADE)) return;
  const last = addMonths(monthOf(new Date(now).toISOString().slice(0, 10)), -1);
  const d = (n: number) => dayOf(last, n);
  addDossier(world, {
    key: ITEM_PAID.key,
    sup: ITEM_PAID.shop,
    no: ITEM_PAID.no,
    date: d(2),
    gross: ITEM_PAID.gross,
    rate: '21',
    admin: TRADE,
    status: 'booked',
  });
  const statement = world.statements.find((s) => s.administrationId === TRADE);
  if (!statement) return;
  world.lines.push({
    id: ITEM_PAID.line,
    administrationId: TRADE,
    bankAccountId: statement.bankAccountId,
    statementId: statement.id,
    bookingDate: d(5),
    valueDate: d(5),
    amount: -ITEM_PAID.gross,
    currency: 'EUR',
    counterpartyName: null,
    counterpartyIban: null,
    description: cardWords(d(4)),
    endToEndId: null,
    status: 'new',
    proposalId: null,
  });
  statement.lineCount += 1;
  statement.linesInFile = (statement.linesInFile ?? statement.lineCount - 1) + 1;
  statement.closingBalance -= ITEM_PAID.gross;
}

/** The booked invoice's question how it was paid, while its payment waits: the place, the ask and the one press. */
export function fixtureItemAsks(
  world: World,
): { facts: TodoItemAskFacts; ask: FinanceItemAsk; pair: FinanceTodoPair }[] {
  const dossier = world.dossiers.find((x) => x.id === `fds_fx${ITEM_PAID.key}`);
  const line = world.lines.find((l) => l.id === ITEM_PAID.line);
  if (!dossier?.administrationId || !line || line.status !== 'new' || line.proposalId) return [];
  const itemRef = `fcp_fxprint:${ITEM_PAID.no}`;
  const ask: FinanceItemAsk = {
    itemRef,
    dossierId: dossier.id,
    documentKind: 'purchase_invoice',
    counterpartyName: ITEM_PAID.shop,
    invoiceNumber: ITEM_PAID.no,
    documentDate: dossier.fields.issueDate,
    dueDate: dossier.fields.dueDate,
    open: ITEM_PAID.gross,
    currency: 'EUR',
    ownMoney: null,
    ownMoneyBlocked: null,
    cashAccount: null,
    canNotReceipt: false,
    fuelVat: null,
    putOff: false,
    paidBy: {
      id: line.id,
      administrationId: line.administrationId,
      bookingDate: line.bookingDate,
      amount: line.amount,
      currency: line.currency,
      counterpartyName: line.counterpartyName,
      description: line.description,
    },
  };
  return [
    {
      facts: {
        key: `i:${dossier.id}`,
        administrationId: dossier.administrationId,
        dossierId: dossier.id,
        date: dossier.fields.issueDate ?? line.bookingDate,
        paymentLineId: line.id,
      },
      ask,
      pair: {
        bankLine: line,
        dossier: summary(dossier),
        proposal: null,
        item: { itemRef, side: 'payable', open: ITEM_PAID.gross },
      },
    },
  ];
}
