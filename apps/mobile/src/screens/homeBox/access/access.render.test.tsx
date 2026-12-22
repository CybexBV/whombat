/**
 * Gates, garage doors and locks on the phone, over the made-up Home box: a row says its state, an opening asks first and
 * only its yes sends, unknown never reads as closed, and the owner sets one up, tests it and gives rights.
 */
import {
  homeAccessWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_GARAGE,
  FAKE_GATE,
  fakeAccessSetup,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../../data/config';
import { HomeAccessSetupPart } from '../../../homeBoxApp/AccessSetupPart';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../../homeBoxApp/here';
import { renderOnPhone } from '../../../test/render';
import { AccessDevice } from './AccessDevice';
import { AccessRows } from './AccessRow';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({
    navigate: vi.fn(),
    goBack: () => {},
    canGoBack: () => true,
    isFocused: () => true,
    addListener: () => () => {},
  }),
}));
vi.mock('../../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
// The shared choice pills live with the move's parts, which draw marks and pick files a test doesn't load.
vi.mock('../../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const w = homeAccessWords('en');
const drawn: { unmount: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const s of drawn.splice(0)) await s.unmount();
});

async function draw(story: string, ui: (here: HomeBoxHere) => ReactNode, minor?: number) {
  const fake = createFakeHomeApp({
    as: 'owner',
    route: 'home_network',
    access: fakeAccessSetup(story),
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
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {ui(here)}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  drawn.push(screen);
  const text = () => screen.texts().join(' | ');
  const until = async (said: string) => {
    for (let waited = 0; waited < 4_000 && !text().includes(said); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    if (!text().includes(said)) throw new Error(`no “${said}” in: ${text()}`);
  };
  const button = (label: string) =>
    screen.all('Pressable').find((n) => String(n.props.accessibilityLabel ?? '').startsWith(label));
  const press = async (label: string, how: 'onPress' | 'onLongPress' = 'onPress') => {
    const b = button(label);
    if (!b || b.props.disabled) throw new Error(`no button “${label}”`);
    await act(async () => {
      b.props[how]?.({});
    });
    await screen.settle();
  };
  const acts = () => call.mock.calls.filter(([c]) => c === 'access.act').map(([, input]) => input);
  return { screen, text, until, press, button, acts, fake };
}
const rows = () => <AccessRows devices={null} onOpen={() => {}} />;

describe('a row', () => {
  it('asks before it opens, and says Opening only when Home does', async () => {
    const d = await draw('closed', rows);
    await d.until(w.states.closed);
    await d.press('Open Driveway gate');
    await d.until(w.confirm.opens);
    expect(d.acts()).toHaveLength(1);
    expect(d.text()).not.toContain(w.states.opening);
    // The sheet's own button is the last of that name.
    const yes = d.screen
      .all('Pressable')
      .filter((n) => String(n.props.accessibilityLabel ?? '').startsWith('Open Driveway gate'))
      .at(-1);
    await act(async () => yes?.props.onPress?.({}));
    await d.until(w.states.opening);
    expect(d.acts()).toHaveLength(2);
  });

  it('opens by holding where the owner chose that, and asks after a short tap', async () => {
    const d = await draw('closed hold', rows);
    await d.until(w.act.holdOpen);
    await d.press('Open Driveway gate');
    await d.until(w.confirm.opens);
    expect(d.acts()).toHaveLength(0);
    await d.press('Open Driveway gate', 'onLongPress');
    await d.until(w.states.opening);
    expect(d.acts()).toHaveLength(1);
  });

  it('says unknown, never closed, without anything that tells', async () => {
    const d = await draw('noContact', () => <AccessRows devices={[FAKE_GATE]} onOpen={() => {}} />);
    await d.until(w.states.unknown);
    expect(d.text()).not.toContain(w.states.closed);
  });

  it('closes with one tap', async () => {
    const d = await draw('openLong', () => <AccessRows devices={[FAKE_GARAGE]} onOpen={() => {}} />);
    await d.until(w.states.open);
    await d.press('Close Garage door');
    await d.until(w.states.closing);
    expect(d.acts()).toMatchObject([{ action: 'close', seen: 'open' }]);
  });
});

it('has no close for one button that nothing proves open', async () => {
  const { until, button } = await draw('bare', rows);
  await until('Driveway gate');
  expect(button(`${w.act.press} Driveway gate`)).toBeTruthy();
  expect(button(`${w.act.close} Driveway gate`)).toBeUndefined();
  expect(button(`${w.act.close} Garage door`)).toBeTruthy();
});

it('shows its state, what happened and the owner’s own buttons on its page', async () => {
  const d = await draw('closed', () => <AccessDevice device={FAKE_GATE} onGone={() => {}} />);
  await d.until('Opened by Teo');
  for (const label of [w.setup.edit, w.setup.test, w.setup.rights, w.setup.remove])
    expect(d.button(label)).toBeDefined();
});

describe('Settings', () => {
  it('says plainly that this version of Home doesn’t move them yet', async () => {
    const d = await draw('rehearsal', (here) => <HomeAccessSetupPart here={here} />);
    await d.until(w.setup.notDriven.all);
  });

  it('says what a new one still misses', async () => {
    const d = await draw('none', (here) => <HomeAccessSetupPart here={here} />);
    await d.until(w.setup.none);
    await d.press(w.setup.add);
    await d.press(w.setup.saveAndTest);
    await d.until(w.setup.choose.kind);
    expect(d.text()).toContain(w.setup.choose.name);
  });

  it('says what a gate can’t do without a sensor and a contact at its open end', async () => {
    const { until, press, text } = await draw('bare', (here) => <HomeAccessSetupPart here={here} />);
    await until('Driveway gate');
    await press(w.setup.edit);
    await until(w.setup.noBeam);
    expect(text()).toContain(w.setup.noDirection);
    await press(w.setup.more);
    expect(text()).toContain(w.setup.automationsNeedBeam);
  });
  it('starts the guided test and leads through it', async () => {
    const d = await draw('untested', (here) => <HomeAccessSetupPart here={here} />);
    await d.until(w.setup.needs.test);
    await d.press(`${w.setup.test}, Driveway gate`);
    await d.press(w.testing.start);
    await d.until(w.testing.see.closedYes);
  });

  it('shows who may open it', async () => {
    const d = await draw('closed', (here) => <HomeAccessSetupPart here={here} />);
    await d.until(w.setup.ready);
    await d.press(`${w.setup.rights}, Driveway gate`);
    await d.until(w.rights.anywhere);
    expect(d.text()).toContain('Teo Lindqvist');
  });

  it('is not there on a Home box below 2.55', async () => {
    const d = await draw('closed', (here) => <HomeAccessSetupPart here={here} />, 54);
    expect(d.text()).not.toContain(w.setup.title);
  });
});
