import { type RefObject, useEffect } from 'react';

/**
 * Moves keyboard focus into a sheet or dialog when it opens and restores focus to the trigger
 * element when it closes.
 */
export function useDialogFocus(open: boolean, containerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = containerRef.current;
    if (node) {
      node.focus({ preventScroll: true });
    }
    return () => {
      if (prev?.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open, containerRef]);
}
