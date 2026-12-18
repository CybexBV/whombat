/**
 * App foreground state hook shared by host status polling (`managed/useHostStatus.ts`) and remote help
 * (`managed/RemoteHelpSection.tsx`), kept apart so Home does not pull host metrics polling.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/**
 * Whether the app shows (not `background`; an unknown start counts as showing). `inactive` still shows: the app beside
 * another in Split View, or under a pulled-down notice.
 */
const foreground = (state: string | null | undefined) => state !== 'background';

export function useForeground(): boolean {
  const [active, setActive] = useState(foreground(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setActive(foreground(next)));
    return () => sub.remove();
  }, []);
  return active;
}
