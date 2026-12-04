/**
 * What a House settings page tells the sheet around it: that it holds changes not saved yet, so Back asks before it
 * drops them, and, on a long page, its Save, which the sheet shows in its header where it stays in reach.
 */
import { createContext, useContext, useEffect, useRef } from 'react';

export interface HeaderSave {
  label: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}

export interface SettingsPageFrame {
  /** True while the open page holds changes it hasn't saved. */
  unsaved: { current: boolean };
  setHeaderSave: (save: HeaderSave | null) => void;
}

export const SettingsPageContext = createContext<SettingsPageFrame | null>(null);

/** Marks the page's changes as not saved yet while `dirty`; Back then asks before it leaves. */
export function useUnsavedChanges(dirty: boolean): void {
  const frame = useContext(SettingsPageContext);
  useEffect(() => {
    if (frame) frame.unsaved.current = dirty;
  }, [frame, dirty]);
  useEffect(
    () => () => {
      if (frame) frame.unsaved.current = false;
    },
    [frame],
  );
}

/** Puts the page's Save in the sheet's header, which stays put while the page scrolls. */
export function useHeaderSave(save: HeaderSave | null): void {
  const frame = useContext(SettingsPageContext);
  const press = useRef(save?.onPress);
  press.current = save?.onPress;
  const shown = save !== null;
  const label = save?.label ?? '';
  const busy = save?.busy ?? false;
  const disabled = save?.disabled ?? false;
  useEffect(() => {
    frame?.setHeaderSave(shown ? { label, busy, disabled, onPress: () => press.current?.() } : null);
  }, [frame, shown, label, busy, disabled]);
  useEffect(() => () => frame?.setHeaderSave(null), [frame]);
}

/** Two drafts hold the same values (plain data only: what a page edits). */
export function sameDraft(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
