import { useCallback, useEffect, useState } from 'react';

/** A list whose size never comes still shows after this. */
const PLACE_AT_THE_LATEST_MS = 1000;

/**
 * Whether a chat list is where it opens yet. The list draws all its rows from the first one, then goes to its end (or a
 * linked message): it stays hidden until then, so its top doesn't flash first. `sized` is called with each content
 * size: the list shows the frame after its first, when the scroll to the end and its follow-up have run. Another
 * `listKey` is a new list, hidden again until it is placed.
 */
export function useListPlaced(listKey: string, shown: boolean): { placed: boolean; sized: () => void } {
  const [placedList, setPlacedList] = useState<string | null>(null);
  const placed = placedList === listKey;
  useEffect(() => {
    if (!shown || placed) return;
    const t = setTimeout(() => setPlacedList(listKey), PLACE_AT_THE_LATEST_MS);
    return () => clearTimeout(t);
  }, [shown, placed, listKey]);
  const sized = useCallback(() => {
    if (!placed) requestAnimationFrame(() => setPlacedList(listKey));
  }, [placed, listKey]);
  return { placed, sized };
}
