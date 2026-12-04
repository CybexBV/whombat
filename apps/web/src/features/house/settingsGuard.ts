/**
 * What a House settings page tells the sheet around it: that it holds changes not saved yet, so Back, Escape and
 * Close ask before they drop them.
 */
import { createContext, useContext, useEffect } from 'react';

export const UnsavedContext = createContext<{ current: boolean } | null>(null);

/** Marks the page's changes as not saved yet while `dirty`. */
export function useUnsavedChanges(dirty: boolean): void {
  const unsaved = useContext(UnsavedContext);
  useEffect(() => {
    if (unsaved) unsaved.current = dirty;
  }, [unsaved, dirty]);
  useEffect(
    () => () => {
      if (unsaved) unsaved.current = false;
    },
    [unsaved],
  );
}

/** Two drafts hold the same values (plain data only: what a page edits). */
export function sameDraft(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
