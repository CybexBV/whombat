/**
 * The assistant works in a room (Whombat members-channels.md): a small dot in the working colour, breathing unless
 * motion is reduced. Hidden from screen readers: the row's own label says it.
 */
import { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';
import { useTheme } from '../theme/theme';
import { useReducedMotion } from './useReducedMotion';

const BREATH_MS = 1100;

export function WorkingDot() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const breath = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduced) return;
    const step = (toValue: number) =>
      Animated.timing(breath, {
        toValue,
        duration: BREATH_MS,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      });
    const loop = Animated.loop(Animated.sequence([step(0.35), step(1)]));
    loop.start();
    return () => {
      loop.stop();
      breath.setValue(1);
    };
  }, [reduced, breath]);
  return (
    <Animated.View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: 7,
        height: 7,
        borderRadius: 3.5,
        backgroundColor: theme.status.working,
        opacity: reduced ? 1 : breath,
      }}
    />
  );
}
