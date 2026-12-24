/**
 * The software Whombat can compare with CVE records (docs/decisions/security-watch.md): how each maker names it in the
 * records, and how Whombat knows it runs — a connection's kind, a container's image, or a package the maker ships
 * itself. The names come from the public list of CVE records of 2024 to 2026, not from guesses. What a distribution
 * packages isn't here: its fixes keep the old version number, so distribution advisories say what is fixed
 * (`match.ts`). Proxmox's packages match by the package's name (`packageKey`), UniFi's devices by their exact model
 * (`firmware.ts`). Pure.
 */

import type { HostServerPlatform } from '@whombat/core';
import { firmwareKeysOf, firmwareName } from './firmware';

export interface Software {
  /** Kept in findings: never change one. */
  key: string;
  name: string;
  /** The makers' names in records, and the products', as `plain` writes them. */
  vendors: readonly string[];
  products: readonly string[];
  /** The record must also say this somewhere in its title or text. */
  says?: RegExp;
  /** The connections' kinds that are this software. */
  catalog?: readonly string[];
  /** The images that are this software, by the end of their repository's path. */
  images?: readonly string[];
  /** The packages its maker ships itself, and who must have made one that Debian ships too. */
  packages?: readonly string[];
  packager?: RegExp;
  /** A server's own system, by the hosts service's platform. */
  platform?: HostServerPlatform;
  /** Which product it is when a connection's kind covers more than one, as the connection says it. */
  product?: string;
  /** Only versions written like this are this product (QNAP has two systems under one kind). */
  version?: RegExp;
}

/**
 * Raised when an entry is added or changed, so a Whombat refreshes its CVE history: what matched nothing
 * then wasn't kept.
 */
export const SOFTWARE_REVISION = 2;

export const SOFTWARE: readonly Software[] = [
  // What people connect.
  {
    key: 'proxmox-ve',
    name: 'Proxmox VE',
    vendors: ['proxmox', 'proxmox server solutions gmbh'],
    products: ['proxmox ve', 'proxmox virtual environment', 'proxmox virtual environment ve', 'pve'],
    catalog: ['proxmox'],
    platform: 'proxmox',
  },
  {
    key: 'proxmox-backup',
    name: 'Proxmox Backup Server',
    vendors: ['proxmox', 'proxmox server solutions gmbh'],
    products: ['proxmox backup server', 'pbs'],
    catalog: ['proxmox_backup'],
  },
  {
    key: 'homeassistant',
    name: 'Home Assistant',
    vendors: ['home assistant'],
    products: ['core', 'home assistant core', 'home assistant'],
    catalog: ['homeassistant'],
    images: ['home-assistant/home-assistant', 'homeassistant/home-assistant', 'linuxserver/homeassistant'],
  },
  {
    key: 'immich',
    name: 'Immich',
    vendors: ['immich app', 'immich'],
    products: ['immich', 'immich server'],
    catalog: ['immich'],
    images: ['immich-app/immich-server', 'immich-server'],
  },
  {
    key: 'nextcloud',
    name: 'Nextcloud',
    vendors: ['nextcloud'],
    products: ['server', 'nextcloud server'],
    catalog: ['nextcloud'],
    images: ['library/nextcloud', 'nextcloud', 'linuxserver/nextcloud'],
  },
  {
    // Its older records name every app of Nextcloud's by one product: only those about the server itself count.
    key: 'nextcloud',
    name: 'Nextcloud',
    vendors: ['nextcloud'],
    products: ['security advisories'],
    says: /nextcloud (enterprise )?server/i,
  },
  {
    key: 'plex',
    name: 'Plex Media Server',
    vendors: ['plex'],
    products: ['media server', 'plex media server'],
    catalog: ['plex'],
    images: ['plexinc/pms-docker', 'linuxserver/plex'],
    packages: ['plexmediaserver'],
  },
  {
    key: 'jellyfin',
    name: 'Jellyfin',
    vendors: ['jellyfin'],
    products: ['jellyfin', 'jellyfin server'],
    catalog: ['jellyfin'],
    images: ['jellyfin/jellyfin', 'linuxserver/jellyfin'],
    packages: ['jellyfin-server'],
  },
  {
    key: 'grafana',
    name: 'Grafana',
    vendors: ['grafana', 'grafana labs'],
    products: [
      'grafana',
      'grafana oss',
      'grafana grafana',
      'grafana enterprise',
      'grafana grafana enterprise',
    ],
    catalog: ['grafana'],
    images: ['grafana/grafana', 'grafana/grafana-oss', 'grafana/grafana-enterprise'],
    packages: ['grafana', 'grafana-enterprise'],
  },
  {
    key: 'portainer',
    name: 'Portainer',
    vendors: ['portainer', 'portainer io'],
    products: ['portainer', 'portainer ce', 'portainer ee'],
    catalog: ['portainer'],
    images: ['portainer/portainer-ce', 'portainer/portainer-ee', 'portainer/portainer'],
  },
  {
    key: 'opnsense',
    name: 'OPNsense',
    vendors: ['opnsense'],
    products: ['core', 'opnsense'],
    catalog: ['opnsense'],
  },
  {
    key: 'unifi-network',
    name: 'UniFi Network',
    vendors: ['ubiquiti inc', 'ubiquiti'],
    products: ['unifi network application', 'unifi network server', 'unifi network'],
    catalog: ['unifi_network'],
    images: ['linuxserver/unifi-network-application', 'jacobalberty/unifi'],
  },
  {
    key: 'unifi-protect',
    name: 'UniFi Protect',
    vendors: ['ubiquiti inc', 'ubiquiti'],
    products: ['unifi protect application', 'unifi protect'],
    catalog: ['unifi_protect'],
  },
  {
    key: 'unifi-access',
    name: 'UniFi Access',
    vendors: ['ubiquiti inc', 'ubiquiti'],
    products: ['unifi access application', 'unifi access'],
    catalog: ['unifi_access'],
  },
  {
    key: 'synology-dsm',
    name: 'Synology DSM',
    vendors: ['synology'],
    products: ['diskstation manager dsm', 'diskstation manager', 'dsm'],
    catalog: ['synology'],
  },
  {
    key: 'qnap-qts',
    name: 'QNAP QTS',
    vendors: ['qnap systems inc', 'qnap'],
    products: ['qts'],
    catalog: ['qnap'],
    version: /^(?!\s*(?:quts|h\d))/i,
  },
  {
    key: 'qnap-quts',
    name: 'QNAP QuTS hero',
    vendors: ['qnap systems inc', 'qnap'],
    products: ['quts hero'],
    catalog: ['qnap'],
    version: /^\s*(?:quts|h\d)/i,
  },
  {
    key: 'truenas',
    name: 'TrueNAS',
    vendors: ['ixsystems', 'truenas'],
    products: ['truenas scale', 'truenas', 'truenas community edition'],
    catalog: ['truenas'],
  },
  {
    key: 'unraid',
    name: 'Unraid',
    vendors: ['unraid', 'lime technology', 'lime technology inc'],
    products: ['unraid', 'unraid os'],
    platform: 'unraid',
  },
  {
    key: 'adguard',
    name: 'AdGuard Home',
    vendors: ['adguardteam', 'adguard'],
    products: ['adguardhome', 'adguard home'],
    catalog: ['adguard'],
    images: ['adguard/adguardhome'],
  },
  {
    key: 'pihole',
    name: 'Pi-hole',
    vendors: ['pi hole'],
    products: ['pi hole'],
    catalog: ['pihole'],
  },
  {
    key: 'paperless',
    name: 'Paperless-ngx',
    vendors: ['paperless ngx'],
    products: ['paperless ngx'],
    catalog: ['paperless'],
    images: ['paperless-ngx/paperless-ngx', 'paperlessngx/paperless-ngx'],
  },
  {
    key: 'nginx-proxy-manager',
    name: 'Nginx Proxy Manager',
    vendors: ['nginxproxymanager', 'jc21'],
    products: ['nginx proxy manager'],
    catalog: ['nginx_proxy_manager'],
    images: ['jc21/nginx-proxy-manager'],
  },
  {
    key: 'frigate',
    name: 'Frigate',
    vendors: ['blakeblackshear', 'frigate'],
    products: ['frigate'],
    catalog: ['frigate'],
    images: ['blakeblackshear/frigate'],
  },
  {
    key: 'esphome',
    name: 'ESPHome',
    vendors: ['esphome'],
    products: ['esphome', 'esphome device builder'],
    catalog: ['esphome'],
    images: ['esphome/esphome'],
  },
  {
    key: 'sonarr',
    name: 'Sonarr',
    vendors: ['sonarr'],
    products: ['sonarr'],
    catalog: ['sonarr'],
    images: ['linuxserver/sonarr', 'hotio/sonarr'],
  },
  {
    key: 'radarr',
    name: 'Radarr',
    vendors: ['radarr'],
    products: ['radarr'],
    catalog: ['radarr'],
    images: ['linuxserver/radarr', 'hotio/radarr'],
  },
  {
    key: 'sabnzbd',
    name: 'SABnzbd',
    vendors: ['sabnzbd'],
    products: ['sabnzbd'],
    catalog: ['sabnzbd'],
    images: ['linuxserver/sabnzbd', 'hotio/sabnzbd'],
  },
  {
    key: 'qbittorrent',
    name: 'qBittorrent',
    vendors: ['qbittorrent'],
    products: ['qbittorrent'],
    catalog: ['qbittorrent'],
    images: ['linuxserver/qbittorrent', 'qbittorrentofficial/qbittorrent-nox'],
  },
  {
    key: 'nzbhydra',
    name: 'NZBHydra2',
    vendors: ['theotherp'],
    products: ['nzbhydra2'],
    catalog: ['nzbhydra'],
    images: ['linuxserver/nzbhydra2'],
  },
  {
    key: 'seerr',
    name: 'Seerr',
    vendors: ['seerr team', 'sct', 'fallenbagel'],
    products: ['seerr', 'overseerr', 'jellyseerr'],
    catalog: ['overseerr'],
    images: ['seerr-team/seerr', 'sctx/overseerr', 'fallenbagel/jellyseerr'],
  },
  {
    key: 'gitlab',
    name: 'GitLab',
    vendors: ['gitlab'],
    products: ['gitlab'],
    catalog: ['gitlab'],
    images: ['gitlab/gitlab-ce', 'gitlab/gitlab-ee'],
    packages: ['gitlab-ce', 'gitlab-ee'],
  },
  {
    key: 'forgejo',
    name: 'Forgejo',
    vendors: ['forgejo'],
    products: ['forgejo'],
    catalog: ['forgejo'],
    product: 'Forgejo',
    images: ['forgejo/forgejo'],
  },
  // What people run beside it.
  {
    key: 'gitea',
    name: 'Gitea',
    vendors: ['gitea'],
    products: ['gitea', 'gitea open source git server'],
    catalog: ['forgejo'],
    product: 'Gitea',
    images: ['gitea/gitea'],
  },
  {
    key: 'docker',
    name: 'Docker',
    vendors: ['docker', 'moby'],
    products: ['docker engine', 'moby'],
    packages: ['docker-ce'],
  },
  {
    key: 'containerd',
    name: 'containerd',
    vendors: ['containerd'],
    products: ['containerd'],
    packages: ['containerd.io'],
  },
  {
    key: 'incus',
    name: 'Incus',
    vendors: ['lxc'],
    products: ['incus'],
    packages: ['incus', 'incus-base'],
    packager: /zabbly|stgraber/i,
  },
  {
    key: 'tailscale',
    name: 'Tailscale',
    vendors: ['tailscale'],
    products: ['tailscale'],
    images: ['tailscale/tailscale'],
    packages: ['tailscale'],
    packager: /tailscale/i,
  },
  {
    key: 'cloudflared',
    name: 'cloudflared',
    vendors: ['cloudflare'],
    products: ['cloudflared'],
    images: ['cloudflare/cloudflared'],
    packages: ['cloudflared'],
  },
  {
    key: 'traefik',
    name: 'Traefik',
    vendors: ['traefik'],
    products: ['traefik'],
    images: ['library/traefik', 'traefik'],
  },
  {
    key: 'caddy',
    name: 'Caddy',
    vendors: ['caddyserver', 'caddy'],
    products: ['caddy'],
    images: ['library/caddy', 'caddy'],
    packages: ['caddy'],
    packager: /caddyserver/i,
  },
  {
    key: 'nginx',
    name: 'nginx',
    vendors: ['f5', 'nginx'],
    products: ['nginx open source', 'nginx'],
    images: ['library/nginx', 'nginx', 'nginxinc/nginx-unprivileged'],
    packages: ['nginx'],
    packager: /nginx\.(com|org)/i,
  },
  {
    key: 'nodejs',
    name: 'Node.js',
    vendors: ['nodejs'],
    products: ['node', 'node js'],
    images: ['library/node', 'node'],
    packages: ['nodejs'],
    packager: /nodesource/i,
  },
  {
    key: 'postgresql',
    name: 'PostgreSQL',
    vendors: ['n a', 'postgresql', 'postgresql global development group'],
    products: ['postgresql'],
    images: ['library/postgres', 'postgres'],
  },
  {
    key: 'mariadb',
    name: 'MariaDB',
    vendors: ['mariadb', 'mariadb foundation'],
    products: ['server', 'mariadb', 'mariadb server'],
    images: ['library/mariadb', 'mariadb', 'linuxserver/mariadb'],
  },
  {
    key: 'redis',
    name: 'Redis',
    vendors: ['redis'],
    products: ['redis'],
    images: ['library/redis', 'redis'],
  },
  {
    key: 'valkey',
    name: 'Valkey',
    vendors: ['valkey', 'valkey io'],
    products: ['valkey'],
    images: ['valkey/valkey'],
  },
  {
    key: 'vaultwarden',
    name: 'Vaultwarden',
    vendors: ['dani garcia', 'vaultwarden'],
    products: ['vaultwarden'],
    images: ['vaultwarden/server'],
  },
  {
    key: 'authentik',
    name: 'authentik',
    vendors: ['goauthentik', 'authentik', 'authentik security'],
    products: ['authentik'],
    images: ['goauthentik/server'],
  },
  {
    key: 'authelia',
    name: 'Authelia',
    vendors: ['authelia'],
    products: ['authelia'],
    images: ['authelia/authelia'],
  },
  {
    key: 'n8n',
    name: 'n8n',
    vendors: ['n8n io', 'n8n'],
    products: ['n8n'],
    images: ['n8nio/n8n', 'n8n-io/n8n'],
  },
  {
    key: 'open-webui',
    name: 'Open WebUI',
    vendors: ['open webui'],
    products: ['open webui', 'open webui open webui'],
    images: ['open-webui/open-webui'],
  },
  {
    key: 'ollama',
    name: 'Ollama',
    vendors: ['ollama', 'n a'],
    products: ['ollama', 'ollama ollama'],
    images: ['ollama/ollama'],
  },
  {
    key: 'uptime-kuma',
    name: 'Uptime Kuma',
    vendors: ['louislam'],
    products: ['uptime kuma'],
    images: ['louislam/uptime-kuma'],
  },
  {
    key: 'homarr',
    name: 'Homarr',
    vendors: ['homarr labs', 'ajnart'],
    products: ['homarr'],
    images: ['homarr-labs/homarr', 'ajnart/homarr'],
  },
  {
    key: 'mealie',
    name: 'Mealie',
    vendors: ['mealie recipes'],
    products: ['mealie'],
    images: ['mealie-recipes/mealie'],
  },
  {
    key: 'bookstack',
    name: 'BookStack',
    vendors: ['bookstackapp', 'bookstack', 'n a'],
    products: ['bookstack'],
    images: ['linuxserver/bookstack'],
  },
  {
    key: 'prometheus',
    name: 'Prometheus',
    vendors: ['prometheus'],
    products: ['prometheus'],
    images: ['prom/prometheus'],
  },
  {
    key: 'mosquitto',
    name: 'Mosquitto',
    vendors: ['eclipse foundation', 'eclipse'],
    products: ['eclipse mosquitto', 'mosquitto'],
    images: ['library/eclipse-mosquitto', 'eclipse-mosquitto'],
  },
  {
    key: 'zigbee2mqtt',
    name: 'Zigbee2MQTT',
    vendors: ['koenkk'],
    products: ['zigbee2mqtt'],
    images: ['koenkk/zigbee2mqtt', 'zigbee2mqtt/zigbee2mqtt'],
  },
  {
    key: 'syncthing',
    name: 'Syncthing',
    vendors: ['syncthing'],
    products: ['syncthing'],
    images: ['syncthing/syncthing', 'linuxserver/syncthing'],
    packages: ['syncthing'],
    packager: /syncthing/i,
  },
  {
    key: 'duplicati',
    name: 'Duplicati',
    vendors: ['duplicati'],
    products: ['duplicati'],
    images: ['duplicati/duplicati', 'linuxserver/duplicati'],
  },
];

/** A maker's or product's name in one spelling: “Ubiquiti Inc.” → “ubiquiti inc”, “n/a” → “n a”. */
export function plain(text: string | undefined): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const byName = new Map<string, Software[]>();
for (const s of SOFTWARE)
  for (const v of s.vendors)
    for (const p of s.products) {
      const k = `${v}|${p}`;
      byName.set(k, [...(byName.get(k) ?? []), s]);
    }

/** The key of a Proxmox package's findings. */
export const packageKey = (name: string) => `proxmox:${name}`;

/** The name of the package behind a Proxmox record: its `pkg:deb/proxmox/…`, else a product written as one. */
function proxmoxPackage(vendor: string, product: string, purl: string | undefined): string | null {
  const m = /^pkg:deb\/proxmox\/([a-z0-9][a-z0-9+.-]*)/i.exec(purl ?? '');
  if (m) return (m[1] as string).toLowerCase();
  if (!/^proxmox\b/i.test(vendor.trim())) return null;
  // “libpve-common-perl (Proxmox VE 8)”.
  const name = product.trim().replace(/\s*\(.*\)$/, '');
  return /^[a-z0-9][a-z0-9+.]*-[a-z0-9+.-]+$|^[a-z][a-z0-9]{4,}$/.test(name) ? name : null;
}

/** The keys a record's `affected` entry is about: known software, a device's firmware, or one of Proxmox's packages. */
export function keysOf(
  entry: { vendor?: string; product?: string; packageURL?: string },
  says: string,
): string[] {
  const known = (byName.get(`${plain(entry.vendor)}|${plain(entry.product)}`) ?? []).filter(
    (s) => !s.says || s.says.test(says),
  );
  if (known.length) return [...new Set(known.map((s) => s.key))];
  const devices = firmwareKeysOf(entry);
  if (devices.length) return devices;
  const pkg = proxmoxPackage(entry.vendor ?? '', entry.product ?? '', entry.packageURL);
  return pkg ? [packageKey(pkg)] : [];
}

const byKey = new Map<string, Software>();
for (const s of SOFTWARE) if (!byKey.has(s.key)) byKey.set(s.key, s);

/** The software of a key as people name it; a Proxmox package is its own name. */
export function softwareName(key: string): string {
  return byKey.get(key)?.name ?? firmwareName(key) ?? key.replace(/^[a-z]+:/, '');
}

/** What a connection of this kind runs, by the version and the product it says. */
export function softwareOfKind(catalogId: string, version: string, product?: string): Software | null {
  return (
    SOFTWARE.find(
      (s) =>
        s.catalog?.includes(catalogId) &&
        (!s.version || s.version.test(version)) &&
        (!s.product || !product || s.product === product),
    ) ?? null
  );
}

/** A server's own system as software (Proxmox VE, Unraid), or null. */
export function softwareOfPlatform(platform: HostServerPlatform): Software | null {
  return SOFTWARE.find((s) => s.platform === platform) ?? null;
}

/** An image's repository and tag: `ghcr.io/immich-app/immich-server:v2.5.0@sha256:…`. */
export function imageParts(image: string): { repo: string; tag: string | null } {
  const bare = image.trim().replace(/@.*$/, '');
  const slash = bare.lastIndexOf('/');
  const colon = bare.indexOf(':', slash + 1);
  const path = colon < 0 ? bare : bare.slice(0, colon);
  // The registry's host isn't part of what it is.
  const repo = path.replace(/^(?:localhost|[^/]*[.:][^/]*)\//, '').toLowerCase();
  return { repo, tag: colon < 0 ? null : bare.slice(colon + 1) };
}

/** What an image is, by its repository; a private copy under another name is unknown. */
export function softwareOfImage(image: string): Software | null {
  const { repo } = imageParts(image);
  return SOFTWARE.find((s) => s.images?.some((i) => i === repo)) ?? null;
}

/** What a package is when its maker ships it itself, not the distribution. */
export function softwareOfPackage(name: string, vendor: string | undefined): Software | null {
  return (
    SOFTWARE.find((s) => s.packages?.includes(name) && (!s.packager || s.packager.test(vendor ?? ''))) ?? null
  );
}
