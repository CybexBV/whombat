/**
 * The document page's and the reports' small decisions, pure so they are tested without a screen (Whombat
 * finance.md): what a draft is called so an invoice and its payment read apart, the lines a booking shows in plain
 * words, the checks as chips, where To do's stepper goes next, and which VAT boxes and lines the return shows.
 */
import type {
  DossierKind,
  FinanceAccount,
  FinanceDossier,
  FinanceProposal,
  FinanceTodoItem,
  ProposalLine,
  VatRubric,
} from '@whombat/core';
import type { VatLine } from './model';

/* Draft titles ---------------------------------------------------------------------------------------------------- */

export type DraftTitle =
  | {
      key:
        | 'fin.title.paid'
        | 'fin.title.from'
        | 'fin.title.purchase'
        | 'fin.title.sales'
        | 'fin.title.creditFrom'
        | 'fin.title.creditTo';
      party: string;
      number: string | null;
    }
  | { key: null; text: string };

type DraftLike = Pick<FinanceProposal, 'kind' | 'description' | 'invoiceNumber' | 'lines'>;

/**
 * Who a draft is with, from its description: Whombat writes “{party} · {number}” for an invoice and for the bank line
 * that pays it alike, so the number is taken off the end.
 */
export function draftParty(p: Pick<FinanceProposal, 'description' | 'invoiceNumber'>): string | null {
  const text = p.description.trim();
  const number = p.invoiceNumber?.trim();
  if (number && text.endsWith(` · ${number}`)) return text.slice(0, -(number.length + 3)).trim() || null;
  if (number && text === number) return null;
  return text || null;
}

/**
 * Money in or out on a bank draft: its line on the bank (the one that names the bank line) is debited when money came
 * in. `amount` is the bank line's own amount when the caller has it; `bankCodes`, the bank accounts' codes, find that
 * line when none names its bank line.
 */
function bankDirection(
  lines: readonly ProposalLine[],
  amount?: number,
  bankCodes?: ReadonlySet<string>,
): 'in' | 'out' | null {
  if (amount !== undefined && amount !== 0) return amount > 0 ? 'in' : 'out';
  const onBank = lines.find((l) => l.bankLineId) ?? lines.find((l) => bankCodes?.has(l.accountCode));
  if (!onBank) return null;
  return onBank.debit > 0 ? 'in' : onBank.credit > 0 ? 'out' : null;
}

/**
 * A draft's name that tells an invoice from its payment: “Paid Acme · 0412” for the bank line, “Invoice from Acme ·
 * 0412” for the invoice itself. A credit note is from a supplier when it lowers what is owed to them (its open-item
 * line is debited). Anything else keeps its own description.
 */
export function draftTitle(
  p: DraftLike,
  options: { party?: string | null; amount?: number; bankCodes?: ReadonlySet<string> } = {},
): DraftTitle {
  const party = options.party?.trim() || draftParty(p);
  const number = p.invoiceNumber?.trim() || null;
  if (!party) return { key: null, text: p.description };
  if (p.kind === 'bank') {
    const way = bankDirection(p.lines, options.amount, options.bankCodes);
    if (!way) return { key: null, text: p.description };
    return { key: way === 'in' ? 'fin.title.from' : 'fin.title.paid', party, number };
  }
  if (p.kind === 'purchase') return { key: 'fin.title.purchase', party, number };
  if (p.kind === 'sales') return { key: 'fin.title.sales', party, number };
  if (p.kind === 'credit_note') {
    const item = p.lines.find((l) => l.itemRef);
    if (!item) return { key: null, text: p.description };
    return { key: item.debit > 0 ? 'fin.title.creditFrom' : 'fin.title.creditTo', party, number };
  }
  return { key: null, text: p.description };
}

/** A title as words: the key's sentence and the number after a middle dot. */
export function titleWords(
  title: DraftTitle,
  t: (key: Exclude<DraftTitle['key'], null>, vars: { party: string }) => string,
): string {
  if (title.key === null) return title.text;
  const head = t(title.key, { party: title.party });
  return title.number ? `${head} · ${title.number}` : head;
}

/* What gets booked ------------------------------------------------------------------------------------------------ */

export interface BookedLine {
  /** The line's place in the draft, which Choose VAT names. */
  index: number;
  code: string;
  /** The account's name from the chart; the code while the chart isn't read. */
  name: string;
  /** What the line books, debit or credit, as a positive amount. */
  amount: number;
  /** The open item the invoice leaves: to pay (credited) or to receive (debited). Null for any other line. */
  item: 'pay' | 'receive' | null;
  /** Its VAT waits for the owner's choice. */
  review: boolean;
}

/**
 * A booking's lines as the document page says them: costs, revenue and VAT first, then the amount to pay or receive
 * under a rule. The open-item line is the one with an item reference, else the one on the payables or receivables.
 */
export function bookedLines(
  lines: readonly ProposalLine[],
  accounts: readonly Pick<FinanceAccount, 'code' | 'name' | 'role'>[],
): BookedLine[] {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const out = lines.map((l, index): BookedLine => {
    const account = byCode.get(l.accountCode);
    const onItem = !!l.itemRef || account?.role === 'payables' || account?.role === 'receivables';
    return {
      index,
      code: l.accountCode,
      name: account?.name ?? l.accountCode,
      amount: l.debit || l.credit,
      item: onItem ? (l.credit > 0 ? 'pay' : 'receive') : null,
      review: l.vatCode === 'review',
    };
  });
  return [...out.filter((l) => !l.item), ...out.filter((l) => l.item)];
}

/** Who the invoice is with: the customer on a sale, the supplier otherwise. */
export function partyOf(d: Pick<FinanceDossier, 'kind' | 'fields'>): string | null {
  const sale: readonly DossierKind[] = ['sales_invoice', 'sales_credit_note'];
  return (sale.includes(d.kind) ? d.fields.buyer.name : d.fields.supplier.name) ?? null;
}

/* Checks as chips ------------------------------------------------------------------------------------------------- */

export interface CheckChip {
  id: string;
  ok: boolean;
  key:
    | 'fin.dos.chip.sums'
    | 'fin.dos.chip.vat'
    | 'fin.dos.chip.dates'
    | 'fin.dos.chip.required'
    | 'fin.ck.sumsOff'
    | 'fin.ck.vatOff'
    | 'fin.ck.datesOff'
    | 'fin.ck.requiredOff'
    | 'fin.ck.creditOff'
    | 'fin.ck.vatIdOff'
    | 'fin.ck.ibanOff'
    | 'fin.ck.currencyOff';
}

const CHIP_OK = {
  sums: 'fin.dos.chip.sums',
  vat_per_rate: 'fin.dos.chip.vat',
  dates: 'fin.dos.chip.dates',
  required: 'fin.dos.chip.required',
} as const;

const CHIP_OFF = {
  sums: 'fin.ck.sumsOff',
  vat_per_rate: 'fin.ck.vatOff',
  dates: 'fin.ck.datesOff',
  required: 'fin.ck.requiredOff',
  credit_sign: 'fin.ck.creditOff',
  vat_id: 'fin.ck.vatIdOff',
  iban: 'fin.ck.ibanOff',
  currency: 'fin.ck.currencyOff',
} as const;

/**
 * The checks as short chips: the four the page always shows (totals, VAT per rate, dates, nothing missing, in that
 * order), passing or not, and any other check only when it fails, in its own failing words.
 */
export function checkChips(checks: readonly { id: string; ok: boolean }[]): CheckChip[] {
  const out: CheckChip[] = [];
  // The four in the page's own order, whatever order the box checked them in; the others after them.
  const place = (id: string) => {
    const i = Object.keys(CHIP_OK).indexOf(id);
    return i === -1 ? Object.keys(CHIP_OK).length : i;
  };
  for (const c of [...checks].sort((a, b) => place(a.id) - place(b.id))) {
    if (c.ok) {
      const key = CHIP_OK[c.id as keyof typeof CHIP_OK];
      if (key) out.push({ id: c.id, ok: true, key });
      continue;
    }
    const key = CHIP_OFF[c.id as keyof typeof CHIP_OFF];
    if (key) out.push({ id: c.id, ok: false, key });
  }
  return out;
}

/* To do's stepper ------------------------------------------------------------------------------------------------- */

/** The documents To do's items open, in To do's order, each once. */
export function todoDocuments(items: readonly Pick<FinanceTodoItem, 'dossier'>[]): string[] {
  const out: string[] = [];
  for (const i of items) {
    const id = i.dossier?.id;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export interface Step {
  /** 1-based; null when this document isn't in To do (any more). */
  at: number | null;
  total: number;
  prev: string | null;
  next: string | null;
  /** Where approving goes: the next one, else the first other one left, else null (back to To do). */
  after: string | null;
}

/**
 * Where `current` is in `order`, To do's documents as they were when stepping began. The arrows and where a decision
 * goes skip what isn't in To do any more (`open`, To do as it is now), so a decision that moves a document in To do or
 * takes it out never makes them skip or repeat one. A document that came into To do since (a full first page takes
 * the next one in when one leaves) waits for To do: the order and its count stay as they were.
 */
export function stepOf(ids: readonly string[], open: readonly string[], current: string): Step {
  const stillOpen = (id: string) => id !== current && open.includes(id);
  const i = ids.indexOf(current);
  const first = ids.find(stillOpen) ?? null;
  if (i === -1) return { at: null, total: ids.length, prev: null, next: first, after: first };
  const next = ids.slice(i + 1).find(stillOpen) ?? null;
  return {
    at: i + 1,
    total: ids.length,
    prev: ids.slice(0, i).findLast(stillOpen) ?? null,
    next,
    after: next ?? first,
  };
}

/** The decisions on a document's page that take it out of To do: private, not an invoice, a copy of another. */
export function actLeavesTodo(action: string): boolean {
  return action === 'private' || action === 'not_invoice' || action === 'duplicate';
}

/** Whether choosing this business takes the document out of To do as the address shows it, one business or none yet. */
export function choosingLeavesTodo(shown: string | undefined, administrationId: string): boolean {
  return shown !== undefined && shown !== administrationId;
}

/** Whether Enter is the page's own: not typed into a field, not on a button, link or row that takes it itself. */
export function enterIsThePages(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return true;
  const el = target as Element;
  if (el.closest('input, textarea, select, button, a, [contenteditable=""], [contenteditable="true"]'))
    return false;
  if (el.closest('[role="dialog"], [role="menu"], [tabindex]:not([tabindex="-1"])')) return false;
  return true;
}

/* The VAT return ------------------------------------------------------------------------------------------------- */

/** The return's answer first: what to pay or get back (5g), the VAT on sales (5a) and on costs (5b), in whole euros. */
export function vatHero(lines: readonly VatLine[]): {
  toPay: number;
  sales: number;
  sold: number;
  input: number;
} {
  const vat = (r: VatRubric) => lines.find((l) => l.rubric === r)?.vat ?? 0;
  const turnover: VatRubric[] = ['1a', '1b', '1c', '1d', '1e'];
  return {
    toPay: vat('5g'),
    sales: vat('5a'),
    sold: lines.filter((l) => turnover.includes(l.rubric)).reduce((n, l) => n + (l.base ?? 0), 0),
    input: vat('5b'),
  };
}

/** The boxes worth showing (an amount or lines in them, and 5g always), and how many empty ones are folded away. */
export function shownBoxes(lines: readonly VatLine[]): { shown: VatLine[]; empty: number } {
  const keep = (l: VatLine) => l.rubric === '5g' || !!l.base || !!l.vat || l.lineCount > 0;
  const shown = lines.filter(keep);
  return { shown, empty: lines.length - shown.length };
}

/**
 * Whether a line the return waits on can be answered with “No VAT on it”: one on a cost or an asset bought, whose VAT
 * is missing or marked to review. Anything else (a sale, a VAT that doesn't match) needs its booking opened.
 */
export function canSayNoVat(reason: string, accountType: FinanceAccount['type'] | undefined): boolean {
  return (
    (reason === 'no_code' || reason === 'review_code') &&
    (accountType === 'expense' || accountType === 'asset')
  );
}
