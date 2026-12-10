import { treeCatalogs } from '../tree';

/**
 * What Whombat Link costs, in words (`managed/link-offer.ts`): one subscription per account, a price for the first boxes
 * and a price for each box beyond them (Whombat link-per-account.md). `{amount}` is a formatted price, `{boxes}` how many
 * boxes the price covers.
 */
export const LINK_OFFER_WORDS = treeCatalogs(
  'linkOffer',
  {
    month: '{amount} a month',
    year: '{amount} a year',
    /** “€4 a month for up to 3 Whombats, €1.50 a month for each one more” */
    line: '{price} for up to {boxes} Whombats, {extra} for each one more',
    /** Both ways to pay in one sentence. */
    both: '{month} or {year} for up to {boxes} Whombats, and {extraMonth} or {extraYear} for each one more',
    offer: '{trial}, then {line}',
  },
  {
    month: '{amount} per maand',
    year: '{amount} per jaar',
    line: '{price} voor maximaal {boxes} Whombats, {extra} voor elke Whombat meer',
    both: '{month} of {year} voor maximaal {boxes} Whombats, en {extraMonth} of {extraYear} voor elke Whombat meer',
    offer: '{trial}, daarna {line}',
  },
);
