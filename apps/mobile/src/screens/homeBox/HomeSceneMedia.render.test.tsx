/**
 * A scene's player and screen steps on the phone (Home API 2.40), drawn over the made-up Home box with its rehearsed
 * media scenes (`seedMediaScenes`): Film night's steps ask the owner first (the attic screen is Ask me), and no grant
 * covers them yet. Each phone entry point asks with a real sheet before it sends a yes, sends the digest shown only
 * after Yes, cancels with nothing sent, shows steps again that changed while asking, drops the question when the
 * session changes, and says how each step went. An older Home box asks nothing. The scene editor keeps the steps in
 * order, offers moving and removing them, and says after saving that they wait for approval, with the review for owners.
 * Dutch comes from the shared catalogue.
 */

import type { QueryClient } from '@tanstack/react-query';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeSceneRow,
  homeBoxWords,
  homeEditorChoices,
  homeMediaSceneWords,
  homeRuleEditorWords,
  homeRuleNames,
  homeSceneMediaFormOf,
} from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  type HomeAppApi,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeQuickWords,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import { homeAppQueryKey, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider } from '../../theme/theme';
import { HomeSceneEditScreen } from './HomeRuleEditor';
import { SceneMediaCard } from './HomeSceneMediaEditor';
import { HomeFavourites } from './QuickAccess';
import { HomeScenesCard } from './rules';

vi.mock('react-native', async (original) => ({
  ...(await original<typeof import('react-native')>()),
  // The stand-in has no native views: a drawn element's mock is its own handle.
  findNodeHandle: (node: unknown) => node,
}));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../managed/openSignInPage', () => ({ openSignInPage: vi.fn(async () => {}) }));
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return {
    BackBar: ({ label }: { label: string }) => createElement(T, null, label),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('./HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

afterEach(() => vi.restoreAllMocks());

const S = homeMediaSceneWords('en');
const NS = homeMediaSceneWords('nl');
const E = homeRuleEditorWords('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };
const OTHER_DIGEST = '0123456789abcdef0123456789abcdef';
const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Input = Record<string, unknown>;

/** The made-up Home box with its media scenes, as its pages see it; every call asked is kept. */
function homeFor(as: FakeHomePerson = 'owner', minor?: number) {
  const fake = createFakeHomeApp({
    as,
    via: HOME_WHOMBAT,
    seedMediaScenes: true,
    ...(minor !== undefined ? { minor } : {}),
  });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.session);
  const asked: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    ...base,
    call: ((call, input) => {
      asked.push({ call, input: input as Input });
      return base.call(call, input);
    }) as HomeAppApi['call'],
  };
  const hereAs = (s: typeof state): HomeBoxHere => ({
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state: s,
    view: homeConnectionView(s, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: as,
    powers: homePowers(as),
    forget: () => {},
  });
  const sent = (call: string) => asked.filter((a) => a.call === call).map((a) => a.input);
  const scenes = async () => (await base.call('scenes', { limit: 100 })).scenes as HomeSceneRow[];
  const film = async () => {
    const row = (await scenes()).find((s) => s.name === 'Film night');
    if (!row) throw new Error('no Film night');
    return row;
  };
  return { fake, state, here: hereAs(state), hereAs, app, sent, scenes, film };
}

function inWhombat(here: HomeBoxHere, page: ReactNode, qc: QueryClient, theme: 'light' | 'dark' = 'light') {
  return (
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <QueryClientProvider client={qc}>
        <HomeBoxHereProvider value={here}>
          <BurrowProvider
            slug={FIXTURE_BURROW}
            mode="fixtures"
            clock={() => new Date()}
            renderState={() => null}
          >
            {page}
          </BurrowProvider>
        </HomeBoxHereProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

async function draw(
  here: HomeBoxHere,
  page: ReactNode,
  o: { qc?: QueryClient; theme?: 'light' | 'dark'; locale?: string } = {},
) {
  const qc = o.qc ?? makeHomeBoxQueryClient();
  const screen = await renderOnPhone(inWhombat(here, page, qc, o.theme), {
    inner: createFixtureFetch(),
    nodeMock: (element) => ({ testID: element.props.testID }),
    ...(o.locale ? { locale: o.locale } : {}),
  });
  await screen.settle();
  return { screen, qc };
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'ScrollView', 'Pressable', 'Text'].flatMap((type) =>
    screen.all(type).map((n) => String(n.props.testID ?? '')),
  );
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const idsStarting = (screen: Drawn, prefix: string) => ids(screen).filter((id) => id.startsWith(prefix));
const button = (screen: Drawn, label: string) => screen.buttons().find((b) => b.label === label);
const buttonStarting = (screen: Drawn, start: string) =>
  screen.buttons().find((b) => b.label.startsWith(start));
async function tap(screen: Drawn, label: string) {
  const b = button(screen, label);
  if (!b || b.disabled)
    throw new Error(
      `no ${label}: ${screen
        .buttons()
        .map((x) => x.label)
        .join(' | ')}`,
    );
  await b.press();
  await screen.settle();
}

/** The whole home's scene card, Film night's button among its buttons. */
async function drawScenes(
  home: ReturnType<typeof homeFor>,
  o: { theme?: 'light' | 'dark'; locale?: string; qc?: QueryClient } = {},
) {
  const rows = (await home.scenes()).filter((s) => s.room === null);
  const card = (
    <HomeScenesCard
      app={home.app}
      scenes={rows}
      rows={new Map(rows.map((r) => [r.scene, r]))}
      sub=""
      paused={false}
      names={homeRuleNames([], [])}
      o={{ locale: o.locale ?? 'en' }}
      edit={null}
    />
  );
  const drawn = await draw(home.here, card, o);
  return { ...drawn, card };
}

describe('pressing a scene with player steps on the phone (Home API 2.40)', () => {
  it('says the button uses players and asks first, and Cancel sends nothing', async () => {
    const home = homeFor('owner');
    const { screen } = await drawScenes(home, { theme: 'dark' });
    const film = buttonStarting(screen, 'Film night');
    expect(film?.label).toContain(S.button.media);
    expect(film?.label).toContain(S.button.asks);
    expect(film?.label).toContain(S.button.waits);
    await film?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    // The attic screen is Ask me: its step is marked in words, not by colour alone.
    expect(hasId(screen, 'home-scene-ask-step-1-asks')).toBe(true);
    expect(hasId(screen, 'home-scene-ask-step-0')).toBe(true);
    expect(screen.texts()).toContain(S.button.asks);
    expect(screen.buttons().map((b) => b.label)).toEqual(
      expect.arrayContaining([S.ask.yes, S.ask.without, S.ask.cancel]),
    );
    await tap(screen, S.ask.cancel);
    expect(hasId(screen, 'home-scene-ask')).toBe(false);
    expect(home.sent('scenes.apply')).toHaveLength(0);
    await screen.unmount();
  });

  it('starts a screen reader on Cancel', async () => {
    vi.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    const focus = vi.fn();
    Object.assign(AccessibilityInfo, { setAccessibilityFocus: focus });
    const home = homeFor('owner');
    const { screen } = await drawScenes(home);
    await buttonStarting(screen, 'Film night')?.press();
    await until(screen, () => focus.mock.calls.length > 0);
    expect(focus).toHaveBeenCalledWith({ testID: 'home-scene-ask-cancel' });
    await screen.unmount();
  });

  it('sends the digest shown only after Yes, and lists how each step went', async () => {
    const home = homeFor('owner');
    const digest = (await home.film()).media?.digest;
    const { screen } = await drawScenes(home);
    await buttonStarting(screen, 'Film night')?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    await tap(screen, S.ask.yes);
    await until(
      screen,
      () => home.sent('scenes.apply').length === 1 && idsStarting(screen, 'home-scene-step-').length > 0,
    );
    expect(home.sent('scenes.apply')[0]?.confirm).toBe(digest);
    // No grant covers Film night's steps yet: each says it wasn't done, in words.
    expect(idsStarting(screen, 'home-scene-step-')).toEqual([
      'home-scene-step-0-not_done',
      'home-scene-step-1-not_done',
      'home-scene-step-2-not_done',
    ]);
    expect(screen.texts().some((t) => t.includes('Film night') && t.includes(S.line.waits))).toBe(true);
    await screen.unmount();
  });

  it('presses without the steps that ask, with no yes', async () => {
    const home = homeFor('owner');
    const { screen } = await drawScenes(home);
    await buttonStarting(screen, 'Film night')?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    await tap(screen, S.ask.without);
    await until(screen, () => home.sent('scenes.apply').length === 1);
    expect(home.sent('scenes.apply')[0]).not.toHaveProperty('confirm');
    expect(hasId(screen, 'home-scene-ask')).toBe(false);
    await screen.unmount();
  });

  it('shows steps that changed while asking again before a yes counts', async () => {
    const home = homeFor('owner');
    const film = await home.film();
    const { screen, qc } = await drawScenes(home);
    await buttonStarting(screen, 'Film night')?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    // The scenes were read again meanwhile, and Film night's steps are other steps now.
    await act(async () => {
      qc.setQueryData(homeAppQueryKey('scenes', { room: '*' }), [
        { ...film, media: { ...film.media, digest: OTHER_DIGEST } },
      ]);
    });
    await tap(screen, S.ask.yes);
    expect(hasId(screen, 'home-scene-ask-changed')).toBe(true);
    expect(screen.texts()).toContain(S.ask.changed);
    expect(home.sent('scenes.apply')).toHaveLength(0);
    await tap(screen, S.ask.yes);
    await until(screen, () => home.sent('scenes.apply').length === 1);
    expect(home.sent('scenes.apply')[0]?.confirm).toBe(OTHER_DIGEST);
    await screen.unmount();
  });

  it('drops the question when the role in the session changes', async () => {
    const home = homeFor('owner');
    const { screen, qc, card } = await drawScenes(home);
    await buttonStarting(screen, 'Film night')?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    const open = home.state;
    if (open.phase !== 'open') throw new Error('closed');
    const admin = { ...open, you: { ...open.you, role: 'admin' } } as typeof open;
    await screen.rerender(inWhombat(home.hereAs(admin), card, qc));
    await screen.settle();
    expect(hasId(screen, 'home-scene-ask')).toBe(false);
    expect(home.sent('scenes.apply')).toHaveLength(0);
    await screen.unmount();
  });

  it('asks nothing of an older Home box, which never hears of the steps', async () => {
    const home = homeFor('owner', 39);
    const { screen } = await drawScenes(home);
    const film = button(screen, 'Film night');
    expect(film).toBeDefined();
    await film?.press();
    await until(screen, () => home.sent('scenes.apply').length === 1);
    expect(hasId(screen, 'home-scene-ask')).toBe(false);
    expect(home.sent('scenes.apply')[0]).not.toHaveProperty('confirm');
    await screen.unmount();
  });

  it('asks in Dutch from the shared words', async () => {
    const home = homeFor('owner');
    const { screen } = await drawScenes(home, { locale: 'nl' });
    const film = buttonStarting(screen, 'Film night');
    expect(film?.label).toContain(NS.button.asks);
    await film?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    expect(screen.buttons().map((b) => b.label)).toEqual(
      expect.arrayContaining([NS.ask.yes, NS.ask.without, NS.ask.cancel]),
    );
    expect(screen.texts()).toContain(fill(NS.ask.title, { scene: 'Film night' }));
    await screen.unmount();
  });

  it('shows an unconfirmed favourite in Dutch and includes the warning in its spoken label', async () => {
    const home = homeFor('owner');
    await home.app.call('favourites.set', { items: [{ kind: 'value', value: 'kitchen-ceiling.on' }] });
    const real = home.app.call.bind(home.app);
    let sends = 0;
    home.app.call = (async (name: string, input: Input) => {
      if (name !== 'control') return real(name as never, input as never);
      sends++;
      throw new HomeBoxV2Error({
        code: 'not_confirmed',
        value: 'kitchen-ceiling.on',
        request: String(input.request),
        sentAt: new Date().toISOString(),
      });
    }) as HomeAppApi['call'];
    const { screen } = await draw(
      home.here,
      <HomeFavourites open={() => {}} paused={false} roomNames={new Map()} o={{ locale: 'nl' }} />,
      { locale: 'nl' },
    );
    const tile = () => screen.buttons().find((b) => b.label.includes('Ceiling'));
    await until(screen, () => !!tile());
    await tile()?.press();
    const warning = homeBoxWords('nl').control.notConfirmed;
    await until(screen, () => screen.texts().includes(warning));
    expect(tile()?.label).toContain(warning);
    expect(sends).toBe(1);
    await screen.unmount();
  });

  it('asks from a favourite, and the tile says which players didn’t go until the next tap', async () => {
    const home = homeFor('owner');
    const film = await home.film();
    await home.app.call('favourites.set', { items: [{ kind: 'scene', scene: film.scene }] });
    const { screen } = await draw(
      home.here,
      <HomeFavourites open={() => {}} paused={false} roomNames={new Map()} o={{ locale: 'en' }} />,
    );
    await until(screen, () => !!buttonStarting(screen, 'Apply Film night'));
    await until(
      screen,
      () => buttonStarting(screen, 'Apply Film night')?.label.includes(S.button.asks) === true,
    );
    await buttonStarting(screen, 'Apply Film night')?.press();
    await until(screen, () => hasId(screen, 'home-scene-ask'));
    await tap(screen, S.ask.yes);
    await until(screen, () => hasId(screen, 'home-favourite-scene-note'));
    expect(home.sent('scenes.apply')[0]?.confirm).toBe(film.media?.digest);
    expect(idsStarting(screen, 'home-scene-step-')).toHaveLength(3);
    // A favourite whose steps didn't all go never says it was applied.
    expect(screen.texts()).not.toContain(homeQuickWords('en').favourites.applied);
    await screen.unmount();
  });
});

describe('a scene’s player steps in the phone’s editor (Home API 2.40)', () => {
  function navigationStub() {
    return {
      canGoBack: () => true,
      goBack: vi.fn(),
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
      setParams: vi.fn(),
    };
  }
  async function drawEditor(home: ReturnType<typeof homeFor>, scene: string, room: string | null = null) {
    const navigation = navigationStub();
    const { screen } = await draw(
      home.here,
      <HomeSceneEditScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeSceneEditScreen>['navigation']}
        route={{ key: 'scene', name: 'HomeSceneEdit', params: { scene, room } }}
      />,
    );
    return { screen, navigation };
  }

  it('keeps the steps in order, moves and removes them, and drafts what is left', async () => {
    const home = homeFor('owner');
    const film = await home.film();
    const { screen } = await drawEditor(home, film.scene);
    await until(screen, () => hasId(screen, 'home-scene-media-step-2'));
    expect(button(screen, fill(S.editor.moveUp, { n: '1' }))?.disabled).toBe(true);
    expect(button(screen, fill(S.editor.moveDown, { n: '3' }))?.disabled).toBe(true);
    expect(button(screen, fill(S.editor.add, {}))).toBeDefined();
    await tap(screen, fill(S.editor.remove, { n: '3' }));
    await until(screen, () => !hasId(screen, 'home-scene-media-step-2'));
    await until(screen, () =>
      home.sent('scenes.draft').some((d) => (d.media as unknown[] | undefined)?.length === 2),
    );
    const last = home.sent('scenes.draft').at(-1);
    expect(((last?.media ?? []) as { player: string }[]).map((s) => s.player)).toEqual([
      film.media?.steps[0]?.player,
      film.media?.steps[1]?.player,
    ]);
    await screen.unmount();
  });

  it('says the steps wait for approval, offers owners the review, and stays after saving', async () => {
    const home = homeFor('owner');
    const film = await home.film();
    const { screen, navigation } = await drawEditor(home, film.scene);
    await until(screen, () => hasId(screen, 'home-scene-media-notes'));
    expect(screen.texts()).toContain(S.saved.waits);
    await until(screen, () => idsStarting(screen, 'home-media-review-').length > 0);
    const save = () => button(screen, E.save.save);
    await until(screen, () => save()?.disabled === false);
    await save()?.press();
    await until(screen, () => hasId(screen, 'home-scene-saved'));
    expect(navigation.goBack).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('offers no player steps to an older Home box', async () => {
    const home = homeFor('owner', 39);
    const kitchen = (await home.scenes()).find((s) => s.room !== null);
    if (!kitchen) throw new Error('no room scene');
    const { screen } = await drawEditor(home, kitchen.scene, kitchen.room);
    await until(screen, () => button(screen, E.save.save) !== undefined);
    expect(hasId(screen, 'home-scene-media')).toBe(false);
    await screen.unmount();
  });

  it('lets a member read the steps without moving or removing them', async () => {
    const home = homeFor('member');
    const film = await home.film();
    const { screen } = await draw(
      home.here,
      <SceneMediaCard
        steps={homeSceneMediaFormOf(film.media)}
        onChange={() => {}}
        sceneRoom={null}
        roomName={null}
        choices={homeEditorChoices([], [], [], [])}
        access={{ view: 'shown', edit: false }}
        problems={[]}
        locale="en"
      />,
    );
    expect(hasId(screen, 'home-scene-media-step-2')).toBe(true);
    expect(button(screen, fill(S.editor.remove, { n: '1' }))).toBeUndefined();
    expect(button(screen, S.editor.add)).toBeUndefined();
    expect(screen.texts()).toContain(S.editor.member);
    await screen.unmount();
  });
});
