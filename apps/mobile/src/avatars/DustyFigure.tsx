/**
 * Dusty standing, the whole of him (painted-dusty.md), or the friend the Whombat's agent looks like: a cut-out with his
 * feet on a soft ground the app draws, so he stands on the page in both themes. Decorative, so screen readers skip it:
 * the words under him say what the place is for. `height` sets his size; the width follows at 2:3. A pose is one of
 * the figures or one of the daily paintings (the empty Inbox's), which share the canvas.
 */
import type { DailyFigure } from '@whombat/avatars/daily';
import { FIGURE_RATIO, type FigureName } from '@whombat/avatars/figures';
import { useAgentLook } from '@whombat/avatars/look-context';
import type { AvatarLook } from '@whombat/avatars/looks';
import { Image as PictureView } from 'expo-image';
import { memo } from 'react';
import { View } from 'react-native';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';
import { useTheme } from '../theme/theme';
import { DAILY_FILES, dailyFileFor } from './dailyFiles';
import { figureFileFor } from './figureFiles';

export type ShownFigure = FigureName | DailyFigure;

/** His feet rest this far above the picture's bottom edge (the same line in every pose). */
const FEET = 0.03;
const GROUND_HEIGHT = 18;

export const DustyFigure = memo(function DustyFigure({
  pose,
  height,
  look,
}: {
  pose: ShownFigure;
  height: number;
  /** Which character stands there. Default: the look of the Whombat on screen, else Dusty. */
  look?: AvatarLook | null;
}) {
  const theme = useTheme();
  const around = useAgentLook();
  const shown = look ?? around;
  const width = Math.round(height * FIGURE_RATIO);
  return (
    <View
      testID={`dusty-figure-${pose}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ width, height }}
    >
      <Svg
        width={width}
        height={GROUND_HEIGHT}
        style={{ position: 'absolute', left: 0, bottom: height * FEET - GROUND_HEIGHT / 2 }}
      >
        <Defs>
          <RadialGradient id="ground" cx="50%" cy="50%" rx="50%" ry="50%">
            <Stop offset="0" stopColor={theme.colors.avatarInk} stopOpacity={0.22} />
            <Stop offset="1" stopColor={theme.colors.avatarInk} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Ellipse
          cx={width / 2}
          cy={GROUND_HEIGHT / 2}
          rx={width * 0.44}
          ry={GROUND_HEIGHT / 2}
          fill="url(#ground)"
        />
      </Svg>
      <PictureView
        source={
          pose in DAILY_FILES
            ? dailyFileFor(pose as DailyFigure, shown)
            : figureFileFor(pose as FigureName, shown)
        }
        style={{ width, height }}
        contentFit="contain"
        accessible={false}
      />
    </View>
  );
});
