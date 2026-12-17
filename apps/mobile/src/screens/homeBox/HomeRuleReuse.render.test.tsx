/**
 * Copying an automation into another room on the phone, once saved: the copy as the Home box reads it back (what it
 * controls in the new room, or that it differs from the review), said to a screen reader, with Undo kept. The flow
 * itself is the shared hook's (`ruleReuseReact.test.tsx`); this draws its answers.
 */
import { describe, expect, it, vi } from 'vitest';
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
};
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

async function draw(next: Record<string, unknown>) {
  state = next;
  return renderOnPhone(
    <HomeRuleReuse
      app={{} as never}
      rule="hr_wake"
      locale="en"
      scroll={{ current: null }}
      onOpen={vi.fn()}
    />,
  );
}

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

  it('says it is checking while the Home box reads the copy back', async () => {
    const screen = await draw({ check: 'checking' });
    expect(screen.texts()).toContain(W.checking);
  });
});
