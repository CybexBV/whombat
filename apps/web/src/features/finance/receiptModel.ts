/**
 * Receipts on the web (Whombat docs/decisions/finance.md, receipts with their payment and own money): the receipt
 * form's state and what it sends (`finance.receiptType`), the To do row that asks how an open receipt or invoice was
 * paid (`finance.itemAnswer`), and which payments *Book all* books right after the receipt they wait for. Pure, so it is
 * tested apart from the screens; the words come from the formatter it is given.
 */
import type {
  FinanceBankLine,
  FinanceDossier,
  FinanceItemAsk,
  FinanceProposal,
  FinanceReceiptTyped,
  FinanceTodoItem,
  ItemAnswer,
  ReceiptBought,
  ReceiptRate,
  VatFiling,
} from '@whombat/core';
import { parseAmount, receiptDecision } from '@whombat/core/finance';

export const RECEIPT_BOUGHT: readonly ReceiptBought[] = [
  'fuel',
  'food_drink',
  'hotel',
  'travel',
  'gift',
  'office',
  'other',
];
export const RECEIPT_RATES: readonly ReceiptRate[] = ['21', '9'];

/** The receipt form as typed: amounts as the person wrote them. */
export interface ReceiptForm {
  shop: string;
  date: string;
  total: string;
  bought: ReceiptBought;
  vatKind: 'amounts' | 'rate' | 'none';
  rate: ReceiptRate;
  vat: string;
  /** A second rate's line, when the receipt prints two. */
  second: { rate: ReceiptRate; vat: string } | null;
  horeca: boolean;
  deduct: boolean;
  giftFor: 'relation' | 'staff';
  hotelFood: string;
  stay: 'own' | 'staff';
  shopAddress: boolean;
  abroad: boolean;
}

/** Cents as the form writes them back (`48.40`). */
const asText = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '' : (cents / 100).toFixed(2);

/**
 * The form's first state: what the receipt was typed as before, else what reading found on its document, else the
 * bank line it pays (its amount and day).
 */
export function receiptFormFrom(input: {
  dossier?: Pick<FinanceDossier, 'fields' | 'receipt'> | null;
  bankLine?: Pick<FinanceBankLine, 'amount' | 'bookingDate' | 'counterpartyName'> | null;
}): ReceiptForm {
  const typed = input.dossier?.receipt;
  const fields = input.dossier?.fields;
  const line = input.bankLine;
  const amounts = typed?.vat.kind === 'amounts' ? typed.vat.parts : null;
  return {
    shop: typed?.shop ?? fields?.supplier.name ?? line?.counterpartyName ?? '',
    date: typed?.date ?? fields?.issueDate ?? line?.bookingDate ?? '',
    total: asText(typed?.total ?? fields?.totalGross ?? (line ? Math.abs(line.amount) : null)),
    bought: typed?.bought ?? 'other',
    vatKind: typed?.vat.kind ?? 'amounts',
    rate: amounts?.[0]?.rate ?? (typed?.vat.kind === 'rate' ? typed.vat.rate : '21'),
    vat: asText(amounts?.[0]?.vat ?? (typed ? null : (fields?.totalVat ?? null))),
    second: amounts?.[1] ? { rate: amounts[1].rate, vat: asText(amounts[1].vat) } : null,
    horeca: typed?.horeca ?? false,
    deduct: typed?.deduct ?? false,
    giftFor: typed?.giftFor ?? 'relation',
    hotelFood: asText(typed?.hotelFood ?? null),
    stay: typed?.stay ?? 'own',
    shopAddress: typed?.shopAddress ?? true,
    abroad: typed?.abroad ?? false,
  };
}

/** Which of the choice's own questions the form asks. */
export function receiptQuestions(form: Pick<ReceiptForm, 'bought' | 'horeca'>): {
  horeca: boolean;
  deduct: boolean;
  giftFor: boolean;
  hotel: boolean;
} {
  return {
    horeca: form.bought === 'food_drink',
    deduct: (form.bought === 'food_drink' && !form.horeca) || form.bought === 'gift',
    giftFor: form.bought === 'gift',
    hotel: form.bought === 'hotel',
  };
}

const money = (text: string) => (text.trim() ? parseAmount(text.trim(), { notation: 'auto' }) : null);

/**
 * What the form sends, or what is missing or doesn't read. `seconds` is how long it was open; `aiPrefilled` says AI's
 * reading filled some of it in, so those seconds went to checking rather than typing.
 */
export function readReceiptForm(
  form: ReceiptForm,
  seconds: number,
  aiPrefilled = false,
): { ok: true; receipt: FinanceReceiptTyped } | { ok: false; problem: 'missing' | 'amount' } {
  const total = money(form.total);
  if (!form.shop.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(form.date) || !form.total.trim())
    return { ok: false, problem: 'missing' };
  if (total === null || total < 1) return { ok: false, problem: 'amount' };
  const asks = receiptQuestions(form);
  let vat: FinanceReceiptTyped['vat'];
  if (form.vatKind === 'none') vat = { kind: 'none' };
  else if (form.vatKind === 'rate') vat = { kind: 'rate', rate: form.rate };
  else {
    const first = money(form.vat);
    const second = form.second ? money(form.second.vat) : null;
    if (first === null || first < 0 || (form.second && (second === null || second < 0)))
      return { ok: false, problem: 'amount' };
    vat = {
      kind: 'amounts',
      parts: [
        { rate: form.rate, vat: first },
        ...(form.second && second !== null ? [{ rate: form.second.rate, vat: second }] : []),
      ],
    };
  }
  const hotelFood = asks.hotel ? money(form.hotelFood) : null;
  if (asks.hotel && form.hotelFood.trim() && (hotelFood === null || hotelFood < 0))
    return { ok: false, problem: 'amount' };
  return {
    ok: true,
    receipt: {
      shop: form.shop.trim(),
      date: form.date,
      total,
      vat,
      bought: form.bought,
      ...(asks.horeca ? { horeca: form.horeca } : {}),
      ...(asks.giftFor ? { giftFor: form.giftFor } : {}),
      ...(asks.hotel ? { hotelFood: hotelFood ?? 0, stay: form.stay } : {}),
      ...(asks.deduct ? { deduct: form.deduct } : {}),
      shopAddress: form.shopAddress,
      abroad: form.abroad,
      typingSeconds: Math.max(0, Math.min(3600, Math.round(seconds))),
      ...(aiPrefilled ? { aiPrefilled: true } : {}),
    },
  };
}

/** The words key saying what happens to the receipt's VAT, as the box will decide it; null while the form is unread. */
export function receiptOutcomeKey(form: ReceiptForm, vatFiling: VatFiling | null | undefined): string | null {
  const read = readReceiptForm(form, 0);
  if (!read.ok) return null;
  const decision = receiptDecision(read.receipt, vatFiling ?? null);
  return decision.deductible ? 'fin.rc.outcome.yes' : `fin.rc.outcome.${decision.why ?? 'by_choice'}`;
}

/** An answer to an item's question, as a To do button sends it. */
export interface ItemAnswerAction {
  kind: 'item_answer';
  ask: FinanceItemAsk;
  administrationId: string;
  answer: ItemAnswer;
  /** Fuel paid with own money: keep its VAT in the return. */
  keepVat?: true;
}

/** The buttons an item's question offers: own money (twice for fuel), the cash box, not a receipt, later. */
export function itemAnswerActions(ask: FinanceItemAsk, administrationId: string): ItemAnswerAction[] {
  const one = (answer: ItemAnswer, keepVat?: true): ItemAnswerAction => ({
    kind: 'item_answer',
    ask,
    administrationId,
    answer,
    ...(keepVat ? { keepVat } : {}),
  });
  return [
    ...(ask.ownMoney ? [one('own_money')] : []),
    ...(ask.ownMoney && ask.fuelVat ? [one('own_money', true)] : []),
    one('cash'),
    ...(ask.canNotReceipt ? [one('not_receipt')] : []),
    one('later'),
  ];
}

/** A button's words key. */
export function itemAnswerLabel(a: ItemAnswerAction): string {
  if (a.answer === 'own_money') return a.keepVat ? 'fin.item.ownMoneyKeepVat' : 'fin.item.ownMoney';
  if (a.answer === 'cash') return 'fin.item.cash';
  if (a.answer === 'not_receipt') return 'fin.item.notReceipt';
  return a.ask.documentKind === 'receipt' ? 'fin.item.later' : 'fin.item.notPaidYet';
}

/** The row's line: when it is from or due, the question, and what own money would do or why it can't be answered. */
export function itemAskLine(
  ask: FinanceItemAsk,
  ctx: {
    t: (key: string, values?: Record<string, string | number>) => string;
    dayShort: (date: string) => string;
    money: (cents: number, currency?: string | null) => string;
  },
): string {
  const day = ask.documentKind === 'receipt' ? ask.documentDate : (ask.dueDate ?? ask.documentDate);
  const first = ctx.t(ask.documentKind === 'receipt' ? 'fin.item.receiptLine' : 'fin.item.invoiceLine', {
    date: day ? ctx.dayShort(day) : '',
  });
  const notes = [
    ...(ask.ownMoney && ask.fuelVat
      ? [ctx.t('fin.item.fuelVat', { vat: ctx.money(ask.fuelVat, ask.currency) })]
      : []),
    ...(ask.ownMoneyBlocked ? [ctx.t(`fin.item.blocked.${ask.ownMoneyBlocked}`)] : []),
  ];
  return [first.replace(/^ · /, ''), ...notes].join(' ');
}

/** The body an item answer sends. */
export function itemAnswerBody(a: ItemAnswerAction) {
  return {
    administrationId: a.administrationId,
    dossierId: a.ask.dossierId,
    itemRef: a.ask.itemRef,
    answer: a.answer,
    open: a.ask.open,
    ...(a.keepVat ? { keepVat: true } : {}),
  };
}

/** Whether a draft waits only for the document draft that opens its item: the id of that draft, or null. */
export function waitsOnlyFor(
  proposal: Pick<FinanceProposal, 'lookReasons' | 'problems'> | null,
): string | null {
  const reasons = proposal?.lookReasons ?? [];
  if (!proposal || proposal.problems.length > 0 || reasons.length !== 1) return null;
  const [reason] = reasons;
  return reason?.code === 'item_not_in_books' && reason.waitsFor ? reason.waitsFor : null;
}

/**
 * The payments *Book all* books right after the draft each waits for: by that draft's id, the payments in the order
 * shown. A payment with any other reason to look stays for the owner.
 */
export function bookAllFollowers(
  items: readonly FinanceTodoItem[],
): ReadonlyMap<string, Pick<FinanceProposal, 'id' | 'version'>[]> {
  const followers = new Map<string, Pick<FinanceProposal, 'id' | 'version'>[]>();
  for (const item of items) {
    const leader = waitsOnlyFor(item.proposal);
    if (!leader || !item.proposal) continue;
    followers.set(leader, [
      ...(followers.get(leader) ?? []),
      { id: item.proposal.id, version: item.proposal.version },
    ]);
  }
  return followers;
}
