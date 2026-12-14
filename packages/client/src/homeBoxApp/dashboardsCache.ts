/**
 * Dashboards in a Home box's query cache (Home API 2.14): new readings go into every dashboard read at once, from a
 * control's answer or the Home box's live values, so a tile shows what the device reports. A light that goes on or off
 * moves its room's count of lights on with it, and a floor's that an “All off” chip names; a light's row of Home API
 * 2.16 keeps its level too.
 */
import type { QueryClient } from '@tanstack/query-core';
import type { Reading } from '@whombat/home-api';
import { type DashboardLight, type DashboardView, deviceOfValue } from '@whombat/home-api/v2';
import { QUERY_ROOT } from '../query/keys';
import { dashLightPart, dashSameChannel } from './dashboards';

const DASHBOARD = [QUERY_ROOT, 'homeBox', { call: 'dashboard' }] as const;

/** Whether a light reading says it is on: a switch on, or (`byLevel`, a light without a switch) a level above nothing. */
function lightOn(reading: Reading | null | undefined, byLevel: boolean): boolean | null {
  if (reading?.kind === 'on') return reading.on;
  if (byLevel && reading?.kind === 'number' && reading.unit === '%') return reading.value > 0;
  return null;
}

/**
 * A dashboard's answer with new readings in: its values, its lights' `on` and its rooms' lights on. From Home API 2.15
 * a page's answer lists a room tile's lights and All lights only in `lights`, not in `values`, so a light follows the
 * new readings of its own channel directly. The Home box names a light by its switch where it has one, and then only
 * that switch moves it: a level it remembers while off never turns it on. A light named by its level has no switch and
 * follows its level. Another channel of the device, or a reading that is neither half (a battery's percentage), never
 * moves it.
 */
export function dashboardWithReadings(
  view: DashboardView,
  changes: readonly { value: string; reading: Reading | null }[],
): DashboardView {
  if (changes.length === 0) return view;
  const byValue = new Map(changes.map((c) => [c.value, c.reading]));
  let changedValues = false;
  const values = view.values.map((v) => {
    if (!byValue.has(v.value)) return v;
    const reading = byValue.get(v.value) ?? null;
    if (JSON.stringify(reading) === JSON.stringify(v.reading)) return v;
    changedValues = true;
    return { ...v, reading };
  });
  // Every reading known now, by device: the answer's values with the new readings, then new readings of values the
  // answer doesn't list (a light's other half, a light only a room tile or All lights names); each with which half of a
  // light it is.
  type Known = { value: string; reading: Reading | null; part: 'switch' | 'level' | null };
  const byDevice = new Map<string, Known[]>();
  const add = (known: Known) => {
    const device = deviceOfValue(known.value);
    byDevice.set(device, [...(byDevice.get(device) ?? []), known]);
  };
  const listed = new Set(values.map((v) => v.value));
  for (const v of values) add({ value: v.value, reading: v.reading, part: dashLightPart(v.value, v) });
  for (const [value, reading] of byValue)
    if (!listed.has(value)) add({ value, reading, part: dashLightPart(value) });
  const delta = new Map<string, number>();
  let changedLights = false;
  const lights = view.lights.map((l) => {
    // Only a light whose own channel has a new reading can change.
    if (!changes.some((c) => dashSameChannel(c.value, l.value))) return l;
    const own = (byDevice.get(deviceOfValue(l.value)) ?? []).filter((v) => dashSameChannel(v.value, l.value));
    const named = own.find((v) => v.value === l.value);
    const sw = own.find((v) => v.part === 'switch' && v.reading?.kind === 'on');
    const byLevel = (named ? named.part : dashLightPart(l.value)) === 'level';
    const on = byLevel ? lightOn((sw ?? named)?.reading, !sw) : lightOn((named ?? sw)?.reading, false);
    // From 2.16 a light's row carries its level, which its own value's readings move.
    const level =
      l.level && byValue.has(l.level.value) ? levelNow(l.level, byValue.get(l.level.value)) : l.level;
    const onNow = on === null ? l.on : on;
    if (onNow === l.on && level === l.level) return l;
    changedLights = true;
    if (onNow !== l.on && l.room) delta.set(l.room, (delta.get(l.room) ?? 0) + (onNow ? 1 : -1));
    return level === undefined ? { ...l, on: onNow } : { ...l, on: onNow, level };
  });
  if (!changedValues && !changedLights) return view;
  const rooms = view.rooms.map((r) => {
    const by = delta.get(r.room);
    if (!by) return r;
    return { ...r, lightsOn: Math.max(0, Math.min(r.lightsTotal, r.lightsOn + by)) };
  });
  // A floor an “All off” chip names counts the lights on in its rooms (2.16).
  const floors = view.floors?.map((f) => {
    const by = f.rooms.reduce((n, room) => n + (delta.get(room) ?? 0), 0);
    if (!by) return f;
    return { ...f, lightsOn: Math.max(0, Math.min(f.lightsTotal, f.lightsOn + by)) };
  });
  return floors ? { ...view, values, lights, rooms, floors } : { ...view, values, lights, rooms };
}

/** A light's level with a new reading of its own value: its brightness, or null when it says none. */
function levelNow(
  level: NonNullable<DashboardLight['level']>,
  reading: Reading | null | undefined,
): DashboardLight['level'] {
  const percent =
    reading?.kind === 'number' && reading.unit === '%' ? Math.max(0, Math.min(100, reading.value)) : null;
  return percent === level.percent ? level : { ...level, percent };
}

/** New readings of values, into every dashboard read in the cache. */
export function patchDashboardReadings(
  qc: QueryClient,
  changes: readonly { value: string; reading: Reading | null }[],
): void {
  if (changes.length === 0) return;
  qc.setQueriesData<DashboardView>({ queryKey: DASHBOARD }, (old) =>
    old ? dashboardWithReadings(old, changes) : old,
  );
}
