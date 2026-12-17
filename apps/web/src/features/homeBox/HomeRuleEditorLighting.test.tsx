/**
 * The web editor's seasons, whole days, fades and lowest levels (Home API 2.32): offered only where the Home box speaks
 * 2.32 and the light takes them, and what a rule already has is always shown and can be taken away, never dropped.
 * Words come from the shared tree, so rewording doesn't mean editing these.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type HomeDoForm,
  type HomeIfOneForm,
  type HomeLightOptions,
  type HomeLightOptionsRow,
  homeEditorChoices,
  homeLightOptions,
  homeRuleEditorWords,
  NO_LIGHT_OPTIONS,
} from '@whombat/client/home-box';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfOneFields, RuleLighting, StepList } from './HomeRuleEditorFields';

afterEach(cleanup);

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
    {
      id: 'desk-lamp',
      name: 'Desk lamp',
      room: 'hall',
      roomName: 'Hall',
      main: {
        id: 'desk-lamp.brightness',
        name: 'Brightness',
        reading: { kind: 'number', value: 0, unit: '%' },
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

/** The steps as the editor holds them, so typing changes what is drawn; each change is reported too. */
function Steps({
  first,
  minor,
  lights,
  changed,
}: {
  first: HomeDoForm;
  minor: number;
  lights: HomeLightOptions;
  changed: (steps: HomeDoForm[]) => void;
}) {
  const [steps, setSteps] = useState([first]);
  return (
    <RuleLighting.Provider value={{ minor, lights }}>
      <StepList
        steps={steps}
        onChange={(next) => {
          setSteps(next);
          changed(next);
        }}
        at="do"
        problems={[]}
        choices={CHOICES}
        w={E}
        locale="en"
      />
    </RuleLighting.Provider>
  );
}

function Window({
  first,
  minor,
  changed,
}: {
  first: HomeIfOneForm;
  minor: number;
  changed: (cond: HomeIfOneForm) => void;
}) {
  const [cond, setCond] = useState(first);
  return (
    <RuleLighting.Provider value={{ minor, lights: NO_LIGHT_OPTIONS }}>
      <IfOneFields
        cond={cond}
        onChange={(next) => {
          setCond(next);
          changed(next);
        }}
        choices={CHOICES}
        w={E}
        locale="en"
      />
    </RuleLighting.Provider>
  );
}

const drawSteps = (first: HomeDoForm, minor: number, lights = KNOWN) => {
  const changed = vi.fn<(steps: HomeDoForm[]) => void>();
  render(<Steps first={first} minor={minor} lights={lights} changed={changed} />);
  return changed;
};

describe('a light’s fade and lowest level (2.32)', () => {
  it('offers both where the Home box and the light take them, and keeps a fade typed to the millisecond', async () => {
    const changed = drawSteps(set(), NOW);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: E.lighting.addFade }));
    expect(screen.getByRole('button', { name: E.lighting.addFloor })).toBeTruthy();
    const fade = screen.getByRole('spinbutton', { name: E.lighting.fade });
    await user.clear(fade);
    await user.type(fade, '2.25');
    expect(changed).toHaveBeenLastCalledWith([expect.objectContaining({ transitionMs: 2250 })]);
    // Without its own bounds the light still says how far and how fine a fade may be.
    expect(document.querySelector('[data-home-rule-fade]')?.textContent).toMatch(/0[.,]1/);
  });

  it('offers neither while what the lights take is unknown, or on a Home box before 2.32', () => {
    for (const [minor, lights] of [
      [NOW, NO_LIGHT_OPTIONS],
      [OLDER, KNOWN],
    ] as const) {
      drawSteps(set(), minor, lights);
      expect(screen.queryByRole('button', { name: E.lighting.addFade })).toBeNull();
      expect(screen.queryByRole('button', { name: E.lighting.addFloor })).toBeNull();
      cleanup();
    }
  });

  it('shows what a rule has, exactly, with a way to take each away, even where none could be added', async () => {
    const changed = drawSteps(set({ transitionMs: 1500, minLevel: 10 }), OLDER, NO_LIGHT_OPTIONS);
    const user = userEvent.setup();
    expect((screen.getByRole('spinbutton', { name: E.lighting.fade }) as HTMLInputElement).value).toBe('1.5');
    expect((screen.getByRole('spinbutton', { name: E.lighting.floor }) as HTMLInputElement).value).toBe('10');
    await user.click(screen.getByRole('button', { name: E.lighting.removeFade }));
    const [steps] = changed.mock.lastCall ?? [];
    expect(steps?.[0]).not.toHaveProperty('transitionMs');
    expect(steps?.[0]).toMatchObject({ minLevel: 10 });
  });

  it('keeps the fade and lowest level when the person picks another light', async () => {
    const changed = drawSteps(set({ transitionMs: 1500, minLevel: 10 }), NOW);
    const user = userEvent.setup();
    const picker = [...document.querySelectorAll('select')].find((el) =>
      el.querySelector('option[value="desk-lamp.brightness"]'),
    ) as HTMLSelectElement;
    await user.selectOptions(picker, 'desk-lamp.brightness');
    const [steps] = changed.mock.lastCall ?? [];
    expect(steps?.[0]).toMatchObject({ device: 'desk-lamp', transitionMs: 1500, minLevel: 10 });
    // That light isn't listed as taking them: they stay, and the editor's check says why it can't save yet.
    expect(screen.getByRole('spinbutton', { name: E.lighting.fade })).toBeTruthy();
  });
});

describe('a season and a whole day (2.32)', () => {
  const window = (more: Partial<Extract<HomeIfOneForm, { if: 'time' }>> = {}): HomeIfOneForm => ({
    if: 'time',
    from: '18:00',
    to: '07:00',
    days: [],
    months: [],
    ...more,
  });
  const months = () => document.querySelector('[data-home-rule-months]') as HTMLElement | null;

  it('offers months and the whole day on a Home box that speaks 2.32, by keyboard', async () => {
    const changed = vi.fn<(cond: HomeIfOneForm) => void>();
    render(<Window first={window({ months: [11] })} minor={NOW} changed={changed} />);
    const user = userEvent.setup();
    const march = within(months() as HTMLElement).getByRole('button', { name: 'March' });
    expect(march.getAttribute('aria-pressed')).toBe('false');
    march.focus();
    await user.keyboard('{Enter}');
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ months: [3, 11] }));
    expect(march.getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('checkbox', { name: E.lighting.wholeDay }));
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ from: '00:00', to: '24:00' }));
    // A whole day has no times to set.
    expect(screen.queryByLabelText(E.part.from)).toBeNull();
  });

  it('shows a season and whole day on an older Home box, lets them go, and adds no month', async () => {
    const changed = vi.fn<(cond: HomeIfOneForm) => void>();
    render(
      <Window
        first={window({ from: '00:00', to: '24:00', months: [1, 2] })}
        minor={OLDER}
        changed={changed}
      />,
    );
    const user = userEvent.setup();
    expect((screen.getByRole('checkbox', { name: E.lighting.wholeDay }) as HTMLInputElement).checked).toBe(
      true,
    );
    const list = within(months() as HTMLElement);
    expect((list.getByRole('button', { name: 'March' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(list.getByRole('button', { name: 'January' }));
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ months: [2] }));
  });

  it('offers neither on an older Home box when the window has none', () => {
    render(<Window first={window()} minor={OLDER} changed={vi.fn()} />);
    expect(months()).toBeNull();
    expect(screen.queryByRole('checkbox', { name: E.lighting.wholeDay })).toBeNull();
  });
});
