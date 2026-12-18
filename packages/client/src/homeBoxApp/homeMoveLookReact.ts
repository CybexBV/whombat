/** Whether the move may ask the person's Whombats yet, for the web's and the phone's pages (`homeMoveLook`). */
import { useCallback, useSyncExternalStore } from 'react';
import { askHomeMoveLook, homeMoveLookAsked, subscribeHomeMoveLook } from './homeMoveLook';

/**
 * Whether the person asked to look through their Whombats on this Home box's move (`asked`), and the request itself
 * (`ask`), for the pick they press.
 */
export function useHomeMoveLook(box: string): { asked: boolean; ask: () => void } {
  const read = () => homeMoveLookAsked(box);
  const asked = useSyncExternalStore(subscribeHomeMoveLook, read, read);
  const ask = useCallback(() => askHomeMoveLook(box), [box]);
  return { asked, ask };
}
