/**
 * Why a rate the owner gave was refused (docs/architecture/finance.md, “ECB rates”), in the box's words and as a reason
 * the apps word themselves (`details.reason`, `fx_<refusal>`): a document's draft at another rate, or a document
 * proposed at the owner's rate.
 */
import type { FinanceFxRefusal } from '@whombat/core/contracts';
import type { FxChangeRefusal } from '@whombat/core/finance';
import { ApiError } from '../../lib/errors';

export const FX_CHANGE_WORDS = {
  notBoth: 'Change the lines or the rate, one at a time.',
  notDocument: 'Only a document’s draft takes a new rate here.',
  not_a_rate: 'The rate must be a number above zero.',
  no_foreign_lines: 'This draft has no amounts in another currency.',
  currencies: 'This draft has amounts in more than one other currency.',
  too_small: 'At this rate a line would come to nothing. Check the rate.',
  too_large: 'At this rate the amounts would be too large. Check the rate.',
  not_faithful:
    'Whombat can’t convert this draft exactly: amounts in it were changed by hand, or a line would book differently at this rate. Reject the draft, then propose the booking again with your rate.',
} as const;

/** A refused rate: `bad_request`, with its reason for the apps. */
export function fxRefusal(refusal: FxChangeRefusal): ApiError {
  const reason: FinanceFxRefusal = `fx_${refusal}`;
  return new ApiError('bad_request', FX_CHANGE_WORDS[refusal], { details: { reason } });
}
