/**
 * Turns what was read of Home Assistant, by whichever way, into the one `HomeAssistantSummary`. Every source hands over
 * the same raw parts (registries as Home Assistant keeps them, the `knx:` configuration, the KNX entities from its
 * screens, the KNX entry's host), so the same home gives an equal summary however it was read: same order, same
 * limits, same scrubbing.
 */
import { HA_SUMMARY_MAX_BYTES, type HaSummaryFrom, HomeAssistantSummary } from '@whombat/home-api';
import { z } from 'zod';
import { SummaryTooBigError } from './errors';

/** The parts of a home one source read, still in Home Assistant's shapes. */
export interface RawHome {
  /** Areas; `id` in the registry file, `area_id` on the websocket. */
  areas: unknown[];
  floors: unknown[];
  devices: unknown[];
  entities: unknown[];
  /** Config entries: only `entry_id` and `domain` are read. */
  configEntries: unknown[];
  knxYaml: unknown;
  /** The KNX config store (`{entities: {…}}`). */
  knxUi: unknown;
  /** The KNX entry's `host`. */
  knxHost: unknown;
  automations: number;
  scenes: number;
}

const TEXT_MAX = 255;
const LIMITS = {
  areas: 1000,
  floors: 100,
  devices: 10_000,
  entities: 50_000,
  integrations: 1000,
  aliases: 32,
};
const DEVICE_INTEGRATIONS_MAX = 16;
/** How deep the KNX configuration is copied; Home Assistant's own is a few levels. */
const KNX_MAX_DEPTH = 24;

/** Keys whose values might be credentials; they are left out of the KNX configuration wherever they appear. */
const SENSITIVE_KEY = /(pass|token|secret|key|auth|cookie|credential)/i;
/** Values that look like a credential whatever their key: Home Assistant's own redaction, or a JWT-like token. */
const SENSITIVE_VALUE = /\*\*REDACTED\*\*|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function text(v: unknown): string | null {
  return typeof v === 'string' ? v.slice(0, TEXT_MAX) : null;
}

function id(v: unknown): string | null {
  return typeof v === 'string' && v.length >= 1 && v.length <= TEXT_MAX ? v : null;
}

function aliases(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out = v.filter((a): a is string => typeof a === 'string').map((a) => a.slice(0, TEXT_MAX));
  return [...new Set(out)].sort().slice(0, LIMITS.aliases);
}

const byKey =
  <T>(key: (t: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

/** A copy of a piece of the KNX configuration without anything that could be a credential. */
export function scrub(value: unknown, depth = 0): unknown {
  if (depth > KNX_MAX_DEPTH) return null;
  if (typeof value === 'string') return SENSITIVE_VALUE.test(value) ? undefined : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const clean = scrub(item, depth + 1);
      if (clean !== undefined) out.push(clean);
    }
    return out;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(k)) continue;
      const clean = scrub(v, depth + 1);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  return null;
}

function knxRecord(value: unknown): Record<string, unknown> | null {
  const clean = scrub(value);
  return isRecord(clean) ? clean : null;
}

/** The KNX config store, or null when it holds no entity. */
function knxUi(value: unknown): Record<string, unknown> | null {
  const store = knxRecord(value);
  if (!store || !isRecord(store.entities)) return null;
  const any = Object.values(store.entities).some((platform) =>
    isRecord(platform) ? Object.keys(platform).length > 0 : Array.isArray(platform) && platform.length > 0,
  );
  return any ? store : null;
}

const ipv4 = z.ipv4();
function knxInterface(host: unknown): string | null {
  if (typeof host !== 'string') return null;
  const trimmed = host.trim();
  return ipv4.safeParse(trimmed).success ? trimmed : null;
}

function level(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= -100 && v <= 1000 ? v : null;
}

/** The summary of one home, from whichever source read it. */
export function buildSummary(raw: RawHome, from: HaSummaryFrom, readAt: Date): HomeAssistantSummary {
  const domainOf = new Map<string, string>();
  const entriesPerDomain = new Map<string, number>();
  for (const entry of raw.configEntries) {
    if (!isRecord(entry)) continue;
    const domain = id(entry.domain);
    if (!domain) continue;
    entriesPerDomain.set(domain, (entriesPerDomain.get(domain) ?? 0) + 1);
    const entryId = id(entry.entry_id);
    if (entryId) domainOf.set(entryId, domain);
  }

  const areas = raw.areas
    .filter(isRecord)
    .flatMap((a) => {
      const areaId = id(a.area_id ?? a.id);
      if (!areaId) return [];
      return [{ id: areaId, name: text(a.name) ?? '', floor: id(a.floor_id), aliases: aliases(a.aliases) }];
    })
    .sort(byKey((a) => a.id))
    .slice(0, LIMITS.areas);

  const floors = raw.floors
    .filter(isRecord)
    .flatMap((f) => {
      const floorId = id(f.floor_id);
      if (!floorId) return [];
      return [{ id: floorId, name: text(f.name) ?? '', level: level(f.level), aliases: aliases(f.aliases) }];
    })
    .sort(byKey((f) => f.id))
    .slice(0, LIMITS.floors);

  const devices = raw.devices
    .filter(isRecord)
    .flatMap((d) => {
      const deviceId = id(d.id);
      if (!deviceId) return [];
      const entries = Array.isArray(d.config_entries) ? d.config_entries : [];
      const integrations = [
        ...new Set(
          entries.flatMap((e) =>
            typeof e === 'string' && domainOf.has(e) ? [domainOf.get(e) as string] : [],
          ),
        ),
      ]
        .sort()
        .slice(0, DEVICE_INTEGRATIONS_MAX);
      return [
        {
          id: deviceId,
          name: text(d.name),
          nameByUser: text(d.name_by_user),
          manufacturer: text(d.manufacturer),
          model: text(d.model),
          area: id(d.area_id),
          integrations,
        },
      ];
    })
    .sort(byKey((d) => d.id))
    .slice(0, LIMITS.devices);

  const entities = raw.entities
    .filter(isRecord)
    .flatMap((e) => {
      const entityId = typeof e.entity_id === 'string' && e.entity_id.length >= 3 ? id(e.entity_id) : null;
      if (!entityId) return [];
      const category: 'config' | 'diagnostic' | null =
        e.entity_category === 'config' || e.entity_category === 'diagnostic' ? e.entity_category : null;
      return [
        {
          entity: entityId,
          uniqueId: text(e.unique_id),
          platform: id(e.platform),
          name: text(e.name),
          originalName: text(e.original_name),
          area: id(e.area_id),
          device: id(e.device_id),
          disabled: e.disabled_by !== null && e.disabled_by !== undefined,
          category,
        },
      ];
    })
    .sort(byKey((e) => e.entity))
    .slice(0, LIMITS.entities);

  const integrations = [...entriesPerDomain]
    .map(([domain, entries]) => ({ domain, entries }))
    .sort(byKey((i) => i.domain))
    .slice(0, LIMITS.integrations);

  const summary: HomeAssistantSummary = {
    schema: 1,
    from,
    readAt: readAt.toISOString(),
    knx: { interface: knxInterface(raw.knxHost), yaml: knxRecord(raw.knxYaml), ui: knxUi(raw.knxUi) },
    areas,
    floors,
    devices,
    entities,
    integrations,
    automations: Math.max(0, Math.trunc(raw.automations)),
    scenes: Math.max(0, Math.trunc(raw.scenes)),
  };
  return HomeAssistantSummary.parse(fitted(summary));
}

const jsonBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

/**
 * A summary within the Home API's limit. A home too big for it keeps its KNX parts first: entities and devices of
 * other integrations go, last ones by id first, until it fits.
 */
function fitted(summary: HomeAssistantSummary): HomeAssistantSummary {
  let over = jsonBytes(summary) - HA_SUMMARY_MAX_BYTES;
  if (over <= 0) return summary;
  const trim = <T>(items: T[], keep: (t: T) => boolean): T[] => {
    const dropped = new Set<number>();
    for (let i = items.length - 1; i >= 0 && over > 0; i--) {
      const item = items[i] as T;
      if (keep(item)) continue;
      dropped.add(i);
      over -= jsonBytes(item) + 1;
    }
    return items.filter((_, i) => !dropped.has(i));
  };
  const entities = trim(summary.entities, (e) => e.platform === 'knx');
  const devices = trim(summary.devices, (d) => d.integrations.includes('knx'));
  const out = { ...summary, entities, devices };
  if (jsonBytes(out) > HA_SUMMARY_MAX_BYTES)
    throw new SummaryTooBigError('The Home Assistant summary is too big.');
  return out;
}
