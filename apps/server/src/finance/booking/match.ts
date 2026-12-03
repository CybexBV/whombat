/**
 * What Whombat does with a new bank line by itself (docs/architecture/finance.md), decided from the line and the open
 * items: book it against the one open item it surely pays (core's `bestBankMatch`: a reference that names the item,
 * or the counterparty's IBAN with exactly the open amount); when the invoice it surely pays belongs to another
 * administration, ask the owner; else book the bank's own costs on the costs account. Anything less sure is left for
 * the owner. Pure.
 */
import type { DraftOrigin, ProposalLine, VatCode } from '@whombat/core';
import {
  BANK_COST_WORDS,
  type BankLineFacts,
  type BankMatch,
  bankFeeNamedParty,
  bestBankMatch,
  type OpenItemFacts,
  proposalLine,
} from '@whombat/core/finance';
import { type CounterpartyIbanHolder, counterpartyIdOfRef, otherCounterpartyForIban } from './facts';
import { type SettledItemFacts, settledItemHit } from './settled';

export type BankLineDecision<Item extends OpenItemFacts> =
  /** It pays (part of) one open item of its own administration. */
  | { kind: 'item'; item: Item; match: BankMatch }
  /** The bank's own costs: money out, no counterparty account, the words of a fee. */
  | { kind: 'bank_costs' }
  /** It pays an open item of another administration: the invoice stays there and the owner is asked. */
  | { kind: 'other_administration'; item: Item; match: BankMatch }
  /** Nothing sure: the line waits for the owner. */
  | { kind: 'none'; candidates: BankMatch[] };

/** Extra guards for `decideBankLine` (optional so existing callers keep working). */
export interface DecideBankLineOptions {
  /** Settled items in the last two years and open items pending drafts take in full. */
  settled?: readonly SettledItemFacts[];
  /** True when the line's counterparty IBAN names another of the business's own bank accounts. */
  ownAccount?: boolean;
}

/** Whether a bank line is a known CAMT batch (holds 2 or more transactions). */
export function isBatchBankLine(line: Pick<BankLineFacts, 'transactionCount'>): boolean {
  return line.transactionCount != null && line.transactionCount > 1;
}

/**
 * Whether a line is the bank's own costs: money out in the account's currency, no counterparty account (a supplier
 * paid is never costs), not a known CAMT batch, and the words a bank uses for a fee.
 */
export function looksLikeBankCosts(line: BankLineFacts): boolean {
  if (line.amount >= 0 || line.counterpartyIban || isBatchBankLine(line)) return false;
  return BANK_COST_WORDS.test(`${line.counterpartyName ?? ''} ${line.description}`);
}

/**
 * What to do with a line:
 * 1. Own-account lines are never matched to an invoice, asked `paid_by_other`, or drafted as a bank fee.
 * 2. Its own administration's items on a strong reference match first.
 * 3. If the line's reference hits only a settled (or pending-settled) item of its own business, draft nothing
 *    (before likely IBAN+amount matches, other-business checks and bank-fee checks).
 * 4. Its own administration's items on a likely IBAN+amount match.
 * 5. Another administration's non-receipt items on a sure match (`paid_by_other`).
 * 6. The bank's own costs (never on a known batch).
 */
export function decideBankLine<Item extends OpenItemFacts>(
  line: BankLineFacts,
  own: readonly Item[],
  others: readonly Item[] = [],
  options: DecideBankLineOptions = {},
): BankLineDecision<Item> {
  if (options.ownAccount) return { kind: 'none', candidates: [] };
  const mine = bestBankMatch(line, own);
  if (mine.match?.strength === 'strong' && mine.item)
    return { kind: 'item', item: mine.item, match: mine.match };
  if (
    options.settled &&
    options.settled.length > 0 &&
    !mine.candidates.some((c) => c.strength === 'strong') &&
    settledItemHit(line, options.settled)
  ) {
    return { kind: 'none', candidates: mine.candidates };
  }
  if (mine.match && mine.item) return { kind: 'item', item: mine.item, match: mine.match };
  // A fee's words are only a guess: a line that also surely names another business's invoice could be either, so it
  // goes to the owner as that invoice's question and waits, instead of landing on the costs account. Receipt items
  // are never asked `paid_by_other`.
  const theirs = bestBankMatch(
    line,
    others.filter((i) => i.documentKind !== 'receipt'),
  );
  if (theirs.match && theirs.item)
    return { kind: 'other_administration', item: theirs.item, match: theirs.match };
  if (looksLikeBankCosts(line)) return { kind: 'bank_costs' };
  return { kind: 'none', candidates: mine.candidates };
}

/**
 * Whether a draft on a bank line is Finance's own unedited draft on a known batch line (2+ transactions), which waits
 * in `look` ("This payment holds N payments: check what it pays."). Returns the transaction count (> 1) when true,
 * else null. Drafts the owner chose (Pays an invoice, an answer, a manual draft, or an edited draft) return null.
 */
export function financeDraftOnBatchLine(
  line: Pick<BankLineFacts, 'transactionCount'>,
  draft: {
    madeBy: 'person' | 'assistant' | 'rule' | 'import';
    origin?: DraftOrigin | null;
    edited?: boolean;
    version?: number;
  },
): number | null {
  if (!isBatchBankLine(line)) return null;
  const unedited = !draft.edited && (draft.version === undefined || draft.version === 1);
  if (!unedited) return null;
  if (draft.madeBy === 'rule') return line.transactionCount as number;
  if (draft.origin?.kind === 'match' || draft.origin?.kind === 'bank_fee')
    return line.transactionCount as number;
  return null;
}

/**
 * For an unedited `bank_fee` draft, returns the named party when its bank line names a party other than the account's
 * own bank ("This looks like a fee, but it names <party>: check it."), else null. A name made only of fee words
 * ("Service fee") names no party and returns null. For drafts from before `origin` was stored, passing
 * `costsAccountCode` lets `rule`-made drafts on the costs account be checked too.
 */
export function bankFeeOtherParty(
  line: Pick<BankLineFacts, 'counterpartyName'>,
  draft: {
    origin?: DraftOrigin | null;
    edited?: boolean;
    version?: number;
    madeBy?: 'person' | 'assistant' | 'rule' | 'import';
    lines?: readonly ProposalLine[];
  },
  accountIban: string | null | undefined,
  costsAccountCode?: string | null,
): string | null {
  const unedited = !draft.edited && (draft.version === undefined || draft.version === 1);
  if (!unedited) return null;
  const isBankFee =
    draft.origin?.kind === 'bank_fee' ||
    (draft.origin == null &&
      draft.madeBy === 'rule' &&
      !!costsAccountCode &&
      !!draft.lines?.some((l) => l.accountCode === costsAccountCode));
  if (!isBankFee) return null;
  return bankFeeNamedParty(line.counterpartyName, accountIban);
}

/**
 * For a `match` (or `pays_item`, or pre-origin `rule`) draft settling an item, returns the other counterparty when
 * the line's IBAN is a known IBAN of another counterparty on the box and of none of the item's counterparty's
 * ("This account belongs to <party>: check that this is the right invoice."), else null.
 */
export function matchDraftOtherCounterpartyIban(
  line: Pick<BankLineFacts, 'counterpartyIban'>,
  draft: {
    origin?: DraftOrigin | null;
    madeBy: 'person' | 'assistant' | 'rule' | 'import';
    counterpartyId?: string | null;
    lines: readonly ProposalLine[];
  },
  holdersByIban: ReadonlyMap<string, readonly CounterpartyIbanHolder[]>,
): CounterpartyIbanHolder | null {
  const isMatch =
    draft.origin?.kind === 'match' ||
    draft.origin?.kind === 'pays_item' ||
    (draft.origin == null && draft.madeBy === 'rule');
  if (!isMatch) return null;
  const itemLine = draft.lines.find((l) => l.itemRef !== null);
  if (!itemLine?.itemRef) return null;
  const itemCounterpartyId =
    itemLine.counterpartyId ?? counterpartyIdOfRef(itemLine.itemRef) ?? draft.counterpartyId ?? null;
  return otherCounterpartyForIban(line.counterpartyIban, itemCounterpartyId, holdersByIban);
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
