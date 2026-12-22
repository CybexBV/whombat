/**
 * What an asker below Home API 2.55 hears of gates, garage doors and locks. It knows no such kind: each reads as a
 * `contact` it can only read, with its door's `open` as the value it shows large. Nothing tells it what drives one, so it
 * shows no control, and `control` on one is refused. Rule steps are left out as media steps are, and such a rule says
 * `editable: false`; a dashboard with its section is refused a save (`dashboardSaveRefusalForMinor`).
 */
import type { DeviceKind } from '../common.js';
import type { DeviceRow } from '../model.js';
import { ruleDoUses255 } from './access-steps.js';
import type { HomeCallName, HomeCallOutput } from './calls.js';

const NEW_KINDS: ReadonlySet<string> = new Set(['gate', 'garage', 'lock']);
/** A kind as an asker below 2.55 of major 2 may hear it. */
export function kindBefore255(kind: DeviceKind): DeviceKind {
  return NEW_KINDS.has(kind) ? 'contact' : kind;
}

function rowBefore255(row: DeviceRow): DeviceRow {
  const { partOf: _part, ...rest } = row;
  if (!NEW_KINDS.has(row.kind)) return rest;
  // Its state is a word such an app may not know. Open or closed it does; a lock without a door contact keeps its word.
  const open = row.more.find((v) => v.id === `${row.id}.open`);
  return {
    ...rest,
    kind: 'contact',
    ...(open && {
      main: open,
      more: [...(row.main ? [row.main] : []), ...row.more.filter((v) => v !== open)],
    }),
  };
}

/** Counts by kind (and maker, where the row has one), with the new kinds counted in with contacts. */
function kindsBefore255<K extends { kind: DeviceKind; count: number }>(kinds: readonly K[]): K[] {
  const out: K[] = [];
  for (const k of kinds) {
    const kind = kindBefore255(k.kind);
    const maker = (k as { maker?: unknown }).maker;
    const same = out.find((o) => o.kind === kind && (o as { maker?: unknown }).maker === maker);
    if (same) same.count += k.count;
    else out.push({ ...k, kind });
  }
  return out;
}

type Before = { [N in HomeCallName]?: (output: HomeCallOutput<N>) => HomeCallOutput<N> };
const BEFORE_255: Before = {
  overview: (o) => ({ ...o, noRoom: { ...o.noRoom, kinds: kindsBefore255(o.noRoom.kinds) } }),
  room: (o) => ({
    ...o,
    groups: o.groups.map((g) => ({ ...g, devices: g.devices.map(rowBefore255) })),
  }),
  devices: (o) => ({ ...o, rows: o.rows.map(rowBefore255) }),
  device: (o) => ({ ...o, device: rowBefore255(o.device) }),
  favourites: (o) => ({
    ...o,
    items: o.items.map((f) => (f.kind === 'value' ? { ...f, deviceKind: kindBefore255(f.deviceKind) } : f)),
  }),
  dashboard: (o) => ({
    ...o,
    values: o.values.map((v) => ({ ...v, deviceKind: kindBefore255(v.deviceKind) })),
  }),
  'import.preview': (o) => ({
    ...o,
    makers: o.makers.map((m) => ({ ...m, kinds: kindsBefore255(m.kinds) })),
  }),
  widget: (o) => {
    if (o.view !== 'door' || !o.access) return o;
    const { access: _access, ...door } = o;
    return door;
  },
};

/** Whether an answer names a device of a new kind, one that is part of one, or a Door widget's words for one. */
function namesOne(value: unknown, key: string | null = null, depth = 0): boolean {
  if (depth > 32) return false;
  if (typeof value === 'string') return (key === 'kind' || key === 'deviceKind') && NEW_KINDS.has(value);
  if (typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return value.some((v) => namesOne(v, key, depth + 1));
  return Object.entries(value).some(
    ([k, v]) => k === 'partOf' || (k === 'access' && v !== undefined) || namesOne(v, k, depth + 1),
  );
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (v: unknown): v is { [key: string]: Json } =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const DEPTH_MAX = 32;
const isStep = (v: unknown): boolean => ruleDoUses255(v) && isObject(v) && 'action' in v;
const isSection = (v: unknown): boolean =>
  isObject(v) && v.kind === 'access' && !('id' in v) && !('state' in v);

/** Where `value` holds a rule's access step or a dashboard's section for them, or null. Below 2.55 no input may. */
export function accessPartAt(
  value: unknown,
  path: readonly (string | number)[] = [],
  depth = 0,
): string | null {
  if (depth > DEPTH_MAX) return null;
  if (isStep(value)) return path.join('.') || '(input)';
  if (path.at(-2) === 'sections' && isSection(value)) return path.join('.');
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  for (const [key, v] of entries) {
    const at = accessPartAt(v, [...path, key], depth + 1);
    if (at !== null) return at;
  }
  return null;
}

/**
 * An answer without the steps and sections, as 2.35's media steps went (`media-for-minor.ts`): a list left empty reads
 * as one wait of a second, an until of nothing else as none, and such a rule can't be edited there. A dashboard page
 * loses the section and keeps the rest.
 */
function strip(value: Json, depth: number): Json {
  if (depth > DEPTH_MAX) return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => strip(v, depth + 1));
    return items.some((v, i) => v !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  let changed = false;
  const out: { [key: string]: Json } = {};
  for (const [key, v] of Object.entries(value)) {
    let next: Json;
    if (key === 'do' && Array.isArray(v) && v.some(isStep)) {
      const kept = v.filter((step) => !isStep(step)).map((step) => strip(step, depth + 1));
      next = kept.length > 0 ? kept : [{ do: 'wait', seconds: 1 }];
    } else if (key === 'until' && isObject(v) && Array.isArray(v.do) && v.do.length > 0 && v.do.every(isStep))
      next = null;
    else if (key === 'sections' && Array.isArray(v) && v.some(isSection))
      next = v.filter((section) => !isSection(section)).map((section) => strip(section, depth + 1));
    else next = strip(v, depth + 1);
    if (next !== v) changed = true;
    out[key] = next;
  }
  if (changed && out.editable === true && accessPartAt(value.body) !== null) out.editable = false;
  return changed ? out : value;
}

export function withoutAccess<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  if ((call === 'notify.settings' || call === 'notify.settings.set') && 'doors' in (given as object)) {
    const { doors: _doors, ...settings } = given as HomeCallOutput<'notify.settings'>;
    return settings as HomeCallOutput<N>;
  }
  const before = BEFORE_255[call] as ((o: HomeCallOutput<N>) => HomeCallOutput<N>) | undefined;
  // An answer without one goes on untouched, as the same object.
  const kinds = before && namesOne(given) ? before(given) : given;
  return strip(kinds as unknown as Json, 0) as unknown as HomeCallOutput<N>;
}
