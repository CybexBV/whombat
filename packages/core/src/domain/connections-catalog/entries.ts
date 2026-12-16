import { entry as adguardEntry } from './adguard.js';
import { entry as aiGatewayEntry } from './ai_gateway.js';
import { entry as airtableEntry } from './airtable.js';
import { entry as cloudflareEntry } from './cloudflare.js';
import { entry as customApiEntry } from './custom_api.js';
import { entry as customMcpEntry } from './custom_mcp.js';
import { entry as deviceEntry } from './device.js';
import { entry as dropboxEntry } from './dropbox.js';
import { entry as esphomeEntry } from './esphome.js';
import { entry as feedbackEntry } from './feedback.js';
import { entry as findmyEntry } from './findmy.js';
import { entry as forgejoEntry } from './forgejo.js';
import { entry as freshdeskEntry } from './freshdesk.js';
import { entry as freshserviceEntry } from './freshservice.js';
import { entry as frigateEntry } from './frigate.js';
import { entry as fuseboxEntry } from './fusebox.js';
import { entry as githubEntry } from './github.js';
import { entry as githubActionsEntry } from './github_actions.js';
import { entry as gitlabEntry } from './gitlab.js';
import { entry as googleEntry } from './google.js';
import { entry as grafanaEntry } from './grafana.js';
import { entry as hetznerEntry } from './hetzner.js';
import { entry as homeassistantEntry } from './homeassistant.js';
import { entry as hubspotEntry } from './hubspot.js';
import { entry as imapEntry } from './imap.js';
import { entry as immichEntry } from './immich.js';
import { entry as jellyfinEntry } from './jellyfin.js';
import { entry as linkGatewayEntry } from './link_gateway.js';
import { entry as microsoftEntry } from './microsoft.js';
import { entry as mollieEntry } from './mollie.js';
import { entry as moneybirdEntry } from './moneybird.js';
import { entry as nextcloudEntry } from './nextcloud.js';
import { entry as nginxProxyManagerEntry } from './nginx_proxy_manager.js';
import { entry as notionEntry } from './notion.js';
import { entry as nzbhydraEntry } from './nzbhydra.js';
import { entry as onepasswordEntry } from './onepassword.js';
import { entry as opnsenseEntry } from './opnsense.js';
import { entry as overseerrEntry } from './overseerr.js';
import { entry as paperlessEntry } from './paperless.js';
import { entry as picnicEntry } from './picnic.js';
import { entry as piholeEntry } from './pihole.js';
import { entry as pipedriveEntry } from './pipedrive.js';
import { entry as plausibleEntry } from './plausible.js';
import { entry as plexEntry } from './plex.js';
import { entry as portainerEntry } from './portainer.js';
import { entry as proxmoxEntry } from './proxmox.js';
import { entry as proxmoxBackupEntry } from './proxmox_backup.js';
import { entry as ps5Entry } from './ps5.js';
import { entry as pterodactylEntry } from './pterodactyl.js';
import { entry as qbittorrentEntry } from './qbittorrent.js';
import { entry as qnapEntry } from './qnap.js';
import { entry as radarrEntry } from './radarr.js';
import { entry as sabnzbdEntry } from './sabnzbd.js';
import { entry as sonarrEntry } from './sonarr.js';
import { entry as synologyEntry } from './synology.js';
import { entry as t3codeEntry } from './t3code.js';
import { entry as tailscaleEntry } from './tailscale.js';
import { entry as todoistEntry } from './todoist.js';
import { entry as trackerEntry } from './tracker.js';
import { entry as truenasEntry } from './truenas.js';
import { entry as unifiAccessEntry } from './unifi_access.js';
import { entry as unifiNetworkEntry } from './unifi_network.js';
import { entry as unifiProtectEntry } from './unifi_protect.js';
import { entry as unraidEntry } from './unraid.js';
import { entry as uptimeEntry } from './uptime.js';
import { entry as victronEntry } from './victron.js';
import { entry as victronEvcsEntry } from './victron_evcs.js';
import { entry as whombatServersEntry } from './whombat_servers.js';

/** Raw catalog entries in overview order (builtins first, then by category in the list's order). */
export const ENTRIES = [
  githubEntry,
  googleEntry,
  microsoftEntry,
  imapEntry,
  feedbackEntry,
  whombatServersEntry,
  deviceEntry,
  homeassistantEntry,
  esphomeEntry,
  victronEntry,
  victronEvcsEntry,
  linkGatewayEntry,
  ps5Entry,
  findmyEntry,
  picnicEntry,
  notionEntry,
  todoistEntry,
  airtableEntry,
  onepasswordEntry,
  nextcloudEntry,
  dropboxEntry,
  moneybirdEntry,
  paperlessEntry,
  immichEntry,
  plexEntry,
  jellyfinEntry,
  overseerrEntry,
  sabnzbdEntry,
  qbittorrentEntry,
  nzbhydraEntry,
  sonarrEntry,
  radarrEntry,
  proxmoxEntry,
  proxmoxBackupEntry,
  hetznerEntry,
  unifiNetworkEntry,
  unifiProtectEntry,
  frigateEntry,
  unifiAccessEntry,
  adguardEntry,
  piholeEntry,
  opnsenseEntry,
  nginxProxyManagerEntry,
  uptimeEntry,
  tailscaleEntry,
  cloudflareEntry,
  portainerEntry,
  unraidEntry,
  truenasEntry,
  synologyEntry,
  qnapEntry,
  grafanaEntry,
  pterodactylEntry,
  mollieEntry,
  hubspotEntry,
  pipedriveEntry,
  freshdeskEntry,
  freshserviceEntry,
  plausibleEntry,
  gitlabEntry,
  forgejoEntry,
  githubActionsEntry,
  t3codeEntry,
  trackerEntry,
  fuseboxEntry,
  aiGatewayEntry,
  customMcpEntry,
  customApiEntry,
];
