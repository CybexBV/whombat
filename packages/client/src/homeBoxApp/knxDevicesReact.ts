/** One KNX device form per open Home session, on web and phone. Nothing is retried and no draft is kept. */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import {
  HOME_KNX_DEVICES_MINOR,
  type HomeRole,
  KNX_DEVICES_BATCH,
  KNX_LISTEN_SECONDS,
  type KnxHeard,
  type KnxMappedDevice,
  type KnxPoint,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnection, HomeConnectionState } from './connection';
import { type EtsGroup, readEtsGroups } from './etsProject';
import type { HomeMoveFileSource } from './homeMoveFile';
import {
  type KnxAddressField,
  type KnxButtonStart,
  type KnxDeviceRow,
  type KnxDevicesDraft,
  type KnxDevicesReview,
  type KnxDevicesState,
  type KnxDevicesWords,
  type KnxFinder,
  type KnxKeyRow,
  type KnxKind,
  type KnxPointRow,
  knxDevicesSupported,
  knxPointsIn,
  knxPointsToStop,
  knxTakenPoints,
} from './knxDevices';
import {
  type KnxDevicesApproval,
  type KnxDevicesRequest,
  type KnxDevicesResult,
  keepKnxReview,
  readKnxDevices,
  reviewKnxDevices,
  sameKnxDevice,
} from './knxDevicesCalls';
import {
  addKnxDevice,
  addKnxKey,
  addKnxPoint,
  checkKnxDevices,
  editKnxDevice,
  editKnxKey,
  editKnxPoint,
  KNX_PROJECT_TYPES,
  knxButtonDraft,
  knxRowOf,
  pickKnxAddress,
  removeKnxKey,
  removeKnxPoint,
  togetherKnxPoints,
} from './knxDevicesForm';
import { knxSetupSupported } from './knxSetup';
import { findKnxInterfaces, reviewKnxInterface } from './knxSetupCalls';
import { connected } from './knxSetupForm';
import type { KnxSetupHome } from './knxSetupReact';
import { useHomeConnectionState } from './reactBase';

/** How often the finder asks what was heard, and how long live readings wait for each other. */
const HEARD_MS = 1000;
const VALUES_MS = 700;

/** What a saved change can alter elsewhere in the app. */
const READ_AGAIN = [
  'discovery',
  'connectors',
  'connectors.directory',
  'overview',
  'devices',
  'device',
  'room',
  'sources',
  'settings',
  'rules',
  'scenes',
] as const;

function empty(access: KnxDevicesState['access']): KnxDevicesState {
  return {
    access,
    busy: null,
    notice: null,
    status: null,
    rooms: [],
    found: [],
    lastScanAt: null,
    address: '',
    project: null,
    projectProblem: null,
    draft: null,
    issues: [],
    finder: null,
    latest: null,
    review: null,
  };
}

function devicesForm(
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
        : !knxDevicesSupported(open.api, role) || !knxDevicesSupported(start.api, role)
          ? 'unsupported'
          : 'checking';
  let state = empty(access);
  let approval: KnxDevicesApproval | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let valuesTimer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let run = 0;
  /** A search for an address; a new one or a close ends the one before. */
  let hunt = 0;
  /** Reading along in the background. It never blocks a button, and any action goes first. */
  let quiet = false;
  let readAgain = false;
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
      now.api.minor >= HOME_KNX_DEVICES_MINOR
    );
  }

  function publish(patch: Partial<KnxDevicesState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function clearApproval() {
    clearTimeout(expiry);
    approval = null;
  }

  const guarded = (still: () => boolean): HomeAppApi => ({
    async call(name, input) {
      if (!still() || !session) throw new Error('Closed KNX form');
      return session.call(name, input);
    },
  });

  async function setup(api: HomeAppApi) {
    const [status, overview] = await Promise.all([readKnxDevices(api), api.call('overview', {})]);
    const rooms = overview.floors.flatMap((floor) =>
      floor.rooms.map(({ id, name }) => ({ id, name, floor: floor.name })),
    );
    return { status, rooms };
  }

  async function load(api: HomeAppApi): Promise<KnxDevicesResult> {
    if (start?.state !== 'open') return empty('offline');
    const connectors = await api.call('connectors', {});
    if (!knxSetupSupported(start.api, connectors, role)) return empty('unsupported');
    const [read, discovery] = await Promise.all([
      setup(api),
      findKnxInterfaces(api).catch((error) => {
        const code = homeAppError(error)?.code;
        if (code === 'not_allowed' || code === 'unknown_call') throw error;
        return null;
      }),
    ]);
    return {
      access: 'ready',
      ...read,
      ...(discovery ? discovery : { found: [], lastScanAt: null, notice: 'scan_failed' as const }),
    };
  }

  /** Fresh facts under an open form or review. Either one stays only while it still says what is true. */
  function absorb(fresh: KnxDevicesResult): Partial<KnxDevicesState> {
    const { status } = fresh;
    const before = state.status;
    if (!status || !before) return fresh;
    const { base } = state.draft ?? {};
    const lostDraft =
      !!state.draft &&
      (before.interface !== status.interface ||
        (!!base &&
          !sameKnxDevice(
            base,
            status.devices.find((row) => row.device === base.device),
          )));
    const lostReview = !!state.review && (lostDraft || !keepKnxReview(state.review, before, status));
    if (lostReview) clearApproval();
    if (lostDraft) endFinder();
    return {
      ...fresh,
      ...(lostDraft && { draft: null, issues: [] }),
      ...(lostReview && { review: null }),
      ...((lostDraft || lostReview) && { notice: 'stale' as const }),
    };
  }

  function failedAccess(error: unknown): KnxDevicesState | null {
    const code = homeAppError(error)?.code;
    return code === 'not_allowed'
      ? empty('forbidden')
      : code === 'unknown_call'
        ? empty('unsupported')
        : null;
  }

  async function refreshQuietly(all: boolean) {
    if (!current() || state.access !== 'ready') return;
    if (state.busy) {
      readAgain = true;
      return;
    }
    const mine = ++run;
    const still = () => mine === run && current();
    quiet = true;
    try {
      const api = guarded(still);
      const fresh = all ? await setup(api) : { status: await readKnxDevices(api) };
      if (still()) publish(absorb(fresh));
    } catch (error) {
      // A missed read in the background says nothing about what is on the screen; the next one tries again.
      const lost = still() && failedAccess(error);
      if (lost) {
        clearApproval();
        publish(lost);
      }
    } finally {
      if (mine === run) quiet = false;
    }
  }

  /** One thing at a time. A review it returns is held here, never in what the screen is given. */
  async function perform(
    busy: NonNullable<KnxDevicesState['busy']>,
    work: (api: HomeAppApi, still: () => boolean) => Promise<KnxDevicesResult>,
    keepReview = false,
  ) {
    if (!current() || !session || state.busy === 'apply') return;
    if (busy !== 'refresh' && (state.access !== 'ready' || state.busy)) return;
    clearApproval();
    if (quiet) {
      quiet = false;
      readAgain = true;
    }
    const mine = ++run;
    const still = () => mine === run && current();
    publish({
      busy,
      notice: null,
      issues: [],
      projectProblem: null,
      ...(!keepReview && { review: null }),
    });
    const home = guarded(still);
    let result: KnxDevicesResult;
    try {
      result = await work(home, still);
    } catch (error) {
      if (!still()) return;
      result =
        failedAccess(error) ??
        (busy === 'refresh'
          ? empty('failed')
          : busy === 'apply'
            ? { notice: 'lost', reload: true }
            : busy === 'file'
              ? { projectProblem: 'unreadable' }
              : { notice: busy === 'scan' ? 'scan_failed' : 'failed' });
    }
    if (!still()) return;
    const { approval: offered, reload, ...patch } = result;
    if (reload) {
      readAgain = false;
      // Only read again. A preview is never repeated and a change is never sent twice.
      const fresh = await load(home).catch((error) => failedAccess(error) ?? empty('failed'));
      if (!still()) return;
      const known = fresh.access === 'ready' ? absorb(fresh) : fresh;
      publish({ ...known, ...patch, busy: null, review: null });
      return;
    }
    if (offered) {
      const wait = offered.expires - Date.now();
      if (!(wait > 0)) publish({ ...patch, busy: null, review: null, notice: 'expired' });
      else {
        approval = offered;
        expiry = setTimeout(() => {
          if (current() && approval === offered && state.busy !== 'apply') {
            clearApproval();
            publish({ review: null, notice: 'expired' });
          }
        }, wait);
        publish({ ...patch, busy: null, review: offered.review });
      }
    } else publish({ ...patch, busy: null, review: null });
    if (readAgain) {
      readAgain = false;
      void refreshQuietly(true);
    }
  }

  const refresh = () =>
    perform('refresh', async (home) => {
      const fresh = await load(home);
      return fresh.access === 'ready' ? absorb(fresh) : fresh;
    });

  /** A change to what is on the screen ends a preview of what was there before. */
  function edit(patch: Partial<KnxDevicesState>) {
    if (!current() || state.access !== 'ready' || (state.busy && state.busy !== 'preview')) return;
    if (state.busy) run++;
    clearApproval();
    publish({ busy: null, review: null, notice: null, issues: [], projectProblem: null, ...patch });
    if (readAgain) {
      readAgain = false;
      void refreshQuietly(true);
    }
  }

  /** Solving one field shouldn't hide what is still wrong with the others. */
  function editDraft(
    change: (draft: KnxDevicesDraft) => KnxDevicesDraft,
    at?: { index: number; at: string | number | null },
  ) {
    if (!state.draft) return;
    const issues = at
      ? state.issues.filter((issue) => issue.index !== at.index || (issue.at !== at.at && issue.at !== null))
      : [];
    edit({ draft: change(state.draft), issues });
  }

  /* Finding an address by using it -------------------------------------------------------------------------------- */

  function endFinder() {
    const { finder } = state;
    if (!finder) return;
    hunt++;
    publish({ finder: null });
    // The box stops by itself after two minutes, so a lost goodbye does no harm.
    if (finder.state !== 'failed' && current())
      void session?.call('knx.devices', { action: 'listen_stop' }).catch(() => undefined);
  }

  async function find(target: KnxAddressField) {
    if (!current() || !state.draft || state.busy || !connected(state.status)) return;
    const mine = ++hunt;
    const still = () => mine === hunt && current();
    const show = (patch: Partial<KnxFinder>) =>
      publish({ finder: { target, state: 'starting', until: null, heard: [], ...state.finder, ...patch } });
    publish({ finder: { target, state: 'starting', until: null, heard: [] } });
    const home = guarded(still);
    try {
      let answer = await home.call('knx.devices', { action: 'listen' });
      // Counted from this device's own clock: the box's may differ.
      const until = Date.now() + KNX_LISTEN_SECONDS * 1000;
      while (still()) {
        if (answer.status !== 'listening') return show({ state: 'failed' });
        const over = answer.until === null || Date.now() >= until;
        show({ state: over ? 'ended' : 'listening', until: over ? null : until, heard: answer.heard });
        if (over) return;
        await new Promise((resolve) => setTimeout(resolve, HEARD_MS));
        if (still()) answer = await home.call('knx.devices', { action: 'heard' });
      }
    } catch {
      if (still()) show({ state: 'failed' });
    }
  }

  function fill(
    target: KnxAddressField,
    picked: { address: string; dpt?: string; heard?: KnxHeard },
    w: KnxDevicesWords,
  ) {
    endFinder();
    editDraft((draft) => pickKnxAddress(draft, target, picked, w), target);
  }

  /* Reviews ------------------------------------------------------------------------------------------------------- */

  /** Points Home could set: the box refuses all of them when another device already sets one. */
  const free = (device: KnxMappedDevice) => {
    const taken = knxTakenPoints(state.status, device);
    return knxPointsIn(device, 'verified').flatMap((p) =>
      taken.some((t) => t.point === p.point) ? [] : [p.point],
    );
  };

  const deviceOf = (id: string) => state.status?.devices.find((row) => row.device === id);

  function review(request: KnxDevicesRequest | null, keepReview = false) {
    const { status } = state;
    if (!status || !request) return;
    return perform('preview', (home) => reviewKnxDevices(home, status.revision, request), keepReview);
  }

  /** Take the approval before the first await, so two presses can't save twice. */
  async function confirm(shown: KnxDevicesReview | null) {
    const held = approval;
    if (!held || held.review !== shown || !current() || state.busy) return;
    if (Date.now() >= held.expires) return edit({ notice: 'expired' });
    await perform('apply', async (home, still) => {
      try {
        if (held.review.kind === 'interface') {
          const { notice } = await held.apply(home);
          return { notice, reload: true, ...(notice === 'saved' && { address: '' }) };
        }
        const { notice, latest = null } = await held.apply(home);
        const saved = ['added', 'changed', 'enabled', 'disabled', 'removed', 'lost'].includes(notice);
        return { notice, reload: true, ...(saved && { draft: null, latest }) };
      } finally {
        if (still())
          for (const call of READ_AGAIN)
            void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
      }
    });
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
      return perform('preview', async (home): Promise<KnxDevicesResult> => {
        const { approval: offered, notice } = await reviewKnxInterface(
          home,
          status,
          item?.address ?? address.trim(),
          item,
          (api) => api.call('knx.devices', { action: 'status' }),
        );
        if (!offered) return { notice: notice ?? 'failed' };
        return {
          approval: { ...offered, apply: async (api) => ({ notice: await offered.apply(api) }) },
        };
      });
    },

    /** Keep the picker inside the session check. The file never leaves this device. */
    async pickProject(pick: () => Promise<HomeMoveFileSource | null>) {
      return perform('file', async (_, still) => {
        const file = await pick();
        if (!file || !still()) return {};
        const read = await readEtsGroups(file, KNX_PROJECT_TYPES);
        if (!read.ok) return { projectProblem: read.problem };
        const { groups, skipped } = read;
        const { draft } = state;
        return {
          project: { groups, skipped },
          ...(draft && !draft.base && { draft: { ...draft, source: 'ets' as const } }),
        };
      });
    },
    closeProject() {
      const { draft } = state;
      edit({ project: null, ...(draft && !draft.base && { draft: { ...draft, source: 'manual' } }) });
    },

    /** A draft without rows shows the kinds. */
    startAdd() {
      if (connected(state.status) && !state.draft)
        edit({ draft: { source: state.project ? 'ets' : 'manual', base: null, rows: [] }, latest: null });
    },
    /** From a wall button heard elsewhere in the app. One Home has by now is shown instead of added twice. */
    startButton(button: KnxButtonStart, w: KnxDevicesWords) {
      if (!connected(state.status) || state.draft) return;
      const known = state.status.devices.find(
        (d) => d.kind === 'button' && d.keys.some((key) => key.address === button.address),
      );
      if (known) edit({ latest: known.device });
      else edit({ draft: knxButtonDraft(button, state.project ? 'ets' : 'manual', w), latest: null });
    },
    startChange(id: string) {
      const device = deviceOf(id);
      if (device?.editable && !state.draft)
        edit({ draft: { source: 'manual', base: device, rows: [knxRowOf(device)] }, latest: id });
    },
    cancelDraft() {
      endFinder();
      edit({ draft: null });
    },
    addDevice: (kind: KnxKind, w: KnxDevicesWords) => editDraft((draft) => addKnxDevice(draft, kind, w)),
    removeDevice: (index: number) =>
      editDraft((draft) => ({ ...draft, rows: draft.rows.filter((_, i) => i !== index) })),
    editDevice: (index: number, patch: Partial<Pick<KnxDeviceRow, 'name' | 'room'>>) =>
      editDraft((draft) => editKnxDevice(draft, index, patch), { index, at: null }),
    addPoint: (index: number, point: KnxPoint) =>
      editDraft((draft) => addKnxPoint(draft, index, point), { index, at: null }),
    removePoint: (index: number, point: KnxPoint) =>
      editDraft((draft) => removeKnxPoint(draft, index, point), { index, at: point }),
    editPoint: (index: number, point: KnxPoint, patch: Partial<Omit<KnxPointRow, 'point'>>) =>
      editDraft((draft) => editKnxPoint(draft, index, point, patch), { index, at: point }),
    addKey: (index: number, w: KnxDevicesWords) =>
      editDraft((draft) => addKnxKey(draft, index, w), { index, at: null }),
    removeKey: (index: number, key: number) =>
      editDraft((draft) => removeKnxKey(draft, index, key), { index, at: key }),
    editKey: (index: number, key: number, patch: Partial<Omit<KnxKeyRow, 'key'>>) =>
      editDraft((draft) => editKnxKey(draft, index, key, patch), { index, at: key }),

    find,
    endFinder,
    pickHeard: (heard: KnxHeard, w: KnxDevicesWords) => {
      if (state.finder) fill(state.finder.target, { address: heard.address, heard }, w);
    },
    pickGroup: (target: KnxAddressField, group: EtsGroup, w: KnxDevicesWords) =>
      fill(target, { address: group.address, dpt: group.dpt }, w),

    async reviewDraft() {
      const { draft, status, rooms } = state;
      if (!draft?.rows.length || !status) return;
      const { change, issues } = checkKnxDevices(draft, rooms, status);
      if (!change) return edit({ issues, notice: 'conflict' });
      if (change.kind === 'add') return review(change);
      return review(draft.base && { kind: 'change', device: draft.base, change });
    },
    async previewEnable(id: string) {
      const device = deviceOf(id);
      const points = device && free(device);
      if (state.draft || !device || !points?.length) return;
      return review({ kind: 'enable', device, offered: points, points });
    },
    /** Ticks in the enable review. Home reviews the new choice before it can be saved. */
    async choosePoint(point: KnxPoint, on: boolean) {
      const shown = state.review;
      if (shown?.kind !== 'enable' || state.busy) return;
      const points = togetherKnxPoints(shown.points, point, on).filter((p) => shown.offered.includes(p));
      if (points.length) return review({ ...shown, points }, true);
      clearApproval();
      publish({ review: { ...shown, points } });
    },
    async previewDisable(id: string) {
      const device = deviceOf(id);
      const points = device && knxPointsToStop(device);
      if (state.draft || !device || !points?.length) return;
      return review({ kind: 'disable', device, points });
    },
    async previewRemove(id: string) {
      const device = deviceOf(id);
      if (state.draft || !device) return;
      return review({ kind: 'remove', device });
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
        const message = event.type === 'message' ? event.message : null;
        const what = message?.kind === 'changed' ? message.what : [];
        const reset = event.type === 'read_again' || what.includes('you');
        const waiting = () =>
          message?.kind === 'values' &&
          message.changes.some(({ device: id }) => {
            const device = deviceOf(id);
            return !!device && knxPointsIn(device, 'waiting', 'verified').length > 0;
          });
        const setupChanged = what.some(
          (kind) => kind === 'devices' || kind === 'settings' || kind === 'rooms',
        );
        if (!reset && !setupChanged && !waiting()) return;
        if (!current()) {
          // A role or session change can arrive before React replaces this form.
          run++;
          hunt++;
          clearApproval();
          const now = session?.state();
          publish(empty(now?.state === 'open' && now.you.role !== role ? 'forbidden' : 'offline'));
          return;
        }
        // Reading along keeps what a person is typing; only a screen without its facts starts over.
        if (reset && !state.busy && state.access !== 'ready') void refresh();
        else if (reset || setupChanged) void refreshQuietly(true);
        else if (!valuesTimer)
          // A moving blind reports many times a second. One read covers them.
          valuesTimer = setTimeout(() => {
            valuesTimer = undefined;
            void refreshQuietly(false);
          }, VALUES_MS);
      });
      return () => {
        endFinder();
        active = false;
        run++;
        hunt++;
        clearTimeout(valuesTimer);
        valuesTimer = undefined;
        clearApproval();
        off?.();
      };
    },
    actions,
    confirm,
    cancelReview(review: KnxDevicesReview | null) {
      if (review && review === state.review) edit({});
    },
  };
}

/** Mount only for the open setup of a box with `knx.devices`. The screens pass their HomeBoxHere or null when hidden. */
export function useKnxDevices(here: KnxSetupHome | null) {
  const box = here?.box;
  const connection = here?.connection ?? null;
  const role = here?.role ?? null;
  const open = useHomeConnectionState(connection);
  const qc = useQueryClient();
  const form = useMemo(() => devicesForm(box, connection, open, role, qc), [box, connection, open, role, qc]);
  useEffect(() => form.start(), [form]);
  const state = useSyncExternalStore(form.subscribe, form.snapshot, form.snapshot);
  return {
    ...state,
    ...form.actions,
    minor: open.phase === 'open' ? open.api.minor : null,
    canMap: connected(state.status),
    canAddRow: !!state.draft && !state.draft.base && state.draft.rows.length < KNX_DEVICES_BATCH,
    confirm: () => form.confirm(state.review),
    cancelReview: () => form.cancelReview(state.review),
  };
}

export type KnxDevices = ReturnType<typeof useKnxDevices>;

/** Opens the form on a wall button heard elsewhere, once, as soon as the setup is read. */
export function useKnxButtonStart(
  k: KnxDevices,
  start: KnxButtonStart | null | undefined,
  w: KnxDevicesWords,
): void {
  const taken = useRef<KnxButtonStart | null>(null);
  const ready = k.access === 'ready' && k.canMap && !k.busy;
  const { startButton } = k;
  useEffect(() => {
    if (!start || !ready || taken.current === start) return;
    taken.current = start;
    startButton(start, w);
  }, [start, ready, startButton, w]);
}

/** Seconds left on this device's clock; ticks only while something counts down. */
export function useKnxSecondsLeft(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}
