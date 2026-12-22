/**
 * The bar at the bottom of a Home box's Home page, from Home API 2.13: Home, Rooms, Routines, Energy and Activity, the
 * places the web shows at phone width (`HouseholdTabs` in `HomeBoxShell.tsx`), with its icons, words and look. It stays
 * under all five and under the person's start dashboard; a page opened over them (a room, a device, Settings) covers it.
 * A tap changes the page's own address, so nothing is pushed: `homeBoxApp/screens.tsx` says what a tap does. The pages
 * above it learn from here that the system's area at the bottom is the bar's, and that their place was tapped again.
 */
import { HOUSEHOLD_PLACES, type HouseholdPlace, homeHouseholdWords } from '@whombat/client/home-box-app';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Keyboard, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { HomeHouseholdTab } from '../../data/homeSection';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Armchair, CalendarClock, History, House, type LucideIcon, Zap } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';

const PLACE_ICONS: Record<HouseholdPlace, LucideIcon> = {
  home: House,
  rooms: Armchair,
  routines: CalendarClock,
  energy: Zap,
  activity: History,
};

/** On a tablet the five stay together in the middle instead of spreading over the whole width. */
const BAR_MAX_WIDTH = 640;

/** The place a part of the Home page belongs to: Devices and Compare are parts of Rooms, Automations of Routines. */
export function homePlaceOf(tab: HomeHouseholdTab): HouseholdPlace {
  if (tab === 'devices' || tab === 'compare') return 'rooms';
  return tab === 'automations' ? 'routines' : tab;
}

interface BarHere {
  /** The bar's place is there, so the page has none of its own ways to the five. */
  shown: boolean;
  /** The bar is drawn now and keeps the system's area at the bottom; not while the keyboard is up. */
  below: boolean;
  /** Counts the taps on the place that is open already. */
  again: number;
}

const NO_BAR: BarHere = { shown: false, below: false, again: 0 };
const BarContext = createContext<BarHere>(NO_BAR);

/** Whether this page has the bar under it. */
export function useHomePlacesBar(): boolean {
  return useContext(BarContext).shown;
}

/** The room a page keeps free at its end: `room` (what the system covers), or none while the bar stands there. */
export function useRoomOverBar(room: number): number {
  return useContext(BarContext).below ? 0 : room;
}

/** Runs `go` when the person taps the place they are in: its page goes to its top. */
export function useHomePlaceAgain(go: () => void): void {
  const { again } = useContext(BarContext);
  const seen = useRef(again);
  const latest = useRef(go);
  latest.current = go;
  useEffect(() => {
    if (seen.current === again) return;
    seen.current = again;
    latest.current();
  }, [again]);
}

/**
 * What Android's Back does on this page instead of leaving it; null leaves Back alone. Only for the page in front: a
 * page opened over it is closed first, as always.
 */
export function useHomeBack(navigation: { isFocused?: () => boolean }, go: (() => void) | null): void {
  const latest = useRef({ navigation, go });
  latest.current = { navigation, go };
  const active = go !== null;
  useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const { navigation: nav, go: run } = latest.current;
      if (!run || nav.isFocused?.() === false) return false;
      run();
      return true;
    });
    return () => sub.remove();
  }, [active]);
}

/** Whether the software keyboard is up: the bar would only take the little room that is left. */
function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setUp(true));
    const gone = Keyboard.addListener('keyboardDidHide', () => setUp(false));
    return () => {
      shown.remove();
      gone.remove();
    };
  }, []);
  return up;
}

/** The Home page with the bar under it; without `place` (an older Home box) the page alone. */
export function HomePlacesFrame({
  place,
  onPick,
  children,
}: {
  /** The place that is open, or null where there is no bar. */
  place: HouseholdPlace | null;
  onPick: (place: HouseholdPlace) => void;
  children: ReactNode;
}) {
  const keyboard = useKeyboardUp();
  const [again, setAgain] = useState(0);
  const shown = place !== null;
  const below = shown && !keyboard;
  const here = useMemo<BarHere>(() => ({ shown, below, again }), [shown, below, again]);
  return (
    <BarContext.Provider value={here}>
      <View style={{ flex: 1 }}>
        <View style={{ flex: 1 }}>{children}</View>
        {below ? (
          <Bar
            place={place}
            onPick={(to) => {
              if (to === place) setAgain((n) => n + 1);
              onPick(to);
            }}
          />
        ) : null}
      </View>
    </BarContext.Provider>
  );
}

function Bar({ place, onPick }: { place: HouseholdPlace; onPick: (place: HouseholdPlace) => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { rawLocale } = useI18n();
  const nav = homeHouseholdWords(rawLocale).nav;
  return (
    <View
      testID="home-places"
      style={{
        paddingTop: 5,
        paddingBottom: 5 + insets.bottom,
        paddingLeft: Math.max(4, insets.left),
        paddingRight: Math.max(4, insets.right),
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      {/* The tab list holds the tabs itself, so a screen reader counts them (“tab 2 of 5”). */}
      <View
        accessibilityRole="tablist"
        accessibilityLabel={nav.label}
        style={{ flexDirection: 'row', alignSelf: 'center', width: '100%', maxWidth: BAR_MAX_WIDTH }}
      >
        {HOUSEHOLD_PLACES.map((id) => {
          const on = id === place;
          const color = on ? theme.colors.ink : theme.colors.ink2;
          const Icon = PLACE_ICONS[id];
          return (
            <Touchable
              key={id}
              testID={`home-place-${id}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={nav[id]}
              feedback={on ? 'none' : 'wash'}
              ringRadius={theme.radii.button}
              onPress={() => onPick(id)}
              style={{
                flex: 1,
                minWidth: 48,
                minHeight: 54,
                paddingVertical: 5,
                paddingHorizontal: 3,
                gap: 4,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.radii.button,
                backgroundColor: on ? theme.colors.sel : 'transparent',
              }}
            >
              <Icon size={20} color={color} strokeWidth={on ? 2 : 1.75} />
              {/* Large text grows a little, so the five stay one size and apart; a word too wide for its fifth of the
                  bar is drawn smaller, never cut. */}
              <Text
                size={12}
                weight={on ? 600 : 500}
                tracking={-0.01}
                color={color}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
                maxFontSizeMultiplier={1.3}
              >
                {nav[id]}
              </Text>
            </Touchable>
          );
        })}
      </View>
    </View>
  );
}
