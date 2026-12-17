/**
 * Copy to another room on an automation's page, drawn from a stand-in for `useHomeRuleReuse` (the shared hook owns the
 * Home box's side and its words): nothing is chosen for the person, even with one candidate; empty and conflicting
 * choices show; the review shows every mapping and every line as it is; Save waits for the hook and the countdown;
 * the panel closes on Close and when the page goes.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HomeAppApi } from '@whombat/client/home-box-app';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homeRuleReuseShown, RuleReuse } from './HomeRuleReuse';

const WORDS = {
  copy: 'Copy to another room',
  title: 'Copy to another room',
  intro: 'Choose where it should run.',
  room: 'Room',
  chooseRoom: 'Choose a room',
  name: 'Name',
  chooseTarget: 'Choose what it uses there',
  empty: 'Nothing fits here',
  conflict: 'Already used',
  review: 'Review',
  save: 'Save',
  back: 'Back',
  cancel: 'Cancel',
  close: 'Close',
  undo: 'Undo',
  openCopy: 'Open the copy',
  saved: 'Saved',
  undone: 'Undone',
  unavailable: 'Not available now',
  loading: 'Loading',
  expires: 'Expires in',
  off: 'It starts off',
  from: 'From',
  to: 'To',
  targets: 'Sensors and controls',
  steps: 'Steps',
  noRooms: 'No other rooms',
  retry: 'Try again',
  checking: 'Checking the copy',
  differs: 'The copy differs',
  unchecked: 'Couldn’t read the copy',
};

type State = Record<string, unknown> & { phase: string };

const actions = {
  open: vi.fn(),
  close: vi.fn(),
  chooseRoom: vi.fn(),
  setName: vi.fn(),
  choose: vi.fn(),
  review: vi.fn(),
  back: vi.fn(),
  save: vi.fn(),
  undo: vi.fn(),
};

let state: State;
const seen: unknown[][] = [];

// The component reads only this hook from the module; the stand-in replaces the whole module.
vi.mock('@whombat/client/home-box-app/react', () => ({
  useHomeRuleReuse: (...args: unknown[]) => {
    seen.push(args);
    return { ...state, ...actions, words: WORDS };
  },
}));

const BASE: State = {
  phase: 'closed',
  busy: false,
  error: null,
  source: 'Hall lights at night',
  origin: 'Hall',
  evidence: '',
  rooms: [],
  room: '',
  name: '',
  slots: [],
  lines: [],
  timing: '',
  seconds: 0,
  created: null,
  check: null,
  confirmed: '',
  canReview: false,
  canSave: false,
};

const SLOTS = [
  {
    from: { value: 'hall.motion', name: 'Hall motion' },
    role: 'Sensor',
    candidates: [{ value: 'kitchen.motion', name: 'Kitchen motion', conflict: false }],
    selected: '',
  },
  {
    from: { value: 'hall.light', name: 'Hall light' },
    role: 'Control',
    candidates: [
      { value: 'kitchen.ceiling', name: 'Kitchen ceiling', conflict: true },
      { value: 'kitchen.counter', name: 'Counter strip', conflict: false },
    ],
    selected: '',
  },
  { from: { value: 'hall.door', name: 'Hall door' }, role: 'Sensor', candidates: [], selected: '' },
];

const APP = {} as HomeAppApi;

function show(next: Partial<State>, onOpenRule = vi.fn()) {
  state = { ...BASE, ...next } as State;
  const view = render(<RuleReuse app={APP} rule="rule_hall" locale="nl" onOpenRule={onOpenRule} />);
  const again = (more: Partial<State>) => {
    state = { ...state, ...more } as State;
    view.rerender(<RuleReuse app={APP} rule="rule_hall" locale="nl" onOpenRule={onOpenRule} />);
  };
  return { ...view, again, onOpenRule };
}

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockClear();
  seen.length = 0;
});

describe('Copy to another room', () => {
  it('is offered only to owners and admins, live, from 2.20, for automations made of steps', () => {
    const ok = { may: true, minor: 20, live: true, kind: 'steps' };
    expect(homeRuleReuseShown(ok)).toBe(true);
    expect(homeRuleReuseShown({ ...ok, may: false })).toBe(false);
    expect(homeRuleReuseShown({ ...ok, minor: 19 })).toBe(false);
    expect(homeRuleReuseShown({ ...ok, live: false })).toBe(false);
    expect(homeRuleReuseShown({ ...ok, kind: 'program' })).toBe(false);
  });

  it('opens from its button, for the open automation in the page’s language', async () => {
    const user = userEvent.setup();
    show({});
    expect(seen.at(-1)?.slice(1)).toEqual(['rule_hall', 'nl']);
    const button = screen.getByRole('button', { name: WORDS.copy });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await user.click(button);
    expect(actions.open).toHaveBeenCalledOnce();
  });

  it('chooses nothing for the person, and shows empty and conflicting choices', async () => {
    const user = userEvent.setup();
    const { again } = show({
      phase: 'select',
      rooms: [
        { room: 'kitchen', name: 'Kitchen' },
        { room: 'study', name: 'Study' },
      ],
    });
    const panel = screen.getByRole('region', { name: WORDS.title });
    const room = within(panel).getByLabelText(WORDS.room) as HTMLSelectElement;
    expect(room.value).toBe('');
    expect(screen.queryByRole('group')).toBeNull();
    await user.selectOptions(room, 'kitchen');
    expect(actions.chooseRoom).toHaveBeenCalledWith('kitchen');

    again({ room: 'kitchen', name: 'Kitchen lights at night', slots: SLOTS });
    const motion = screen.getByRole('group', { name: /Hall motion/ });
    const only = within(motion).getByRole('radio', { name: 'Kitchen motion' }) as HTMLInputElement;
    expect(only.checked).toBe(false);
    const light = screen.getByRole('group', { name: /Hall light/ });
    expect(
      within(light)
        .getAllByRole('radio')
        .every((r) => !(r as HTMLInputElement).checked),
    ).toBe(true);
    const ceiling = light.querySelector('[data-home-rule-reuse-candidate="kitchen.ceiling"]') as HTMLElement;
    expect(ceiling.textContent).toContain(WORDS.conflict);
    expect((within(ceiling).getByRole('radio') as HTMLInputElement).disabled).toBe(true);
    const door = screen.getByRole('group', { name: /Hall door/ });
    expect(door.textContent).toContain(WORDS.empty);
    expect(within(door).queryByRole('radio')).toBeNull();
    expect((screen.getByRole('button', { name: WORDS.review }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(only);
    expect(actions.choose).toHaveBeenCalledWith('hall.motion', 'kitchen.motion');
    await user.type(screen.getByLabelText(WORDS.name), '!');
    expect(actions.setName).toHaveBeenCalled();

    again({ canReview: true });
    await user.click(screen.getByRole('button', { name: WORDS.review }));
    expect(actions.review).toHaveBeenCalledOnce();
  });

  it('says so when there is no other room', () => {
    show({ phase: 'select', rooms: [] });
    expect(screen.getByText(WORDS.noRooms)).toBeTruthy();
    expect(screen.queryByLabelText(WORDS.room)).toBeNull();
  });

  it('reviews every mapping and line as it is, and saves only while the hook allows and time is left', async () => {
    const user = userEvent.setup();
    const chosen = SLOTS.slice(0, 2).map((slot, i) => ({
      ...slot,
      selected: i === 0 ? 'kitchen.motion' : 'kitchen.counter',
    }));
    const lines = [
      'When Kitchen motion sees someone',
      '  and it is after sunset',
      '',
      '    turn on Counter strip',
    ];
    const { again } = show({
      phase: 'review',
      rooms: [{ room: 'kitchen', name: 'Kitchen' }],
      room: 'kitchen',
      name: 'Kitchen lights at night',
      slots: chosen,
      evidence: 'Checked against the Kitchen’s devices just now.',
      lines,
      timing: 'Runs at night',
      seconds: 42,
      canSave: false,
    });
    const rows = document.querySelectorAll('[data-home-rule-reuse-map]');
    expect([...rows].map((row) => row.textContent)).toEqual([
      'Hall motionKitchen motion',
      'Hall lightCounter strip',
    ]);
    expect(document.querySelector('[data-home-rule-reuse-review-room]')?.textContent).toBe('Kitchen');
    expect(screen.getByText(/Checked against/)).toBeTruthy();
    const shown = [...(document.querySelector('[data-home-rule-reuse-lines]')?.children ?? [])];
    expect(shown.map((line) => line.textContent)).toEqual([lines[0], lines[1], ' ', lines[3]]);
    expect(screen.getByRole('timer').textContent).toBe(`${WORDS.expires} 42s`);
    const save = () => screen.getByRole('button', { name: WORDS.save }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);

    again({ canSave: true });
    expect(save().disabled).toBe(false);
    again({ seconds: 0 });
    expect(save().disabled).toBe(true);
    again({ seconds: 12 });
    await user.click(save());
    expect(actions.save).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: WORDS.back }));
    expect(actions.back).toHaveBeenCalledOnce();
  });

  it('undoes a saved copy or opens it', async () => {
    const user = userEvent.setup();
    const { onOpenRule } = show({ phase: 'saved', created: 'rule_kitchen' });
    expect(screen.getAllByRole('status')[0]?.textContent).toBe(WORDS.saved);
    await user.click(screen.getByRole('button', { name: WORDS.openCopy }));
    expect(onOpenRule).toHaveBeenCalledWith('rule_kitchen');
    await user.click(screen.getByRole('button', { name: WORDS.undo }));
    expect(actions.undo).toHaveBeenCalledOnce();
  });

  it('says what the Home box holds once the saved copy is read back', () => {
    const { again } = show({ phase: 'saved', created: 'rule_kitchen', check: 'checking' });
    const check = () => document.querySelector('[data-home-rule-reuse-check]') as HTMLElement;
    // One polite region that keeps its place, so each answer is read as it arrives.
    expect(check().getAttribute('role')).toBe('status');
    expect(check().textContent).toBe(WORDS.checking);
    again({ check: 'confirmed', confirmed: 'Home confirms Counter strip in Kitchen.' });
    expect(check().textContent).toContain('Counter strip');
    expect(screen.queryByRole('alert')).toBeNull();
    again({ check: 'unknown', confirmed: '' });
    expect(check().textContent).toBe(WORDS.unchecked);
    // A copy that isn't what was reviewed is an alert, with Undo still there.
    again({ check: 'differs' });
    expect(screen.getByRole('alert').textContent).toContain(WORDS.differs);
    expect(screen.getByRole('button', { name: WORDS.undo })).toBeTruthy();
  });

  it('tries again from unavailable, and shows the hook’s error', async () => {
    const user = userEvent.setup();
    show({ phase: 'unavailable', error: 'The Home box didn’t answer.' });
    expect(screen.getByRole('alert').textContent).toContain('didn’t answer');
    await user.click(screen.getByRole('button', { name: WORDS.retry }));
    expect(actions.open).toHaveBeenCalledOnce();
  });

  it('cancels on Close, on Escape and when the page goes', async () => {
    const user = userEvent.setup();
    const { unmount } = show({ phase: 'select', rooms: [{ room: 'kitchen', name: 'Kitchen' }] });
    await user.click(screen.getByRole('button', { name: WORDS.close }));
    expect(actions.close).toHaveBeenCalledTimes(1);
    await user.click(screen.getByLabelText(WORDS.name));
    await user.keyboard('{Escape}');
    expect(actions.close).toHaveBeenCalledTimes(2);
    unmount();
    expect(actions.close).toHaveBeenCalledTimes(3);
  });

  it('leaves nothing to cancel when closed', () => {
    const { unmount } = show({});
    unmount();
    expect(actions.close).not.toHaveBeenCalled();
  });
});
