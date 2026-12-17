/**
 * Primitive ids and value schemas shared by Whombat Finance (`finance.ts`). Pure.
 */
import { z } from 'zod';
import { isKnownCurrency } from '../finance/money.js';
import { idSchema } from '../ids.js';

// ---------------------------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------------------------

export const FinanceAdministrationId = idSchema('fad');
export const FinanceAccountId = idSchema('fac');
export const FinanceBankAccountId = idSchema('fbk');
export const FinanceCounterpartyId = idSchema('fcp');
export const FinanceDocumentId = idSchema('fdc');
export const FinanceDossierId = idSchema('fds');
export const FinanceQuestionId = idSchema('fqs');
export const FinanceProposalId = idSchema('fpp');
export const FinancePostingId = idSchema('fps');
export const FinanceEntryId = idSchema('fen');
export const FinanceLineId = idSchema('fln');
export const FinanceStatementId = idSchema('fsm');
export const FinanceBankLineId = idSchema('fbn');
export const FinanceImportId = idSchema('fim');
export const FinanceDifferenceId = idSchema('fdf');
export const FinancePayrollRunId = idSchema('fpr');
export const FinanceMailSourceId = idSchema('fml');
export const FinanceDeadlineId = idSchema('fdl');
export const FinanceAiReadId = idSchema('fai');
export const FinanceBankRuleId = idSchema('frl');
export const FinanceAccountantFileId = idSchema('faf');
export const FinanceAccountantGroupId = idSchema('fag');
export const FinanceAccountantBatchId = idSchema('fab');

// ---------------------------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------------------------

/** An amount in the currency's minor unit (cents for EUR), signed where the field says so. */
export const MinorAmount = z.number().int().safe();
export type MinorAmount = z.infer<typeof MinorAmount>;

/** An amount that is never negative (a debit or a credit on a line). */
export const NonNegativeAmount = MinorAmount.min(0);

/** ISO 4217 currency code. */
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/);
export type CurrencyCode = z.infer<typeof CurrencyCode>;

/**
 * A currency whose decimals Whombat knows (`CURRENCY_EXPONENTS`): what a person may set for books or a bank account.
 * Amounts are read and shown with a currency's own decimals, so a code without known decimals can't hold money.
 */
export const KnownCurrencyCode = CurrencyCode.refine(isKnownCurrency, 'unknown currency');

/** ISO 3166-1 alpha-2 country code. */
export const CountryCode = z.string().regex(/^[A-Z]{2}$/);

/** A calendar date, `YYYY-MM-DD`. */
export const FinanceDate = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
export type FinanceDate = z.infer<typeof FinanceDate>;

/** A month (`2027-01`), a quarter (`2027-Q1`) or a year (`2027`). */
export const PeriodKey = z.string().regex(/^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]))?$/);
export type PeriodKey = z.infer<typeof PeriodKey>;

/** An exchange rate as a decimal string (base currency per unit of the source currency), up to 10 decimals. */
export const FxRate = z.string().regex(/^\d{1,9}(\.\d{1,10})?$/);

/** Where an exchange rate came from; a rate is never fetched again later. */
export const FxSource = z.enum(['document', 'bank', 'manual', 'ecb']);

/**
 * An ECB reference rate as a draft holds it: euros per unit of `currency` (the ECB's quote inverted), and the day the
 * ECB published it for (from the ECB rates minor).
 */
export const FinanceEcbRate = z.object({ currency: CurrencyCode, rate: FxRate, date: FinanceDate });
export type FinanceEcbRate = z.infer<typeof FinanceEcbRate>;

/** The rate a credit note linked to its invoice takes from it: books' currency per unit of `currency` (ECB rates minor). */
export const FinanceInvoiceRate = z.object({ currency: CurrencyCode, rate: FxRate });
export type FinanceInvoiceRate = z.infer<typeof FinanceInvoiceRate>;

/**
 * A rate suggested for a foreign receipt so the owner can apply it in one tap as their own rate (`fx_from: 'person'`).
 * When linked to its euro bank line, that line's implied rate comes first (`bank_line`); otherwise the box's stored
 * ECB rate of the receipt's day or the last published day before it (`ecb`). Omitted below minor 94.
 */
export const FinanceSuggestedRate = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('bank_line'),
    currency: CurrencyCode,
    rate: FxRate,
    /** Positive minor units of the books' currency taken by the linked bank line. */
    bankAmount: NonNegativeAmount.min(1),
    bankLineId: FinanceBankLineId,
  }),
  z.object({
    source: z.literal('ecb'),
    currency: CurrencyCode,
    rate: FxRate,
    date: FinanceDate,
  }),
]);
export type FinanceSuggestedRate = z.infer<typeof FinanceSuggestedRate>;

/** A VAT percentage as written (`21`, `9`, `0`, `5.5`). */
export const VatRate = z.string().regex(/^\d{1,2}(\.\d{1,2})?$/);

/** The owner's IBAN or a counterparty's, upper case without spaces. */
export const Iban = z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/);

/** How often VAT is filed for an administration. */
export const VatPeriod = z.enum(['month', 'quarter', 'year']);
export type VatPeriod = z.infer<typeof VatPeriod>;

/** A business's legal form as Whombat's chart, roles and answers read it. */
export const FormKind = z.enum(['bv', 'eenmanszaak', 'other']);
export type FormKind = z.infer<typeof FormKind>;

/** How a business files Dutch VAT returns. */
export const VatFiling = z.enum(['returns', 'mixed', 'unity', 'kor', 'exempt']);
export type VatFiling = z.infer<typeof VatFiling>;

/** Dated VAT scheme on a calendar day: standard returns, KOR (small-business scheme) or wholly exempt. */
export const VatScheme = z.enum(['standard', 'kor', 'exempt']);
export type VatScheme = z.infer<typeof VatScheme>;

/** One dated VAT scheme period of a business (`endsOn` is null while the period stays open-ended). */
export const VatSchemePeriod = z.object({
  startsOn: FinanceDate,
  endsOn: FinanceDate.nullable(),
  scheme: VatScheme,
});
export type VatSchemePeriod = z.infer<typeof VatSchemePeriod>;

/**
 * Which VAT scheme covers a multi-day range (a VAT return period, Overview period or profit & loss span): `changed`
 * when standard days and KOR or exempt days meet in it (not to be confused with `VatFiling`'s `mixed`).
 */
export const VatPeriodScheme = z.enum(['standard', 'kor', 'exempt', 'changed']);
export type VatPeriodScheme = z.infer<typeof VatPeriodScheme>;

/**
 * A `changed` VAT period's figures by return: the regular return's VAT to pay from its standard days (box 5g, negative
 * to claim back), the VAT due on its KOR or exempt days, which an incidental return takes, and the input VAT booked on
 * those days (their 5b, left out when none), which they don't deduct: bookings to check with the accountant.
 */
export const VatReturnSplit = z.object({
  regular: MinorAmount,
  incidental: MinorAmount,
  inputVat: MinorAmount.optional(),
});
export type VatReturnSplit = z.infer<typeof VatReturnSplit>;

/** Who files the official returns for an administration while Whombat keeps its books in shadow. */
export const OfficialFiler = z.enum(['accountant', 'whombat', 'other']);
export type OfficialFiler = z.infer<typeof OfficialFiler>;

/**
 * Which books are the official ones. Only Whombat's own ledger exists today; an outside package (a later variant
 * with its connection) will post through the same ledger port. An older app skips an administration whose variant it
 * doesn't know (tolerant decoding).
 */
export const LedgerOfRecord = z.discriminatedUnion('kind', [z.object({ kind: z.literal('whombat') })]);
export type LedgerOfRecord = z.infer<typeof LedgerOfRecord>;

/** A name an entity had until a date, so an invoice to its old name still finds it. */
export const FormerName = z.object({ name: z.string().trim().min(1).max(200), until: FinanceDate });

export const PostalAddress = z.object({
  street: z.string().max(200).nullable(),
  postcode: z.string().max(20).nullable(),
  city: z.string().max(100).nullable(),
  country: CountryCode.nullable(),
});
export type PostalAddress = z.infer<typeof PostalAddress>;
