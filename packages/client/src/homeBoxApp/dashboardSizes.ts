import type { DashboardSection, DashboardSectionKind } from '@whombat/home-api/v2';
import { DASH_TILE_ICONS, DASH_TILE_TONES, type DashTileIcon, type DashTileTone } from './dashControls';
/* Layout (from Home API 2.39) -------------------------------------------------------------------------------------- */

/** How wide a widget is on a larger screen, as the editor lists the choices. */
export type DashWidth = NonNullable<DashboardSection['width']>;
export const DASH_WIDTHS: readonly DashWidth[] = ['small', 'third', 'half', 'wide', 'full'];

/** The widths a kind may take: a tile small, half or full; a heading none, it always spans the page. */
export function dashWidthsFor(kind: DashboardSectionKind): readonly DashWidth[] {
  if (kind === 'heading') return [];
  if (kind === 'tile') return ['small', 'half', 'full'];
  return ['third', 'half', 'wide', 'full'];
}

/**
 * How wide a widget is drawn as far as its section alone says: its own width, else a tile small, a heading and a clock
 * full and any other widget half. The page's own drawing (`dashboardSectionWidth`) knows the older kinds' better.
 */
export function dashWidthOf(s: Pick<DashboardSection, 'kind' | 'width'>): DashWidth {
  if (s.kind === 'heading') return 'full';
  return s.width ?? (s.kind === 'tile' ? 'small' : s.kind === 'clock' ? 'full' : 'half');
}

/** A section of a page: the widgets after a heading up to the next one; `heading` -1 for those before any heading. */
export interface DashGroup {
  heading: number;
  title: string | null;
  members: number[];
}

/** A page's sections as its headings group them, in order; the widgets before the first heading come first. */
export function dashGroups(sections: readonly DashboardSection[]): DashGroup[] {
  const groups: DashGroup[] = [{ heading: -1, title: null, members: [] }];
  sections.forEach((s, i) => {
    if (s.kind === 'heading') groups.push({ heading: i, title: s.title, members: [] });
    else groups[groups.length - 1]?.members.push(i);
  });
  return groups;
}

/** The heading a widget is under, -1 when it is above every heading. */
export function dashGroupOf(sections: readonly DashboardSection[], index: number): number {
  for (let i = Math.min(index, sections.length) - 1; i >= 0; i--)
    if (sections[i]?.kind === 'heading') return i;
  return -1;
}

export type DashTileTap = NonNullable<Extract<DashboardSection, { kind: 'tile' }>['tap']>;
export const DASH_TILE_TAPS: readonly DashTileTap[] = ['control', 'details'];

/** A setting of a 2.39 widget, one at a time: the clock's format, a tile's look and tap, an alert's or filter's limit. */
export type DashSectionSet =
  | { hour12: boolean }
  | { icon: DashTileIcon }
  | { tone: DashTileTone }
  | { tap: DashTileTap }
  | { limit: number }
  | { minutes: number }
  | { watts: number }
  | { room: string | null };

/** The section with one setting changed; the section itself when it doesn't take it or the value is out of range. */
export function withSetting(s: DashboardSection, set: DashSectionSet): DashboardSection {
  if (s.kind === 'clock' && 'hour12' in set) return { ...s, hour12: set.hour12 };
  if (s.kind === 'tile') {
    if ('icon' in set && DASH_TILE_ICONS.includes(set.icon)) return { ...s, icon: set.icon };
    if ('tone' in set && DASH_TILE_TONES.includes(set.tone)) return { ...s, tone: set.tone };
    if ('tap' in set && DASH_TILE_TAPS.includes(set.tap)) return { ...s, tap: set.tap };
  }
  if (s.kind === 'alerts') {
    if ('limit' in set && Number.isFinite(set.limit) && set.limit >= 0 && set.limit <= 100)
      return { ...s, limit: set.limit };
    if ('minutes' in set && Number.isInteger(set.minutes) && set.minutes >= 0 && set.minutes <= 1440)
      return { ...s, minutes: set.minutes };
  }
  if (s.kind === 'power_filter') {
    if ('watts' in set && Number.isFinite(set.watts) && set.watts >= 0 && set.watts <= 10_000_000)
      return { ...s, watts: set.watts };
    if ('room' in set) {
      if (set.room) return { ...s, room: set.room };
      const { room: _gone, ...rest } = s;
      return rest;
    }
  }
  return s;
}
