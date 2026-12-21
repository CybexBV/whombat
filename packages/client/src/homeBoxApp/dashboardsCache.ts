/**
 * Dashboards in a Home box's query cache (Home API 2.14): new readings go into every dashboard read at once, from a
 * control's answer or the Home box's live values, so a tile shows what the device reports. A light that goes on or off
 * moves its room's count of lights on with it, and a floor's that an “All off” chip names; a light's row of Home API
 * 2.16 keeps its level too. Each light moves only by its own values, never by another light's of the same device.
 */
import type { QueryClient, QueryKey } from '@tanstack/query-core';
import type { Reading } from '@whombat/home-api';
import type { DashboardLight, DashboardView } from '@whombat/home-api/v2';
import { putQueryData } from '../query/cache';
import { QUERY_ROOT } from '../query/keys';
import { dashLightPart } from './dashboards';

const DASHBOARD = [QUERY_ROOT, 'homeBox', { call: 'dashboard' }] as const;

/** Whether a light reading says it is on: a switch on, or (`byLevel`, a light without a switch) a level above nothing. */
function lightOn(reading: Reading | null | undefined, byLevel: boolean): boolean | null {
  if (reading?.kind === 'on') return reading.on;
  if (byLevel && reading?.kind === 'number' && reading.unit === '%') return reading.value > 0;
  return null;
}

/**
 * A dashboard's answer with new readings in: its values, its lights' `on` and its rooms' lights on. A light follows only
 * the readings of its own values: the one its row names it by and, from Home API 2.16, the level its row names. The
 * Home box names a light by its switch where it has one, and then only that switch moves it: a level it remembers while
 * off never turns it on. A light named by its level has no switch and follows its level. Any other value of the device,
 * of its channel or not (another endpoint's switch or level, a battery's percentage), never moves it.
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
    // A live value carries no freshness verdict. Recheck a changed contact with the box.
    const { changed: _previousChange, ...rest } = v;
    return v.fresh !== undefined && (v.reading?.kind === 'open' || reading?.kind === 'open')
      ? { ...rest, reading, fresh: false }
      : { ...rest, reading };
  });
  const delta = new Map<string, number>();
  let changedLights = false;
  const lights = view.lights.map((l) => {
    const levelId = l.level?.value;
    if (!byValue.has(l.value) && !(levelId !== undefined && byValue.has(levelId))) return l;
    const byLevel = l.level
      ? levelId === l.value
      : dashLightPart(
          l.value,
          values.find((v) => v.value === l.value),
        ) === 'level';
    const on = byValue.has(l.value) ? lightOn(byValue.get(l.value), byLevel) : null;
    // From 2.16 a light's row carries its level, which its own value's readings move.
    const level =
      l.level && levelId !== undefined && byValue.has(levelId)
        ? levelNow(l.level, byValue.get(levelId))
        : l.level;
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

/**
 * A scene, All off or a sensor update changes readings, not access to the page. Active pages can
 * keep their confirmed controls while they check those readings. Inactive pages must check on return.
 * Access, layout and connection changes still invalidate the full dashboard.
 */
export function refreshDashboardReadings(qc: QueryClient, page?: QueryKey): void {
  const match = { queryKey: page ?? DASHBOARD, exact: page !== undefined };
  void qc.invalidateQueries({ ...match, type: 'inactive', refetchType: 'none' });
  void qc.refetchQueries({ ...match, type: 'active' });
}

/** New readings of values, into every dashboard read in the cache. */
export function patchDashboardReadings(
  qc: QueryClient,
  changes: readonly { value: string; reading: Reading | null }[],
): void {
  if (changes.length === 0) return;
  for (const [key, old] of qc.getQueriesData<DashboardView>({ queryKey: DASHBOARD })) {
    if (!old) continue;
    const next = dashboardWithReadings(old, changes);
    if (next === old) continue;
    // A sensor update cannot confirm a page after a failed refresh or a change of access.
    putQueryData(qc, key, next);
    if (next.values.some((v, i) => v !== old.values[i] && v.reading?.kind === 'open' && v.fresh === false))
      refreshDashboardReadings(qc, key);
  }
}
