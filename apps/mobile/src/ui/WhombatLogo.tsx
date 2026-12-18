/** The Whombat logo for React Native: `@whombat/brand`'s node tree drawn with react-native-svg. */
import { buildLogo, type LogoNode, type LogoProduct, type LogoTag, type LogoVariant } from '@whombat/brand';
import { type ComponentType, createElement, memo, type ReactElement, useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import Svg, { Circle, G, Mask, Path, Rect } from 'react-native-svg';
import { useTheme } from '../theme/theme';

// biome-ignore lint/suspicious/noExplicitAny: react-native-svg components have per-element prop types.
const COMPONENTS: Record<LogoTag, ComponentType<any>> = {
  svg: Svg,
  g: G,
  mask: Mask,
  path: Path,
  circle: Circle,
  rect: Rect,
};

function render(node: LogoNode, rootProps: Record<string, unknown>, key?: number): ReactElement {
  const props = key === undefined ? { ...node.attrs, ...rootProps } : { key, ...node.attrs };
  return createElement(COMPONENTS[node.tag], props, ...node.children.map((c, i) => render(c, {}, i)));
}

export interface WhombatLogoProps {
  product?: LogoProduct;
  /** `symbol` (default) or `lockup` (symbol + wordmark). */
  variant?: LogoVariant;
  /** Height in dp. The small symbol is drawn at 32 screen pixels and below. */
  height: number;
  /** Accessible name ("Whombat"); omit when decorative. */
  label?: string;
}

/** One flat color, the theme's `logo` (burrow ink on light, paper on dark). */
export const WhombatLogo = memo(function WhombatLogo({
  product = 'whombat',
  variant = 'symbol',
  height,
  label,
}: WhombatLogoProps) {
  const theme = useTheme();
  const { scale } = useWindowDimensions();
  return useMemo(() => {
    const tree = buildLogo({ product, variant, height, pixelRatio: scale, color: theme.colors.logo });
    const a11y = label
      ? { accessible: true, accessibilityRole: 'image', accessibilityLabel: label }
      : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' };
    return render(tree, a11y);
  }, [product, variant, height, scale, label, theme.colors.logo]);
});
