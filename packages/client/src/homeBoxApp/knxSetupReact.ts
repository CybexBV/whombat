/** One form per open Home session on web and phone. No mutation retries or persisted drafts. */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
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
  let approval: KnxApproval | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let run = 0;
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

  function invalidate() {
    run++;
    clearTimeout(timer);
    approval = null;
  }

  function edit(patch: Partial<KnxSetupState>) {
    if (
      !current() ||
      state.access !== 'ready' ||
      (state.busy && state.busy !== 'preview' && state.busy !== 'file')
    )
      return;
    invalidate();
    publish({ review: null, notice: null, busy: null, issues: [], projectProblem: null, ...patch });
  }

  async function load(api: HomeAppApi): Promise<KnxResult> {
    if (start?.state !== 'open') return empty('offline');
    const connectors = await api.call('connectors', {});
    if (!knxSetupSupported(start.api, connectors, role)) return empty('unsupported');
    const [status, overview, discovery] = await Promise.all([
      readKnxStatus(api),
      api.call('overview', {}),
      findKnxInterfaces(api).catch(() => null),
    ]);
    const rooms = overview.floors.flatMap((floor) =>
      floor.rooms.map(({ id, name }) => ({ id, name, floor: floor.name })),
    );
    const changed = state.status && state.status.revision !== status.revision;
    const reset = changed && (state.status?.interface !== status.interface || state.draft?.source === 'ets');
    return {
      access: 'ready',
      status,
      rooms,
      draft: reset ? null : state.draft,
      feedback: null,
      notice: !discovery ? 'scan_failed' : reset && state.draft ? 'stale' : null,
      found: discovery?.found ?? [],
      lastScanAt: discovery?.lastScanAt ?? null,
    };
  }

  /** Changing a field, refreshing, or leaving invalidates pending work. Check again at each page and
   * just before a send. A late reply cannot open a review, trigger another call or restore old rows. */
  async function perform(
    busy: NonNullable<KnxSetupState['busy']>,
    work: (api: HomeAppApi, still: () => boolean) => Promise<KnxResult>,
  ) {
    if (!current() || !session || state.busy === 'apply') return;
    if (busy !== 'refresh' && (state.access !== 'ready' || state.busy)) return;
    invalidate();
    const mine = run;
    const still = () => mine === run && current();
    const home: HomeAppApi = {
      async call(name, input) {
        if (!still()) throw new Error('Closed KNX form');
        return session.call(name, input);
      },
    };
    publish({
      busy,
      review: null,
      issues: [],
      notice: null,
      projectProblem: null,
      ...(busy === 'feedback' && { feedback: null }),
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
      else if (busy === 'apply') result = { notice: 'lost', reload: true };
      else if (busy === 'file') result = { projectProblem: 'unreadable' };
      else result = { notice: busy === 'scan' ? 'scan_failed' : 'failed' };
    }
    if (!still()) return;
    const { approval: offered, reload, ...patch } = result;
    if (reload) {
      const fresh = await load(home).catch(() => empty('failed'));
      if (!still()) return;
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
    if (offered) {
      const wait = offered.expires - Date.now();
      if (!(wait > 0)) return publish({ busy: null, notice: 'expired' });
      approval = offered;
      timer = setTimeout(() => {
        if (still() && approval === offered) edit({ notice: 'expired' });
      }, wait);
    }
    publish({ ...patch, busy: null, review: offered?.review ?? null });
  }

  const refresh = () => perform('refresh', load);

  /** Capture the review from the render that owned this button. Consume it before the first await. */
  async function confirm(review: KnxSetupReview | null) {
    const held = approval;
    if (!held || held.review !== review || !current() || state.busy) return;
    if (Date.now() >= held.expires) return edit({ notice: 'expired' });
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
        if (
          event.type === 'read_again' ||
          (event.message.kind === 'changed' &&
            event.message.what.some(
              (kind) => kind === 'devices' || kind === 'settings' || kind === 'rooms' || kind === 'you',
            ))
        )
          void refresh();
      });
      return () => {
        active = false;
        invalidate();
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
