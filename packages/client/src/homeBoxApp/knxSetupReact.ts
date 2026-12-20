/** One form per open Home session on web and phone. No mutation retries or persisted drafts. */
import { type QueryClient, replaceEqualDeep, useQueryClient } from '@tanstack/react-query';
import { HOME_KNX_MAPPING_MINOR, type HomeRole, KNX_MAPPING_BATCH } from '@whombat/home-api/v2';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnection, HomeConnectionState } from './connection';
import { readEtsProject } from './etsProject';
import type { HomeMoveFileSource } from './homeMoveFile';
import {
  type KnxSetupDraft,
  type KnxSetupReview,
  type KnxSetupRow,
  type KnxSetupState,
  knxSetupSupported,
} from './knxSetup';
import {
  findKnxInterfaces,
  type KnxApproval,
  type KnxResult,
  readKnxFeedback,
  readKnxStatus,
  reviewKnxInterface,
  reviewKnxMapping,
} from './knxSetupCalls';
import {
  blankLight,
  canCheckFeedback,
  checkLights,
  connected,
  editLight,
  mappedGroups,
  verifiedLight,
} from './knxSetupForm';
import { useHomeConnectionState } from './reactBase';

export interface KnxSetupHome {
  box: string;
  connection: HomeConnection;
  role: HomeRole | null;
}

function empty(access: KnxSetupState['access']): KnxSetupState {
  return {
    access,
    busy: null,
    notice: null,
    status: null,
    rooms: [],
    found: [],
    lastScanAt: null,
    address: '',
    draft: null,
    projectProblem: null,
    issues: [],
    feedback: null,
    review: null,
  };
}

/** Compare the reviewed fields independently of the order in which Home returned them. */
function unchanged(previous: unknown, fresh: unknown) {
  return replaceEqualDeep(previous, fresh) === previous;
}

function sameRoom(before: KnxSetupState, after: KnxSetupState, id: string | null) {
  if (id === null) return true;
  const previous = before.rooms.filter((room) => room.id === id);
  const fresh = after.rooms.filter((room) => room.id === id);
  return previous.length === 1 && unchanged(previous, fresh);
}

function sameGateway(before: KnxSetupState, after: KnxSetupState, address: string, name: string | null) {
  if (name === null) return after.address.trim() === address;
  const original = before.found.filter((item) => item.address === address);
  const picked = original[0];
  if (!picked || original.length !== 1 || picked.name !== name) return false;
  const matches = after.found.filter((item) => item.id === picked.id || item.address === address);
  const fresh = matches[0];
  return (
    matches.length === 1 &&
    fresh?.id === picked.id &&
    fresh.address === address &&
    fresh.name === name &&
    fresh.hardwareId === picked.hardwareId &&
    fresh.port === picked.port &&
    fresh.model === picked.model &&
    fresh.state === picked.state
  );
}

/** The revision covers saved bindings, but not tunnel health, verification or the reading itself.
 * A live read can preserve what the person saw. It must never supply new evidence for a review. */
function revalidate(before: KnxSetupState, after: KnxSetupState) {
  const { status, review, feedback } = before;
  const fresh = after.status;
  if (
    !status ||
    !fresh ||
    fresh.revision !== status.revision ||
    fresh.interface !== status.interface ||
    fresh.tunnel !== status.tunnel
  )
    return { feedback: null, review: null };
  const light = status.lights.find((row) => row.device === feedback?.device);
  const point = fresh.lights.find((row) => row.device === feedback?.device);
  const observed =
    feedback &&
    connected(fresh) &&
    canCheckFeedback(light) &&
    sameRoom(before, after, light.room) &&
    unchanged(light, point) &&
    unchanged(feedback, after.feedback)
      ? feedback
      : null;
  let keep = false;
  if (review?.kind === 'interface') {
    keep = review.previous === fresh.interface && sameGateway(before, after, review.address, review.name);
  } else if (review?.kind === 'add' && connected(fresh) && after.draft) {
    const { change } = checkLights(after.draft, after.rooms, fresh);
    keep = unchanged(review, change) && review.lights.every((row) => sameRoom(before, after, row.room));
  } else if (review?.kind === 'enable') {
    keep = review.feedback === observed && unchanged(review.light, verifiedLight(after, review.light.device));
  }
  return { feedback: observed, review: keep ? review : null };
}

function setupForm(
  box: string | undefined,
  connection: HomeConnection | null,
  open: HomeConnectionState,
  role: HomeRole | null,
  qc: QueryClient,
) {
  const session = connection?.session();
  const start = session?.state();
  const access =
    !session ||
    session.box !== box ||
    connection?.box !== box ||
    open.phase !== 'open' ||
    start?.state !== 'open' ||
    start.you.person !== open.you.person
      ? 'offline'
      : (role !== 'owner' && role !== 'admin') || start.you.role !== role || open.you.role !== role
        ? 'forbidden'
        : open.api.major !== 2 ||
            open.api.minor < HOME_KNX_MAPPING_MINOR ||
            start.api.major !== 2 ||
            start.api.minor < HOME_KNX_MAPPING_MINOR
          ? 'unsupported'
          : 'checking';
  let state = empty(access);
  let approval: (KnxApproval & { shown: KnxSetupState }) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let run = 0;
  // Keep the change pending until a complete read covers it, even if an edit cancels a preview.
  let pendingChanges = 0;
  const listeners = new Set<() => void>();

  function current() {
    if (
      !active ||
      access !== 'checking' ||
      start?.state !== 'open' ||
      !session ||
      connection?.session() !== session ||
      connection.state() !== open
    )
      return false;
    const now = session.state();
    return (
      now.state === 'open' &&
      now.you.person === start.you.person &&
      now.you.role === role &&
      now.way === start.way &&
      now.route === start.route &&
      now.api.major === 2 &&
      now.api.minor >= HOME_KNX_MAPPING_MINOR
    );
  }

  function publish(patch: Partial<KnxSetupState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function clearApproval() {
    clearTimeout(timer);
    approval = null;
  }

  function finishLiveRead(patch: Partial<KnxSetupState>) {
    const { feedback, review } = revalidate(state, { ...state, ...patch });
    const expired = approval && Date.now() >= approval.expires;
    if (expired || approval?.review !== review) clearApproval();
    const notice =
      expired || state.notice === 'expired' ? 'expired' : state.review && !approval ? 'stale' : null;
    publish({
      ...patch,
      busy: null,
      feedback,
      review: approval?.review ?? null,
      notice: patch.access === 'ready' ? (patch.notice ?? notice) : null,
    });
  }

  function edit(patch: Partial<KnxSetupState>) {
    const refreshing = state.busy === 'refresh';
    if (
      !current() ||
      state.access !== 'ready' ||
      (state.busy && !refreshing && state.busy !== 'preview' && state.busy !== 'file')
    )
      return;
    // Keep checking permissions and status even when a late keystroke or cancellation reaches us.
    if (!refreshing) run++;
    clearApproval();
    publish({
      review: null,
      notice: null,
      busy: refreshing ? 'refresh' : null,
      issues: [],
      projectProblem: null,
      ...patch,
    });
    if (pendingChanges) void refreshLive();
  }

  async function load(api: HomeAppApi, device?: string): Promise<KnxResult> {
    if (start?.state !== 'open') return empty('offline');
    const connectors = await api.call('connectors', {});
    if (!knxSetupSupported(start.api, connectors, role)) return empty('unsupported');
    const [setup, overview, discovery] = await Promise.all([
      device
        ? readKnxFeedback(api, device)
        : readKnxStatus(api).then((status) => ({ status, feedback: null })),
      api.call('overview', {}),
      findKnxInterfaces(api).catch((error) => {
        const code = homeAppError(error)?.code;
        if (code === 'not_allowed' || code === 'unknown_call') throw error;
        return null;
      }),
    ]);
    const status = setup.status ?? (await readKnxStatus(api));
    const rooms = overview.floors.flatMap((floor) =>
      floor.rooms.map(({ id, name }) => ({ id, name, floor: floor.name })),
    );
    const changed = state.status && state.status.revision !== status.revision;
    const reset =
      state.status &&
      (state.status.interface !== status.interface || (changed && state.draft?.source === 'ets'));
    return {
      access: 'ready',
      status,
      rooms,
      ...(reset && { draft: null }),
      feedback: setup.feedback ?? null,
      notice: !discovery ? 'scan_failed' : reset && state.draft ? 'stale' : null,
      found: discovery?.found ?? [],
      lastScanAt: discovery?.lastScanAt ?? null,
    };
  }

  /** Only a live refresh can retain a review. Keep it visible but block confirmation until all
   * checks finish. Check the session and operation again at each page and just before a send. */
  async function perform(
    busy: NonNullable<KnxSetupState['busy']>,
    work: (api: HomeAppApi, still: () => boolean) => Promise<KnxResult>,
    live = false,
  ) {
    if (!current() || !session || state.busy === 'apply') return;
    if (busy !== 'refresh' && (state.access !== 'ready' || state.busy)) return;
    if (!live) clearApproval();
    pendingChanges = 0;
    const mine = ++run;
    const still = () => mine === run && current();
    let interrupted = false;
    let applying = busy === 'apply';
    const home: HomeAppApi = {
      async call(name, input) {
        if (!still()) throw new Error('Closed KNX form');
        if (applying && pendingChanges) {
          interrupted = true;
          throw new Error('KNX setup changed before saving');
        }
        return session.call(name, input);
      },
    };
    if (live) publish({ busy });
    else
      publish({
        busy,
        review: null,
        issues: [],
        notice: null,
        projectProblem: null,
        ...((busy === 'feedback' || busy === 'refresh' || busy === 'apply') && { feedback: null }),
      });
    let result: KnxResult;
    try {
      result = await work(home, still);
    } catch (error) {
      if (!still()) return;
      const code = homeAppError(error)?.code;
      if (code === 'not_allowed') result = empty('forbidden');
      else if (code === 'unknown_call') result = empty('unsupported');
      else if (busy === 'refresh') result = empty('failed');
      else if (busy === 'apply') result = { notice: interrupted ? 'stale' : 'lost', reload: true };
      else if (busy === 'file') result = { projectProblem: 'unreadable' };
      else result = { notice: busy === 'scan' ? 'scan_failed' : 'failed' };
    }
    if (!still()) return;
    let { approval: offered, reload, ...patch } = result;
    if (live) return finishLiveRead(patch);
    if (reload || (pendingChanges && !patch.access)) {
      // An event can overtake a preview, a feedback read or the read after saving. Only repeat
      // reads. Never repeat the preview or send the change again.
      applying = false;
      const before = { ...state, ...patch, review: offered?.review ?? null };
      let fresh: KnxResult;
      let reading: number;
      do {
        reading = pendingChanges;
        fresh = await load(home, reload ? undefined : before.feedback?.device).catch((error) =>
          empty(homeAppError(error)?.code === 'not_allowed' ? 'forbidden' : 'failed'),
        );
        if (!still()) return;
      } while (reading !== pendingChanges && fresh.access === 'ready');
      pendingChanges = 0;
      if (reload) {
        publish({
          ...fresh,
          busy: null,
          notice:
            patch.notice === 'saved' && fresh.status && fresh.status.interface !== patch.address
              ? 'stale'
              : (patch.notice ?? fresh.notice ?? null),
          ...(patch.notice === 'added' || patch.notice === 'lost' ? { draft: null } : {}),
          ...(patch.notice === 'saved' ? { address: '' } : {}),
        });
        return;
      }
      const { feedback, review } = revalidate(before, { ...before, ...fresh });
      if (!review) offered = undefined;
      patch = {
        ...patch,
        ...fresh,
        feedback,
        notice: fresh.notice ?? (before.review && !review ? 'stale' : patch.notice),
      };
    }
    if (offered) {
      const wait = offered.expires - Date.now();
      if (!(wait > 0)) return publish({ ...patch, busy: null, notice: 'expired' });
      const held = { ...offered, shown: { ...state, ...patch, review: offered.review } };
      approval = held;
      timer = setTimeout(() => {
        if (current() && approval === held) edit({ notice: 'expired' });
      }, wait);
    }
    publish({ ...patch, busy: null, review: offered?.review ?? null });
  }

  const refresh = () => perform('refresh', (home) => load(home));
  const refreshLive = () => perform('refresh', (home) => load(home, state.feedback?.device), true);

  /** Capture the review from the render that owned this button. Consume it before the first await. */
  async function confirm(review: KnxSetupReview | null) {
    const held = approval;
    if (!held || held.review !== review || !current() || state.busy) return;
    if (Date.now() >= held.expires) return edit({ notice: 'expired' });
    if (revalidate(held.shown, state).review !== review) return edit({ notice: 'stale' });
    await perform('apply', async (home, still) => {
      try {
        const notice = await held.apply(home);
        return {
          notice,
          reload: true,
          ...(notice === 'saved' && held.review.kind === 'interface' && { address: held.review.address }),
        };
      } finally {
        if (still()) {
          for (const call of [
            'discovery',
            'connectors',
            'connectors.directory',
            'overview',
            'devices',
            'device',
            'room',
            'sources',
            'settings',
          ])
            void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
        }
      }
    });
  }

  function changeDraft(draft: KnxSetupDraft | null) {
    edit({ draft, feedback: null });
  }

  const actions = {
    refresh,
    scan: () => perform('scan', (home) => findKnxInterfaces(home, true)),
    setAddress: (address: string) => edit({ address }),
    async previewInterface(id?: string) {
      const { status, address, found, draft } = state;
      if (!status || draft) return;
      const item = id === undefined ? undefined : found.find((row) => row.id === id);
      if (id !== undefined && !item) return edit({ notice: 'stale' });
      return perform('preview', (home) =>
        reviewKnxInterface(home, status, item?.address ?? address.trim(), item),
      );
    },
    startManual() {
      if (connected(state.status) && !state.draft)
        changeDraft({ source: 'manual', rows: [blankLight()], candidates: [], skipped: 0 });
    },
    async pickProject(pick: () => Promise<HomeMoveFileSource | null>) {
      const { status } = state;
      if (!connected(status) || state.draft) return;
      return perform('file', async (_, still) => {
        const file = await pick();
        if (!file || !still()) return {};
        const project = await readEtsProject(file, [...mappedGroups(status).keys()]);
        if (!project.ok) return { projectProblem: project.problem };
        const { candidates, skipped } = project;
        return { draft: { source: 'ets', rows: [blankLight()], candidates, skipped }, feedback: null };
      });
    },
    addRow() {
      const { draft } = state;
      if (draft && draft.rows.length < KNX_MAPPING_BATCH)
        changeDraft({ ...draft, rows: [...draft.rows, blankLight()] });
    },
    editRow(index: number, patch: Partial<KnxSetupRow>) {
      if (state.draft) changeDraft(editLight(state.draft, index, patch));
    },
    removeRow(index: number) {
      const { draft } = state;
      if (!draft) return;
      const rows = draft.rows.filter((_, i) => i !== index);
      changeDraft(rows.length ? { ...draft, rows } : null);
    },
    cancelDraft: () => changeDraft(null),
    async previewAdd() {
      const { draft, status, rooms } = state;
      if (!draft || !connected(status)) return;
      const { change, issues } = checkLights(draft, rooms, status);
      if (!change) return edit({ issues, notice: 'conflict' });
      return perform('preview', (home) => reviewKnxMapping(home, status.revision, change));
    },
    async refreshFeedback(device: string) {
      const { status } = state;
      if (
        state.draft ||
        !connected(status) ||
        !canCheckFeedback(status.lights.find((row) => row.device === device))
      )
        return;
      return perform('feedback', async (home) => {
        const result = await readKnxFeedback(home, device);
        if (result.status && result.status.revision !== status.revision)
          return { notice: 'stale', reload: true };
        return result;
      });
    },
    async previewEnable(device: string) {
      const { status, feedback } = state;
      const light = verifiedLight(state, device);
      if (!status || !feedback || !light) return;
      return perform('preview', (home) =>
        reviewKnxMapping(home, status.revision, { kind: 'enable', light, feedback }),
      );
    },
  };

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      active = true;
      if (!current()) return;
      void refresh();
      const off = connection?.onLive((event) => {
        const what = event.type === 'message' && event.message.kind === 'changed' ? event.message.what : [];
        const reset = event.type === 'read_again' || what.includes('you');
        if (!reset && !what.some((kind) => kind === 'devices' || kind === 'settings' || kind === 'rooms'))
          return;
        if (!current()) {
          // A role or session change can arrive before React replaces this form.
          run++;
          clearApproval();
          const now = session?.state();
          publish(empty(now?.state === 'open' && now.you.role !== role ? 'forbidden' : 'offline'));
          return;
        }
        if (state.busy === 'apply' || (!reset && (state.busy === 'preview' || state.busy === 'feedback'))) {
          pendingChanges++;
        } else if (reset) void refresh();
        else void refreshLive();
      });
      return () => {
        active = false;
        run++;
        clearApproval();
        off?.();
      };
    },
    actions,
    confirm,
    cancelReview(review: KnxSetupReview | null) {
      if (review === state.review) edit({});
    },
  };
}

/** Mount only for the open setup. The screens pass their HomeBoxHere or null when hidden. */
export function useKnxSetup(here: KnxSetupHome | null) {
  const box = here?.box;
  const connection = here?.connection ?? null;
  const role = here?.role ?? null;
  const open = useHomeConnectionState(connection);
  const qc = useQueryClient();
  const form = useMemo(() => setupForm(box, connection, open, role, qc), [box, connection, open, role, qc]);
  useEffect(() => form.start(), [form]);
  const state = useSyncExternalStore(form.subscribe, form.snapshot, form.snapshot);
  return {
    ...state,
    ...form.actions,
    canMap: connected(state.status),
    canAddRow: !!state.draft && state.draft.rows.length < KNX_MAPPING_BATCH,
    canEnable: (device: string) => !state.busy && !state.review && !!verifiedLight(state, device),
    confirm: () => form.confirm(state.review),
    cancelReview: () => form.cancelReview(state.review),
  };
}

export type KnxSetup = ReturnType<typeof useKnxSetup>;
