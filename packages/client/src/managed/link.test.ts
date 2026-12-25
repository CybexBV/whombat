import { LINK_OFFER_DEFAULT } from '@whombat/control-contracts';
import {
  LINK_BOXES_INCLUDED,
  LINK_PRICE_CENTS,
  LINK_PRICE_TEXT,
  LINK_PRICE_YEAR_CENTS,
  LINK_PRICE_YEAR_TEXT,
  LINK_TRIAL_BOXES_MAX,
} from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import {
  ControlError,
  controlErrorCodeOf,
  createHttpControl,
  type LinkAccount,
  SUBSCRIPTION_TERMS_VERSION,
} from './control';
import {
  hostedOrgOf,
  LINK_ADDRESS_POLL_EVERY_MS,
  LINK_ADDRESS_POLL_FOR_MS,
  LINK_CLAIM_URL_GRACE_MS,
  LINK_ORG_NAME,
  linkAccountErrorText,
  linkAddBoxLine,
  linkBoxClaimUrl,
  linkBoxesInOrder,
  linkBoxOpenUrl,
  linkCheckoutBusyText,
  linkCheckoutInput,
  linkCodeOf,
  linkCountryGuess,
  linkCountryOptions,
  linkCountryReady,
  linkDiscountLine,
  linkEnding,
  linkedWhombatClaim,
  linkFreeTime,
  linkHomeOf,
  linkJoinLine,
  linkNeedsBox,
  linkNotice,
  linkOpenPageInterval,
  linkPagePath,
  linkPlanAction,
  linkPlanLine,
  linkPlanRuns,
  linkPlanTone,
  linkPriceLine,
  linkSubscribed,
  linkYearly,
  pollLinkAddress,
  pollLinkCheckout,
  WHOMBAT_LINK_TEXT as T,
  whombatLinkText,
} from './link';

const TZ = 'Europe/Amsterdam';
/** 18 December 2026, noon UTC. */
const DEC18 = Date.UTC(2026, 11, 18, 12) / 1000;

const plan = (patch: Partial<LinkAccount['plan']> = {}): LinkAccount['plan'] => ({
  state: 'none',
  trialEndsAt: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  trialAvailable: true,
  boxes: 0,
  ...patch,
});

const box = (patch: Partial<LinkAccount['boxes'][number]> = {}): LinkAccount['boxes'][number] => ({
  device: 'dev_7KQ2M4XD',
  name: 'Home',
  state: 'on',
  since: DEC18 - 86_400,
  graceEndsAt: null,
  label: null,
  host: null,
  lastSeenAt: null,
  ...patch,
});

describe('the code a /link address carries', () => {
  it('reads ?code= in any case and spacing, and refuses anything else', () => {
    expect(linkCodeOf('?code=kxqm-trvw')).toBe('KXQM-TRVW');
    expect(linkCodeOf('?code=KXQM%20TRVW')).toBe('KXQM-TRVW');
    expect(linkCodeOf('?code=KXQM-TRV0')).toBeNull();
    expect(linkCodeOf('')).toBeNull();
  });
  it('a Home box’s Settings adds its key: the code still reads, and the key comes along', () => {
    const search = '?code=KXQM-TRVW&home=12D3KooWHome';
    expect(linkCodeOf(search)).toBe('KXQM-TRVW');
    expect(linkHomeOf(search)).toBe('12D3KooWHome');
    expect(linkHomeOf('?code=KXQM-TRVW')).toBeNull();
    expect(linkHomeOf(`?home=${'x'.repeat(200)}`)).toBeNull();
  });
  it('keeps the code in the sign-in link’s next', () => {
    expect(linkPagePath('KXQM-TRVW')).toBe('/add?code=KXQM-TRVW');
    expect(linkPagePath(null)).toBe('/add');
    // A Home box's own Settings opened the page: its key survives signing in.
    const home = linkPagePath('KXQM-TRVW', '12D3KooWExampleKey');
    expect(home).toBe('/add?code=KXQM-TRVW&home=12D3KooWExampleKey');
    expect(linkHomeOf(new URL(home, 'https://app.whombat.com').search)).toBe('12D3KooWExampleKey');
  });
});

describe('the plan in plain words', () => {
  it('says each state, with its day', () => {
    expect(linkPlanLine(plan(), TZ)).toBe(T.planNone);
    expect(linkPlanLine(plan({ state: 'trialing', trialEndsAt: DEC18 }), TZ)).toContain('18 December 2026');
    expect(linkPlanLine(plan({ state: 'active', currentPeriodEnd: DEC18 }), TZ)).toMatch(
      /^Active · renews 18/,
    );
    expect(
      linkPlanLine(plan({ state: 'active', currentPeriodEnd: DEC18, cancelAtPeriodEnd: true }), TZ),
    ).toBe(T.endsOn('18 December 2026'));
    expect(linkPlanLine(plan({ state: 'comp' }), TZ)).toBe('Included');
    expect(linkPlanLine(plan({ state: 'cancelled' }), TZ)).toBe('Ended');
    expect(linkPlanLine(plan({ state: 'past_due' }), TZ)).toBe(T.planPastDue);
  });
  it('a plan set to end says so first, whoever ended it, and only the portal resumes it (CL-238)', () => {
    for (const state of ['trialing', 'active', 'past_due'] as const) {
      const ending = plan({ state, currentPeriodEnd: DEC18, cancelAtPeriodEnd: true, cardOnFile: false });
      expect(linkEnding(ending)).toBe(true);
      expect(linkPlanLine(ending, TZ)).toBe(T.endsOn('18 December 2026'));
      // Even without a card said, and with no Whombat linked: the portal, never Checkout.
      expect(linkPlanAction(ending)).toBe('manage');
      expect(linkNeedsBox({ ...ending, boxes: 0 }, linkPlanAction(ending))).toBe(false);
    }
    // Free time doesn't hide it.
    const free = plan({
      state: 'trialing',
      currentPeriodEnd: DEC18,
      cancelAtPeriodEnd: true,
      discount: { percentOff: 100, endsAt: DEC18, code: null },
    });
    expect(linkPlanLine(free, TZ)).toBe(T.endsOn('18 December 2026'));
    expect(linkPlanLine(plan({ state: 'active', cancelAtPeriodEnd: true }), TZ)).toBe(T.endsSoon);
    // Not who ended it, and nothing about linking a Whombat again.
    expect(T.endsOn('x')).not.toMatch(/cancel|link a whombat|linking/i);
    expect(linkEnding(plan({ state: 'cancelled', cancelAtPeriodEnd: true }))).toBe(false);
    expect(linkEnding(plan({ state: 'comp', cancelAtPeriodEnd: true }))).toBe(false);
  });
  it('picks one button per state, none when Included', () => {
    expect(linkPlanAction(plan())).toBe('subscribe');
    expect(linkPlanAction(plan({ state: 'trialing' }))).toBe('addCard');
    expect(linkPlanAction(plan({ state: 'active' }))).toBe('manage');
    expect(linkPlanAction(plan({ state: 'past_due' }))).toBe('manage');
    expect(linkPlanAction(plan({ state: 'cancelled' }))).toBe('subscribeAgain');
    expect(linkPlanAction(plan({ state: 'comp' }))).toBeNull();
  });
  it('offers Manage subscription in the free month once a card is on file', () => {
    expect(linkPlanAction(plan({ state: 'trialing', cardOnFile: false }))).toBe('addCard');
    expect(linkPlanAction(plan({ state: 'trialing', cardOnFile: true }))).toBe('manage');
    // Only a card on file opens the portal (4.9): free time on a paid-for plan without one is Checkout.
    expect(linkPlanAction(plan({ state: 'active', cardOnFile: false }))).toBe('addCard');
    expect(linkPlanAction(plan({ state: 'past_due', cardOnFile: false }))).toBe('addCard');
    expect(linkPlanAction(plan({ state: 'active', cardOnFile: true }))).toBe('manage');
  });
  it('is subscribed only with a card on file; an older control’s running plan counts', () => {
    expect(linkSubscribed(plan({ state: 'trialing', cardOnFile: false }))).toBe(false);
    expect(linkSubscribed(plan({ state: 'trialing', cardOnFile: true }))).toBe(true);
    expect(linkSubscribed(plan({ state: 'active', cardOnFile: true }))).toBe(true);
    expect(linkSubscribed(plan({ state: 'cancelled', cardOnFile: true }))).toBe(false);
    expect(linkSubscribed(plan({ state: 'comp', cardOnFile: false }))).toBe(false);
    expect(linkSubscribed(plan({ state: 'trialing' }))).toBe(true);
    expect(linkSubscribed(plan())).toBe(false);
  });
  it('tones and runs', () => {
    expect(linkPlanTone(plan())).toBe('mut');
    expect(linkPlanTone(plan({ state: 'active', cancelAtPeriodEnd: true }))).toBe('warn');
    expect(linkPlanTone(plan({ state: 'cancelled' }))).toBe('bad');
    expect(linkPlanRuns(plan({ state: 'comp' }))).toBe(true);
    expect(linkPlanRuns(plan({ state: 'cancelled' }))).toBe(false);
  });
});

describe('in Dutch', () => {
  it('says the plan, its price and a refusal in Dutch, with the Dutch price and date', () => {
    expect(linkPlanLine(plan({ state: 'trialing', trialEndsAt: DEC18 }), TZ, 'nl-NL')).toBe(
      'Gratis maand · tot 18 december 2026',
    );
    expect(linkPriceLine(plan({ state: 'active', interval: 'month' }), TZ, 'nl-NL')).toContain(
      '€4 per maand',
    );
    expect(whombatLinkText('nl-NL').trialFull).toContain(`${LINK_TRIAL_BOXES_MAX} Whombats`);
    expect(whombatLinkText('nl-NL').errors.failed).not.toBe(T.errors.failed);
  });
});

describe('the price, the year and free time (one-environment.md)', () => {
  it('a control on 4.6 says the discount, and only then takes the year', () => {
    expect(linkYearly(plan())).toBe(false);
    expect(linkYearly(plan({ discount: null }))).toBe(true);
  });
  it('the price line: what the subscription pays, else both ways where control takes both', () => {
    expect(linkPriceLine(plan())).toBe(T.priceMonth);
    expect(linkPriceLine(plan({ discount: null }))).toBe(T.price);
    expect(linkPriceLine(plan({ interval: 'year', discount: null }))).toBe(T.paidYear);
    expect(linkPriceLine(plan({ interval: 'month', discount: null }))).toBe(T.paidMonth);
    // Every price comes from the offer (the contracts' constants without control's), with the boxes it covers.
    expect(T.price).toContain(LINK_PRICE_TEXT);
    expect(T.price).toContain(LINK_PRICE_YEAR_TEXT);
    expect(T.paidYear).toContain(LINK_PRICE_YEAR_TEXT);
    expect(T.paidYear).toContain(`up to ${LINK_BOXES_INCLUDED} boxes`);
    // Control's own offer wins.
    const dearer = { ...LINK_OFFER_DEFAULT, yearCents: 5_000 };
    expect(linkPriceLine(plan({ interval: 'year', discount: null }), undefined, 'en', dearer)).toContain(
      '€50 a year',
    );
  });
  it('a subscription on its earlier price says what it pays, not today’s offer', () => {
    const earlierPrice = { monthCents: 250, yearCents: 2_500 };
    const monthly = linkPriceLine(plan({ state: 'active', interval: 'month', discount: null, earlierPrice }));
    expect(monthly).toBe(T.paidEarlier('€2.50 a month'));
    expect(monthly).not.toContain(LINK_PRICE_TEXT);
    expect(linkPriceLine(plan({ state: 'active', interval: 'year', discount: null, earlierPrice }))).toBe(
      T.paidEarlier('€25 a year'),
    );
    expect(
      linkPriceLine(plan({ state: 'active', interval: 'month', discount: null, earlierPrice }), TZ, 'nl-NL'),
    ).toContain('€2,50 per maand');
    // Free time with a card on file: the earlier price is what follows it.
    const grant = { percentOff: 100, endsAt: DEC18, code: null };
    expect(
      linkPriceLine(
        plan({ state: 'active', interval: 'month', discount: grant, cardOnFile: true, earlierPrice }),
        TZ,
      ),
    ).toBe(T.thenFrom('€2.50 a month', '18 December 2026'));
  });
  it('the add-a-Whombat line says only the parts that exist: no price where Link costs nothing', () => {
    // No plan yet: it turns on with a subscription, at the month's price.
    expect(linkJoinLine(null)).toBe(`${T.needsPlan} ${T.priceMonth}`);
    expect(linkJoinLine(plan({ state: 'active', interval: 'month', discount: null }))).toBe(
      `${T.joins} ${T.paidMonth}`,
    );
    // Free for good and comp: it joins, and nothing is said about paying.
    const forever = { percentOff: 100, endsAt: null, code: null };
    expect(linkJoinLine(plan({ state: 'active', interval: 'month', discount: forever }))).toBe(T.joins);
    expect(linkJoinLine(plan({ state: 'comp', interval: 'month', discount: null }))).toBe(T.joins);
    expect(linkJoinLine(plan({ state: 'comp' }), TZ, 'nl-NL')).toBe(whombatLinkText('nl-NL').joins);
    const nl = whombatLinkText('nl-NL');
    expect(linkJoinLine(plan({ state: 'cancelled' }), TZ, 'nl-NL')).toBe(`${nl.needsPlan} ${nl.priceMonth}`);
  });
  it('“2 months free” on the year is what twelve months cost more', () => {
    expect((12 * LINK_PRICE_CENTS - LINK_PRICE_YEAR_CENTS) / LINK_PRICE_CENTS).toBe(2);
    expect(T.yearChoice).toContain('2 months free');
  });
  it('free time and codes in plain words; the plan line carries free time, the discount line only what it doesn’t', () => {
    const until = DEC18;
    expect(linkDiscountLine(plan({ discount: null }))).toBeNull();
    expect(
      linkDiscountLine(plan({ discount: { percentOff: 100, endsAt: until, code: null } }), TZ),
    ).toBeNull();
    expect(linkDiscountLine(plan({ discount: { percentOff: 100, endsAt: null, code: 'FRIENDS' } }))).toBe(
      T.fromCode('FRIENDS'),
    );
    expect(
      linkDiscountLine(plan({ discount: { percentOff: 50, endsAt: until, code: 'SPRING26' } }), TZ),
    ).toBe(T.withCode(T.offUntil(50, '18 December 2026'), 'SPRING26'));
    expect(linkDiscountLine(plan({ discount: { percentOff: 20, endsAt: null, code: null } }))).toBe(
      T.offForGood(20),
    );
  });
  it('free time reads as free until its end, the full price as what follows (R1 #15)', () => {
    const trialEnd = DEC18;
    const grantEnd = DEC18 + 150 * 86_400;
    const grant = { percentOff: 100, endsAt: grantEnd, code: null };
    const trialing = plan({ state: 'trialing', trialEndsAt: trialEnd, currentPeriodEnd: trialEnd });
    // The free month alone, then with free time after it: the later end counts.
    expect(linkFreeTime(trialing)).toEqual({ until: trialEnd, grant: false });
    expect(linkFreeTime({ ...trialing, discount: grant })).toEqual({ until: grantEnd, grant: true });
    expect(linkFreeTime(plan({ state: 'active', discount: grant }))).toEqual({
      until: grantEnd,
      grant: true,
    });
    expect(linkFreeTime(plan({ state: 'active', discount: { ...grant, endsAt: null } }))).toBe('forever');
    expect(linkFreeTime(plan({ state: 'active', discount: { ...grant, percentOff: 50 } }))).toBeNull();
    expect(linkFreeTime(plan({ state: 'cancelled', discount: grant }))).toBeNull();

    expect(linkPlanLine({ ...trialing, discount: grant }, TZ)).toBe(T.freeUntil('17 May 2027'));
    expect(linkPlanLine(trialing, TZ)).toBe(T.planTrial('18 December 2026'));
    expect(linkPlanLine(plan({ state: 'active', discount: { ...grant, endsAt: null } }))).toBe(T.freeForGood);

    // With a card on file: what follows, from when. Without one: what Link costs (it ends unless a card is added).
    const yearly = { ...trialing, discount: grant, interval: 'year' as const, cardOnFile: true };
    expect(linkPriceLine(yearly, TZ)).toBe(T.thenFrom(T.yearLine, '17 May 2027'));
    expect(linkPriceLine({ ...yearly, cardOnFile: false }, TZ)).toBe(T.price);
    expect(linkPriceLine({ ...yearly, discount: { ...grant, endsAt: null } }, TZ)).toBeNull();
    expect(linkPriceLine(plan({ state: 'active', interval: 'year', discount: null }))).toBe(T.paidYear);
  });
  it('a grant during the free month reads as free time on control’s payload: the trial stretched to its end (R2 B4)', () => {
    // What control answers today: a six-month grant puts its end in the Stripe trial, so the two are the same second.
    const grantEnd = DEC18 + 182 * 86_400;
    const live = plan({
      state: 'trialing',
      trialEndsAt: grantEnd,
      currentPeriodEnd: grantEnd,
      cardOnFile: false,
      boxes: 1,
      discount: { percentOff: 100, endsAt: grantEnd, code: null },
    });
    expect(linkFreeTime(live)).toEqual({ until: grantEnd, grant: true });
    expect(linkPlanLine(live, TZ)).toBe(T.freeUntil('18 June 2027'));
    expect(linkPlanLine(live, TZ)).not.toMatch(/Free month/);
    // What control answers from CL-218: the free month's own end in `trialEndsAt`, the grant's in the discount (and the
    // stretched Stripe trial in `currentPeriodEnd`); also once the free month itself is over.
    const split = { ...live, trialEndsAt: DEC18 };
    expect(linkPlanLine(split, TZ)).toBe(T.freeUntil('18 June 2027'));
    expect(linkPriceLine({ ...split, cardOnFile: true, interval: 'year' }, TZ)).toBe(
      T.thenFrom(T.yearLine, '18 June 2027'),
    );
    expect(linkPlanLine({ ...split, trialEndsAt: DEC18 - 40 * 86_400 }, TZ)).toBe(
      T.freeUntil('18 June 2027'),
    );
    expect(linkPlanLine({ ...split, trialEndsAt: null }, TZ)).toBe(T.freeUntil('18 June 2027'));
    // The plain free month carries no discount, and still reads as the free month.
    const month = { ...live, trialEndsAt: DEC18, currentPeriodEnd: DEC18, discount: null };
    expect(linkPlanLine(month, TZ)).toBe(T.planTrial('18 December 2026'));
  });
  it('what Checkout is sent: the interval where control takes it, the terms once ticked, never a code', () => {
    const terms = { version: SUBSCRIPTION_TERMS_VERSION };
    expect(linkCheckoutInput(plan(), { interval: 'year', terms })).toEqual({ terms });
    expect(linkCheckoutInput(plan({ discount: null }), { interval: 'year' })).toEqual({ interval: 'year' });
    expect(linkCheckoutInput(plan({ discount: null }), { interval: 'month', terms })).toEqual({
      interval: 'month',
      terms,
    });
    // Where the person lives goes along when chosen (4.10).
    expect(linkCheckoutInput(plan({ discount: null }), { interval: 'month', country: 'DE' })).toEqual({
      interval: 'month',
      country: 'DE',
    });
  });
});

describe('what the code’s box adds, before the person confirms it', () => {
  const paid = plan({ state: 'active', boxes: 3, interval: 'month', trialAvailable: false });
  it('says it once the price covers as many boxes as the account has', () => {
    expect(linkAddBoxLine({ trial: false }, paid, LINK_OFFER_DEFAULT, 'en')).toContain('€1.50 a month');
  });
  it('says nothing during the free month, without a plan, or when nothing is paid', () => {
    expect(linkAddBoxLine({ trial: true }, paid, LINK_OFFER_DEFAULT, 'en')).toBeNull();
    expect(linkAddBoxLine({ trial: false }, null, LINK_OFFER_DEFAULT, 'en')).toBeNull();
    const freeForGood = plan({ ...paid, discount: { percentOff: 100, endsAt: null, code: null } });
    expect(linkAddBoxLine({ trial: false }, freeForGood, LINK_OFFER_DEFAULT, 'en')).toBeNull();
  });
});

describe('Link is sold in EU countries only (4.10)', () => {
  it('starts on the country of the time zone when Link is sold there, else on nothing', () => {
    expect(linkCountryGuess('Europe/Amsterdam')).toBe('NL');
    expect(linkCountryGuess('Atlantic/Azores')).toBe('PT');
    expect(linkCountryGuess('Asia/Nicosia')).toBe('CY');
    for (const zone of [
      'Europe/London',
      'Europe/Zurich',
      'Europe/Oslo',
      'America/New_York',
      'Atlantic/Canary',
    ])
      expect(linkCountryGuess(zone), zone).toBe('');
    expect(linkCountryGuess(undefined)).toBe('');
  });
  it('lists the 27 countries by name, A to Z', () => {
    const names: Record<string, string> = { NL: 'Netherlands', AT: 'Austria', DE: 'Germany' };
    const options = linkCountryOptions((code) => names[code]);
    expect(options).toHaveLength(27);
    expect(options[0]?.code).toBe('AT');
    expect(options.findIndex((o) => o.code === 'DE')).toBeLessThan(options.findIndex((o) => o.code === 'NL'));
  });
  it('opens the payment page only for a country Link is sold in', () => {
    expect(linkCountryReady('NL')).toBe(true);
    expect(linkCountryReady('other')).toBe(false);
    expect(linkCountryReady('')).toBe(false);
  });
  it('sends the country, and says control’s refusal in plain words', async () => {
    const sent: unknown[] = [];
    const control = createHttpControl('https://control.example.com', {
      tokens: { get: () => 'tok', set: () => {}, remove: () => {} },
      fetch: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({ error: { code: 'forbidden', message: 'no', details: { code: 'link_country' } } }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    const refused = await control.linkCheckout?.({ country: 'NL' }).catch((e: unknown) => e);
    expect(sent).toEqual([{ country: 'NL' }]);
    expect(linkAccountErrorText(refused)).toBe(T.errors.link_country);
  });
});

describe('paying needs a linked Whombat; an open payment page (control R4)', () => {
  it('no Subscribe without a box; the portal of a paying plan stays', () => {
    expect(linkNeedsBox(plan({ boxes: 0 }), 'subscribe')).toBe(true);
    expect(linkNeedsBox(plan({ boxes: 0 }), 'subscribeAgain')).toBe(true);
    expect(linkNeedsBox(plan({ boxes: 1 }), 'subscribe')).toBe(false);
    expect(linkNeedsBox(plan({ boxes: 0 }), 'manage')).toBe(false);
    expect(linkNeedsBox(plan({ boxes: 0 }), null)).toBe(false);
    expect(linkAccountErrorText(new ControlError('link_no_boxes', 'x'))).toBe(T.errors.link_no_boxes);
  });
  it('names both kinds of box that start the free month, on Whombat’s account page and Home’s', () => {
    // Control counts every linked box, a Home box too, so either one starts the month.
    for (const locale of ['en', 'nl-NL']) {
      const words = whombatLinkText(locale);
      for (const line of [words.needsBox, words.needsBoxAgain, words.errors.link_no_boxes]) {
        expect(line).toContain('Whombat');
        expect(line).toMatch(/Home[ -]box/);
      }
    }
  });
  it('checkout_busy says control’s sentence when it names until when, else ours', () => {
    const open = 'A payment page is already open for your Whombat Link until 14:05 UTC. Finish it there.';
    expect(linkCheckoutBusyText(new ControlError('checkout_busy', open))).toBe(open);
    expect(linkCheckoutBusyText(new ControlError('checkout_busy', 'Busy.'))).toBe(T.errors.checkout_busy);
    expect(linkCheckoutBusyText(new Error(open))).toBe(T.errors.checkout_busy);
  });
  it('the payment page this browser opened counts for 31 minutes', () => {
    const at = 1_800_000_000_000;
    expect(linkOpenPageInterval({ interval: 'year', at }, at + 30 * 60_000)).toBe('year');
    expect(linkOpenPageInterval({ interval: 'year', at }, at + 31 * 60_000)).toBeNull();
    expect(linkOpenPageInterval({ interval: 'week', at }, at)).toBeNull();
    expect(linkOpenPageInterval(null, at)).toBeNull();
  });
});

describe('opening a Whombat from here', () => {
  it('opens at its own address while that works', () => {
    const host = 'calm-otter-reef.box.whombat.app';
    expect(linkBoxOpenUrl(box({ host }))).toBe(`https://${host}/`);
    expect(linkBoxOpenUrl(box({ host, state: 'grace' }))).toBe(`https://${host}/`);
    expect(linkBoxOpenUrl(box({ host, state: 'ended' }))).toBeNull();
    expect(linkBoxOpenUrl(box({ host: null }))).toBeNull();
  });
  it('opens the claim link control gave only on the Whombat’s own address, while that works', () => {
    const host = 'calm-otter-reef.box.whombat.app';
    const claimUrl = `https://${host}/c/pqrtvw`;
    expect(linkBoxClaimUrl(box({ host, claimUrl }))).toBe(claimUrl);
    expect(linkBoxClaimUrl(box({ host }))).toBeNull();
    expect(linkBoxClaimUrl(box({ host, claimUrl, state: 'ended' }))).toBeNull();
    expect(
      linkBoxClaimUrl(box({ host, claimUrl: 'https://other-otter-reef.box.whombat.app/c/pqrtvw' })),
    ).toBeNull();
  });
  it('the one this device opened last comes first, the rest in control’s order', () => {
    const boxes = [box({ device: 'a' }), box({ device: 'b' }), box({ device: 'c' })];
    expect(linkBoxesInOrder(boxes, 'c').map((b) => b.device)).toEqual(['c', 'a', 'b']);
    expect(linkBoxesInOrder(boxes, null).map((b) => b.device)).toEqual(['a', 'b', 'c']);
    expect(linkBoxesInOrder(boxes, 'gone').map((b) => b.device)).toEqual(['a', 'b', 'c']);
  });
});

describe('the notice while Link ends (LNK-06)', () => {
  it('names the first grace end, then ended, then a failed payment', () => {
    const later = DEC18 + 3 * 86_400;
    const grace = linkNotice(
      {
        plan: plan({ state: 'cancelled' }),
        boxes: [box({ state: 'grace', graceEndsAt: later }), box({ state: 'grace', graceEndsAt: DEC18 })],
      },
      TZ,
    );
    expect(grace).toContain('18 December 2026');
    expect(grace).toContain('Tailscale');
    expect(linkNotice({ plan: plan({ state: 'cancelled' }), boxes: [box({ state: 'ended' })] })).toBe(
      T.endedNotice,
    );
    expect(linkNotice({ plan: plan({ state: 'past_due' }), boxes: [box()] })).toBe(T.pastDueNotice);
    expect(linkNotice({ plan: plan({ state: 'active' }), boxes: [box()] })).toBeNull();
  });
});

describe('refusals', () => {
  it('control’s reasons become ControlError codes and plain words', () => {
    const err = (status: number, code: string, reason?: string) =>
      controlErrorCodeOf(status, { error: { code, details: reason ? { code: reason } : undefined } });
    expect(err(404, 'not_found', 'link_code_invalid')).toBe('link_code_invalid');
    expect(err(409, 'conflict', 'link_other_account')).toBe('link_other_account');
    expect(err(403, 'forbidden', 'email_unconfirmed')).toBe('email_unconfirmed');
    expect(err(403, 'entitlement_withheld', 'link_trial_boxes')).toBe('link_trial_boxes');
    expect(err(403, 'entitlement_withheld', 'link_subscribe')).toBe('link_subscribe');
    expect(err(400, 'bad_request', 'promotion_code_on_payment_page')).toBe('promotion_code_on_payment_page');
    for (const code of [
      'link_trial_boxes',
      'checkout_busy',
      'billing_provider_refused',
      'billing_provider_error',
      'manual_billing',
      'no_subscription',
      'promotion_code_on_payment_page',
    ])
      expect(linkAccountErrorText(new ControlError(code as 'checkout_busy', 'x'))).toBe(
        T.errors[code as keyof typeof T.errors],
      );
    expect(linkAccountErrorText(new Error('boom'))).toBe(T.errors.failed);
  });
});

describe('the account site’s calls', () => {
  it('go to /v1/link/… with the session and parse the contract', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const account = { plan: plan(), boxes: [box()] };
    const control = createHttpControl('https://control.example.com', {
      tokens: { get: () => 'tok', set: () => {}, remove: () => {} },
      fetch: async (url, init) => {
        calls.push({
          url,
          method: init?.method ?? 'GET',
          ...(init?.body ? { body: String(init.body) } : {}),
        });
        if (url.endsWith('/link/lookup'))
          return new Response(
            JSON.stringify({ code: 'KXQM-TRVW', name: 'Home', expiresAt: DEC18, linked: false, trial: true }),
          );
        if (url.endsWith('/link/checkout'))
          return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/1' }));
        return new Response(JSON.stringify(account));
      },
    });
    expect((await control.linkLookup?.('KXQM-TRVW'))?.trial).toBe(true);
    expect((await control.linkAccount?.())?.boxes).toHaveLength(1);
    await control.linkRemove?.('dev_7KQ2M4XD');
    expect((await control.linkCheckout?.())?.url).toBe('https://checkout.stripe.com/c/1');
    await control.linkCheckout?.({ interval: 'year' });
    await control.linkConfirm?.('KXQM-TRVW').catch(() => {});
    await control.linkConfirm?.('KXQM-TRVW', { version: SUBSCRIPTION_TERMS_VERSION }).catch(() => {});
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://control.example.com', '')}`)).toEqual([
      'POST /v1/link/lookup',
      'GET /v1/link/boxes',
      'DELETE /v1/link/boxes/dev_7KQ2M4XD',
      'POST /v1/link/checkout',
      'POST /v1/link/checkout',
      'POST /v1/link/confirm',
      'POST /v1/link/confirm',
    ]);
    const bodies = calls.map((c) => JSON.parse(c.body ?? '{}'));
    expect(bodies[0]).toEqual({ code: 'KXQM-TRVW' });
    // Monthly sends nothing an older control would refuse; the year and the terms only when asked.
    expect(bodies[3]).toEqual({});
    expect(bodies[4]).toEqual({ interval: 'year' });
    expect(bodies[5]).toEqual({ code: 'KXQM-TRVW' });
    expect(bodies[6]).toEqual({ code: 'KXQM-TRVW', terms: { version: SUBSCRIPTION_TERMS_VERSION } });
  });
  const answering = (answer: unknown) =>
    createHttpControl('https://control.example.com', {
      tokens: { get: () => 'tok', set: () => {}, remove: () => {} },
      fetch: async () => new Response(JSON.stringify(answer)),
    });
  // A later control may name a kind of box this app doesn't know, with members of its own or without some we know.
  const later = { device: 'dev_9ZZZ9ZZZ', kind: 'made_up_kind', state: 'on', name: 'Later', extra: { a: 1 } };
  it('a box of a kind this app doesn’t know costs nobody the rest of the list', async () => {
    const known = [box({ kind: 'homebox' }), box()];
    for (const boxes of [
      [later, ...known],
      [known[0], later, known[1]],
      [...known, later, later],
    ]) {
      const control = answering({ plan: plan({ boxes: boxes.length }), boxes });
      const left = boxes.length - known.length;
      for (const account of [await control.linkAccount?.(), await control.linkRemove?.('dev_7KQ2M4XD')]) {
        expect(account?.boxes).toEqual(known);
        expect(account?.leftOut).toBe(left);
      }
    }
    const only = await answering({ plan: plan(), boxes: [later] }).linkAccount?.();
    expect(only?.boxes).toEqual([]);
    expect(only?.leftOut).toBe(1);
    // One whose Link ended is no part of the plan, as with the kinds this app knows.
    const ended = await answering({ plan: plan(), boxes: [{ ...later, state: 'ended' }] }).linkAccount?.();
    expect(ended?.boxes).toEqual([]);
    expect(ended).not.toHaveProperty('leftOut');
  });
  it('an answer with only known kinds says nothing was left out, and stays as strict', async () => {
    const all = await answering({ plan: plan(), boxes: [box(), box({ kind: 'homebox' })] }).linkAccount?.();
    expect(all).not.toHaveProperty('leftOut');
    for (const wrong of [
      { ...box(), kind: 7 },
      { ...box(), kind: null },
      { ...box(), kind: '' },
      { ...box(), since: 'soon' },
      'no box',
    ])
      await expect(answering({ plan: plan(), boxes: [wrong] }).linkAccount?.()).rejects.toMatchObject({
        code: 'unavailable',
      });
  });
  it('Link Backup leaves out the copies of a box this app doesn’t know, and keeps the account’s totals', async () => {
    const space = {
      id: 'lbr_0123456789abcdefghjkmnpqrs',
      kind: 'repo',
      device: 'dev_7KQ2M4XD',
      deviceName: 'Home',
      boxKind: 'whombat',
      bytes: 10,
      lastWriteAt: null,
    };
    const backup = {
      available: true,
      state: 'on',
      since: DEC18,
      termsVersion: SUBSCRIPTION_TERMS_VERSION,
      quotaBytes: 100,
      usedBytes: 30,
      trashBytes: 0,
      deleteAt: null,
      spaces: [{ ...space, boxKind: 'made_up_kind', bytes: 20 }, space],
    };
    const control = answering(backup);
    for (const got of [await control.linkBackup?.(), await control.linkBackupSet?.({ on: false })]) {
      expect(got?.spaces).toEqual([space]);
      expect(got?.usedBytes).toBe(30);
    }
  });
  it('a code of a box this app doesn’t know asks for a newer app, before anything is linked', async () => {
    const control = answering({ code: 'KXQM-TRVW', kind: 'made_up_kind' });
    const refused = await control.linkLookup?.('KXQM-TRVW').catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'link_newer_app' });
    expect(linkAccountErrorText(refused)).toBe(T.errors.link_newer_app);
    await expect(control.linkConfirm?.('KXQM-TRVW')).rejects.toMatchObject({ code: 'link_newer_app' });
  });
  it('an answer that isn’t the contract’s is control not answering', async () => {
    const control = createHttpControl('https://control.example.com', {
      tokens: { get: () => 'tok', set: () => {}, remove: () => {} },
      fetch: async () => new Response(JSON.stringify({ plan: 'nope' })),
    });
    await expect(control.linkAccount?.()).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('back from Checkout', () => {
  it('asks until the plan runs (past the free month without a card, until the card shows), then stops', async () => {
    const run = async (answers: LinkAccount['plan'][]) => {
      let t = 0;
      const seen: LinkAccount['plan'][] = [];
      const out = await pollLinkCheckout({
        load: async () => ({ plan: answers.shift() ?? plan(), boxes: [] }),
        onAccount: (a) => seen.push(a.plan),
        sleep: async (ms) => {
          t += ms;
        },
        now: () => t,
      });
      return { out, seen };
    };
    const started = await run([plan(), plan(), plan({ state: 'trialing' })]);
    expect(started.out).toBe('done');
    expect(started.seen.map((p) => p.state)).toEqual(['none', 'none', 'trialing']);
    const noCard = plan({ state: 'trialing', cardOnFile: false });
    const carded = await run([noCard, noCard, plan({ state: 'trialing', cardOnFile: true })]);
    expect(carded.out).toBe('done');
    expect(carded.seen.map((p) => p.cardOnFile)).toEqual([false, false, true]);
  });
  it('gives up after a minute', async () => {
    let t = 0;
    const out = await pollLinkCheckout({
      load: async () => ({ plan: plan(), boxes: [] }),
      onAccount: () => {},
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t,
    });
    expect(out).toBe('timeout');
  });
});

describe('claiming a linked Whombat here', () => {
  const PEER = '12D3KooWBoxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const host = 'calm-otter-reef.whombat.app';
  const claimUrl = `https://${host}/c/pqrtvw`;
  const device = box().device;

  it('takes the claim link’s letters and reaches the box by its PeerId, its own address only beside it', () => {
    expect(linkedWhombatClaim(box({ name: null, host, claimUrl, peerId: PEER }))).toEqual({
      device,
      claim: 'pqrtvw',
      peerId: PEER,
      host,
    });
    // No own address, or one the claim link isn't on: the PeerId alone.
    expect(linkedWhombatClaim(box({ host: null, claimUrl, peerId: PEER }))).toEqual({
      device,
      claim: 'pqrtvw',
      peerId: PEER,
      host: null,
    });
    expect(
      linkedWhombatClaim(box({ host: 'other-otter-reef.whombat.app', claimUrl, peerId: PEER })),
    ).toMatchObject({ peerId: PEER, host: null });
  });

  it('keeps the own address for an older control that names no PeerId, and has nothing to go by otherwise', () => {
    expect(linkedWhombatClaim(box({ host, claimUrl }))).toEqual({
      device,
      claim: 'pqrtvw',
      peerId: null,
      host,
    });
    expect(linkedWhombatClaim(box({ host: null, claimUrl }))).toBeNull();
    expect(linkedWhombatClaim(box({ host: null, claimUrl, peerId: 'not-a-peer-id' }))).toBeNull();
    // No claim link, one that isn't a box's, Link not running, or a Home box (its own claim flow takes the claim link).
    expect(linkedWhombatClaim(box({ host, peerId: PEER }))).toBeNull();
    expect(linkedWhombatClaim(box({ claimUrl: 'https://example.com/c/pqrtvw', peerId: PEER }))).toBeNull();
    expect(linkedWhombatClaim(box({ host, claimUrl, peerId: PEER, state: 'ended' }))).toBeNull();
    expect(linkedWhombatClaim(box({ host, claimUrl, peerId: PEER, kind: 'homebox' }))).toBeNull();
  });
});

describe('after linking, waiting for the Whombat’s own address', () => {
  const clock = () => {
    let t = 0;
    return {
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
  };
  const starting = box({ name: null, state: 'starting' });
  const host = 'calm-otter-reef.box.whombat.app';
  const ready = box({ name: 'Kitchen', label: 'calm-otter-reef', host });
  const unclaimed = box({ name: null, label: 'calm-otter-reef', host });
  const withLink = { ...unclaimed, claimUrl: `https://${host}/c/pqrtvw` };

  it('asks until this Whombat has its address, through a failed answer, then gives its page', async () => {
    const answers: (LinkAccount['boxes'][number] | 'fail')[] = [starting, 'fail', ready];
    let asked = 0;
    const out = await pollLinkAddress({
      device: ready.device,
      load: async () => {
        asked += 1;
        const next = answers.shift() ?? ready;
        if (next === 'fail') throw new ControlError('unavailable', 'down');
        return { plan: plan({ state: 'trialing' }), boxes: [box({ device: 'dev_OTHER123' }), next] };
      },
      ...clock(),
    });
    expect(out).toMatchObject({
      url: 'https://calm-otter-reef.box.whombat.app/',
      box: { device: ready.device },
      claim: false,
    });
    expect(asked).toBe(3);
  });

  it('opens a Whombat nobody set up yet on its claim link as soon as control has it', async () => {
    const answers = [starting, unclaimed, unclaimed, withLink];
    let asked = 0;
    const stages: string[] = [];
    const waits: number[] = [];
    const c = clock();
    const out = await pollLinkAddress({
      device: unclaimed.device,
      load: async () => {
        asked += 1;
        return { plan: plan(), boxes: [answers.shift() ?? withLink] };
      },
      onStage: (stage) => stages.push(stage),
      now: c.now,
      sleep: (ms) => {
        waits.push(ms);
        return c.sleep(ms);
      },
    });
    expect(out).toMatchObject({ url: `https://${host}/c/pqrtvw`, claim: true });
    expect(asked).toBe(4);
    // Every couple of seconds, so the page opens soon after the claim link reaches control.
    expect(waits).toHaveLength(3);
    for (const ms of waits) expect(ms).toBeLessThanOrEqual(2_000);
    // What the page shows meanwhile: its address first, then its page answering.
    expect(stages).toEqual(['address', 'page', 'page']);
  });

  it('claims a Whombat control names by its PeerId with its claim link alone, without its own address', async () => {
    const PEER = '12D3KooWBoxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const byPeer = box({ name: null, host: null, peerId: PEER, claimUrl: `https://${host}/c/pqrtvw` });
    const answers = [starting, byPeer];
    const out = await pollLinkAddress({
      device: byPeer.device,
      load: async () => ({ plan: plan(), boxes: [answers.shift() ?? byPeer] }),
      ...clock(),
    });
    expect(out).toMatchObject({ claim: true, box: { peerId: PEER, host: null } });
    expect(answers).toHaveLength(0);
    // A Home box's own claim flow reads the claim link on its address: it waits for that as before.
    const home = { ...byPeer, kind: 'homebox' as const };
    expect(
      await pollLinkAddress({
        device: home.device,
        load: async () => ({ plan: plan(), boxes: [home] }),
        ...clock(),
      }),
    ).toBe('timeout');
  });

  it('opens its page after a short wait when no claim link comes (an older Whombat or control)', async () => {
    let asked = 0;
    const out = await pollLinkAddress({
      device: unclaimed.device,
      load: async () => {
        asked += 1;
        return { plan: plan(), boxes: [unclaimed] };
      },
      ...clock(),
    });
    expect(out).toMatchObject({ url: `https://${host}/`, claim: true });
    expect(asked).toBe(LINK_CLAIM_URL_GRACE_MS / LINK_ADDRESS_POLL_EVERY_MS + 1);
  });

  it('gives up after a while', async () => {
    let asked = 0;
    const out = await pollLinkAddress({
      device: starting.device,
      load: async () => {
        asked += 1;
        return { plan: plan(), boxes: [starting] };
      },
      ...clock(),
    });
    expect(out).toBe('timeout');
    // Once at the start, then after each wait that still fits.
    expect(asked).toBe(LINK_ADDRESS_POLL_FOR_MS / LINK_ADDRESS_POLL_EVERY_MS + 1);
  });

  it('stops asking once the page is gone', async () => {
    let live = true;
    let asked = 0;
    const out = await pollLinkAddress({
      device: starting.device,
      load: async () => {
        asked += 1;
        return { plan: plan(), boxes: [starting] };
      },
      live: () => live,
      sleep: async () => {
        live = false;
      },
      now: () => 0,
    });
    expect(out).toBe('stopped');
    expect(asked).toBe(1);
  });
});

describe('which organization this site still opens', () => {
  it('skips the account’s Link org', () => {
    expect(hostedOrgOf([])).toBeNull();
    expect(hostedOrgOf([{ orgId: 'org_l', name: LINK_ORG_NAME }])).toBeNull();
    expect(hostedOrgOf([{ orgId: 'org_x', name: 'Other', link: true }])).toBeNull();
    expect(
      hostedOrgOf([
        { orgId: 'org_l', name: LINK_ORG_NAME },
        { orgId: 'org_b', name: 'Burrow HQ' },
      ])?.orgId,
    ).toBe('org_b');
  });
  it('believes the session’s mark over the name once control sends it', () => {
    const named = { orgId: 'org_n', name: LINK_ORG_NAME, link: false };
    expect(hostedOrgOf([{ orgId: 'org_l', name: 'Anything', link: true }, named])?.orgId).toBe('org_n');
  });
});
