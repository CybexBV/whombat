/**
 * Whombat's first guess for a supplier card (Whombat finance.md, To do → Suppliers), from three places in this order:
 * what the owner chose for the same supplier in another business (their own word beats Whombat's), Whombat's list of
 * well-known suppliers (by VAT id, email domain, then name), then the words on the supplier's invoices. A guess is
 * only ever a suggestion: the card shows it first and only the owner's press uses it. Pure.
 */
import type { SupplierChoiceKey, SupplierSuggestionSource } from '../domain/finance-supplier-choice.js';
import { invoiceWordsGuess } from './invoice-words.js';
import { knownSupplierOf, type SupplierLookup } from './known-suppliers.js';

/** A card's suggestion: the choice, the account `other` starts at, where it comes from and the word it rests on. */
export interface SupplierSuggestion {
  choice: SupplierChoiceKey;
  accountCode: string | null;
  from: SupplierSuggestionSource;
  /** With `invoice_words`: the words on the invoices it rests on, as printed. */
  word?: string;
}

/** What a suggestion is made from. */
export interface SupplierSuggestionInput {
  /** The owner's choice for the same supplier in another business, as a choice here (the caller reads it). */
  elsewhere: { choice: SupplierChoiceKey; accountCode: string | null } | null;
  /** What the supplier shows of itself: its names, VAT ids and email addresses. */
  supplier: SupplierLookup;
  /** The descriptions of its invoices' lines. */
  lines: readonly (string | null | undefined)[];
}

/** The card's suggestion, or null when none of the three says anything. */
export function suggestSupplierChoice(input: SupplierSuggestionInput): SupplierSuggestion | null {
  if (input.elsewhere) return { ...input.elsewhere, from: 'other_business' };
  const known = knownSupplierOf(input.supplier);
  if (known) return { choice: known.supplier.choice, accountCode: null, from: 'known_supplier' };
  const words = invoiceWordsGuess(input.lines);
  if (words)
    return { choice: words.choice, accountCode: null, from: 'invoice_words', word: words.word.slice(0, 40) };
  return null;
}
