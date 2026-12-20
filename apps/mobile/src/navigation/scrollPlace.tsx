import { createContext, useContext, useLayoutEffect, useMemo } from 'react';

/** A small set of offsets for this navigator alone. Keys are local to the person's encrypted saved place. */
export function scrollPositions() {
  const values = new Map<string, number>();
  const record = (key: string, offset: number | null) => {
    values.delete(key);
    if (offset === null || !Number.isFinite(offset) || offset < 0 || offset > 10_000_000) return;
    if (values.size >= 24) values.delete(values.keys().next().value ?? '');
    values.set(key, offset);
  };
  return {
    restore(entries: Record<string, number>) {
      for (const [key, value] of Object.entries(entries)) record(key, value);
    },
    snapshot: () => Object.fromEntries(values),
    read: (key: string) => values.get(key),
    record,
    clear: () => values.clear(),
  };
}

export const ScrollPositions = createContext<ReturnType<typeof scrollPositions> | null>(null);

/** Wait for the list to have enough content. A drag or an explicit link always wins. */
export function useScrollPlace(key: string | null, linked = false) {
  const positions = useContext(ScrollPositions);
  const place = useMemo(() => {
    let pending = key && positions ? positions.read(key) : undefined;
    return {
      pending: () => pending !== undefined,
      sized(height: number, move: (y: number) => void) {
        if (pending === undefined || height < pending) return false;
        const offset = pending;
        pending = undefined;
        move(offset);
        return true;
      },
      drag() {
        pending = undefined;
      },
      record(y: number | null) {
        if (key && pending === undefined) positions?.record(key, y);
      },
    };
  }, [positions, key]);
  // Once the link is consumed, removing its anchor must not bring back the previous offset.
  useLayoutEffect(() => {
    if (linked) place.drag();
  }, [place, linked]);
  return place;
}
