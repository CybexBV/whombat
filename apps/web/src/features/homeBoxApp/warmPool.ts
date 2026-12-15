/**
 * Warm in-memory handoff & query cache pool for Whombat Home in the browser.
 *
 * 1. Manage → Home handoff: when the Manage page opens a sealed session to a Home box and the user taps that Home box,
 *    Manage releases the connection into a 60-second handoff window so `HomeBoxHub.connection(box)` adopts the ALREADY
 *    OPEN session in 0 ms instead of tearing it down and re-handshaking TLS + Noise XX.
 * 2. Warm per-box `QueryClient`: keeps a Home box's own query cache warm for 10 minutes after navigating away so
 *    returning paints on frame 0. Strictly isolated per box peer id and immediately wiped on refusal, removal, forget,
 *    or sign-out (`onWebHomeCacheWipe`).
 */
import type { QueryClient } from '@tanstack/react-query';
import type { HomeConnection } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { useEffect, useRef } from 'react';
import { clearWebHomeStartSnapshot, onWebHomeCacheWipe } from './startCache';

/** How long Manage's open Home connection stays warm for `HomeBoxHub` to adopt after Manage unmounts. */
export const WEB_HOME_HANDOFF_MS = 60_000;
/** How long a Home box's `QueryClient` stays warm in memory after its pages unmount. */
export const WEB_HOME_QUERY_WARM_MS = 10 * 60_000;

interface HandoffEntry {
  connection: HomeConnection;
  users: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface WarmClientEntry {
  client: QueryClient;
  users: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const handoffs = new Map<string, HandoffEntry>();
const DEFAULT_SCOPE = {};
const scopedWarmClients = new WeakMap<object, Map<string, WarmClientEntry>>();
const liveClientMaps = new Set<Map<string, WarmClientEntry>>();
let wipeHooked = false;

function mapForScope(scope: object | null | undefined): Map<string, WarmClientEntry> {
  const key = scope ?? DEFAULT_SCOPE;
  let map = scopedWarmClients.get(key);
  if (!map) {
    map = new Map();
    scopedWarmClients.set(key, map);
    liveClientMaps.add(map);
  }
  return map;
}

function ensureWipeHook(): void {
  if (wipeHooked) return;
  wipeHooked = true;
  onWebHomeCacheWipe(() => {
    dropAllWarmWebHomes();
  });
}

/**
 * Holds a Home connection for Manage (or another transient page), keeping it warm for `handoffMs` after release so
 * `claimWarmWebHomeConnection(box)` can adopt the live session with 0 ms handshake delay.
 */
export function holdWarmWebHomeConnection(
  box: string,
  make: () => HomeConnection,
  handoffMs = WEB_HOME_HANDOFF_MS,
): { connection: HomeConnection; release: () => void } {
  ensureWipeHook();
  let entry = handoffs.get(box);
  if (!entry) {
    entry = { connection: make(), users: 0, timer: null };
    handoffs.set(box, entry);
  } else if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const mine = entry;
  mine.users += 1;
  let released = false;
  return {
    connection: mine.connection,
    release() {
      if (released) return;
      released = true;
      mine.users = Math.max(0, mine.users - 1);
      if (mine.users > 0 || handoffs.get(box) !== mine) return;
      const st = mine.connection.state();
      if (st.phase === 'refused' || (st.phase === 'closed' && st.why === 'removed') || handoffMs <= 0) {
        handoffs.delete(box);
        mine.connection.close();
        return;
      }
      mine.timer = setTimeout(() => {
        mine.timer = null;
        if (handoffs.get(box) === mine && mine.users <= 0) {
          handoffs.delete(box);
          mine.connection.close();
        }
      }, handoffMs);
    },
  };
}

/** How long an adopted warm connection may sit quiet before we verify liveness on claim. */
const CLAIM_PROBE_IDLE_MS = 10_000;

/** Adopts a warm Home connection started by Manage, removing it from the transient handoff map. */
export function claimWarmWebHomeConnection(box: string): HomeConnection | null {
  const entry = handoffs.get(box);
  if (!entry) return null;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  handoffs.delete(box);
  const st = entry.connection.state();
  if (st.phase === 'refused' || (st.phase === 'closed' && st.why === 'removed')) {
    entry.connection.close();
    return null;
  }
  if (st.phase === 'open') {
    const last = entry.connection.lastActivityAt?.() ?? null;
    if (last !== null && Date.now() - last > CLAIM_PROBE_IDLE_MS) {
      void entry.connection.probe?.(2_000);
    }
  }
  return entry.connection;
}

/** Acquires (or creates) a warm per-box `QueryClient` scoped to `hub` so it stays warm across page navigation without leaking across distinct hubs. */
export function acquireWarmWebHomeQueryClient(
  box: string,
  options: { scope?: object | null; warmMs?: number } = {},
): { client: QueryClient; release: () => void } {
  ensureWipeHook();
  const warmMs = options.warmMs ?? WEB_HOME_QUERY_WARM_MS;
  const map = mapForScope(options.scope);
  let entry = map.get(box);
  if (!entry) {
    entry = { client: makeHomeBoxQueryClient(), users: 0, timer: null };
    map.set(box, entry);
  } else if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const mine = entry;
  mine.users += 1;
  let released = false;
  return {
    client: mine.client,
    release() {
      if (released) return;
      released = true;
      mine.users = Math.max(0, mine.users - 1);
      if (mine.users > 0 || map.get(box) !== mine) return;
      if (warmMs <= 0) {
        map.delete(box);
        mine.client.clear();
        return;
      }
      mine.timer = setTimeout(() => {
        mine.timer = null;
        if (map.get(box) === mine && mine.users <= 0) {
          map.delete(box);
          mine.client.clear();
        }
      }, warmMs);
    },
  };
}

/** React hook acquiring a warm per-box `QueryClient` scoped to `scope` (the `HomeBoxHub`) synchronously when `box` changes. */
export function useWarmWebHomeQueryClient(box: string, scope: object | null): QueryClient {
  const ref = useRef<{
    box: string;
    scope: object | null;
    held: { client: QueryClient; release: () => void };
  } | null>(null);
  if (!ref.current || ref.current.box !== box || ref.current.scope !== scope) {
    ref.current = { box, scope, held: acquireWarmWebHomeQueryClient(box, { scope }) };
  }
  const held = ref.current.held;
  useEffect(() => () => held.release(), [held]);
  return held.client;
}

/** Immediately drops one Home box's warm handoff connection, warm query cache, and encrypted disk snapshot. */
export function dropWarmWebHome(box: string, scope?: object | null): void {
  const h = handoffs.get(box);
  if (h) {
    if (h.timer) clearTimeout(h.timer);
    handoffs.delete(box);
    h.connection.close();
  }
  if (scope) {
    const map = scopedWarmClients.get(scope);
    const q = map?.get(box);
    if (map && q) {
      if (q.timer) clearTimeout(q.timer);
      map.delete(box);
      q.client.clear();
    }
  } else {
    for (const map of liveClientMaps) {
      const q = map.get(box);
      if (q) {
        if (q.timer) clearTimeout(q.timer);
        map.delete(box);
        q.client.clear();
      }
    }
  }
  void clearWebHomeStartSnapshot(box);
}

/** Immediately closes every warm handoff connection and clears all in-memory Home query caches (sign-out / wipe). */
export function dropAllWarmWebHomes(): void {
  for (const h of handoffs.values()) {
    if (h.timer) clearTimeout(h.timer);
    h.connection.close();
  }
  handoffs.clear();
  for (const map of liveClientMaps) {
    for (const q of map.values()) {
      if (q.timer) clearTimeout(q.timer);
      q.client.clear();
    }
    map.clear();
  }
}
