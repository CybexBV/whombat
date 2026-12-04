/**
 * The freezer and fridge list's writer (`@whombat/client/house/react`): each tap shows at once, one save goes after the
 * taps stop, and a sensor's saves go one after another, so a quick − − + can't land out of order.
 */
import type { HouseColdWatch } from '@whombat/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useHouseDevicesSet } from './react';

/** How long after the last tap on − or + the limit is saved. */
export const HOUSE_COLD_WATCH_SAVE_DELAY_MS = 700;

interface Waiting {
  deviceId: string;
  watch: HouseColdWatch | null;
}

export function useHouseColdWatchWriter(
  burrow: string,
  handlers: { onSaved: () => void; onError: () => void },
  delayMs = HOUSE_COLD_WATCH_SAVE_DELAY_MS,
) {
  const { mutateAsync } = useHouseDevicesSet(burrow);
  // What the list shows for a sensor from the first tap on, until a save fails.
  const [shown, setShown] = useState<Record<string, HouseColdWatch | null>>({});
  const waiting = useRef(new Map<string, Waiting>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const queue = useRef(new Map<string, Promise<void>>());
  const latestHandlers = useRef(handlers);
  latestHandlers.current = handlers;

  const flush = useCallback(
    (capabilityId: string) => {
      timers.current.delete(capabilityId);
      const next = waiting.current.get(capabilityId);
      if (!next) return;
      waiting.current.delete(capabilityId);
      const before = queue.current.get(capabilityId) ?? Promise.resolve();
      const run = before.then(async () => {
        try {
          await mutateAsync({ deviceId: next.deviceId, coldWatch: { capabilityId, watch: next.watch } });
          // Said once, when the last change of a burst is in.
          if (!waiting.current.has(capabilityId)) latestHandlers.current.onSaved();
        } catch {
          setShown((prev) => {
            const { [capabilityId]: _dropped, ...rest } = prev;
            return rest;
          });
          latestHandlers.current.onError();
        }
      });
      queue.current.set(capabilityId, run);
    },
    [mutateAsync],
  );

  /** Shows a sensor's new watch at once and saves it: after the taps stop, or straight away (`now`). */
  const set = useCallback(
    (deviceId: string, capabilityId: string, watch: HouseColdWatch | null, opts?: { now?: boolean }) => {
      setShown((prev) => ({ ...prev, [capabilityId]: watch }));
      waiting.current.set(capabilityId, { deviceId, watch });
      const timer = timers.current.get(capabilityId);
      if (timer) clearTimeout(timer);
      if (opts?.now) flush(capabilityId);
      else
        timers.current.set(
          capabilityId,
          setTimeout(() => flush(capabilityId), delayMs),
        );
    },
    [flush, delayMs],
  );

  // Closing the list doesn't lose a change still waiting for its save.
  useEffect(
    () => () => {
      for (const [capabilityId, timer] of timers.current) {
        clearTimeout(timer);
        flush(capabilityId);
      }
    },
    [flush],
  );

  const watchOf = (capabilityId: string, saved: HouseColdWatch | null): HouseColdWatch | null =>
    capabilityId in shown ? (shown[capabilityId] ?? null) : saved;

  return { set, watchOf };
}
