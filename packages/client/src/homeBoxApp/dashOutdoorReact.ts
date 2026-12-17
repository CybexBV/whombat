/**
 * What a dashboard's garden watering and alarm widgets read and ask, shared by the web and the phone (`dashOutdoor.ts`
 * draws them). Watering reads the water workflow's summary, runs, queue and history, and sends only the controls the
 * workflow offers the person now; the alarm card only reads: arming and disarming stay in the alarm's own card.
 */
import type { WorkflowsOutput } from '@whombat/home-api/v2';
import { useCallback, useMemo, useState } from 'react';
import type { HomeViewOptions } from '../homeBox/when';
import { useHomeAlarm } from './alarmReact';
import { homeAppErrorText } from './api';
import {
  DASH_GARDEN_PARTS,
  type DashAlarmView,
  type DashGardenView,
  type DashGardenZone,
  type DashOutdoorPlace,
  dashAlarmCardView,
  dashGardenView,
  dashOutdoorWords,
} from './dashOutdoor';
import {
  homeWorkflowControlInput,
  homeWorkflowControlRefusalText,
  homeWorkflowRequest,
} from './workflowsControls';
import {
  type HomeWorkflowControlState,
  useHomeWorkflowControl,
  useHomeWorkflowsPart,
  useHomeWorkflowsSummary,
} from './workflowsReact';

/** What a control's outcome says on the card, once; null while there is nothing to say. */
export function dashGardenNotice(
  state: HomeWorkflowControlState,
  o: HomeViewOptions,
): { text: string; alert: boolean } | null {
  const w = dashOutdoorWords(o.locale).garden;
  switch (state.status) {
    case 'done':
      return { text: w.done, alert: false };
    case 'refused':
      return { text: homeWorkflowControlRefusalText(state.why, o), alert: true };
    case 'lost':
      return { text: w.lost, alert: true };
    case 'failed':
      return { text: homeAppErrorText(state.error, o), alert: true };
    default:
      return null;
  }
}

/**
 * Garden watering for the card. `enabled` false (a preview in the editor) reads nothing more and sends nothing.
 */
export function useDashGarden(place: DashOutdoorPlace, o: HomeViewOptions, enabled = true) {
  const opts = {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
    enabled,
  };
  const sum = useHomeWorkflowsSummary(place.app, 'water', opts);
  const parts = { ...opts, enabled: enabled && !!sum.summary && sum.summary.setup !== 'none' };
  const runs = useHomeWorkflowsPart(place.app, 'water', DASH_GARDEN_PARTS[0], parts);
  const queue = useHomeWorkflowsPart(place.app, 'water', DASH_GARDEN_PARTS[1], parts);
  const history = useHomeWorkflowsPart(place.app, 'water', DASH_GARDEN_PARTS[2], parts);
  const control = useHomeWorkflowControl(place.app, {
    box: place.box,
    session: place.session,
    revision: sum.summary?.revision ?? null,
  });
  const pages = useMemo(
    () => [runs.pages, queue.pages, history.pages].flatMap((p) => (p ?? []) as readonly WorkflowsOutput[]),
    [runs.pages, queue.pages, history.pages],
  );
  const view: DashGardenView = useMemo(
    () =>
      dashGardenView({
        access: sum.access,
        summary: sum.summary,
        pages,
        loading: sum.loading,
        failed: !!sum.error,
        now: sum.now,
        o,
      }),
    [sum.access, sum.summary, pages, sum.loading, sum.error, sum.now, o],
  );
  const read = 'revision' in view ? view : null;
  const revision = read?.revision ?? null;
  const live = enabled && place.connected && revision !== null;
  const { send } = control;

  const simulate = useCallback(
    (zone: DashGardenZone) => {
      if (!live || revision === null || !zone.run) return;
      const input = homeWorkflowControlInput(
        zone.run.view.offer,
        { length: zone.run.length },
        revision,
        homeWorkflowRequest(),
      );
      if (input) void send(zone.run.view.key, input);
    },
    [live, revision, send],
  );
  const stop = read?.stop ?? null;
  const stopAll = useCallback(() => {
    // Stopping all watering is safe from anywhere and takes no review.
    if (!live || revision === null || !stop) return;
    const input = homeWorkflowControlInput(stop.offer, {}, revision, homeWorkflowRequest());
    if (input) void send(stop.key, input);
  }, [live, revision, stop, send]);

  return {
    view,
    /** Controls may be used now: connected, read, and not a preview. */
    live,
    sending: control.sending,
    notice: dashGardenNotice(control.state, o),
    dismiss: control.dismiss,
    noGrant: control.noGrant,
    simulate,
    stopAll,
    readAgain: sum.readAgain,
  };
}

/** The alarm's status for the card, one partition at a time; it reads only. */
export function useDashAlarm(place: DashOutdoorPlace, o: HomeViewOptions, enabled = true) {
  const alarm = useHomeAlarm(place.app, { ...place, enabled });
  const [partition, setPartition] = useState<string | null>(null);
  const view: DashAlarmView = useMemo(
    () =>
      dashAlarmCardView({
        access: alarm.access,
        status: alarm.status,
        loading: alarm.loading,
        failed: !!alarm.error,
        partition,
        now: alarm.now,
        o,
      }),
    [alarm.access, alarm.status, alarm.loading, alarm.error, partition, alarm.now, o],
  );
  return { view, choose: setPartition, readAgain: alarm.readAgain, reading: alarm.reading };
}
