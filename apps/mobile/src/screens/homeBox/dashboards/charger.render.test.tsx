/**
 * The car charger's card on a phone's dashboard and the sheet it opens, over the made-up Home box: the card reads as
 * one button with its figures, a choice turns once the box took it, Cheapest first asks for its goal, and a home that
 * doesn't steer the charger has no choice at all. A Home box from before the card keeps its tiles.
 */
import {
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeChargerWords,
  homeConnectionView,
  homeDashboardWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, fakeChargerSetup } from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../../homeBoxApp/here';
import { renderOnPhone } from '../../../test/render';
import { ChargerMore } from './ChargerMore';
import { ChargerSection } from './EnergySections';
import type { DashCtx } from './sections';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));
const navigation = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: () => {},
  canGoBack: () => true,
  isFocused: () => true,
  addListener: () => () => {},
}));
vi.mock('../../../navigation/appNavigation', () => ({ useAppNavigation: () => navigation }));
vi.mock('../../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const w = homeChargerWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

function hereFor(charger: string, minor?: number) {
  const fake = createFakeHomeApp({
    as: 'owner',
    charger: fakeChargerSetup(charger),
    ...(minor !== undefined && { minor }),
  });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  const call = vi.spyOn(app, 'call');
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: 'owner',
    powers: homePowers('owner'),
    forget: () => {},
  };
  return { here, call };
}

const drawn: { unmount: () => Promise<void> }[] = [];

async function draw(charger: string, options: { minor?: number; ui?: ReactNode } = {}) {
  const { here, call } = hereFor(charger, options.minor);
  const ctx = {
    o: O,
    w: homeDashboardWords('en'),
    app: here.app,
    api: here.api,
    canSetMode: true,
    view: { dashboard: { name: 'Family' } },
  } as unknown as DashCtx;
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {options.ui ?? <ChargerSection title={null} ctx={ctx} />}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  drawn.push(screen);
  await screen.settle();
  const until = async (check: () => boolean) => {
    for (let waited = 0; waited < 4_000 && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
  };
  const byId = (id: string) => screen.all('Pressable').find((n) => n.props.testID?.startsWith(id));
  const press = async (id: string) => {
    await act(async () => {
      byId(id)?.props.onPress?.({});
    });
    await screen.settle();
  };
  const modes = () =>
    screen.all('Pressable').filter((n) => String(n.props.testID ?? '').startsWith('charger-mode-'));
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  return {
    screen,
    until,
    press,
    byId,
    modes,
    button,
    chosen: () =>
      modes()
        .filter((m) => m.props.accessibilityState?.checked)
        .map((m) => String(m.props.testID).slice('charger-mode-'.length)),
    sent: () => call.mock.calls.filter(([name]) => name === 'charger.set').map(([, input]) => input),
    asked: (name: string) => call.mock.calls.filter(([n]) => n === name).length,
    card: () => until(() => byId('charger-card') !== undefined),
    openSheet: async () => {
      await until(() => byId('charger-card') !== undefined);
      await press('charger-card');
      await until(() => screen.all('Modal').length > 0);
    },
    openTab: async (label: string) => {
      const tab = screen
        .all('Pressable')
        .find((n) => n.props.accessibilityRole === 'tab' && n.props.accessibilityLabel === label);
      await act(async () => {
        tab?.props.onPress?.({});
      });
      await screen.settle();
    },
  };
}

afterEach(async () => {
  for (const screen of drawn.splice(0)) await screen.unmount();
  navigation.navigate.mockClear();
  vi.unstubAllGlobals();
});

describe('the card', () => {
  it('reads as one button with its figures, and draws the car for the eye only', async () => {
    const { card, byId, modes, chosen, screen } = await draw('charging');
    await card();
    const label = String(byId('charger-card')?.props.accessibilityLabel);
    expect(label).toContain(w.chip.charging);
    expect(label).toMatch(/\d+\.\d kW/);
    expect(modes()).toHaveLength(4);
    expect(chosen()).toEqual(['now']);
    const drawing = screen.all('View').find((n) => n.props.testID === 'charger-drawing');
    expect(drawing?.props.accessibilityElementsHidden).toBe(true);
    expect(drawing?.props.importantForAccessibility).toBe('no-hide-descendants');
  });

  it('sends a choice at once and turns when the box answers', async () => {
    const { card, press, until, chosen, sent } = await draw('charging');
    await card();
    await press('charger-mode-off');
    await until(() => chosen().join() === 'off');
    expect(sent()).toEqual([expect.objectContaining({ mode: 'off' })]);
  });

  it('keeps the old choice when the box refuses, and says so', async () => {
    const { card, press, until, chosen, screen } = await draw('charging refuse');
    await card();
    await press('charger-mode-off');
    await until(() => screen.all('Text').some((n) => n.props.accessibilityRole === 'alert'));
    expect(chosen()).toEqual(['now']);
  });

  it('has a sentence and no buttons where Home doesn’t steer the charger', async () => {
    const { card, modes, screen } = await draw('waiting blocked=manager_off');
    await card();
    expect(modes()).toHaveLength(0);
    expect(screen.texts().join(' ')).toContain(w.blocked.manager_off);
  });

  it('keeps the tiles of a Home box from before the card', async () => {
    const { until, screen, byId, asked } = await draw('charging', { minor: 50 });
    await until(() => screen.texts().includes(homeDashboardWords('en').charger.title));
    expect(byId('charger-card')).toBeUndefined();
    expect(asked('charger')).toBe(0);
  });
});

describe('the sheet', () => {
  it('asks for a goal the first time someone picks Cheapest, and sends both together', async () => {
    const { card, press, until, button, chosen, sent } = await draw('ready');
    await card();
    await press('charger-mode-cheapest');
    await until(() => button(w.plan.start) !== undefined);
    expect(sent()).toHaveLength(0);
    await act(async () => button(w.plan.start)?.press());
    await until(() => chosen().includes('cheapest'));
    expect(sent()).toEqual([
      expect.objectContaining({ mode: 'cheapest', goal: { kWh: expect.any(Number), readyBy: '07:00' } }),
    ]);
  });

  it('tries another goal without keeping it, until the person uses it', async () => {
    const { openSheet, openTab, until, button, sent, asked } = await draw('waiting');
    await openSheet();
    await openTab(w.tab.plan);
    expect(button(w.plan.use)).toBeUndefined();
    await act(async () => button(`${w.plan.amount}: ${w.plan.more}`)?.press());
    await until(() => button(w.plan.use) !== undefined && asked('charger.plan') > 0);
    expect(sent()).toHaveLength(0);
    await act(async () => button(w.plan.use)?.press());
    await until(() => sent().length === 1);
  });

  it('shows the cheapest hours as advice where Home doesn’t steer', async () => {
    const { openSheet, openTab, screen, button, modes } = await draw('waiting blocked=no_manager');
    await openSheet();
    await openTab(w.tab.plan);
    expect(screen.texts()).toContain(w.plan.adviceTitle);
    expect(modes()).toHaveLength(0);
    expect(button(w.plan.start)).toBeUndefined();
  });

  it('reads the months only once History is open', async () => {
    const { openSheet, openTab, until, button, asked } = await draw('waiting');
    await openSheet();
    expect(asked('charger.history')).toBe(0);
    await openTab(w.tab.history);
    await until(() => button(w.history.previous) !== undefined);
    expect(button(w.history.next)?.disabled).toBe(true);
    await act(async () => button(w.history.previous)?.press());
    await until(() => button(w.history.next)?.disabled === false);
  });

  it('leads to the charger’s own page once it is down', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    const { openSheet, screen, until } = await draw('problem');
    await openSheet();
    const last = screen.buttons().find((b) => b.label.startsWith(w.device.split('{name}')[0] ?? ''));
    await act(async () => last?.press());
    await until(() => navigation.navigate.mock.calls.length > 0);
    expect(screen.all('Modal')).toHaveLength(0);
    expect(navigation.navigate).toHaveBeenCalledWith(
      'HomeDevice',
      expect.objectContaining({ device: 'car-charger', back: 'Family' }),
    );
  });

  it('opens from the Energy tab too, only on a Home box that has it', async () => {
    const { button, screen, until } = await draw('charging', { ui: <ChargerMore o={O} back="Home" /> });
    await act(async () => button(w.more)?.press());
    await until(() => screen.all('Modal').length === 1);
    const old = await draw('charging', { minor: 50, ui: <ChargerMore o={O} back="Home" /> });
    expect(old.button(w.more)).toBeUndefined();
  });
});
