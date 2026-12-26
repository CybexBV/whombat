/** One screen, one sealed session. The guide and all unsaved names live outside the query cache. */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import {
  ConnectorsGuideInput,
  type ConnectorsGuideOutput,
  HOME_CONNECTOR_SETUP_MINOR,
  type HomeRole,
  HUE_BUTTON_SECONDS,
  HUE_FAMILY,
} from '@whombat/home-api/v2';
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { HomeAppSession } from '../homeBox/v2/session';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnection, HomeConnectionState } from './connection';
import type { ConnectorQuestionStart } from './connectorQuestion';
import { HUE_ASK_EVERY_MS } from './deviceSetup';
import type { HomeConnectorDraft } from './homeQuestion';
import {
  type HueGuideHome,
  type HueGuidePending,
  type HueGuideReview,
  type HueGuideSelection,
  type HueGuideWords,
  hueGuidePendingForDraft,
  hueGuideSupported,
} from './hueGuide';
import {
  beginHue,
  followHue,
  type Guide,
  type HueRequest,
  resumeHue,
  sendHue,
  validHueReply,
} from './hueGuideCalls';
import { hueChanges, huePlaceQuestion, hueSuggestedReview, readHueReview } from './hueGuideReview';
import { useHomeConnectionState } from './reactBase';

type Access = keyof HueGuideWords['access'];
type Notice = keyof HueGuideWords['notice'];
interface State {
  access: Access;
  busy: keyof HueGuideWords['busy'] | null;
  notice: Notice | null;
  guide: Guide | null;
  recovery: 'start' | 'resume' | 'retry' | null;
  review: HueGuideReview | null;
  added?: readonly { id: string; name: string }[];
  question: ConnectorQuestionStart | null;
}

function empty(access: Access): State {
  return { access, busy: null, notice: null, guide: null, recovery: null, review: null, question: null };
}

function phaseOf({ guide, recovery }: State) {
  if (recovery) return 'failed';
  if (!guide) return 'idle';
  if (guide.state !== 'step') return guide.state;
  if (guide.step.kind === 'confirm' || guide.step.kind === 'press_button') return guide.step.kind;
  return 'wait';
}

function identity(guide: Guide) {
  return { setup: guide.setup, revision: guide.revision };
}

/** Even when the device clock is behind Home, one approval lasts at most one button window. */
function buttonDeadline(until: string) {
  return Math.min(Date.parse(until), Date.now() + HUE_BUTTON_SECONDS * 1000);
}

function hueForm(
  box: string | undefined,
  connection: HomeConnection | null,
  open: HomeConnectionState,
  session: HomeAppSession | null,
  role: HomeRole | null,
  draft: HomeConnectorDraft | null,
  qc: QueryClient,
) {
  const initial = session?.state();
  const here = box && connection ? { box, connection, role } : null;
  const person = initial?.state === 'open' ? initial.you.person : null;
  const way = initial?.state === 'open' ? initial.way : null;
  const route = initial?.state === 'open' ? initial.route : null;
  const access: Access =
    !here ||
    !session ||
    session.box !== box ||
    connection?.box !== box ||
    open.phase !== 'open' ||
    initial?.state !== 'open' ||
    open.you.person !== person ||
    open.route !== route
      ? 'offline'
      : (role !== 'owner' && role !== 'admin') || initial.you.role !== role || open.you.role !== role
        ? 'forbidden'
        : open.api.major !== 2 ||
            open.api.minor < HOME_CONNECTOR_SETUP_MINOR ||
            initial.api.major !== 2 ||
            initial.api.minor < HOME_CONNECTOR_SETUP_MINOR
          ? 'unsupported'
          : 'checking';
  let state = empty(access);
  let mounted = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop = false;
  let directory = false;
  let pending: HueGuidePending | null = null;
  let saved: HueGuideReview | null = null;
  let deadline = 0;
  const listeners = new Set<() => void>();

  function current() {
    if (
      !mounted ||
      access !== 'checking' ||
      !session ||
      connection?.session() !== session ||
      connection.state() !== open ||
      open.phase !== 'open' ||
      open.you.person !== person ||
      open.you.role !== role ||
      open.api.major !== 2 ||
      open.api.minor < HOME_CONNECTOR_SETUP_MINOR ||
      connection.box !== box ||
      session.box !== box
    )
      return false;
    const now = session.state();
    return (
      now.state === 'open' &&
      now.you.person === person &&
      now.you.role === role &&
      now.way === way &&
      now.route === route &&
      now.api.major === 2 &&
      now.api.minor >= HOME_CONNECTOR_SETUP_MINOR
    );
  }

  function publish(patch: Partial<State>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function clear(access: Access) {
    clearTimeout(timer);
    generation++;
    pending = null;
    saved = null;
    stop = false;
    deadline = 0;
    publish(empty(access));
  }

  function invalidate(connected: boolean) {
    if (directory)
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'connectors.directory' }] });
    if (!connected) return;
    const calls = ['discovery', 'connectors', 'overview', 'devices', 'device', 'room', 'sources', 'settings'];
    for (const call of calls) void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
  }

  function failed(notice: Notice, recovery: State['recovery']) {
    clearTimeout(timer);
    saved = null;
    publish({ notice, recovery, busy: null, review: null, question: null });
  }

  function denied(error: unknown) {
    const code = homeAppError(error)?.code;
    if (code === 'not_allowed') clear('forbidden');
    else if (code === 'unknown_call') clear('unsupported');
    else return false;
    return true;
  }

  function calls(mine: number): HomeAppApi {
    const check = () => {
      if (!session || mine !== generation || !current()) throw new Error('Closed Hue setup');
      return session;
    };
    return {
      async call(name, input) {
        const answer = await check().call(name, input);
        check();
        return answer;
      },
    };
  }

  async function supported(api: HomeAppApi) {
    const connectors = await api.call('connectors', {});
    if (initial?.state !== 'open' || !hueGuideSupported(initial.api, connectors, role)) {
      clear('unsupported');
      return false;
    }
    directory = connectors.setup?.directory === true;
    return true;
  }

  async function load() {
    if (!current()) return;
    clear('checking');
    const mine = generation;
    try {
      if (await supported(calls(mine))) {
        if (mine === generation && current()) publish({ access: 'ready' });
      }
    } catch (error) {
      if (mine === generation && current() && !denied(error)) clear('failed');
    }
  }

  function schedule(guide: Guide) {
    if (guide.state === 'done' || guide.state === 'cancelled' || state.recovery === 'start') return;
    const expires = Date.parse(guide.expires);
    if (guide.state !== 'step' || !guide.until) {
      timer = setTimeout(
        () => {
          if (current() && state.guide === guide) failed('expired', 'start');
        },
        Math.max(0, expires - Date.now()),
      );
      return;
    }
    if (!deadline) deadline = buttonDeadline(guide.until);
    const left = deadline - Date.now();
    if (left <= 0) return failed('timed_out', 'resume');
    // A wait means one check is already in flight, possibly on a different device. Read its outcome.
    timer = setTimeout(
      () => {
        if (!current() || state.guide !== guide || state.busy || state.recovery) return;
        const input =
          guide.step.kind === 'wait' || Date.now() >= deadline
            ? ({ action: 'resume', setup: guide.setup } as const)
            : ({ action: 'check', ...identity(guide) } as const);
        void run(followHue(guide, input));
      },
      Math.min(left, HUE_ASK_EVERY_MS),
    );
  }

  async function connected(
    api: HomeAppApi,
    guide: Extract<Guide, { state: 'connected' }>,
    suggest: boolean,
    still: () => boolean,
  ) {
    if (!session || !here) return;
    publish({ guide, busy: 'review', review: null, question: null, recovery: null });
    let review: HueGuideReview;
    try {
      review = await readHueReview(api, guide);
    } catch (error) {
      if (!still() || denied(error)) return;
      publish({ busy: null, notice: 'review_failed' });
      return;
    }
    if (!still()) return;
    saved = review;
    let notice: Notice | null = null;
    if (suggest && draft) {
      try {
        review = await hueSuggestedReview(api, session, guide, review, draft);
      } catch (error) {
        if (!still() || denied(error)) return;
        notice = 'stale_draft';
      }
    }
    if (!still()) return;
    if (Date.parse(guide.expires) <= Date.now()) return failed('expired', 'start');
    const question =
      directory && (route === 'home_network' || route === 'own_link')
        ? huePlaceQuestion(here, session, guide, review)
        : null;
    publish({ busy: null, review, question, notice });
  }

  async function run(first: HueRequest, suggest = false): Promise<void> {
    if (!session || !current() || state.busy || state.access !== 'ready') return;
    const previous = state.guide;
    const action = first.input.action;
    if (!ConnectorsGuideInput.safeParse(first.input).success) return failed('changed', 'start');
    clearTimeout(timer);
    const mine = ++generation;
    const still = () => mine === generation && current();
    const api = calls(mine);
    const expired = () => Date.parse(previous?.expires ?? pending?.expires ?? '') <= Date.now();
    if (expired()) return failed('expired', 'start');
    stop = action === 'cancel';
    publish({ busy: action, notice: null });
    let request = first;
    let answer: ConnectorsGuideOutput;
    try {
      // Keep checks within the same approval. Re-read support for each new action.
      if (action !== 'check' && !(await supported(api))) return;
      if (!still()) return;
      if (suggest && !directory) return failed('stale_draft', 'start');
      if (first.input.action === 'finish' && first.input.changes && state.review?.suggested) {
        if (previous?.state !== 'connected' || !saved || !draft) return failed('stale_draft', 'resume');
        try {
          await hueSuggestedReview(api, session, previous, saved, draft);
        } catch (error) {
          if (still() && !denied(error)) {
            publish({ busy: null, review: saved, notice: 'stale_draft' });
            schedule(previous);
          }
          return;
        }
      }
      if (!still()) return;
      if (expired()) return failed('expired', 'start');
      try {
        answer = await sendHue(api, session, request.input);
      } catch (error) {
        if (!still() || denied(error)) return;
        if (!previous || action === 'resume') throw error;
        // A reply may be lost after the bridge or placements were saved. Never repeat the write.
        request = followHue(previous, { action: 'resume', setup: previous.setup });
        answer = await sendHue(api, session, request.input);
      }
    } catch (error) {
      if (!still() || denied(error)) return;
      invalidate(action === 'check' || action === 'finish');
      return failed(action === 'start' ? 'lost_start' : 'lost', action === 'start' ? 'start' : 'resume');
    }
    if (!still()) return;
    if (answer.state === 'refused') {
      // Resuming can take a review from another client, so a stale tab must wait for an explicit tap.
      invalidate(false);
      return failed(answer.problem, answer.recovery);
    }
    if (!validHueReply(request, answer)) return failed('changed', 'start');
    if (suggest && answer.state !== 'connected') return failed('stale_draft', 'start');
    if (answer.state !== 'done' && answer.state !== 'cancelled' && Date.parse(answer.expires) <= Date.now())
      return failed('expired', 'start');
    if (action !== 'check' || answer.state !== 'step')
      invalidate(answer.state === 'connected' || answer.state === 'done');
    pending = null;
    saved = null;
    if (answer.state !== 'step' || !answer.until) deadline = 0;
    if (answer.state === 'connected') {
      await connected(api, answer, suggest, still);
      if (still() && !state.recovery) {
        if (action === 'finish' && state.review) publish({ notice: 'review_again' });
        schedule(answer);
      }
      return;
    }
    const added =
      answer.state === 'done'
        ? (state.review?.devices ?? [])
            .filter((row) => answer.devices.includes(row.id))
            .map((row) => ({ id: row.id, name: row.name }))
        : [];
    publish({ guide: answer, busy: null, review: null, question: null, recovery: null, added });
    if (answer.state === 'failed') failed(answer.problem, answer.recovery);
    if (answer.state === 'step' && stop) {
      if (action === 'check' && answer.revision === previous?.revision && answer.step.kind === 'press_button')
        return run(followHue(answer, { action: 'cancel', ...identity(answer) }));
      return failed('lost', 'resume');
    }
    schedule(answer);
  }

  /** Every consequential tap belongs to the exact render that showed its review. */
  function view(shown: State) {
    const { access, busy, notice, guide, review, recovery } = shown;
    const phase = phaseOf(shown);
    const idle = () => current() && shown === state && access === 'ready' && !busy;
    const changes = review ? hueChanges(review) : null;
    const canFinish = phase === 'connected' && !busy && !!changes?.length;
    const canSkip = phase === 'connected' && !busy;
    // The bridge may report its lights after pairing. Never replace a review the person can edit.
    const showReviewRefresh =
      phase === 'connected' && (notice === 'review_failed' || review?.devices.length === 0);
    const canCancel =
      (!busy || busy === 'check') &&
      (phase === 'confirm' || phase === 'press_button' || phase === 'wait' || recovery === 'retry');

    function resume(row: HueGuidePending, suggest = false) {
      if (!idle() || phase !== 'idle') return;
      if (row.family !== HUE_FAMILY || Date.parse(row.expires) <= Date.now())
        return failed('expired', 'start');
      if (suggest && (!directory || !hueGuidePendingForDraft(here, [row], draft))) {
        publish({ notice: 'stale_draft' });
        return;
      }
      pending = { ...row };
      return run(resumeHue(row), suggest);
    }

    return {
      access,
      busy,
      notice,
      phase,
      recovery,
      review,
      added: phase === 'done' ? (shown.added ?? []) : [],
      target: guide?.target ?? null,
      until: guide?.state === 'step' ? guide.until : null,
      instruction:
        guide?.state !== 'step'
          ? null
          : guide.step.kind === 'confirm'
            ? guide.step.text
            : guide.step.kind === 'press_button'
              ? guide.step.where
              : guide.step.kind === 'wait'
                ? guide.step.label
                : null,
      canFinish,
      canSkip,
      showReviewRefresh,
      canCancel,
      question: !busy && !review?.suggested && changes?.length === 0 ? shown.question : null,
      refresh() {
        if (state === shown && access === 'failed') return load();
      },
      reset() {
        if (idle()) clear('ready');
      },
      begin(selection: HueGuideSelection) {
        if (!idle() || phase !== 'idle') return;
        const request = beginHue(selection);
        if (!request || !ConnectorsGuideInput.safeParse(request.input).success) {
          publish({ notice: 'address' in selection ? 'invalid_address' : 'changed' });
          return;
        }
        return run(request);
      },
      resume: (row: HueGuidePending) => resume(row),
      prefill: (row: HueGuidePending) => resume(row, true),
      recover() {
        if (!idle() || (recovery !== 'resume' && !showReviewRefresh)) return;
        if (guide) return run(followHue(guide, { action: 'resume', setup: guide.setup }));
        if (pending) return run(resumeHue(pending));
      },
      approve() {
        if (idle() && guide && phase === 'confirm')
          return run(followHue(guide, { action: 'approve', understood: true, ...identity(guide) }));
      },
      retry() {
        if (idle() && guide && recovery === 'retry')
          return run(followHue(guide, { action: 'retry', ...identity(guide) }));
      },
      cancel() {
        if (!canCancel || !current() || !guide || state.guide !== guide || state.recovery !== recovery)
          return;
        if (state.busy === 'check') {
          stop = true;
          publish({ busy: 'cancel' });
        } else if (!state.busy) return run(followHue(guide, { action: 'cancel', ...identity(guide) }));
      },
      edit(id: string, patch: { name?: string; room?: string | null }) {
        const now = state.review;
        if (
          !current() ||
          !now ||
          review?.suggested !== now.suggested ||
          state.busy ||
          state.guide !== guide ||
          !now.devices.some((d) => d.id === id)
        )
          return;
        const devices = now.devices.map((d) =>
          d.id !== id
            ? d
            : {
                ...d,
                name: patch.name ?? d.name,
                room: patch.room === undefined ? d.room : patch.room,
              },
        );
        const updated = { ...now, devices };
        publish({ review: updated, notice: hueChanges(updated) ? null : 'invalid_placement' });
      },
      discard() {
        if (idle() && review?.suggested && saved) publish({ review: saved, notice: null });
      },
      skip() {
        if (idle() && canSkip && guide)
          return run(followHue(guide, { action: 'finish', ...identity(guide) }));
      },
      finish() {
        if (idle() && canFinish && guide && changes)
          return run(followHue(guide, { action: 'finish', changes, ...identity(guide) }));
      },
    };
  }

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    mount() {
      mounted = true;
      if (current()) void load();
      return () => {
        mounted = false;
        generation++;
        clearTimeout(timer);
      };
    },
    view,
  };
}

/** Mount once for the current page. Losing the Home session or the in-memory Chat handoff drops every review. */
export function useHueGuide(here: HueGuideHome | null, draft?: HomeConnectorDraft | null) {
  const box = here?.box;
  const connection = here?.connection ?? null;
  const role = here?.role ?? null;
  const open = useHomeConnectionState(connection);
  const session = connection?.session() ?? null;
  const place = draft?.intent === 'place' ? draft : null;
  const qc = useQueryClient();
  const form = useMemo(
    () => hueForm(box, connection, open, session, role, place, qc),
    [box, connection, open, session, role, place, qc],
  );
  useLayoutEffect(() => form.mount(), [form]);
  const state = useSyncExternalStore(form.subscribe, form.snapshot, form.snapshot);
  return useMemo(() => form.view(state), [form, state]);
}

export type HueGuide = ReturnType<typeof useHueGuide>;

/** Display only. Home can still report a successful check after the button window closes. */
export function useHueButtonSeconds(until: string) {
  const end = useMemo(() => buttonDeadline(until), [until]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      const time = Date.now();
      setNow(time);
      // Tick when the displayed second changes, even after a delayed callback.
      const left = end - time;
      if (left > 0) timer = setTimeout(tick, left % 1000 || 1000);
    }
    tick();
    return () => clearTimeout(timer);
  }, [end]);
  return Math.max(0, Math.ceil((end - now) / 1000));
}
