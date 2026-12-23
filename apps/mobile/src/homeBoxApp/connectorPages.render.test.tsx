/** A connector's page, its steps and Add a device on the phone, as a person goes through them on a made-up Home box. */
import {
  connectionsWords,
  connectorAddressWords,
  connectorHelpWords,
  connectorPageWords,
  connectorStory,
  fillWords,
  type HomeAppApi,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  homeHandoffWords,
  homePowers,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { FAKE_ADDRESSES } from '@whombat/client/home-box-app/fake';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n';
import { openSignInPage } from '../managed/openSignInPage';
import type { SettingsScroll } from '../settings/settingsScroll';
import {
  closeScreens,
  draw,
  element,
  field,
  fixture,
  openTile,
  press,
  pressFor,
  pressSoon,
  type Screen,
  said,
  search,
  testID,
  tick,
  tile,
  type,
  unfold,
  until,
} from '../test/connectorHome';

/** The phone: 390 points wide with text as it comes, unless a test says otherwise. */
const phone = vi.hoisted(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 }));
vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  useWindowDimensions: () => ({ ...phone }),
}));
vi.mock('../data/BurrowProvider', async (original) => ({
  ...(await original<object>()),
  useBurrowBase: () => ({ mode: 'managed', me: { name: 'Mara' }, clock: Date.now }),
}));
vi.mock('../ui/sheet', async (original) => ({
  ...(await original<object>()),
  useAfterSheet: () => ({ later: (run: () => void) => run(), onDismissed: () => {} }),
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../managed/ui', () => ({ ErrorLine: () => null }));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/openSignInPage', () => ({ openSignInPage: vi.fn(async () => {}) }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
const copied = vi.hoisted(() => [] as string[]);
vi.mock('../ui/clipboard', () => ({
  copyToClipboard: async (text: string) => {
    copied.push(text);
    return true;
  },
}));
const nav = vi.hoisted(() => ({
  focused: true,
  dispatch: vi.fn(),
  navigate: vi.fn(),
  back: null as (() => void) | null,
}));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => nav.focused,
  usePreventRemove: (active: boolean, prevent: (event: unknown) => void) => {
    nav.back = active ? () => prevent({ data: { action: { type: 'GO_BACK' } } }) : null;
  },
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../settings/SettingsPageFrame', async () => {
  const { ScrollView, Text } = await import('react-native');
  return {
    SettingsPage: (props: {
      title: string;
      lead?: string;
      head?: ReactNode;
      children: ReactNode;
      scroll?: SettingsScroll;
    }) => (
      <ScrollView ref={props.scroll?.view}>
        {props.head ?? <Text>{props.title}</Text>}
        {props.lead ? <Text>{props.lead}</Text> : null}
        {props.children}
      </ScrollView>
    ),
  };
});

const pw = connectorPageWords('en');
const cw = connectionsWords('en');
const aw = connectorAddressWords('en');
const { t } = mobileTranslator('en');
const KEY = 'made-up-key-for-examples';
afterEach(async () => {
  await closeScreens();
  Object.assign(phone, { width: 390, fontScale: 1 });
  nav.focused = true;
  nav.back = null;
  copied.length = 0;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
async function back(screen: Screen) {
  expect(nav.back).toBeTypeOf('function');
  await act(async () => nav.back?.());
  await screen.settle();
}
const story = (family: string, locale = 'en') => {
  const one = connectorStory(family, locale);
  if (!one) throw new Error(`No story for ${family}`);
  return one;
};
const button = (screen: Screen, label: string) => screen.buttons().find((b) => b.label === label);
const steps = (screen: Screen) =>
  screen.all('View').find((v) => v.props.testID === 'connector-steps')?.props.accessibilityLabel;

describe('what a connector’s page says to do now', () => {
  it('not found: said in a sentence, with the address in sight and a look for this one alone', async () => {
    const { screen, fake } = await draw();
    await openTile(screen, 'c-heos');
    expect(testID(screen, 'connector-next-missing')).toBe(true);
    expect(screen.texts()).toEqual(
      expect.arrayContaining([pw.title.missing, story('c-heos').missing, story('c-heos').line]),
    );
    expect(steps(screen)).toBe(
      t('homeConnect.step', { n: '1', of: '3', label: story('c-heos').steps[0]?.label ?? '' }),
    );
    expect(field(screen, pw.address.labelPlain)).toBeDefined();
    await press(screen, pw.button.lookAgain);
    expect(fake.session.call).toHaveBeenCalledWith('discovery.scan', { family: 'c-heos' });
  });

  it('one that never says what it is starts at its address, without a look that can’t find it', async () => {
    const { screen } = await draw();
    await openTile(screen, 'c-frigate');
    expect(testID(screen, 'connector-next-start')).toBe(true);
    expect(screen.texts()).toContain(pw.silent);
    expect(screen.texts()).toContain(story('c-frigate').where);
    expect(button(screen, pw.button.lookAgain)).toBeUndefined();
  });

  it('something of the same maker is a question, and its address stays one press away', async () => {
    const { screen } = await draw(fixture({ connectors: { busyNetwork: true } }));
    await openTile(screen, 'c-unifi-protect');
    expect(testID(screen, 'connector-next-maybe')).toBe(true);
    const { ask } = story('c-unifi-protect');
    expect(screen.texts()).toEqual(expect.arrayContaining([ask?.title, ask?.text]));
    expect(screen.buttons().some((b) => b.label.startsWith(`${pw.button.tryThis}, `))).toBe(true);
    expect(field(screen, pw.address.label)).toBeUndefined();
    await press(screen, pw.button.notListed);
    expect(field(screen, pw.address.label)).toBeDefined();
  });

  it('what is connected comes first, with its devices, what to do with it, and another one to add', async () => {
    const { screen } = await draw(fixture({ empty: false }));
    await press(screen, pw.add.title);
    await openTile(screen, 'c-shelly');
    expect(testID(screen, 'connector-next-connected')).toBe(true);
    expect(steps(screen)).toBeUndefined();
    await until(screen, () => screen.texts().includes('Dishwasher'));
    const lines = screen.texts();
    expect(lines.indexOf('Dishwasher')).toBeLessThan(lines.indexOf(pw.title.after));
    expect(lines.indexOf(pw.title.after)).toBeLessThan(lines.indexOf(pw.title.gets));
    const [routine] = story('c-shelly').after;
    await press(screen, `${pw.done.setUp}: ${routine?.title}`);
    expect(nav.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'HomeRuleEdit' }));
    await press(screen, pw.button.another);
    expect(field(screen, pw.address.labelPlain)).toBeDefined();
  });

  it('says why it can’t be done from here, and offers nothing that can’t be pressed', async () => {
    const { screen } = await draw(fixture({ as: 'admin' }));
    await openTile(screen, 'c-frigate');
    expect(testID(screen, 'connector-next-blocked')).toBe(true);
    expect(screen.all('TextInput')).toHaveLength(0);
    expect(button(screen, pw.button.connect)).toBeUndefined();
  });

  it('folds the technical facts, and never prints an internal word', async () => {
    const { screen } = await draw();
    await openTile(screen, 'c-victron');
    expect(screen.texts()).not.toContain('Modbus TCP');
    await unfold(screen, pw.title.details);
    expect(said(screen)).toContain('Modbus TCP');
    expect(said(screen)).not.toMatch(/\b[a-z]+(?:[-_][a-z]+){2,}\b/);
  });
});

/** From the page to the step that asks for the key. */
async function toKey(screen: Screen, link = 'https://192.168.4.2/protect/dashboard') {
  await openTile(screen, 'c-unifi-protect');
  await type(screen, pw.address.label, link);
  await press(screen, pw.button.connect);
  await until(screen, () => testID(screen, 'connection-identity'));
}

describe('connecting by login', () => {
  it('goes from a pasted link to what to do with it, and shows who answered before a login is sent', async () => {
    const { screen, fake } = await draw(fixture({ empty: false }));
    const sent = () => JSON.stringify(vi.mocked(fake.session.call).mock.calls);
    await press(screen, pw.add.title);
    await toKey(screen);
    expect(sent()).toContain('"address":"192.168.4.2"');
    expect(sent()).not.toContain('/protect/');
    expect(sent()).not.toContain('"signIn"');
    // The question somebody has here is about who answered, not about the address they just gave.
    const { ask, answer } = pw.common.mine;
    const [where] = story('c-unifi-protect').questions.find;
    expect(button(screen, ask)).toBeDefined();
    expect(button(screen, where?.ask ?? '')).toBeUndefined();
    await press(screen, ask);
    expect(screen.texts()).toContain(answer);
    await press(screen, connectorHelpWords('en').close);
    await press(screen, cw.identity.yes);
    const { login } = story('c-unifi-protect');
    await until(screen, () => testID(screen, 'connector-login-steps'));
    expect(screen.texts()).toEqual(
      expect.arrayContaining([login?.title, ...(login?.steps ?? []).map((s) => s.text)]),
    );
    // The maker's own page opens over the app, and the name to give the key can be copied.
    const open = login?.steps[0]?.link?.label ?? '';
    await press(screen, t('homeConnect.toBrowser', { label: open }));
    expect(openSignInPage).toHaveBeenCalledWith('https://192.168.4.2/protect/integrations/');
    await press(screen, t('homeConnect.copy', { text: 'Whombat Home' }));
    expect(copied).toEqual(['Whombat Home']);
    expect(testID(screen, 'connection-signIn')).toBe(true);
    await type(screen, cw.login.apiKey, KEY);
    await press(screen, cw.login.send);
    await until(screen, () => testID(screen, 'connection-choose'));
    expect(steps(screen)).toContain(story('c-unifi-protect').steps[2]?.label);
    await tick(screen, 'Front door');
    await press(screen, cw.check.review);
    await pressSoon(screen, cw.save);
    await until(screen, () => testID(screen, 'connection-done'));
    expect(screen.texts()).toContain(pw.done.camerasTitle(1));
    expect(said(screen)).toContain('Front door');
    expect(screen.texts()).toContain(cw.choose.nobody);
    // Nobody sees a picture yet, so that is one of the suggestions. It goes on with this camera filled in.
    const pictures = story('c-unifi-protect').after.find((one) => one.door === 'pictures');
    await until(screen, () => !!button(screen, `${pw.done.setUp}: ${pictures?.title}`));
    await screen.settle();
    await press(screen, `${pw.done.setUp}: ${pictures?.title}`);
    expect(nav.dispatch).toHaveBeenLastCalledWith({
      name: 'HomeBoxSettings',
      params: expect.objectContaining({ section: 'security', cameraAccess: 'porch/front-door' }),
    });
    expect(said(screen)).not.toContain(KEY);
    await press(screen, cw.next.done);
    await until(screen, () => testID(screen, 'connector-next-connected'));
  });

  it('goes one step back at a time, and has the address when the person starts again', async () => {
    const { screen } = await draw(fixture({ empty: false }));
    await press(screen, pw.add.title);
    await toKey(screen);
    await press(screen, cw.identity.yes);
    await until(screen, () => testID(screen, 'connection-signIn'));
    await back(screen);
    expect(testID(screen, 'connection-where')).toBe(true);
    expect(field(screen, pw.address.label)?.props.value).toBe('192.168.4.2');
    await back(screen);
    expect(testID(screen, 'connector-next-missing')).toBe(true);
    expect(field(screen, pw.address.label)?.props.value).toContain('192.168.4.2');
    await back(screen);
    expect(tile(screen, 'c-unifi-protect')).toBeDefined();
  });

  it('ticks nothing by itself, and all of them or none with one press', async () => {
    const { screen } = await draw(fixture({ empty: false }));
    await press(screen, pw.add.title);
    await toKey(screen);
    await press(screen, cw.identity.yes);
    await type(screen, cw.login.apiKey, KEY);
    await press(screen, cw.login.send);
    await until(screen, () => testID(screen, 'connection-choose'));
    const ticks = () =>
      screen
        .all('Pressable')
        .filter((n) => n.props.accessibilityRole === 'checkbox')
        .map((n) => n.props.accessibilityState.checked);
    expect(ticks()).toEqual([false, false, false]);
    await press(screen, pw.found.every);
    expect(ticks()).toEqual([true, true, true]);
    expect(button(screen, pw.found.every)).toBeUndefined();
    await press(screen, pw.found.none);
    expect(ticks()).toEqual([false, false, false]);
  });

  it('goes back from choosing to the login, asks nothing twice, and keeps what was ticked', async () => {
    const { screen, fake } = await draw(fixture({ empty: false }));
    const asked = (action: string) =>
      vi
        .mocked(fake.session.call)
        .mock.calls.filter(([, input]) => (input as { action?: string }).action === action).length;
    await press(screen, pw.add.title);
    await toKey(screen);
    await press(screen, cw.identity.yes);
    await type(screen, cw.login.apiKey, KEY);
    await press(screen, cw.login.send);
    await until(screen, () => testID(screen, 'connection-choose'));
    await tick(screen, 'Front door');
    await back(screen);
    expect(testID(screen, 'connection-signIn')).toBe(true);
    expect(field(screen, cw.login.apiKey)?.props.value).toBe('');
    expect(asked('begin')).toBe(1);
    await type(screen, cw.login.apiKey, KEY);
    await press(screen, cw.login.send);
    await until(screen, () => testID(screen, 'connection-choose'));
    expect(asked('signIn')).toBe(2);
    expect(asked('begin')).toBe(1);
    const front = screen
      .all('Pressable')
      .find((n) => n.props.accessibilityRole === 'checkbox' && n.props.accessibilityLabel === 'Front door');
    expect(front?.props.accessibilityState.checked).toBe(true);
    await pressSoon(screen, cw.check.review);
    await until(screen, () => testID(screen, 'connection-check'));
  });

  it('finds the same connector and address again after the session was away, and never a login', async () => {
    const box = fixture({ empty: false });
    const { screen, here, fake } = await draw(box);
    await press(screen, pw.add.title);
    await toKey(screen);
    await press(screen, cw.identity.yes);
    await type(screen, cw.login.apiKey, KEY);
    await act(async () => fake.setReachable(false));
    await screen.rerender(element({ ...here, state: here.connection.state() }));
    expect(testID(screen, 'connection-signIn')).toBe(false);
    await act(async () => fake.setReachable(true));
    await screen.rerender(element({ ...here, state: here.connection.state() }));
    // The box forgot the draft, so it says again who answers. Nothing was sent meanwhile.
    await until(screen, () => testID(screen, 'connection-identity'));
    expect(said(screen)).toContain('192.168.4.2');
    await press(screen, cw.identity.yes);
    await until(screen, () => testID(screen, 'connection-signIn'));
    expect(field(screen, cw.login.apiKey)?.props.value).toBe('');
    // Someone else at the same screen starts at the list.
    await screen.rerender(
      element({ ...here, state: here.connection.state(), role: 'admin', powers: homePowers('admin') }),
    );
    expect(testID(screen, 'connection-signIn')).toBe(false);
  });

  it('lets a broker’s encryption be chosen first, and asks “I understand” before saving without it', async () => {
    const { screen } = await draw();
    await openTile(screen, 'mqtt');
    await type(screen, pw.address.label, '192.168.4.5');
    await press(screen, pw.button.connect);
    expect(testID(screen, 'connection-where')).toBe(true);
    expect(field(screen, pw.address.label)?.props.value).toBe('192.168.4.5');
    await tick(screen, cw.where.tls);
    await press(screen, cw.where.look);
    await type(screen, cw.login.username, 'home');
    await type(screen, cw.login.password, 'made-up-password');
    await press(screen, cw.login.send);
    await pressSoon(screen, cw.check.review);
    await until(screen, () => said(screen).includes(cw.check.limitsPlain));
    expect(button(screen, cw.save)?.disabled).toBe(true);
    await tick(screen, cw.check.understood);
    await pressSoon(screen, cw.save);
    await until(screen, () => testID(screen, 'connection-done'));
    // Its devices come next, on the same connector.
    const devices = story('mqtt').after.find((one) => one.door === 'devices');
    await press(screen, `${pw.done.setUp}: ${devices?.title}`);
    await until(screen, () =>
      screen.all('Pressable').some((n) => n.props.testID === 'home-push-filter-mqtt'),
    );
  });

  it('says what to do when nothing answers, with what was typed still there', async () => {
    const { screen } = await draw();
    await openTile(screen, 'c-frigate');
    await type(screen, pw.address.label, FAKE_ADDRESSES.nobody);
    await press(screen, pw.button.connect);
    await until(screen, () => testID(screen, 'guide-problem'));
    expect(testID(screen, 'connection-where')).toBe(true);
    expect(field(screen, pw.address.label)?.props.value).toBe(FAKE_ADDRESSES.nobody);
  });

  it('sets up a screen that a switch moves, with nothing to type an address in', async () => {
    const { screen } = await draw(fixture({ empty: false }));
    await press(screen, pw.add.title);
    await openTile(screen, 'c-home-screen');
    expect(field(screen, pw.address.labelPlain)).toBeUndefined();
    await press(screen, cw.add);
    expect(testID(screen, 'connection-where')).toBe(true);
    expect(screen.texts()).toContain(cw.where.whichHint);
  });
});

it('adds a device by its address, after what to do there first, to its own page', async () => {
  const states = { 'c-solaredge': 'download' } as const;
  const { screen } = await draw(fixture({ connectors: { address: { states } } }));
  await openTile(screen, 'c-solaredge');
  expect(screen.texts()).toContain(story('c-solaredge').before);
  await type(screen, pw.address.labelPlain, `${FAKE_ADDRESSES.inverter}:502`);
  await press(screen, pw.button.connect);
  await until(screen, () => testID(screen, 'address-confirm'));
  // The bar is at what the card asks: is this the one.
  expect(steps(screen)).toContain(story('c-solaredge').steps.find((one) => one.key === 'check')?.label);
  await back(screen);
  expect(testID(screen, 'address-where')).toBe(true);
  expect(field(screen, aw.where.address)?.props.value).toBe(FAKE_ADDRESSES.inverter);
  await press(screen, aw.where.look);
  await pressSoon(screen, aw.found.yesAdd);
  await until(screen, () => testID(screen, 'address-done'));
  const open = screen.buttons().find((b) => b.label.startsWith(`${pw.button.look}: `));
  await open?.press();
  expect(nav.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'HomeDevice' }));
});

it('opens the review of the KNX interface the person chose, and asks before it is used', async () => {
  const { screen, requested } = await draw();
  await openTile(screen, 'c-knx');
  await pressFor(screen, pw.button.connect, 'KNX/IP Interface');
  expect(testID(screen, 'knx-steps')).toBe(true);
  await until(screen, () => screen.buttons().some((b) => b.label === knxSetupWords('en').saveInterface));
  expect(requested()).not.toContain('sources.set');
});

it('opens Zigbee for joining and names what joined, in that page', async () => {
  const { screen, fake } = await draw();
  const zigbee = homeDeviceSetupWords('en').zigbee;
  await openTile(screen, 'c-zigbee');
  const stick = (await fake.session.call('discovery', {})).items.find((i) => i.maker === 'zigbee');
  await pressFor(screen, pw.button.connect, stick?.name ?? '-');
  expect(testID(screen, 'review-found')).toBe(true);
  await press(screen, homeDiscoveryWords('en').manualAdd);
  await until(screen, () => testID(screen, 'connector-done'));
  await press(screen, cw.next.done);
  await until(screen, () => testID(screen, 'connector-next-connected'));
  await press(screen, zigbee.title);
  await pressSoon(screen, zigbee.open);
  await until(screen, () => screen.texts().includes(zigbee.joinedTitle));
  expect(steps(screen)).toContain(story('c-zigbee').steps[1]?.label);
  // Something joined after a few seconds, and what is asked now is its name.
  await vi.waitFor(
    async () => {
      await screen.settle();
      expect(steps(screen)).toContain(story('c-zigbee').steps[2]?.label);
    },
    { timeout: 10_000, interval: 250 },
  );
}, 20_000);

it('takes a Matter code and shows its steps, with the code kept out of sight', async () => {
  const { screen, requested } = await draw();
  const matter = homeDeviceSetupWords('en').matter;
  await openTile(screen, 'c-matter');
  await pressFor(screen, pw.button.connect, 'Eve Energy');
  expect(testID(screen, 'add-matter')).toBe(true);
  await type(screen, matter.code, '34970112332');
  expect(field(screen, matter.code)?.props.secureTextEntry).toBe(true);
  await press(screen, matter.start);
  await until(screen, () => requested().includes('matter.commission'));
  expect(said(screen)).not.toContain('34970112332');
});

describe('help on the step', () => {
  it('answers with what goes along: the way back to the address field, and what to copy', async () => {
    const focus = vi.fn();
    const { screen, requested } = await draw(fixture(), 'en', undefined, focus);
    await openTile(screen, 'c-unifi-protect');
    const asks = story('c-unifi-protect').questions.find;
    const where = asks.find((one) => one.toAddress);
    if (!where) throw new Error('no question');
    const before = requested().length;
    await press(screen, where.ask);
    expect(screen.texts()).toContain(where.answer);
    // The one that was asked isn't offered again, the others are.
    expect(screen.buttons().filter((b) => b.label === where.ask)).toHaveLength(1);
    await press(screen, pw.button.fillIn);
    expect(focus).toHaveBeenCalled();
    expect(screen.texts()).not.toContain(where.answer);
    expect(requested()).toHaveLength(before);
  });

  it('keeps the conversation from the page to the step, and closes back to the step', async () => {
    const { screen } = await draw(fixture({ empty: false }));
    await press(screen, pw.add.title);
    await openTile(screen, 'c-unifi-protect');
    const [first] = story('c-unifi-protect').questions.find;
    await press(screen, first?.ask ?? '');
    await press(screen, connectorHelpWords('en').close);
    await type(screen, pw.address.label, '192.168.4.2');
    await press(screen, pw.button.connect);
    await pressSoon(screen, cw.identity.yes);
    await until(screen, () => testID(screen, 'connection-signIn'));
    const [key] = story('c-unifi-protect').questions.sign_in;
    await press(screen, key?.ask ?? '');
    expect(screen.texts()).toEqual(expect.arrayContaining([first?.answer, key?.answer]));
    await press(screen, connectorHelpWords('en').close);
    expect(testID(screen, 'connection-signIn')).toBe(true);
    expect(screen.texts()).not.toContain(key?.answer);
  });
});

const full = () => fixture({ empty: false, connectors: { busyNetwork: true } });

describe('Add a device in a home full of devices', () => {
  it('has one card for each connector, a question for a maker alone, and folds for the rest', async () => {
    const { screen } = await draw(full());
    await press(screen, pw.add.title);
    expect(screen.texts()).toEqual(expect.arrayContaining([pw.add.lead, pw.add.found, pw.add.all]));
    const cards = screen.buttons().filter((b) => b.label === `ESPHome, ${story('esphome').count(3)}`);
    expect(cards).toHaveLength(1);
    expect(screen.texts()).toContain(story('c-unifi-protect').ask?.title);
    expect(screen.texts()).toEqual(expect.arrayContaining([pw.add.learn(8), pw.add.notYet(3)]));
    // Folded: a name in there shows after a press.
    expect(said(screen)).not.toContain('This takes an AI');
    await unfold(screen, pw.add.learn(8));
    expect(said(screen)).toContain('This takes an AI');
    await pressFor(screen, pw.button.look, 'UniFi Protect');
    expect(testID(screen, 'connector-next-maybe')).toBe(true);
    await back(screen);
    await search(screen, 'unifi');
    expect(screen.texts()).toContain('UniFi Protect');
    expect(screen.texts()).not.toContain('HomeWizard');
  });

  it('adds all of one maker, with a result for each', async () => {
    const { screen, requested } = await draw(full());
    await press(screen, pw.add.title);
    await pressFor(screen, pw.button.addAll, 'HomeWizard');
    await until(screen, () => screen.texts().includes('2 added'));
    expect(requested().filter((call) => call === 'discovery.add')).toHaveLength(1);
    expect(screen.texts().filter((line) => line === pw.found.added)).toHaveLength(2);
    await press(screen, `${pw.button.look}: HomeWizard`);
    await until(screen, () => testID(screen, 'connector-next-connected'));
  });

  it('says what each still needs or that it changed, and lets that one be tried on its own', async () => {
    const f = full();
    const call = f.fake.session.call.bind(f.fake.session);
    const meters = (await call('discovery', {})).items.filter((i) => i.maker === 'homewizard');
    const [first, second] = meters;
    if (!first || !second) throw new Error('no meters');
    f.fake.session.call = (async (name, input) => {
      if (name !== 'discovery.add') return call(name, input);
      return {
        added: (await call('devices', { limit: 1 })).rows,
        needsAttention: [{ id: second.id, need: 'enable_local_api', message: 'Local API is off' }],
      };
    }) as HomeAppApi['call'];
    const { screen } = await draw(f);
    await press(screen, pw.add.title);
    await pressFor(screen, pw.button.addAll, 'HomeWizard');
    await until(screen, () => screen.texts().includes(pw.found.doneOf(1)));
    expect(screen.texts()).toContain(homeDiscoveryWords('en').needs.enable_local_api);
    await press(screen, `${t('homeConnect.onItsOwn')}: ${second.name}`);
    expect(testID(screen, 'review-found')).toBe(true);
  });

  it('adds nothing that changed since the person saw it', async () => {
    const f = full();
    const { screen, requested } = await draw(f);
    await press(screen, pw.add.title);
    const call = f.fake.session.call;
    const meters = (await call('discovery', {})).items.filter((i) => i.maker === 'homewizard');
    for (const { id } of meters) await call('discovery.ignore', { id, ignored: true });
    await pressFor(screen, pw.button.addAll, 'HomeWizard');
    await until(screen, () => screen.texts().includes(t('homeConnect.addedNone')));
    expect(screen.texts().filter((line) => line === t('homeConnect.changed'))).toHaveLength(2);
    expect(requested()).not.toContain('discovery.add');
  });
});

describe('a row with a button', () => {
  const nl = connectorPageWords('nl');
  /** Where the button of the card or row that says `name` is. */
  const where = (screen: Screen, name: string) => {
    const rows = screen.all('View').filter((v) => /^row-(beside|under)$/.test(String(v.props.testID)));
    const row = rows.find((r) => r.findAll((n) => n.props.children === name).length);
    return row?.props.testID;
  };

  it.each([
    // “HomeWizard” has no room beside “Alles toevoegen”, “ESPHome” has beside “Verbinden”.
    { fontScale: 1, homeWizard: 'row-under', espHome: 'row-beside' },
    { fontScale: 1.3, homeWizard: 'row-under', espHome: 'row-under' },
    { fontScale: 1.6, homeWizard: 'row-under', espHome: 'row-under' },
    { fontScale: 2, homeWizard: 'row-under', espHome: 'row-under' },
  ])(
    'goes under a name that would break beside it, in Dutch at 360 points and text × $fontScale',
    async (at) => {
      Object.assign(phone, { width: 360, fontScale: at.fontScale });
      const { screen } = await draw(full(), 'nl');
      await press(screen, nl.add.title);
      expect(where(screen, 'HomeWizard')).toBe(at.homeWizard);
      expect(where(screen, 'ESPHome')).toBe(at.espHome);
      // What is found on a connector's own page, and what it asks about, follow the same rule.
      await openTile(screen, 'c-unifi-protect');
      expect(where(screen, 'Ubiquiti Inc 2')).toBe('row-under');
    },
  );

  it('stays beside it on a wider phone', async () => {
    Object.assign(phone, { width: 430, fontScale: 1 });
    const { screen } = await draw(full(), 'nl');
    await press(screen, nl.add.title);
    expect(where(screen, 'HomeWizard')).toBe('row-beside');
  });
});

it('speaks about the whole list only while it shows, and has a search hint that fits', async () => {
  const { screen } = await draw(fixture({ connectors: { busyNetwork: true } }));
  expect(screen.texts()).toContain(pw.add.lead);
  await search(screen, 'unifi');
  expect(screen.texts()).not.toContain(pw.add.lead);
  await search(screen, '');
  expect(screen.texts()).toContain(pw.add.lead);
  const input = () => field(screen, pw.add.search)?.props;
  expect(input()?.placeholder).toBe(pw.add.search);
  await closeScreens();
  Object.assign(phone, { width: 360, fontScale: 2 });
  const large = await draw();
  // Its whole name stays what a screen reader says.
  expect(field(large.screen, pw.add.search)?.props.placeholder).toBe(t('homeConnect.search'));
});

describe('what a Whombat is connected to', () => {
  const line = t('homeConnect.bring');

  it('says on the page that it can come along on the web, and opens that only after saying so', async () => {
    const { screen, here, browser } = await draw();
    await openTile(screen, 'c-unifi-protect');
    expect(screen.texts()).toContain(line);
    await press(screen, t('homeConnect.bringOpen'));
    expect(browser).not.toHaveBeenCalled();
    expect(screen.texts()).toContain(
      fillWords(t('homeConnect.bringLead'), { site: 'app.example.com', home: here.name }),
    );
    await press(screen, homeHandoffWords('en').open);
    expect(browser).toHaveBeenCalledWith(`https://app.example.com/homebox/${here.box}/assistant`);
  });

  it.each([
    ['a connector a Whombat has nothing for', 'c-heos', {}],
    ['an admin', 'c-unifi-protect', { as: 'admin' }],
    ['an older box', 'c-unifi-protect', { minor: 61 }],
  ] as const)('says nothing of it for %s', async (_who, family, options) => {
    const { screen } = await draw(fixture(options));
    await openTile(screen, family);
    expect(screen.texts()).not.toContain(line);
  });
});

it('works on a box from before this, without what that box can’t say or do', async () => {
  const { screen, fake } = await draw(fixture({ minor: 61, connectors: { busyNetwork: true } }));
  // An older box offers the receiver to an AI and says a recorder is nothing to read. Both have a connector.
  const receiver = (await fake.session.call('discovery', {})).items.find((i) => i.brand === 'denonavr');
  await pressFor(screen, pw.button.connect, receiver?.address ?? '-');
  await until(screen, () => testID(screen, 'connection-where') || testID(screen, 'connection-identity'));
  await back(screen);
  await openTile(screen, 'c-unifi-protect');
  expect(testID(screen, 'connector-next-maybe')).toBe(true);
  expect(screen.texts()).not.toContain(pw.chip.untried);
  await press(screen, pw.button.lookAgain);
  expect(fake.session.call).toHaveBeenCalledWith('discovery.scan', {});
});

it('says all of it in Dutch', async () => {
  const nl = connectorPageWords('nl');
  const { screen } = await draw(fixture({ empty: false, connectors: { busyNetwork: true } }), 'nl');
  await press(screen, nl.add.title);
  expect(screen.texts()).toEqual(expect.arrayContaining([nl.add.lead, nl.add.found, nl.add.all]));
  await openTile(screen, 'c-heos');
  const own = story('c-heos', 'nl');
  expect(screen.texts()).toEqual(
    expect.arrayContaining([own.line, own.missing, nl.title.missing, nl.title.gets, nl.title.know]),
  );
  expect(steps(screen)).toBe(
    mobileTranslator('nl').t('homeConnect.step', { n: '1', of: '3', label: own.steps[0]?.label ?? '' }),
  );
  for (const english of [pw.title.gets, pw.title.know, pw.button.lookAgain, pw.title.details])
    expect(screen.texts()).not.toContain(english);
});
