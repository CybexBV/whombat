/**
 * AI reading of the accountant's files (docs/architecture/finance.md, “The accountant's documents”): for a business whose
 * owner allowed AI reading, the files Finance's own rules couldn't tell (minutes, printed returns, approvals, letters)
 * are read in Finance's quiet reading turn. The model sees the file's text as data and the few facts of its business it
 * needs, and answers with `finance_accountant_report` alone: what the file is, and facts that each name their page and
 * the words they stand in. Whombat keeps a fact only when those words are on that page. Pure.
 */
import { z } from 'zod';
import {
  AccountantDocKind,
  AccountantFileRole,
  AccountantTopic,
  FINANCE_ACCOUNTANT_FACTS_MAX,
} from './finance-accountant.js';
import { FinanceAccountantFileId } from './finance-types.js';

const Text = (max: number) => z.string().max(max);

/** The longest explanation of a file AI may give; a longer one is cut. Shown as AI's words, never as Whombat's. */
export const FINANCE_ACCOUNTANT_EXPLANATION_MAX = 600;
/** The longest quote a fact may stand on (`AccountantFactEvidence`); a fact with a longer one is left out. */
export const FINANCE_ACCOUNTANT_QUOTE_MAX = 300;

/** The one tool a reading of an accountant's file is served. */
export const FINANCE_ACCOUNTANT_READ_TOOL_NAMES = ['finance_accountant_report'] as const;

/**
 * What a reading of one accountant's file is told besides the file itself (`FinanceReadDispatchContext.accountant`):
 * the file, and the facts of its own business the model needs to place it. Nothing of any other business, and nothing
 * of the books.
 */
export const FinanceAccountantReadContext = z.object({
  fileId: FinanceAccountantFileId,
  business: z.object({
    /** The business's legal name, as its documents write it. */
    name: Text(200),
    legalForm: Text(80).nullable(),
    /** How often it files VAT returns. */
    vatPeriod: z.enum(['month', 'quarter', 'year']),
    /** The month its fiscal year starts in (1 = January). */
    fiscalYearStartMonth: z.number().int().min(1).max(12),
  }),
  /** What Finance's rules guessed the file is from its words, when they guessed; the model may correct it. */
  guess: AccountantDocKind.nullable(),
  /** The file's pages, when known. */
  pages: z.number().int().min(0).nullable(),
  /** How many of its pages the model gets whole as text: a fact can only stand on one of those. */
  textPages: z.number().int().min(0),
});
export type FinanceAccountantReadContext = z.infer<typeof FinanceAccountantReadContext>;

const AiDate = z.iso.date();

/**
 * One fact the model read. Bounds are wide on purpose: a fact that breaks the rules (a key Finance doesn't know, a value
 * of the wrong type, a quote too long or not on its page) is left out by Whombat, never the whole report.
 */
export const FinanceAccountantReportFact = z.strictObject({
  /** One of the fact keys the instructions list (`vat.1a.vat`, `minutes.held_on`, …). */
  key: z.string().trim().min(1).max(80),
  /** An amount as an integer in minor units (cents), a date as `YYYY-MM-DD`, or a short text, as the key says. */
  value: z.union([z.number().int().min(-1e13).max(1e13), z.string().trim().min(1).max(200)]),
  /** An amount's currency (`EUR` when left out). */
  currency: z.string().trim().min(1).max(10).optional(),
  /** The page (1-based) the quote is on. */
  page: z.number().int().min(1).max(10_000),
  /** The exact words on that page the fact stands in, copied as they are, the value among them. */
  quote: z.string().trim().min(1).max(1000),
});
export type FinanceAccountantReportFact = z.infer<typeof FinanceAccountantReportFact>;

/**
 * Input of `finance_accountant_report`: the one tool served while reading one accountant's file. What the file is
 * (`kind`, `role`, `topic`, the period or fiscal year it is about), a short explanation in plain words, and the facts
 * it gives, each with its page and quote. `unreadable` when the text says nothing that can be told.
 */
export const FinanceAccountantReportInput = z.strictObject({
  unreadable: z.boolean().optional(),
  kind: AccountantDocKind.optional(),
  role: AccountantFileRole.optional(),
  topic: AccountantTopic.optional(),
  period: z.strictObject({ from: AiDate, to: AiDate }).nullable().optional(),
  fiscalYear: z.number().int().min(1900).max(2999).nullable().optional(),
  explanation: z.string().trim().max(2000).optional(),
  facts: z.array(FinanceAccountantReportFact).max(FINANCE_ACCOUNTANT_FACTS_MAX).optional(),
});
export type FinanceAccountantReportInput = z.infer<typeof FinanceAccountantReportInput>;
