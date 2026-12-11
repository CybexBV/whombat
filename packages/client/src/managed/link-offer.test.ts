import { LINK_OFFER_DEFAULT } from '@whombat/control-contracts';
import { LinkOfferSummary } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { linkExtraBoxLine, linkOfferSentence, linkPriceWords } from './link-offer';

describe('what Link costs, in words', () => {
  it('says the price per account: the boxes it covers and each one more, by the month and the year', () => {
    const en = linkPriceWords(null, 'en');
    // Link covers a Whombat and a Whombat Home alike: the price counts boxes.
    expect(en.monthLine).toBe('€4 a month for up to 3 boxes, €1.50 a month for each one more');
    expect(en.yearLine).toContain('€40 a year');
    expect(en.yearLine).toContain('€15 a year');
    expect(en.both).toContain('€1.50 a month');
    expect(linkOfferSentence(null, 'en')).toContain(en.monthLine);
    // Dutch amounts with a comma.
    expect(linkPriceWords(null, 'nl').monthLine).toContain('€1,50 per maand');
  });

  it('words control’s offer when it sends one', () => {
    const offer = { ...LINK_OFFER_DEFAULT, monthCents: 600, boxesIncluded: 5, extraBoxMonthCents: 200 };
    const w = linkPriceWords(offer, 'en');
    expect(w.month).toBe('€6 a month');
    expect(w.boxes).toBe(5);
    expect(w.monthLine).toContain('up to 5');
    expect(w.extraMonth).toBe('€2 a month');
  });

  it('says what one more box adds before it is added, from control’s offer only', () => {
    const offer = { ...LINK_OFFER_DEFAULT, extraBoxMonthCents: 150, extraBoxYearCents: 1500 };
    const plan = { state: 'active', boxes: 3, interval: 'month' as const };
    expect(linkExtraBoxLine(plan, offer, 'en')).toContain('€1.50 a month');
    expect(linkExtraBoxLine({ ...plan, interval: 'year' }, offer, 'en')).toContain('€15 a year');
    expect(linkExtraBoxLine(plan, offer, 'nl')).toContain('€1,50 per maand');
    // Still room under the price, no offer from control, nothing paid by the box: nothing to say.
    expect(linkExtraBoxLine({ ...plan, boxes: 2 }, offer, 'en')).toBeNull();
    expect(linkExtraBoxLine(plan, null, 'en')).toBeNull();
    expect(linkExtraBoxLine({ ...plan, state: 'comp' }, offer, 'en')).toBeNull();
    expect(linkExtraBoxLine({ ...plan, state: 'none' }, offer, 'en')).toBeNull();
    expect(linkExtraBoxLine({ ...plan, freeForGood: true }, offer, 'en')).toBeNull();
    expect(
      linkExtraBoxLine({ ...plan, earlierPrice: { monthCents: 250, yearCents: 2500 } }, offer, 'en'),
    ).toBeNull();
  });

  it('the box carries the same offer as control sends it', () => {
    expect(LinkOfferSummary.parse(LINK_OFFER_DEFAULT)).toEqual(LINK_OFFER_DEFAULT);
    expect(Object.keys(LinkOfferSummary.shape).sort()).toEqual(Object.keys(LINK_OFFER_DEFAULT).sort());
  });
});
