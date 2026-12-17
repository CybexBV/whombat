/**
 * A daily dashboard while the home moves from Home Assistant (Home API 2.22), on the phone in the light and the dark
 * theme: for the owner, a light Home reaches only through Home Assistant has its own card with how it goes, its last
 * reading, On and Off as two buttons, and each tap goes once through `migration.control`, saying when Home Assistant
 * turned it down; it is never part of All lights. Anyone else, and a Home box before 2.22, keep the card as it was. A
 * copied dashboard with cards left out offers the question about its layout.
 */

import {
  type DashboardView,
  dashAllLights,
  dashPage,
  dashSections,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDashboardWords,
  homeMoveInWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_DASHBOARD_IDS,
  FAKE_TWO_CHANNEL_DASHBOARD,
  type FakeHomePerson,
} from '@whombat/client/home-box-app/fake';
import type { HomeMoveInTaps } from '@whombat/client/home-box-app/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../../homeBoxApp/here';
import { mobileTranslator } from '../../../i18n';
import { memoryStore, STORAGE_KEYS } from '../../../lib/kv';
import { renderOnPhone } from '../../../test/render';
import { ThemeProvider, useTheme } from '../../../theme/theme';
import { DashboardScreen } from './DashboardScreen';
import { type DashCtx, DashSections } from './sections';

const toast = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('../../../data/toast', () => ({ showToast: toast.show }));
vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('../../../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Pressable, View } = await import('react-native');
  return {
    BackBar: ({ label, onPress, right }: { label: string; onPress: () => void; right?: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: `‹ ${label}`, onPress }),
        right ?? null,
      ),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeDashboardWords('en');
const MW = homeMoveInWords('en');
const { t } = mobileTranslator('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };
const LAMP = 'bedroom-lamp.on';
const READING_LAMP = 'living-reading-lamp.on';
type Theme = 'light' | 'dark';
type Nav = ComponentProps<typeof DashboardScreen>['navigation'];

/** The made-up Home box, its home brought in from Home Assistant and Rooms and devices next (`rooms`). */
function hereFor(as: FakeHomePerson, minor?: number) {
  const fake = createFakeHomeApp({
    as,
    via: HOME_WHOMBAT,
    dashboards: 'family',
    migration: 'rooms',
    ...(minor !== undefined && { minor }),
  });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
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
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
  return { here, fake };
}

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

async function drawDashboard(theme: Theme, here: HomeBoxHere, id: string, pageKey: string | null = null) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <HomeBoxHereProvider value={here}>
        <BurrowProvider
          slug={FIXTURE_BURROW}
          mode="fixtures"
          clock={() => new Date()}
          renderState={() => null}
        >
          <DashboardScreen
            here={here}
            id={id}
            pageKey={pageKey}
            asStart={false}
            back={undefined}
            navigation={{ navigate: vi.fn(), goBack: vi.fn(), canGoBack: () => true } as unknown as Nav}
          />
        </BurrowProvider>
      </HomeBoxHereProvider>
    </ThemeProvider>,
    { inner: createFixtureFetch() },
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

async function until(screen: Drawn, check: () => boolean, ms = 5000) {
  for (let waited = 0; waited < ms && !check(); waited += 50) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const button = (screen: Drawn, id: string) => screen.all('Pressable').find((n) => n.props.testID === id);

/** The bedroom lamp as Home has it now, through `migration.status`. */
async function lampRow(here: HomeBoxHere) {
  const out = (await here.app.call('migration.status', { values: [LAMP] })) as {
    rows: {
      native: { values: string[] } | null;
      reading: { reading: { kind: string; on?: boolean } } | null;
    }[];
  };
  return out.rows.find((r) => r.native?.values.includes(LAMP)) ?? null;
}

describe.each<Theme>(['light', 'dark'])('A light through Home Assistant on a dashboard, %s', (theme) => {
  it('waits for the owner’s yes, then sends one tap through Home Assistant and shows what it read', async () => {
    toast.show.mockClear();
    const { here } = hereFor('owner');
    const screen = await drawDashboard(theme, here, FAKE_DASHBOARD_IDS.evening);
    try {
      // Off until the owner switches it on: shown with how it goes, its two buttons greyed.
      await until(screen, () => ids(screen).includes(`dash-move-via-${LAMP}`));
      expect(screen.texts()).toContain(MW.status.reasons.compatibility_off);
      expect(button(screen, `dash-move-on-${LAMP}`)?.props.disabled).toBe(true);
      expect(button(screen, `dash-move-off-${LAMP}`)?.props.disabled).toBe(true);
      // Home's own lamp keeps its card.
      expect(ids(screen).some((id) => id.endsWith(READING_LAMP))).toBe(false);
      expect(screen.texts()).toContain('Reading lamp');
    } finally {
      await screen.unmount();
    }

    await here.app.call('migration.compatibility', { enabled: true });
    const on = await drawDashboard(theme, here, FAKE_DASHBOARD_IDS.evening);
    try {
      await until(on, () => button(on, `dash-move-on-${LAMP}`)?.props.disabled === false);
      expect(on.texts()).toContain(MW.status.control.home_assistant);
      expect(button(on, `dash-move-on-${LAMP}`)?.props.accessibilityLabel).toBe(
        t('homeMoveIn.light.onLabel', { name: 'Bedside lamp' }),
      );
      expect((await lampRow(here))?.reading?.reading.on).toBe(false);
      await act(async () => button(on, `dash-move-on-${LAMP}`)?.props.onPress?.({}));
      await until(on, () => on.texts().some((x) => x.startsWith('On ·') || x.includes('· On ·')));
      expect((await lampRow(here))?.reading?.reading.on).toBe(true);
      expect(toast.show).not.toHaveBeenCalled();

      // Switched off meanwhile: the tap is turned down, and the page says why instead of trying another way.
      await here.app.call('migration.compatibility', { enabled: false });
      await act(async () => button(on, `dash-move-off-${LAMP}`)?.props.onPress?.({}));
      await until(on, () => toast.show.mock.calls.length > 0);
      expect(toast.show).toHaveBeenCalledWith(MW.tap.refused.compatibility_off);
      expect((await lampRow(here))?.reading?.reading.on).toBe(true);
    } finally {
      await on.unmount();
    }
  }, 20_000);
});

/** Copies Home Assistant's wall tablet dashboard, as Bring in does: its first page has the bedroom lamp under All lights. */
async function copyWall(here: HomeBoxHere): Promise<string> {
  const out = (await here.app.call('dashboards.bringIn', { dashboard: 'dashboard-wall', shared: true })) as {
    dashboard: { id: string };
  };
  return out.dashboard.id;
}

describe('A dashboard copied from Home Assistant', () => {
  it('leaves the lamp out of All lights, and offers help to make it more familiar', async () => {
    const { here } = hereFor('owner');
    await here.app.call('migration.compatibility', { enabled: true });
    const id = await copyWall(here);
    const screen = await drawDashboard('light', here, id);
    try {
      await until(screen, () => button(screen, `dash-move-on-${LAMP}`)?.props.disabled === false);
      expect(ids(screen)).toContain('dash-move-help');
      const all = screen.all('Pressable').find((n) => n.props.accessibilityLabel === W.room.all);
      if (!all) throw new Error('no All lights');
      await act(async () => all.props.onPress?.({}));
      await screen.settle();
      // Home's own lights went; nothing went through Home Assistant.
      const row = (await lampRow(here)) as { verification?: { control: string } } | null;
      expect(row?.verification?.control).toBe('not_tried');
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the light’s own card for an admin, and on a Home box before Home API 2.22', async () => {
    const admin = hereFor('admin');
    const copied = await copyWall(admin.here);
    const seen = await drawDashboard('light', admin.here, copied);
    try {
      await until(
        seen,
        () => seen.texts().includes('Kitchen island') || seen.texts().includes('Bedside lamp'),
      );
      expect(ids(seen).some((id) => id.startsWith('dash-move-via-') || id.startsWith('dash-move-on-'))).toBe(
        false,
      );
    } finally {
      await seen.unmount();
    }
    const older = hereFor('owner', 21);
    const screen = await drawDashboard('light', older.here, FAKE_DASHBOARD_IDS.evening);
    try {
      await until(screen, () => screen.texts().includes('Bedside lamp'));
      expect(ids(screen).some((id) => id.startsWith('dash-move-'))).toBe(false);
      expect(screen.texts()).not.toContain(MW.status.control.home_assistant);
    } finally {
      await screen.unmount();
    }
  });
});

describe('All lights while the home moves', () => {
  it('leaves a light reached through Home Assistant out of the group’s tap', async () => {
    const { here } = hereFor('owner');
    await here.app.call('migration.compatibility', { enabled: true });
    const row = await lampRow(here);
    if (!row) throw new Error('no bedroom lamp');
    const base = FAKE_TWO_CHANNEL_DASHBOARD;
    const hall = dashPage(base, 'hall');
    if (!hall) throw new Error('no hall page');
    // The hall's two lights as one section with All lights; the right one reached only through Home Assistant.
    const page = {
      ...hall,
      sections: [{ kind: 'lights' as const, lights: ['hall-dimmer.on', 'hall-dimmer.on-2'], all: true }],
    };
    const view: DashboardView = { ...base, dashboard: { ...base.dashboard, pages: [page] } };
    const right = { ...row, native: { device: 'hall-dimmer', values: ['hall-dimmer.on-2'] } };
    const taps = {
      rows: new Map([['hall-dimmer.on-2', right]]),
      route: vi.fn(),
      stale: vi.fn(),
    } as unknown as HomeMoveInTaps;
    const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
    const acted = vi.fn();
    const ctx: DashCtx = {
      view,
      o,
      w: W,
      app: null as never,
      api: null as never,
      act: acted,
      press: null,
      open: () => {},
      still: false,
      moveIn: true,
      taps,
    };
    const sections = dashSections({ view, page, homeLights: null, o });
    const screen = await renderOnPhone(<DashSections sections={sections} ctx={ctx} />);
    expect(ids(screen)).toContain('dash-move-via-hall-dimmer.on-2');
    const section = sections[0];
    if (section?.kind !== 'lights') throw new Error('no lights');
    expect(screen.texts()).toContain(dashAllLights(section.lights.slice(0, 1), o).sub);
    const all = screen.all('Pressable').find((n) => n.props.accessibilityLabel === W.room.all);
    if (!all) throw new Error('no All lights');
    await act(async () => all.props.onPress?.({}));
    expect(acted).toHaveBeenCalledTimes(1);
    const [, sent] = acted.mock.calls[0] as [
      string,
      { kind: string; targets: { target: { value: string } }[] },
    ];
    expect(sent.kind).toBe('controls');
    expect(sent.targets.map((x) => x.target.value)).toEqual(['hall-dimmer.on']);
    // The right one goes on its own card, once, by its own On.
    await act(async () => button(screen, 'dash-move-on-hall-dimmer.on-2')?.props.onPress?.({}));
    expect(acted).toHaveBeenLastCalledWith(
      'hall-dimmer.on-2',
      expect.objectContaining({ kind: 'control', value: true }),
    );
  });
});
