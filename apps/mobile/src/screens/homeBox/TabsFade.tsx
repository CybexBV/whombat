/**
 * The faded edge of Home's tab row where more tabs are out of sight (docs/design-handoff/home-automations/ NOTES 1): the
 * row's own ground fading in over its last 22 points. Decorative; kept apart so the Home pages' tests, which draw no SVG,
 * leave it out.
 */
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

export const TABS_FADE = 22;

export function TabsFade({ side, color }: { side: 'left' | 'right'; color: string }) {
  const id = `home-tabs-fade-${side}`;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', top: 0, bottom: 0, width: TABS_FADE, [side]: 0 }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient
            id={id}
            x1={side === 'left' ? '1' : '0'}
            y1="0"
            x2={side === 'left' ? '0' : '1'}
            y2="0"
          >
            <Stop offset="0" stopColor={color} stopOpacity={0} />
            <Stop offset="1" stopColor={color} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}
