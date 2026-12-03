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
import { hotelRoomRate, parseAmount, receiptDecision } from '@whombat/core/finance';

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

/** What *Add receipt* needs of a money-out bank line: a whole line, or the one an open receipt's question points to. */
export type ReceiptBankLine = Pick<
  FinanceBankLine,
  'id' | 'administrationId' | 'bookingDate' | 'amount' | 'currency' | 'counterpartyName'
> & { description: string | null };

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
  /** A hotel bill: the owner confirmed there is no food or drink on it. */
  hotelFoodNone: boolean;
  stay: 'own' | 'staff';
  shopAddress: boolean;
  abroad: boolean;
  /** The owner picked the rate: a hotel room's rate stops following the date. */
  rateChosen: boolean;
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
    hotelFood: typed?.hotelFood ? asText(typed.hotelFood) : '',
    hotelFoodNone: typed?.bought === 'hotel' && !typed.hotelFood,
    stay: typed?.stay ?? 'own',
    // Without the shop's address the VAT can't be deducted: the owner ticks it when the receipt shows it.
    shopAddress: typed?.shopAddress ?? false,
    abroad: typed?.abroad ?? false,
    rateChosen: Boolean(typed && typed.vat.kind !== 'none'),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const otherRate = (rate: ReceiptRate): ReceiptRate => RECEIPT_RATES.find((r) => r !== rate) ?? '9';

/**
 * The form after the owner changed `patch`: each rate stays once (the second follows the first), a hotel room's rate
 * follows the receipt's day until the owner picks one, and a food amount and *no food* exclude each other.
 */
export function changeReceiptForm(form: ReceiptForm, patch: Partial<ReceiptForm>): ReceiptForm {
  const next = { ...form, ...patch };
  if (patch.rate !== undefined) next.rateChosen = true;
  if (patch.second?.rate !== undefined && patch.second.rate === next.rate) {
    next.rate = otherRate(patch.second.rate);
    next.rateChosen = true;
  }
  if (next.bought === 'hotel' && !next.rateChosen && DAY.test(next.date))
    next.rate = hotelRoomRate(next.date);
  if (next.second && next.second.rate === next.rate)
    next.second = { ...next.second, rate: otherRate(next.rate) };
  if (patch.hotelFood?.trim()) next.hotelFoodNone = false;
  if (patch.hotelFoodNone) next.hotelFood = '';
  return next;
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
 * What the form can't send: a field left empty, an amount that doesn't read, a hotel bill whose food and drink is
 * neither typed nor confirmed as none, or one rate twice.
 */
export type ReceiptFormProblem = 'missing' | 'amount' | 'food' | 'same_rate';

/** What the form sends, or what is missing or doesn't read. `seconds` is how long it was open. */
export function readReceiptForm(
  form: ReceiptForm,
  seconds: number,
): { ok: true; receipt: FinanceReceiptTyped } | { ok: false; problem: ReceiptFormProblem } {
  const total = money(form.total);
  if (!form.shop.trim() || !DAY.test(form.date) || !form.total.trim())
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
    if (form.second && form.second.rate === form.rate) return { ok: false, problem: 'same_rate' };
    vat = {
      kind: 'amounts',
      parts: [
        { rate: form.rate, vat: first },
        ...(form.second && second !== null ? [{ rate: form.second.rate, vat: second }] : []),
      ],
    };
  }
  // A hotel bill's food and drink is never deducted: it is typed, or confirmed as none, never left out by default.
  if (asks.hotel && !form.hotelFoodNone && !form.hotelFood.trim()) return { ok: false, problem: 'food' };
  const hotelFood = asks.hotel && !form.hotelFoodNone ? money(form.hotelFood) : null;
  if (asks.hotel && !form.hotelFoodNone && (hotelFood === null || hotelFood < 0))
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
    },
  };
}

/**
 * The words key saying what happens to the receipt's VAT, as the box will decide it; null while the form is unread.
 * `foreign`: the receipt is in another currency than the books'.
 */
export function receiptOutcomeKey(
  form: ReceiptForm,
  vatFiling: VatFiling | null | undefined,
  foreign = false,
): string | null {
  const read = readReceiptForm(form, 0);
  if (!read.ok) return null;
  const decision = receiptDecision(read.receipt, vatFiling ?? null, foreign);
  return decision.deductible ? 'fin.rc.outcome.yes' : `fin.rc.outcome.${decision.why ?? 'by_choice'}`;
}

/** The roles the account editor offers: the cash box's only to a box that takes receipts with their payment. */
export function editorRoles<R extends string>(roles: readonly R[], receiptsOn: boolean): readonly R[] {
  return receiptsOn ? roles : roles.filter((r) => r !== 'cash');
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

/** The words key of what `readReceiptForm` couldn't send. */
export const RECEIPT_PROBLEM_KEY: Record<ReceiptFormProblem, string> = {
  missing: 'fin.rc.missing',
  amount: 'fin.rc.badAmount',
  food: 'fin.rc.foodNeeded',
  same_rate: 'fin.rc.sameRate',
};

/** A button's words key. */
export function itemAnswerLabel(a: ItemAnswerAction): string {
  if (a.answer === 'own_money') return a.keepVat ? 'fin.item.ownMoneyKeepVat' : 'fin.item.ownMoney';
  if (a.answer === 'cash') return 'fin.item.cash';
  if (a.answer === 'not_receipt') return 'fin.item.notReceipt';
  return a.ask.documentKind === 'receipt' ? 'fin.item.later' : 'fin.item.notPaidYet';
}

/**
 * The row's line: when it is from or due, the question, and what own money would do or why it can't be answered; or,
 * when a bank line of the amount may be its payment, that line.
 */
export function itemAskLine(
  ask: FinanceItemAsk,
  ctx: {
    t: (key: string, values?: Record<string, string | number>) => string;
    dayShort: (date: string) => string;
    money: (cents: number, currency?: string | null) => string;
  },
): string {
  if (ask.paidBy) return ctx.t('fin.item.paidByLine', { date: ctx.dayShort(ask.paidBy.bookingDate) });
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

/** A payment *Book all* books right after the draft it waits for; its description names it when it can't be booked. */
export type BookAllFollower = Pick<FinanceProposal, 'id' | 'version' | 'description'>;

/**
 * The payments *Book all* books right after the draft each waits for: by that draft's id, the payments in order. The
 * box names them on the ready draft (`bookAfter`), wherever they are listed; a payment on a loaded page whose only
 * reason to look is that draft counts too, for a box that doesn't. A payment with any other reason to look stays for
 * the owner.
 */
export function bookAllFollowers(items: readonly FinanceTodoItem[]): ReadonlyMap<string, BookAllFollower[]> {
  const followers = new Map<string, BookAllFollower[]>();
  const add = (leader: string, follower: BookAllFollower) => {
    const list = followers.get(leader) ?? [];
    if (!list.some((f) => f.id === follower.id)) list.push(follower);
    followers.set(leader, list);
  };
  for (const item of items)
    for (const follower of item.bookAfter ?? []) if (item.proposal) add(item.proposal.id, follower);
  for (const item of items) {
    const leader = waitsOnlyFor(item.proposal);
    if (!leader || !item.proposal) continue;
    const { id, version, description } = item.proposal;
    add(leader, { id, version, description });
  }
  return followers;
}

/** How many drafts *Book all* books: the ready drafts and the payments that follow them. */
export function bookAllCount(
  draftIds: readonly string[],
  followers: ReadonlyMap<string, readonly BookAllFollower[]> | undefined,
): number {
  return draftIds.reduce((n, id) => n + 1 + (followers?.get(id)?.length ?? 0), 0);
}
