/**
 * A Home box's own pages over the place that opens them (docs/decisions/home.md): a Whombat, or Your Whombats. A Home box
 * works on its own, so it never opens inside a Whombat's pages; but the place under it stays as it was, its sessions
 * open, so one of the person's Whombats can still be the last way in, and back comes straight back to it. The open
 * Whombat's pages register theirs for the whole app (`homePagesOver`), so a Home link opens over them; anywhere without
 * a place like this, the app opens the Home box's pages by themselves.
 *
 * The home's name button at the top of its pages opens the same sheet of boxes as a Whombat's (multi-box.md): the place
 * draws it under its own reads, so it lists the person's Whombats too, and a Whombat picked there opens once the home's
 * pages close.
 */
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAppNavigation } from '../navigation/hooks';
import { type HomeOnlyStart, homeOnlyFirstRoute } from './homeOnly';

type Open = (start: HomeOnlyStart) => void;

const OpenContext = createContext<Open | null>(null);

/** Opens a Home box's own pages (or Add a Whombat Home) over this place; null where there is no such place. */
export function useHomePagesOver(): Open | null {
  return useContext(OpenContext);
}

/**
 * Opens a Home box's own pages from a Whombat's page: over the Whombat; in the demo world, which has no such place, in
 * its own navigator.
 */
export function useOpenHomePages(): Open {
  const over = useHomePagesOver();
  const navigation = useAppNavigation();
  return (start) => {
    if (over) return over(start);
    const first = homeOnlyFirstRoute(start);
    (navigation.navigate as (name: string, params: unknown) => void)(first.name, first.params);
  };
}

/** A home's name button's way to the sheet of boxes, from the place under its pages. */
export interface HomeSwitcher {
  open(): void;
}

const SwitcherContext = createContext<HomeSwitcher | null>(null);

/** The sheet of boxes the place under a home's pages draws; null where the pages opened by themselves. */
export function useHomeSwitcher(): HomeSwitcher | null {
  return useContext(SwitcherContext);
}

let registered: { open: Open; close: () => void } | null = null;

/** The open Whombat's place for a Home box's pages, for what reaches the app from outside it (a link, a tap). */
export const homePagesOver = {
  /** Opens them over the Whombat shown now: false when none is, and the app opens them by themselves. */
  open(start: HomeOnlyStart): boolean {
    if (!registered) return false;
    registered.open(start);
    return true;
  },
  /** Closes them, so what a link or a tap opens in the Whombat shows. */
  close(): void {
    registered?.close();
  },
};

/**
 * The place's content, with a Home box's pages over it while they are open. `pages` draws them for a start, with the
 * way back; `app`: this is the place a link opens them over (the open Whombat's).
 */
export function HomePagesOver({
  pages,
  app = false,
  children,
}: {
  pages: (start: HomeOnlyStart, back: () => void) => ReactNode;
  app?: boolean;
  children: ReactNode;
}) {
  const [start, setStart] = useState<HomeOnlyStart | null>(null);
  // Null until the sheet first opens: its reads load only then.
  const [sheet, setSheet] = useState<boolean | null>(null);
  const home = start?.screen === 'box' ? start.box : null;
  const switcher = useMemo<HomeSwitcher>(() => ({ open: () => setSheet(true) }), []);
  useEffect(() => {
    if (!app) return;
    const mine = { open: setStart, close: () => setStart(null) };
    registered = mine;
    return () => {
      if (registered === mine) registered = null;
    };
  }, [app]);
  const over = start !== null;
  return (
    <OpenContext.Provider value={setStart}>
      <View style={styles.fill}>
        {/* Under the pages, the place stays as it was; a screen reader doesn't reach it meanwhile. */}
        <View
          style={styles.fill}
          accessibilityElementsHidden={over}
          importantForAccessibility={over ? 'no-hide-descendants' : 'auto'}
        >
          {children}
        </View>
        {start ? (
          <SwitcherContext.Provider value={switcher}>
            <View style={StyleSheet.absoluteFill}>{pages(start, () => setStart(null))}</View>
          </SwitcherContext.Provider>
        ) : null}
        {sheet !== null ? (
          <BoxesSheet
            visible={sheet && home !== null}
            home={home}
            onClose={() => setSheet(false)}
            back={() => setStart(null)}
          />
        ) : null}
      </View>
    </OpenContext.Provider>
  );
}

/** The sheet of boxes, loaded when it first opens (it reads the person's lists, and it opens these pages itself). */
function BoxesSheet(props: { visible: boolean; home: string | null; onClose: () => void; back: () => void }) {
  const { WhombatsSheet } =
    require('../settings/WhombatsSheet') as typeof import('../settings/WhombatsSheet');
  return <WhombatsSheet {...props} />;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
