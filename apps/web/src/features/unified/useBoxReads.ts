import { useCallback, useMemo, useState } from 'react';
import type { ReadyBox } from './allContext';

type Source = Pick<ReadyBox, 'device' | 'services' | 'burrow'>;

export type BoxReadListener<T> = (source: Source, value: T) => () => void;

/** A row belongs to the session that read it, even when the next session has the same device id. */
export function useBoxReads<T>(ready: readonly ReadyBox[]) {
  const [results, setResults] = useState(new Map<string, { source: Source; value: T }>());
  const onRead = useCallback<BoxReadListener<T>>((source, value) => {
    const entry = { source, value };
    setResults((current) => new Map(current).set(source.device, entry));
    return () => {
      setResults((current) => {
        if (current.get(source.device) !== entry) return current;
        const next = new Map(current);
        next.delete(source.device);
        return next;
      });
    };
  }, []);
  const reads = useMemo(() => {
    const current = new Map<string, T>();
    for (const { device, burrow, services } of ready) {
      const entry = results.get(device);
      if (entry?.source.services === services && entry.source.burrow === burrow)
        current.set(device, entry.value);
    }
    return current;
  }, [ready, results]);
  return { reads, onRead };
}
