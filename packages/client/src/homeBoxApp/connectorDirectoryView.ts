/** Connections, discoveries and families stay separate even when every row has the same brand. */
import {
  type ConnectorConnection,
  type DiscoveredDevice,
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
import { groupDiscoveredForTeaching, homeBrandLabel } from './discovery';

export interface ConnectorDirectoryFound {
  item: DiscoveredDevice;
  family: string | null;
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
  pending: ConnectorDirectorySetup[];
  actions: ConnectorDirectoryAction[];
  note: string | null;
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
  const seen = new Set<string>();
  const byMaker = new Map(entries.filter((e) => e.origin === 'built_in').map((e) => [e.maker, e]));
  const all = raw.filter(
    (item) =>
      item.category !== 'home_assistant' &&
      item.brand !== 'home-assistant' &&
      item.support !== 'none' &&
      (item.state === 'new' || item.state === 'needs_step') &&
      !item.existingDevice,
  );
  const teach = new Set(groupDiscoveredForTeaching(all, routes.canTeach).learnable);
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
    const identity =
      item.hardwareId && item.via !== 'usb'
        ? [item.maker, item.brand, item.hardwareId.toLowerCase()].join(':')
        : item.id;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const entry =
      item.maker && (!item.support || item.support === 'built_in') ? byMaker.get(item.maker) : undefined;
    result.push({ item, family: entry?.id ?? null, ...routes.found(item, entry, teach.has(item)) });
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
  const shortcuts: ConnectorDirectoryAction[] = [];
  const categories: ConnectorDirectoryCategory[] = ['all'];
  const empty = {
    families,
    browse,
    connected,
    pending,
    found,
    shortcuts,
    categories,
    /** The owner's own connections (2.60): what came back from a backup, and an older file that didn't read. */
    connections: null as ConnectorDirectoryData['connections'] | null,
    legacy: false,
    lastScanAt: null,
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
  const equipment = discoveries(data, list, routes, setups);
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
    const family: ConnectorDirectoryFamily = {
      ...entry,
      ...directoryDetails(entry, w),
      ...routes.family(entry),
      categories: groups,
      connections: connections.filter((c) => c.family === entry.id),
      pending: setups.filter((p) => p.family === entry.id),
      found,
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
  const related = new Set([...connected, ...pending, ...found].map((item) => item.family));
  for (const family of families) if (matching.has(family.id) || related.has(family.id)) browse.push(family);
  return {
    ...empty,
    shortcuts: routes.shortcuts(),
    connections: data.connections ?? null,
    legacy: !data.directory,
    lastScanAt: data.discovery?.lastScanAt ?? null,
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
