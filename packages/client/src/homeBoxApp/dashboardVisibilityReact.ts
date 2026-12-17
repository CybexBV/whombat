import type { DashboardView } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import type { DashSectionView } from './dashboards';
import {
  dashboardAny,
  dashboardContacts,
  dashboardGroups,
  dashboardPlaying,
  visibleOnDashboard,
} from './dashboardVisibility';
import { dashAlertsActive, dashPowerActive, dashTileOn } from './dashControls';
import { useHomeHealth } from './healthReact';
import { useHomeMedia } from './mediaReact';

/** Only the displayed page uses visibility rules. The editor always receives the full ordered list. */
export function useVisibleDashboardSections(
  raw: DashSectionView[],
  view: DashboardView,
  lightsOn: number | undefined,
  app: HomeAppApi,
  state: HomeConnectionState,
) {
  const active = state.phase === 'open';
  // A hidden open-window alert must reappear when its time limit passes, even with no new reports.
  const timed = active && raw.some((s) => s.showWhen === 'alerts');
  const [checkedAt, setCheckedAt] = useState(() => new Date());
  useEffect(() => {
    if (!timed) return;
    setCheckedAt(new Date());
    const id = setInterval(() => setCheckedAt(new Date()), 30_000);
    return () => clearInterval(id);
  }, [timed]);
  const needHealth =
    active &&
    raw.some(
      (section) =>
        section.showWhen === 'health' ||
        (!!section.showWhen &&
          section.kind === 'widget' &&
          (section.widget.kind === 'health' || section.widget.kind === 'alarm')),
    );
  const needMedia = active && raw.some((section) => section.showWhen === 'playing');
  const health = useHomeHealth(app, needHealth);
  const media = useHomeMedia(app, {
    version: active ? state.api : null,
    role: active ? state.you.role : null,
    route: active ? state.route : null,
    connected: active,
    enabled: needMedia,
  });
  const playing = dashboardPlaying(media.rows, media.hasMore);
  const more = media.more;
  const requested = useRef<typeof media.rows>(null);
  useEffect(() => {
    if (!needMedia) requested.current = null;
    if (
      needMedia &&
      media.hasMore &&
      !media.reading &&
      playing !== true &&
      requested.current !== media.rows
    ) {
      requested.current = media.rows;
      more();
    }
  }, [needMedia, media.hasMore, media.reading, media.rows, more, playing]);
  const needsAttention =
    health.isError || !health.list
      ? null
      : health.list.counts.notResponding + health.list.counts.batteryLow + health.list.counts.unknown > 0;
  const unverified =
    health.isError || !health.list || health.list.counts.notResponding + health.list.counts.unknown > 0;
  return useMemo(() => {
    const now = checkedAt;
    if (!active || !raw.some((s) => s.showWhen)) return dashboardGroups(raw);
    const contacts = raw.flatMap((s) =>
      s.kind === 'widget' && s.widget.kind === 'open_now' ? s.widget.contacts : [],
    );
    const widgets = raw.flatMap((s) => (s.kind === 'widget' ? [s.widget] : []));
    const conditions = {
      alerts: dashboardAny(
        widgets.flatMap((w) => (w.kind === 'alerts' ? [dashAlertsActive(w, view, { now })] : [])),
      ),
      power: dashboardAny(
        widgets.flatMap((w) => (w.kind === 'power_filter' ? [dashPowerActive(w, view)] : [])),
      ),
      tile_on: dashboardAny(widgets.flatMap((w) => (w.kind === 'tile' ? [dashTileOn(w, view)] : []))),
      lights_on: lightsOn === undefined ? null : lightsOn > 0,
      playing,
      contact: dashboardContacts(view, contacts),
      health: needsAttention,
    };
    return dashboardGroups(
      raw.filter((s) => {
        if (s.kind === 'widget') {
          const { widget } = s;
          if (widget.kind === 'alerts' && dashAlertsActive(widget, view, { now }) === null) return true;
          if (
            widget.kind === 'open_now' &&
            widget.contacts.some((id) => dashboardContacts(view, [id]) === null)
          )
            return true;
          if ((widget.kind === 'health' || widget.kind === 'alarm') && unverified) return true;
        }
        return visibleOnDashboard(s, conditions);
      }),
    );
  }, [raw, view, lightsOn, active, playing, needsAttention, unverified, checkedAt]);
}
