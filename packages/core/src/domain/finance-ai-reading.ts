/**
 * Reading receipt photos and unreadable PDFs with AI (Whombat finance.md): per-business opt-in setting, model choices
 * with where each model runs, the AI reading state stored on a dossier, the quiet turn's context, and the single report
 * tool input. Kept in its own file so `domain/finance.ts` stays under the file-size cap. Pure.
 */
import { z } from 'zod';
import { AgentProvider } from './agent.js';
import { ReceiptBought, ReceiptVat } from './finance-receipt-types.js';
import {
  CurrencyCode,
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

/** Per-business opt-in setting for AI reading of receipt photos and unreadable PDFs. Off by default. */
export const FinanceAiReadingSetting = z.object({
  enabled: z.boolean(),
  provider: AgentProvider.nullable(),
  model: z.string().trim().min(1).max(160).nullable(),
});
export type FinanceAiReadingSetting = z.infer<typeof FinanceAiReadingSetting>;

/** Default setting when a business has never enabled AI reading. */
export const DEFAULT_FINANCE_AI_READING: FinanceAiReadingSetting = {
  enabled: false,
  provider: null,
  model: null,
};

/**
 * Where a model runs, shown right beside the opt-in switch so the owner knows whether documents stay on their own
 * network or leave the box for a cloud provider (directly or through the AI gateway).
 */
export const FinanceAiModelWhere = z.object({
  kind: z.enum(['local', 'cloud', 'gateway']),
  /** Vendor, gateway or local model label (`Anthropic`, `OpenAI`, local label, gateway name). */
  label: Text(160).nullable(),
  /** Network host when `kind === 'local'` (e.g. `10.100.0.5:11434` or a LAN hostname). */
  host: Text(200).nullable(),
});
export type FinanceAiModelWhere = z.infer<typeof FinanceAiModelWhere>;

/** One model on this box that the owner can pick for a business's Finance AI reading. */
export const FinanceAiModelChoice = z.object({
  provider: AgentProvider,
  model: z.string().min(1).max(160),
  label: Text(160),
  description: Text(300),
  isDefault: z.boolean(),
  ready: z.boolean(),
  where: FinanceAiModelWhere,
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

/** Why an AI reading pass did not produce fields. */
export const FinanceAiReadProblem = z.enum([
  'unreadable',
  'provider_not_ready',
  'model_failed',
  'timed_out',
  'no_report',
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
  /** Receipt form keys that AI populated, so the form marks each one as read by AI until confirmed. */
  fields: z.array(Text(40)).max(20),
});
export type FinanceAiReceiptSuggestion = z.infer<typeof FinanceAiReceiptSuggestion>;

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
  /** Field paths filled by AI that the owner has not confirmed yet. */
  unconfirmedFields: z.array(Text(60)).max(60),
});
export type FinanceAiReadState = z.infer<typeof FinanceAiReadState>;

/**
 * Quiet-turn context for reading ONE Finance document (`trigger: 'finance_read'`). Contains only metadata for that
 * single document — never other books, conversations, businesses, memory, or notes.
 */
export const FinanceReadDispatchContext = z.object({
  runId: FinanceAiReadId,
  dossierId: FinanceDossierId,
  documentId: FinanceDocumentId,
  /** True when the owner uploaded this document as a receipt (fills the receipt form fields too). */
  isReceipt: z.boolean(),
  fileName: Text(255),
  mediaType: Text(120),
  pageCount: z.number().int().min(0).nullable(),
  /** The business's base currency (e.g. `EUR`), so ambiguous currency marks are interpreted cleanly. */
  baseCurrency: CurrencyCode,
  /** Bounded PDF text when a PDF had text the deterministic reader could not parse; omitted for photos and scans. */
  extractedText: z.string().max(40_000).nullable().optional(),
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

/** The single MCP tool served in a `finance_read` quiet turn. */
export const FINANCE_READ_TOOL_NAMES = ['finance_document_report'] as const;
