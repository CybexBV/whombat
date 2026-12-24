/**
 * What runs here, read for the comparison (docs/decisions/security-watch.md): every online server's system, containers
 * and installed packages from the hosts service, and every connected service that says its version (what its health
 * pass keeps, `changes/connections.ts`). Read-only. A server that can't be read keeps what was known of it.
 */
import { catalogEntry, HostContainerPackages, isTemporaryServer, thingHref, thingId } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { ServiceState } from '../changes/diff';
import { readBaseline } from '../changes/store';
import { visibleConnections } from '../connections/store';
import { connectionsOfAccount } from '../connectors/store';
import { githubConnections, type SecurityPlaceRow } from '../db/schema/index';
import { thePersonAccountId } from '../domain/the-person';
import type { ConnectionGlance } from '../home/types';
import { HOSTS_API, HostsError, seg } from '../hosts/client';
import { arr, guestsOfDetail, obj, toHostServerDetail } from '../hosts/map';
import { hostsFor, WHOMBAT_ACTOR } from '../hosts/service';
import type { Services } from '../services';
import { firmwareKey } from './firmware';
import {
  containerVersion,
  debianRelease,
  type InstalledContainer,
  type InstalledPackage,
  type Inventory,
  releaseOf,
  runsKernel,
  type ServerInventory,
  targetId,
} from './match';
import { comparedHow } from './skipped';
import { softwareOfImage, softwareOfKind } from './software';
import { looseVersion } from './versions';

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

/** Bounded across the whole fleet, sequential per agent. A skipped read remains unknown. */
type Budget = { calls: number; rows: number; until: number };
export function containerContents(c: InstalledContainer, raw: unknown): InstalledContainer['contents'] {
  const result = HostContainerPackages.safeParse(raw);
  if (!result.success) return;
  const data = result.data;
  if (data.truncated || data.guest !== c.id || data.image_id !== c.imageId) return;
  const release = releaseOf({ platform: 'standard', osName: data.os_id, osVersion: data.os_version });
  if (release) return { release, packages: packagesOf(data) };
}

/**
 * Asks an Unraid server to look for newer container images, as its Docker page's own button does. Unraid only knows of
 * one after someone asked it to look.
 */
export async function lookForNewImages(services: Services, serverId: string): Promise<void> {
  await hostsFor(services).call<unknown>({
    method: 'POST',
    path: `${HOSTS_API}/servers/${seg(serverId)}/unraid/containers/check`,
    body: {},
    actor: { ...WHOMBAT_ACTOR, role: 'operator' },
  });
}

/**
 * Whether an image follows its maker's newest version: no tag, or one that names no version (“latest”, “release”).
 * `immich-server:v3.3.3` doesn't: nothing newer comes for that tag, though the maker may have a newer version.
 */
export function followsNewest(image: string): boolean {
  if (image.includes('@')) return false;
  const tag = /:([^/:]+)$/.exec(image)?.[1] ?? 'latest';
  return !/\d/.test(tag);
}

/**
 * How a container is updated: as Docker Compose's app, else from its Unraid template, and only while the registry has a
 * newer image than the one it runs (not known counts as maybe). Without one it waits for its maker, unless it is set to
 * one version: then the person chooses a newer one where it was made.
 */
export function containerUpdate(
  g: {
    image: string;
    app?: { blocked: string | null } | null | undefined;
    template?: boolean | undefined;
    updateAvailable?: boolean | undefined;
  },
  unraid: boolean,
): Pick<InstalledContainer, 'canUpdate' | 'via' | 'waits'> {
  if (g.updateAvailable === false) return followsNewest(g.image) ? { waits: true } : { canUpdate: false };
  if (g.app && g.app.blocked === null) return { canUpdate: true };
  return unraid && g.template === true ? { canUpdate: true, via: 'unraid' } : { canUpdate: false };
}

async function readServer(services: Services, id: string, now: Date, budget: Budget): Promise<ServerRead> {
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
    kernel: detail.server.os?.kernel ?? '',
    containers: guestsOfDetail(detail)
      .filter((g) => g.platform === 'docker' && g.labels?.['whombat.service'] !== '1')
      .map((g) => ({
        id: g.id,
        name: g.name,
        image: g.image,
        imageId: g.imageId ?? '',
        running: g.state === 'running' || g.state === 'unhealthy',
        version: g.app?.version ?? null,
        ...containerUpdate(g, detail.server.platform === 'unraid'),
      })),
    packages: null,
    waiting: null,
  };
  let why: ReturnType<typeof whyNot> | 'failed' = null;
  try {
    const raw = await at('/inspect/packages');
    if (obj(raw).truncated || !Array.isArray(obj(raw).items)) why = 'failed';
    else server.packages = packagesOf(raw);
  } catch (err) {
    why = whyNot(err) ?? 'failed';
    if (why === 'failed')
      services.log.warn(
        { err: String(err).slice(0, 200), serverId: id },
        'security: what is installed on a server was not read',
      );
  }
  if (why !== 'off' && why !== 'helper') {
    for (const c of server.containers) {
      if (budget.calls <= 0 || budget.rows <= 0 || Date.now() > budget.until) break;
      if (!c.running || !c.imageId || !/^docker:[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(c.id)) continue;
      budget.calls--;
      try {
        const contents = containerContents(c, await at('/inspect/container-packages?guest=' + seg(c.id)));
        if (contents && contents.packages.length <= budget.rows) {
          budget.rows -= contents.packages.length;
          c.contents = contents;
        }
      } catch (err) {
        if (
          err instanceof HostsError &&
          ([401, 403].includes(err.status) || err.code === 'agent_offline' || err.code === 'timeout')
        )
          break;
      }
    }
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

/** The accounts the person signed in to Whombat with their maker: Google, Microsoft, a mail provider, GitHub. */
async function signedIn(services: Services, burrowId: string): Promise<string[]> {
  const [accountId, github] = await Promise.all([
    thePersonAccountId(services.db, burrowId),
    services.db
      .select({ id: githubConnections.burrowId })
      .from(githubConnections)
      .where(eq(githubConnections.burrowId, burrowId)),
  ]);
  const accounts = accountId ? await connectionsOfAccount(services, accountId) : [];
  return [...accounts.map((a) => a.provider), ...(github.length ? ['github'] : [])];
}

/** Everything Whombat can compare for a burrow now. */
export async function readInventory(services: Services, burrowId: string, now: Date): Promise<InventoryRead> {
  const budget = { calls: 160, rows: 100_000, until: Date.now() + 60_000 };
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
      const read = await readServer(services, id, now, budget);
      if (read.server) out.servers.push(read.server);
      if (!read.whole && !(read.server?.packages && releaseOf(read.server)))
        out.unread.push(read.server ? thing + '|host' : thing);
      out.places.push(read.place);
    }
  }
  // What isn't compared is named on the page: who keeps it up to date depends on who runs it.
  const left = { makers: new Set<string>(), skipped: new Set<string>() };
  for (const kind of await signedIn(services, burrowId)) {
    const how = comparedHow(kind, '');
    if (how === 'makers' || how === 'skipped') left[how].add(catalogEntry(kind)?.name ?? kind);
  }
  for (const row of await visibleConnections(services.db, { burrowId })) {
    const how = comparedHow(row.catalogId, row.baseUrl);
    const serverId = (row.glance as ConnectionGlance | null)?.machine?.serverId ?? null;
    if (how !== 'compared') {
      // An Unraid server with Whombat's helper is compared as a server.
      const asServer =
        row.catalogId === 'unraid' && out.servers.some((s) => s.id === serverId && s.platform === 'unraid');
      if (how !== 'own' && !asServer) left[how].add(row.label.slice(0, 120));
      continue;
    }
    const thing = thingId('connection', row.id);
    const kept = await readBaseline<ServiceState>(services.db, burrowId, thing, SERVICE_SOURCE);
    const version = kept?.state.version ?? '';
    const product = kept?.state.product;
    if (!softwareOfKind(row.catalogId, version, product)) continue;
    if (!looseVersion(version)) {
      out.unread.push(thing + '|version');
      out.places.push({ thing, name: row.label, state: 'partly', why: 'version' });
    }
    const devices = kept?.state.devices;
    if (row.catalogId === 'unifi_network') {
      const count = devices?.filter((d) => firmwareKey(d.model) && looseVersion(d.version)).length ?? 0;
      out.places.push({
        thing: 'firmware:' + row.id,
        name: row.label,
        state: 'partly',
        why: 'firmware',
        count,
        total: devices?.length ?? 0,
      });
      if (!devices) out.unread.push(thing + '|firmware');
      for (const d of devices ?? [])
        if (!firmwareKey(d.model) || !looseVersion(d.version))
          out.unread.push(targetId({ thing, device: d.id }));
    }
    out.services.push({
      id: row.id,
      name: row.label.slice(0, 120),
      catalogId: row.catalogId,
      ...(devices ? { devices } : {}),
      version,
      ...(product ? { product } : {}),
      serverId,
    });
  }
  const count = out.services.filter((c) => looseVersion(c.version)).length;
  if (count) out.places.push({ thing: 'connections', name: '', state: 'read', why: 'services', count });
  for (const why of ['makers', 'skipped'] as const)
    if (left[why].size)
      out.places.push({
        thing: `connections:${why}`,
        name: '',
        state: 'unsupported',
        why,
        names: [...left[why]].sort((a, b) => a.localeCompare(b)),
      });
  return out;
}

/** Never resolve a library finding from a tag alone, or a tag finding from a package list. */
export function coverage(
  inventory: InventoryRead,
  available: ReadonlySet<string>,
  stale: ReadonlySet<string>,
) {
  for (const s of inventory.servers) {
    const thing = 'server:' + s.id;
    const release = releaseOf(s);
    const place = inventory.places.find((p) => p.thing === thing);
    if (place && s.packages && release) {
      if (!available.has(release) || stale.has(release)) {
        place.state = 'partly';
        place.why = 'lists';
        if (!available.has(release)) inventory.unread.push(thing + '|packages');
      } else {
        place.state = 'read';
        place.why = 'packages';
        place.count = s.packages.length;
        if (
          s.platform === 'standard' &&
          /^(debian|ubuntu|rhel):/.test(release) &&
          !s.packages.some((p) => runsKernel(p, s.kernel ?? ''))
        ) {
          place.state = 'partly';
          place.why = 'kernel';
          inventory.unread.push(thing + '|kernel');
        }
      }
    }
    if (!s.containers.length) continue;
    let count = 0,
      tags = 0;
    for (const c of s.containers) {
      const id = targetId({ thing, container: c.id });
      if (!containerVersion(c) || !softwareOfImage(c.image)) {
        tags++;
        inventory.unread.push(id + '|tag');
      }
      if (!c.contents || !available.has(c.contents.release)) inventory.unread.push(id + '|libraries');
      else if (!stale.has(c.contents.release)) count++;
    }
    inventory.places.push({
      thing: 'docker:' + s.id,
      name: s.name,
      state: tags || count < s.containers.length ? 'partly' : 'read',
      why: 'images',
      count,
      total: s.containers.length,
      tags,
      stopped: s.containers.filter((c) => !c.running).length,
    });
  }
}

/** Where a thing's page is. */
export function hrefOf(thing: string): string | undefined {
  const m = /^(server|connection):(.+)$/.exec(thing);
  return m ? thingHref(m[1] as 'server' | 'connection', m[2] as string) : undefined;
}
