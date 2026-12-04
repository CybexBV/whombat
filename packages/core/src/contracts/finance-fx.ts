/**
 * Why a rate the owner gave was refused, on a document's draft or to propose its booking (docs/architecture/finance.md,
 * “ECB rates”): `details.reason` of the `bad_request`, which an app words itself (the box's words say the same). Kept
 * in a file of its own so the Finance contract stays readable.
 */
export const FINANCE_FX_REFUSALS = [
  // Not a number above zero.
  'fx_not_a_rate',
  // The draft has no amounts in another currency.
  'fx_no_foreign_lines',
  // The draft has amounts in more than one other currency.
  'fx_currencies',
  // At that rate a line would come to nothing.
  'fx_too_small',
  // At that rate the amounts would be too large to hold.
  'fx_too_large',
  // The draft can't be converted exactly: amounts in it were changed by hand, or a line would book differently.
  'fx_not_faithful',
] as const;
export type FinanceFxRefusal = (typeof FINANCE_FX_REFUSALS)[number];
