/**
 * The one Routines page on the phone: the list of routines folds by room when there are many, opens for a search and
 * says once what they share about Home Assistant; the preference, goals and plans come after it without a list of
 * their own. A Home box below 2.13 keeps its open list, its lines on the rows and its words.
 */
import { homeRoutineWords } from '@whombat/client/home-box';
import { addFakeManyRoutines } from '@whombat/client/home-box/fake';
import {
  homeAdviceWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeHouseholdWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { AutomationsTab } from './AutomationsTab';
import { RoutinesTab } from './RoutinesTab';
import { useHomeRulesHere } from './rulesHere';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../managed/openSignInPage', () => ({ openSignInPage: vi.fn(async () => {}) }));
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
// What only other pages draw, and a test can't load: their frame, their figure and their charts.
vi.mock('../../ui/headers', () => ({ BackBar: () => null, Screen: () => null }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('./HomeChart', () => ({ HomeDayChart: () => null, HomeLegend: () => null, homeDayOf: () => null }));

const H = homeHouseholdWords('en');

/** Linden Lane as its owner sees it; `many`: a whole house's 156 routines, which Home Assistant can't be read for. */
function hereFor({ many = false, minor }: { many?: boolean; minor?: number } = {}): HomeBoxHere {
  const fake = createFakeHomeApp({ as: 'owner', household: 'ready' });
  if (many) addFakeManyRoutines(fake.rules, 'away');
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state =
    minor !== undefined && opened.phase === 'open' ? { ...opened, api: { ...opened.api, minor } } : opened;
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.connection.session());
  return {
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
}

/** The Routines place's two parts, as the Home page draws them. */
function Page({ here, push }: { here: HomeBoxHere; push: () => void }): ReactNode {
  const rules = useHomeRulesHere();
  const minor = here.state.phase === 'open' ? here.state.api.minor : null;
  if (!rules) return null;
  return (
    <>
      <AutomationsTab rules={rules} o={{ locale: 'en' }} navigation={{ push } as never} homeBox={here.box} />
      <RoutinesTab
        rules={rules}
        base={{
          here: { app: here.app, connection: here.connection, minor },
          phase: here.state.phase,
          reconnect: () => {},
          o: { locale: 'en' },
          rooms: new Map([['living-room', 'Living room']]),
          pauseShown: false,
          go: () => {},
        }}
      />
    </>
  );
}

async function draw(here: HomeBoxHere) {
  const push = vi.fn();
  const page = (
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        <Page here={here} push={push} />
      </BurrowProvider>
    </HomeBoxHereProvider>
  );
  const screen = await renderOnPhone(page, { inner: createFixtureFetch() });
  for (let i = 0; i < 4; i++) await screen.settle();
  const headings = () =>
    screen
      .all('Pressable')
      .filter((n) => / \d+ (on|off)$/.test(String(n.props.accessibilityLabel)) && n.props.accessibilityState);
  const heading = (room: string) =>
    headings().find((n) => String(n.props.accessibilityLabel).startsWith(`${room}, `));
  const open = () =>
    headings()
      .filter((n) => n.props.accessibilityState.expanded)
      .map((n) => String(n.props.accessibilityLabel).split(',')[0]);
  const press = async (room: string) => {
    await act(async () => {
      heading(room)?.props.onPress?.({});
    });
    await screen.settle();
  };
  const routines = () =>
    screen
      .all('Pressable')
      .filter((n) => n.props.accessibilityRole === 'link')
      .map((n) => String(n.props.accessibilityLabel));
  return { screen, headings, heading, open, press, routines, push };
}

describe('Routines on the phone', () => {
  it('folds a whole house’s routines by room, and opens the rooms a search matches', async () => {
    const page = await draw(hereFor({ many: true }));
    expect(page.headings().length).toBeGreaterThan(8);
    expect(page.open()).toEqual([]);
    expect(page.routines()).toEqual([]);
    expect(String(page.heading('Garden')?.props.accessibilityLabel)).toMatch(/\d+ routines · \d+ on/);

    await page.press('Garden');
    expect(page.open()).toEqual(['Garden']);
    expect(page.routines().every((name) => name.startsWith('Garden'))).toBe(true);
    const unread = homeRoutineWords('en', 13).ha.unknown;
    expect(page.screen.texts().filter((t) => t === unread)).toHaveLength(1);

    const find = page.screen.all('TextInput')[0];
    await act(async () => {
      find?.props.onChangeText('study heating');
    });
    expect(page.open()).toEqual(['Study']);
    await act(async () => {
      find?.props.onChangeText('');
    });
    expect(page.open()).toEqual(['Garden']);
    await page.screen.unmount();
  });

  it('keeps a few open, then gives the goals and plans without a second list or a way to Automations', async () => {
    const page = await draw(hereFor());
    expect(page.open()).toHaveLength(page.headings().length);
    expect(page.routines().filter((name) => name === 'Good night')).toHaveLength(1);
    const texts = page.screen.texts();
    for (const title of [H.routines.preferences, H.routines.goals, H.routines.plans])
      expect(texts).toContain(title);
    expect(texts.filter((t) => t === 'Good night')).toHaveLength(1);
    const labels = page.screen.buttons().map((b) => b.label);
    expect(labels).toContain(homeRoutineWords('en', 13).newRule);
    expect(labels).not.toContain(homeRoutineWords('en', 13).tab.label);
    await page.press('Kitchen');
    expect(page.routines()).not.toContain('Dinner at half past six');
    await page.screen.unmount();
  });

  it('shows the owner a private draft and opens the saved routine only after confirmation', async () => {
    const here = hereFor();
    const page = await draw(here);
    const w = homeAdviceWords('en').suggestions;
    const press = async (label: string) => {
      const button = page.screen.buttons().find((b) => b.label.startsWith(label) && !b.disabled);
      if (!button) throw new Error(`Missing button ${label}`);
      await button.press();
      await page.screen.settle();
    };
    try {
      await press(w.title);
      await press(w.enable);
      expect(page.screen.texts().some((t) => t.includes(w.replay))).toBe(true);
      await press(w.review);
      expect(page.screen.texts()).toContain(w.confirm);
      expect(page.push).not.toHaveBeenCalled();
      await press(w.save);
      expect(page.screen.texts()).toContain(w.saved);
      await press(w.open);
      expect(page.push).toHaveBeenCalledWith(
        'HomeRule',
        expect.objectContaining({ homeBox: here.box, rule: expect.stringMatching(/^hr_/) }),
      );
    } finally {
      await page.screen.unmount();
    }
  });

  it('keeps the open list and the words of a Home box below 2.13', async () => {
    const page = await draw(hereFor({ many: true, minor: 12 }));
    const w = homeRoutineWords('en', 12);
    expect(page.headings()).toHaveLength(0);
    expect(page.screen.texts()).not.toContain(homeAdviceWords('en').suggestions.title);
    expect(page.routines()).toHaveLength(156);
    expect(page.screen.texts().filter((t) => t === w.ha.unknown).length).toBeGreaterThan(3);
    expect(page.screen.buttons().map((b) => b.label)).toContain(w.newRule);
    await page.screen.unmount();
  });
});
