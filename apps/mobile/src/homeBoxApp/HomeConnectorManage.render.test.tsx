/** Native interactions over the shared connector form. Only the made-up Home receives these answers. */
import {
  type ConnectorManage,
  type ConnectorManagePanel,
  connectorManageWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { useConnectorManage } from '@whombat/client/home-box-app/react';
import { useLayoutEffect } from 'react';
import { AppState } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeConnectorManage } from './HomeConnectorManage';
import { HomeBoxHereProvider } from './here';

const nav = vi.hoisted(() => ({ dispatch: vi.fn(), navigate: vi.fn() }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../managed/ui', () => ({ ErrorLine: () => null }));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));

type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
let screen: Screen;
afterEach(async () => {
  await screen?.unmount();
  vi.restoreAllMocks();
});

const control = (label: string) =>
  screen.all('Pressable').find((node) => node.props.accessibilityLabel === label);
const input = (label: string) =>
  screen.all('TextInput').find((node) => node.props.accessibilityLabel === label);

async function press(label: string) {
  const button = control(label);
  if (!button || button.props.disabled) throw new Error('Expected an enabled control');
  await act(async () => {
    button.props.onPress({});
  });
}

async function type(label: string, value: string) {
  const field = input(label);
  if (!field) throw new Error('Expected a field');
  await act(async () => {
    field.props.onChangeText(value);
  });
}

async function phone(locale: 'en' | 'nl', link = true) {
  const fake = createFakeHomeApp({ lang: locale, connectors: { wledConfirmedUses: 3 } });
  const app = homeAppApi(() => fake.session);
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const here = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, locale),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: 'owner' as const,
    powers: homePowers('owner'),
    forget: vi.fn(),
  };
  if (link) await fake.session.call('ownLink.set', { on: true });
  const found = (await fake.session.call('discovery', {})).items.find((item) => item.brand === 'wled');
  if (!found) throw new Error('Missing ready discovery');
  const calls = vi.spyOn(fake.session, 'call');
  const settings = vi.fn();
  const openDevice = vi.fn();
  const theme = memoryStore({ [STORAGE_KEYS.theme]: locale === 'nl' ? 'dark' : 'light' });
  let current: ConnectorManage | null = null;
  function Directory() {
    const manager = useConnectorManage(here, locale);
    useLayoutEffect(() => {
      current = manager;
    });
    return manager?.panel ? (
      <HomeConnectorManage manager={manager} learning={null} settings={settings} openDevice={openDevice} />
    ) : null;
  }
  screen = await renderOnPhone(
    <ThemeProvider store={theme}>
      <HomeBoxHereProvider value={here}>
        <Directory />
      </HomeBoxHereProvider>
    </ThemeProvider>,
    { locale },
  );
  expect(calls).not.toHaveBeenCalled();
  await act(async () => {
    current?.install(found);
  });
  await screen.settle();
  return {
    w: connectorManageWords(locale),
    settings,
    openDevice,
    fake,
    found,
    requests: (method: string) =>
      calls.mock.calls.filter(([name]) => name === method).map(([, input]) => input),
    manage: (id: string) =>
      act(async () => {
        await current?.manage(id);
      }),
  };
}

it('reviews the exact discovery, adds it only after the button and PIN, and checks permissions and removal', async () => {
  const { w, found, requests, openDevice, manage, fake } = await phone('en');
  expect(screen.texts()).toEqual(expect.arrayContaining([found.name, w.ready, w.link, w.placement]));
  expect(screen.texts().join(' ')).toContain(found.address);
  expect(requests('connectors.install')).toHaveLength(0);
  await type(w.name, '  Desk strip  ');
  await press(`${w.room} · ${w.noRoom}`);
  await press('Study · Attic');
  await press(w.add);
  expect(requests('connectors.install')).toEqual([
    { name: 'Desk strip', room: 'study', discovery: found.id },
  ]);
  expect(screen.texts()).toContain(w.step.press_button);
  expect(requests('connectors.setup.step')).toHaveLength(0);
  await press(w.pressed);
  expect(screen.texts()).toContain(w.private);
  const pin = screen.all('TextInput')[0]?.props;
  if (!pin) throw new Error('Expected the strip’s PIN field');
  expect(pin).toMatchObject({
    secureTextEntry: true,
    importantForAutofill: 'no',
    autoComplete: 'off',
    autoCapitalize: 'none',
    spellCheck: false,
    autoCorrect: false,
    textContentType: 'none',
    keyboardType: 'number-pad',
    maxLength: 4,
  });
  await type(pin.accessibilityLabel, '003');
  expect(control(w.add)?.props.disabled).toBe(true);
  await type(pin.accessibilityLabel, '0038');
  expect(requests('connectors.setup.step')).toHaveLength(1);
  await press(w.add);
  expect(requests('connectors.setup.step')).toMatchObject([{ answers: {} }, { answers: { pin: '0038' } }]);
  expect(screen.all('TextInput')).toHaveLength(0);
  expect(screen.texts()).toEqual(expect.arrayContaining([w.newActions, 'Desk strip']));
  const [device] = (await fake.session.call('devices', { maker: 'connector' })).rows;
  if (!device?.connector) throw new Error('Missing connector');
  await press('Look: Desk strip');
  expect(openDevice).toHaveBeenCalledWith(device.id);
  expect(screen.buttons()).toHaveLength(0);

  // Start the permission review with a known Off action, independently of the fixture's initial grant.
  await fake.session.call('connectors.permission.set', {
    connector: device.connector.id,
    action: 'power_on',
    permission: 'off',
  });
  const before = requests('connectors.permission.set').length;
  await manage(device.connector.id);
  expect(screen.texts()).toEqual(
    expect.arrayContaining([`Version ${device.connector.version}`, w.actionScope, w.updates]),
  );
  expect(control(w.learning)).toBeUndefined();
  const action = (label: string) => `On and off · ${label}`;
  expect(control(action(w.permission.off))?.props.disabled).toBe(true);
  expect(control(action(w.permission.allowed))).toBeUndefined();
  expect(requests('connectors.permission.set')).toHaveLength(before);
  await press(action(w.permission.ask));
  expect(control(action(w.permission.ask))?.props.accessibilityState.checked).toBe(true);
  expect(
    screen.all('View').find((v) => v.props.accessibilityRole === 'progressbar')?.props.accessibilityValue,
  ).toEqual({ min: 0, max: 3, now: 3 });
  expect(screen.texts()).toEqual(expect.arrayContaining([w.saved, w.offered]));
  await press(action(w.permission.allowed));
  expect(requests('connectors.permission.set').slice(before)).toMatchObject([
    { permission: 'ask' },
    { permission: 'allowed' },
  ]);
  await press(w.refresh);
  expect(control(w.remove)).toBeUndefined();
  await press(w.review);
  expect(screen.texts()).toEqual(
    expect.arrayContaining([w.removeDetail, 'Desk strip', 'Study', w.noRoutines, w.noScenes]),
  );
  await press(w.cancel);
  expect(requests('connectors.remove')).toHaveLength(0);
  await press(w.review);
  expect(requests('connectors.remove')).toHaveLength(0);
  await press(w.remove);
  expect(requests('connectors.remove')).toEqual([{ connector: device.connector.id }]);
  await press(w.done);
  expect(screen.buttons()).toHaveLength(0);
});

it('offers Settings in Dutch when Home needs Link without turning it on or retrying', async () => {
  const { w, settings, requests, found } = await phone('nl', false);
  await type(w.name, '  ');
  await press(w.add);
  expect(requests('connectors.install')).toEqual([{ discovery: found.id, room: null }]);
  expect(screen.texts()).toContain(w.linkOff);
  expect(control(w.again)).toBeUndefined();
  expect(settings).not.toHaveBeenCalled();
  await press(w.settings);
  expect(settings).toHaveBeenCalledOnce();
  expect(requests('ownLink.set')).toHaveLength(0);
  expect(screen.buttons()).toHaveLength(0);
});

it('drops private answers when the session is lost and will not submit a previous step', async () => {
  const { w, fake, requests } = await phone('nl');
  await press(w.add);
  await press(w.pressed);
  await type(screen.all('TextInput')[0]?.props.accessibilityLabel, '0001');
  const send = control(w.add)?.props.onPress;
  expect(send).toBeTypeOf('function');
  await act(async () => fake.setReachable(false));
  expect(screen.all('TextInput')).toHaveLength(0);
  await act(async () => {
    fake.setReachable(true);
    send({});
  });
  expect(requests('connectors.setup.step')).toHaveLength(1);
  expect(screen.buttons()).toHaveLength(0);
});

// Additional Home responses beyond the made-up strip's button and PIN.
const w = connectorManageWords('en');
function page(panel: ConnectorManagePanel, close = vi.fn(), learning: (() => void) | null = null) {
  const manager: ConnectorManage = {
    words: w,
    panel,
    busy: panel.kind === 'busy',
    install: vi.fn(),
    manage: vi.fn(),
    resume: vi.fn(),
    close,
  };
  return (
    <HomeConnectorManage manager={manager} learning={learning} settings={vi.fn()} openDevice={vi.fn()} />
  );
}

it('keeps only this prompt’s answers, drops them on blur and consumes a code once', async () => {
  const events = vi.spyOn(AppState, 'addEventListener');
  const submit = vi.fn(async () => {});
  const fields: Extract<ConnectorManagePanel, { kind: 'step' }> = {
    kind: 'step',
    key: 'first',
    title: w.step.fields,
    connector: 'Light strip',
    step: 'fields',
    index: 1,
    of: 2,
    progress: '1 / 2',
    detail: null,
    remaining: null,
    error: null,
    primary: w.next,
    submit,
    fields: [
      { key: 'choice', label: '1. Desk light · 2. Reading light', secret: false, digits: 1, maxLength: 1 },
      { key: 'password', label: 'Password', secret: true, maxLength: 256 },
    ],
  };
  screen = await renderOnPhone(page(fields));
  expect(screen.texts()).toContain('1. Desk light · 2. Reading light');
  await type('1. Desk light · 2. Reading light', '2');
  await type('Password', 'example');
  const stale = control(w.next)?.props.onPress;
  const change = events.mock.calls.find(([event]) => event === 'change')?.[1];
  if (!change) throw new Error('Expected a foreground listener');
  await act(async () => change('inactive'));
  expect(screen.all('TextInput')).toHaveLength(0);
  await act(async () => change('active'));
  expect(input('Password')?.props.value).toBe('');
  await act(async () => {
    stale({});
  });
  expect(submit).not.toHaveBeenCalled();
  await type('1. Desk light · 2. Reading light', '2');
  await type('Password', 'example');
  await press(w.next);
  expect(submit).toHaveBeenCalledWith({ choice: '2', password: 'example' });
  expect(input('Password')?.props.value).toBe('');
  const code = {
    ...fields,
    key: 'code',
    title: w.step.code_on_device,
    step: 'code_on_device' as const,
    fields: [{ key: 'code', label: 'Code', secret: true, digits: 6, maxLength: 6 }],
    index: 2,
    progress: '2 / 2',
    primary: w.add,
  };
  await screen.rerender(page(code));
  expect(input('Password')).toBeUndefined();
  expect(input('Code')?.props).toMatchObject({ value: '', secureTextEntry: true, maxLength: 6 });
  await type('Code', '000123');
  await screen.rerender(page({ ...code, key: 'again', error: w.badInput }));
  expect(screen.texts()).toContain(w.badInput);
  expect(input('Code')?.props.value).toBe('');
  await type('Code', '000234');
  const send = control(w.add)?.props.onPress;
  await act(async () => {
    send({});
    send({});
  });
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenLastCalledWith({ code: '000234' });
  expect(input('Code')?.props.value).toBe('');
});

it('waits for confirmation and offers no submission for waiting or busy steps', async () => {
  const submit = vi.fn(async () => {});
  const confirm: Extract<ConnectorManagePanel, { kind: 'step' }> = {
    kind: 'step',
    key: 'check',
    title: w.step.confirm,
    connector: 'Strip',
    step: 'confirm',
    index: 1,
    of: 2,
    progress: '1 / 2',
    detail: 'Bedroom',
    remaining: null,
    error: null,
    primary: w.confirm,
    submit,
    fields: [],
  };
  screen = await renderOnPhone(page(confirm));
  expect(screen.texts()).toContain('Bedroom');
  expect(submit).not.toHaveBeenCalled();
  await press(w.confirm);
  expect(submit).toHaveBeenCalledWith();
  await screen.rerender(
    page({ ...confirm, step: 'wait', key: 'wait', title: w.step.wait, submit: null, primary: null }),
  );
  expect(screen.buttons().map((button) => button.label)).toEqual([w.close]);
  await screen.rerender(page({ kind: 'busy', key: 'busy', title: w.sending }));
  expect(screen.buttons()).toHaveLength(0);
  expect(screen.all('ActivityIndicator')).toHaveLength(1);
});

it('shows disabled routines and indirect impact before the separate destructive tap', async () => {
  const back = vi.fn(async () => {});
  const confirm = vi.fn(async () => {});
  const panel: ConnectorManagePanel = {
    kind: 'remove',
    key: 'removal',
    title: 'Light strip',
    back,
    confirm,
    impact: {
      devices: [
        { id: 'a', name: 'Strip', roomName: 'Study' },
        { id: 'b', name: 'Panel', roomName: null },
      ],
      routines: [
        { id: 'r1', name: 'Morning', on: true },
        { id: 'r2', name: 'Bedtime', on: false },
      ],
      scenes: [{ id: 's1', name: 'Work' }],
      helpers: [{ id: 'h1', name: 'Dark outside' }],
    },
  };
  screen = await renderOnPhone(page(panel));
  const rows = screen.all('View').map((row) => row.props.accessibilityLabel);
  expect(rows).toEqual(
    expect.arrayContaining(['Strip, Study', 'Panel', 'Morning, On', 'Bedtime, Off', 'Work', 'Dark outside']),
  );
  expect(screen.texts()).toEqual(expect.arrayContaining([w.devices, w.routines, w.scenes, w.helpers]));
  expect(confirm).not.toHaveBeenCalled();
  await press(w.cancel);
  expect(back).toHaveBeenCalledWith();
  expect(confirm).not.toHaveBeenCalled();
  await screen.rerender(page({ ...panel, key: 'new-review' }));
  const remove = control(w.remove)?.props.onPress;
  await act(async () => {
    remove({});
    remove({});
  });
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledWith();
  await screen.rerender(
    page({ kind: 'removed', key: 'removed', title: 'Removed', notice: w.removedChanged }),
  );
  expect(screen.texts()).toContain(w.removedChanged);
});

it('closes before opening Learning devices, honours blocked removal and only offers a supplied fresh review', async () => {
  const close = vi.fn();
  const learning = vi.fn();
  const again = vi.fn();
  const panel: ConnectorManagePanel = {
    kind: 'installed',
    key: 'installed',
    title: 'Strip',
    version: '2.0.0',
    notice: null,
    actions: [],
    learning: true,
    maintenance: w.versions,
    refresh: vi.fn(),
    removalBlocked: w.route,
    reviewRemoval: null,
  };
  screen = await renderOnPhone(page(panel, close));
  expect(screen.texts()).toEqual(expect.arrayContaining([w.readOnly, w.route]));
  expect(control(w.review)).toBeUndefined();
  expect(control(w.learning)).toBeUndefined();
  await screen.rerender(page({ ...panel, learning: false }, close, learning));
  expect(control(w.learning)).toBeUndefined();
  await screen.rerender(page(panel, close, learning));
  expect(learning).not.toHaveBeenCalled();
  await press(w.learning);
  expect(close).toHaveBeenCalledBefore(learning);
  await screen.rerender(
    page({ kind: 'error', key: 'stopped', title: w.stopped, detail: w.ended, settings: false, again }),
  );
  expect(screen.texts()).toContain(w.ended);
  expect(control(w.settings)).toBeUndefined();
  expect(again).not.toHaveBeenCalled();
  await press(w.again);
  expect(again).toHaveBeenCalledWith();
});
