import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import type { ScrollView, ScrollViewProps } from 'react-native';

const isAllList = (key: string) => key.startsWith('all/');

/** A bounded set of offsets for one navigator or one All Whombats session. */
export function scrollPositions({ boxOnly = false } = {}) {
  const values = new Map<string, number>();
  const record = (key: string, offset: number | null) => {
    // Older saved places may also contain mixed lists. Those belong only to the current All session.
    if (boxOnly && isAllList(key)) return;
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
export const AllScrollPositions = createContext<ReturnType<typeof scrollPositions> | null>(null);

/** Wait for the list to have enough content. A drag or an explicit link always wins. */
export function useScrollPlace(key: string | null, linked = false) {
  const local = useContext(ScrollPositions);
  const all = useContext(AllScrollPositions);
  const positions = all && key && isAllList(key) ? all : local;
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

/** Keep list offsets separate from a single Whombat’s list and wait for its rows before scrolling. */
export function useListScrollPlace(key: string, ready: boolean, onDrag?: () => void) {
  const ref = useRef<ScrollView>(null);
  const place = useScrollPlace(key);
  // Mixed lists fill one Whombat at a time. An early scroll would stop at the end of the first batch.
  const mixed = isAllList(key);
  const size = useRef({ viewport: 0, content: 0 });
  const restore = () => {
    const { viewport, content } = size.current;
    if (!ready || (mixed && !viewport)) return;
    const available = mixed ? Math.ceil(content - viewport) : content;
    place.sized(available, (y) => ref.current?.scrollTo({ y, animated: false }));
  };
  return {
    ref,
    onLayout: mixed
      ? ({ nativeEvent }) => {
          size.current.viewport = nativeEvent.layout.height;
          restore();
        }
      : undefined,
    onContentSizeChange: (_, height) => {
      size.current.content = height;
      restore();
    },
    onScroll: ({ nativeEvent }) => {
      if (ready) place.record(Math.max(0, nativeEvent.contentOffset.y));
    },
    onScrollBeginDrag: () => {
      place.drag();
      onDrag?.();
    },
  } satisfies ScrollViewProps & { ref: typeof ref };
}
