/**
 * What a tap on a light can be undone with, on the phone: the lights on now keep what went off until the page is left,
 * and the bulb of a room with one lamp is that lamp's switch. Also where a thermostat without a reported setting has
 * its “Set temperature”.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import { type DashboardView, dashPage, dashSections, homeDashboardWords } from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_DASHBOARD_IDS,
  FAKE_TWO_CHANNEL_DASHBOARD,
} from '@whombat/client/home-box-app/fake';
import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { type DashCtx, DashSections } from './sections';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));
const navigation = vi.hoisted(() => ({
  left: new Set<() => void>(),
  isFocused: () => true,
  addListener: (event: string, listener: () => void) => {
    if (event === 'blur') navigation.left.add(listener);
    return () => navigation.left.delete(listener);
  },
}));
vi.mock('../../../navigation/appNavigation', () => ({ useAppNavigation: () => navigation }));

const W = homeDashboardWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

afterEach(() => navigation.left.clear());

async function answers(page: string) {
  const { session } = createFakeHomeApp({ as: 'owner', dashboards: 'family' });
  const overview = await session.call('overview', {});
  const view = (await session.call('dashboard', { id: FAKE_DASHBOARD_IDS.family, page })) as DashboardView;
  return { overview, view };
}

type Overview = Awaited<ReturnType<typeof answers>>['overview'];

/** A page of `first`, with the next answer put in by `answer`. */
async function draw(
  first: DashboardView,
  pageKey: string | null,
  overview: Overview | null,
  more: Partial<DashCtx> = {},
) {
  const taps = vi.fn();
  let put!: (view: DashboardView) => void;
  function Page() {
    const [view, setView] = useState(first);
    put = setView;
    const page = dashPage(view, pageKey);
    if (!page) throw new Error('no page');
    const [sections, setSections] = useState(() => ({ view, list: sectionsOf(view) }));
    if (sections.view !== view) setSections({ view, list: sectionsOf(view) });
    const ctx: DashCtx = {
      view,
      o: O,
      w: W,
      app: { call: () => new Promise(() => {}) } as unknown as DashCtx['app'],
      api: null as never,
      act: taps,
      press: null,
      open: () => {},
      still: false,
      ...more,
    };
    return <DashSections sections={sections.list} ctx={ctx} />;
  }
  const sectionsOf = (view: DashboardView) => {
    const page = dashPage(view, pageKey);
    return page
      ? dashSections({ view, page, homeLights: { on: 1, of: view.lights.length }, overview, o: O }).filter(
          (s) => s.kind === 'all_lights' || s.kind === 'rooms' || s.kind === 'climate',
        )
      : [];
  };
  const screen = await renderOnPhone(<Page />);
  const lights = () =>
    screen
      .all('View')
      .map((n) => String(n.props.testID ?? ''))
      .filter((id) => id.startsWith('dash-light-'));
  const switches = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'switch');
  return {
    screen,
    taps,
    lights,
    switches,
    answer: (view: DashboardView) => act(async () => put(view)),
  };
}

const onOff = (nodes: ReactTestInstance[]) => nodes.map((n) => n.props.accessibilityState.checked);
/** The next answer with these lights off; read again, the Home box lists the lights that are on first. */
const off = (view: DashboardView, ...values: string[]): DashboardView => ({
  ...view,
  lights: view.lights
    .map((l) => (values.includes(l.value) ? { ...l, on: false } : l))
    .sort((a, b) => Number(b.on) - Number(a.on)),
});

describe('the lights on now, on the phone', () => {
  it('keep one that went off in its place with its switch, and start again when the page is left', async () => {
    const { view, overview } = await answers('lights');
    const page = await draw(view, 'lights', overview);
    const start = page.lights();
    const first = view.lights[0]?.value ?? '';
    expect(start.length).toBeGreaterThan(1);
    expect(onOff(page.switches())).toEqual(start.map(() => true));
    await page.answer(off(view, first));
    expect(page.lights()).toEqual(start);
    expect(onOff(page.switches())).toEqual(start.map((_, i) => i > 0));
    // The tap that puts it on again.
    await act(async () => page.switches()[0]?.props.onPress({}));
    expect(page.taps).toHaveBeenLastCalledWith(
      first,
      expect.objectContaining({
        kind: 'control',
        target: expect.objectContaining({ value: first }),
        value: true,
      }),
    );
    // Everything off: the rows stay, the sentence for a dark home doesn't come.
    await page.answer(off(view, ...view.lights.map((l) => l.value)));
    expect(page.lights()).toEqual(start);
    expect(page.screen.texts()).not.toContain(W.allLights.noneOn);
    await act(async () => {
      for (const leave of navigation.left) leave();
    });
    expect(page.lights()).toEqual([]);
    expect(page.screen.texts()).toContain(W.allLights.noneOn);
  });

  it('say each light’s room and dim one that can', async () => {
    const { view, overview } = await answers('lights');
    const page = await draw(view, 'lights', overview);
    expect(page.screen.texts()).toContain('Kitchen');
    expect(page.screen.all('View').some((n) => n.props.testID === 'dash-slider')).toBe(true);
  });
});

describe('a room tile’s bulb on the phone', () => {
  const luminous = (overview: Overview, openRoom: (room: string) => void): Partial<DashCtx> => ({
    luminous: { overview, hero: undefined, groups: [], openRoom },
  });
  const bulb = (page: Awaited<ReturnType<typeof draw>>, room: string) => {
    const node = page.screen.all('Pressable').find((n) => n.props.testID === `dash-room-lights-${room}`);
    if (!node) throw new Error(`no bulb for ${room}`);
    return node;
  };

  it('switches the room’s one lamp, and opens a room with more lights', async () => {
    const { view, overview } = await answers('home');
    const openRoom = vi.fn();
    const page = await draw(view, 'home', overview, luminous(overview, openRoom));
    expect(bulb(page, 'study').props).toMatchObject({
      accessibilityRole: 'switch',
      accessibilityLabel: 'Desk lamp, Study',
      accessibilityState: { checked: true, busy: false },
    });
    await act(async () => bulb(page, 'study').props.onPress({}));
    expect(page.taps).toHaveBeenLastCalledWith(
      'study-desk-lamp.on',
      expect.objectContaining({ kind: 'control', value: false }),
      'study',
    );
    expect(openRoom).not.toHaveBeenCalled();
    expect(bulb(page, 'kitchen').props.accessibilityRole).toBe('button');
    await act(async () => bulb(page, 'kitchen').props.onPress({}));
    expect(openRoom).toHaveBeenCalledWith('kitchen');
  });

  it('shows the lamp waiting for its answer', async () => {
    const { view, overview } = await answers('home');
    const page = await draw(view, 'home', overview, {
      ...luminous(overview, () => {}),
      press: { key: 'study-desk-lamp.on', state: 'sending' },
    });
    expect(bulb(page, 'study').props.accessibilityState).toMatchObject({ checked: true, busy: true });
  });

  it('is no switch while control is paused', async () => {
    const { view, overview } = await answers('home');
    const page = await draw(view, 'home', overview, { ...luminous(overview, () => {}), still: true });
    expect(bulb(page, 'study').props.accessibilityRole).toBe('button');
  });
});

describe('a thermostat that reports no setting, on the phone', () => {
  it('has Set temperature in line with the card’s rows', async () => {
    const base = FAKE_TWO_CHANNEL_DASHBOARD;
    const first = base.dashboard.pages[0];
    if (!first) throw new Error('no page');
    const heat = { deviceName: 'Hall thermostat', deviceKind: 'climate' as const, room: null };
    const view: DashboardView = {
      ...base,
      dashboard: {
        ...base.dashboard,
        pages: [
          {
            ...first,
            sections: [
              { kind: 'climate', temperature: 'hall-heat.temperature', setpoint: 'hall-heat.set-to' },
            ],
          },
        ],
      },
      values: [
        {
          ...heat,
          value: 'hall-heat.temperature',
          name: 'Temperature',
          reading: { kind: 'number', value: 19.5, unit: '°C' },
          control: null,
        },
        {
          ...heat,
          value: 'hall-heat.set-to',
          name: 'Set to',
          reading: null,
          control: { word: 'set-to', range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' } },
        },
      ],
      lights: [],
    };
    const page = await draw(view, null, null);
    const label = homeBoxWords('en').room.chooseTemperature;
    const row = page.screen.all('View').find((n) => n.props.testID === 'dash-set-temperature');
    expect(row?.findAll((n) => n.props.accessibilityLabel === label).length).toBeGreaterThan(0);
    // The rows of a card have 16 at each side (`DevRow`).
    expect(StyleSheet.flatten(row?.props.style)).toMatchObject({ paddingHorizontal: 16 });
  });
});
