/**
 * The Home box's own Link in the apps (docs/decisions/home.md): the owner's switch in its Settings, what the device
 * keeps of it so it reaches the Home box straight at its own address, and that address in the owner's invites so they
 * work from anywhere. Pure, so the web and the phone show and keep the same.
 */
import { type HomeCallOutput, type HomeInvite, OwnLinkHost } from '@whombat/home-api/v2';
import type { HomeBoxEntry, OwnHomeBox } from '../homeBox/v2/boxes';
import { homeSince } from '../homeBox/when';
import { type LinkOffer, linkPriceWords } from '../managed/link-offer';
import { homeBoxName } from './menu';
import { fillWords, homeBoxAppWords } from './words';

export type OwnLinkRead = HomeCallOutput<'ownLink'>;

/** The Settings row of the Home box's own Link, as the owner reads it. */
export interface OwnLinkView {
  label: string;
  on: boolean;
  /** “On.” or “Off.” */
  lead: string;
  text: string;
  /** How the Link is now, with its address once it has one; null while it's off or not read yet. */
  note: string | null;
  /** It's on and has no address yet: the owner finishes on the Home box's screen, in their Whombat account. */
  finish: string | null;
}

/** A hostname the apps may open, or null (`OwnLinkHost`: no address, port, path or login). */
export function ownLinkHostOf(host: string | null | undefined): string | null {
  if (!host) return null;
  const parsed = OwnLinkHost.safeParse(host.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

/**
 * `offerLink: false` (the iPhone, LNK-44): the row says what its own Link does, without the price. `offer`: what Link
 * costs, when the app knows control's offer; else the built-in one.
 */
export function homeOwnLinkView(
  link: OwnLinkRead | undefined,
  locale?: string | null,
  options: { offerLink?: boolean; offer?: LinkOffer | null } = {},
): OwnLinkView {
  const w = homeBoxAppWords(locale).settings;
  const price = linkPriceWords(options.offer, locale).monthLine;
  const priced = options.offerLink !== false;
  const on = link?.on === true;
  const host = ownLinkHostOf(link?.host);
  const state = link && link.state !== 'off' ? w.ownLinkStates[link.state] : null;
  return {
    label: w.ownLink,
    on,
    lead: on ? w.ownLinkOn : w.ownLinkOff,
    text: priced
      ? fillWords(on ? w.ownLinkOnLine : w.ownLinkOffLine, { price })
      : on
        ? w.ownLinkOnLinePlain
        : w.ownLinkOffLinePlain,
    note: on && state ? (host ? fillWords(w.ownLinkAt, { state, host }) : state) : null,
    finish: on && !host && link?.state !== 'unreachable' ? w.ownLinkFinish : null,
  };
}

/** What the own Link's row says beside the switch about the owner's Whombat account and the Home box's updates. */
export interface OwnLinkAccountLines {
  /** The code that adds the Home box to the owner's Whombat account, while its Link waits for that; null otherwise. */
  pending: { code: string; until: string } | null;
  /** “Turn on its own Link to get updates.”: its Link is off and none of the person's Whombats carries it. */
  getUpdates: string | null;
}

/**
 * The own Link's lines about the account: the code shows while the Home box waits for it (Home API 2.3), and a Home box
 * no Whombat of the person's carries gets its updates only through its own Link, so the row says so while it's off.
 * `carried`: one of the person's Whombats links it.
 */
export function ownLinkAccountLines(
  read: OwnLinkRead | undefined,
  input: { carried: boolean; locale?: string | null; now?: Date },
): OwnLinkAccountLines {
  const w = homeBoxAppWords(input.locale).standalone.phone;
  const pending = read?.on && read.pending ? read.pending : null;
  return {
    pending: pending
      ? {
          code: pending.code,
          until: fillWords(w.pendingUntil, {
            time: homeSince(pending.expiresAt, {
              locale: input.locale,
              ...(input.now && { now: input.now }),
            }),
          }),
        }
      : null,
    getUpdates: read && !read.on && !input.carried ? w.getUpdates : null,
  };
}

/** The Home box's own address as the device keeps it: where an `own_link` reach goes; null when it has none. */
export function homeBoxOwnHost(entry: Pick<HomeBoxEntry, 'reach'> | null | undefined): string | null {
  for (const reach of entry?.reach ?? []) if (reach.route === 'own_link') return ownLinkHostOf(reach.host);
  return null;
}

/** An invite as the owner's app hands it over: with the Home box's own address when the Home box didn't add it. */
export function inviteWithHost(invite: HomeInvite, host: string | null | undefined): HomeInvite {
  if (invite.host) return invite;
  const known = ownLinkHostOf(host);
  return known ? { ...invite, host: known } : invite;
}

/** Its mDNS handle: the first eight characters of its key's fingerprint, lowercase, as the Home box announces it. */
export function homeBoxHandleOf(fingerprint: string): string {
  return fingerprint.replace(/-/g, '').slice(0, 8).toLowerCase();
}

/**
 * The device's own record of a Home box after reading or switching its own Link: whether it's on and its own address,
 * kept so the device reaches the Home box straight next time (`homeBoxEntries` adds the `own_link` reach). A Home box
 * the device reached only through a Whombat gets a record of its own: the person's session opened with this device's
 * key, so it is one of their ways in. Null when nothing changes.
 */
export function ownHomeBoxWithLink(
  known: OwnHomeBox | null | undefined,
  entry: Pick<HomeBoxEntry, 'box' | 'fingerprint' | 'name'>,
  link: Pick<OwnLinkRead, 'on'> & { host?: string | null | undefined },
  now: Date = new Date(),
): OwnHomeBox | null {
  // A Link switched off keeps its address: switched on again, it is the same one.
  const host = ownLinkHostOf(link.host) ?? known?.host ?? null;
  if (known) {
    if (known.ownLink === link.on && (known.host ?? null) === host) return null;
    return { ...known, ownLink: link.on, host };
  }
  // Nothing to keep for a Home box whose own Link is off: the device reaches it as it did.
  if (!link.on) return null;
  return {
    box: entry.box,
    fingerprint: entry.fingerprint,
    name: homeBoxName(entry),
    handle: homeBoxHandleOf(entry.fingerprint),
    address: null,
    ownLink: true,
    host,
    joined: now.toISOString(),
  };
}
