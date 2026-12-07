/**
 * One plain choice per supplier (session minor 90, `FINANCE_SUPPLIER_CHOICE_MINOR`): when a supplier's invoices wait on
 * the suspense account because Finance doesn't know what they are for, To do shows one card for that supplier in that
 * business with a few plain choices instead of one draft row per invoice. Each choice carries an account of the
 * business's chart and a VAT rule (`finance/supplier-choice.ts`); the owner's choice is learned for that supplier at
 * once and its waiting drafts are made again. Kept in a file of its own so `domain/finance.ts` stays under the
 * file-size cap. Pure.
 */
import { z } from 'zod';
import { AccountCode, type VatCode } from './finance.js';
import {
  FinanceAdministrationId,
  FinanceCounterpartyId,
  FinanceDate,
  FinanceDossierId,
} from './finance-types.js';

/**
 * What a supplier's invoices are for, in the owner's words. The plain ones each book on one account of the chart
 * template; `other` is an account the owner picks from the chart; `for_accountant` books on the suspense account on
 * purpose, with the invoice's own VAT, for the accountant to sort out later; `private` (session minor 108) takes the
 * invoices out of the business, as they aren't its. The keys from `car` on come with minor 108
 * (`SUPPLIER_CHOICE_KEYS_BEFORE_MORE`): an older app never gets them.
 */
export const SupplierChoiceKey = z.enum([
  'software',
  'hosting',
  'phone_internet',
  'accountant',
  'energy',
  'office',
  'equipment',
  'travel',
  'insurance',
  'other',
  'for_accountant',
  'car',
  'marketing',
  'rent',
  'food',
  'training',
  'freelancers',
  'bank_costs',
  'private',
]);
export type SupplierChoiceKey = z.infer<typeof SupplierChoiceKey>;

/** The choices an app below session minor 108 knows: the rest are sent to it as an account or left out. */
export const SUPPLIER_CHOICE_KEYS_BEFORE_MORE: ReadonlySet<SupplierChoiceKey> = new Set<SupplierChoiceKey>([
  'software',
  'hosting',
  'phone_internet',
  'accountant',
  'energy',
  'office',
  'equipment',
  'travel',
  'insurance',
  'other',
  'for_accountant',
]);

/**
 * Where a card's suggestion comes from (session minor 108), in the order they count: what the owner chose for the same
 * supplier in another business, Whombat's own list of well-known suppliers, then the words on its invoices.
 */
export const SupplierSuggestionSource = z.enum(['other_business', 'known_supplier', 'invoice_words']);
export type SupplierSuggestionSource = z.infer<typeof SupplierSuggestionSource>;

/** The owner's choice on a supplier's card in one business, and what it set (`finance_counterparties.supplier_choice`). */
export interface SupplierChoiceRecord {
  /**
   * The choice as a release from before session minor 108 reads it, so a box that goes back to one keeps reading its
   * cards: a newer plain choice (`car` …) is kept as `other` on its account, and `plain` names it (`recordedChoice`).
   */
  choice: SupplierChoiceKey;
  /** A plain choice newer than that release: the choice this record holds, read before `choice`. */
  plain?: SupplierChoiceKey;
  /** The account it books on; null for *Let my accountant decide*, which books on the suspense account. */
  accountCode: string | null;
  /** The VAT it teaches (null: each invoice keeps its own) and the reverse-charge rate with it. */
  vatCode: VatCode | null;
  reverseChargeRate: string | null;
  /** When the owner chose it (ISO time): something booked with it after that makes it the books' own. */
  at: string;
}

/** One choice the card offers, with the account it books on in this business. */
export const FinanceSupplierOption = z.object({
  choice: SupplierChoiceKey,
  /** The account's code in this chart; null when the chart doesn't have it yet (the choice adds it). */
  accountCode: AccountCode.nullable(),
  accountName: z.string().max(200),
});
export type FinanceSupplierOption = z.infer<typeof FinanceSupplierOption>;

/** The most supplier cards one To do carries. */
export const FINANCE_SUPPLIER_CARDS_MAX = 200;

/** The most documents one card lists (`dossiers`): *Private* takes out these and never more. */
export const FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX = 500;

/**
 * The documents a card listed, oldest first, each with the version it was shown at: what *Private* takes out of the
 * business, and only those, as they were shown.
 */
export const FinanceSupplierCardDocuments = z
  .array(z.strictObject({ id: FinanceDossierId, version: z.number().int().min(1) }))
  .min(1)
  .max(FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX)
  .refine((docs) => new Set(docs.map((d) => d.id)).size === docs.length, 'Each document once.');

/**
 * A supplier whose waiting invoices in one business follow one choice: while they wait on the suspense account for the
 * first choice, or after a choice made on this card that nothing was booked with yet (it can be changed again).
 */
export const FinanceSupplierCard = z.object({
  administrationId: FinanceAdministrationId,
  counterpartyId: FinanceCounterpartyId,
  /** The supplier's name as Finance knows it. */
  name: z.string().max(200),
  /** How many of its invoices and credit notes the choice drafts again (Whombat's own drafts nobody changed). */
  documents: z.number().int().min(1),
  /**
   * Those documents with their versions, oldest first, at most `FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX` (from session minor
   * 108): *Private* sends them back and takes out only these, so an invoice that arrived after the card was shown stays
   * in To do, and one read again or changed since refuses it.
   */
  dossiers: FinanceSupplierCardDocuments.optional(),
  /**
   * How many payments wait under the card: bank lines that only wait for one of the invoices it stands for, off To do's
   * list until the choice is made (from FINANCE_ONE_PAYMENT_ROW_MINOR; omitted when none).
   */
  payments: z.number().int().min(1).optional(),
  /** The first and last day those drafts book on: *Something else…* offers only accounts open on both and between. */
  firstDay: FinanceDate,
  lastDay: FinanceDate,
  /** The choice made on this card, while it can still be changed; null while the invoices wait for one. */
  chosen: z
    .object({
      choice: SupplierChoiceKey,
      accountCode: AccountCode.nullable(),
      accountName: z.string().max(200).nullable(),
    })
    .nullable(),
  /**
   * Whombat's suggestion: the choice made for the same supplier in another business, else (from session minor 108) one
   * from its list of well-known suppliers or from the words on the invoices. Shown first, never applied by itself.
   */
  suggested: SupplierChoiceKey.nullable(),
  /** The account `other` starts at when the suggestion is one of this chart's accounts. */
  suggestedAccountCode: AccountCode.nullable(),
  /** Where the suggestion comes from (from session minor 108; omitted without one). */
  suggestedFrom: SupplierSuggestionSource.optional(),
  /** With `invoice_words`: the word on its invoices it rests on, as printed (from session minor 108). */
  suggestedWord: z.string().max(40).optional(),
  /**
   * The plain choices, then `for_accountant`, each with its account here, and (from session minor 108) `private` with no
   * account. `other` is the chart's own picker.
   */
  options: z.array(FinanceSupplierOption).max(24),
});
export type FinanceSupplierCard = z.infer<typeof FinanceSupplierCard>;
