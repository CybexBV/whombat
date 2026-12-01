/**
 * What Whombat does with a new bank line by itself (docs/architecture/finance.md), decided from the line and the open
 * items: book it against the one open item it surely pays (core's `bestBankMatch`: a reference that names the item,
 * or the counterparty's IBAN with exactly the open amount); when the invoice it surely pays belongs to another
 * administration, ask the owner; else book the bank's own costs on the costs account. Anything less sure is left for
 * the owner. Pure.
 */
import type { ProposalLine, VatCode } from '@whombat/core';
import {
  type BankLineFacts,
  type BankMatch,
  bestBankMatch,
  type OpenItemFacts,
  proposalLine,
} from '@whombat/core/finance';

export type BankLineDecision<Item extends OpenItemFacts> =
  /** It pays (part of) one open item of its own administration. */
  | { kind: 'item'; item: Item; match: BankMatch }
  /** The bank's own costs: money out, no counterparty account, the words of a fee. */
  | { kind: 'bank_costs' }
  /** It pays an open item of another administration: the invoice stays there and the owner is asked. */
  | { kind: 'other_administration'; item: Item; match: BankMatch }
  /** Nothing sure: the line waits for the owner. */
  | { kind: 'none'; candidates: BankMatch[] };

/** Words banks write on their own costs, Dutch and English, as whole words. */
const COST_WORDS =
  /\b(kosten|bankkosten|betaalverkeer|betalingsverkeer|provisie|abonnementskosten|costs?|fees?|charges?|commission|service ?fee)\b/i;

/**
 * Whether a line is the bank's own costs: money out in the account's currency, no counterparty account (a supplier
 * paid is never costs), and the words a bank uses for a fee.
 */
export function looksLikeBankCosts(line: BankLineFacts): boolean {
  if (line.amount >= 0 || line.counterpartyIban) return false;
  return COST_WORDS.test(`${line.counterpartyName ?? ''} ${line.description}`);
}

/**
 * What to do with a line: its own administration's items first, then another administration's items (only a sure
 * match there; a weaker one is nobody's business to guess), then the bank's costs.
 */
export function decideBankLine<Item extends OpenItemFacts>(
  line: BankLineFacts,
  own: readonly Item[],
  others: readonly Item[] = [],
): BankLineDecision<Item> {
  const mine = bestBankMatch(line, own);
  if (mine.match && mine.item) return { kind: 'item', item: mine.item, match: mine.match };
  // A fee's words are only a guess: a line that also surely names another business's invoice could be either, so it
  // goes to the owner as that invoice's question and waits, instead of landing on the costs account.
  const theirs = bestBankMatch(line, others);
  if (theirs.match && theirs.item)
    return { kind: 'other_administration', item: theirs.item, match: theirs.match };
  if (looksLikeBankCosts(line)) return { kind: 'bank_costs' };
  return { kind: 'none', candidates: mine.candidates };
}

/**
 * The booking of the bank's costs: the bank account credited, the costs account debited (the other way round for
 * costs given back), with the costs account's VAT code (bank costs are exempt in the Netherlands).
 */
export function bankCostsLines(input: {
  line: BankLineFacts;
  bankAccountCode: string;
  costsAccountCode: string;
  costsVatCode: VatCode | null;
}): ProposalLine[] {
  const { line } = input;
  const description = (line.description || line.counterpartyName || '').slice(0, 200);
  return [
    proposalLine(input.bankAccountCode, line.amount, { description, bankLineId: line.id }),
    proposalLine(input.costsAccountCode, -line.amount, {
      description,
      vatCode: input.costsVatCode,
      vatBase: input.costsVatCode ? -line.amount : null,
      bankLineId: line.id,
    }),
  ];
}

/**
 * Items as matching should see them while drafts wait: what the journal says is open, less what draft payments
 * already take of it, so two lines of one import can't both settle the same euro.
 */
export function lessPending<Item extends OpenItemFacts>(
  items: readonly Item[],
  pending: ReadonlyMap<string, number>,
): Item[] {
  // Always copies: matching counts down what each draft it makes takes, and the journal's figures stay as read.
  return items.map((item) => ({ ...item, open: item.open - (pending.get(item.itemRef) ?? 0) }));
}
