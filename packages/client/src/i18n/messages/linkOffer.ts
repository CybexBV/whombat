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
    /** “€4 a month for up to 3 boxes, €1.50 a month for each one more” (a box: a Whombat or a Whombat Home) */
    line: '{price} for up to {boxes} boxes, {extra} for each one more',
    /** Both ways to pay in one sentence. */
    both: '{month} or {year} for up to {boxes} boxes, and {extraMonth} or {extraYear} for each one more',
    offer: '{trial}, then {line}',
    /** Before adding a box past the ones the price covers: “Your price covers 3 boxes, so this one adds €1.50 a month.” */
    extraBox: 'Your price covers {boxes} boxes, so this one adds {extra}.',
  },
  {
    month: '{amount} per maand',
    year: '{amount} per jaar',
    line: '{price} voor maximaal {boxes} boxen, {extra} voor elke box meer',
    both: '{month} of {year} voor maximaal {boxes} boxen, en {extraMonth} of {extraYear} voor elke box meer',
    offer: '{trial}, daarna {line}',
    extraBox: 'Je prijs dekt {boxes} boxen, dus deze kost {extra} extra.',
  },
);
