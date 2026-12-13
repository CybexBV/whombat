import { useCallback } from 'react';
import { useSearchUpdate } from '../../app/routing/navigation';

/** Opens What's new over the page the person is on (`?whatsNew=1`, the shell's modal host draws it). */
export function useOpenWhatsNew(): () => void {
  const updateSearch = useSearchUpdate();
  return useCallback(() => void updateSearch((s) => ({ ...s, whatsNew: 1 })), [updateSearch]);
}
