import type { DashboardView } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef } from 'react';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import type { DashSectionView } from './dashboards';
import { dashboardContacts, dashboardPlaying, visibleOnDashboard } from './dashboardVisibility';
import { useHomeHealth } from './healthReact';
import { useHomeMedia } from './mediaReact';

/** Only the displayed page uses visibility rules. The editor always receives the full ordered list. */
export function useVisibleDashboardSections(
  raw: DashSectionView[],
  view: DashboardView,
  lightsOn: number | undefined,
  app: HomeAppApi,
  state: HomeConnectionState,
  preview = false,
) {
  const active = !preview && state.phase === 'open';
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
    if (!active || !raw.some((s) => s.showWhen)) return raw;
    const contacts = raw.flatMap((s) =>
      s.kind === 'widget' && s.widget.kind === 'open_now' ? s.widget.contacts : [],
    );
    const conditions = {
      lights_on: lightsOn === undefined ? null : lightsOn > 0,
      playing,
      contact: dashboardContacts(view, contacts),
      health: needsAttention,
    };
    return raw.filter((s) => {
      if (s.kind === 'widget') {
        const { widget } = s;
        if (
          widget.kind === 'open_now' &&
          widget.contacts.some((id) => dashboardContacts(view, [id]) === null)
        )
          return true;
        if ((widget.kind === 'health' || widget.kind === 'alarm') && unverified) return true;
      }
      return visibleOnDashboard(s, conditions);
    });
  }, [raw, view, lightsOn, active, playing, needsAttention, unverified]);
}
