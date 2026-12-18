/**
 * Whombat Link on the account site (Whombat whombat-link.md LNK-06, LNK-13, LNK-32…LNK-35, one-environment.md; app
 * link-account-site.md): the words of the `/link` page and of Your Whombats, the plan's and each Whombat's Link state in
 * plain words, its price by the month or the year and its free time, the Whombats in the order this device opened them,
 * the notice while Link ends, the code a link carries, and the poll after Stripe Checkout. Pure: only the web shows
 * these (the phone shows no price and no sign-up, LNK-44).
 */

import { LINK_COUNTRIES, linkSoldIn } from '@whombat/control-contracts';
import { interpolate, type MessageVars } from '@whombat/core/i18n';
import { LINK_TRIAL_BOXES_MAX, normalizeLinkCode, OwnAddressClaimUrl } from '@whombat/protocol';
import { PeerIdString } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { LINK_ACCOUNT_WORDS } from '../i18n/messages/hostManaged/linkAccount';
import {
  ControlError,
  type ControlOrg,
  type LinkAccount,
  type LinkCheckoutInput,
  type LinkedBox,
  type LinkInterval,
} from './control';
import { licenceDay } from './licence';
import { type LinkOffer, linkEarlierPrice, linkExtraBoxLine, linkPriceWords } from './link-offer';

/**
 * The words of the `/link` page and of Your Whombats, in a locale (English when none is given). The price lines are
 * control's offer (the built-in one without it) in the same language: both ways to pay, or the one the subscription has.
 */
export function whombatLinkText(locale?: string | null, offer?: LinkOffer | null) {
  const w = clientTree(locale, LINK_ACCOUNT_WORDS);
  const words = linkPriceWords(offer, locale);
  const prices = {
    price: words.month,
    priceYear: words.year,
    monthLine: words.monthLine,
    yearLine: words.yearLine,
    both: words.both,
    max: LINK_TRIAL_BOXES_MAX,
  };
  const fill = (template: string, vars?: MessageVars) => interpolate(template, { ...prices, ...vars });
  return {
    kicker: w.kicker,
    tip: w.tip,
    price: fill(w.price),
    priceMonth: fill(w.priceMonth),
    paidMonth: fill(w.paidMonth),
    paidYear: fill(w.paidYear),
    /** A subscription that keeps its earlier price per box (one box): what it pays, and why it isn't today's offer. */
    paidEarlier: (price: string) => fill(w.paidEarlier, { price }),
    trial: w.trial,
    /** Free time from Whombat or a promotion code (`LinkPlan.discount`). */
    freeUntil: (day: string) => fill(w.freeUntil, { day }),
    freeForGood: w.freeForGood,
    offUntil: (percent: number, day: string) => fill(w.offUntil, { percent, day }),
    offForGood: (percent: number) => fill(w.offForGood, { percent }),
    withCode: (line: string, code: string) => fill(w.withCode, { line, code }),
    fromCode: (code: string) => fill(w.fromCode, { code }),
    /** During free time with a card on file: what it costs once the free time is over. */
    thenFrom: (price: string, day: string) => fill(w.thenFrom, { price, day }),
    /** The price with the boxes it covers: by the month, by the year, and both ways where control takes both. */
    monthLine: words.monthLine,
    yearLine: words.yearLine,
    priceEither: words.both,
    /**
     * Checkout by the month or the year, chosen here (the year first: it costs the same as ten months); a promotion code
     * goes in the payment page's own field.
     */
    interval: w.interval,
    month: fill(w.month),
    year: fill(w.year),
    yearChoice: fill(w.yearChoice),
    haveCode: w.haveCode,
    /**
     * Where the person lives, asked before the payment page opens: Link is sold in EU countries only for now
     * (`LINK_COUNTRIES`, control's `link_country`). A business adds its VAT number on the payment page.
     */
    country: w.country,
    countryChoose: w.countryChoose,
    countryOther: w.countryOther,
    countryOutside: w.countryOutside,
    vatNumber: w.vatNumber,
    /**
     * No Whombat linked: nothing to pay for yet (control answers `link_no_boxes`). The free month starts when the first
     * Whombat is linked, never with Subscribe.
     */
    needsBox: w.needsBox,
    needsBoxAgain: w.needsBoxAgain,
    /** A payment page this browser opened is still open: the same interval answers it again. */
    backToPage: (price: string) => fill(w.backToPage, { price }),
    /** The Subscription Terms ticked before a Whombat joins (`link.confirm`). */
    termsAgree: w.termsAgree,
    termsLink: w.termsLink,

    /* `/link` */
    linkTitle: w.linkTitle,
    linkSub: w.linkSub,
    signedOutSub: w.signedOutSub,
    code: w.code,
    codeHint: w.codeHint,
    email: w.email,
    send: w.send,
    sentTitle: w.sentTitle,
    sent: (email: string) => fill(w.sent, { email }),
    again: w.again,
    find: w.find,
    finding: w.finding,
    alreadyTitle: (name: string) => fill(w.alreadyTitle, { name }),
    yourWhombat: w.yourWhombat,
    yourWhombatTitle: w.yourWhombatTitle,
    /**
     * A box not named yet (an Easy box links at its first start, before its setup asks for a name): the code on its
     * screen is what tells the person which one this is.
     */
    showing: (code: string) => fill(w.showing, { code }),
    what: w.what,
    joins: w.joins,
    needsPlan: w.needsPlan,
    confirm: w.confirm,
    confirming: w.confirming,
    otherCode: w.otherCode,
    doneTitle: (name: string) => fill(w.doneTitle, { name }),
    doneNext: w.doneNext,
    doneNeedsPlan: w.doneNeedsPlan,
    /**
     * After linking, the page waits for the Whombat's own address, then opens its page by itself (`pollLinkAddress`):
     * the person types only the letters its screen shows there. While it waits, what it is doing now, step by step.
     */
    addressWaiting: w.addressWaiting,
    addressOpening: w.addressOpening,
    addressOpen: w.addressOpen,
    addressSlow: w.addressSlow,
    /** The wait, step by step: linked, its web address, its page answering. */
    progress: { ...w.progress },
    /** Only when the page didn't open by itself. */
    openNotYet: w.openNotYet,
    claimNow: w.claimNow,
    toAccount: w.toAccount,

    /* Your Whombats */
    accountTitle: w.accountTitle,
    accountSub: w.accountSub,
    plan: w.plan,
    planNone: w.planNone,
    planTrial: (day: string) => fill(w.planTrial, { day }),
    planRenews: (day: string) => fill(w.planRenews, { day }),
    /**
     * The subscription ends at its period's end: cancelled in the portal, or ended for Link with no Whombat billed. Who
     * ended it isn't said; linking a Whombat again doesn't resume it, only the portal does (control CL-238).
     */
    endsOn: (day: string) => fill(w.endsOn, { day }),
    endsSoon: w.endsSoon,
    planActive: w.planActive,
    planPastDue: w.planPastDue,
    planEnded: w.planEnded,
    planIncluded: w.planIncluded,
    subscribe: w.subscribe,
    addCard: w.addCard,
    manage: w.manage,
    subscribeAgain: w.subscribeAgain,
    opening: w.opening,
    noBoxes: w.noBoxes,
    boxOn: w.boxOn,
    boxIncluded: w.boxIncluded,
    boxTrial: (day: string) => fill(w.boxTrial, { day }),
    boxEnds: (day: string) => fill(w.boxEnds, { day }),
    boxEnded: w.boxEnded,
    boxStarting: w.boxStarting,
    boxOff: w.boxOff,
    /** Each Whombat opens at its own address, in this tab. */
    open: w.open,
    openName: (name: string) => fill(w.openName, { name }),
    remove: w.remove,
    removeLabel: (name: string) => fill(w.removeLabel, { name }),
    removeConfirm: (name: string) => fill(w.removeConfirm, { name }),
    removeIt: w.removeIt,
    removing: w.removing,
    cancel: w.cancel,
    graceNotice: (day: string) => fill(w.graceNotice, { day }),
    endedNotice: w.endedNotice,
    pastDueNotice: w.pastDueNotice,
    trialFull: fill(w.trialFull),
    subscribed: w.subscribed,
    settingUp: w.settingUp,
    slow: w.slow,
    checkAgain: w.checkAgain,
    loadFailed: w.loadFailed,
    retry: w.retry,
    linkEntry: w.linkEntry,
    openHere: w.openHere,
    /** The older Whombats list's way to this page. */
    entry: w.entry,
    /** A claim at this site refused because the organization has no plan (its business plans went with Link). */
    claimNoPlan: w.claimNoPlan,
    errors: { ...w.errors, link_trial_boxes: fill(w.errors.link_trial_boxes) },
  } as const;
}

export type WhombatLinkText = ReturnType<typeof whombatLinkText>;

/** The `/link` page's and Your Whombats' words in English. */
export const WHOMBAT_LINK_TEXT: WhombatLinkText = whombatLinkText('en');

export type LinkAccountErrorKey = Exclude<keyof WhombatLinkText['errors'], 'badCode'>;

/** Which words a refusal on the Link pages gets. */
export function linkAccountErrorKey(error: unknown): LinkAccountErrorKey {
  if (!(error instanceof ControlError)) return 'failed';
  const code = error.code as string;
  return code in WHOMBAT_LINK_TEXT.errors && code !== 'badCode' ? (code as LinkAccountErrorKey) : 'failed';
}

export function linkAccountErrorText(error: unknown, locale?: string | null): string {
  return whombatLinkText(locale).errors[linkAccountErrorKey(error)];
}

/** The code a link to `/link` carries (`?code=ABCD-EFGH`, what the box's screen may show), normalised; else null. */
export function linkCodeOf(search: string): string | null {
  const raw = new URLSearchParams(search).get('code');
  return raw ? normalizeLinkCode(raw) : null;
}

/**
 * The Home box a code is added for, when its own Settings opened the page (`/add?code=…&home=<its key>`): this device
 * then notes the Home box's device id in its own list, so the account's row finds the Home box's pages.
 */
export function linkHomeOf(search: string): string | null {
  const raw = new URLSearchParams(search).get('home')?.trim();
  return raw && raw.length <= 128 ? raw : null;
}

/**
 * The page that adds a Whombat, keeping a code (the sign-in link's `next`): `/add`. The box's screen still shows `/link`,
 * which opens the same page. `home`: the Home box the code is for (`linkHomeOf`), kept through signing in.
 */
export function linkPagePath(code: string | null, home?: string | null): string {
  if (!code) return '/add';
  return home ? `/add?code=${code}&home=${encodeURIComponent(home)}` : `/add?code=${code}`;
}

const dayIn = (s: number, timeZone?: string, locale?: string | null) =>
  licenceDay(new Date(s * 1000).toISOString(), timeZone, locale);

type Plan = LinkAccount['plan'];

/** The plan's line: “Free month · until 18 December 2026”, “Active · renews …”, “Included”, “Ended”. */
export function linkPlanLine(plan: Plan, timeZone?: string, locale?: string | null): string {
  const T = whombatLinkText(locale);
  const day = (s: number, zone?: string) => dayIn(s, zone, locale);
  const free = linkFreeTime(plan);
  // Set to end at the period's end, whoever ended it: said first, with the way back (the portal).
  if (linkEnding(plan))
    return plan.currentPeriodEnd === null ? T.endsSoon : T.endsOn(day(plan.currentPeriodEnd, timeZone));
  switch (plan.state) {
    case 'none':
      return T.planNone;
    case 'trialing': {
      if (free === 'forever') return T.freeForGood;
      if (free?.grant) return T.freeUntil(day(free.until, timeZone));
      const end = plan.trialEndsAt ?? plan.currentPeriodEnd;
      return end === null ? T.trial : T.planTrial(day(end, timeZone));
    }
    case 'active':
      if (free === 'forever') return T.freeForGood;
      if (free) return T.freeUntil(day(free.until, timeZone));
      if (plan.currentPeriodEnd === null) return T.planActive;
      return T.planRenews(day(plan.currentPeriodEnd, timeZone));
    case 'past_due':
      return T.planPastDue;
    case 'cancelled':
      return T.planEnded;
    case 'comp':
      return T.planIncluded;
  }
}

export function linkPlanTone(plan: Pick<Plan, 'state' | 'cancelAtPeriodEnd'>): 'ok' | 'warn' | 'bad' | 'mut' {
  if (plan.state === 'none') return 'mut';
  if (plan.state === 'past_due' || plan.cancelAtPeriodEnd) return 'warn';
  return plan.state === 'cancelled' ? 'bad' : 'ok';
}

/** The running subscription is set to end at its period's end (`cancelAtPeriodEnd`): only the portal resumes it. */
export function linkEnding(plan: Pick<Plan, 'state'> & Partial<Pick<Plan, 'cancelAtPeriodEnd'>>): boolean {
  return (
    plan.cancelAtPeriodEnd === true &&
    (plan.state === 'trialing' || plan.state === 'active' || plan.state === 'past_due')
  );
}

/**
 * What the plan's button does: Subscribe (none yet), Add a card (the free month or free time, nothing in Stripe yet),
 * Manage (a Stripe subscription with a card: the portal), Subscribe again (ended), or nothing (Included). Only a card on
 * file opens the portal; everything before it is Checkout, which answers `subscription_exists` when Stripe has one after
 * all, so the page then opens the portal. An older control doesn't say whether a card is on file: its paying states
 * still open the portal.
 */
export type LinkPlanAction = 'subscribe' | 'addCard' | 'manage' | 'subscribeAgain' | null;

export function linkPlanAction(
  plan: Pick<Plan, 'state' | 'cardOnFile'> & Partial<Pick<Plan, 'cancelAtPeriodEnd'>>,
): LinkPlanAction {
  // A subscription set to end is resumed in the portal only: never Checkout, never a Whombat linked again.
  if (linkEnding(plan)) return 'manage';
  switch (plan.state) {
    case 'none':
      return 'subscribe';
    case 'trialing':
      return plan.cardOnFile ? 'manage' : 'addCard';
    case 'active':
    case 'past_due':
      return plan.cardOnFile === false ? 'addCard' : 'manage';
    case 'cancelled':
      return 'subscribeAgain';
    case 'comp':
      return null;
  }
}

export function linkPlanActionText(action: Exclude<LinkPlanAction, null>, locale?: string | null): string {
  const T = whombatLinkText(locale);
  return { subscribe: T.subscribe, addCard: T.addCard, manage: T.manage, subscribeAgain: T.subscribeAgain }[
    action
  ];
}

/**
 * What the page says above everything while Link is ending (LNK-06): in grace, until when and how to keep it; ended,
 * how to get it back; a failed payment, where to fix it. Null otherwise.
 */
export function linkNotice(account: LinkAccount, timeZone?: string, locale?: string | null): string | null {
  const T = whombatLinkText(locale);
  const day = (s: number, zone?: string) => dayIn(s, zone, locale);
  const grace = account.boxes
    .filter((b) => b.state === 'grace' && b.graceEndsAt !== null)
    .map((b) => b.graceEndsAt as number)
    .sort((a, b) => a - b)[0];
  if (grace !== undefined) return T.graceNotice(day(grace, timeZone));
  if (account.boxes.some((b) => b.state === 'ended')) return T.endedNotice;
  if (account.plan.state === 'past_due') return T.pastDueNotice;
  return null;
}

/**
 * Control takes `interval` at checkout and says the subscription's interval and discount (contracts 4.6): such a control
 * always sends `discount`, null when there is none. An older one sends neither and refuses `interval`, so the page then
 * offers the month only.
 */
export function linkYearly(plan: Pick<Plan, 'discount'>): boolean {
  return plan.discount !== undefined;
}

type FreePlan = Pick<Plan, 'state' | 'trialEndsAt' | 'currentPeriodEnd' | 'discount'>;

/**
 * Until when Link costs nothing: the free month's end, or the end of free time (a 100% discount, `grant`); `forever`
 * for free time without an end; null while it is paid for. A plain free month carries no discount, so a finite 100%
 * discount is free time even when its end is the trial's own: control stretches the Stripe trial to the grant's end,
 * so `trialEndsAt` and `discount.endsAt` are then the same second.
 */
export function linkFreeTime(plan: FreePlan): { until: number; grant: boolean } | 'forever' | null {
  const trialEnd = plan.state === 'trialing' ? (plan.trialEndsAt ?? plan.currentPeriodEnd) : null;
  const d = plan.discount;
  const running = plan.state === 'trialing' || plan.state === 'active' || plan.state === 'past_due';
  if (running && d?.percentOff === 100) {
    if (d.endsAt === null) return 'forever';
    if (trialEnd === null || d.endsAt >= trialEnd) return { until: d.endsAt, grant: true };
  }
  return trialEnd === null ? null : { until: trialEnd, grant: false };
}

/**
 * What the code's box adds to the account's price, said before the person confirms it (“Your price covers 3 boxes, so
 * this one adds €1.50 a month.”): nothing during the free month, without a plan, or on a plan nobody pays by the box.
 * The account site's Add and the phone's “Add to my account” say the same.
 */
export function linkAddBoxLine(
  found: { trial: boolean },
  plan: Plan | null | undefined,
  offer: LinkOffer | null | undefined,
  locale?: string | null,
): string | null {
  if (found.trial || !plan) return null;
  return linkExtraBoxLine({ ...plan, freeForGood: linkFreeTime(plan) === 'forever' }, offer, locale);
}

/** The price of the plan's interval (month or year), or both ways where control takes both. */
function intervalPrice(plan: Pick<Plan, 'interval' | 'discount'>, T: WhombatLinkText): string {
  if (plan.interval === 'year') return T.yearLine;
  if (plan.interval === 'month') return T.monthLine;
  return linkYearly(plan) ? T.priceEither : T.monthLine;
}

/**
 * The plan's price line, never as if the full price were charged during free time: free for good, none; free time with
 * a card on file, the price that follows (“From 19 May 2027: €40 a year for up to 3 boxes, €15 a year for each one
 * more, VAT included.”); free time without a card (it ends unless one is added), what Link costs; paid, what the
 * subscription pays. A subscription on its earlier price per box (`earlierPrice`) says that price, not today's offer.
 */
export function linkPriceLine(
  plan: FreePlan & Pick<Plan, 'interval' | 'cardOnFile' | 'earlierPrice'>,
  timeZone?: string,
  locale?: string | null,
  offer?: LinkOffer | null,
): string | null {
  const T = whombatLinkText(locale, offer);
  const free = linkFreeTime(plan);
  if (free === 'forever') return null;
  const earlier = plan.earlierPrice
    ? linkEarlierPrice(plan.earlierPrice, plan.interval, offer, locale)
    : null;
  if (free && plan.cardOnFile)
    return T.thenFrom(earlier ?? intervalPrice(plan, T), dayIn(free.until, timeZone, locale));
  if (free || !plan.interval) return linkYearly(plan) ? T.price : T.priceMonth;
  if (earlier) return T.paidEarlier(earlier);
  return plan.interval === 'year' ? T.paidYear : T.paidMonth;
}

/**
 * Under a Whombat about to join the account (the `/link` page): it joins the running subscription, or turns on once the
 * person subscribes, and what Link costs. Nothing to pay says no price: an account Link costs nothing for (`comp`, or
 * free for good). Without a plan yet, the month's price.
 */
export function linkJoinLine(
  plan: (FreePlan & Pick<Plan, 'interval' | 'cardOnFile' | 'earlierPrice'>) | null,
  timeZone?: string,
  locale?: string | null,
  offer?: LinkOffer | null,
): string {
  const T = whombatLinkText(locale, offer);
  const price = !plan
    ? T.priceMonth
    : plan.state === 'comp'
      ? null
      : linkPriceLine(plan, timeZone, locale, offer);
  return [plan && linkPlanRuns(plan) ? T.joins : T.needsPlan, price].filter(Boolean).join(' ');
}

/**
 * A discount the plan line doesn't already say: a code's free time (“With the code FRIENDS”), part off (“50% off until
 * …, with the code X”). Free time from Whombat is the plan line itself.
 */
export function linkDiscountLine(
  plan: Pick<Plan, 'discount'>,
  timeZone?: string,
  locale?: string | null,
): string | null {
  const T = whombatLinkText(locale);
  const day = (s: number, zone?: string) => dayIn(s, zone, locale);
  const d = plan.discount;
  if (!d) return null;
  if (d.percentOff === 100) return d.code ? T.fromCode(d.code) : null;
  const line =
    d.endsAt === null ? T.offForGood(d.percentOff) : T.offUntil(d.percentOff, day(d.endsAt, timeZone));
  return d.code ? T.withCode(line, d.code) : line;
}

/** Where a Whombat opens (`https://<host>/`), while its address works: Link on, or still in its last week. */
export function linkBoxOpenUrl(box: Pick<LinkedBox, 'host' | 'state'>): string | null {
  if (!box.host || (box.state !== 'on' && box.state !== 'grace')) return null;
  return `https://${box.host}/`;
}

/** The account's Whombats with the one this device opened last first, the rest in control's order. */
export function linkBoxesInOrder<B extends Pick<LinkedBox, 'device'>>(
  boxes: readonly B[],
  lastOpened: string | null,
): B[] {
  const last = boxes.find((b) => b.device === lastOpened);
  return last ? [last, ...boxes.filter((b) => b !== last)] : [...boxes];
}

/**
 * What Checkout is sent: the interval only to a control that takes it (one that says `discount`), the terms when the
 * person ticked them (asked only after control said `terms_required`, or at `/link`). Never a code: it is typed on the
 * payment page.
 */
export function linkCheckoutInput(
  plan: Pick<Plan, 'discount'>,
  chosen: { interval: LinkInterval; terms?: { version: string }; country?: string },
): LinkCheckoutInput {
  return {
    ...(linkYearly(plan) && { interval: chosen.interval }),
    ...(chosen.terms && { terms: chosen.terms }),
    ...(chosen.country && { country: chosen.country }),
  };
}

/**
 * The plan needs a linked Whombat before paying can start: no box, and the button would open Checkout (control answers
 * `link_no_boxes`). The portal of a subscription Stripe has stays.
 */
export function linkNeedsBox(plan: Pick<Plan, 'boxes'>, action: LinkPlanAction): boolean {
  return plan.boxes === 0 && action !== null && action !== 'manage';
}

/**
 * What `checkout_busy` says: control's own sentence when it names until when a payment page is open (“… until 14:05
 * UTC. …”), else ours.
 */
export function linkCheckoutBusyText(error: unknown, locale?: string | null): string {
  const said = error instanceof ControlError ? error.message : '';
  return /\b\d{2}:\d{2} UTC\b/.test(said) ? said : whombatLinkText(locale).errors.checkout_busy;
}

/** How long a payment page stays open (control closes it after 31 minutes). */
export const LINK_PAGE_OPEN_MS = 31 * 60_000;

/** The payment page this browser opened, as it keeps it: its interval while it can still be open, else null. */
export function linkOpenPageInterval(kept: unknown, now: number = Date.now()): LinkInterval | null {
  const k = kept as { interval?: unknown; at?: unknown } | null;
  if (!k || (k.interval !== 'month' && k.interval !== 'year') || typeof k.at !== 'number') return null;
  return now - k.at < LINK_PAGE_OPEN_MS ? k.interval : null;
}

/** The plan runs (the free month, a subscription, a failed payment still within Stripe's retries, Included). */
export function linkPlanRuns(plan: Pick<Plan, 'state'>): boolean {
  return (
    plan.state === 'trialing' || plan.state === 'active' || plan.state === 'past_due' || plan.state === 'comp'
  );
}

/**
 * The account is subscribed: a running plan with a card on file. An older control doesn't say, so any running plan
 * counts, the free month without a card too.
 */
export function linkSubscribed(plan: Pick<Plan, 'state' | 'cardOnFile'>): boolean {
  if (plan.cardOnFile === undefined) return linkPlanRuns(plan);
  return (
    plan.cardOnFile && (plan.state === 'trialing' || plan.state === 'active' || plan.state === 'past_due')
  );
}

/** Back from Checkout: ask every 2 s for up to a minute until the subscription shows (Stripe's webhook can lag). */
export const LINK_CHECKOUT_POLL_EVERY_MS = 2_000;
export const LINK_CHECKOUT_POLL_FOR_MS = 60_000;

export async function pollLinkCheckout(input: {
  load: () => Promise<LinkAccount>;
  onAccount: (account: LinkAccount) => void;
  live?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<'done' | 'timeout' | 'stopped'> {
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const live = input.live ?? (() => true);
  const started = now();
  for (;;) {
    const account = await input.load().catch(() => null);
    if (!live()) return 'stopped';
    if (account) input.onAccount(account);
    if (account && linkSubscribed(account.plan)) return 'done';
    if (now() - started + LINK_CHECKOUT_POLL_EVERY_MS > LINK_CHECKOUT_POLL_FOR_MS) return 'timeout';
    await sleep(LINK_CHECKOUT_POLL_EVERY_MS);
    if (!live()) return 'stopped';
  }
}

/**
 * After `link.confirm`: ask every 2 s, for up to 5 minutes, until the Whombat has its own address and its claim link.
 * Control knows the address once the box registered it; its certificate follows within a minute or two, then the claim
 * link. The person watches this page for that moment, so it opens within a couple of seconds of the link reaching
 * control; each ask is one cheap read of the account's own Whombats.
 */
export const LINK_ADDRESS_POLL_EVERY_MS = 2_000;
export const LINK_ADDRESS_POLL_FOR_MS = 5 * 60_000;

/**
 * How long the wait goes on for a Whombat's claim link once its address is known. The box reports the link once its
 * page works, which takes its certificate, a minute or so after the address; until then the page wouldn't open anyway.
 * A slow box can take longer, and the claim link saves the person typing six letters, so the wait is generous. A box or
 * a control from before the claim link never sends it: then its page opens after this, asking for the six letters too.
 */
export const LINK_CLAIM_URL_GRACE_MS = 3 * 60_000;

/** How long the page stays after opening the Whombat's page by itself before it offers a button (a slow page load). */
export const LINK_OPEN_FALLBACK_MS = 10_000;

/** Where the wait after linking stands: no address yet, or the address is there and its page doesn't answer yet. */
export type LinkAddressStage = 'address' | 'page';

/**
 * The claim link control gave for this Whombat (`https://<host>/c/<six letters>`): only while its address works, and
 * only on its own host.
 */
export function linkBoxClaimUrl(box: Pick<LinkedBox, 'host' | 'state' | 'claimUrl'>): string | null {
  if (!box.claimUrl || !linkBoxOpenUrl(box)) return null;
  return box.claimUrl.startsWith(`https://${box.host}/c/`) ? box.claimUrl : null;
}

/** How the account site claims a Whombat it just linked, inside app.whombat.com. */
export interface LinkedWhombatClaim {
  device: string;
  /** The claim link's six letters: the box takes a claim on the open route or at its door only with them. */
  claim: string;
  /** The box's PeerId, as control names it: the claim reaches the box through the relay by it (the open route). */
  peerId: string | null;
  /** The box's own address, when the claim link is on it: its door beside the open route, and an older control's only way. */
  host: string | null;
}

/**
 * The claim of a linked Whombat nobody set up yet, as the account site runs it itself: the letters of the claim link
 * control gave (its address carries nothing else the claim needs), and how to reach the box: by its PeerId when control
 * names one, so its own address isn't needed; else, from an older control, at its own address. Null while Link doesn't
 * run, without a claim link, for a Whombat Home box (its own claim flow takes the claim link) and with no way to it.
 */
export function linkedWhombatClaim(
  box: Pick<LinkedBox, 'device' | 'host' | 'state' | 'claimUrl' | 'peerId' | 'kind'>,
): LinkedWhombatClaim | null {
  if (box.kind === 'homebox' || (box.state !== 'on' && box.state !== 'grace')) return null;
  if (!box.claimUrl || !OwnAddressClaimUrl.safeParse(box.claimUrl).success) return null;
  const claim = box.claimUrl.slice(-6);
  const peerId = box.peerId && PeerIdString.safeParse(box.peerId).success ? box.peerId : null;
  const host = linkBoxClaimUrl(box) ? box.host : null;
  return peerId || host ? { device: box.device, claim, peerId, host } : null;
}

/**
 * The linked Whombat's page once it has one, or why the wait ended. `claim`: nobody set it up yet (it has no name, or
 * control gave its claim link), so the page opens on its claim; `url` is then the claim link when control has it. A
 * Whombat control names by its PeerId is ready to claim with its claim link alone (`linkedWhombatClaim`): its own
 * address isn't waited for.
 */
export async function pollLinkAddress(input: {
  device: string;
  load: () => Promise<LinkAccount>;
  /** Hears where the wait stands each time it asked. */
  onStage?: (stage: LinkAddressStage) => void;
  live?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ url: string; box: LinkedBox; claim: boolean } | 'timeout' | 'stopped'> {
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const live = input.live ?? (() => true);
  const started = now();
  let addressAt: number | null = null;
  for (;;) {
    // A failed load is one more wait: control or the network may be back by the next.
    const account = await input.load().catch(() => null);
    if (!live()) return 'stopped';
    const box = account?.boxes.find((b) => b.device === input.device);
    const open = box ? linkBoxOpenUrl(box) : null;
    const claimUrl = box ? (linkBoxClaimUrl(box) ?? (linkedWhombatClaim(box) ? box.claimUrl : null)) : null;
    if (box && claimUrl) return { url: claimUrl, box, claim: true };
    const last = now() - started + LINK_ADDRESS_POLL_EVERY_MS > LINK_ADDRESS_POLL_FOR_MS;
    input.onStage?.(box && open ? 'page' : 'address');
    if (box && open) {
      addressAt ??= now();
      // A Whombat nobody set up yet: a little longer for its claim link, so the person types only the four letters.
      const waitForLink = box.name === null && now() - addressAt < LINK_CLAIM_URL_GRACE_MS;
      if (!waitForLink || last) return { url: open, box, claim: box.name === null };
    }
    if (last) return 'timeout';
    await sleep(LINK_ADDRESS_POLL_EVERY_MS);
    if (!live()) return 'stopped';
  }
}

/**
 * Control's name for an account's hidden Link org (made by the first confirm, never shown). A control that marks it in
 * the session (`ControlOrg.link`, contracts 4.5) is believed; only an older one's list is told apart by this name.
 */
export const LINK_ORG_NAME = 'Whombat Link';

/**
 * The organization whose Whombats this site still opens (made before Link, LNK-35 phase 1); null for an account that
 * has only its Link org, or none: it has Your Whombats and the `/link` page only.
 */
export function hostedOrgOf(orgs: readonly ControlOrg[]): ControlOrg | null {
  const marked = orgs.some((o) => o.link !== undefined);
  return orgs.find((o) => (marked ? !o.link : o.name !== LINK_ORG_NAME)) ?? null;
}

/** What the country choice holds: a country Link is sold in, `other` (one it isn't), or nothing chosen yet. */
export type LinkCountryChoice = (typeof LINK_COUNTRIES)[number] | 'other' | '';

/**
 * The time zones of the countries Link is sold in, for a first guess at where the person lives (they can change it).
 * Zones of places outside the EU's VAT area (the Canary Islands, Ceuta, Åland) are left out: no guess there.
 */
const COUNTRY_OF_ZONE: Readonly<Record<string, (typeof LINK_COUNTRIES)[number]>> = {
  'Europe/Vienna': 'AT',
  'Europe/Brussels': 'BE',
  'Europe/Sofia': 'BG',
  'Asia/Nicosia': 'CY',
  'Asia/Famagusta': 'CY',
  'Europe/Nicosia': 'CY',
  'Europe/Prague': 'CZ',
  'Europe/Berlin': 'DE',
  'Europe/Busingen': 'DE',
  'Europe/Copenhagen': 'DK',
  'Europe/Tallinn': 'EE',
  'Europe/Madrid': 'ES',
  'Europe/Helsinki': 'FI',
  'Europe/Paris': 'FR',
  'Europe/Athens': 'GR',
  'Europe/Zagreb': 'HR',
  'Europe/Budapest': 'HU',
  'Europe/Dublin': 'IE',
  'Europe/Rome': 'IT',
  'Europe/Vilnius': 'LT',
  'Europe/Luxembourg': 'LU',
  'Europe/Riga': 'LV',
  'Europe/Malta': 'MT',
  'Europe/Amsterdam': 'NL',
  'Europe/Warsaw': 'PL',
  'Europe/Lisbon': 'PT',
  'Atlantic/Madeira': 'PT',
  'Atlantic/Azores': 'PT',
  'Europe/Bucharest': 'RO',
  'Europe/Stockholm': 'SE',
  'Europe/Ljubljana': 'SI',
  'Europe/Bratislava': 'SK',
};

/**
 * The country the choice starts on: the one this device's time zone is in when Link is sold there, else nothing (the
 * person chooses). A zone elsewhere (`Europe/London`) is no guess either: they say “Another country” themselves.
 */
export function linkCountryGuess(timeZone: string | undefined): LinkCountryChoice {
  return (timeZone && COUNTRY_OF_ZONE[timeZone]) || '';
}

/** The countries to choose from, by their names in `names` (the browser's own, in English), A to Z. */
export function linkCountryOptions(
  names: (code: string) => string | undefined,
): { code: (typeof LINK_COUNTRIES)[number]; name: string }[] {
  return LINK_COUNTRIES.map((code) => ({ code, name: names(code) ?? code })).sort((a, b) =>
    a.name.localeCompare(b.name, 'en'),
  );
}

/** The payment page may open for this choice: a country Link is sold in. */
export function linkCountryReady(choice: LinkCountryChoice): choice is (typeof LINK_COUNTRIES)[number] {
  return choice !== '' && choice !== 'other' && linkSoldIn(choice);
}
