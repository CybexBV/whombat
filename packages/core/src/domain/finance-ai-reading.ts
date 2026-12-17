/**
 * Reading receipt photos and unreadable PDFs with AI (Whombat finance.md): per-business opt-in setting, model choices
 * with where each model runs, the AI reading state stored on a dossier, the quiet turn's context, and the single report
 * tool input. Kept in its own file so `domain/finance.ts` stays under the file-size cap. Pure.
 */
import { z } from 'zod';
import { AgentProvider } from './agent.js';
import { FinanceAccountantReadContext } from './finance-accountant-ai.js';
import { FINANCE_ADMINISTRATIONS_MAX } from './finance-limits.js';
import { ReceiptBought, ReceiptVat } from './finance-receipt-types.js';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceAiReadId,
  FinanceDate,
  FinanceDocumentId,
  FinanceDossierId,
  MinorAmount,
  NonNegativeAmount,
  PostalAddress,
  VatRate,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);
const ReceiptGiftFor = z.enum(['relation', 'staff']);
const ReceiptStay = z.enum(['own', 'staff']);

/**
 * Where a model runs, shown right beside the opt-in switch so the owner knows where a document goes:
 * - `local`: a model on the owner's own network (a private or local address);
 * - `internet`: the box's custom model at a public internet address (`host`);
 * - `cloud`: a cloud vendor directly (`label`: `Anthropic`, `OpenAI`);
 * - `gateway`: a cloud vendor (`host`) through the AI gateway (`label`).
 */
export const FinanceAiModelWhere = z.object({
  kind: z.enum(['local', 'internet', 'cloud', 'gateway']),
  /** Vendor, gateway or local model label (`Anthropic`, `OpenAI`, local label, gateway name): words only. */
  label: Text(160).nullable(),
  /**
   * The address for `local` and `internet` as people read it, scheme and path included (`http://10.100.0.5:11434/v1`),
   * as long as a model's address may be; the vendor for `gateway`.
   */
  host: Text(2000).nullable(),
  /** The AI gateway's address as people read it, scheme and path included (`https://gateway.example.com/v1`). */
  address: Text(2000).nullable().optional(),
  /**
   * What the place is, whatever it is called: the scheme, address, port and path of a model on the network
   * (`https://10.100.0.5:11434/v1`), the AI gateway's connection, its address and the vendor behind it, or the vendor. Renaming a
   * model or a connection, or picking another default model at the same address, leaves it as it is. An address too
   * long to keep whole is known by its start and a digest of all of it.
   */
  id: Text(400).optional(),
});
export type FinanceAiModelWhere = z.infer<typeof FinanceAiModelWhere>;

/**
 * Whether two routes are the same place: what the owner agreed to for a business and where a read would go now. The
 * place's identity counts (`id`), never its display words; a route without one compares by kind and address only.
 */
export function sameAiRoute(
  a: FinanceAiModelWhere | null | undefined,
  b: FinanceAiModelWhere | null | undefined,
) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.id !== undefined && b.id !== undefined) return a.id === b.id;
  return (a.host ?? null) === (b.host ?? null);
}

/**
 * The addresses the box checked a read's model at, bound to the turn: the runner connects to these and no others, so
 * a name that resolves somewhere else by the time the turn connects can't take the document there.
 */
export const FinanceReadEndpoint = z.object({
  kind: z.enum(['local', 'internet']),
  addresses: z.array(z.string().min(2).max(64)).min(1).max(16),
});
export type FinanceReadEndpoint = z.infer<typeof FinanceReadEndpoint>;

/** Per-business opt-in setting for AI reading of receipt photos and unreadable PDFs. Off by default. */
export const FinanceAiReadingSetting = z.object({
  enabled: z.boolean(),
  provider: AgentProvider.nullable(),
  model: z.string().trim().min(1).max(160).nullable(),
  /**
   * Where the owner agreed the documents go when they switched on or picked the model (the route classified then). A
   * read only goes there: when the route changes, reads pause until the owner picks the model again.
   */
  where: FinanceAiModelWhere.nullable().optional(),
});
export type FinanceAiReadingSetting = z.infer<typeof FinanceAiReadingSetting>;

/** Default setting when a business has never enabled AI reading. */
export const DEFAULT_FINANCE_AI_READING: FinanceAiReadingSetting = {
  enabled: false,
  provider: null,
  model: null,
};

/** One model on this box that the owner can pick for a business's Finance AI reading. */
export const FinanceAiModelChoice = z.object({
  provider: AgentProvider,
  model: z.string().min(1).max(160),
  label: Text(160),
  description: Text(300),
  isDefault: z.boolean(),
  ready: z.boolean(),
  /** Where a document would go now; null when Whombat can't reach the model where it is set up (it isn't ready then). */
  where: FinanceAiModelWhere.nullable(),
});
export type FinanceAiModelChoice = z.infer<typeof FinanceAiModelChoice>;

/** Result of checking AI-extracted figures against the PDF reader's totals rules. */
export const FinanceAiTotalsCheck = z.enum([
  'ok',
  'sums_mismatch',
  'vat_rate_unknown',
  'vat_over_total',
  'food_over_total',
]);
export type FinanceAiTotalsCheck = z.infer<typeof FinanceAiTotalsCheck>;

/**
 * Why an AI reading pass did not produce fields: the model found nothing readable, the chosen model wasn't ready, it
 * failed or refused (no other model is tried), it took too long or reported nothing, the business's choice or the
 * document changed meanwhile (`stopped`), the place the model runs changed since the owner agreed (`route_changed`), or
 * the file is a kind no model can be given (`unsupported_file`).
 */
export const FinanceAiReadProblem = z.enum([
  'unreadable',
  'provider_not_ready',
  'model_failed',
  'timed_out',
  'no_report',
  'stopped',
  'route_changed',
  'unsupported_file',
  /** The release the box would go back to doesn't know these reads yet: it starts once that has changed. */
  'not_yet',
]);
export type FinanceAiReadProblem = z.infer<typeof FinanceAiReadProblem>;

/** Receipt fields suggested by AI for the typed receipt form; never replaces owner confirmation (`dossier.receipt`). */
export const FinanceAiReceiptSuggestion = z.object({
  shop: Text(200).nullable().optional(),
  date: FinanceDate.nullable().optional(),
  total: NonNegativeAmount.nullable().optional(),
  vat: ReceiptVat.nullable().optional(),
  bought: ReceiptBought.nullable().optional(),
  horeca: z.boolean().nullable().optional(),
  giftFor: ReceiptGiftFor.nullable().optional(),
  hotelFood: NonNegativeAmount.nullable().optional(),
  stay: ReceiptStay.nullable().optional(),
  shopAddress: z.boolean().nullable().optional(),
  abroad: z.boolean().nullable().optional(),
  /**
   * The currency the receipt is printed in, as AI read it: its amounts are in it, and the form writes them in its
   * decimals; it fills the form's currency (key `currency`) only when the dossier has none. Amounts without it, or read
   * in another currency than the dossier's, are never suggested.
   */
  currency: CurrencyCode.nullable().optional(),
  /** Receipt form keys that AI populated, so the form marks each one as read by AI until confirmed. */
  fields: z.array(Text(40)).max(20),
});
export type FinanceAiReceiptSuggestion = z.infer<typeof FinanceAiReceiptSuggestion>;

/**
 * The document fields AI reading may suggest: those the dossier's page shows and labels, and its edit form changes.
 * The rest (amount due, a credit note's invoice number, registration ids, addresses, line items) is never suggested.
 */
export const AI_SUGGESTED_PATHS = [
  'supplier.name',
  'supplier.vatId',
  'supplier.iban',
  'buyer.name',
  'invoiceNumber',
  'issueDate',
  'dueDate',
  'currency',
  'totalNet',
  'totalVat',
  'totalGross',
  'paymentReference',
] as const;
export const FinanceAiSuggestedPath = z.enum(AI_SUGGESTED_PATHS);
export type FinanceAiSuggestedPath = z.infer<typeof FinanceAiSuggestedPath>;

/** One value AI read for an empty field, kept apart from the dossier's own fields until the owner confirms it. */
export const FinanceAiFieldSuggestion = z.object({
  path: FinanceAiSuggestedPath,
  value: z.union([Text(200), z.number().int().min(-1e13).max(1e13)]),
  /** The page it was read on, when the model said. */
  page: z.number().int().min(1).nullable(),
  /** The words it was read from, when the model said. */
  text: Text(300).nullable(),
});
export type FinanceAiFieldSuggestion = z.infer<typeof FinanceAiFieldSuggestion>;

/** One VAT row AI read, suggested only while the dossier has no VAT rows of its own. */
export const FinanceAiVatSuggestion = z.object({
  rate: VatRate.nullable(),
  base: MinorAmount,
  vat: MinorAmount,
});
export type FinanceAiVatSuggestion = z.infer<typeof FinanceAiVatSuggestion>;

/** AI reading state carried on a dossier (omitted below FINANCE_AI_READING_MINOR). */
export const FinanceAiReadState = z.object({
  status: z.enum(['reading', 'done', 'failed']),
  provider: AgentProvider,
  model: z.string().min(1).max(160),
  modelLabel: Text(160).nullable(),
  where: FinanceAiModelWhere,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  problem: FinanceAiReadProblem.nullable(),
  totalsCheck: FinanceAiTotalsCheck.nullable(),
  /** Receipt form suggestions for a receipt photo/PDF; cleared once the owner saves the typed receipt. */
  receipt: FinanceAiReceiptSuggestion.nullable(),
  /** Field paths AI suggested that the owner has not confirmed yet (`vat.N.*` for suggested VAT rows). */
  unconfirmedFields: z.array(Text(60)).max(60),
  /**
   * The values AI read for fields that were empty, apart from the dossier's own fields and evidence: nothing plans,
   * drafts or matches from them, on this release or one before it, until the owner confirms them.
   */
  suggested: z.array(FinanceAiFieldSuggestion).max(AI_SUGGESTED_PATHS.length).optional(),
  /** VAT rows AI read, suggested while the dossier has none of its own. */
  suggestedVat: z.array(FinanceAiVatSuggestion).max(10).optional(),
  /** How much of a multipage scan the model saw, when it saw only part (`pages` of `of`). */
  coverage: z
    .object({ pages: z.number().int().min(0), of: z.number().int().min(1) })
    .nullable()
    .optional(),
  /** Whombat can't tell how much of the document the model saw (a PDF it couldn't open, on a route without its pages). */
  coverageUnknown: z.boolean().optional(),
  /**
   * The owner asked for this read themselves (*Read with AI*): it goes on when the document changes while it waits
   * (omitted below `FINANCE_AI_SHARED_MAIL_MINOR`, and for a read Finance asked for).
   */
  askedByOwner: z.boolean().optional(),
});
export type FinanceAiReadState = z.infer<typeof FinanceAiReadState>;

/**
 * Quiet-turn context for reading ONE Finance document (`trigger: 'finance_read'`). Contains only metadata for that
 * single document — never other books, conversations, businesses, memory, or notes. A dossier's document has its
 * `dossierId`; one of the accountant's files has `accountant` instead.
 */
export const FinanceReadDispatchContext = z.object({
  runId: FinanceAiReadId,
  dossierId: FinanceDossierId.optional(),
  /** Reading one of the accountant's files (`finance-accountant-ai.ts`): reported with `finance_accountant_report`. */
  accountant: FinanceAccountantReadContext.optional(),
  documentId: FinanceDocumentId,
  /** True when the owner uploaded this document as a receipt (fills the receipt form fields too). */
  isReceipt: z.boolean(),
  fileName: Text(255),
  mediaType: Text(120),
  pageCount: z.number().int().min(0).nullable(),
  /** The business's base currency (e.g. `EUR`), so ambiguous currency marks are interpreted cleanly. */
  baseCurrency: CurrencyCode,
  /**
   * Bounded PDF text, in a runtime before the text was fetched as the read's own attachment (`att_fin_<run>_text`,
   * served under the same consent check as the file's bytes). This runtime never sends it here.
   */
  extractedText: z.string().max(40_000).nullable().optional(),
  /** Where a read on a model on the network connects: the addresses the box checked (`FinanceReadEndpoint`). */
  endpoint: FinanceReadEndpoint.optional(),
  /** Pages of a scan the model is shown, when that is fewer than the document has (`pages` of `of`). */
  coverage: z
    .object({ pages: z.number().int().min(0), of: z.number().int().min(1) })
    .nullable()
    .optional(),
  /** Whombat can't tell how much of the document the model is shown. */
  coverageUnknown: z.boolean().optional(),
});
export type FinanceReadDispatchContext = z.infer<typeof FinanceReadDispatchContext>;

const AiText = (max: number) => z.string().trim().min(1).max(max);

const AiPartyInput = z.strictObject({
  name: AiText(200).optional(),
  vatId: AiText(40).optional(),
  registrationId: AiText(40).optional(),
  address: PostalAddress.optional(),
  iban: AiText(40).optional(),
  email: AiText(200).optional(),
});

const AiVatInput = z.strictObject({
  rate: VatRate.optional(),
  base: MinorAmount,
  vat: MinorAmount,
});

const AiLineInput = z.strictObject({
  description: AiText(300),
  quantity: AiText(20).optional(),
  net: MinorAmount,
  rate: VatRate.optional(),
});

const AiReceiptInput = z.strictObject({
  shop: AiText(200).optional(),
  date: z.iso.date().optional(),
  total: NonNegativeAmount.optional(),
  vat: ReceiptVat.optional(),
  bought: ReceiptBought.optional(),
  horeca: z.boolean().optional(),
  giftFor: ReceiptGiftFor.optional(),
  hotelFood: NonNegativeAmount.optional(),
  stay: ReceiptStay.optional(),
  shopAddress: z.boolean().optional(),
  abroad: z.boolean().optional(),
});

/**
 * Input of `finance_document_report`: the one tool served in a `finance_read` quiet turn. All amounts are integer
 * minor units (cents for EUR), dates are `YYYY-MM-DD`, and every field is optional so the model only reports what it
 * can genuinely read from the document.
 */
export const FinanceDocumentReportInput = z.strictObject({
  /** Set true when the document is blank, too blurry, or cannot be read at all. */
  unreadable: z.boolean().optional(),
  /** Document classification (`purchase_invoice`, `sales_invoice`, `purchase_credit_note`, `sales_credit_note`, `receipt`, `other`). */
  kind: z
    .enum([
      'purchase_invoice',
      'sales_invoice',
      'purchase_credit_note',
      'sales_credit_note',
      'receipt',
      'other',
    ])
    .optional(),
  /** Extracted invoice/document fields for the Documents review form. Amounts are whole cents (`12100` for €121.00). */
  fields: z
    .strictObject({
      documentType: z.enum(['invoice', 'credit_note', 'receipt', 'unknown']).optional(),
      invoiceNumber: AiText(80).optional(),
      issueDate: z.iso.date().optional(),
      dueDate: z.iso.date().optional(),
      currency: AiText(10).optional(),
      supplier: AiPartyInput.optional(),
      buyer: AiPartyInput.optional(),
      totalNet: MinorAmount.optional(),
      totalVat: MinorAmount.optional(),
      totalGross: MinorAmount.optional(),
      amountDue: MinorAmount.optional(),
      vat: z.array(AiVatInput).min(1).max(10).optional(),
      lines: z.array(AiLineInput).min(1).max(200).optional(),
      paymentReference: AiText(140).optional(),
      creditedInvoiceNumber: AiText(80).optional(),
    })
    .optional(),
  /** Receipt form fields when reading a receipt (`shop`, `date`, `total`, `vat`, `bought`, `horeca`, `shopAddress`, `abroad`, ...). */
  receipt: AiReceiptInput.optional(),
  /** Page number (1-based) where fields were read, keyed by field path (`supplier.name`, `totalGross`, ...). */
  fieldPages: z.record(AiText(60), z.number().int().min(1).max(200)).optional(),
  /** Short exact snippets read from the document, keyed by field path (optional). */
  fieldTexts: z.record(AiText(60), AiText(300)).optional(),
});
export type FinanceDocumentReportInput = z.infer<typeof FinanceDocumentReportInput>;

/**
 * The single MCP tool served in a `finance_read` quiet turn of a dossier's document. Reading one of the accountant's
 * files is served `FINANCE_ACCOUNTANT_READ_TOOL_NAMES` instead.
 */
export const FINANCE_READ_TOOL_NAMES = ['finance_document_report'] as const;

/** Most waiting documents one tap of *Read waiting documents* queues at once. */
export const FINANCE_AI_READ_WAITING_MAX = 50;

/**
 * AI-reading consent state for an unrouted document whose sources name one or more businesses (omitted below
 * `FINANCE_AI_SHARED_MAIL_MINOR`):
 * - `consented`: every business its source serves has AI reading on with the same model and place.
 * - `off`: one or more of those businesses have AI reading off (`offAdministrationIds` names which ones).
 * - `differs`: every business its source serves has AI reading on, but their chosen model or place differs.
 */
export const FinanceDossierAiConsent = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('consented'),
    administrationIds: z.array(FinanceAdministrationId).min(1).max(FINANCE_ADMINISTRATIONS_MAX),
  }),
  z.object({
    status: z.literal('off'),
    administrationIds: z.array(FinanceAdministrationId).min(1).max(FINANCE_ADMINISTRATIONS_MAX),
    offAdministrationIds: z.array(FinanceAdministrationId).min(1).max(FINANCE_ADMINISTRATIONS_MAX),
  }),
  z.object({
    status: z.literal('differs'),
    administrationIds: z.array(FinanceAdministrationId).min(2).max(FINANCE_ADMINISTRATIONS_MAX),
  }),
]);
export type FinanceDossierAiConsent = z.infer<typeof FinanceDossierAiConsent>;

/**
 * Waiting documents currently eligible and consented for AI reading on the owner's tap (omitted below
 * `FINANCE_AI_SHARED_MAIL_MINOR`). The three buckets are disjoint and add up to `total`.
 */
export const FinanceAiWaitingCounts = z.object({
  total: z.number().int().min(0),
  /** Unreadable scans or photos without a text layer. */
  unreadable: z.number().int().min(0),
  /** Readable documents missing a supplier name. */
  noSupplier: z.number().int().min(0),
  /** Readable documents with a supplier name that are still missing another required field. */
  missingFields: z.number().int().min(0),
});
export type FinanceAiWaitingCounts = z.infer<typeof FinanceAiWaitingCounts>;

/**
 * Waiting documents from a shared mail source that stay unread until every business the source serves turns AI reading
 * on with the same model and place (omitted below `FINANCE_AI_SHARED_MAIL_MINOR`).
 */
export const FinanceAiSharedBlocked = z.object({
  administrationIds: z.array(FinanceAdministrationId).min(2).max(FINANCE_ADMINISTRATIONS_MAX),
  reason: z.enum(['off', 'differs']),
  offAdministrationIds: z.array(FinanceAdministrationId).max(FINANCE_ADMINISTRATIONS_MAX),
  count: z.number().int().min(1),
});
export type FinanceAiSharedBlocked = z.infer<typeof FinanceAiSharedBlocked>;
