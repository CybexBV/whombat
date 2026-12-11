/**
 * What Whombat Link costs, in the person's language (Whombat docs/decisions/link-per-account.md): one subscription per
 * account, a price that covers the first boxes and a price for each box beyond them, by the month or by the year.
 * Control says the numbers (`LinkOffer`, in a box's Link status and the account's answers); without them (an older
 * control) the built-in ones (`LINK_OFFER_DEFAULT`). Pure, so the box's pages, the account site and the phone say the
 * same. The iPhone shows none of it (no price there).
 */
import { LINK_OFFER_DEFAULT, type LinkOffer } from '@whombat/control-contracts';
import { coreTranslator, formatLocaleCurrency, interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { LINK_OFFER_WORDS } from '../i18n/messages/linkOffer';

export type { LinkOffer } from '@whombat/control-contracts';

/** The offer control sent, or the built-in one. */
export function linkOfferOf(offer?: LinkOffer | null): LinkOffer {
  return offer ?? LINK_OFFER_DEFAULT;
}

/** The price words of an offer. */
export interface LinkPriceWords {
  /** “€4 a month” */
  month: string;
  /** “€40 a year” */
  year: string;
  /** “€1.50 a month”, for each box beyond `boxes` */
  extraMonth: string;
  /** “€15 a year” */
  extraYear: string;
  /** How many boxes the price covers. */
  boxes: number;
  /** “€4 a month for up to 3 boxes, €1.50 a month for each one more” */
  monthLine: string;
  /** “€40 a year for up to 3 boxes, €15 a year for each one more” */
  yearLine: string;
  /** “€4 a month or €40 a year for up to 3 boxes, and €1.50 a month or €15 a year for each one more” */
  both: string;
  /** “First month free, then €4 a month for up to 3 boxes, €1.50 a month for each one more” */
  offer: string;
}

/** An amount as people read it: “€4”, “€1.50” (Dutch “€1,50”). */
export function linkAmount(cents: number, currency: string, locale?: string | null): string {
  return formatLocaleCurrency(cents, currency === 'USD' ? 'USD' : 'EUR', locale, { trimWhole: true });
}

export function linkPriceWords(offer?: LinkOffer | null, locale?: string | null): LinkPriceWords {
  const o = linkOfferOf(offer);
  const w = clientTree(locale, LINK_OFFER_WORDS);
  const amount = (cents: number) => linkAmount(cents, o.currency, locale);
  const month = interpolate(w.month, { amount: amount(o.monthCents) });
  const year = interpolate(w.year, { amount: amount(o.yearCents) });
  const extraMonth = interpolate(w.month, { amount: amount(o.extraBoxMonthCents) });
  const extraYear = interpolate(w.year, { amount: amount(o.extraBoxYearCents) });
  const boxes = o.boxesIncluded;
  const monthLine = interpolate(w.line, { price: month, boxes, extra: extraMonth });
  const yearLine = interpolate(w.line, { price: year, boxes, extra: extraYear });
  return {
    month,
    year,
    extraMonth,
    extraYear,
    boxes,
    monthLine,
    yearLine,
    both: interpolate(w.both, { month, year, boxes, extraMonth, extraYear }),
    offer: interpolate(w.offer, { trial: coreTranslator(locale).t('link.trial'), line: monthLine }),
  };
}

/**
 * The earlier price per box a subscription keeps while it is cheaper (`LinkPlan.earlierPrice`, one box), for the
 * subscription's interval: “€2.50 a month”, “€25 a year”.
 */
export function linkEarlierPrice(
  earlier: { monthCents: number; yearCents: number },
  interval: 'month' | 'year' | undefined,
  offer?: LinkOffer | null,
  locale?: string | null,
): string {
  const { currency } = linkOfferOf(offer);
  const w = clientTree(locale, LINK_OFFER_WORDS);
  return interval === 'year'
    ? interpolate(w.year, { amount: linkAmount(earlier.yearCents, currency, locale) })
    : interpolate(w.month, { amount: linkAmount(earlier.monthCents, currency, locale) });
}

/** The one offer sentence: “First month free, then €4 a month for up to 3 boxes, €1.50 a month for each one more”. */
export function linkOfferSentence(offer?: LinkOffer | null, locale?: string | null): string {
  return linkPriceWords(offer, locale).offer;
}

/**
 * What one more box adds, said before the person adds it (“Your price covers 3 boxes, so this one adds €1.50 a month.”):
 * only with the offer control sent (never the built-in numbers), on a plan the account pays for by the box, once it
 * already has as many boxes as its price covers. Null otherwise: no offer from control, a plan that isn't paid by the
 * box (none yet, comped, free for good, an earlier price per box), or still room under the price.
 */
export function linkExtraBoxLine(
  plan: {
    state: string;
    boxes: number;
    interval?: 'month' | 'year' | undefined;
    earlierPrice?: unknown;
    /** Free for good (a 100% discount without an end): nothing is paid. */
    freeForGood?: boolean;
  } | null,
  offer: LinkOffer | null | undefined,
  locale?: string | null,
): string | null {
  if (!plan || !offer) return null;
  const paid = plan.state === 'trialing' || plan.state === 'active' || plan.state === 'past_due';
  if (!paid || plan.freeForGood || plan.earlierPrice) return null;
  if (plan.boxes < offer.boxesIncluded) return null;
  const words = linkPriceWords(offer, locale);
  const w = clientTree(locale, LINK_OFFER_WORDS);
  return interpolate(w.extraBox, {
    boxes: offer.boxesIncluded,
    extra: plan.interval === 'year' ? words.extraYear : words.extraMonth,
  });
}
