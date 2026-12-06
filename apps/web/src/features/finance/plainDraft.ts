/**
 * The plain booking form's model (Whombat finance.md, “The document page”): an invoice's booking as the four things an
 * owner knows (its category, how its VAT is counted, its date and its amount with VAT) and back into the booking's
 * lines, as Whombat drafts an invoice itself (`buildInvoiceProposal`): the cost or revenue line, the VAT line beside it
 * (or under reverse charge the VAT you charge yourself, as VAT due and VAT to claim back), and the amount to pay or
 * receive on its open item. Only a simple booking reads this way: one purchase or sale in the books' own currency, with
 * one category, its VAT and its open item. Anything else (a credit note, a payment, several rates or categories, an
 * amount in another currency, a rounding line, a day without VAT returns) is changed line by line in the booking's own
 * editor. Pure, so it is tested without a screen.
 */
import type { FinanceAccount, FinanceProposal, ProposalLine, VatCode } from '@whombat/core';
import { EU_COUNTRIES, isReverseCharge, withReverseChargeVat } from '@whombat/core/finance';
import { isPlaceholder } from './model';

/** How VAT is counted, as the owner chooses it. */
export type PlainVat = '21' | '9' | '0' | 'none' | 'shifted';

export const PLAIN_VATS: readonly PlainVat[] = ['21', '9', '0', 'none', 'shifted'];

/** The choices a side offers: VAT is shifted to the buyer on a purchase only. */
export function plainVatsFor(side: PlainSide): readonly PlainVat[] {
  return side === 'purchase' ? PLAIN_VATS : PLAIN_VATS.filter((v) => v !== 'shifted');
}

export type PlainSide = 'purchase' | 'sale';

/** A simple booking as the plain form shows it, and where its lines are. */
export interface PlainDraft {
  side: PlainSide;
  /** The category's account code; empty while Whombat's guess waits on the suspense account. */
  category: string;
  /** How VAT is counted; null while it waits for the owner's choice. */
  vat: PlainVat | null;
  /** The amount with VAT, to pay or receive, in minor units. */
  total: number;
  /** The line that books the cost or revenue, the open item's, and the VAT lines beside them. */
  at: { main: number; item: number; vat: number[] };
}

/** What the owner typed into the form. */
export interface PlainChoice {
  category: string;
  vat: PlainVat | null;
  total: number;
}

type ChartAccount = Pick<FinanceAccount, 'code' | 'role' | 'type'>;

const VAT_ROLES: ReadonlySet<FinanceAccount['role']> = new Set([
  'vat_receivable',
  'vat_payable',
  'vat_reverse_charge',
]);

const PLAIN_OF_CODE: Partial<Record<VatCode, PlainVat>> = {
  nl_high: '21',
  nl_low: '9',
  nl_zero: '0',
  none: 'none',
  nl_exempt: 'none',
};

/** How a line's VAT code reads in the form; null when the form has no word for it (the line editor has). */
function plainOf(code: VatCode | null, side: PlainSide): PlainVat | null | 'review' {
  if (code === 'review') return 'review';
  if (code === null) return 'none';
  if (isReverseCharge(code)) return side === 'purchase' ? 'shifted' : null;
  return PLAIN_OF_CODE[code] ?? null;
}

/**
 * The booking as the plain form reads it, or null when it isn't a simple one (then *Change* opens the line editor). A
 * line Whombat parked on the suspense account (`suspense`) leaves the category to choose.
 */
export function readPlainDraft(
  proposal: Pick<FinanceProposal, 'kind' | 'lines' | 'bankLineId'>,
  accounts: readonly ChartAccount[],
  suspense: string | null,
): PlainDraft | null {
  const side: PlainSide | null =
    proposal.kind === 'purchase' ? 'purchase' : proposal.kind === 'sales' ? 'sale' : null;
  if (!side || proposal.bankLineId) return null;
  const lines = proposal.lines;
  if (lines.some((l) => l.sourceCurrency !== null || (l.debit > 0 && l.credit > 0))) return null;
  const role = (l: ProposalLine) => accounts.find((a) => a.code === l.accountCode)?.role ?? null;
  const itemRole = side === 'purchase' ? 'payables' : 'receivables';
  const items: number[] = [];
  const vat: number[] = [];
  const mains: number[] = [];
  lines.forEach((l, i) => {
    const r = role(l);
    if (l.itemRef || r === 'payables' || r === 'receivables') items.push(i);
    else if (VAT_ROLES.has(r)) vat.push(i);
    else mains.push(i);
  });
  const [item] = items;
  const [main] = mains;
  if (items.length !== 1 || mains.length !== 1 || item === undefined || main === undefined) return null;
  const itemLine = lines[item] as ProposalLine;
  const mainLine = lines[main] as ProposalLine;
  if (role(itemLine) !== null && role(itemLine) !== itemRole) return null;
  // A purchase costs (debit) and leaves an amount to pay (credit); a sale the other way round.
  const out = side === 'purchase' ? 'debit' : 'credit';
  const back = side === 'purchase' ? 'credit' : 'debit';
  if (!(mainLine[out] > 0) || !(itemLine[back] > 0)) return null;
  const read = plainOf(mainLine.vatCode, side);
  if (read === null) return null;
  // The VAT lines that go with it: one at the line's rate, the pair under reverse charge, none without VAT.
  const vatRole = side === 'purchase' ? 'vat_receivable' : 'vat_payable';
  const vatLines = vat.map((i) => lines[i] as ProposalLine);
  const fits =
    read === 'shifted'
      ? vat.length === 0 || vat.length === 2
      : read === '0' || read === 'none'
        ? vat.length === 0
        : vat.length <= 1 && vatLines.every((l) => role(l) === vatRole && l[out] > 0);
  if (!fits) return null;
  const debit = lines.reduce((n, l) => n + l.debit, 0);
  const credit = lines.reduce((n, l) => n + l.credit, 0);
  if (debit !== credit) return null;
  return {
    side,
    category: isPlaceholder(mainLine, suspense) ? '' : mainLine.accountCode,
    vat: read === 'review' ? null : read,
    total: itemLine[back],
    at: { main, item, vat },
  };
}

/** The accounts a category can be for a side: costs (and what the business buys to keep) or revenue, no role's. */
export function categoryAccounts<A extends ChartAccount>(accounts: readonly A[], side: PlainSide): A[] {
  return accounts.filter((a) =>
    side === 'purchase'
      ? (a.type === 'expense' && (a.role === null || a.role === 'bank_costs')) ||
        (a.type === 'asset' && a.role === null)
      : a.type === 'revenue' && a.role === null,
  );
}

/** The reverse-charge code for a supplier from this country: the Netherlands, elsewhere in the EU, or outside it. */
export function shiftedCode(country: string | null): VatCode {
  if (!country || country === 'NL') return 'nl_reverse_charge';
  return EU_COUNTRIES.has(country) ? 'eu_services' : 'non_eu_services';
}

const CODE_OF: Record<Exclude<PlainVat, 'shifted'>, VatCode> = {
  '21': 'nl_high',
  '9': 'nl_low',
  '0': 'nl_zero',
  none: 'none',
};

/** The amount without VAT in an amount with VAT at a Dutch rate, to the minor unit. */
export function netOf(total: number, rate: '21' | '9'): number {
  return Math.round((total * 100) / (100 + Number(rate)));
}

/**
 * The booking's lines once the owner chose in the plain form, or null while something is missing (a category, how VAT
 * is counted, an amount) or the chart lacks the account the VAT goes on. Only the category changed: the lines stay as
 * they are on another account, so a booking that matches its invoice to the cent stays so. A new VAT choice or amount
 * books the lines again from the amount with VAT, as Whombat drafts an invoice: the VAT keeps its code when the choice
 * is the one it had (exempt stays exempt), and under reverse charge the supplier's country picks the code (`country`).
 */
export function plainDraftLines(
  proposal: Pick<FinanceProposal, 'lines'>,
  draft: PlainDraft,
  choice: PlainChoice,
  accounts: readonly ChartAccount[],
  country: string | null,
  baseCurrency: string | null,
): ProposalLine[] | null {
  if (!choice.category || choice.vat === null || !(choice.total > 0)) return null;
  const lines = proposal.lines;
  const mainLine = lines[draft.at.main] as ProposalLine;
  const itemLine = lines[draft.at.item] as ProposalLine;
  const { placeholder: _guess, ...kept } = mainLine;
  const onCategory: ProposalLine = { ...kept, accountCode: choice.category };
  if (choice.vat === draft.vat && choice.total === draft.total)
    return lines.map((l, i) => (i === draft.at.main ? onCategory : l));

  const purchase = draft.side === 'purchase';
  const side = (amount: number, out: boolean) =>
    out === purchase ? { debit: amount, credit: 0 } : { debit: 0, credit: amount };
  const sameKind = plainOf(mainLine.vatCode, draft.side) === choice.vat;
  const item: ProposalLine = { ...itemLine, ...side(choice.total, false) };

  if (choice.vat === 'shifted') {
    const code = sameKind && mainLine.vatCode ? mainLine.vatCode : shiftedCode(country);
    const rate = mainLine.vatRate === '21' || mainLine.vatRate === '9' ? mainLine.vatRate : '21';
    const main: ProposalLine = {
      ...onCategory,
      ...side(choice.total, true),
      vatCode: code,
      vatRate: rate,
      vatBase: choice.total,
    };
    const out = withReverseChargeVat([main, item], 0, { accounts, rate: '21', baseCurrency });
    if (!out.ok) return null;
    // The open item stays last, as Whombat drafts it.
    const [first, ...rest] = out.lines;
    const itemAt = rest.findIndex((l) => l === item);
    const pair = rest.filter((_, i) => i !== itemAt);
    return [first as ProposalLine, ...pair, item];
  }

  if (choice.vat === '0' || choice.vat === 'none') {
    const code = sameKind && mainLine.vatCode ? mainLine.vatCode : CODE_OF[choice.vat];
    const main: ProposalLine = {
      ...onCategory,
      ...side(choice.total, true),
      vatCode: code,
      vatRate: code === 'nl_zero' ? '0' : null,
      vatBase: code === 'none' ? null : choice.total,
    };
    return [main, item];
  }

  const rate = choice.vat;
  const net = netOf(choice.total, rate);
  const vat = choice.total - net;
  const fields = { vatCode: CODE_OF[rate], vatRate: rate, vatBase: net };
  const main: ProposalLine = { ...onCategory, ...side(net, true), ...fields };
  if (vat === 0) return [main, item];
  const vatRole = purchase ? 'vat_receivable' : 'vat_payable';
  const known = draft.at.vat.map((i) => lines[i] as ProposalLine);
  const template =
    known.find((l) => accounts.find((a) => a.code === l.accountCode)?.role === vatRole) ?? null;
  const vatAccount = template?.accountCode ?? accounts.find((a) => a.role === vatRole)?.code ?? null;
  if (!vatAccount) return null;
  const vatLine: ProposalLine = {
    ...(template ?? { ...onCategory, itemRef: null, bankLineId: null }),
    accountCode: vatAccount,
    ...side(vat, true),
    ...fields,
  };
  return [main, vatLine, item];
}
