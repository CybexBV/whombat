/**
 * Whombat House React hooks (shared by web and mobile): typed reads and paged lists, `house.watch` while a
 * room sheet is open (reading the room only after watch answers), mutations for every owner op, and
 * 300 ms tap pending/outcome state.
 */
import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  type AnyEndpoint,
  api,
  type HouseDevicesFilter,
  type HouseDevicesPageResponse,
} from '@whombat/core/contracts';
import type {
  HouseActionResult,
  HouseDeviceDetail,
  HouseRoomDetail,
  ProjectedHouseCapability,
} from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { HOUSE_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallInput, CommitResult, ResponseData } from '../http/types';
import { HOUSE_READS, installHouseLiveMerge, invalidateHouseQueries } from '../query/house';
import { endpointKey, queryKeys } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook, useBootstrapSelect } from '../react/queries';
import { HouseWatchReporter } from '../session/house-watch';
import { rememberAlarmNotReporting } from './alarm-react';
import { formatHouseError } from './format';
import { HOUSE_PENDING_DELAY_MS, houseAnswerLost, houseRefusal, houseSetupPreviewAvailable } from './index';
import {
  formatHouseSettingValue,
  HOUSE_SETTING_TAKE_MS,
  type HouseSetting,
  houseControlsWords,
  houseSetting,
  houseSettingAction,
  houseSettingMatches,
  houseSettingWithValue,
} from './setting';
import { rememberHouseStatus } from './status';

export * from './alarm-react';
export * from './appleHomeReact';
export * from './automations-react';
export * from './cold-watch-react';
export * from './scenes-react';

const h = api.house;
const FRESH_MS = 30_000;
const NO_PAGES: readonly never[] = [];

function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

function read<E extends AnyEndpoint>(ep: E) {
  const hook = queryHook(ep);
  return (input: Parameters<typeof hook>[0], options?: QueryHookOptions<E>) =>
    hook(input, { retry: false, staleTime: FRESH_MS, ...options });
}

export const useHouseOverview = read(h.overview);
export const useHouseRoom = read(h.room);
export const useHouseSettings = read(h.settings);
export const useHouseDevices = read(h.devices);

/**
 * Read-only preview of all eligible sources, rooms, groups and unclassified switches before creating a house
 * (session minor 51+, `HOUSE_SETUP_PREVIEW_MINOR`); disabled on older boxes. Callers filter rooms and switches locally as sources are toggled
 * so toggling never re-reads Home Assistant registries.
 */
export function useHousePreview(burrow: string | null | undefined, options?: { enabled?: boolean }) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = !client.session || houseSetupPreviewAvailable(protocol);
  const enabled = Boolean(burrow) && supported && (options?.enabled ?? true);
  return useQuery<ResponseData<typeof h.preview>, Error>({
    queryKey: endpointKey(h.preview, { params: { burrow: burrow ?? '' } } as never),
    enabled,
    retry: false,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      okOrThrow(
        await client.request(h.preview, {
          params: { burrow: burrow ?? '' },
          signal,
        }),
      ),
  });
}

/**
 * Manages the `HouseWatchReporter` for the current session: installs `liveVersion` merge on the
 * QueryClient and keeps `house.watch` in step across room changes and reconnects.
 */
export function useHouseWatchReporter(): HouseWatchReporter | null {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const session = client.session ?? null;
  const [reporter, setReporter] = useState<HouseWatchReporter | null>(null);

  useEffect(() => {
    if (!session) {
      // Fixture/HTTP-only mode still benefits from liveVersion merge if frames are injected in tests.
      const off = installHouseLiveMerge(qc);
      setReporter(null);
      return off;
    }
    const next = new HouseWatchReporter(session, { queryClient: qc });
    setReporter(next);
    return () => {
      next.close();
      setReporter(null);
    };
  }, [session, qc]);

  return reporter;
}

/**
 * Watches `roomId` with `house.watch` while a room sheet is open and reads the room (`house.room`, paged)
 * only AFTER `house.watch` has answered so the server is already subscribed to the room's live entities.
 */
export function useHouseRoomWatch(
  burrow: string | null | undefined,
  roomId: string | null | undefined,
  reporter: HouseWatchReporter | null,
) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const hasSessionWatch = Boolean(client.session) && protocolAtLeast(protocol, HOUSE_MINOR);
  const [readyRoomId, setReadyRoomId] = useState<string | null>(null);

  useEffect(() => {
    if (!roomId) {
      setReadyRoomId(null);
      void reporter?.set(null);
      return;
    }
    if (!hasSessionWatch) {
      setReadyRoomId(roomId);
      return;
    }
    // Wait until the session's HouseWatchReporter has mounted before reading the room.
    if (!reporter) {
      setReadyRoomId(null);
      return;
    }
    let cancelled = false;
    setReadyRoomId(null);
    void reporter.set(roomId).finally(() => {
      if (!cancelled) setReadyRoomId(roomId);
    });
    return () => {
      cancelled = true;
      void reporter.set(null);
    };
  }, [roomId, hasSessionWatch, reporter]);

  const watchReady = Boolean(roomId) && readyRoomId === roomId;
  const pages = useHouseRoomPages(burrow, watchReady ? roomId : null);
  return {
    watchReady,
    ...pages,
  };
}

/** Paged room devices (`house.room`, keyset cursor) sharing the base room query key so live frames patch it. */
export function useHouseRoomPages(burrow: string | null | undefined, roomId: string | null | undefined) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow && roomId);
  const params = { burrow: burrow ?? '', roomId: roomId ?? '' };
  const query = useInfiniteQuery<
    HouseRoomDetail,
    Error,
    InfiniteData<HouseRoomDetail, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: endpointKey(h.room, { params }),
    enabled,
    retry: false,
    staleTime: FRESH_MS,
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) =>
      okOrThrow(
        await client.request(h.room, {
          params,
          query: pageParam ? { cursor: pageParam } : {},
          signal,
        }),
      ),
  });
  const first = query.data?.pages[0] ?? null;
  const devices = query.data ? query.data.pages.flatMap((p) => p.devices) : [];
  return {
    room: first?.room ?? null,
    devices,
    totalDevices: first?.totalDevices ?? devices.length,
    sourcesNotAnswering: first?.sourcesNotAnswering ?? [],
    pages: query.data?.pages ?? NO_PAGES,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    more: () => {
      if (!query.isFetching && query.hasNextPage) void query.fetchNextPage({ cancelRefetch: false });
    },
    refetch: query.refetch,
  };
}

/** Paged device detail (`house.device`, `allReadings`) for More detail drawers. */
export function useHouseDevicePages(burrow: string | null | undefined, deviceId: string | null | undefined) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow && deviceId);
  const params = { burrow: burrow ?? '', deviceId: deviceId ?? '' };
  const query = useInfiniteQuery<
    HouseDeviceDetail,
    Error,
    InfiniteData<HouseDeviceDetail, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: endpointKey(h.device, { params }),
    enabled,
    retry: false,
    staleTime: FRESH_MS,
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) =>
      okOrThrow(
        await client.request(h.device, {
          params,
          query: pageParam ? { cursor: pageParam } : {},
          signal,
        }),
      ),
  });
  const first = query.data?.pages[0] ?? null;
  const allReadings = query.data ? query.data.pages.flatMap((p) => p.allReadings) : [];
  return {
    device: first?.device ?? null,
    allReadings,
    totalReadings: first?.totalReadings ?? allReadings.length,
    sourcesNotAnswering: first?.sourcesNotAnswering ?? [],
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    more: () => {
      if (!query.isFetching && query.hasNextPage) void query.fetchNextPage({ cancelRefetch: false });
    },
    refetch: query.refetch,
  };
}

/** Paged owner device list (`house.devices`) filtered by `all`, `to_place`, `to_mark`, or `gone`. */
export function useHouseDevicesPages(
  burrow: string | null | undefined,
  filter: HouseDevicesFilter,
  q?: string,
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow) && (options?.enabled ?? true);
  const params = { burrow: burrow ?? '' };
  const trimmedQ = q?.trim() || undefined;
  const baseQuery = { filter, ...(trimmedQ ? { q: trimmedQ } : {}) };
  const query = useInfiniteQuery<
    HouseDevicesPageResponse,
    Error,
    InfiniteData<HouseDevicesPageResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [...endpointKey(h.devices, { params, query: baseQuery }), 'pages'],
    enabled,
    retry: false,
    staleTime: FRESH_MS,
    placeholderData: keepPreviousData,
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) =>
      okOrThrow(
        await client.request(h.devices, {
          params,
          query: { ...baseQuery, ...(pageParam ? { cursor: pageParam } : {}) },
          signal,
        }),
      ),
  });
  const first = query.data?.pages[0] ?? null;
  const devices = query.data ? query.data.pages.flatMap((p) => p.devices) : [];
  return {
    devices,
    total: first?.total ?? devices.length,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    more: () => {
      if (!query.isFetching && query.hasNextPage) void query.fetchNextPage({ cancelRefetch: false });
    },
    refetch: query.refetch,
  };
}

/** Everyday capability action (`house.act`). */
export function useHouseAct(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseActionResult, Error, CallInput<typeof h.act>['body']>({
    mutationFn: async (body) => okOrThrow(await client.request(h.act, { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.overview', 'house.room', 'house.device']);
    },
  });
}

/** Door, gate, garage, lock or alarm action (`house.door`, never resent automatically). */
export function useHouseDoor(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseActionResult, Error, CallInput<typeof h.door>['body']>({
    mutationFn: async (body) => okOrThrow(await client.request(h.door, { params: { burrow }, body })),
    onSuccess: (result, body) => {
      // An arm answer is the only place that names sensors that aren't reporting; the alarm card keeps them.
      const command = body.action.kind === 'door' ? body.action.command : null;
      if (command?.startsWith('arm_') || command === 'disarm') {
        rememberAlarmNotReporting(body.capabilityId, command === 'disarm' ? null : result.bypassedSensors);
      }
    },
    onSettled: () => {
      // The alarm settings' “Now” line follows an arm or disarm too.
      invalidateHouseQueries(qc, ['house.overview', 'house.room', 'house.alarm.get']);
    },
  });
}

/** Sets up to eight tiles in the viewer's For you row (`house.forYou.set`). */
export function useHouseForYouSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    ResponseData<(typeof h)['forYou.set']>,
    Error,
    CallInput<(typeof h)['forYou.set']>['body']
  >({
    mutationFn: async (body) =>
      okOrThrow(await client.request(h['forYou.set'], { params: { burrow }, body })),
    onSuccess: (data) => {
      qc.setQueryData(
        endpointKey(h.overview, { params: { burrow } }),
        (old: ResponseData<typeof h.overview> | undefined) => (old ? { ...old, forYou: data.tiles } : old),
      );
    },
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.overview']);
    },
  });
}

/** Creates the house (`house.setup`) and immediately updates the remembered status cache. */
export function useHouseSetup(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<ResponseData<typeof h.setup>, Error, CallInput<typeof h.setup>['body']>({
    mutationFn: async (body) => okOrThrow(await client.request(h.setup, { params: { burrow }, body })),
    onSuccess: (data) => {
      const nextStatus = {
        exists: true as const,
        houseId: data.houseId,
        name: data.name,
        role: 'owner' as const,
        permissions: {
          see: true,
          use: true,
          doors: true,
          cameras: true,
          alerts: true,
          technical: true,
        },
      };
      rememberHouseStatus(burrow, nextStatus);
      qc.setQueryData(endpointKey(h.status, { params: { burrow } }), nextStatus);
    },
    onSettled: () => {
      invalidateHouseQueries(qc, HOUSE_READS);
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.native.found') });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.native.instances') });
    },
  });
}

/** Removes the house (`house.remove`, exact name confirmation) and clears cached House reads. */
export function useHouseRemove(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<ResponseData<typeof h.remove>, Error, CallInput<typeof h.remove>['body']>({
    mutationFn: async (body) => okOrThrow(await client.request(h.remove, { params: { burrow }, body })),
    onSuccess: () => {
      for (const id of HOUSE_READS) {
        if (id === 'house.status') continue;
        qc.removeQueries({ queryKey: queryKeys.scope(id) });
      }
      qc.removeQueries({ queryKey: queryKeys.scope('house.preview') });
      rememberHouseStatus(burrow, { exists: false });
      qc.setQueryData(endpointKey(h.status, { params: { burrow } }), { exists: false });
    },
  });
}

/** Updates rooms, groups, house name, sensors, limits or sources under the revision guard (`house.rooms.set`). */
export function useHouseRoomsSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    ResponseData<(typeof h)['rooms.set']>,
    Error,
    CallInput<(typeof h)['rooms.set']>['body']
  >({
    mutationFn: async (body) => okOrThrow(await client.request(h['rooms.set'], { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, HOUSE_READS);
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.native.found') });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.native.instances') });
    },
  });
}

/** Input to `useHouseDevicesSet`: `name` is sent ONLY when `nameEdited` is true (never pin a localized `nameKey`). */
export type HouseDevicesSetInput = Omit<CallInput<(typeof h)['devices.set']>['body'], 'name'> & {
  name?: string | undefined;
  /** Must be true for `name` to be sent; prevents echoing a localized `nameKey` display string. */
  nameEdited?: boolean | undefined;
};

/** Updates a single device's placement, room, class, limits, paired contact, visibility or removal (`house.devices.set`). */
export function useHouseDevicesSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<ResponseData<(typeof h)['devices.set']>, Error, HouseDevicesSetInput>({
    mutationFn: async (input) => {
      const { name, nameEdited, ...rest } = input;
      const body: CallInput<(typeof h)['devices.set']>['body'] = {
        ...rest,
        ...(nameEdited && name?.trim() ? { name: name.trim() } : {}),
      };
      return okOrThrow(await client.request(h['devices.set'], { params: { burrow }, body }));
    },
    onSettled: () => {
      invalidateHouseQueries(qc, HOUSE_READS);
    },
  });
}

/** Confirms or updates Home Assistant user to Whombat person mappings (`house.people.set`). */
export function useHousePeopleSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    ResponseData<(typeof h)['people.set']>,
    Error,
    CallInput<(typeof h)['people.set']>['body']
  >({
    mutationFn: async (body) =>
      okOrThrow(await client.request(h['people.set'], { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.settings', 'house.room']);
    },
  });
}

/** Sets one member's House permissions and the tiles their For you starts with (`house.permissions.set`, owner only). */
export function useHousePermissionsSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    ResponseData<(typeof h)['permissions.set']>,
    Error,
    CallInput<(typeof h)['permissions.set']>['body']
  >({
    mutationFn: async (body) =>
      okOrThrow(await client.request(h['permissions.set'], { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.settings']);
    },
  });
}

/** Per-control state for the tap lifecycle: instant visual feedback, pending after 300 ms, then outcome. */
export interface HouseTapEntry {
  /** Optimistic value shown immediately on tap (e.g. boolean for switch, number for target temp). */
  optimistic?: unknown;
  /** True only once 300 ms have passed without an answer from the box. */
  pending: boolean;
  /** Final outcome once settled (cleared shortly after, or immediately on next tap). */
  outcome?: {
    kind: 'done' | 'failed' | 'not_confirmed';
    errorCode?: string | null;
    reason?: 'device_range' | 'member_limits' | null;
    detail?: string | null;
  };
}

/**
 * Tracks instant tap feedback for House controls: shows the tap at once, marks it `pending` only if no
 * answer comes back within `delayMs` (300 ms), then records its outcome (`done`, `failed`, `not_confirmed`).
 */
export function useHouseTapState(delayMs = HOUSE_PENDING_DELAY_MS) {
  const [entries, setEntries] = useState<Record<string, HouseTapEntry>>({});
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const seqRef = useRef<Map<string, number>>(new Map());
  // Keys with a command on its way, kept outside React state so a second tap in the same frame sees it.
  const inFlight = useRef<Set<string>>(new Set());

  // Set once the screen is gone: a command that answers after that starts no timer and changes no state.
  const gone = useRef(false);

  useEffect(() => {
    const map = timers.current;
    gone.current = false;
    return () => {
      gone.current = true;
      for (const t of map.values()) clearTimeout(t);
      map.clear();
    };
  }, []);

  const clearTimer = useCallback((key: string) => {
    const existing = timers.current.get(key);
    if (existing) {
      clearTimeout(existing);
      timers.current.delete(key);
    }
  }, []);

  const run = useCallback(
    async <T extends HouseActionResult>(
      key: string,
      optimistic: unknown,
      action: () => Promise<T>,
    ): Promise<T | null> => {
      clearTimer(key);
      const runSeq = (seqRef.current.get(key) ?? 0) + 1;
      seqRef.current.set(key, runSeq);
      inFlight.current.add(key);

      setEntries((prev) => ({
        ...prev,
        [key]: { optimistic, pending: false },
      }));

      const timer = setTimeout(() => {
        if (seqRef.current.get(key) !== runSeq) return;
        setEntries((prev) => {
          const cur = prev[key];
          if (!cur || cur.outcome) return prev;
          return { ...prev, [key]: { ...cur, pending: true } };
        });
      }, delayMs);
      timers.current.set(key, timer);

      try {
        const result = await action();
        if (gone.current || seqRef.current.get(key) !== runSeq) return result;
        clearTimer(key);
        if (result.outcome === 'done') {
          // Successful tap settles cleanly; keep optimistic value briefly until refetch/frame lands.
          setEntries((prev) => ({
            ...prev,
            [key]: { optimistic, pending: false, outcome: { kind: 'done' } },
          }));
          const clearDone = setTimeout(() => {
            if (seqRef.current.get(key) !== runSeq) return;
            setEntries((prev) => {
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }, 1200);
          timers.current.set(key, clearDone);
        } else {
          setEntries((prev) => ({
            ...prev,
            [key]: {
              pending: false,
              outcome: {
                kind: result.outcome,
                errorCode: result.errorCode ?? null,
                detail: result.detail ?? null,
              },
            },
          }));
        }
        return result;
      } catch (err) {
        if (gone.current || seqRef.current.get(key) !== runSeq) return null;
        clearTimer(key);
        const details = (err as { details?: { code?: string; reason?: 'device_range' | 'member_limits' } })
          ?.details;
        setEntries((prev) => ({
          ...prev,
          [key]: {
            pending: false,
            outcome: {
              kind: 'failed',
              errorCode: details?.code ?? 'failed',
              reason: details?.reason ?? null,
            },
          },
        }));
        return null;
      } finally {
        if (seqRef.current.get(key) === runSeq) inFlight.current.delete(key);
      }
    },
    [clearTimer, delayMs],
  );

  /** Like `run`, but a tap while the same key's command is still on its way sends nothing (doors, blinds). */
  const runOnce = useCallback(
    async <T extends HouseActionResult>(
      key: string,
      optimistic: unknown,
      action: () => Promise<T>,
    ): Promise<T | null> => (inFlight.current.has(key) ? null : run(key, optimistic, action)),
    [run],
  );

  /** Whether `key`'s command is on its way and has no answer yet. */
  const busy = useCallback(
    (key: string): boolean => {
      const entry = entries[key];
      return Boolean(entry && !entry.outcome);
    },
    [entries],
  );

  const clear = useCallback(
    (key: string) => {
      clearTimer(key);
      setEntries((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    [clearTimer],
  );

  return { entries, run, runOnce, busy, clear };
}

/** A setting's change on its way: sent and not answered yet, or answered and not on the device yet. */
type SettingChange = { value: string | number; phase: 'sending' | 'waiting' };

export interface HouseSettingChange {
  /** The setting as the device has it now, or null when the capability isn't one. */
  setting: HouseSetting | null;
  /** What the row shows: the value sent while the device takes it, else the device's own. */
  shown: HouseSetting | null;
  /** “Setting to 55°C…” while the box hasn't answered. */
  sendingLine: string | null;
  /** Why the last change didn't happen: the box's refusal, a lost answer, or a device that didn't take it. */
  problem: string | null;
  setProblem: (problem: string | null) => void;
  /** True from the send until the box answers; a second send meanwhile is dropped. */
  sending: boolean;
  send: (value: string | number) => Promise<void>;
}

/**
 * Changes a device's setting (a choice or a number) the way the room sheet and More detail show it, on web and phone:
 * “Setting to 55°C…” while the box hasn't answered; after it says done, the new value until the device's state has it;
 * the device's real value and a plain line when it hasn't within `takeMs`; and the box's refusal, or that no answer
 * came, in words.
 */
export function useHouseSettingChange(
  burrow: string,
  deviceId: string,
  cap: ProjectedHouseCapability,
  locale: string,
  opts: { takeMs?: number } = {},
): HouseSettingChange {
  const { mutateAsync } = useHouseAct(burrow);
  const takeMs = opts.takeMs ?? HOUSE_SETTING_TAKE_MS;
  const [change, setChange] = useState<SettingChange | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const sendingNow = useRef(false);
  const setting = houseSetting(cap);
  const settingNow = useRef(setting);
  settingNow.current = setting;

  const taken = change?.phase === 'waiting' && setting !== null && houseSettingMatches(setting, change.value);
  useEffect(() => {
    if (taken) setChange(null);
  }, [taken]);

  // The device has `takeMs` to show the value the box sent; after that the row shows what it really is.
  useEffect(() => {
    if (change?.phase !== 'waiting') return;
    const timer = setTimeout(() => {
      const now = settingNow.current;
      setChange(null);
      if (now && houseSettingMatches(now, change.value)) return;
      setProblem(
        interpolate(houseControlsWords(locale).notTaken, {
          value: now ? formatHouseSettingValue(houseSettingWithValue(now, change.value), locale) : '',
        }),
      );
    }, takeMs);
    return () => clearTimeout(timer);
  }, [change, locale, takeMs]);

  const send = useCallback(
    async (value: string | number) => {
      if (sendingNow.current) return;
      sendingNow.current = true;
      setProblem(null);
      setChange({ value, phase: 'sending' });
      try {
        const res = await mutateAsync({
          deviceId,
          capabilityId: cap.id,
          action: houseSettingAction(value),
        });
        if (res.outcome === 'done') {
          setChange({ value, phase: 'waiting' });
        } else {
          setChange(null);
          setProblem(
            formatHouseError(
              res.errorCode ?? (res.outcome === 'not_confirmed' ? 'not_confirmed' : 'failed'),
              locale,
            ),
          );
        }
      } catch (err) {
        setChange(null);
        // A refusal says why; an answer that never came says so, since the device may have changed all the same.
        const ref = houseAnswerLost(err) ? null : houseRefusal(err);
        setProblem(
          ref
            ? formatHouseError(ref.code, locale, { reason: ref.reason })
            : formatHouseError('not_confirmed', locale),
        );
      } finally {
        sendingNow.current = false;
      }
    },
    [mutateAsync, cap.id, deviceId, locale],
  );

  const shown = setting && change ? houseSettingWithValue(setting, change.value) : setting;
  const sendingLine =
    setting && change?.phase === 'sending'
      ? interpolate(houseControlsWords(locale).settingTo, {
          value: formatHouseSettingValue(houseSettingWithValue(setting, change.value), locale),
        })
      : null;
  return {
    setting,
    shown,
    sendingLine,
    problem,
    setProblem,
    sending: change?.phase === 'sending',
    send,
  };
}

/**
 * The house's time zone, its burrow's, which the box groups history and energy days in: charts label in it too, so a
 * viewer abroad sees the house's own hours. The viewer's own only until the burrow has been read.
 */
export function useHouseTimeZone(burrow: string): string {
  const zone = useBootstrapSelect(burrow, (b) => b.burrow.timeZone);
  return zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}
