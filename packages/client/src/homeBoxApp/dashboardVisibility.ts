import type { DashboardSection, DashboardView, MediaPlayerRow } from '@whombat/home-api/v2';

export type DashboardCondition = NonNullable<DashboardSection['showWhen']>;
export type DashboardConditions = Record<DashboardCondition, boolean | null>;

/** A missing contact, an unrelated switch or an old reading cannot establish that the house is closed. */
export function dashboardContacts(
  view: Pick<DashboardView, 'values'>,
  ids: readonly string[],
): boolean | null {
  if (!ids.length) return null;
  let unknown = false;
  for (const id of ids) {
    const v = view.values.find((v) => v.value === id);
    if (!v?.fresh || v.reading?.kind !== 'open') unknown = true;
    else if (v.reading.open) return true;
  }
  return unknown ? null : false;
}

/** Never hide a card based on an incomplete list or a player that stopped reporting. */
export function dashboardPlaying(
  rows: readonly Pick<MediaPlayerRow, 'fresh' | 'playback'>[] | null,
  more: boolean,
): boolean | null {
  if (!rows) return null;
  if (rows.some((r) => r.fresh && r.playback === 'playing')) return true;
  if (more || rows.some((r) => !r.fresh || r.playback === 'unknown')) return null;
  return false;
}

export function visibleOnDashboard(
  section: Pick<DashboardSection, 'showWhen'>,
  conditions: DashboardConditions,
) {
  return !section.showWhen || conditions[section.showWhen] !== false;
}

/** A disconnected or restored snapshot is useful for orientation but cannot give an all-clear. */
export function dashboardSnapshot(view: DashboardView): DashboardView {
  if (!view.forecast && !view.values.some((v) => v.fresh)) return view;
  return {
    ...view,
    ...(view.forecast ? { forecast: null } : {}),
    values: view.values.map((v) => (v.fresh ? { ...v, fresh: false } : v)),
  };
}

/** In the four-page layout a dedicated whole-home lighting band sits above the tabs.
 * Never move a mixed band, a labelled section or a user-ordered card later on the page. */
export function dashboardLightingBand(visible: readonly import('./dashboards').DashSectionView[]) {
  const first = visible.find((s) => s.kind !== 'greeting');
  return visible.some((s) => s.kind === 'widget') &&
    first?.kind === 'chips' &&
    !first.title &&
    first.tiles.length === 1 &&
    first.tiles[0]?.lights &&
    first.offs.every((o) => 'home' in o.off.where)
    ? first
    : null;
}

/** Only a complete set of negative answers can hide another widget. */
export function dashboardAny(states: readonly (boolean | null)[]): boolean | null {
  if (states.includes(true)) return true;
  return states.length && !states.includes(null) ? false : null;
}

/** A heading describes the visible rows below it and disappears with the last one. */
export function dashboardGroups(sections: import('./dashboards').DashSectionView[]) {
  return sections.filter((s, j) => {
    if (s.kind !== 'widget' || s.widget.kind !== 'heading') return true;
    const next = sections[j + 1];
    return !!next && !(next.kind === 'widget' && next.widget.kind === 'heading');
  });
}
