/**
 * React Native in the render tests (`vitest.config.ts` points `react-native` here): each component is a plain element
 * of the same name, so a test reads what a screen draws (its words, labels and buttons) without a phone. Only what the
 * rendered screens use is here; a screen that needs more fails loudly at import, and the missing piece goes here.
 */
import {
  type ComponentType,
  createContext,
  createElement,
  Fragment,
  forwardRef,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';

type Props = Record<string, unknown> & { children?: ReactNode };

function host(name: string) {
  const Host = forwardRef<unknown, Props>(function Host(props, ref) {
    return createElement(name, { ...props, ref });
  });
  Host.displayName = name;
  return Host;
}

export const View = host('View');
export const Text = host('Text');
export const Image = host('Image');
export const ScrollView = Object.assign(host('ScrollView'), { Context: createContext<unknown>(null) });

type ListPart = ComponentType | ReactElement | null | undefined;
type ListProps = {
  data?: readonly unknown[] | null;
  renderItem?: (info: { item: unknown; index: number }) => ReactNode;
  keyExtractor?: (item: unknown, index: number) => string;
  ListHeaderComponent?: ListPart;
  ListFooterComponent?: ListPart;
  ListEmptyComponent?: ListPart;
  ItemSeparatorComponent?: ListPart;
};

function part(p: ListPart): ReactNode {
  if (p == null) return null;
  return isValidElement(p) ? p : createElement(p);
}

/** Draws every row as if all were on screen, with its header, separators and footer, or its empty view when it has none. */
export const FlatList = forwardRef<unknown, Props>(function FlatList(props, ref) {
  // The list's own props; the rest stay on the element, as its data does for a test to read.
  const {
    data,
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListFooterComponent,
    ListEmptyComponent,
    ItemSeparatorComponent,
  } = props as ListProps;
  const items = data ?? [];
  const rows = items.map((item, index) =>
    createElement(
      Fragment,
      { key: keyExtractor ? keyExtractor(item, index) : String(index) },
      index > 0 ? part(ItemSeparatorComponent) : null,
      renderItem ? renderItem({ item, index }) : null,
    ),
  );
  return createElement(
    'FlatList',
    { ...props, ref },
    part(ListHeaderComponent),
    items.length > 0 ? rows : part(ListEmptyComponent),
    part(ListFooterComponent),
  );
});
export const TextInput = host('TextInput');
export const Switch = host('Switch');
export const ActivityIndicator = host('ActivityIndicator');
export const KeyboardAvoidingView = host('KeyboardAvoidingView');
export const Clipboard = { setString: () => {} };
export const Alert = { alert: () => {} };

/** Fingers don't move in a test: a slider is moved through its accessibility actions instead. */
export const PanResponder = { create: () => ({ panHandlers: {} }) };

type PressState = { pressed: boolean; hovered: boolean };

/** Drawn as it looks at rest: `style` and `children` may be functions of the press state. */
export const Pressable = forwardRef<
  unknown,
  Props & { style?: unknown; children?: ReactNode | ((state: PressState) => ReactNode) }
>(function Pressable({ style, children, ...rest }, ref) {
  const state: PressState = { pressed: false, hovered: false };
  return createElement(
    'Pressable',
    { ...rest, ref, style: typeof style === 'function' ? style(state) : style },
    typeof children === 'function' ? children(state) : children,
  );
});

/** A closed modal draws nothing, as on a phone. */
export function Modal({ visible, children, ...rest }: Props & { visible?: boolean }) {
  return visible === false ? null : createElement('Modal', rest, children);
}

function flatten(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
  return style && typeof style === 'object' ? (style as Record<string, unknown>) : {};
}

const fill = { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 } as const;

export const StyleSheet = {
  create: <T>(styles: T): T => styles,
  flatten,
  hairlineWidth: 1,
  absoluteFill: fill,
  absoluteFillObject: fill,
};

export const Platform = {
  OS: 'android' as const,
  Version: 35,
  select: <T>(options: { android?: T; native?: T; default?: T }): T | undefined =>
    options.android ?? options.native ?? options.default,
};

/** A 390-point-wide phone, the width the phone's screens are checked at. */
export const useWindowDimensions = () => ({ width: 390, height: 844, scale: 3, fontScale: 1 });
export const useColorScheme = () => 'light' as const;

export const Appearance = {
  getColorScheme: () => 'light' as const,
  setColorScheme: () => {},
  addChangeListener: () => ({ remove: () => {} }),
};

export const I18nManager = { isRTL: false, getConstants: () => ({ isRTL: false }) };

/** The app stays in front for the whole test: nothing leaves or comes back. */
export const AppState = {
  currentState: 'active' as const,
  addEventListener: () => ({ remove: () => {} }),
};

/** Pull to refresh: drawn as an element, never pulled. */
export const RefreshControl = host('RefreshControl');

/** What a screen says to a screen reader: nobody listens in a test. */
export const AccessibilityInfo = {
  announceForAccessibility: () => {},
  isScreenReaderEnabled: async () => false,
  isReduceMotionEnabled: async () => false,
  addEventListener: () => ({ remove: () => {} }),
};

type KeyboardListener = (event: unknown) => void;
const keyboardListeners = new Map<string, Set<KeyboardListener>>();

/** The software keyboard: down until a test raises it (`raiseKeyboard`). */
export const Keyboard = {
  isVisible: () => false,
  dismiss: () => {},
  addListener: (event: string, listener: KeyboardListener) => {
    const set = keyboardListeners.get(event) ?? new Set<KeyboardListener>();
    keyboardListeners.set(event, set);
    set.add(listener);
    return { remove: () => set.delete(listener) };
  },
};

/** A test's keyboard coming up: what listens hears it as on the stand-in's Android, once it is there. */
export function raiseKeyboard() {
  for (const listener of keyboardListeners.get('keyboardDidShow') ?? []) listener({});
}

/** Android's toast: shown to nobody in a test. */
export const ToastAndroid = { show: () => {}, SHORT: 0, LONG: 1 };

/** Opening links: no browser in a test. */
export const Linking = { openURL: async () => {}, canOpenURL: async () => true };

const stillAnimation = () => ({ start: () => {}, stop: () => {} });

/** Nothing moves in a test: a value stays where it was set, and what follows it stays at its first step. */
export const Animated = {
  Value: class {
    setValue() {}
    interpolate({ outputRange }: { outputRange: readonly unknown[] }) {
      return outputRange[0];
    }
  },
  timing: stillAnimation,
  loop: stillAnimation,
  View,
  createAnimatedComponent: <T>(component: T) => component,
};

export const Easing = { linear: (t: number) => t };
