import { isMoveDashboardValue, type MoveInRow } from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import type { DashLightView } from './dashboards';
import { homeMoveInRowView, homeMoveInTarget, homeMoveInWords, moveInReadOnlyReason } from './moveIn';

/**
 * Resolve an individual imported light for display. Only the owner's filtered migration.status query supplies
 * rows. Keep this out of aggregate controls: a room action must never send a batch of Home Assistant commands.
 * A dashboard-only row has no reading of its own. Offer separate on/off choices even when its last reading
 * was known, as nothing is watching Home Assistant for changes.
 */
export function homeMoveInLight(
  light: DashLightView,
  row: MoveInRow | undefined,
  o: HomeViewOptions = {},
): { light: DashLightView; via: string; throughHomeAssistant: boolean } | null {
  const ref = isMoveDashboardValue(light.key);
  if (!ref && !row?.controls.some((c) => c.via === 'home_assistant')) return null;
  const w = homeMoveInWords(o.locale).status;
  const bound = row && (ref ? row.dashboardValues : row.native?.values)?.includes(light.key) ? row : null;
  const shown = bound ? homeMoveInRowView(bound, 'owner', o) : null;
  const reason = bound && moveInReadOnlyReason(bound.reasons);
  const reading = bound?.reading?.reading;
  const level = reading?.kind === 'number' && reading.unit === '%' ? Math.round(reading.value) : null;
  const on = reading?.kind === 'on' ? reading.on : level !== null && level > 0;
  const power = bound?.controls.find((c) => c.control === 'power' && c.now);
  const dim = bound?.controls.find((c) => c.control === 'brightness' && c.now);
  const levelId = ref ? bound?.dashboardValues?.find((v) => v.endsWith('.level')) : light.dim?.value;
  const target = dim && levelId ? homeMoveInTarget(levelId) : null;
  const route = power ?? (target ? dim : null);
  return {
    light: {
      ...light,
      state: shown?.reading ? [shown.reading.value, shown.reading.line].join(' · ') : w.reading.none,
      on,
      level,
      switch: power ? homeMoveInTarget(light.key) : null,
      dim: target,
      dimmable: !!target,
    },
    throughHomeAssistant: route?.via === 'home_assistant',
    via: route ? w.control[route.via] : reason ? w.reasons[reason] : w.control.notNow,
  };
}
