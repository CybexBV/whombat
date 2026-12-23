/** Connections, discoveries and families stay separate even when every row has the same brand. */
import {
  type ConnectorConnection,
  type DiscoveredDevice,
  type DiscoveryFit,
  HUE_FAMILY,
  HueBridgeId,
  roleMay,
} from '@whombat/home-api/v2';
import { connectionFamilyOf } from './connectionsSetup';
import { addressTargetOf, connectorAddressWords } from './connectorAddress';
import { type ConnectorDirectoryAction, directoryActions } from './connectorDirectoryActions';
import type { ConnectorDirectoryData, ConnectorDirectoryPending } from './connectorDirectoryRead';
import {
  type ConnectorDirectoryCategory,
  type ConnectorDirectoryEvidence,
  connectorDirectoryWords,
  type DirectoryEntry,
  directoryCategories,
  directoryDetails,
  directoryEntry,
  directoryMatch,
  directoryMatches,
  directoryNames,
} from './connectorDirectorySearch';
import { connectorFit, likelyKind } from './connectorFit';
import { type ConnectorStart, connectorStart } from './connectorStart';
import { groupDiscoveredForTeaching, homeBrandLabel } from './discovery';

export interface ConnectorDirectoryFound {
  item: DiscoveredDevice;
  /** The connector that reads it. Null: none does, or this box doesn't have it yet. */
  family: string | null;
  /** How sure that is. `maybe` is only the same maker: ask, and never say it is one. Null: no connector reads it. */
  fit: DiscoveryFit | null;
  action: ConnectorDirectoryAction | null;
  note: string | null;
}

export type ConnectorDirectoryConnection = ConnectorConnection & {
  status: string;
  attention: boolean;
  /** Its address can be changed from its device's page. */
  movable: boolean;
  action: ConnectorDirectoryAction | null;
};
export type ConnectorDirectorySetup = ConnectorDirectoryPending & {
  action: Extract<ConnectorDirectoryAction, { kind: 'resume' }>;
};

export interface ConnectorDirectoryFamily extends DirectoryEntry, ReturnType<typeof directoryDetails> {
  categories: ReturnType<typeof directoryCategories>;
  evidence: ConnectorDirectoryEvidence;
  model: string | null;
  connections: ConnectorDirectoryConnection[];
  found: ConnectorDirectoryFound[];
  /** Of the same maker, and may have what it reads. */
  maybe: ConnectorDirectoryFound[];
  /** Cameras of the maker: what they belong to is somewhere, and they can't be connected themselves. */
  cameras: ConnectorDirectoryFound[];
  pending: ConnectorDirectorySetup[];
  actions: ConnectorDirectoryAction[];
  note: string | null;
  /** Its one clear way to start. */
  start: ConnectorStart;
  /** Older boxes have only aggregate counts. Never treat a stopped driver as a saved connection. */
  legacyDevices: number | null;
}

/** A family only this setup connects shows where the box can, so one a release doesn't have yet isn't there. */
function here(data: ConnectorDirectoryData, entry: DirectoryEntry) {
  const own = entry.maker === 'connector' ? connectionFamilyOf(entry.id) : null;
  return !own || !data.connections || data.connections.limits.some((l) => l.family === own);
}

function entries(data: ConnectorDirectoryData) {
  const rows = new Map(data.connectors?.connectors.map((row) => [row.id, row]));
  return data.directory
    ? data.directory.families.map((f) => directoryEntry(f, rows.get(f.id) ?? null))
    : [...rows.values()].map((row) => directoryEntry(row, row));
}

/** DHCP can report the same bridge by MAC that mDNS reports by its full Hue ID.
 * Only group the rows here. Home still checks the original discovery when pairing. */
function bridgeId(raw: string | null | undefined) {
  const id = HueBridgeId.safeParse(raw).data?.toLowerCase();
  return id?.length === 12 ? `${id.slice(0, 6)}fffe${id.slice(6)}` : (id ?? null);
}

/** A DHCP address is only a fallback. A second bridge can use an old address or have the same name. */
function discoveries(
  data: ConnectorDirectoryData,
  entries: DirectoryEntry[],
  routes: ReturnType<typeof directoryActions>,
  pending: ConnectorDirectorySetup[],
): ConnectorDirectoryFound[] {
  const raw = data.discovery?.items ?? [];
  const connections = data.directory?.connections ?? [];
  const byId = new Map(entries.map((e) => [e.id, e]));
  const fits = new Map(raw.map((item) => [item, connectorFit(item, data.api)]));
  const all = raw.filter((item) => {
    const fit = fits.get(item);
    return (
      item.category !== 'home_assistant' &&
      item.brand !== 'home-assistant' &&
      (item.support !== 'none' || !!fit) &&
      (item.state === 'new' || item.state === 'needs_step') &&
      !item.existingDevice &&
      // Connected already, but heard in a way that doesn't say so.
      !(fit && !item.maker && connections.some((c) => c.family === fit.family && c.address === item.address))
    );
  });
  // What a connector reads is never offered to learn.
  const teach = new Set(
    groupDiscoveredForTeaching(
      all.filter((item) => !fits.get(item)),
      routes.canTeach,
    ).learnable,
  );
  const known = connections.filter((c) => c.family === HUE_FAMILY);
  const bridges = new Set(known.map((c) => bridgeId(c.bridgeId)).filter(Boolean));
  const addresses = new Set([
    ...known.map((c) => c.address),
    ...all.filter((i) => i.maker === 'hue' && bridgeId(i.hardwareId)).map((i) => i.address),
  ]);
  // Keep the newest address. At that address prefer the full ID for legacy pairing and a stable Chat review.
  const full = new Map<string, DiscoveredDevice>();
  for (const item of all) {
    if (item.maker !== 'hue' || item.hardwareId?.length !== 16) continue;
    const key = `${item.hardwareId.toLowerCase()}@${item.address}`;
    if (!full.has(key)) full.set(key, item);
  }
  const result: ConnectorDirectoryFound[] = [];
  const places = new Map<string, number>();
  for (let item of all) {
    if (item.maker === 'hue') {
      const id = bridgeId(item.hardwareId);
      if (id ? bridges.has(id) : addresses.has(item.address)) continue;
      // A pending guide owns this sighting too. Don't offer the same bridge again at its old address.
      if (id) bridges.add(id);
      if (pending.some((p) => p.address === item.address)) continue;
      if (id) item = full.get(`${id}@${item.address}`) ?? item;
      addresses.add(item.address);
    }
    const fit = fits.get(item) ?? null;
    const identity =
      item.hardwareId && item.via !== 'usb'
        ? [fit ? fit.family : `${item.maker}:${item.brand}`, item.hardwareId.toLowerCase()].join(':')
        : item.id;
    // Heard twice: what it said itself counts over what its network card says, whichever came last.
    const place = places.get(identity);
    if (place !== undefined && !(fit?.fit === 'is' && result[place]?.fit === 'maybe')) continue;
    const entry = fit ? byId.get(fit.family) : undefined;
    const one: ConnectorDirectoryFound = {
      item,
      family: entry?.id ?? null,
      fit: fit?.fit ?? null,
      ...routes.found(item, entry, fit, teach.has(item)),
    };
    if (place === undefined) places.set(identity, result.push(one) - 1);
    else result[place] = one;
  }
  return result;
}

export interface ConnectorDirectoryFilter {
  query?: string;
  category?: ConnectorDirectoryCategory;
  locale?: string | null;
  now?: number;
}

export function connectorDirectoryView(
  data: ConnectorDirectoryData | null,
  options: ConnectorDirectoryFilter = {},
) {
  const { locale, query = '', category = 'all', now = Date.now() } = options;
  const w = connectorDirectoryWords(locale);
  const families: ConnectorDirectoryFamily[] = [];
  const browse: ConnectorDirectoryFamily[] = [];
  const connected: ConnectorDirectoryConnection[] = [];
  const pending: ConnectorDirectorySetup[] = [];
  const found: ConnectorDirectoryFound[] = [];
  const maybe: ConnectorDirectoryFound[] = [];
  const cameras: ConnectorDirectoryFound[] = [];
  const shortcuts: ConnectorDirectoryAction[] = [];
  const categories: ConnectorDirectoryCategory[] = ['all'];
  const empty = {
    families,
    browse,
    connected,
    pending,
    found,
    /** Of the same maker as a connector here: ask, and never say it is one. */
    maybe,
    /** Cameras whose recorder wasn't found. */
    cameras,
    shortcuts,
    categories,
    /** The owner's own connections (2.60): what came back from a backup, and an older file that didn't read. */
    connections: null as ConnectorDirectoryData['connections'] | null,
    legacy: false,
    lastScanAt: null as string | null,
    /** Everything Home hears around it now, for a page that says what it did see. */
    heard: [] as DiscoveredDevice[],
    /** The networks Home hears (2.62). Empty below that. */
    networks: [] as string[],
    canScan: false,
    scanning: false,
    discoveryFailed: false,
  };
  if (!data || !roleMay(data.role, 'admin') || data.api.major !== 2) return empty;

  const routes = directoryActions(data, locale);
  const list = entries(data).filter((entry) => here(data, entry));
  const active = new Map(list.map((f) => [f.id, f]));
  const setups: ConnectorDirectorySetup[] = [];
  if (routes.hue && active.get(HUE_FAMILY)?.family?.setup.includes('connectors.guide')) {
    for (const p of data.directory?.pending ?? []) {
      if (Date.parse(p.expires) > now)
        setups.push({ ...p, action: { kind: 'resume', setup: p.setup, label: w.action.resume } });
    }
  }
  const seen = discoveries(data, list, routes, setups);
  const equipment = seen.filter((f) => f.fit !== 'maybe');
  const same = (kind: ReturnType<typeof likelyKind>) =>
    seen.filter((f) => f.fit === 'maybe' && f.family && likelyKind(f.family, f.item) === kind);
  const likely = same('may');
  const withoutRecorder = same('camera');
  const connections: ConnectorDirectoryConnection[] = [];
  for (const c of data.directory?.connections ?? []) {
    const entry = active.get(c.family);
    if (
      !entry ||
      ((entry.maker === 'mqtt' || entry.maker === 'esphome') && !routes.family(entry).actions.length)
    )
      continue;
    const state = c.problem ?? (c.readiness !== 'ready' ? c.readiness : c.state);
    connections.push({
      ...c,
      status: w.status[state],
      attention: state !== 'reading',
      movable: routes.movable(entry, c),
      action: routes.connected(entry, c),
    });
  }
  const matching = new Set<string>();
  const namedFamilies = new Map<string, string[]>();
  const inCategory = new Set<string>();
  const available = new Set<ConnectorDirectoryCategory>();
  if (equipment.some((f) => !f.family)) available.add('other');
  for (const entry of list) {
    const groups = directoryCategories(entry);
    for (const group of groups) available.add(group);
    const selected = category === 'all' || groups.includes(category);
    if (selected) inCategory.add(entry.id);
    const match = directoryMatch(entry, query, groups);
    const found = equipment.filter((f) => f.family === entry.id);
    // A discovery can identify a model the catalogue hasn't tested, even without a maker in the query.
    const discoveredModel =
      entry.family && !match.matches && found.some((f) => directoryMatches(query, f.item.model));
    // Match “Hue upstairs” against the family and the equipment name together. An
    // unrecognized model must still show the family with its unverified warning.
    const names = directoryNames(entry);
    const namedEquipment =
      match.evidence === 'unverified' &&
      (connections.some((c) => c.family === entry.id && directoryMatches(query, c.name, ...names)) ||
        setups.some((p) => p.family === entry.id && directoryMatches(query, p.name, ...names)) ||
        found.some(
          (f) =>
            directoryMatches(query, f.item.name, ...names) &&
            !directoryMatches(query, f.item.model, ...names),
        ));
    if (namedEquipment) namedFamilies.set(entry.id, names);
    if (selected && match.matches && !namedEquipment) matching.add(entry.id);
    const ways = routes.family(entry);
    const family: ConnectorDirectoryFamily = {
      ...entry,
      ...directoryDetails(entry, w, locale),
      ...ways,
      start: connectorStart(entry, ways, routes.discover),
      categories: groups,
      connections: connections.filter((c) => c.family === entry.id),
      pending: setups.filter((p) => p.family === entry.id),
      found,
      maybe: likely.filter((f) => f.family === entry.id),
      cameras: withoutRecorder.filter((f) => f.family === entry.id),
      evidence: discoveredModel ? 'unverified' : namedEquipment ? 'family' : match.evidence,
      model: match.model,
      legacyDevices: !data.directory ? (entry.row?.devices ?? null) : null,
    };
    families.push(family);
  }
  for (const key of Object.keys(w.category) as ConnectorDirectoryCategory[])
    if (available.has(key)) categories.push(key);
  const fits = (id: string | null, name: string | null, ...terms: (string | null)[]) => {
    if (id ? !inCategory.has(id) : category !== 'all' && category !== 'other') return false;
    if (id && matching.has(id)) return true;
    const names = id && namedFamilies.get(id);
    return directoryMatches(query, name, ...(names || terms));
  };
  for (const c of connections) if (fits(c.family, c.name, c.address)) connected.push(c);
  for (const p of setups) if (fits(p.family, p.name, p.address)) pending.push(p);
  for (const f of equipment) {
    const { name, model, brand, address } = f.item;
    if (fits(f.family, name, model, homeBrandLabel(brand), address)) found.push(f);
  }
  for (const [from, to] of [
    [likely, maybe],
    [withoutRecorder, cameras],
  ] as const) {
    for (const f of from)
      if (fits(f.family, f.item.name, f.item.model, homeBrandLabel(f.item.brand))) to.push(f);
  }
  const related = new Set([...connected, ...pending, ...found].map((item) => item.family));
  for (const family of families) if (matching.has(family.id) || related.has(family.id)) browse.push(family);
  return {
    ...empty,
    shortcuts: routes.shortcuts(),
    connections: data.connections ?? null,
    legacy: !data.directory,
    lastScanAt: data.discovery?.lastScanAt ?? null,
    heard: (data.discovery?.items ?? []).filter(
      (item) => item.category !== 'home_assistant' && item.brand !== 'home-assistant',
    ),
    networks: data.discovery?.networks ?? [],
    canScan: routes.discover,
    scanning: data.discovery?.scanning ?? false,
    discoveryFailed: routes.discover && !data.discovery,
  };
}

/** "Change address" for one connected device, with the family whose page it goes back to; null where it can't move. */
export function connectorMove(
  families: readonly ConnectorDirectoryFamily[],
  device: { id: string; name: string },
  locale?: string | null,
) {
  for (const family of families) {
    const connection = family.connections.find((c) => c.movable && c.deviceIds.includes(device.id));
    const target =
      connection && family.family && addressTargetOf(family.family, family.title, { device, connection });
    if (target)
      return {
        family,
        action: { kind: 'address', target, label: connectorAddressWords(locale).change } as const,
      };
  }
  return null;
}

export type ConnectorDirectoryView = ReturnType<typeof connectorDirectoryView>;
