/**
 * React hooks for the house's own integrations (`@whombat/client/house-native/react`), shared by web and mobile:
 * what Whombat found and what is set up (waiting calmly while the house service starts), an integration's own devices,
 * a setup session that cancels itself when the person leaves, and the removals.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HouseIntegrationId,
  HouseNativeConfigureBody,
  HouseNativeConfigureResponse,
  HouseNativeDeviceRemoveResponse,
  HouseNativeFound,
  HouseSetupAnswer,
  HouseSetupErrorCode,
  HouseSetupStep,
  HouseSetupTurn,
  HouseSetupWords,
  HouseTextKey,
} from '@whombat/core';
import { api, HOUSE_DEVICES_MAX_LIMIT, type HouseDevicesPageResponse } from '@whombat/core/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { houseRefusal } from '../house/index';
import type { CommitResult } from '../http/types';
import { HOUSE_READS, invalidateHouseQueries } from '../query/house';
import { endpointKey, QUERY_ROOT, queryKeys } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import type { ChunkSource } from '../session/types';
import {
  houseNativeAvailable,
  houseNativeConfigureAvailable,
  houseNativeDeadlineMs,
  houseServiceStarting,
  sendSetupFile,
  setupGone,
} from './index';

const h = api.house;
/** An integration's whole device list, gathered from `house.devices` pages (its own key: no single endpoint's shape). */
const DEVICES_KEY = 'house.native.devices';
/** How long the apps wait for a house service that is starting (the server answers “starting” for about 20 s). */
export const HOUSE_SERVICE_START_WAIT_MS = 30_000;
const START_RETRY_MS = 2_000;
const NATIVE_READS = ['house.native.found', 'house.native.instances', 'house.preview', DEVICES_KEY] as const;

function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

/** Asks again while the house service starts (every `retryMs`); anything else is a real answer. */
function startRetry(retryMs: number) {
  return (failures: number, err: unknown) =>
    houseServiceStarting(err) && failures < HOUSE_SERVICE_START_WAIT_MS / retryMs;
}

/** Refreshes every read the house's own integrations change: House's reads and the native lists. */
export function invalidateHouseNative(qc: ReturnType<typeof useQueryClient>): void {
  invalidateHouseQueries(qc, HOUSE_READS);
  for (const id of NATIVE_READS) void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
}

/**
 * What the house service found on the network and every integration it can set up (`house.native.found`). While the
 * service starts, the query keeps loading (`starting` true) and asks again every 2 s.
 */
export function useHouseNativeFound(
  burrow: string | null | undefined,
  options: {
    enabled?: boolean;
    retryMs?: number;
    staleTime?: number;
    refetchOnWindowFocus?: boolean;
    refetchOnReconnect?: boolean;
  } = {},
) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = !client.session || houseNativeAvailable(protocol);
  const enabled = Boolean(burrow) && supported && (options.enabled ?? true);
  const retryMs = options.retryMs ?? START_RETRY_MS;
  const query = useQuery({
    queryKey: endpointKey(h['native.found'], { params: { burrow: burrow ?? '' } }),
    queryFn: async ({ signal }) =>
      okOrThrow(
        await client.request(h['native.found'], {
          params: { burrow: burrow ?? '' },
          signal,
          // The first one starts the house service and waits for it.
          deadlineMs: houseNativeDeadlineMs({ op: 'found' }),
        }),
      ),
    enabled,
    retry: startRetry(retryMs),
    retryDelay: retryMs,
    staleTime: options.staleTime ?? 15_000,
    ...(options.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: options.refetchOnWindowFocus }
      : {}),
    ...(options.refetchOnReconnect !== undefined ? { refetchOnReconnect: options.refetchOnReconnect } : {}),
  });
  return { ...query, supported, starting: query.isPending && houseServiceStarting(query.failureReason) };
}

/** The integrations set up on this box, with their health (`house.native.instances`). */
export function useHouseNativeInstances(
  burrow: string | null | undefined,
  options: {
    enabled?: boolean;
    retryMs?: number;
    staleTime?: number;
    refetchOnWindowFocus?: boolean;
    refetchOnReconnect?: boolean;
  } = {},
) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = !client.session || houseNativeAvailable(protocol);
  const enabled = Boolean(burrow) && supported && (options.enabled ?? true);
  const retryMs = options.retryMs ?? START_RETRY_MS;
  const query = useQuery({
    queryKey: endpointKey(h['native.instances'], { params: { burrow: burrow ?? '' } }),
    queryFn: async ({ signal }) =>
      okOrThrow(await client.request(h['native.instances'], { params: { burrow: burrow ?? '' }, signal })),
    enabled,
    retry: startRetry(retryMs),
    retryDelay: retryMs,
    staleTime: options.staleTime ?? 15_000,
    ...(options.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: options.refetchOnWindowFocus }
      : {}),
    ...(options.refetchOnReconnect !== undefined ? { refetchOnReconnect: options.refetchOnReconnect } : {}),
  });
  return { ...query, supported, starting: query.isPending && houseServiceStarting(query.failureReason) };
}

/** An integration's own devices in House (`house.devices` for its source), all of them, a page at a time. */
export function useHouseNativeDevices(
  burrow: string | null | undefined,
  sourceId: string | null | undefined,
) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = !client.session || houseNativeAvailable(protocol);
  const enabled = Boolean(burrow && sourceId) && supported;
  return useQuery({
    queryKey: [QUERY_ROOT, DEVICES_KEY, { burrow: burrow ?? '' }, { sourceId: sourceId ?? '' }],
    queryFn: async ({ signal }) => {
      const devices: HouseDevicesPageResponse['devices'] = [];
      let cursor: string | undefined;
      // An integration rarely has more than a few hundred devices; stop at 20 pages so a bad cursor can't loop.
      for (let page = 0; page < 20; page += 1) {
        const res = okOrThrow(
          await client.request(h.devices, {
            params: { burrow: burrow ?? '' },
            query: {
              filter: 'all',
              sourceId: sourceId ?? undefined,
              limit: HOUSE_DEVICES_MAX_LIMIT,
              ...(cursor ? { cursor } : {}),
            },
            signal,
          }),
        );
        // A box that doesn't filter by source yet answers every device: keep this integration's own.
        devices.push(...res.devices.filter((d) => d.sourceId === sourceId));
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return devices;
    },
    enabled,
    retry: false,
    staleTime: 15_000,
  });
}

/** Unpairs one device (`house.native.deviceRemove`): the integration answers unpaired, forgotten or refused. */
export function useHouseNativeDeviceRemove(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseNativeDeviceRemoveResponse, Error, { deviceId: string }>({
    mutationFn: async ({ deviceId }) =>
      okOrThrow(
        await client.request(h['native.deviceRemove'], {
          params: { burrow },
          body: { deviceId },
          // The integration may wait on the device itself (a Z-Wave device's button).
          deadlineMs: houseNativeDeadlineMs({ op: 'deviceRemove' }),
        }),
      ),
    onSettled: () => invalidateHouseNative(qc),
  });
}

/** Removes an integration with its devices (`house.native.instanceRemove`). */
export function useHouseNativeInstanceRemove(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<{ removed: boolean }, Error, { instanceId: string }>({
    mutationFn: async ({ instanceId }) =>
      okOrThrow(
        await client.request(h['native.instanceRemove'], {
          params: { burrow },
          body: { instanceId },
          deadlineMs: houseNativeDeadlineMs({ op: 'instanceRemove' }),
        }),
      ),
    onSettled: () => invalidateHouseNative(qc),
  });
}

/** Whether this box supports live native instance configuration (`house.native.configure`). */
export function useHouseNativeConfigureSupported(): boolean {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  return !client.session || houseNativeConfigureAvailable(protocol);
}

/** Updates a live native integration's configuration (e.g. NibeGW side-by-side read-only relay). */
export function useHouseNativeConfigure(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseNativeConfigureResponse, Error, HouseNativeConfigureBody>({
    mutationFn: async (body) =>
      okOrThrow(
        await client.request(h['native.configure'], {
          params: { burrow },
          body,
        }),
      ),
    onSettled: () => {
      invalidateHouseNative(qc);
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.move.preview') });
    },
  });
}

/**
 * Starts a house that came back from a backup file (`house.native.release`): its integrations run from this Whombat
 * from now on. Only while `house.native.instances` says `heldSince`.
 */
export function useHouseNativeRelease(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<{ released: boolean }, Error, void>({
    mutationFn: async () => okOrThrow(await client.request(h['native.release'], { params: { burrow } })),
    onSettled: () => invalidateHouseNative(qc),
  });
}

/**
 * Puts a set-up integration into House (`house.rooms.set` with `addNativeInstanceIds`), unless it is in already.
 * Returns the House source id once attached, or null if the response omitted it.
 */
export async function addInstanceToHouseSource(
  client: ReturnType<typeof useWhombat>['client'],
  burrow: string,
  instanceId: string,
): Promise<string | null> {
  const settings = okOrThrow(await client.request(h.settings, { params: { burrow } }));
  const existing = settings.sources.find((s) => s.nativeInstanceId === instanceId);
  if (existing) return existing.id;
  const saved = okOrThrow(
    await client.request(h['rooms.set'], {
      params: { burrow },
      body: {
        revision: settings.revision,
        groups: settings.groups
          .filter((g) => g.kind === 'rooms')
          .map((g) => ({ id: g.id, name: g.name, position: g.position, externalFloorId: g.externalFloorId })),
        rooms: settings.rooms.map((r) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: r.position,
          externalAreaId: r.externalAreaId,
        })),
        addNativeInstanceIds: [instanceId],
      },
    }),
  );
  return saved.sources.find((s) => s.nativeInstanceId === instanceId)?.id ?? null;
}

/**
 * Puts a set-up integration into House (`house.rooms.set` with `addNativeInstanceIds`), unless it is in already.
 * Answers whether it is in House now.
 */
export async function addInstanceToHouse(
  client: ReturnType<typeof useWhombat>['client'],
  burrow: string,
  instanceId: string,
): Promise<boolean> {
  await addInstanceToHouseSource(client, burrow, instanceId);
  return true;
}

/** Adds a set-up integration to House and returns its source id (used by guided Home Assistant take-over). */
export function useHouseNativeAttachToHouse(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<string | null, Error, { instanceId: string }>({
    mutationFn: ({ instanceId }) => addInstanceToHouseSource(client, burrow, instanceId),
    onSettled: () => {
      invalidateHouseNative(qc);
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.move.matches') });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.move.preview') });
    },
  });
}

/** Adds a set-up integration to House from its page (when adding it right after setup didn't work). */
export function useHouseNativeAddToHouse(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<boolean, Error, { instanceId: string }>({
    mutationFn: ({ instanceId }) => addInstanceToHouse(client, burrow, instanceId),
    onSettled: () => invalidateHouseNative(qc),
  });
}

/** Why a setup asks again: the integration's error code, its own advice and its own words. */
export interface HouseSetupProblem {
  code: HouseSetupErrorCode;
  hintKey: HouseTextKey | null;
  detail: string | null;
  /** The box's refusal code when the request itself was refused (`upload_busy`, `house_service_unavailable`). */
  refusal?: string | null;
}

/** What a setup is for: a new integration, a device added to a single one, or setting one up again. */
export type HouseSetupPurpose = 'new' | 'add' | 'again';

export type HouseSetupView =
  | { phase: 'idle' }
  /** Starting the setup; `startingService` while the house service itself starts. */
  | { phase: 'starting'; startingService: boolean }
  | {
      phase: 'step';
      setupId: string;
      step: HouseSetupStep;
      words: HouseSetupWords | null;
      problem: HouseSetupProblem | null;
      /** An answer is on its way; `since` (ms) starts a press-button or pairing countdown. */
      busy: { since: number; progress: number | null } | null;
    }
  /** `purpose`: what the setup came to, which may differ from what it began as (another hub than the one set up again). */
  | {
      phase: 'done';
      instanceId: string;
      title: string;
      inHouse: boolean;
      sourceId?: string | null;
      purpose: HouseSetupPurpose;
    }
  | {
      phase: 'failed';
      why: 'refused' | 'expired' | 'request' | 'gate';
      problem: HouseSetupProblem | null;
      words: HouseSetupWords | null;
      message: string | null;
    };

export interface BeginHouseSetup {
  integration: HouseIntegrationId;
  purpose: HouseSetupPurpose;
  found?: HouseNativeFound | null;
  host?: string | null;
  /** For `again`: the integration being set up again. */
  instanceId?: string;
}

/**
 * What a finished setup came to. Setting a hub up again can end on another hub (the person typed another address):
 * that is a new integration, put into House and named as one.
 */
export function finishedPurpose(setup: BeginHouseSetup, doneInstanceId: string): HouseSetupPurpose {
  if (setup.purpose === 'again' && setup.instanceId && setup.instanceId !== doneInstanceId) return 'new';
  return setup.purpose;
}

/**
 * One setup of an integration, turn by turn. Leaving (unmount) or Cancel aborts what is in flight and tells the
 * server (`house.native.setupCancel`), which aborts the integration's own wait: a pairing window closes, a button
 * wait stops. A new integration goes into House when it is done.
 */
export function useHouseNativeSetup(
  burrow: string,
  options: { now?: () => number; retryMs?: number; addToHouse?: boolean } = {},
) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? START_RETRY_MS;
  const shouldAddToHouse = options.addToHouse ?? true;
  const [view, setView] = useState<HouseSetupView>({ phase: 'idle' });
  const [setup, setSetup] = useState<BeginHouseSetup | null>(null);
  const live = useRef({
    mounted: true,
    setupId: null as string | null,
    /** The step on screen: the next turn may take as long as it lets the person take. */
    step: null as HouseSetupStep | null,
    abort: null as AbortController | null,
  });

  const cancelOnServer = useCallback(
    (setupId: string | null) => {
      if (!setupId) return;
      void client
        .request(h['native.setupCancel'], { params: { burrow }, body: { setupId } })
        .catch(() => undefined);
    },
    [burrow, client],
  );

  useEffect(() => {
    const state = live.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
      state.abort?.abort();
      state.abort = null;
      const open = state.setupId;
      state.setupId = null;
      cancelOnServer(open);
    };
  }, [cancelOnServer]);

  const settle = useCallback(
    async (turn: HouseSetupTurn, started: BeginHouseSetup) => {
      const state = live.current;
      if (!state.mounted) {
        // The person left while the answer travelled: close what the turn opened.
        if (turn.kind !== 'done') cancelOnServer(turn.setupId);
        return;
      }
      if (turn.kind === 'step') {
        state.setupId = turn.setupId;
        state.step = turn.step;
        setView({
          phase: 'step',
          setupId: turn.setupId,
          step: turn.step,
          words: turn.words ?? null,
          problem: null,
          busy: null,
        });
        return;
      }
      if (turn.kind === 'error') {
        const problem = { code: turn.errorCode, hintKey: turn.hintKey ?? null, detail: turn.detail };
        if (turn.step) {
          state.setupId = turn.setupId;
          state.step = turn.step;
          setView({
            phase: 'step',
            setupId: turn.setupId,
            step: turn.step,
            words: turn.words ?? null,
            problem,
            busy: null,
          });
        } else {
          state.setupId = null;
          setView({ phase: 'failed', why: 'refused', problem, words: turn.words ?? null, message: null });
        }
        return;
      }
      state.setupId = null;
      const purpose = finishedPurpose(started, turn.instanceId);
      let inHouse = purpose !== 'new';
      let sourceId: string | null = null;
      if (purpose === 'new' && shouldAddToHouse) {
        try {
          sourceId = await addInstanceToHouseSource(client, burrow, turn.instanceId);
          inHouse = true;
        } catch {
          // Set up all the same; its page offers “Add to House”.
          inHouse = false;
        }
      }
      invalidateHouseNative(qc);
      if (state.mounted) {
        setView({
          phase: 'done',
          instanceId: turn.instanceId,
          title: turn.title,
          inHouse,
          sourceId,
          purpose,
        });
      }
    },
    [burrow, cancelOnServer, client, qc, shouldAddToHouse],
  );

  const failRequest = useCallback((err: unknown) => {
    const state = live.current;
    if (!state.mounted) return;
    const code = houseRefusal(err)?.code;
    if (code === 'release_gate_closed') {
      state.setupId = null;
      setView({ phase: 'failed', why: 'gate', problem: null, words: null, message: null });
      return;
    }
    if (setupGone(err)) {
      state.setupId = null;
      setView({ phase: 'failed', why: 'expired', problem: null, words: null, message: null });
      return;
    }
    const message = err instanceof Error ? err.message : null;
    const problem: HouseSetupProblem = {
      code: 'failed',
      hintKey: null,
      detail: message,
      refusal: code ?? null,
    };
    setView((v) =>
      v.phase === 'step'
        ? { ...v, busy: null, problem }
        : { phase: 'failed', why: 'request', problem, words: null, message },
    );
  }, []);

  const begin = useCallback(
    async (input: BeginHouseSetup) => {
      const state = live.current;
      state.abort?.abort();
      cancelOnServer(state.setupId);
      state.setupId = null;
      state.step = null;
      const ctrl = new AbortController();
      state.abort = ctrl;
      setSetup(input);
      setView({ phase: 'starting', startingService: false });
      const started = now();
      for (;;) {
        try {
          const res = await client.request(h['native.setupBegin'], {
            params: { burrow },
            body: {
              integration: input.integration,
              ...(input.found !== undefined ? { found: input.found } : {}),
              ...(input.host !== undefined ? { host: input.host } : {}),
            },
            // Not cut off when the person leaves: only its answer names the setup to cancel.
            deadlineMs: houseNativeDeadlineMs({ op: 'begin' }),
          });
          if (ctrl.signal.aborted) {
            if (res.status === 'ok' && res.data.kind !== 'done') cancelOnServer(res.data.setupId);
            return;
          }
          await settle(okOrThrow(res), input);
          return;
        } catch (err) {
          if (ctrl.signal.aborted) return;
          // The service is still starting: the request never reached an integration, so asking again is safe.
          if (houseServiceStarting(err) && now() - started < HOUSE_SERVICE_START_WAIT_MS) {
            if (state.mounted) setView({ phase: 'starting', startingService: true });
            await new Promise((r) => setTimeout(r, retryMs));
            if (ctrl.signal.aborted) return;
            continue;
          }
          failRequest(err);
          return;
        }
      }
    },
    [burrow, cancelOnServer, client, failRequest, now, retryMs, settle],
  );

  const answer = useCallback(
    async (value: HouseSetupAnswer) => {
      const state = live.current;
      const setupId = state.setupId;
      if (!setupId || !setup) return;
      state.abort?.abort();
      const ctrl = new AbortController();
      state.abort = ctrl;
      setView((v) =>
        v.phase === 'step' ? { ...v, problem: null, busy: { since: now(), progress: null } } : v,
      );
      try {
        const res = await client.request(h['native.setupContinue'], {
          params: { burrow },
          body: { setupId, answer: value },
          signal: ctrl.signal,
          deadlineMs: houseNativeDeadlineMs({ op: 'continue', step: state.step }),
        });
        if (ctrl.signal.aborted) return;
        const turn = okOrThrow(res);
        if (value.kind === 'confirm' && !value.confirmed && turn.kind === 'error' && !turn.step) {
          // “No” to setting it up again: nothing changed, so the setup just closes.
          state.setupId = null;
          if (state.mounted) setView({ phase: 'idle' });
          return;
        }
        await settle(turn, setup);
      } catch (err) {
        if (!ctrl.signal.aborted) failRequest(err);
      }
    },
    [burrow, client, failRequest, now, settle, setup],
  );

  const sendFile = useCallback(
    async (file: ChunkSource) => {
      const state = live.current;
      const setupId = state.setupId;
      if (!setupId || !setup) return;
      state.abort?.abort();
      const ctrl = new AbortController();
      state.abort = ctrl;
      setView((v) => (v.phase === 'step' ? { ...v, problem: null, busy: { since: now(), progress: 0 } } : v));
      try {
        const turn = await sendSetupFile({
          client,
          burrow,
          setupId,
          step: state.step,
          file,
          signal: ctrl.signal,
          onProgress: (fraction) => {
            if (!ctrl.signal.aborted && state.mounted) {
              setView((v) =>
                v.phase === 'step' && v.busy ? { ...v, busy: { ...v.busy, progress: fraction } } : v,
              );
            }
          },
        });
        if (ctrl.signal.aborted) return;
        await settle(turn, setup);
      } catch (err) {
        if (!ctrl.signal.aborted) failRequest(err);
      }
    },
    [burrow, client, failRequest, now, settle, setup],
  );

  /** Stops the setup: what is in flight is dropped and the server aborts the integration's wait. */
  const cancel = useCallback(() => {
    const state = live.current;
    state.abort?.abort();
    state.abort = null;
    const open = state.setupId;
    state.setupId = null;
    state.step = null;
    cancelOnServer(open);
    setView({ phase: 'idle' });
    setSetup(null);
  }, [cancelOnServer]);

  return { view, setup, begin, answer, sendFile, cancel };
}
