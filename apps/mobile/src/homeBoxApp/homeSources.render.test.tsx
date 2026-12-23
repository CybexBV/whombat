/** Connecting things, Weather and routine triggers on the phone (Home API 2.60), over the made-up home. */

import { type HomeIfForm, homePriceValue } from '@whombat/client/home-box';
import {
  connectionsWords,
  eventsSetupWords,
  fillWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
  weatherWords,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, FAKE_CALENDARS } from '@whombat/client/home-box-app/fake';
import { useRulePrice, useRulePriceChoices } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../lib/kv';
import { PriceRows, RulePriceHere } from '../screens/homeBox/HomeRuleEditorPrice';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { Button } from '../ui/primitives';
import { HomeCameraAccessPart } from './CameraAccessPart';
import { HomeConnection, HomeConnectionsAttention } from './HomeConnection';
import { HomeConnectionGuide } from './HomeConnectionGuide';
import { HomeEventsSetup } from './HomeEventsSetup';
import { HomeWeatherPart } from './HomeWeatherPart';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';

const nav = vi.hoisted(() => ({ dispatch: vi.fn(), navigate: vi.fn() }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../managed/ui', () => ({
  ErrorLine: () => null,
  Card: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
const copied = vi.hoisted(() => [] as string[]);
vi.mock('../ui/clipboard', () => ({
  copyToClipboard: async (text: string) => {
    copied.push(text);
    return true;
  },
}));
vi.mock('./HomeEventsSetupFile', () => ({ chooseCalendarFile: async () => 'bad' }));
vi.mock('../screens/homeBox/HomeManageModals', () => ({ PlaceSettingsCard: () => null }));

const w = connectionsWords('en');
const e = eventsSetupWords('en');
const weather = weatherWords('en');
const KEY = 'made-up-key-for-examples';
type Options = Parameters<typeof createFakeHomeApp>[0];
type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
const drawn = new Set<Screen>();
afterEach(async () => {
  for (const screen of drawn) await screen.unmount();
  drawn.clear();
  copied.length = 0;
  vi.restoreAllMocks();
});

function home(options: Options = {}) {
  const fake = createFakeHomeApp({ route: 'home_network', as: 'owner', ...options });
  const app = homeAppApi(() => fake.session);
  const state = fake.connection.state();
  const entry = fake.entry();
  const name = homeBoxName(entry);
  const role = options.as ?? 'owner';
  const here = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role,
    powers: homePowers(role),
    forget: vi.fn(),
  } as HomeBoxHere;
  const calls = vi.spyOn(fake.session, 'call');
  const sent = (call: string) => calls.mock.calls.filter(([c]) => c === call).map(([, input]) => input);
  return { here, fake, sent };
}
async function draw(here: HomeBoxHere, page: ReactNode) {
  const store = memoryStore();
  const writes = vi.spyOn(store, 'set');
  const screen = await renderOnPhone(
    <ThemeProvider store={store}>
      <HomeBoxHereProvider value={here}>{page}</HomeBoxHereProvider>
    </ThemeProvider>,
  );
  drawn.add(screen);
  return { screen, writes };
}
async function until(_screen: Screen, check: () => boolean) {
  for (let tries = 0; tries < 80 && !check(); tries++) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 15));
    });
  }
  expect(check()).toBe(true);
}
const button = (screen: Screen, label: string) => screen.buttons().find((b) => b.label === label);
async function press(screen: Screen, label: string) {
  await until(screen, () => button(screen, label)?.disabled === false);
  await button(screen, label)?.press();
}
const field = (screen: Screen, label: string) =>
  screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
async function type(screen: Screen, label: string, value: string) {
  await until(screen, () => !!field(screen, label));
  await act(async () => field(screen, label)?.props.onChangeText(value));
}
const said = (screen: Screen) => screen.texts().join('\n');
/** A tick box or one of several options. */
async function choose(screen: Screen, label: string) {
  const find = () =>
    screen
      .all('Pressable')
      .find(
        (n) =>
          ['checkbox', 'radio'].includes(n.props.accessibilityRole) && n.props.accessibilityLabel === label,
      );
  await until(screen, () => !!find());
  await act(async () => find()?.props.onPress());
}
const next = { devices: vi.fn(), broker: vi.fn() };
const choices = { rooms: [{ id: 'hall', name: 'Hall' }], screens: [], brokers: [] };
const o = { locale: 'en' };

describe('connecting something', () => {
  it('signs in after the owner saw who answers, and keeps the key nowhere', async () => {
    const listening = vi.spyOn(AppState, 'addEventListener');
    const { here, sent } = home();
    const { screen, writes } = await draw(
      here,
      <HomeConnectionGuide
        here={here}
        family="unifi_protect"
        start={{ kind: 'add' }}
        choices={choices}
        next={next}
        o={o}
        close={vi.fn()}
      />,
    );
    await type(screen, w.where.address, '192.168.4.2');
    await press(screen, w.where.look);
    await until(screen, () => said(screen).includes('Camera console'));
    expect(sent('connections.setup').some((i) => (i as { action: string }).action === 'signIn')).toBe(false);
    await press(screen, w.identity.yes);
    await type(screen, w.login.apiKey, KEY);
    expect(field(screen, w.login.apiKey)?.props).toMatchObject({
      secureTextEntry: true,
      autoComplete: 'off',
      importantForAutofill: 'no',
      textContentType: 'none',
    });
    // Leaving the front empties it before the system takes its picture.
    await act(async () => {
      for (const [kind, run] of listening.mock.calls) if (kind === 'change') run('inactive');
    });
    expect(field(screen, w.login.apiKey)?.props.value).toBe('');
    expect(said(screen)).toContain(w.login.cleared);
    await type(screen, w.login.apiKey, KEY);
    await press(screen, w.login.send);
    await until(screen, () => said(screen).includes(w.choose.nobody));
    await choose(screen, 'Front door');
    await press(screen, w.check.review);
    await until(screen, () =>
      said(screen).includes(fillWords(w.check.network, { address: '192.168.4.2', port: '443' })),
    );
    await press(screen, w.save);
    await until(screen, () => screen.all('View').some((v) => v.props.testID === 'connection-done'));
    expect(said(screen)).toContain('Front door');
    expect(said(screen)).toContain(w.choose.nobody);
    expect(sent('connections.setup').filter((i) => JSON.stringify(i).includes(KEY))).toMatchObject([
      { action: 'signIn' },
    ]);
    expect(JSON.stringify(writes.mock.calls)).not.toContain(KEY);
    expect(said(screen)).not.toContain(KEY);
  });

  it('asks “I understand” for an unencrypted broker with a login, with what it can and can’t do', async () => {
    const { here } = home();
    const { screen } = await draw(
      here,
      <HomeConnectionGuide
        here={here}
        family="mqtt"
        start={{ kind: 'add' }}
        choices={choices}
        next={next}
        o={o}
        close={vi.fn()}
      />,
    );
    await type(screen, w.where.address, '192.168.4.5');
    await choose(screen, w.where.tls);
    expect(field(screen, w.where.port)?.props.value).toBe('1883');
    await press(screen, w.where.look);
    await type(screen, w.login.username, 'home');
    await type(screen, w.login.password, 'made-up-password');
    await press(screen, w.login.send);
    await press(screen, w.check.review);
    await until(screen, () => said(screen).includes(w.check.limitsPlain));
    expect(button(screen, w.save)?.disabled).toBe(true);
    await choose(screen, w.check.understood);
    await press(screen, w.save);
    await until(screen, () => screen.all('View').some((v) => v.props.testID === 'connection-done'));
  });
});

describe('what is saved', () => {
  it('switches one off after saying what stops', async () => {
    const { here, fake } = home({ sources: { connections: 'seeded' } });
    const out = await fake.session.call('connections.setup', { action: 'summary' });
    if (out.status !== 'summary') throw new Error('no summary');
    const row = out.summary.connections.find((c) => c.name === 'Porch cameras');
    const { screen } = await draw(
      here,
      <HomeConnection
        here={here}
        connection={row?.connection ?? ''}
        choices={choices}
        next={next}
        o={o}
        close={vi.fn()}
      />,
    );
    await press(screen, w.page.test);
    await until(screen, () => said(screen).includes(w.page.tested));
    await press(screen, w.page.off);
    await until(screen, () => said(screen).includes(w.check.uses));
    await press(screen, w.save);
    await until(screen, () => said(screen).includes(w.state.off) && said(screen).includes(w.changed));
  });

  it('brings back what a restore held', async () => {
    const { here, fake } = home({ sources: { connections: 'held' } });
    const out = await fake.session.call('connections.setup', { action: 'summary' });
    if (out.status !== 'summary') throw new Error('no summary');
    const { screen } = await draw(here, <HomeConnectionsAttention here={here} summary={out.summary} o={o} />);
    await press(screen, w.held.use);
    await until(screen, () => screen.all('View').some((v) => v.props.testID === 'connection-preview-resume'));
    await press(screen, w.held.use);
    await until(screen, () => said(screen).includes(w.changed));
  });
});

it('saves Weather exactly as it was previewed', async () => {
  const { here, sent } = home({ sources: { weather: { start: 'on' } } });
  const { screen } = await draw(here, <HomeWeatherPart here={here} locale="en" />);
  await until(screen, () => said(screen).includes('South roof') || !!field(screen, weather.kWp));
  await type(screen, weather.kWp, '8,4');
  await press(screen, weather.save);
  await until(screen, () => said(screen).includes(weather.saved));
  const previews = sent('weather.setup').filter((i) => (i as { action: string }).action === 'preview');
  expect(previews.at(-1)).toMatchObject({ change: { settings: { panels: [{ kWp: 8.4 }, {}] } } });
});

it('says when a certificate changed as soon as Test hears it, and leads to a new look', async () => {
  const { here, fake } = home({ sources: { connections: 'seeded' } });
  const out = await fake.session.call('connections.setup', { action: 'summary' });
  const row = out.status === 'summary' && out.summary.connections.find((c) => c.name === 'Porch cameras');
  if (!row) throw new Error('no cameras');
  // The page still has the older read, which says connected.
  const app = here.app as NonNullable<typeof here.app>;
  const answering = {
    ...here,
    app: {
      ...app,
      call: (async (name: string, input: { action?: string }) => {
        const answer = await app.call(name as never, input as never);
        return name === 'connections.setup' && input.action === 'test'
          ? { ...(answer as object), problem: 'changed' }
          : answer;
      }) as typeof app.call,
    },
  };
  const { screen } = await draw(
    answering,
    <HomeConnection
      here={answering}
      connection={row.connection}
      choices={choices}
      next={next}
      o={o}
      close={vi.fn()}
    />,
  );
  await press(screen, w.page.test);
  await until(screen, () => said(screen).includes(w.identity.changed));
  expect(said(screen)).not.toContain(w.problem.changed);
  expect(said(screen)).not.toContain(w.state.unreachable);
  expect(button(screen, w.page.check)?.disabled).toBe(false);
});

describe('what can start a routine', () => {
  it('sends a calendar’s login only to who the owner agreed to, and says it when somebody else answers', async () => {
    const { here, sent } = home();
    const { screen } = await draw(here, <HomeEventsSetup here={here} o={o} />);
    const PASSWORD = 'made-up-password';
    await press(screen, e.add);
    await choose(screen, e.calendar);
    await choose(screen, e.server);
    await type(screen, e.name, 'Holidays');
    await type(screen, w.where.address, FAKE_CALENDARS.changes);
    await type(screen, e.path, '/holidays.ics');
    await type(screen, w.login.username, 'home');
    await type(screen, w.login.password, PASSWORD);
    await press(screen, e.check);
    await until(screen, () =>
      said(screen).includes(fillWords(e.who.lead, { address: FAKE_CALENDARS.changes })),
    );
    expect(button(screen, e.save)).toBeUndefined();
    expect(JSON.stringify(sent('events.setup'))).not.toContain('"identity"');
    await press(screen, w.identity.show);
    expect(said(screen)).toContain('B2:B2:B2:B2');
    await press(screen, e.who.agree);
    await until(screen, () => said(screen).includes(e.who.changed));
    expect(said(screen)).toContain(w.identity.old);
    expect(said(screen)).toContain('D4:D4:D4:D4');
    expect(field(screen, w.login.password)?.props.value).toBe('');
    expect(button(screen, e.who.agree)?.disabled).toBe(true);
    // The other one, without encryption, says so.
    await type(screen, w.where.address, FAKE_CALENDARS.plain);
    await type(screen, w.login.password, PASSWORD);
    await press(screen, e.check);
    await until(screen, () => said(screen).includes(e.who.plain));
    // A wrong one is said at the field, and the owner stays where they were.
    await type(screen, w.login.password, 'not this one');
    await press(screen, e.who.agree);
    await until(screen, () => said(screen).includes(w.problem.login_refused));
    expect(said(screen)).toContain(e.who.plain);
    expect(button(screen, e.save)).toBeUndefined();
    await type(screen, w.login.password, PASSWORD);
    await press(screen, e.who.agree);
    await press(screen, e.save);
    await until(screen, () => said(screen).includes(e.savedDone));
    expect(said(screen)).not.toContain(PASSWORD);
  });

  it('shows a webhook’s key once, to copy', async () => {
    const { here } = home();
    const { screen } = await draw(here, <HomeEventsSetup here={here} o={o} />);
    await press(screen, e.add);
    await choose(screen, e.webhook);
    await type(screen, e.name, 'Letterbox');
    await press(screen, e.check);
    await press(screen, e.save);
    await press(screen, `${e.copy} · ${e.key}`);
    const key = copied[0] ?? '';
    expect(key).toMatch(/^made-up-/);
    expect(said(screen)).toContain(key);
    await press(screen, e.copied);
    expect(said(screen)).not.toContain(key);
  });

  it('isn’t there for an admin or on an older box, and asks nothing', async () => {
    for (const options of [{ as: 'admin' }, { minor: 59 }] as Options[]) {
      const { here, sent } = home(options);
      const { screen } = await draw(here, <HomeEventsSetup here={here} o={o} />);
      await screen.settle();
      expect(said(screen)).not.toContain(e.title);
      expect(sent('events.setup')).toEqual([]);
    }
  });
});

it('opens camera access with a camera filled in', async () => {
  const { here, fake } = home();
  const { cameras } = await fake.session.call('cameras', {});
  const camera = cameras[1];
  if (!camera) throw new Error('no camera');
  const { screen } = await draw(
    here,
    <HomeCameraAccessPart here={here} camera={`${camera.source}/${camera.camera}`} />,
  );
  const chosen = () =>
    screen
      .all('Pressable')
      .filter((n) => n.props.accessibilityState?.selected || n.props.accessibilityState?.checked)
      .map((n) => n.props.accessibilityLabel);
  await until(screen, () => chosen().includes(camera.name));
});

describe('the electricity price in an automation', () => {
  const cond = {
    if: 'value',
    value: homePriceValue('import'),
    test: { is: 'state', states: ['below'] },
  } as const satisfies HomeIfForm;
  function Condition({ here, saved }: { here: HomeBoxHere; saved: (done: boolean) => void }) {
    const { setup } = useRulePriceChoices(here, null, 'en');
    const price = useRulePrice(here, setup, null, { onlyIf: [cond] }, 'en');
    return (
      <RulePriceHere.Provider value={price}>
        <PriceRows cond={cond} test={null} />
        <Button
          label="Save"
          disabled={price.blocked || !price.may}
          onPress={() => void price.save('hr_aaaaaaaaaaaaaaaa').then(saved)}
        />
      </RulePriceHere.Provider>
    );
  }

  it('asks the owner for the limit and saves it', async () => {
    const { here, sent } = home();
    const saved = vi.fn();
    const { screen } = await draw(here, <Condition here={here} saved={saved} />);
    await type(screen, e.price.below, 'cheap');
    expect(said(screen)).toContain(e.price.bad);
    expect(button(screen, 'Save')?.disabled).toBe(true);
    await type(screen, e.price.below, '0,18');
    await press(screen, 'Save');
    await until(screen, () => saved.mock.calls.length > 0);
    expect(saved).toHaveBeenCalledWith(true);
    expect(sent('events.setup')).toContainEqual(
      expect.objectContaining({ change: expect.objectContaining({ kind: 'price' }) }),
    );
  });

  it('tells an admin who can set it', async () => {
    const { here } = home({ as: 'admin' });
    const { screen } = await draw(here, <Condition here={here} saved={vi.fn()} />);
    expect(said(screen)).toContain(e.price.owner);
    expect(field(screen, e.price.below)).toBeUndefined();
  });
});
