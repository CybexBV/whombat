/**
 * A tab pressed while it already shows, from whichever bar the window has — ours along the bottom, iOS's own, or the one
 * down the side — so the tab can go back to where it starts: Chat from an open room to its list of rooms. The bars
 * don't reach into a tab's screen any other way the same on all three.
 */
import { useEffect, useRef } from 'react';
import type { Tab } from '../data/shell';

type Listener = (tab: Tab) => void;

const listeners = new Set<Listener>();

/** The bar says its open tab was pressed again. */
export function tabPressedAgain(tab: Tab): void {
  for (const listener of [...listeners]) listener(tab);
}

/** Hears the tab pressed again while the screen is there; `run` may change from render to render. */
export function useTabPressedAgain(tab: Tab, run: () => void): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const listener: Listener = (pressed) => {
      if (pressed === tab) latest.current();
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [tab]);
}
