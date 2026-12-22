/**
 * What a dashboard on the phone says needs someone, over the made-up Home box: nothing while all is well, the pause and
 * who waits to join with the way to deal with them, broken devices that can be hidden until there are more, and from
 * when the page is while the phone can't reach the home.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import {
  dashNoticeWords,
  type EverydayAway,
  type HomeConnectionState,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  type FakeHomeHealthOption,
  type FakeHomePerson,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../../homeBoxApp/here';
import { memoryStore } from '../../../lib/kv';
import { renderOnPhone } from '../../../test/render';
import { homeKeptUnread } from '../homeKept';
import { DashboardNotice } from './DashboardNotice';
import { HomeBoxStart } from './DashboardScreen';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('../../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const N = dashNoticeWords('en');
const W = homeBoxWords('en');

beforeEach(homeKeptUnread);

function hereFor(
  health: FakeHomeHealthOption,
  as: FakeHomePerson = 'owner',
  lost?: { state: HomeConnectionState; away: EverydayAway },
) {
  const fake = createFakeHomeApp({ as, health, dashboards: 'family' });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state = lost?.state ?? opened;
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  const retry = vi.fn();
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: { ...fake.connection, retry },
    state,
    version: opened.phase === 'open' ? opened.api : null,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: lost ? null : as,
    ...(lost && { away: lost.away }),
    powers: homePowers(as),
    forget: () => {},
  };
  return { here, retry };
}

async function draw(here: HomeBoxHere, page: ReactNode) {
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {page}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  const until = async (check: () => boolean, ms = 4000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check(), screen.texts().join(' | ')).toBe(true);
  };
  const row = (id: string) =>
    [...screen.all('Pressable'), ...screen.all('View')].find((n) => n.props.testID === `dash-notice-${id}`);
  const press = (id: string) => act(async () => row(id)?.props.onPress?.({}));
  return { screen, until, row, press };
}

async function drawStart(here: HomeBoxHere) {
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
  };
  const drawn = await draw(
    here,
    <HomeBoxStart
      navigation={navigation as unknown as ComponentProps<typeof HomeBoxStart>['navigation']}
      page={undefined}
      tab={undefined}
      fallback={null}
    />,
  );
  return { ...drawn, navigation };
}

describe('what a dashboard on the phone says needs someone', () => {
  it('says nothing while all is well', async () => {
    const { screen, until, row } = await drawStart(hereFor('fine').here);
    await until(() => screen.all('View').some((n) => n.props.testID === 'dash-room-kitchen'));
    for (const id of ['stale', 'paused', 'joins', 'devices', 'batteries']) expect(row(id)).toBeUndefined();
    await screen.unmount();
  });

  it('says control is paused, with Settings for the owner and only the words for others', async () => {
    const owner = await drawStart(hereFor('paused').here);
    await owner.until(() => owner.row('paused') !== undefined);
    expect(String(owner.row('paused')?.props.accessibilityLabel)).toContain(W.control.pausedTitle);
    await owner.press('paused');
    expect(owner.navigation.push).toHaveBeenLastCalledWith(
      'HomeBoxSettings',
      expect.objectContaining({ section: 'control' }),
    );
    await owner.screen.unmount();
    const member = await drawStart(hereFor('paused', 'member').here);
    await member.until(() => member.row('paused') !== undefined);
    expect(member.row('paused')?.props.onPress).toBeUndefined();
    await member.screen.unmount();
  });

  it('leads to People for who waits, and to Rooms for what is broken; a member isn’t told who waits', async () => {
    const health = { devices: { notResponding: 5, batteryLow: 1 }, joinsWaiting: 1 };
    const owner = await drawStart(hereFor(health).here);
    await owner.until(() => owner.row('joins') !== undefined && owner.row('devices') !== undefined);
    await owner.press('joins');
    expect(owner.navigation.push).toHaveBeenLastCalledWith('HomeBoxPeople', expect.anything());
    await owner.press('devices');
    expect(owner.navigation.push).toHaveBeenLastCalledWith(
      'HomeBox',
      expect.objectContaining({ tab: 'rooms' }),
    );
    await owner.screen.unmount();
    const member = await drawStart(hereFor(health, 'member').here);
    await member.until(() => member.row('devices') !== undefined);
    expect(member.row('joins')).toBeUndefined();
    await member.screen.unmount();
  });

  it('says from when the page is while the home can’t be reached, and tries again on a tap', async () => {
    const at = '2026-12-22T13:20:00.000Z';
    const state: HomeConnectionState = { phase: 'closed', why: 'unreachable', since: at, retryAt: null };
    const away: EverydayAway = { open: false, role: 'owner', failed: true, endedAt: at, failedAt: at };
    const { here, retry } = hereFor('fine', 'owner', { state, away });
    const read = { isError: false, dataUpdatedAt: 1, refetch: vi.fn() } as never;
    const overview = { data: undefined, dataUpdatedAt: 0, isError: false } as never;
    const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-22T14:00:00Z') };
    const page = (h: HomeBoxHere) => (
      <DashboardNotice here={h} overview={overview} read={read} o={o} open={() => {}} />
    );
    const drawn = await draw(here, page(here));
    await drawn.until(() => drawn.row('stale') !== undefined);
    const said = String(drawn.row('stale')?.props.accessibilityLabel);
    expect(said).toContain(here.name);
    expect(said).toContain('14:20');
    await drawn.press('stale');
    expect(retry).toHaveBeenCalledOnce();
    await drawn.screen.unmount();
    // The first connection of an opening app isn't a lost one.
    const first: HomeBoxHere = {
      ...here,
      state: { phase: 'connecting' },
      away: { ...away, failed: false, endedAt: null },
    };
    const starting = await draw(first, page(first));
    expect(starting.row('stale')).toBeUndefined();
    await starting.screen.unmount();
  });
});

describe('hiding what stays broken', () => {
  it('hides a row on this phone until there are more, and never the pause', async () => {
    const { here } = hereFor('fine');
    const store = memoryStore();
    const at = (notResponding: number) =>
      ({
        data: {
          health: { ok: 9, notResponding, batteryLow: 0, unknown: 0 },
          pause: { paused: true, since: null, by: null },
        },
        dataUpdatedAt: Date.now(),
        isError: false,
      }) as never;
    const read = { isError: false, dataUpdatedAt: Date.now(), refetch: vi.fn() } as never;
    const page = (n: number) => (
      <DashboardNotice
        here={here}
        overview={at(n)}
        read={read}
        o={{ locale: 'en' }}
        open={() => {}}
        store={store}
      />
    );
    const drawn = await draw(here, page(5));
    await drawn.until(() => drawn.row('devices') !== undefined);
    expect(drawn.row('hide-paused')).toBeUndefined();
    expect(String(drawn.row('hide-devices')?.props.accessibilityLabel)).toContain(N.devices(5));
    await drawn.press('hide-devices');
    expect(drawn.row('devices')).toBeUndefined();
    expect(drawn.row('paused')).toBeDefined();
    await drawn.screen.unmount();

    // The app starts again: only the number was kept, and it holds until it goes up.
    homeKeptUnread();
    const again = await draw(here, page(5));
    await again.until(() => again.row('paused') !== undefined);
    expect(again.row('devices')).toBeUndefined();
    await again.screen.unmount();
    const more = await draw(here, page(6));
    await more.until(() => more.row('devices') !== undefined);
    await more.screen.unmount();
  });
});
