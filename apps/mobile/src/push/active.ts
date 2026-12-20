import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** A tapped alert may reach JS before the phone has brought this app to the foreground. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(() => AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setActive(next === 'active'));
    setActive(AppState.currentState === 'active');
    return () => sub.remove();
  }, []);
  return active;
}
