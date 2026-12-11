/**
 * Where the phone starts when the box used last was a home, or the person has only homes (docs/decisions/multi-box.md):
 * the home's pages, from the record of the box used last (`lastBox.ts`) at once, or from the phone's own list of homes
 * once it is read.
 */
import { useEffect, useRef } from 'react';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { readPhoneLastBox } from './lastBox';

/** The home used last on this phone, to start in (the record trusted: its pages say when it isn't the person's). */
export function lastHomeStart(): HomeOnlyStart | null {
  const last = readPhoneLastBox();
  return last?.kind === 'home' ? { screen: 'box', box: last.box } : null;
}

/** The first home this phone keeps, once its list is read; null with none. */
async function firstOwnHome(): Promise<string | null> {
  const own = nativeHomeDevice().own;
  if ('ready' in own) await (own.ready as Promise<void>).catch(() => {});
  return own.list()[0]?.box ?? null;
}

/**
 * Once, when the start is known (`ready`): with only homes here (`only`), the first one opens (`go`). Never again in
 * this run, so leaving the home, or signing out from it, stays where the person went.
 */
export function useOnlyHomesStart(ready: boolean, only: boolean, go: (box: string) => void): void {
  const decided = useRef(false);
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (!ready || decided.current) return;
    decided.current = true;
    if (!only) return;
    let live = true;
    void firstOwnHome().then((box) => {
      if (live && box) goRef.current(box);
    });
    return () => {
      live = false;
    };
  }, [ready, only]);
}
