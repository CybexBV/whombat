/**
 * Dashboards in a Home box's query cache (Home API 2.14): new readings go into every dashboard read at once, from a
 * control's answer or the Home box's live values, so a tile shows what the device reports. A light that goes on or off
 * moves its room's count of lights on with it.
 */
import type { QueryClient } from '@tanstack/query-core';
import type { Reading } from '@whombat/home-api';
import { type DashboardView, deviceOfValue } from '@whombat/home-api/v2';
import { QUERY_ROOT } from '../query/keys';

const DASHBOARD = [QUERY_ROOT, 'homeBox', { call: 'dashboard' }] as const;

/** Whether a light reading says it is on: a switch on, or a level above nothing. */
function lightOn(reading: Reading | null): boolean | null {
  if (reading?.kind === 'on') return reading.on;
  if (reading?.kind === 'number' && reading.unit === '%') return reading.value > 0;
  return null;
}

/** A dashboard's answer with new readings in: its values, its lights' `on` and its rooms' lights on. */
export function dashboardWithReadings(
  view: DashboardView,
  changes: readonly { value: string; reading: Reading | null }[],
): DashboardView {
  const byValue = new Map(changes.map((c) => [c.value, c.reading]));
  let changed = false;
  const values = view.values.map((v) => {
    if (!byValue.has(v.value)) return v;
    const reading = byValue.get(v.value) ?? null;
    if (JSON.stringify(reading) === JSON.stringify(v.reading)) return v;
    changed = true;
    return { ...v, reading };
  });
  if (!changed) return view;
  // A light's `on` follows its switch; a light without one follows its level.
  const delta = new Map<string, number>();
  const lights = view.lights.map((l) => {
    const device = deviceOfValue(l.value);
    const own = values.filter((v) => deviceOfValue(v.value) === device);
    const sw = own.find((v) => v.reading?.kind === 'on');
    const lvl = own.find((v) => v.reading?.kind === 'number' && v.reading.unit === '%');
    const on = lightOn(sw?.reading ?? lvl?.reading ?? null);
    if (on === null || on === l.on) return l;
    if (l.room) delta.set(l.room, (delta.get(l.room) ?? 0) + (on ? 1 : -1));
    return { ...l, on };
  });
  const rooms = view.rooms.map((r) => {
    const by = delta.get(r.room);
    if (!by) return r;
    return { ...r, lightsOn: Math.max(0, Math.min(r.lightsTotal, r.lightsOn + by)) };
  });
  return { ...view, values, lights, rooms };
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
