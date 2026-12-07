/**
 * One plain choice per supplier (session minor 90, `FINANCE_SUPPLIER_CHOICE_MINOR`, owner only): To do's supplier cards
 * (`FinanceTodoList.supplierCards`) and `finance.supplierChoice`, the owner's answer to one. The choice becomes the
 * supplier's account and VAT in that business at once, and its waiting drafts that nobody changed are made again.
 * From session minor 108 (`FINANCE_DOCUMENT_GUESSES_MINOR`) `finance.supplierChoices` makes many at once: *Use all
 * suggestions*, each card checked as its own choice is. Part of `financeEndpoints`, kept in its own file so
 * `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import { AccountCode } from '../domain/finance.js';
import {
  FINANCE_SUPPLIER_CARDS_MAX,
  FinanceSupplierCard,
  FinanceSupplierCardDocuments,
  SupplierChoiceKey,
} from '../domain/finance-supplier-choice.js';
import { FinanceAdministrationId, FinanceCounterpartyId } from '../domain/finance-types.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The owner's choice on a supplier card, against the card as it was shown. */
const ChoiceFields = {
  administrationId: FinanceAdministrationId,
  choice: SupplierChoiceKey,
  /** The account picked from the chart: only with `other`, and only there. */
  accountCode: AccountCode.optional(),
  /**
   * The card's choice as it was shown, with the account it showed (null while it waited): another choice or account
   * since refuses as `stale`, so two screens never overwrite each other's *Something else…* unseen.
   */
  expected: z
    .strictObject({
      choice: SupplierChoiceKey,
      accountCode: AccountCode.nullable(),
    })
    .nullable(),
  /**
   * With `private` (session minor 108), and only there: the documents the card listed, each at the version it showed
   * (`FinanceSupplierCard.dossiers`). Only these leave the business; one of them changed since (gone from the card, or
   * read again or edited) refuses as `stale`, and one that came after stays.
   */
  dossiers: FinanceSupplierCardDocuments.optional(),
};
const accountWithOther = (b: { choice: SupplierChoiceKey; accountCode?: string | undefined }) =>
  (b.choice === 'other') === (b.accountCode !== undefined);
const ACCOUNT_WITH_OTHER = {
  message: 'An account goes with Something else, and only there.',
  path: ['accountCode'],
};
const documentsWithPrivate = (b: { choice: SupplierChoiceKey; dossiers?: unknown[] | undefined }) =>
  (b.choice === 'private') === (b.dossiers !== undefined);
const DOCUMENTS_WITH_PRIVATE = {
  message: 'The card’s documents go with Private, and only there.',
  path: ['dossiers'],
};
/** *Private* also leaves the supplier's later mail alone: only its own card, whose words say so, makes it. */
const notPrivate = (b: { choice: SupplierChoiceKey }) => b.choice !== 'private';
const NOT_PRIVATE = {
  message: 'Private is chosen on its own card, never with Use all suggestions.',
  path: ['choice'],
};

export const FinanceSupplierChoiceBody = z
  .strictObject(ChoiceFields)
  .refine(accountWithOther, ACCOUNT_WITH_OTHER)
  .refine(documentsWithPrivate, DOCUMENTS_WITH_PRIVATE);
export type FinanceSupplierChoiceBody = z.infer<typeof FinanceSupplierChoiceBody>;

/** What the choice did: how many drafts were made again, how many of those can be booked now, and the card now. */
export const FinanceSupplierChoiceDone = z.object({
  redrafted: Count,
  /** Of those, the drafts with nothing left to settle: *Book all* books them. */
  ready: Count,
  /** With *Private* (from session minor 108): the invoices taken out of the business. */
  private: Count.optional(),
  /** The card as it stands now (the choice made, changeable until something is booked with it); null once it's gone. */
  card: FinanceSupplierCard.nullable(),
});
export type FinanceSupplierChoiceDone = z.infer<typeof FinanceSupplierChoiceDone>;

/**
 * *Use all suggestions* (from session minor 108): the cards' choices the owner left ticked, each against its card. Never
 * *Private*, which is made on its own card only.
 */
export const FinanceSupplierChoicesBody = z.strictObject({
  choices: z
    .array(
      z
        .strictObject({ counterpartyId: FinanceCounterpartyId, ...ChoiceFields })
        .refine(accountWithOther, ACCOUNT_WITH_OTHER)
        .refine(notPrivate, NOT_PRIVATE)
        .refine(documentsWithPrivate, DOCUMENTS_WITH_PRIVATE),
    )
    .min(1)
    .max(FINANCE_SUPPLIER_CARDS_MAX)
    .refine(
      (list) => new Set(list.map((c) => `${c.administrationId}|${c.counterpartyId}`)).size === list.length,
      'Each card once.',
    ),
});
export type FinanceSupplierChoicesBody = z.infer<typeof FinanceSupplierChoicesBody>;

/** A card *Use all suggestions* couldn't use, with why: it is left as it is. */
export const FinanceSupplierChoiceRefusal = z.object({
  administrationId: FinanceAdministrationId,
  counterpartyId: FinanceCounterpartyId,
  code: z.string().max(60),
  reason: z.string().max(80).nullable(),
});
export type FinanceSupplierChoiceRefusal = z.infer<typeof FinanceSupplierChoiceRefusal>;

/** What *Use all suggestions* did, all cards together. */
export const FinanceSupplierChoicesDone = z.object({
  /** Cards whose choice was used. */
  done: Count,
  redrafted: Count,
  ready: Count,
  /** Invoices taken out of their business with *Private*: always 0, as *Private* is never one of them. */
  private: Count,
  refused: z.array(FinanceSupplierChoiceRefusal).max(FINANCE_SUPPLIER_CARDS_MAX),
});
export type FinanceSupplierChoicesDone = z.infer<typeof FinanceSupplierChoicesDone>;

export const financeSupplierChoiceEndpoints = {
  supplierChoice: endpoint({
    id: 'finance.supplierChoice',
    method: 'POST',
    path: `${P}/counterparties/:counterpartyId/choice`,
    summary:
      'Choose what a supplier’s invoices in one business are for (owner only): its account and VAT are learned at once and its waiting drafts nobody changed are made again.',
    params: B.extend({ counterpartyId: FinanceCounterpartyId }),
    body: FinanceSupplierChoiceBody,
    response: FinanceSupplierChoiceDone,
  }),
  supplierChoices: endpoint({
    id: 'finance.supplierChoices',
    method: 'POST',
    path: `${P}/counterparties/choices`,
    summary:
      'Use many supplier cards’ choices at once (owner only, session minor 108): each is checked and made as its own card’s choice is; a card that refuses is named and left as it is.',
    params: B,
    body: FinanceSupplierChoicesBody,
    response: FinanceSupplierChoicesDone,
  }),
} as const;
