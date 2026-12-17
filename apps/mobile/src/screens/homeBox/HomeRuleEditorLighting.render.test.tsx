/**
 * The phone editor's seasons, whole days, fades and lowest levels (Home API 2.32): offered only where the Home box speaks
 * 2.32 and the light takes them, and what a rule already has is always shown and can be taken away, never dropped.
 */
import {
  type HomeDoForm,
  type HomeIfForm,
  type HomeLightOptionsRow,
  homeEditorChoices,
  homeLightOptions,
  homeRuleEditorWords,
  NO_LIGHT_OPTIONS,
} from '@whombat/client/home-box';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { IfPart, RuleLighting, Steps } from './HomeRuleEditorParts';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The page's frame is every page's, and pulls in the app's navigation, which a test doesn't load.
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// The kinds offered are 2.1's without a Home box session; what this tests comes from `RuleLighting`.
vi.mock('./rulesHere', () => ({ useHomeRulesHere: () => null }));

const E = homeRuleEditorWords('en');
const NOW = 32;
const OLDER = 31;

const CHOICES = homeEditorChoices(
  [
    {
      id: 'hall-lamp',
      name: 'Hall lamp',
      room: 'hall',
      roomName: 'Hall',
      main: {
        id: 'hall-lamp.brightness',
        name: 'Brightness',
        reading: { kind: 'number', value: 40, unit: '%' },
        range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
        writable: true,
      },
      more: [],
    },
  ] as never,
  [{ id: 'hall', name: 'Hall' }],
);

const HALL: HomeLightOptionsRow = {
  value: 'hall-lamp.brightness',
  device: 'hall-lamp',
  name: 'Hall lamp',
  room: 'hall',
  sets: 'level',
  transition: 'yes',
  stepMs: 100,
  maxTransitionMs: null,
  minLevel: 1,
  maxLevel: 100,
  floor: true,
};
const KNOWN = homeLightOptions([HALL]);

const set = (more: Partial<Extract<HomeDoForm, { do: 'set' }>> = {}): HomeDoForm => ({
  do: 'set',
  device: 'hall-lamp',
  control: 'brightness',
  value: 60,
  ...more,
});

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | null = null;
afterEach(async () => {
  await drawn?.unmount();
  drawn = null;
});

async function drawStep(step: HomeDoForm, minor: number, lights = KNOWN) {
  const changed = vi.fn<(steps: HomeDoForm[]) => void>();
  drawn = await renderOnPhone(
    <RuleLighting.Provider value={{ minor, lights }}>
      <Steps steps={[step]} onChange={changed} at="do" problems={[]} choices={CHOICES} w={E} locale="en" />
    </RuleLighting.Provider>,
  );
  return { screen: drawn, changed };
}

async function drawWindow(cond: HomeIfForm, minor: number) {
  const changed = vi.fn<(cond: HomeIfForm) => void>();
  drawn = await renderOnPhone(
    <RuleLighting.Provider value={{ minor, lights: NO_LIGHT_OPTIONS }}>
      <IfPart
        first
        cond={cond}
        onChange={changed}
        onRemove={() => {}}
        problems={[]}
        choices={CHOICES}
        w={E}
        locale="en"
      />
    </RuleLighting.Provider>,
  );
  return { screen: drawn, changed };
}

const labels = (screen: NonNullable<typeof drawn>) => screen.buttons().map((b) => b.label);
const field = (screen: NonNullable<typeof drawn>, label: string) =>
  screen.all('TextInput').find((n) => String(n.props.accessibilityLabel ?? '').startsWith(label));
const toggles = (screen: NonNullable<typeof drawn>) =>
  screen
    .all('Pressable')
    .filter((n) => n.props.accessibilityRole === 'togglebutton')
    .map((n) => ({
      label: String(n.props.accessibilityLabel),
      on: n.props.accessibilityState?.checked === true,
      off: n.props.disabled === true,
      press: () => n.props.onPress?.({}),
    }));

describe('a light’s fade and lowest level on the phone (2.32)', () => {
  it('offers both where the Home box and the light take them, and adds the light’s own defaults', async () => {
    const { screen, changed } = await drawStep(set(), NOW);
    expect(labels(screen)).toEqual(expect.arrayContaining([E.lighting.addFade, E.lighting.addFloor]));
    await screen
      .buttons()
      .find((b) => b.label === E.lighting.addFade)
      ?.press();
    expect(changed).toHaveBeenLastCalledWith([expect.objectContaining({ transitionMs: expect.any(Number) })]);
  });

  it('offers neither while what the lights take is unknown, or on a Home box before 2.32', async () => {
    for (const [minor, lights] of [
      [NOW, NO_LIGHT_OPTIONS],
      [OLDER, KNOWN],
    ] as const) {
      const { screen } = await drawStep(set(), minor, lights);
      expect(labels(screen)).not.toContain(E.lighting.addFade);
      expect(labels(screen)).not.toContain(E.lighting.addFloor);
      await screen.unmount();
      drawn = null;
    }
  });

  it('shows what a rule has, exactly, with a way to take each away, even where none could be added', async () => {
    const { screen, changed } = await drawStep(
      set({ transitionMs: 1500, minLevel: 10 }),
      OLDER,
      NO_LIGHT_OPTIONS,
    );
    expect(field(screen, E.lighting.fade)?.props.value).toBe('1.5');
    expect(field(screen, E.lighting.floor)?.props.value).toBe('10');
    await screen
      .buttons()
      .find((b) => b.label === E.lighting.removeFade)
      ?.press();
    const [steps] = changed.mock.lastCall ?? [];
    expect(steps?.[0]).not.toHaveProperty('transitionMs');
    expect(steps?.[0]).toMatchObject({ minLevel: 10 });
  });

  it('keeps a fade typed to the millisecond, never rounded', async () => {
    const { screen, changed } = await drawStep(set({ transitionMs: 1500 }), NOW);
    await act(async () => {
      field(screen, E.lighting.fade)?.props.onChangeText('2.25');
    });
    expect(changed).toHaveBeenLastCalledWith([expect.objectContaining({ transitionMs: 2250 })]);
  });
});

describe('a season and a whole day on the phone (2.32)', () => {
  const window = (more: object = {}): HomeIfForm => ({
    if: 'time',
    from: '18:00',
    to: '07:00',
    days: [],
    months: [],
    ...more,
  });

  it('offers months and the whole day on a Home box that speaks 2.32, and adds a month in order', async () => {
    const { screen, changed } = await drawWindow(window({ months: [11] }), NOW);
    const all = toggles(screen);
    expect(all.find((t) => t.label === E.lighting.wholeDay)).toMatchObject({ on: false, off: false });
    expect(all.filter((t) => !t.off).map((t) => t.label)).toEqual(
      expect.arrayContaining(['January', 'March']),
    );
    all.find((t) => t.label === 'March')?.press();
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ months: [3, 11] }));
  });

  it('shows a season and whole day on an older Home box, lets them go, and adds no month', async () => {
    const { screen, changed } = await drawWindow(
      window({ from: '00:00', to: '24:00', months: [1, 2] }),
      OLDER,
    );
    const all = toggles(screen);
    expect(all.find((t) => t.label === E.lighting.wholeDay)?.on).toBe(true);
    expect(all.find((t) => t.label === 'January')).toMatchObject({ on: true, off: false });
    expect(all.find((t) => t.label === 'March')).toMatchObject({ on: false, off: true });
    all.find((t) => t.label === 'January')?.press();
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ months: [2] }));
  });

  it('offers neither on an older Home box when the window has none', async () => {
    const { screen } = await drawWindow(window(), OLDER);
    expect(toggles(screen).some((t) => t.label === E.lighting.wholeDay || t.label === 'March')).toBe(false);
  });
});
