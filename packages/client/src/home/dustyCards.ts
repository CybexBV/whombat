/**
 * Which Dusty card a chat card or an Inbox item about one thing shows (docs/decisions/painted-dusty.md): a picture of
 * Dusty looking after that kind of thing. Hardware has its own card; every other connection shows the `screen` card
 * with its mark on the screen, so a new connector needs no picture.
 */
import { isBrandMark, type MarkLike } from '@whombat/brand';
import { type HostServer, parseThingId, type ThingSummary } from '@whombat/core';

/** The card ids of `@whombat/avatars/cards` (the apps check they match where they draw one). */
export type ThingCardId = 'nas' | 'rack' | 'minipc' | 'tower' | 'mac' | 'screen' | 'asking';

/** A card to show: the picture, and for `screen` the mark drawn on it. */
export type ThingCard =
  | { card: Exclude<ThingCardId, 'screen'>; mark: null }
  | { card: 'screen'; mark: MarkLike };

const SERVER_CARDS: Record<HostServer['platform'], Exclude<ThingCardId, 'screen'>> = {
  unraid: 'nas',
  macos: 'mac',
  windows: 'tower',
  proxmox: 'rack',
  incus: 'rack',
  libvirt: 'rack',
  standard: 'minipc',
};

/** A server's card, by its platform; a Mac or a Windows PC by its system too, as its page tells them apart. */
export function serverCard(server: Pick<HostServer, 'platform' | 'osFamily'>): ThingCard {
  if (server.osFamily === 'macos') return { card: 'mac', mark: null };
  if (server.osFamily === 'windows') return { card: 'tower', mark: null };
  return { card: SERVER_CARDS[server.platform] ?? 'minipc', mark: null };
}

/** Connections to hardware Dusty has a picture of; every other one is a screen. */
const CONNECTION_CARDS: Readonly<Record<string, Exclude<ThingCardId, 'screen'>>> = {
  unraid: 'nas',
  truenas: 'nas',
  synology: 'nas',
  qnap: 'nas',
  proxmox: 'rack',
  proxmox_backup: 'rack',
  hetzner: 'rack',
};

/**
 * A connection's card, by its catalog id: its hardware's picture, else the screen with its mark (its own logo when it
 * has one, as its head draws), else none: an id without a mark (a device, Whombat's own servers, an id this app's
 * catalog doesn't know) would show a blank screen.
 */
export function connectionCard(connection: {
  catalogId?: string | null | undefined;
  logo?: MarkLike | null;
}): ThingCard | null {
  const { catalogId, logo } = connection;
  const hardware = catalogId ? CONNECTION_CARDS[catalogId] : undefined;
  if (hardware) return { card: hardware, mark: null };
  if (logo) return { card: 'screen', mark: logo };
  return catalogId && isBrandMark(catalogId) ? { card: 'screen', mark: catalogId } : null;
}

/** What the app already holds that says what a thing is: Home's things and the servers of the hosts' fleet. */
export interface KnownThings {
  things?: readonly Pick<ThingSummary, 'id' | 'kind' | 'catalogId' | 'logo'>[] | null | undefined;
  servers?: readonly Pick<HostServer, 'id' | 'platform' | 'osFamily'>[] | null | undefined;
}

/**
 * The card for something about one thing, by its thing id (`server:…`, `connection:…`): a server's by its platform
 * (from the fleet, as Home's things don't say it), a connection's by its catalog id and logo. A device has no picture of
 * its own; a thing the app doesn't hold (yet) gets none rather than a guess.
 */
export function thingCardFor(id: string | null | undefined, known: KnownThings): ThingCard | null {
  const parsed = id ? parseThingId(id) : null;
  if (!parsed) return null;
  if (parsed.kind === 'server') {
    const server = known.servers?.find((s) => s.id === parsed.id);
    return server ? serverCard(server) : null;
  }
  if (parsed.kind === 'connection') {
    const thing = known.things?.find((t) => t.id === id);
    return thing ? connectionCard(thing) : null;
  }
  return null;
}

/** The card above a request for the person's OK: Dusty showing his notebook, whatever the request is about. */
export const ASKING_CARD: ThingCard = { card: 'asking', mark: null };
