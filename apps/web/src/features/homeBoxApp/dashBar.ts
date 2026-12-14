/**
 * Whether a dashboard's own floating bar of pages is showing (a phone's width; docs/design-handoff/home-dashboards/
 * decision 3). While it is, the household's tabs give it the bottom of the screen, so only one bar sits there; the
 * places stay in the menu and in the dashboard's Rooms and devices.
 */
import { createContext, useContext, useEffect } from 'react';

export const DashBarShownContext = createContext<((shown: boolean) => void) | null>(null);

/** Says the frame whether this dashboard's floating bar shows, and that it doesn't once the dashboard goes. */
export function useDashBarShown(shown: boolean): void {
  const set = useContext(DashBarShownContext);
  useEffect(() => {
    if (!set) return;
    set(shown);
    return () => set(false);
  }, [set, shown]);
}
