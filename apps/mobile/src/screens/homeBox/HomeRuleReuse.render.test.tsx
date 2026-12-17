/**
 * Copying an automation into another room on the phone, once saved: the copy as the Home box reads it back (what it
 * controls in the new room, or that it differs from the review), said to a screen reader, with Undo kept. A screen
 * reader also starts each step at its top and a saved copy at what happened, hears each of them once, goes back to the
 * button that opened the card when it closes, hears whether a room has anything that matches, and hears the countdown
 * once when it runs low. The flow itself is the shared hook's (`ruleReuseReact.test.tsx`); this draws its answers.
 */
import { AccessibilityInfo, Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeRuleReuse } from './HomeRuleReuse';

// The hook's words, as it would give them: this checks where each goes, not the catalog.
const W = {
  copy: 'Copy',
  title: 'Copy automation',
  close: 'Close',
  cancel: 'Cancel',
  saved: 'Saved',
  undone: 'Undone',
  unavailable: 'Unavailable',
  openCopy: 'Open copy',
  undo: 'Undo',
  checking: 'Checking the copy',
  differs: 'The copy differs',
  unchecked: 'Couldn’t read the copy',
  intro: 'Choose where it should run.',
  from: 'From',
  to: 'To',
  room: 'Room',
  chooseRoom: 'Choose a room',
  name: 'Name',
  chooseTarget: 'Choose what it uses there',
  empty: 'Nothing fits here',
  conflict: 'Already used',
  review: 'Review',
  save: 'Save',
  back: 'Back',
  targets: 'Sensors and controls',
  steps: 'Steps',
  off: 'It starts off',
  expires: 'Expires in',
};

// A screen reader that is on, and where it was asked to put its focus.
const reader = vi.hoisted(() => ({ on: false, focused: [] as unknown[] }));
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  return {
    ...native,
    findNodeHandle: (node: unknown) => node ?? null,
    AccessibilityInfo: {
      ...native.AccessibilityInfo,
      isScreenReaderEnabled: async () => reader.on,
      setAccessibilityFocus: (node: unknown) => reader.focused.push(node),
    },
  };
});

const os = Platform.OS;
afterEach(() => {
  (Platform as { OS: string }).OS = os;
  reader.on = false;
  reader.focused.length = 0;
  vi.restoreAllMocks();
});
let state: Record<string, unknown> = {};
const undo = vi.fn();

vi.mock('@whombat/client/home-box-app/react', async (actual) => ({
  ...(await actual<object>()),
  useHomeRuleReuse: () => ({
    words: W,
    phase: 'saved',
    busy: false,
    source: 'Wake-up light',
    origin: 'Bedroom',
    evidence: '',
    error: null,
    rooms: [{ room: 'kitchen', name: 'Kitchen' }],
    room: 'kitchen',
    name: 'Wake-up light · Kitchen',
    slots: [],
    lines: [],
    timing: '',
    seconds: 0,
    created: 'hr_copy',
    check: null,
    confirmed: '',
    canReview: false,
    canSave: false,
    open: vi.fn(),
    close: vi.fn(),
    chooseRoom: vi.fn(),
    setName: vi.fn(),
    choose: vi.fn(),
    review: vi.fn(),
    back: vi.fn(),
    save: vi.fn(),
    undo,
    ...state,
  }),
}));

const page = () => (
  <HomeRuleReuse app={{} as never} rule="hr_wake" locale="en" scroll={{ current: null }} onOpen={vi.fn()} />
);

async function draw(next: Record<string, unknown>) {
  state = next;
  // A ref holds what was drawn, so the test can tell where the focus went.
  return renderOnPhone(page(), { nodeMock: (element) => ({ props: element.props }) });
}

/** Every string inside a drawn element's children. */
function wordsIn(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(wordsIn);
  if (node && typeof node === 'object' && 'props' in node)
    return wordsIn((node as { props: { children?: unknown } }).props.children);
  return [];
}

const SLOT = {
  from: { value: 'bedroom.lamp', name: 'Bedside lamp' },
  role: 'Control',
  selected: '',
};

const checkOf = (screen: Awaited<ReturnType<typeof draw>>) =>
  screen.all('View').find((n) => n.props.testID === 'home-rule-reuse-check') ??
  screen.all('Text').find((n) => n.props.testID === 'home-rule-reuse-check');

describe('a copy saved in another room, on the phone', () => {
  it('says what the Home box confirms the copy controls there, politely', async () => {
    const screen = await draw({
      check: 'confirmed',
      confirmed: 'Home confirms the copy in Kitchen controls Dining table light.',
    });
    expect(screen.texts().join(' ')).toContain('Dining table light');
    expect(checkOf(screen)?.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.buttons().find((b) => b.label === W.undo)).toBeDefined();
  });

  it('warns when the copy read back isn’t the one reviewed, or couldn’t be read, and keeps Undo', async () => {
    for (const [check, words] of [
      ['differs', W.differs],
      ['unknown', W.unchecked],
    ] as const) {
      undo.mockClear();
      const screen = await draw({ check });
      const note = checkOf(screen);
      expect(note?.props.accessibilityLiveRegion).toBe('polite');
      expect(screen.all('View').some((n) => n.props.accessibilityLabel === words)).toBe(true);
      await screen
        .buttons()
        .find((b) => b.label === W.undo)
        ?.press();
      expect(undo).toHaveBeenCalledOnce();
      await screen.unmount();
    }
  });

  it('shows it is checking while the Home box reads the copy back, without saying it over Saved', async () => {
    const screen = await draw({ check: 'checking' });
    expect(screen.texts()).toContain(W.checking);
    expect(checkOf(screen)?.props.accessibilityLiveRegion).toBe('none');
  });
});

describe('copying to another room with a screen reader', () => {
  it('starts each step at its top and a saved or undone copy at what happened', async () => {
    reader.on = true;
    const screen = await draw({ phase: 'review', seconds: 60, slots: [], lines: [] });
    expect(reader.focused).toEqual([]);
    state = { ...state, phase: 'saved' };
    await screen.rerender(page());
    await vi.waitFor(() => expect(reader.focused.length).toBe(1));
    const saved = reader.focused[0] as { props: Record<string, unknown> };
    expect(saved.props.accessible).toBe(true);
    expect(wordsIn(saved)).toContain(W.saved);
    // Where the focus lands is heard there; as a live region too, TalkBack would say it twice.
    expect(saved.props.accessibilityLiveRegion).toBeUndefined();

    state = { ...state, phase: 'undone' };
    await screen.rerender(page());
    await vi.waitFor(() => expect(reader.focused.length).toBe(2));
    expect(wordsIn(reader.focused[1])).toContain(W.undone);
  });

  it('goes back to the button that opened the card when it closes, but not when the copy opens', async () => {
    reader.on = true;
    const screen = await draw({ phase: 'undone' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      state = { ...state, phase: 'closed' };
      await screen.rerender(page());
      await vi.advanceTimersByTimeAsync(1000);
      expect(reader.focused).toHaveLength(1);
      const opener = reader.focused[0] as { props: Record<string, unknown> };
      expect(opener.props.accessibilityLabel).toBe(W.copy);
      expect(opener.props.accessibilityRole).toBe('button');

      state = { ...state, phase: 'saved', created: 'hr_copy' };
      await screen.rerender(page());
      await vi.advanceTimersByTimeAsync(1000);
      expect(reader.focused).toHaveLength(2);
      // Open copy leaves for the copy's page: the focus isn't sent back to a page that is going.
      await screen
        .buttons()
        .find((b) => b.label === W.openCopy)
        ?.press();
      state = { ...state, phase: 'closed' };
      await screen.rerender(page());
      await vi.advanceTimersByTimeAsync(1000);
      expect(reader.focused).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves nothing without a screen reader', async () => {
    const screen = await draw({ phase: 'review', seconds: 60, slots: [], lines: [] });
    state = { ...state, phase: 'saved' };
    await screen.rerender(page());
    await screen.settle();
    state = { ...state, phase: 'closed' };
    await screen.rerender(page());
    await screen.settle();
    expect(reader.focused).toEqual([]);
    expect(screen.buttons().some((b) => b.label === W.copy)).toBe(true);
  });

  it('says whether the room chosen has anything that matches, once its choices are there', async () => {
    (Platform as { OS: string }).OS = 'ios';
    const say = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const matches = (screen: Awaited<ReturnType<typeof draw>>) =>
      screen.all('View').find((n) => n.props.testID === 'home-rule-reuse-matches');
    const screen = await draw({ phase: 'select', room: 'kitchen', busy: true, slots: [] });
    expect(matches(screen)?.props.accessibilityLiveRegion).toBe('polite');
    expect(matches(screen)?.props.accessibilityLabel).toBeUndefined();
    expect(say).not.toHaveBeenCalled();

    state = { ...state, busy: false, slots: [{ ...SLOT, candidates: [] }] };
    await screen.rerender(page());
    expect(matches(screen)?.props.accessibilityLabel).toBe(W.empty);
    expect(say).toHaveBeenCalledExactlyOnceWith(W.empty);

    state = {
      ...state,
      slots: [{ ...SLOT, candidates: [{ value: 'kitchen.lamp', name: 'Kitchen lamp', conflict: false }] }],
    };
    await screen.rerender(page());
    expect(matches(screen)?.props.accessibilityLabel).toBe(W.chooseTarget);
    expect(say).toHaveBeenLastCalledWith(W.chooseTarget);
  });

  it('says the countdown once when it runs low, never every second', async () => {
    const say = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const screen = await draw({ phase: 'review', seconds: 42, slots: [], lines: [] });
    expect(say).not.toHaveBeenCalled();
    for (const seconds of [9, 8, 7]) {
      state = { ...state, seconds };
      await screen.rerender(page());
    }
    expect(say).toHaveBeenCalledOnce();
    expect(String(say.mock.calls[0]?.[0])).toContain('9');
  });
});
