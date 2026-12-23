/**
 * What runs here, read for the comparison (docs/decisions/security-watch.md): every online server's system, containers
 * and installed packages from the hosts service, and every connected service that says its version (what its health
 * pass keeps, `changes/connections.ts`). Read-only. A server that can't be read keeps what was known of it.
 */
import { isTemporaryServer, thingHref, thingId } from '@whombat/core';
import type { ServiceState } from '../changes/diff';
import { readBaseline } from '../changes/store';
import { visibleConnections } from '../connections/store';
import type { SecurityPlaceRow } from '../db/schema/index';
import type { ConnectionGlance } from '../home/types';
import { HOSTS_API, HostsError, seg } from '../hosts/client';
import { arr, guestsOfDetail, obj, toHostServerDetail } from '../hosts/map';
import { hostsFor, WHOMBAT_ACTOR } from '../hosts/service';
import type { Services } from '../services';
import { debianRelease, type InstalledPackage, type Inventory, type ServerInventory } from './match';
import { softwareOfKind } from './software';

/** The most servers one pass reads. */
const SERVERS_MAX = 60;
/** The service's source of a connection's kept version (`changes/connections.ts`). */
const SERVICE_SOURCE = 'service';

export interface InventoryRead extends Inventory {
  places: SecurityPlaceRow[];
  /** Things that couldn't be read, or only in part: what was known of them stays. */
  unread: string[];
}

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined;

/** `inspect/packages` as the helper lists it. */
export function packagesOf(raw: unknown): InstalledPackage[] {
  return arr(obj(raw).items).flatMap((item) => {
    const p = obj(item);
    const name = text(p.name);
    const version = text(p.version);
    if (!name || !version) return [];
    const source = text(p.source);
    const sourceVersion = text(p.source_version);
    const vendor = text(p.vendor);
    return [
      {
        name,
        version,
        ...(source ? { source } : {}),
        ...(sourceVersion ? { sourceVersion } : {}),
        ...(vendor ? { vendor } : {}),
      },
    ];
  });
}

/** `inspect/updates`: the waiting updates its package manager calls security updates. */
export function waitingOf(raw: unknown): { name: string; to: string }[] {
  return arr(obj(raw).items).flatMap((item) => {
    const u = obj(item);
    const name = text(u.name ?? u.Name);
    const security = u.security ?? u.Security;
    return name && security === true ? [{ name, to: text(u.new ?? u.New) ?? '' }] : [];
  });
}

/** Why a server's packages couldn't be listed, from the hosts service's answer. */
function whyNot(err: unknown): 'off' | 'helper' | 'containers' | null {
  if (!(err instanceof HostsError)) return null;
  if (['diagnose_disabled', 'remote_control_disabled', 'console_disabled'].includes(err.code)) return 'off';
  // A helper from before the list doesn't know the question; one that knows it has no package manager to ask.
  if (err.code === 'unknown_view' || /unknown inspect kind/i.test(err.detail ?? '')) return 'helper';
  if (err.status === 501) return 'containers';
  return null;
}

type ServerRead = { server: ServerInventory | null; place: SecurityPlaceRow; whole: boolean };

async function readServer(services: Services, id: string, now: Date): Promise<ServerRead> {
  const hosts = hostsFor(services);
  const thing = thingId('server', id);
  // What is installed is an operator's to read, as every view the hub asks a server's helper for.
  const at = (path: string) =>
    hosts.call<unknown>({
      path: `${HOSTS_API}/servers/${seg(id)}${path}`,
      actor: { ...WHOMBAT_ACTOR, role: 'operator' },
    });
  let detail: ReturnType<typeof toHostServerDetail>;
  try {
    detail = toHostServerDetail(await at(''), [], null, now);
  } catch (err) {
    services.log.debug({ err: String(err), serverId: id }, 'security: a server was not read');
    return { server: null, place: { thing, name: id, state: 'unread', why: 'offline' }, whole: false };
  }
  const name = (detail.server.name ?? id).slice(0, 120);
  const family = detail.server.osFamily;
  const place = (state: SecurityPlaceRow['state'], why: string, count?: number): SecurityPlaceRow => ({
    thing,
    name,
    state,
    why,
    ...(count === undefined ? {} : { count }),
  });
  if (family === 'macos') return { server: null, place: place('unsupported', 'mac'), whole: true };
  if (family === 'windows') return { server: null, place: place('unsupported', 'windows'), whole: true };
  const server: ServerInventory = {
    id,
    name,
    platform: detail.server.platform,
    osName: detail.server.os?.name ?? '',
    osVersion: detail.server.os?.version ?? '',
    containers: guestsOfDetail(detail)
      .filter((g) => g.platform === 'docker' && g.labels?.['whombat.service'] !== '1')
      .map((g) => ({
        id: g.id,
        name: g.name,
        image: g.image,
        version: g.app?.version ?? null,
        canUpdate: !!g.app && g.app.blocked === null,
      })),
    packages: null,
    waiting: null,
  };
  let why: ReturnType<typeof whyNot> | 'failed' = null;
  try {
    server.packages = packagesOf(await at('/inspect/packages'));
  } catch (err) {
    why = whyNot(err) ?? 'failed';
    if (why === 'failed')
      services.log.warn(
        { err: String(err).slice(0, 200), serverId: id },
        'security: what is installed on a server was not read',
      );
  }
  // A system without advisories Whombat can compare: what its own package manager calls a security update.
  if (!debianRelease(server) && why !== 'containers' && why !== 'off')
    server.waiting = await at('/inspect/updates').then(waitingOf, () => null);
  if (why === 'containers') return { server, place: place('partly', 'containers'), whole: true };
  if (why) return { server, place: place(why === 'failed' ? 'unread' : 'partly', why), whole: false };
  if (!debianRelease(server))
    return { server, place: place('partly', 'updates'), whole: server.waiting !== null };
  return { server, place: place('read', 'packages', server.packages?.length ?? 0), whole: true };
}

/** Everything Whombat can compare for a burrow now. */
export async function readInventory(services: Services, burrowId: string, now: Date): Promise<InventoryRead> {
  const out: InventoryRead = { servers: [], services: [], places: [], unread: [] };
  const hosts = hostsFor(services);
  if (hosts.present && (await hosts.serves(burrowId).catch(() => false))) {
    const fleet = arr((await hosts.fleetRaw()).servers)
      .map(obj)
      .filter((s) => typeof s.id === 'string' && !isTemporaryServer(String(s.id)))
      .slice(0, SERVERS_MAX);
    for (const s of fleet) {
      const id = String(s.id);
      const thing = thingId('server', id);
      if (s.status === 'offline' || s.status === 'pending') {
        out.unread.push(thing);
        if (s.status === 'offline')
          out.places.push({ thing, name: text(s.name) ?? id, state: 'unread', why: 'offline' });
        continue;
      }
      const read = await readServer(services, id, now);
      if (read.server) out.servers.push(read.server);
      if (!read.whole) out.unread.push(thing);
      out.places.push(read.place);
    }
  }
  for (const row of await visibleConnections(services.db, { burrowId })) {
    const thing = thingId('connection', row.id);
    const kept = await readBaseline<ServiceState>(services.db, burrowId, thing, SERVICE_SOURCE);
    const version = kept?.state.version;
    if (!version || !softwareOfKind(row.catalogId, version)) continue;
    const machine = (row.glance as ConnectionGlance | null)?.machine;
    out.services.push({
      id: row.id,
      name: row.label.slice(0, 120),
      catalogId: row.catalogId,
      version,
      serverId: machine?.serverId ?? null,
    });
  }
  return out;
}

/** Where a thing's page is. */
export function hrefOf(thing: string): string | undefined {
  const m = /^(server|connection):(.+)$/.exec(thing);
  return m ? thingHref(m[1] as 'server' | 'connection', m[2] as string) : undefined;
}
