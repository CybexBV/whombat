import { formatLocaleOf } from '@whombat/core/i18n';
import type { Overview } from '@whombat/home-api';
import {
  type DashboardSection,
  type DashboardView,
  HOME_DASHBOARD_LAYOUT_MINOR,
  HOME_DASHBOARD_WIDGETS_MINOR,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock } from '../homeBox/when';

/**
 * Whether a Home box speaks Home API 2.38's dashboards: fifteen more kinds of widget (`DASH_WIDGET_KINDS`) and Show when
 * on every widget.
 */
export function homeDashboardWidgetsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DASHBOARD_WIDGETS_MINOR;
}

export function homeDashboardLayoutSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DASHBOARD_LAYOUT_MINOR;
}
export const DASH_LAYOUT_KINDS = [
  'heading',
  'clock',
  'tile',
  'alerts',
  'power_filter',
  'statistics',
  'distribution',
  'timeline',
  'calendar',
  'list',
  'timers',
] as const satisfies readonly DashboardSection['kind'][];
/** All card kinds from Home API 2.38 and 2.39, in the order the widget library lists them after the older ones. */
export const DASH_WIDGET_KINDS = [
  'open_now',
  'favourites',
  'compare',
  'health',
  'media',
  'air',
  'activity',
  'camera',
  'holds',
  'weather',
  'alarm',
  'garden',
  'gauge',
  'colour_light',
  'usage',
  ...DASH_LAYOUT_KINDS,
] as const satisfies readonly DashboardSection['kind'][];
export type DashWidgetKind = (typeof DASH_WIDGET_KINDS)[number];

/** A section of a widget kind: each is drawn by its own card, from the section as it is kept. */
export type DashWidgetSection = Extract<DashboardSection, { kind: DashWidgetKind }>;

/** A sensor's room need not be a dashboard tile. Use the overview the screen already has for labels. */
export function dashboardWidgetRooms(view: DashboardView, overview: Pick<Overview, 'floors'> | null) {
  const names = new Map(view.rooms.map((r) => [r.room, r.name]));
  for (const floor of overview?.floors ?? []) for (const room of floor.rooms) names.set(room.id, room.name);
  return [...names].map(([room, name]) => ({ room, name }));
}

export function dashboardDateLine(o: HomeViewOptions) {
  const now = o.now ?? new Date();
  const day = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: o.timeZone,
  }).format(now);
  return [day, homeClock(now, o)].join(' · ');
}

/** In a saved layout only a leading full-width clock sits above navigation. */
export function dashboardClockBand(sections: readonly import('./dashboards').DashSectionView[]) {
  const first = sections.find((s) => s.kind !== 'greeting');
  return first?.kind === 'widget' && first.widget.kind === 'clock' && (!first.width || first.width === 'full')
    ? first
    : null;
}

export function dashboardClockText(now: Date, o: HomeViewOptions, hour12: boolean) {
  const locale = formatLocaleOf(o.locale);
  const options = { timeZone: o.timeZone };
  const date = new Intl.DateTimeFormat(locale, {
    ...options,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(now);
  const parts = new Intl.DateTimeFormat(locale, {
    ...options,
    hour: hour12 ? 'numeric' : '2-digit',
    minute: '2-digit',
    hourCycle: hour12 ? 'h12' : 'h23',
  }).formatToParts(now);
  const period = parts.find((p) => p.type === 'dayPeriod')?.value;
  const time = parts
    .filter((p) => p.type !== 'dayPeriod')
    .map((p) => p.value)
    .join('')
    .trim();
  return { date, time, period };
}
