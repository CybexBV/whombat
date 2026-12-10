/**
 * The account site's home and Manage your Whombats (docs/app/decisions/account-home.md) and the menu under a box's name
 * on its own page: one list of every Whombat the person has (their Whombat Link boxes, an older organization's, and the
 * ones this device is let in to), with what each row offers and one way to add another. The words, the rows in the
 * order this device opened them, and each Whombat's line. Pure: the web and the phone draw them.
 */

import { interpolate } from '@whombat/core/i18n';
import { PERSONAL_PASSKEY_RP_ID, personalPasskeyRpIdFor } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { HOME_WORDS } from '../i18n/messages/hostManaged/home';
import type { ApplianceSummary, LinkAccount, LinkedBox } from './control';
import { agoText, managedCopyText } from './copy';
import { licenceDay } from './licence';
import { linkBoxClaimUrl, linkBoxesInOrder, linkPlanLine, linkPlanTone, whombatLinkText } from './link';
import { type LinkOffer, linkOfferSentence } from './link-offer';
import type { KnownAppliance } from './registry';
import { isRetired } from './retired';
import { SWITCHER_ONLINE_S } from './switcher';

/** Where the account site is: the box's menu links there. */
export const ACCOUNT_SITE_URL = 'https://app.whombat.com';
/** Where the installer is downloaded. */
export const DOWNLOAD_URL = 'https://whombat.com/download';
/** The account site's page that adds a Whombat by the code on its screen (`/link` still works, the box screens show it). */
export const ADD_PAGE_PATH = '/add';

/** The offer under the first Whombat's steps: “First month free, then €4 a month for up to 3 Whombats, … No card…”. */
export function homeOfferText(offer?: LinkOffer | null, locale?: string | null): string {
  return interpolate(clientTree(locale, HOME_WORDS).home.offer, { offer: linkOfferSentence(offer, locale) });
}

/** The account site's home, in a locale (English when none is given). */
export function homeText(locale?: string | null) {
  const w = clientTree(locale, HOME_WORDS).home;
  return {
    title: (count: number) => w.title(count),
    sub: (count: number) => w.sub(count),
    open: w.open,
    openName: (name: string) => interpolate(w.openName, { name }),
    openedLast: w.openedLast,
    add: w.add,
    /** The footer's way to the account page. */
    account: w.account,
    /** The plan in one line at the foot: “Whombat Link · Free for good · 3 Whombats”. */
    plan: (line: string, count: number) =>
      count > 1 ? interpolate(w.planBoxes, { line, count }) : interpolate(w.plan, { line }),
    loading: w.loading,
    more: (name: string) => interpolate(w.more, { name }),
    remove: w.remove,
    /** Under Add a Whombat: how a Whombat is added. */
    addHint: w.addHint,
    openAllHint: w.openAllHint,
    /** This device has it open now: its line says so. */
    online: w.online,
    retired: w.retired,
    forget: w.forget,
    forgetName: (name: string) => interpolate(w.forgetName, { name }),
    settingsName: (name: string) => interpolate(w.settingsName, { name }),
    actions: w.actions,
    /** What is said about this device: the web says “this browser”, the phone “this phone”. */
    device: (kind: 'browser' | 'phone') => {
      const d = w[kind];
      return {
        ...d,
        letInName: (name: string) => interpolate(d.letInName, { name }),
        forgetConfirm: (name: string) => interpolate(d.forgetConfirm, { name }),
      };
    },
    forgetIt: w.forgetIt,
    rename: {
      ...w.rename,
      labelFor: (name: string) => interpolate(w.rename.labelFor, { name }),
      away: (name: string) => interpolate(w.rename.away, { name }),
    },
    /** A Whombat this page doesn't open: one an older organization linked at its own address. */
    elsewhere: w.elsewhere,
    /** Control hasn't heard from it for a while (it asks control about once an hour). */
    quiet: (ago: string) => interpolate(w.quiet, { ago }),
    emptyTitle: w.emptyTitle,
    emptySub: w.emptySub,
    /** A Whombat Home box: its row's kind line and name, and how to add the first one. */
    homeBox: w.homeBox,
    addHome: w.addHome,
    steps: [w.steps.install, w.steps.easy, w.steps.code],
    download: w.download,
    /** The offer under the first Whombat's steps, with the built-in price (`homeOfferText` words control's). */
    offer: homeOfferText(null, locale),
    /** The account menu at the top right. */
    menu: { ...w.menu, label: (email: string) => interpolate(w.menu.label, { email }) },
  } as const;
}

/** The account page, in a locale (English when none is given). */
export function accountText(locale?: string | null) {
  const w = clientTree(locale, HOME_WORDS).account;
  return { ...w, delete: managedCopyText(locale).account.deleteEntry } as const;
}

/**
 * The sign-in page's way for someone new, in a locale (English when none is given): the code on the Whombat's screen
 * makes the account on the way.
 */
export function signInNewText(locale?: string | null) {
  return clientTree(locale, HOME_WORDS).signInNew;
}

/**
 * The `/add` page's words where they differ from `/link`'s, in a locale (English when none is given): one name for
 * adding a Whombat everywhere.
 */
export function addText(locale?: string | null) {
  const w = clientTree(locale, HOME_WORDS).add;
  return {
    ...w,
    confirmName: (name: string) => interpolate(w.confirmName, { name }),
    gets: [w.gets.one, w.gets.two, w.gets.three],
    doneTitle: (name: string) => interpolate(w.doneTitle, { name }),
    /** The lines that name the kind, for a code a Whombat Home box shows. */
    home: { ...w.home, showing: (code: string) => interpolate(w.home.showing, { code }) },
  } as const;
}

/** The menu under a box's name on its own page, in a locale (English when none is given). */
export function boxMenuText(locale?: string | null) {
  const w = clientTree(locale, HOME_WORDS).boxMenu;
  return {
    ...w,
    label: (name: string) => interpolate(w.label, { name }),
    opensElsewhere: (name: string) => interpolate(w.opensElsewhere, { name }),
  } as const;
}

export type HomeTone = 'ok' | 'warn' | 'bad' | 'mut';

/**
 * Control hears from a linked Whombat about once an hour (its Link status, its updates, its door to the relay), so a
 * shorter silence says nothing. Longer than this, the line says when it was last heard from.
 */
export const LINK_QUIET_S = 3 * 3600;

/** One Whombat's line: the dot's tone and the words after it (its address follows them where it has one). */
export interface WhombatLine {
  tone: HomeTone;
  /** Null: the address alone says it (on, and heard from lately). */
  text: string | null;
  /** Its address opens it now. */
  opens: boolean;
}

/** What a linked Whombat's line says, here and in a box's menu. */
export function linkWhombatLine(
  box: Pick<LinkedBox, 'state' | 'lastSeenAt' | 'host'> & {
    /** Undefined where it isn't known (a box's menu): the line then doesn't say when Link ends. */
    graceEndsAt?: number | null | undefined;
  },
  now: number = Date.now(),
  timeZone?: string,
  locale?: string | null,
): WhombatLine {
  const words = whombatLinkText(locale);
  const reachable = box.host !== null;
  switch (box.state) {
    case 'starting':
      return { tone: 'warn', text: words.boxStarting, opens: false };
    case 'off':
      return { tone: 'mut', text: words.boxOff, opens: false };
    case 'ended':
      return { tone: 'bad', text: words.boxEnded, opens: false };
    case 'grace':
      return {
        tone: 'warn',
        text:
          box.graceEndsAt === undefined
            ? null
            : box.graceEndsAt === null
              ? words.boxEnded
              : words.boxEnds(licenceDay(new Date(box.graceEndsAt * 1000).toISOString(), timeZone, locale)),
        opens: reachable,
      };
    case 'on': {
      if (!reachable) return { tone: 'warn', text: words.boxStarting, opens: false };
      const quiet = box.lastSeenAt !== null && now / 1000 - box.lastSeenAt > LINK_QUIET_S;
      return quiet
        ? {
            tone: 'mut',
            text: homeText(locale).quiet(agoText(box.lastSeenAt as number, now, locale)),
            opens: true,
          }
        : { tone: 'ok', text: null, opens: true };
    }
  }
}

/**
 * Where a linked Whombat opens: its own address, while that works, with `#passkey`, so its page asks for your passkey at
 * once (Whombat one-passkey.md OPK-08).
 */
export function whombatUrl(host: string | null): string | null {
  return host ? withPasskeyAsk(`https://${host}/`) : null;
}

/** A Whombat's own address (`https://<host>/`) with `#passkey`; any other address as it is. */
export function withPasskeyAsk(url: string): string {
  const host = /^https:\/\/([a-z0-9.-]+)\/$/.exec(url)?.[1];
  return host && personalPasskeyRpIdFor(host) === PERSONAL_PASSKEY_RP_ID ? `${url}#passkey` : url;
}

/** A row of the home page. */
export interface HomeRow {
  device: string;
  /** A Whombat, or a Whombat Home box the account has in Whombat Link (a house, opened in its own pages). */
  kind: 'whombat' | 'homebox';
  name: string;
  tone: HomeTone;
  /** The line under the name, before the address. */
  text: string | null;
  /** The address shown after the line. */
  host: string | null;
  /**
   * `unlock`: a Link Whombat this browser hasn't unlocked yet (stays inside `app.whombat.com`); `url`: legacy external
   * link (emergency fallback); `here`: this site opens it (an older organization's Whombat); `app`: this device is let
   * in and opens it in the app; `home`: a Whombat Home box's own pages, by its key; `home_claim`: an unclaimed Whombat
   * Home box waiting to be claimed directly over its own address; null: not now.
   */
  open:
    | { kind: 'unlock'; host: string }
    | { kind: 'url'; url: string }
    | { kind: 'here' }
    | { kind: 'app' }
    | { kind: 'home'; box: string }
    | { kind: 'home_claim'; device: string; claimUrl: string }
    | null;
  /** True when a reachable Link Whombat is not unlocked in this device yet (shows Unlock in-app). */
  locked?: boolean;
  openedLast: boolean;
  /** Its Link, when it has one: Remove takes it out. */
  link: LinkedBox | null;
  /** An older organization's Whombat, opened on this site. */
  appliance: ApplianceSummary | null;
  /** What this device keeps for it (let in here, or pinned and waiting to be), when it keeps anything. */
  known: KnownAppliance | null;
  /** Retired, and this device still remembers it: it can only be forgotten. */
  retired: boolean;
  /** An older organization's Whombat this device isn't let in to: letting it in takes Open's place. */
  letIn: boolean;
}

/** The host of an address (`https://maple.whombat.app/` → `maple.whombat.app`), lower case; null for none. */
export function hostOfAddress(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (
      url
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase() || null
    );
  }
}

/**
 * This device's record of a Whombat: by its id, else by its own address (a Whombat let in through its address before
 * this device knew its id keeps its peer id as the record's id until the account says the real one).
 */
export function knownFor(
  known: readonly KnownAppliance[],
  device: string,
  host: string | null,
): KnownAppliance | undefined {
  const byDevice = known.find((k) => k.device === device);
  if (byDevice) return byDevice;
  const h = host?.toLowerCase() ?? null;
  return h ? known.find((k) => hostOfAddress(k.ownAddress) === h) : undefined;
}

/**
 * The home page's rows: the Link Whombats and an older organization's, the one this device opened last first, the
 * rest in control's order. An older organization's Whombat linked at its own address shows once, as the Link one.
 */
export function homeRows(input: {
  account: LinkAccount | null;
  /** An older organization's Whombats (this site opens them), when the account has one. */
  hosted?: readonly ApplianceSummary[] | null;
  /**
   * What this device keeps: the Whombats it is let in to (one it joined, in neither list above, gets a row of its own)
   * and retired ones it still remembers.
   */
  known?: readonly KnownAppliance[];
  lastOpened: string | null;
  now?: number;
  timeZone?: string;
  /** The language of the lines (English when none is given). */
  locale?: string | null;
  /**
   * The key of a Whombat Home box the account lists, from what this device keeps (the account's list has none); null
   * when this device doesn't know it. Absent: no Home box opens from here.
   */
  homeKeyOf?: (box: LinkedBox) => string | null;
}): HomeRow[] {
  const { locale } = input;
  const now = input.now ?? Date.now();
  const copy = managedCopyText(locale);
  const words = homeText(locale);
  const known = input.known ?? [];
  // A name given on a Whombat reaches this device first (the name menu shows it at once); the lists catch up later.
  const nameOf = (k: KnownAppliance | undefined, listed: string | null | undefined) =>
    k?.name?.trim() || listed?.trim() || null;
  const boxes = input.account?.boxes ?? [];
  const linked = new Set(boxes.map((b) => b.device));
  // The records a row took, so a Whombat never shows twice.
  const used = new Set<KnownAppliance>();
  const take = (k: KnownAppliance | undefined) => {
    if (k) used.add(k);
    return k;
  };
  const rows: HomeRow[] = boxes.map((box) => {
    const line = linkWhombatLine(box, now, input.timeZone, locale);
    if (box.kind === 'homebox') return homeBoxRow(box, line, input.homeKeyOf?.(box) ?? null, words);
    const k = take(knownFor(known, box.device, box.host));
    const enrolledHere = k?.enrolled === true;
    const host = box.state === 'ended' || box.state === 'off' ? null : box.host;
    return {
      device: box.device,
      kind: 'whombat',
      name: nameOf(k, box.name) ?? whombatLinkText(locale).yourWhombatTitle,
      tone: line.tone,
      text: line.text,
      host,
      open: enrolledHere
        ? { kind: 'app' }
        : line.opens && box.host
          ? { kind: 'unlock', host: box.host }
          : null,
      locked: !enrolledHere && line.opens && box.host !== null,
      openedLast: false,
      link: box,
      appliance: null,
      known: k ?? null,
      retired: false,
      letIn: false,
    };
  });
  const retired: HomeRow[] = [];
  for (const a of input.hosted ?? []) {
    if (linked.has(a.device)) continue;
    const k = take(known.find((x) => x.device === a.device));
    if (isRetired(a)) {
      // Listed only while this device remembers it, to forget: it can't be opened again.
      if (k)
        retired.push({
          device: a.device,
          kind: 'whombat',
          name: nameOf(undefined, a.name) ?? k.name ?? a.device,
          tone: 'mut',
          text: words.retired,
          host: null,
          open: null,
          openedLast: false,
          link: null,
          appliance: a,
          known: k,
          retired: true,
          letIn: false,
        });
      continue;
    }
    const online = a.lastSeenAt !== null && now / 1000 - a.lastSeenAt < SWITCHER_ONLINE_S;
    const seen = a.ownAddress
      ? words.elsewhere
      : online
        ? copy.appliances.online
        : a.lastSeenAt !== null
          ? copy.appliances.offline(agoText(a.lastSeenAt, now, locale))
          : copy.appliances.neverSeen;
    // Devices removed from it that it hasn't been told about yet: its owners should open it so it hears.
    const untold = a.revocationsPending > 0 ? copy.appliances.pendingRevocations(a.revocationsPending) : null;
    rows.push({
      device: a.device,
      kind: 'whombat',
      name: nameOf(k, a.name) ?? a.device,
      tone: untold ? 'warn' : a.ownAddress ? 'mut' : online ? 'ok' : 'mut',
      text: untold ? `${seen} · ${untold}` : seen,
      host: null,
      open: a.ownAddress ? null : { kind: 'here' },
      openedLast: false,
      link: null,
      appliance: a,
      known: k ?? null,
      retired: false,
      letIn: !a.ownAddress && !k?.enrolled,
    });
  }
  // A Whombat this device is let in to that neither list has: one it joined, or one let in by its address alone.
  const listed = new Set(rows.map((r) => r.device));
  for (const k of known) {
    if (!k.enrolled || used.has(k) || listed.has(k.device)) continue;
    const host = hostOfAddress(k.ownAddress);
    listed.add(k.device);
    rows.push({
      device: k.device,
      kind: 'whombat',
      name: nameOf(k, null) ?? whombatLinkText(locale).yourWhombatTitle,
      tone: 'mut',
      text: null,
      host,
      open: { kind: 'app' },
      openedLast: false,
      link: null,
      appliance: null,
      known: k,
      retired: false,
      letIn: false,
    });
  }
  const ordered = linkBoxesInOrder(rows, input.lastOpened);
  if (rows.length > 1 && ordered[0] && ordered[0].device === input.lastOpened) ordered[0].openedLast = true;
  // Retired ones last: nothing to open there.
  return [...ordered, ...retired];
}

/**
 * A Whombat Home box the account has in Whombat Link: a house that says it is a Whombat Home, then its Link's state.
 * It opens in its own pages when this device knows its key, never at its address (that is no Whombat page). Nothing
 * this device keeps for Whombats is about it, so only Remove from Whombat Link is offered beside Open.
 */
function homeBoxRow(
  box: LinkedBox,
  line: WhombatLine,
  key: string | null,
  words: ReturnType<typeof homeText>,
): HomeRow {
  const claimUrl = !key && line.opens ? linkBoxClaimUrl(box) : null;
  const name = box.name?.trim() || words.homeBox.name;
  const repeatsKind = name.toLowerCase() === words.homeBox.kind.toLowerCase();
  const text = line.text
    ? repeatsKind
      ? line.text
      : `${words.homeBox.kind} · ${line.text}`
    : repeatsKind
      ? null
      : words.homeBox.kind;
  return {
    device: box.device,
    kind: 'homebox',
    name,
    tone: line.tone,
    text,
    host: null,
    open: key
      ? { kind: 'home', box: key }
      : claimUrl
        ? { kind: 'home_claim', device: box.device, claimUrl }
        : line.opens
          ? { kind: 'unlock', host: box.host ?? '' }
          : null,
    locked: !key && !claimUrl && line.opens,
    openedLast: false,
    link: box,
    appliance: null,
    known: null,
    retired: false,
    letIn: false,
  };
}

/**
 * A row's line once this device has a connection to it: “Online” while the connection is open (it can know that, so
 * it says so); otherwise what the lists say. `open`: the connection is open now.
 */
export function homeRowLine(
  row: Pick<HomeRow, 'tone' | 'text'>,
  open: boolean,
  locale?: string | null,
): { tone: HomeTone; text: string | null } {
  if (open) return { tone: 'ok', text: homeText(locale).online };
  return { tone: row.tone, text: row.text };
}

/** What a row offers: on the row (Open, Let this device in, Settings, Forget) and behind ⋯ (the rest). */
export interface HomeRowActions {
  /** Open it (at its own address, on this site or in the app). */
  open: boolean;
  /** Let this device in, in place of Open. */
  letIn: boolean;
  /** Its Settings, in the app. */
  settings: boolean;
  rename: boolean;
  /** Its purpose and colour, on its Settings page. */
  look: boolean;
  /** Forget it on this device (behind ⋯; a retired one's only action, on the row). */
  forget: boolean;
  /** Take it out of Whombat Link. */
  remove: boolean;
}

/**
 * What a row offers, from what this device knows: `owner`, whether the person owns it (null while unknown or not let
 * in: nothing that only owners may do is offered then); `opensHere`, whether this app can open a Whombat it is let in
 * to (the account site can; a page without the app can't).
 */
export function homeRowActions(
  row: Pick<HomeRow, 'open' | 'known' | 'link' | 'appliance' | 'retired' | 'letIn'>,
  input: { owner: boolean | null; opensHere: boolean },
): HomeRowActions {
  const forget = row.known !== null;
  if (row.retired)
    return { open: false, letIn: false, settings: false, rename: false, look: false, forget, remove: false };
  const inHere = row.known?.enrolled === true && input.opensHere;
  return {
    open: !row.letIn && (inHere || row.open !== null),
    letIn: row.letIn,
    settings: inHere,
    // An older organization's Whombat is named in its directory too, where control says who may.
    rename: (inHere && input.owner === true) || row.appliance !== null,
    look: inHere && input.owner === true,
    forget,
    remove: row.link !== null,
  };
}

/** The plan's line at the foot of the home page, or null while there is nothing to say (no Link, no Whombat). */
export function homePlanLine(
  account: LinkAccount | null,
  timeZone?: string,
  locale?: string | null,
): { tone: HomeTone; text: string } | null {
  if (!account) return null;
  if (account.plan.state === 'none' && account.boxes.length === 0) return null;
  return {
    tone: linkPlanTone(account.plan),
    text: homeText(locale).plan(
      linkPlanLine(account.plan, timeZone, locale),
      account.plan.boxes || account.boxes.length,
    ),
  };
}

/** A Whombat of the same account as it reaches a box's menu (the session's `link.whombats`). */
export interface MenuWhombat {
  device: string;
  name: string | null;
  state: LinkedBox['state'];
  host: string | null;
  /** ISO time. */
  lastSeenAt: string | null;
}

export interface BoxMenuRow {
  device: string;
  name: string;
  tone: HomeTone;
  text: string;
  /** Its own address, while that opens it. */
  url: string | null;
}

/** The other Whombats in a box's menu, by name: each with its line and where it opens. */
export function boxMenuRows(
  list: readonly MenuWhombat[],
  now: number = Date.now(),
  locale?: string | null,
): BoxMenuRow[] {
  return list
    .map((w): BoxMenuRow => {
      const lastSeenAt = w.lastSeenAt ? Math.floor(Date.parse(w.lastSeenAt) / 1000) : null;
      const line = linkWhombatLine({ state: w.state, host: w.host, lastSeenAt }, now, undefined, locale);
      return {
        device: w.device,
        name: w.name ?? whombatLinkText(locale).yourWhombatTitle,
        tone: line.tone,
        text: line.text ?? w.host ?? '',
        url: line.opens ? whombatUrl(w.host) : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The box's menu is there while the box has Whombat Link (it belongs to an account to go back to). */
export function boxHasAccount(state: LinkedBox['state'] | null | undefined): boolean {
  return state !== undefined && state !== null && state !== 'off';
}

/** The account site's address for a path (`/`, `/add`). */
export function accountSiteUrl(path: string): string {
  return `${ACCOUNT_SITE_URL}${path === '/' ? '/' : path}`;
}
