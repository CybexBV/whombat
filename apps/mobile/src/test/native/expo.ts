/**
 * Expo and the app's own native modules in the render tests (`vitest.config.ts` points these packages here): no native
 * module is installed, so each screen takes the path it takes on a phone without one.
 */
import { createElement, type ReactNode } from 'react';

type Props = Record<string, unknown> & { children?: ReactNode };

/** `expo`: none of the app's native modules is there. */
export const requireOptionalNativeModule = () => null;
export const requireNativeView = (name: string) => (props: Props) => createElement(name, props);

/** `expo-image`: a plain picture element. */
export function Image(props: Props) {
  return createElement('ExpoImage', props);
}

/** `expo-system-ui`. */
export const setBackgroundColorAsync = async () => {};

/** `expo-file-system`: an empty cache, used only when a screen reads a file. */
export class File {
  constructor(readonly uri: string) {}
  get exists() {
    return false;
  }
}
export class Directory {
  constructor(readonly uri: string) {}
  get exists() {
    return false;
  }
}
export const FileMode = {};
export const Paths = { cache: { uri: 'file:///cache/' }, document: { uri: 'file:///document/' } };

/** `react-native-safe-area-context`: a phone without notches. */
export const useSafeAreaInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });
export function SafeAreaProvider({ children }: Props) {
  return children ?? null;
}

/** `expo-clipboard`: no-op clipboard in render tests. */
export const setStringAsync = async () => true;

/** `react-native-svg` primitives for render tests. */
export const Path = (props: Props) => createElement('Path', props);
export const Circle = (props: Props) => createElement('Circle', props);
export const G = (props: Props) => createElement('G', props);
export const Rect = (props: Props) => createElement('Rect', props);
export const Defs = (props: Props) => createElement('Defs', props);
export const LinearGradient = (props: Props) => createElement('LinearGradient', props);
export const Stop = (props: Props) => createElement('Stop', props);
export const Polyline = (props: Props) => createElement('Polyline', props);

/** A Lucide icon (`lucide-react-native/icons/*`) or `react-native-svg` root in render tests. */
export default function Icon(props: Props) {
  return createElement('Icon', props);
}
