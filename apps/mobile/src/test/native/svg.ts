/**
 * `react-native-svg` stand-in for mobile render tests (`vitest.config.ts` points `react-native-svg` here, separate
 * from `expo.ts` so tests that `vi.mock('react-native-svg')` never replace the `expo` stand-in).
 */
import { createElement, type ReactNode } from 'react';

type Props = Record<string, unknown> & { children?: ReactNode };

export const Path = (props: Props) => createElement('Path', props);
export const Circle = (props: Props) => createElement('Circle', props);
export const Ellipse = (props: Props) => createElement('Ellipse', props);
export const Mask = (props: Props) => createElement('Mask', props);
export const G = (props: Props) => createElement('G', props);
export const Rect = (props: Props) => createElement('Rect', props);
export const Defs = (props: Props) => createElement('Defs', props);
export const LinearGradient = (props: Props) => createElement('LinearGradient', props);
export const Stop = (props: Props) => createElement('Stop', props);
export const Line = (props: Props) => createElement('Line', props);
export const Polyline = (props: Props) => createElement('Polyline', props);
export const Text = (props: Props) => createElement('SvgText', props);
export const SvgXml = (props: Props) => createElement('SvgXml', props);

export default function Svg(props: Props) {
  return createElement('Svg', props);
}
