/**
 * The connections Whombat doesn't compare with known security problems (docs/decisions/security-watch.md), so the
 * Security page can name them: a service its maker runs has nothing for the person to update, and some software says
 * no version Whombat can compare. Pure.
 */
import type { CatalogId } from '@whombat/core';
import { hostedElsewhere } from '../connections/hosted';

/**
 * `compared`: known software (`software.ts`); `makers`: a cloud service its maker keeps up to date; `skipped`: Whombat
 * has no version or no records for it; `own`: a part of Whombat itself, with nothing to compare.
 */
type Compared = 'compared' | 'makers' | 'skipped' | 'own';

/** Every kind in the catalog, so a new one can't be left off the page by accident. */
export const COMPARED: Readonly<Record<CatalogId, Compared>> = {
  github: 'makers',
  google: 'makers',
  microsoft: 'makers',
  imap: 'skipped',
  feedback: 'own',
  whombat_servers: 'own',
  device: 'own',
  homeassistant: 'compared',
  esphome: 'compared',
  victron: 'skipped',
  victron_evcs: 'skipped',
  link_gateway: 'own',
  ps5: 'skipped',
  findmy: 'own',
  picnic: 'makers',
  notion: 'makers',
  todoist: 'makers',
  airtable: 'makers',
  onepassword: 'makers',
  nextcloud: 'compared',
  dropbox: 'makers',
  moneybird: 'makers',
  paperless: 'compared',
  immich: 'compared',
  plex: 'compared',
  jellyfin: 'compared',
  overseerr: 'compared',
  sabnzbd: 'compared',
  qbittorrent: 'compared',
  nzbhydra: 'compared',
  sonarr: 'compared',
  radarr: 'compared',
  proxmox: 'compared',
  proxmox_backup: 'compared',
  hetzner: 'makers',
  unifi_network: 'compared',
  unifi_protect: 'compared',
  frigate: 'compared',
  unifi_access: 'compared',
  adguard: 'compared',
  pihole: 'compared',
  opnsense: 'compared',
  nginx_proxy_manager: 'compared',
  uptime: 'own',
  tailscale: 'makers',
  cloudflare: 'makers',
  portainer: 'compared',
  unraid: 'skipped',
  truenas: 'compared',
  synology: 'compared',
  qnap: 'compared',
  grafana: 'compared',
  pterodactyl: 'skipped',
  mollie: 'makers',
  hubspot: 'makers',
  pipedrive: 'makers',
  freshdesk: 'makers',
  freshservice: 'makers',
  plausible: 'skipped',
  gitlab: 'compared',
  forgejo: 'compared',
  github_actions: 'makers',
  t3code: 'skipped',
  tracker: 'skipped',
  fusebox: 'skipped',
  ai_gateway: 'skipped',
  custom_mcp: 'skipped',
  custom_api: 'skipped',
};

/** How a connection of this kind at this address is covered. */
export function comparedHow(catalogId: string, baseUrl: string): Compared {
  if (hostedElsewhere(baseUrl)) return 'makers';
  return COMPARED[catalogId as CatalogId] ?? 'skipped';
}
