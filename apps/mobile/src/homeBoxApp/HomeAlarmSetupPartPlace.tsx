/**
 * Where the alarm setup's forms open and close on a settings page (`HomeAlarmSetupPart.tsx`). A form takes the place of
 * the setup's parts, so the page would stay scrolled where the owner pressed and show the middle of the form. Instead
 * a form opens with its heading at the top of the page, and a screen reader starts on that heading. When it closes,
 * the part it was opened from comes back where it was on screen, with a screen reader on that part's name; after a
 * save, the start of the setup shows, where the outcome is said. This happens once as a form opens and once as it
 * closes: nothing read or drawn later moves the focus, and while a form is open, what grows or shrinks above it leaves
 * the form where it is on screen. Without the page's scrolling only the focus moves.
 */
import {
  createContext,
  type ReactNode,
  type RefCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AccessibilityInfo, View } from 'react-native';
import type { SettingsScroll } from '../settings/settingsScroll';

/** How far below the top of the page a form's frame is put: its line and a little air show above its heading. */
const MARGIN = 12;
/** How long a screen reader is given to find the new form or part before its focus moves there. */
const FOCUS_AFTER_MS = 300;

/** What the open form's frame hands over: itself, its heading, and that it was laid out again. */
export interface FormPlace {
  frame: RefCallback<View>;
  heading: RefCallback<View>;
  laidOut: () => void;
}

const FormPlaceContext = createContext<FormPlace | null>(null);

/** The open form's place, for `FormFrame`; null outside the alarm setup. */
export function useFormPlace(): FormPlace | null {
  return useContext(FormPlaceContext);
}

/** Gives the forms drawn inside it their place. */
export function FormPlaceProvider({ place, children }: { place: FormPlace; children: ReactNode }) {
  return <FormPlaceContext.Provider value={place}>{children}</FormPlaceContext.Provider>;
}

/**
 * What a screen reader lands on when a form opens or comes back: the words inside, read once as `label` (a heading with
 * `header`). It draws nothing of its own.
 */
export function Landing({
  at,
  label,
  header = false,
  children,
}: {
  at?: RefCallback<View> | undefined;
  label: string;
  header?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      ref={at}
      accessible
      accessibilityLabel={label}
      {...(header && { accessibilityRole: 'header' as const })}
    >
      {children}
    </View>
  );
}

/** How a closing form comes back: to the part it came from, where it was (`back`), or to the setup's start (`show`). */
type How = 'back' | 'show';

interface Return {
  /** The parts to come back to, the one the form was opened from first; the first still drawn is used. */
  chain: readonly string[];
  how: How;
  /** Where each part was on screen as the form opened: its distance below the top of the page. */
  onScreen: Map<string, number>;
}

/** Where `node` starts in the page's content, read there and then; null when it can't be read. */
function startOf(scroll: SettingsScroll | undefined, node: View | null | undefined): number | null {
  const content = scroll?.content.current;
  if (!node || !content) return null;
  const at: { y: number | null } = { y: null };
  node.measureLayout(content, (_x, y) => {
    at.y = y;
  });
  return at.y;
}

function placeOf(scroll: SettingsScroll | undefined) {
  const boxes = new Map<string, View>();
  const titles = new Map<string, View>();
  const setters = new Map<string, RefCallback<View>>();
  const form: { frame: View | null; heading: View | null } = { frame: null, heading: null };
  let open = false;
  /** Where the open form's frame starts in the content, once it was placed. */
  let frameAt: number | null = null;
  let back: Return | null = null;
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const go = (y: number) => {
    if (!scroll) return;
    const to = Math.max(0, y);
    scroll.view.current?.scrollTo({ y: to, animated: false });
    scroll.y.current = to;
  };
  /** Moves a screen reader's focus once, a moment after; a later move or the setup going away cancels it. */
  const focus = (find: () => View | null | undefined) => {
    const mine = ++turn;
    clearTimeout(timer);
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (!on || mine !== turn) return;
      timer = setTimeout(() => {
        const node = find();
        if (node && mine === turn) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
      }, FOCUS_AFTER_MS);
    });
  };
  const keep = (map: Map<string, View>, kind: string, key: string): RefCallback<View> => {
    const id = `${kind}:${key}`;
    let set = setters.get(id);
    if (!set) {
      set = (node) => {
        if (node) map.set(key, node);
        else map.delete(key);
      };
      setters.set(id, set);
    }
    return set;
  };
  /** The open form's heading at the top of the page; false while the frame can't be read yet. */
  const place = () => {
    const y = startOf(scroll, form.frame);
    if (y === null) return false;
    frameAt = y;
    go(y - MARGIN);
    return true;
  };

  const formPlace: FormPlace = {
    frame: (node) => {
      form.frame = node;
    },
    heading: (node) => {
      form.heading = node;
    },
    laidOut: () => {
      if (!open || !scroll) return;
      // A form drawn only once its setup was read is placed as it first shows.
      if (frameAt === null) {
        if (place()) focus(() => form.heading);
        return;
      }
      // Something above the form grew or shrank: the page follows, so the form stays where it is on screen.
      const y = startOf(scroll, form.frame);
      if (y === null || y === frameAt) return;
      const by = y - frameAt;
      frameAt = y;
      go(scroll.y.current + by);
    },
  };

  return {
    /** The part `key` a form may come back to: what is measured. */
    box: (key: string) => keep(boxes, 'box', key),
    /** … and what a screen reader lands on (a `Landing`). */
    title: (key: string) => keep(titles, 'title', key),
    /** Just before a form opens or saves: the parts it comes back to, and where each is on screen now. */
    from: (chain: readonly string[], how: How = 'back') => {
      const onScreen = new Map<string, number>();
      const now = scroll?.y.current ?? 0;
      if (how === 'back')
        for (const key of chain) {
          const y = startOf(scroll, boxes.get(key));
          if (y !== null) onScreen.set(key, y - now);
        }
      back = { chain, how, onScreen };
    },
    form: formPlace,
    opened: () => {
      open = true;
      frameAt = null;
      place();
      focus(() => form.heading);
    },
    closed: () => {
      open = false;
      frameAt = null;
      const to = back;
      back = null;
      const key = to?.chain.find((k) => boxes.has(k));
      if (!to || !key) return;
      const y = startOf(scroll, boxes.get(key));
      if (y !== null && scroll) {
        if (to.how === 'show') {
          // Up to the start of the setup only when it is above the page's top; the outcome shows there.
          if (y - MARGIN < scroll.y.current) go(y - MARGIN);
        } else {
          // Where the part was; one drawn only now takes the place of the first one that was there.
          const onScreen = to.onScreen.get(key) ?? to.onScreen.values().next().value ?? MARGIN;
          go(y - onScreen);
        }
      }
      focus(() => titles.get(key));
    },
    stop: () => {
      turn++;
      clearTimeout(timer);
    },
  };
}

export type AlarmFormPlace = ReturnType<typeof placeOf>;

/**
 * The alarm setup's forms' place on the page. `shown` names the open form (null when none is): a new name opens one,
 * null closes it. `scroll` is the page's, the same for the setup's whole life.
 */
export function useAlarmFormPlace(scroll: SettingsScroll | undefined, shown: string | null): AlarmFormPlace {
  const [place] = useState(() => placeOf(scroll));
  const was = useRef<string | null>(null);
  // Before the phone draws the change: the form never shows at the wrong height first.
  useLayoutEffect(() => {
    const before = was.current;
    was.current = shown;
    if (shown === before) return;
    if (shown) place.opened();
    else place.closed();
  }, [place, shown]);
  useEffect(() => place.stop, [place]);
  return place;
}
