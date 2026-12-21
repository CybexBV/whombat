import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { type AppNavigation, useAppNavigation } from '../../navigation/appNavigation';

/** Only the visible screen of the foreground app. A test navigator without focus events counts as shown. */
export function useHomeScreenInSight(): boolean {
  const navigation: Partial<Pick<AppNavigation, 'isFocused' | 'addListener'>> = useAppNavigation();
  const [front, setFront] = useState(() => AppState.currentState === 'active');
  const [focused, setFocused] = useState(() => navigation.isFocused?.() ?? true);
  useEffect(() => {
    setFront(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', (now) => setFront(now === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!navigation.addListener) return;
    setFocused(navigation.isFocused?.() ?? true);
    const shown = navigation.addListener('focus', () => setFocused(true));
    const left = navigation.addListener('blur', () => setFocused(false));
    return () => {
      shown();
      left();
    };
  }, [navigation]);
  return front && focused;
}
