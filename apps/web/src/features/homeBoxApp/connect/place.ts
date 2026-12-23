/**
 * Moving between the connector pages. Every list, connector and step of a setup is an entry of the browser's history, so
 * its back button goes one step back and a reload stays where the person was. A link “back” on the page takes the same
 * way when the page before is the one it names, so going back and forth never piles up entries.
 */
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import type { KnxButtonStart } from '@whombat/client/home-box-app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ConnectSearch, isChangeWay, validateConnectSearch } from './search';

/** What a step needs besides its place. In this tab's history only, never in the address. */
export interface ConnectRef {
  /** A device Home found, by its id in Home's list. */
  found?: string;
  /** Every found device of this connector that can be added together. */
  together?: true;
  /** A saved connection, or an unfinished Hue setup, by its own id. */
  saved?: string;
  setup?: string;
  /** Typed or pasted by the person, or carried along from their Whombat. */
  address?: string;
  /** A device to move to another address. */
  device?: string;
  /** The list this connector was opened from; “Add a device” when it isn't said. */
  from?: ConnectSearch;
  /** The page before this one is the one its back link names. */
  back?: true;
  /** How many steps of the setup lie before this one. */
  steps?: number;
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** Add devices opens the catalogue. Settings opens the installed brands. */
    addHomeDevice?: boolean;
    /** Home’s empty Cameras and Players go straight to what brings them. */
    addHomeMedia?: boolean;
    /** Camera access opens its form with this camera filled in. */
    homeCameraAccess?: string;
    /** A wall button Home heard but doesn’t know: KNX setup opens on its form. */
    addKnxButton?: KnxButtonStart;
    homeConnect?: ConnectRef;
  }
}

const same = (a: ConnectSearch, b: ConnectSearch) => JSON.stringify(a) === JSON.stringify(b);

/** The page a back link goes to: a setup’s connector, a device’s brand, else the list they were opened from. */
export function parentPlace(at: ConnectSearch, { from, device }: ConnectRef = {}): ConnectSearch | null {
  if (isChangeWay(at.way)) return { connector: at.connector as string, way: 'connection' };
  // Moving a device starts at that device's own page, and goes back there.
  if (at.way) return device && from?.device ? from : { connector: at.connector as string };
  if (at.device) return { of: at.of as string };
  if (at.of || at.add || at.sources) return {};
  if (at.connector) return from ?? { add: true };
  if (at.all) return { add: true };
  return null;
}

export interface ConnectPlace {
  at: ConnectSearch;
  ref: ConnectRef;
  /** `keep`: `ref.back` is still true, as only the step changed. */
  go: (to: ConnectSearch, ref?: ConnectRef, how?: { replace?: boolean; keep?: boolean }) => void;
  /** Back to the page `to`, or the one this page is under. */
  up: (to?: ConnectSearch) => void;
}

/** What another part of Home asked for when it opened these pages, as long as nobody went on from there. */
function asked(at: ConnectSearch, state: { addHomeDevice?: boolean; addKnxButton?: KnxButtonStart }) {
  if (Object.keys(at).length) return at;
  if (state.addKnxButton) return KNX_BUTTON;
  return state.addHomeDevice ? ADD : at;
}
const ADD: ConnectSearch = { add: true };
const KNX_BUTTON: ConnectSearch = { connector: 'c-knx', way: 'knx' };

export function useConnectPlace(base: string): ConnectPlace {
  // Both from the location itself: the route's own search follows it a moment later, and a step must never be read with
  // what belongs to another one.
  const search = useLocation({ select: (l) => l.search }) as Record<string, unknown>;
  const state = useLocation({ select: (l) => l.state });
  const navigate = useNavigate();
  const { history } = useRouter();
  const at = useMemo(() => asked(validateConnectSearch(search), state), [search, state]);
  const ref = state.homeConnect ?? NONE;
  const now = useRef({ at, state, ref });
  now.current = { at, state, ref };
  const go = useCallback<ConnectPlace['go']>(
    (to, more = {}, { replace = false, keep = false } = {}) => {
      const { at: here, state: had, ref: was } = now.current;
      const { back, from: _from, ...kept } = more;
      // Which list a connector was opened from stays with it through its steps.
      const from = !to.connector ? undefined : here.connector ? was.from : here.add ? undefined : here;
      const under = !replace && same(parentPlace(to, { ...more, ...(from && { from }) }) ?? {}, here);
      void navigate({
        to: `${base}/connectors`,
        search: to,
        state: {
          // Where they came from stays true for as long as they are in these pages.
          ...(had.addHomeDevice && { addHomeDevice: true }),
          homeConnect: {
            ...kept,
            ...(from && { from }),
            ...((under || (keep && back)) && { back: true as const }),
          },
        },
        replace,
      } as never);
    },
    [base, navigate],
  );
  const up = useCallback<ConnectPlace['up']>(
    (to) => {
      const { at: here, ref: was } = now.current;
      const parent = parentPlace(here, was) ?? {};
      const { back, steps = 0, saved } = was;
      if (back && (!to || same(to, parent))) history.go(-1 - steps);
      else go(to ?? parent, !to && isChangeWay(here.way) && saved ? { saved } : {}, { replace: true });
    },
    [go, history],
  );
  return useMemo(() => ({ at, ref, go, up }), [at, ref, go, up]);
}
const NONE: ConnectRef = {};

/**
 * Keeps the address on the step a setup is at, and brings the setup back to the step the browser goes back to. `steps`
 * are the setup's own, in order; `back` takes it one step back by its own rules (it may land earlier: a login is never
 * there again, so some steps can't be shown twice). A setup that is `done` leaves no steps behind to go back to.
 *
 * True once the address is where a setup may begin: after a reload its earlier entries go first.
 */
export function useStepTrail(
  place: ConnectPlace,
  steps: readonly string[],
  step: string,
  back: (to: string) => void,
): boolean {
  const { history } = useRouter();
  const first = steps[0] as string;
  const url = steps.includes(place.at.step ?? '') ? (place.at.step as string) : first;
  const now = useRef({ place, step, back, url });
  now.current = { place, step, back, url };
  const before = place.ref.steps ?? 0;
  const [ready, setReady] = useState(before === 0);
  /** The steps this visit has entries for, the last one on screen. */
  const trail = useRef<string[]>([first]);
  /** The step the address is on its way to, so only the browser's own moves are answered; `next` takes its place there. */
  const asked = useRef<{ step: string; next?: string } | null>(null);
  const begun = useRef(false);

  const write = useCallback((to: string, replace: boolean) => {
    const { at, ref, go } = now.current.place;
    asked.current = { step: to };
    if (replace) trail.current[trail.current.length - 1] = to;
    else trail.current.push(to);
    go({ ...at, step: to }, { ...ref, steps: trail.current.length - 1 }, { replace, keep: true });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once a mount
  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    if (before > 0) {
      asked.current = { step: first };
      history.go(-before);
    } else if (now.current.url !== first) write(first, true);
  }, []);

  useEffect(() => {
    const was = trail.current.at(-1) as string;
    if (step === was) return;
    const done = step === 'done' && trail.current.length > 1;
    if (!done && steps.indexOf(step) > steps.indexOf(was)) return write(step, step === 'done');
    const at = done ? 0 : trail.current.lastIndexOf(step);
    if (at < 0) return write(step, true);
    const away = trail.current.length - 1 - at;
    trail.current.length = at + 1;
    asked.current = { step: trail.current[at] as string, ...(done && { next: step }) };
    history.go(-away);
  }, [step, steps, write, history]);

  useEffect(() => {
    const { step: shown, back: goBack } = now.current;
    if (asked.current) {
      if (url !== asked.current.step) return;
      const { next } = asked.current;
      asked.current = null;
      setReady(true);
      if (next) write(next, true);
      return;
    }
    if (url === shown) return;
    const at = trail.current.lastIndexOf(url);
    // Forward to a step that is gone: the page stays on the one it shows.
    if (at < 0) return write(shown, true);
    if (at < trail.current.length - 1) {
      trail.current.length = at + 1;
      goBack(url);
    }
  }, [url, write]);
  return ready;
}
