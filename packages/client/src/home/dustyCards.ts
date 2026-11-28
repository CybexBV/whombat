/**
 * Which Dusty card a thing's page shows (docs/decisions/painted-dusty.md): a picture of Dusty looking after that kind of
 * thing. Hardware has its own card; every other connection shows the `screen` card with its mark on the screen, so a new
 * connector needs no picture.
 */
import { isBrandMark, type MarkLike } from '@whombat/brand';
import type { HostServer } from '@whombat/core';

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

/** The card under a thing page's head: a connection's (a device has no picture of its own; a server has its page). */
export function thingPageCard(thing: {
  kind: string;
  catalogId?: string | null | undefined;
  logo?: MarkLike | null | undefined;
}): ThingCard | null {
  return thing.kind === 'connection' ? connectionCard(thing) : null;
}

/** The card above a request for the person's OK: Dusty showing his notebook, whatever the request is about. */
export const ASKING_CARD: ThingCard = { card: 'asking', mark: null };
