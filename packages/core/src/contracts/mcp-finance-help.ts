/**
 * The assistant takes To do's questions off the owner's hands (Whombat finance.md, “The assistant”; session minor 111,
 * `FINANCE_ASSISTANT_HELP_MINOR`): two short reads (where the money stands, what waits in To do), saving many of To do's
 * answers the owner gave in their Chat at once, a file from the owner's Chat into Finance, and one of To do's questions
 * shown in their Chat as a card with To do's own answers. Spread into `FINANCE_MCP_TOOLS` (`./mcp-finance`), so
 * they are served, checked and kept private exactly as Finance's other tools: only in the owner's own turns while
 * Finance is on. Kept in a file of its own so `mcp-finance.ts` stays readable.
 */
import { z } from 'zod';
import { IsoDate } from '../domain/common.js';
import {
  AccountCode,
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceCounterpartyId,
  FinanceDossierId,
  FinanceTodoCounts,
  PayrollPart,
  PayrollPeriod,
  PeriodKey,
  QuestionReason,
} from '../domain/finance.js';
import { FinanceBusinessFigures } from '../domain/finance-figures.js';
import { FinancePeriodReadiness } from '../domain/finance-money-picture.js';
import { FinanceQuestionEntry } from '../domain/finance-question-card.js';
import { ItemAnswer } from '../domain/finance-receipt-types.js';
import { FinanceSetupKey } from '../domain/finance-setup.js';
import { SupplierChoiceKey } from '../domain/finance-supplier-choice.js';
import { CurrencyCode, FinanceDate, MinorAmount } from '../domain/finance-types.js';
import { FINANCE_ANSWERS_MAX } from '../finance/answer-batch.js';
import { AttachmentId, MessageId } from '../ids.js';
import { commitOutcome } from './errors.js';
import { FinanceSameSupplierAnswer } from './finance-same-supplier.js';
import { FinanceBusinessGroupBy, FinanceBusinessReasons } from './finance-which-business.js';
import type { McpTool } from './mcp.js';

/** How amounts travel and how to say them (as Finance's other tools). */
const MONEY =
  'Amounts are whole cents (12100 is €121,00): say them in euros as Whombat writes them (€121,00), never as cents.';
const NO_MEMORY = 'Finance’s figures, names and numbers never go into memory notes.';
/** How to talk about the books to someone who is no bookkeeper. */
const PLAIN =
  'Talk like a colleague in one to three short sentences, in plain words: no account numbers, ids, codes or bookkeeping words (say “category”, not “ledger account”; “to sort out with your accountant”, not “suspense”).';
/**
 * How to ask about To do: the owner sees no document in Chat, so a question names what it is about, and a reply button
 * answers one question only (a button that answered three at once left the owner unable to say which was which).
 */
const ONE_QUESTION =
  'ask about one thing at a time and say what it is about: who the documents are from, what for, how many, their dates and amounts, and why Whombat thinks so (“9 bills sent to you at home: 5 from an energy company and 4 from an internet provider, all paid from your own account. Are they private?”), never only a count or a name. Show each question about documents or payments as its own card with finance_show_question, so the owner sees them and answers with a tap. Reply buttons (REPLIES:) each answer one question, never several.';

/**
 * A thread the owner started from a business or period picked in To do keeps to it: the digest reads only that, and the
 * questions and answers stay there.
 */
const SCOPED =
  'When the owner picked a business or a VAT period (in To do, or by naming one), pass it as administrationId and period. A thread started from To do with one picked keeps to it by itself (scope.thread): every question, card and answer stays in that business and period, and anything outside it is refused. When the owner asks about something outside it, say in one sentence that this chat is about that business or period and that they can ask from To do for the rest. Never say the period is ready or done because nothing waits here: use readiness for the selected return. If it is missing, direct the owner to Reports to check. If it shows a missing statement, name the account and dates. If checkBalances is set, ask them to check where the two statements meet. When waitingForBank is true, tell them the bank update is still coming and skip the upload request. Filing stays the owner’s.';

/* finance_money_summary -------------------------------------------------------------------------------------------- */

export const FinanceMoneySummaryInput = z.object({
  administrationId: FinanceAdministrationId.optional().describe('One business; left out, every business'),
});
export type FinanceMoneySummaryInput = z.infer<typeof FinanceMoneySummaryInput>;

export const FinanceMoneySummaryBusiness = z.object({
  /** The business's short name. */
  name: z.string().max(60),
  /** Its figures as Finance's overview shows them: bank, result this year, VAT now, owed both ways, what to keep aside. */
  figures: FinanceBusinessFigures,
  /**
   * What the owner may spend: the bank balance less what to keep aside and the bills due soon. Null while this box
   * doesn't work it out (it then reads the parts in `figures`).
   */
  yoursToSpend: MinorAmount.nullable(),
});
export type FinanceMoneySummaryBusiness = z.infer<typeof FinanceMoneySummaryBusiness>;

export const FinanceMoneySummaryOutput = z.object({
  /** Today on the box's calendar: what “this year” and “late” are read against. */
  today: FinanceDate,
  businesses: z.array(FinanceMoneySummaryBusiness).max(100),
});
export type FinanceMoneySummaryOutput = z.infer<typeof FinanceMoneySummaryOutput>;

/* finance_todo_digest ---------------------------------------------------------------------------------------------- */

export const FinanceTodoDigestInput = z.object({
  administrationId: FinanceAdministrationId.optional().describe(
    'One business; left out, everything (in a thread kept to one business, that one)',
  ),
  period: PeriodKey.optional().describe(
    'Only what the VAT return of this period needs (2026-Q1, 2026-03 or 2026), as To do’s filter dates it; left out, every period (in a thread kept to one period, that one)',
  ),
});
export type FinanceTodoDigestInput = z.infer<typeof FinanceTodoDigestInput>;

/** The most groups or samples of one kind the digest names; `waiting` counts them all. */
export const FINANCE_DIGEST_GROUPS_MAX = 30;
/** The most bank lines a payment group lists by id. */
export const FINANCE_DIGEST_GROUP_LINES_MAX = 60;
/** The most documents a “Which business?” group names; `waiting` counts them all. */
export const FINANCE_DIGEST_GROUP_DOCUMENTS_MAX = 8;
/** The most suppliers a “Which business?” group names, with how many of its documents each sent. */
export const FINANCE_DIGEST_GROUP_SUPPLIERS_MAX = 10;
/** The most invoices a supplier card names. */
export const FINANCE_DIGEST_CARD_SAMPLES_MAX = 5;
/** The longest `about`: a few words of what a document is for. */
export const FINANCE_DIGEST_ABOUT_MAX = 80;

const Name = z.string().max(200);
const Count = z.number().int().min(0);
/** To do's own key for the card that asks it (`finance_show_question` shows it); null when no single card does. */
const Card = FinanceQuestionEntry.nullable();

/** A payment as the digest names it: enough to say what it was and to answer it. */
export const FinanceDigestPayment = z.object({
  bankLineId: FinanceBankLineId,
  date: FinanceDate,
  /** Money out below zero. */
  amount: MinorAmount,
  currency: CurrencyCode,
  /** Who it went to or came from, as the bank names them; for a card payment, the shop. */
  party: Name.nullable(),
  /** A card payment's shop and day, read from the bank's words. */
  cardPayment: z.boolean(),
  /** A few of the bank's own words, when they say more than the party. */
  words: z.string().max(120).nullable(),
});
export type FinanceDigestPayment = z.infer<typeof FinanceDigestPayment>;

/** Payments that wait for “What was this for?”, by party and direction. */
export const FinanceDigestPaymentGroup = z.object({
  administrationId: FinanceAdministrationId,
  party: Name.nullable(),
  direction: z.enum(['in', 'out']),
  count: z.number().int().min(1),
  /** Their amounts added up (money out below zero), in `currency`. */
  total: MinorAmount,
  currency: CurrencyCode,
  first: FinanceDate,
  last: FinanceDate,
  /** Card payments at shops (grouped by the shop). */
  cardPayment: z.boolean(),
  /**
   * The answer the bank's own words make sure of, when there is one (as To do offers it first): the answer, and after a
   * colon what it is for a payroll part, the accountant or an own transfer (`for_accountant: net salary`,
   * `own_transfer: own account`).
   */
  sure: z.string().max(40).nullable(),
  /**
   * Money out to a supplier on Whombat's own list: the cost category it usually is (`hosting` for a domain registrar),
   * Whombat's guess to ask about, never an answer. Left out when there is none.
   */
  likely: SupplierChoiceKey.optional(),
  /** Every payment of the group by id (at most 60): what an answer for the group names. */
  bankLineIds: z.array(FinanceBankLineId).max(FINANCE_DIGEST_GROUP_LINES_MAX),
  samples: z.array(FinanceDigestPayment).max(3),
  /** To do's payment group, or for one payment on its own its row; null for payments To do shows one by one. */
  card: Card,
});
export type FinanceDigestPaymentGroup = z.infer<typeof FinanceDigestPaymentGroup>;

export const FinanceDigestDocument = z.object({
  dossierId: FinanceDossierId,
  administrationId: FinanceAdministrationId.nullable(),
  /** Who it is from (or for, a sale). */
  party: Name.nullable(),
  date: FinanceDate.nullable(),
  total: MinorAmount.nullable(),
  currency: CurrencyCode.nullable(),
});
export type FinanceDigestDocument = z.infer<typeof FinanceDigestDocument>;

/**
 * A few words of what a document is for, as Finance read them on it (the first of its lines' descriptions that says
 * something), so a question can say what the owner is asked about; null when nothing was read.
 */
const About = z.string().max(FINANCE_DIGEST_ABOUT_MAX).nullable();
const InvoiceNumber = z.string().max(80).nullable();

/** A document of a “Which business?” group, as the digest names it. */
export const FinanceDigestGroupDocument = FinanceDigestDocument.extend({
  invoiceNumber: InvoiceNumber,
  /** The business whose account paid it, when To do knows its one payment; null when unknown. Evidence only. */
  paidFrom: FinanceAdministrationId.nullable(),
  about: About.optional(),
});
export type FinanceDigestGroupDocument = z.infer<typeof FinanceDigestGroupDocument>;

/** One of a supplier card's invoices, as the digest names it. */
export const FinanceDigestCardSample = z.object({
  dossierId: FinanceDossierId,
  date: FinanceDate.nullable(),
  total: MinorAmount.nullable(),
  currency: CurrencyCode.nullable(),
  invoiceNumber: InvoiceNumber,
});
export type FinanceDigestCardSample = z.infer<typeof FinanceDigestCardSample>;

/**
 * What a digest keeps to: the business and the VAT period it was read for, the period's first and last day, and whether
 * the thread keeps to it (started from that selection in To do), so its questions and answers stay there too.
 */
export const FinanceDigestScope = z.object({
  administrationId: FinanceAdministrationId.optional(),
  period: PeriodKey.optional(),
  from: FinanceDate.optional(),
  to: FinanceDate.optional(),
  thread: z.boolean(),
});
export type FinanceDigestScope = z.infer<typeof FinanceDigestScope>;

export const FinanceTodoDigestOutput = z.object({
  /** What this read keeps to; left out, everything. */
  scope: FinanceDigestScope.optional(),
  /** How many items wait in each of To do's sections (and documents still being read); within `scope` when given. */
  counts: FinanceTodoCounts,
  /** Checked and balanced: one press books each (in Finance, *Book all*). */
  /** Reports' checklist, for a single business and return only. */
  readiness: FinancePeriodReadiness.optional(),
  ready: z.object({ waiting: Count, samples: z.array(FinanceDigestDocument).max(5) }),
  /** Bank payments that ask “What was this for?”, by party. */
  payments: z.object({
    waiting: Count,
    groups: z.array(FinanceDigestPaymentGroup).max(FINANCE_DIGEST_GROUPS_MAX),
  }),
  /** Suppliers whose invoices wait for one choice: what they are for. */
  suppliers: z.object({
    waiting: Count,
    cards: z
      .array(
        z.object({
          administrationId: FinanceAdministrationId,
          counterpartyId: FinanceCounterpartyId,
          name: Name,
          invoices: z.number().int().min(1),
          /** The choice made on the card, still changeable; null while it waits. */
          chosen: SupplierChoiceKey.nullable(),
          /** The choice made for the same supplier in another business: a suggestion only. */
          suggested: SupplierChoiceKey.nullable(),
          /** The choices this business's card offers (`other` takes an accountCode of the chart). */
          choices: z.array(SupplierChoiceKey).max(20),
          /** The owner keeps this business's books: its `for_accountant` is “decide later”, as the card says it. */
          ownBooks: z.literal(true).optional(),
          /** Null once a choice is made: the card no longer asks. */
          card: Card,
          /** A few of its invoices, the newest, oldest first. */
          samples: z.array(FinanceDigestCardSample).max(FINANCE_DIGEST_CARD_SAMPLES_MAX).optional(),
          /** The first and last day of its invoices. */
          first: FinanceDate.optional(),
          last: FinanceDate.optional(),
          /** What its invoices are for, as Finance read them (the newest that says). */
          about: About.optional(),
        }),
      )
      .max(FINANCE_DIGEST_GROUPS_MAX),
  }),
  /** Documents that wait for “Which business?”: groups one answer settles, then single documents. */
  whichBusiness: z.object({
    waiting: Count,
    groups: z
      .array(
        z.object({
          by: FinanceBusinessGroupBy,
          key: z.string().min(1).max(400),
          name: Name.nullable(),
          waiting: z.number().int().min(1),
          card: Card,
          /** Its first documents, oldest first. */
          documents: z.array(FinanceDigestGroupDocument).max(FINANCE_DIGEST_GROUP_DOCUMENTS_MAX).optional(),
          /** Who its documents are from, each with how many, most first. */
          suppliers: z
            .array(z.object({ name: Name.nullable(), count: z.number().int().min(1) }))
            .max(FINANCE_DIGEST_GROUP_SUPPLIERS_MAX)
            .optional(),
          /**
           * Whombat's reasons, as To do shows them: for each, the business it speaks for (null: private), what it rests
           * on and how many documents; and the answer they point to.
           */
          why: FinanceBusinessReasons.optional(),
        }),
      )
      .max(FINANCE_DIGEST_GROUPS_MAX),
    documents: z
      .array(
        FinanceDigestDocument.extend({
          /** The business the evidence leans to: a hint only. */
          leansTo: FinanceAdministrationId.nullable(),
          card: Card,
          invoiceNumber: InvoiceNumber.optional(),
          about: About.optional(),
        }),
      )
      .max(FINANCE_DIGEST_GROUPS_MAX),
  }),
  /** Receipts and invoices the bank shows no payment of: “How was it paid?”. */
  receipts: z.object({
    waiting: Count,
    /** Each with the card that asks it: its business's receipts, its supplier's invoices, or its own row. */
    samples: z.array(FinanceDigestDocument.extend({ card: Card })).max(FINANCE_DIGEST_GROUPS_MAX),
  }),
  /** What is missing to finish the books, per business (a *Later* puts one off for four weeks). */
  setup: z
    .array(
      z.object({
        administrationId: FinanceAdministrationId,
        key: FinanceSetupKey,
        kind: z.enum(['no_statements', 'statements_stop', 'opening_balance', 'earlier_returns']),
        card: Card,
      }),
    )
    .max(FINANCE_DIGEST_GROUPS_MAX),
  /** Each business's next VAT return: its period, when it is due and how much of To do books in it. */
  vatReturns: z
    .array(
      z.object({
        administrationId: FinanceAdministrationId,
        period: PeriodKey,
        due: FinanceDate.nullable(),
        waiting: Count,
      }),
    )
    .max(100),
  /** What needs the owner to open it in Finance (a document to check, one that can't be read), by reason. */
  look: z.object({
    waiting: Count,
    reasons: z
      .array(z.object({ reason: z.union([QuestionReason, z.literal('other')]), count: Count }))
      .max(20),
  }),
});
export type FinanceTodoDigestOutput = z.infer<typeof FinanceTodoDigestOutput>;

/* finance_propose_answers ------------------------------------------------------------------------------------------ */

const FiscalYearSpan = z.strictObject({ from: IsoDate, to: IsoDate });

/** A payment's answer, as the owner gives it on To do (the box reads the draft it replaces itself). */
export const FinanceProposedPaymentAnswer = z.discriminatedUnion('answer', [
  z.strictObject({ answer: z.literal('own_transfer') }),
  z.strictObject({ answer: z.literal('vat'), vatPeriod: PeriodKey }),
  z.strictObject({ answer: z.literal('vpb'), fiscalYear: FiscalYearSpan }),
  z.strictObject({ answer: z.literal('payroll'), part: PayrollPart, period: PayrollPeriod }),
  z.strictObject({ answer: z.literal('money_to_you') }),
  z.strictObject({ answer: z.literal('money_from_you') }),
  z.strictObject({ answer: z.literal('current_account') }),
  z.strictObject({ answer: z.literal('for_accountant') }),
  z.strictObject({ answer: z.literal('decide_later') }),
  z.strictObject({
    answer: z.literal('receipt_lost'),
    accountCode: AccountCode.optional().describe(
      'The cost category; left out, the one this party usually goes to',
    ),
  }),
  z.strictObject({
    answer: z.literal('no_receipt_kind'),
    accountCode: AccountCode.optional().describe(
      'The cost category; left out, the one this party usually goes to',
    ),
  }),
]);
export type FinanceProposedPaymentAnswer = z.infer<typeof FinanceProposedPaymentAnswer>;

/** One answer the owner gave, for one item of To do (a group of documents counts as one). */
export const FinanceProposedAnswer = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('payment'),
    bankLineId: FinanceBankLineId,
    answer: FinanceProposedPaymentAnswer,
  }),
  z.strictObject({
    kind: z.literal('supplier'),
    administrationId: FinanceAdministrationId,
    counterpartyId: FinanceCounterpartyId,
    choice: SupplierChoiceKey,
    accountCode: AccountCode.optional().describe('Only with choice other: a cost category of the chart'),
  }),
  z.strictObject({
    kind: z.literal('business'),
    dossierId: FinanceDossierId,
    administrationId: FinanceAdministrationId,
  }),
  z.strictObject({
    kind: z.literal('business_group'),
    by: FinanceBusinessGroupBy,
    key: z.string().min(1).max(400),
    answer: FinanceSameSupplierAnswer,
  }),
  z.strictObject({
    kind: z.literal('receipt'),
    dossierId: FinanceDossierId,
    answer: ItemAnswer.exclude(['not_receipt']),
  }),
  z.strictObject({
    kind: z.literal('setup_later'),
    administrationId: FinanceAdministrationId,
    key: FinanceSetupKey,
  }),
]);
export type FinanceProposedAnswer = z.infer<typeof FinanceProposedAnswer>;

export const FinanceProposeAnswersInput = z.object({
  answers: z.array(FinanceProposedAnswer).min(1).max(FINANCE_ANSWERS_MAX),
});
export type FinanceProposeAnswersInput = z.infer<typeof FinanceProposeAnswersInput>;

/** What was saved: how many were answered, and each one that couldn't be, with why. */
export const FinanceAnswersDone = z.object({
  done: Count,
  /**
   * Answers used for only part of what they covered (a “Which business?” group): how many of its documents changed
   * meanwhile and were left as they were.
   */
  partly: z
    .array(z.object({ at: Count, left: z.number().int().min(1) }))
    .max(FINANCE_ANSWERS_MAX)
    .optional(),
  refused: z
    .array(
      z.object({
        /** Its place in `answers` (0 is the first). */
        at: Count,
        code: z.string().max(60),
        reason: z.string().max(200).nullable(),
      }),
    )
    .max(FINANCE_ANSWERS_MAX),
});
export type FinanceAnswersDone = z.infer<typeof FinanceAnswersDone>;

/* finance_add_document --------------------------------------------------------------------------------------------- */

export const FinanceAddDocumentInput = z.object({
  attachmentId: AttachmentId.describe('A file the owner sent you in this chat'),
  administrationId: FinanceAdministrationId.optional().describe(
    'The business the owner named, for an invoice: Finance reads it as a hint and asks them when unsure',
  ),
  as: z
    .enum(['receipt', 'document'])
    .optional()
    .describe('receipt: a till receipt (a photo goes as one); document: an invoice. Left out: by the file'),
});
export type FinanceAddDocumentInput = z.infer<typeof FinanceAddDocumentInput>;

export const FinanceAddDocumentOutput = commitOutcome({
  /** In Finance now: a new document, or the same file Finance had already. */
  added: z.enum(['new', 'already_there']),
  as: z.enum(['receipt', 'document']),
  /** A receipt where the owner has more than one business: it waits for them to choose its business in Finance. */
  waitsForBusiness: z.boolean(),
});
export type FinanceAddDocumentOutput = z.infer<typeof FinanceAddDocumentOutput>;

/* finance_show_question -------------------------------------------------------------------------------------------- */

/** The most question cards one turn shows, so the owner gets a few at a time. */
export const FINANCE_QUESTION_CARDS_PER_TURN = 3;

export const FinanceShowQuestionInput = z.object({
  entry: FinanceQuestionEntry.describe('The question’s card, as finance_todo_digest gives it'),
  question: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe('The card’s words: one plain sentence naming what the question is about'),
});
export type FinanceShowQuestionInput = z.infer<typeof FinanceShowQuestionInput>;

export const FinanceShowQuestionOutput = commitOutcome({
  /** The message in this chat that holds the card. */
  messageId: MessageId,
});
export type FinanceShowQuestionOutput = z.infer<typeof FinanceShowQuestionOutput>;

/* The tools -------------------------------------------------------------------------------------------------------- */

type Personal<I extends z.ZodObject, O extends z.ZodType> = McpTool<I, O> & { personal: true };

const read = <I extends z.ZodObject, O extends z.ZodType>(t: {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
}) =>
  ({ ...t, requiredKey: null, readOnly: true as const, personal: true as const }) satisfies Personal<I, O>;

const write = <I extends z.ZodObject, O extends z.ZodType>(t: {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
}) =>
  ({ ...t, requiredKey: null, readOnly: false as const, personal: true as const }) satisfies Personal<I, O>;

export const FINANCE_HELP_MCP_TOOLS = {
  finance_money_summary: read({
    name: 'finance_money_summary',
    title: 'Where the money stands',
    description: `For “what can I spend?” and “how are we doing?”: per business the bank balance (with the day of its latest statement), the result this year, the VAT of this period, what to keep aside for tax, what customers owe and what is owed to suppliers, and how many customer invoices are late. yoursToSpend, when given, is what the owner may spend; else say the balance and what to keep aside, never a sum of your own. A balance older than a week or bank accounts without statements: say the figure is from that day. ${PLAIN} ${MONEY} ${NO_MEMORY}`,
    input: FinanceMoneySummaryInput,
    output: FinanceMoneySummaryOutput,
  }),
  finance_todo_digest: read({
    name: 'finance_todo_digest',
    title: 'What waits in To do',
    description: `What waits for the owner in To do, by kind, with counts and examples: ready to book, payments asking what they were for (grouped by who was paid, with every payment's id and Whombat's guess of the cost category when it has one), suppliers whose invoices need one choice (with a few invoices and what they are for), documents asking which business (each group with its first documents, who they are from and Whombat's reasons), receipts asking how they were paid, what is missing to finish the books, and the next VAT returns. A supplier card with ownBooks is a business whose owner keeps the books: there for_accountant is “decide later”, never an accountant. Read it before going through To do with the owner, then ${ONE_QUESTION} Save what they answer with finance_propose_answers. ${SCOPED} ${PLAIN} ${MONEY} ${NO_MEMORY}`,
    input: FinanceTodoDigestInput,
    output: FinanceTodoDigestOutput,
  }),
  finance_propose_answers: write({
    name: 'finance_propose_answers',
    title: 'Save the owner’s answers to To do’s questions',
    description: `Saves To do's answers the owner just gave you in their own message, as their own taps in To do would: a payment's answer (a quick answer, or a cost category with receipt_lost or no_receipt_kind and its accountCode), a supplier's category, a document's or a group's business (or private), how a receipt was paid (own_money, cash, later), or *Later* for a setup question. Only what the owner said or agreed to in the message you answer now, never your own guess: ask first, then save what they answer. No card: their message is their yes, so never ask them to confirm again. Ask about documents or payments with finance_show_question instead: its buttons save the owner's tap themselves. Each item once; up to 200. Each runs the owner's own command with its checks: one that changed meanwhile is left as it was and named in refused. A refused call saves nothing and names each answer that can't be saved and why: fix or drop those and call again. Remembering an answer for new payments, booking, and anything else stay the owner's own in Finance. Then say in one short sentence what you saved (none of its ids or counts of calls) and ask your next question in the same message, naming what it is about as finance_todo_digest says.`,
    input: FinanceProposeAnswersInput,
    output: commitOutcome({ answers: FinanceAnswersDone }),
  }),
  finance_add_document: write({
    name: 'finance_add_document',
    title: 'Put a file from this chat into Finance',
    description: `Puts a file the owner sent you in this chat into Finance, as their own upload would: a photo or a receipt as a receipt (they type it in Finance), an invoice as a document Finance reads and books as a suggestion. For an invoice give the business they named; Finance takes it as a hint and asks them when it can't tell. A receipt goes in their only business; with more than one it waits for them to choose (waitsForBusiness), so tell them. Only when they ask for it. No card: nothing is booked. Say in a line where it went.`,
    input: FinanceAddDocumentInput,
    output: FinanceAddDocumentOutput,
  }),
  finance_show_question: write({
    name: 'finance_show_question',
    title: 'Show one of To do’s questions in this chat',
    description: `Shows one of To do's questions to the owner in this chat as a card: the invoices or payments it is about (each one opens) and To do's own answer buttons. Use it for each question about documents or payments: one call per question, at most ${FINANCE_QUESTION_CARDS_PER_TURN} a turn. entry is the question's card from finance_todo_digest; one that no longer waits is refused (read the digest again). question is the card's words: one plain sentence naming what it is about (who it is from, what for, how many); never repeat it in your reply. The owner's tap saves the answer as their own, so never ask them to confirm it and never save it again with finance_propose_answers. End the turn with one short line and REPLIES: Next questions | Enough for now, in the owner's language.`,
    input: FinanceShowQuestionInput,
    output: FinanceShowQuestionOutput,
  }),
} as const;
