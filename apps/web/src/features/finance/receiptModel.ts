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
  InvoiceFields,
  ItemAnswer,
  ReceiptBought,
  ReceiptRate,
  VatFiling,
  VatSchemePeriod,
} from '@whombat/core';
import {
  currencyExponent,
  hotelRoomRate,
  minorToDecimal,
  parseAmount,
  receiptDecision,
  receiptShopCountry,
  receiptVatFiling,
  shopAbroadByEvidence,
} from '@whombat/core/finance';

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
  /** The currency the receipt is printed in: typed before, or read on its document; empty until the owner picks one. */
  currency: string;
  total: string;
  bought: ReceiptBought;
  vatKind: 'amounts' | 'rate' | 'none';
  /** The printed rate; null until the receipt or the owner says it (never a default). */
  rate: ReceiptRate | null;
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
  /** Where what was read on the receipt places its shop (its VAT id, else its address), or null when it doesn't say. */
  shopCountry: string | null;
  /** The owner picked the rate: a hotel room's rate stops following the date. */
  rateChosen: boolean;
  /**
   * The VAT amounts are the whole bill's: read on the document (reading never tells a room's VAT from its meals'), or
   * typed while the bill was something other than a hotel. Switching to *Hotel* clears them, so the owner types the
   * room's.
   */
  vatWholeBill: boolean;
}

/** Minor units as the form writes them back, with the currency's own decimals (`48.40`, `5000` yen). */
const asText = (minor: number | null | undefined, exponent: number) =>
  minor === null || minor === undefined ? '' : minorToDecimal(minor, exponent);

/** A printed rate the form knows, from a rate as reading writes it (`21`, `9.00`). */
function knownRate(rate: string | null): ReceiptRate | null {
  const n = rate === null ? Number.NaN : Number(rate);
  return n === 21 ? '21' : n === 9 ? '9' : null;
}

/**
 * The VAT reading found on the document: per printed rate the form knows, its own amount (at most two rates); else only
 * the total VAT, whose rate the owner picks.
 */
export function readVatParts(
  fields: Pick<InvoiceFields, 'vat' | 'totalVat'> | null | undefined,
): { parts: { rate: ReceiptRate; vat: number }[] } | { total: number | null } {
  const groups = (fields?.vat ?? []).filter((g) => g.vat !== 0);
  const parts: { rate: ReceiptRate; vat: number }[] = [];
  for (const g of groups) {
    const rate = knownRate(g.rate);
    if (!rate) return { total: fields?.totalVat ?? null };
    const same = parts.find((p) => p.rate === rate);
    if (same) same.vat += g.vat;
    else parts.push({ rate, vat: g.vat });
  }
  return parts.length > 0 && parts.length <= 2 ? { parts } : { total: fields?.totalVat ?? null };
}

/**
 * The form's first state: what the receipt was typed as before, else what reading found on its document, else the
 * bank line it pays (its amount and day). The currency and the VAT rate come only from the receipt itself, typed or
 * read; the owner picks them otherwise.
 */
export function receiptFormFrom(input: {
  dossier?: Pick<FinanceDossier, 'fields' | 'receipt'> | null;
  bankLine?: Pick<FinanceBankLine, 'amount' | 'bookingDate' | 'counterpartyName' | 'currency'> | null;
}): ReceiptForm {
  const typed = input.dossier?.receipt;
  const fields = input.dossier?.fields;
  const line = input.bankLine;
  const shopCountry = fields ? receiptShopCountry(fields) : null;
  const currency = typed?.currency ?? fields?.currency ?? '';
  const exponent = currencyExponent(currency || null);
  const amounts = typed?.vat.kind === 'amounts' ? typed.vat.parts : null;
  const read = typed ? null : readVatParts(fields);
  const readParts = read && 'parts' in read ? read.parts : null;
  const parts = amounts ?? readParts;
  const vat = asText(parts?.[0]?.vat ?? (read && 'total' in read ? read.total : null), exponent);
  const own = typed?.total ?? fields?.totalGross ?? null;
  const total =
    own !== null
      ? asText(own, exponent)
      : line
        ? asText(Math.abs(line.amount), currencyExponent(line.currency))
        : '';
  return {
    shop: typed?.shop ?? fields?.supplier.name ?? line?.counterpartyName ?? '',
    date: typed?.date ?? fields?.issueDate ?? line?.bookingDate ?? '',
    currency,
    total,
    bought: typed?.bought ?? 'other',
    vatKind: typed?.vat.kind ?? 'amounts',
    rate: parts?.[0]?.rate ?? (typed?.vat.kind === 'rate' ? typed.vat.rate : null),
    vat,
    // A hotel bill has one rate, the room's.
    second:
      parts?.[1] && typed?.bought !== 'hotel'
        ? { rate: parts[1].rate, vat: asText(parts[1].vat, exponent) }
        : null,
    horeca: typed?.horeca ?? false,
    deduct: typed?.deduct ?? false,
    giftFor: typed?.giftFor ?? 'relation',
    hotelFood: typed?.hotelFood ? asText(typed.hotelFood, exponent) : '',
    hotelFoodNone: typed?.bought === 'hotel' && !typed.hotelFood,
    stay: typed?.stay ?? 'own',
    // Without the shop's address the VAT can't be deducted: the owner ticks it when the receipt shows it.
    shopAddress: typed?.shopAddress ?? false,
    // A shop what was read places abroad starts as abroad: its VAT isn't Dutch.
    abroad: (typed?.abroad ?? false) || shopAbroadByEvidence(shopCountry),
    shopCountry,
    rateChosen: Boolean(typed && typed.vat.kind !== 'none') || Boolean(readParts),
    vatWholeBill: typed ? typed.bought !== 'hotel' && typed.vat.kind === 'amounts' : vat !== '',
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const otherRate = (rate: ReceiptRate | null): ReceiptRate => RECEIPT_RATES.find((r) => r !== rate) ?? '9';

/**
 * The form after the owner changed `patch`: each rate stays once (the second follows the first), a hotel room's rate
 * follows the receipt's day until the owner picks one, a food amount and *no food* exclude each other, and switching to
 * *Hotel* clears the VAT filled in for the whole bill, read or typed (its meals' VAT is never the room's). A hotel bill
 * has one rate, the room's: its meals go in food and drink.
 */
export function changeReceiptForm(form: ReceiptForm, patch: Partial<ReceiptForm>): ReceiptForm {
  const next = { ...form, ...patch };
  // VAT typed on a hotel bill is the room's; typed on anything else, the whole bill's.
  if (patch.vat !== undefined || patch.second !== undefined) next.vatWholeBill = next.bought !== 'hotel';
  if (patch.bought === 'hotel' && form.bought !== 'hotel' && next.vatWholeBill) {
    next.vat = '';
    next.rateChosen = false;
    next.vatWholeBill = false;
  }
  if (next.bought === 'hotel') next.second = null;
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

/**
 * What the form can't send: a field left empty, no currency picked, an amount that doesn't read (in the currency's own
 * decimals), no rate picked, a hotel bill whose food and drink is neither typed nor confirmed as none, or one rate twice.
 */
export type ReceiptFormProblem = 'missing' | 'currency' | 'amount' | 'rate' | 'food' | 'same_rate';

/**
 * An amount as typed in the form, in the currency's minor units. One separator before three digits is read as the
 * thousands it usually is (`1.250` euros), except in a currency with three decimals, where it is the decimals the form
 * writes (`1.250` dinar), also pasted with its currency code (`KWD 1.250`): the number alone decides.
 */
function formAmount(text: string, exponent: number): number | null {
  const typed = text.trim();
  if (!typed) return null;
  const number = typed.replace(/[^\d.,]/g, '');
  const decimals = exponent === 3 && /^\d{1,3}[.,]\d{3}$/.test(number);
  return parseAmount(typed, { exponent, notation: decimals ? (number.includes('.') ? 'en' : 'nl') : 'auto' });
}

/**
 * What the form sends, or what is missing or doesn't read. `seconds` is how long it was open; `aiPrefilled` says AI's
 * reading filled some of it in, so those seconds went to checking rather than typing.
 */
export function readReceiptForm(
  form: ReceiptForm,
  seconds: number,
  aiPrefilled = false,
): { ok: true; receipt: FinanceReceiptTyped } | { ok: false; problem: ReceiptFormProblem } {
  if (!form.shop.trim() || !DAY.test(form.date) || !form.total.trim())
    return { ok: false, problem: 'missing' };
  if (!/^[A-Z]{3}$/.test(form.currency)) return { ok: false, problem: 'currency' };
  const exponent = currencyExponent(form.currency);
  const money = (text: string) => formAmount(text, exponent);
  const total = money(form.total);
  if (total === null || total < 1) return { ok: false, problem: 'amount' };
  const asks = receiptQuestions(form);
  if (form.vatKind !== 'none' && form.rate === null) return { ok: false, problem: 'rate' };
  const rate = form.rate as ReceiptRate;
  let vat: FinanceReceiptTyped['vat'];
  if (form.vatKind === 'none') vat = { kind: 'none' };
  else if (form.vatKind === 'rate') vat = { kind: 'rate', rate };
  else {
    const first = money(form.vat);
    const second = form.second ? money(form.second.vat) : null;
    if (first === null || first < 0 || (form.second && (second === null || second < 0)))
      return { ok: false, problem: 'amount' };
    if (form.second && form.second.rate === rate) return { ok: false, problem: 'same_rate' };
    vat = {
      kind: 'amounts',
      parts: [
        { rate, vat: first },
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
      currency: form.currency,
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

/**
 * The words key saying what happens to the receipt's VAT, as the box will decide it; null while the form is unread.
 * `foreign`: the receipt is in another currency than the books'. A shop the receipt places abroad isn't deducted even
 * when the owner unticks *abroad*: the words then say what to correct. `vatSchemes`: the business's dated VAT schemes,
 * whose scheme on the receipt's day decides, as on the box.
 */
export function receiptOutcomeKey(
  form: ReceiptForm,
  vatFiling: VatFiling | null | undefined,
  foreign = false,
  vatSchemes?: readonly VatSchemePeriod[],
): string | null {
  const read = readReceiptForm(form, 0);
  if (!read.ok) return null;
  const byEvidence = shopAbroadByEvidence(form.shopCountry);
  const filing = receiptVatFiling(vatSchemes, read.receipt.date, vatFiling ?? null);
  const decision = receiptDecision(read.receipt, filing, foreign || byEvidence);
  if (decision.why === 'abroad' && byEvidence && !foreign && !read.receipt.abroad)
    return 'fin.rc.outcome.shop_abroad';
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

/**
 * The buttons an item's question offers: on a receipt, with `card` (a box from session minor 108), the business card
 * first; own money (twice for fuel), the cash box, not a receipt, later. What the owner said it was paid with comes
 * first.
 */
export function itemAnswerActions(
  ask: FinanceItemAsk,
  administrationId: string,
  card = false,
): ItemAnswerAction[] {
  const one = (answer: ItemAnswer, keepVat?: true): ItemAnswerAction => ({
    kind: 'item_answer',
    ask,
    administrationId,
    answer,
    ...(keepVat ? { keepVat } : {}),
  });
  const actions = [
    ...(card && ask.documentKind === 'receipt' ? [one('card')] : []),
    ...(ask.ownMoney ? [one('own_money')] : []),
    ...(ask.ownMoney && ask.fuelVat ? [one('own_money', true)] : []),
    one('cash'),
    ...(ask.canNotReceipt ? [one('not_receipt')] : []),
    one('later'),
  ];
  const said = actions.findIndex((a) => a.answer === ask.said && !a.keepVat);
  return said > 0 ? [actions[said] as ItemAnswerAction, ...actions.filter((_, i) => i !== said)] : actions;
}

/** The words key of what `readReceiptForm` couldn't send. */
export const RECEIPT_PROBLEM_KEY: Record<ReceiptFormProblem, string> = {
  missing: 'fin.rc.missing',
  currency: 'fin.rc.currencyNeeded',
  amount: 'fin.rc.badAmount',
  rate: 'fin.rc.rateNeeded',
  food: 'fin.rc.foodNeeded',
  same_rate: 'fin.rc.sameRate',
};

/** A button's words key. */
export function itemAnswerLabel(a: ItemAnswerAction): string {
  if (a.answer === 'own_money') return a.keepVat ? 'fin.item.ownMoneyKeepVat' : 'fin.item.ownMoney';
  if (a.answer === 'cash') return 'fin.item.cash';
  if (a.answer === 'card') return 'fin.item.card';
  if (a.answer === 'not_receipt') return 'fin.item.notReceipt';
  return a.ask.documentKind === 'receipt' ? 'fin.item.later' : 'fin.item.notPaidYet';
}

/**
 * The row's line: when it is from or due, the question, and what own money would do or why it can't be answered; or,
 * when a bank line of the amount may be its payment, that line (a receipt is added to it, an invoice paid from it).
 */
export function itemAskLine(
  ask: FinanceItemAsk,
  ctx: {
    t: (key: string, values?: Record<string, string | number>) => string;
    dayShort: (date: string) => string;
    money: (cents: number, currency?: string | null) => string;
  },
): string {
  if (ask.paidBy)
    return ctx.t(ask.documentKind === 'receipt' ? 'fin.item.paidByLine' : 'fin.item.paidByInvoice', {
      date: ctx.dayShort(ask.paidBy.bookingDate),
    });
  const day = ask.documentKind === 'receipt' ? ask.documentDate : (ask.dueDate ?? ask.documentDate);
  const first = ctx.t(ask.documentKind === 'receipt' ? 'fin.item.receiptLine' : 'fin.item.invoiceLine', {
    date: day ? ctx.dayShort(day) : '',
  });
  const notes = [
    ...(ask.said ? [ctx.t(`fin.item.said.${ask.said}`)] : []),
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
