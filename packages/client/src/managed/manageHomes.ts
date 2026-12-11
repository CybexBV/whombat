/**
 * Your homes on Manage your boxes (docs/app/decisions/account-home.md, docs/decisions/multi-box.md): every Whombat Home
 * the person has, once, whether the account's Whombat Link lists it, this device keeps it in its own list, or both.
 * Each row says what was just seen of it (never “online” from a stored address) and offers what fits it: Open,
 * Settings, Rename (its owners and admins, over the person's own session), Forget on this device, Remove from Whombat
 * Link. Pure: the web and the phone draw the rows and hold the sessions.
 */
import type { HomeRole } from '@whombat/home-api/v2';
import type { OwnHomeBox } from '../homeBox/v2/boxes';
import { ownHomeBoxOfLinked } from '../homeBoxApp/own';
import type { LinkAccount } from './control';
import { agoText } from './copy';
import { type HomeRow, type HomeTone, homeText, linkHomeRow } from './home';

/** One home on the page. */
export interface ManageHome {
  /** The row's own id: the home's key when this device keeps it, else its device id in the account's Link. */
  id: string;
  /** Its key, when this device keeps it: its pages, its session and its name are reached by it. */
  box: string | null;
  name: string;
  /** The account's Link part of it, when the account lists it: how it opens from the Link, and Remove. */
  link: HomeRow | null;
  /** This device's own record of it. */
  kept: OwnHomeBox | null;
}

/**
 * The person's homes: the ones the account's Link lists, in its order, each with this device's record when it keeps one
 * (by device id or address), then the ones only this device keeps. The name this device keeps wins: it is the one the
 * home gave it last.
 */
export function manageHomes(input: {
  account: Pick<LinkAccount, 'boxes'> | null;
  own: readonly OwnHomeBox[];
  now?: number;
  timeZone?: string;
  locale?: string | null;
}): ManageHome[] {
  const homes: ManageHome[] = [];
  const used = new Set<string>();
  for (const box of input.account?.boxes ?? []) {
    if (box.kind !== 'homebox') continue;
    const kept = ownHomeBoxOfLinked(input.own, box);
    if (kept && used.has(kept.box)) continue;
    if (kept) used.add(kept.box);
    const link = linkHomeRow(box, kept?.box ?? null, {
      ...(input.now !== undefined && { now: input.now }),
      ...(input.timeZone !== undefined && { timeZone: input.timeZone }),
      locale: input.locale ?? null,
    });
    homes.push({
      id: kept?.box ?? box.device,
      box: kept?.box ?? null,
      name: kept?.name?.trim() || link.name,
      link,
      kept: kept ?? null,
    });
  }
  for (const kept of input.own) {
    if (used.has(kept.box)) continue;
    used.add(kept.box);
    homes.push({
      id: kept.box,
      box: kept.box,
      name: kept.name.trim() || homeText(input.locale).homeBox.name,
      link: null,
      kept,
    });
  }
  return homes;
}

/**
 * What the page's own session to a home says now: `open` it answers; `trying` it hasn't answered or failed yet (the
 * first try); `away` it tried and nothing answered; `refused` the home turned this device away. Undefined: the page holds
 * no session to it (this device doesn't keep it).
 */
export type HomeSeen = 'open' | 'trying' | 'away' | 'refused';

/** Whether a way may reach the home from this device now: on the phone its home network too, else its own Link. */
export function homeHasWay(home: Pick<ManageHome, 'kept' | 'link'>, app: 'web' | 'phone'): boolean {
  const kept = home.kept;
  if (!kept) return false;
  if (app === 'phone' && kept.address) return true;
  return homeLinkOn(home) && Boolean(kept.host || kept.device || home.link?.link?.host);
}

/** Its own Link is on, as the account's list says, else as this device last heard. */
function homeLinkOn(home: Pick<ManageHome, 'kept' | 'link'>): boolean {
  const state = home.link?.link?.state;
  if (state) return state === 'on' || state === 'grace' || state === 'starting';
  return home.kept?.ownLink === true;
}

/**
 * A home's line from what was just seen (docs/decisions/multi-box.md): “Online” only while the page's session to it
 * answers; “Only on your home network” when its own Link is off (on the web, where a browser never reaches a home
 * network, with “Open it on your phone”); the Link's own words for a home this device doesn't keep (not claimed or not
 * opened here yet, its Link ending); “Can’t reach it · last seen …” otherwise. Nothing while the first try runs.
 */
export function manageHomeLine(
  home: Pick<ManageHome, 'kept' | 'link'>,
  seen: HomeSeen | undefined,
  input: { app: 'web' | 'phone'; now?: number; locale?: string | null },
): { tone: HomeTone; text: string | null } {
  const words = homeText(input.locale);
  const w = words.homeRow;
  if (seen === 'open') return { tone: 'ok', text: words.online };
  if (!home.kept) return { tone: home.link?.tone ?? 'mut', text: home.link?.text ?? null };
  const linkState = home.link?.link?.state;
  if (!homeLinkOn(home) && linkState !== 'ended') {
    if (input.app === 'phone' && seen === 'trying' && home.kept.address) return { tone: 'mut', text: null };
    return {
      tone: 'mut',
      text: input.app === 'web' ? `${w.homeNetworkOnly} · ${w.onPhone}` : w.homeNetworkOnly,
    };
  }
  // The Link's own words while it is ending or ended: that is what to act on.
  if (linkState === 'ended' || linkState === 'grace') {
    const text = home.link?.text ?? null;
    if (text) return { tone: home.link?.tone ?? 'warn', text };
  }
  if (seen === 'trying') return { tone: 'mut', text: null };
  const lastSeen = home.link?.link?.lastSeenAt ?? null;
  return {
    tone: 'mut',
    text: lastSeen !== null ? w.awaySince(agoText(lastSeen, input.now ?? Date.now(), input.locale)) : w.away,
  };
}

/** How a home row opens: its own pages (by its key), its claim, or unlocking it here with the person's passkey. */
export type ManageHomeOpen =
  | { kind: 'home'; box: string }
  | { kind: 'claim'; device: string; claimUrl: string }
  | { kind: 'unlock'; row: HomeRow }
  | null;

/** What a home row offers, each apart: on the row Open and Settings, behind ⋯ Rename, Forget and Remove. */
export interface ManageHomeActions {
  open: ManageHomeOpen;
  /** Its Settings, on its own pages. */
  settings: boolean;
  /** Its owners and admins, while the page's session to it answers. */
  rename: boolean;
  /** This device forgets it (only this device: the person stays on the home). */
  forget: boolean;
  /** Take it out of the account's Whombat Link: no device reaches it from away any more. */
  remove: boolean;
}

/** What a home row offers, from what this device keeps, the account's Link and the page's session to it. */
export function manageHomeActions(
  home: ManageHome,
  input: { app: 'web' | 'phone'; seen?: HomeSeen | undefined; role?: HomeRole | null | undefined },
): ManageHomeActions {
  const linkOpen = home.link?.open ?? null;
  const open: ManageHomeOpen =
    home.box && home.kept
      ? homeHasWay(home, input.app)
        ? { kind: 'home', box: home.box }
        : null
      : linkOpen?.kind === 'home_claim'
        ? { kind: 'claim', device: linkOpen.device, claimUrl: linkOpen.claimUrl }
        : linkOpen?.kind === 'unlock' && home.link
          ? { kind: 'unlock', row: home.link }
          : null;
  return {
    open,
    settings: open?.kind === 'home',
    rename: input.seen === 'open' && (input.role === 'owner' || input.role === 'admin'),
    forget: home.kept !== null,
    remove: home.link?.link != null,
  };
}

/** This device's record with the home's new name, so the name menu and every list here say it at once. */
export function keptWithName(kept: OwnHomeBox, name: string): OwnHomeBox {
  return { ...kept, name: name.trim() };
}
