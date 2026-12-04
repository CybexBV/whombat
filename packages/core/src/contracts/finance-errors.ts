/** Why a Finance change was refused, as `details.code`; the words are the box's. */
export const FINANCE_ERROR_CODES = [
  // Someone other than the box's owner: a member, an admin or an agent outside the owner's own turn.
  'owner_only',
  // Finance is switched off on this Whombat.
  'finance_off',
  // `expectedVersion` was not the current version (`details.current` holds the object as it is now).
  'stale',
  // A proposal that can't be approved yet (`details.problems`: `ProposalProblem[]`).
  'proposal_problems',
  // A draft that no longer fits: its dossier moved or changed, or what it pays is no longer open. Make it again.
  'draft_outdated',
  // A bank line's draft whose lines on the bank account don't add up to the statement line's amount.
  'bank_line_mismatch',
  // An entry dated in a closed month.
  'closed_period',
  // An IBAN that belongs to another administration.
  'iban_taken',
  // A short name another administration has.
  'name_taken',
  // A role (other than `bank`) another account of the administration plays already.
  'role_taken',
  // An account holds a role this version can't see or change: its role and type stay until updated.
  'role_hidden',
  // A setting that can't change once something is booked (the base currency).
  'in_use',
  // A dossier with a booking draft the owner or the assistant made: reject the draft before changing the dossier.
  'has_draft',
  // A change of type or role to an account with bookings in a closed month: reopen the month, or make a new account.
  'account_in_closed_month',
  // Earlier years' result has no account to go to: no account of the chart has the retained earnings role.
  'no_retained_earnings',
  // The VAT return and its comparison are in euros: refused for books kept in another currency.
  'vat_not_eur',
  // A file larger than `FINANCE_DOCUMENT_MAX_BYTES`, or than an answer may carry.
  'too_large',
  // An upload that is gone, or whose bytes don't match what was reserved.
  'upload_mismatch',
  // A part of Finance that isn't built yet on this box.
  'not_built',
  // A dossier that can't be ready yet: it has no administration or no supplier or customer, or it is a duplicate.
  'not_ready',
  // Another live invoice in the administration has the same supplier, kind and number: change the number first.
  'duplicate_number',
  // An import whose preview found a problem that keeps it from running (`details.problems`: `ImportProblem[]`).
  'import_problems',
  // An import of the opening balance that hasn't finished (`details.importId`): no month closes and the first day of
  // the books stays until it runs to the end.
  'import_unfinished',
  // *Book all* stopped on a draft that now has a live `look` reason (`details.reason`, `details.reasons`): show the
  // reason on that row and carry on with the rest. Any approval of a draft its VAT holds gets it too.
  'needs_look',
  // A receipt photo in a format browsers can't show (HEIC, HEIF): convert it to JPEG first (from FINANCE_RECEIPTS_MINOR).
  'unsupported_photo',
  // A bank link's provider refused its client ID and secret, or the integration may start payments (session minor 65).
  'bank_link_refused',
  'bank_link_can_pay',
  // A box links another integration only in the bank link's pilot, and the same integration only once (session minor 65).
  'bank_link_pilot_off',
  'bank_link_twice',
  // Closing a month whose last days a bank link hasn't brought in yet waits for the owner to confirm (session minor 65).
  'bank_link_behind_month',
  // A draft held by the double check on costs (`details.reason`: the `same_purchase` reason): the owner says whether
  // its payment and the document are the same purchase first (from FINANCE_REMATCH_MINOR).
  'same_purchase',
  // AI reading switched on for a place the model no longer goes to (`details.where`: where it goes now); show it and
  // ask again (from FINANCE_AI_READING_MINOR).
  'ai_route_changed',
  // AI reading can't start yet: the box reads documents with AI once it has taken the next update (from
  // FINANCE_AI_READING_MINOR).
  'ai_not_yet',
  // A yes from somewhere that doesn't show what AI read (To do): the owner checks it on the document's page first
  // (from FINANCE_AI_READING_MINOR).
  'ai_unconfirmed',
  // Ending KOR from the crossing day can’t apply as asked (`details.reason`): KOR doesn't apply that day (`not_kor`), a
  // later VAT period follows it (`later_period`), or the sale that passes €20,000 changed (`crossing_changed`, with
  // `details.crossingDay`).
  'kor_end_refused',
] as const;
export type FinanceErrorCode = (typeof FINANCE_ERROR_CODES)[number];
