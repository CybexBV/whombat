/** Adding a device by its address and moving one, on the phone (Home API 2.61), over the made-up home. */
import {
  type AddressTarget,
  type AddressWhere,
  addressMovedTo,
  connectorAddressWords,
  connectorDirectoryView,
  connectorManageWords,
  connectorMove,
  fillWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
  readConnectorDirectory,
} from '@whombat/client/home-box-app';
import { FAKE_ADDRESSES as A, createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStore } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeConnectorAddress } from './HomeConnectorAddress';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';

const nav = vi.hoisted(() => ({ dispatch: vi.fn(), navigate: vi.fn() }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));

const w = connectorAddressWords('en');
const m = connectorManageWords('en');
const o = { locale: 'en' };
type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
const drawn = new Set<Screen>();
afterEach(async () => {
  for (const screen of drawn) await screen.unmount();
  drawn.clear();
  vi.restoreAllMocks();
});

const states = Object.fromEntries(
  ['c-nibe-s-series', 'c-orcon', 'c-solaredge', 'c-motion-blinds'].map((id) => [id, 'download' as const]),
);
function home(lookMs = 0, as: 'owner' | 'admin' = 'owner') {
  const fake = createFakeHomeApp({ as, connectors: { address: { states, lookMs } } });
  const app = homeAppApi(() => fake.session);
  const state = fake.connection.state();
  const entry = fake.entry();
  const name = homeBoxName(entry);
  const here = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: as,
    powers: homePowers(as),
    forget: vi.fn(),
  } as HomeBoxHere;
  const calls = vi.spyOn(fake.session, 'call');
  const sent = () => calls.mock.calls.filter(([c]) => c === 'connectors.address').map(([, input]) => input);
  const families = async () => connectorDirectoryView(await readConnectorDirectory(fake.session), o).families;
  const target = async (id: string) => {
    const action = (await families()).find((f) => f.id === id)?.actions.find((a) => a.kind === 'address');
    if (action?.kind !== 'address') throw new Error(id);
    return action.target;
  };
  return { here, fake, sent, families, target };
}
async function draw(here: HomeBoxHere, target: AddressTarget, where?: AddressWhere) {
  const move = vi.fn();
  const next = {
    openDevice: vi.fn(),
    actions: vi.fn(),
    settings: vi.fn(),
    setup: vi.fn(),
    move: () => move,
  };
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore()}>
      <HomeBoxHereProvider value={here}>
        <HomeConnectorAddress
          here={here}
          target={target}
          where={where}
          rooms={[{ id: 'study', name: 'Study' }]}
          next={next}
          o={o}
          close={vi.fn()}
        />
      </HomeBoxHereProvider>
    </ThemeProvider>,
  );
  drawn.add(screen);
  return { screen, next, move };
}
async function until(check: () => boolean) {
  for (let tries = 0; tries < 80 && !check(); tries++) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 15));
    });
  }
  expect(check()).toBe(true);
}
const button = (screen: Screen, label: string) => screen.buttons().find((b) => b.label === label);
async function press(screen: Screen, label: string) {
  await until(() => button(screen, label)?.disabled === false);
  await button(screen, label)?.press();
}
const field = (screen: Screen, label: string) =>
  screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
async function type(screen: Screen, label: string, value: string) {
  await until(() => !!field(screen, label));
  await act(async () => field(screen, label)?.props.onChangeText(value));
}
const said = (screen: Screen) => screen.texts().join('\n');

it('waits visibly, shows the readings of a device that can’t say its name, and saves on yes', async () => {
  const { here, sent, target } = home(120);
  const { screen, next } = await draw(here, await target('c-nibe-s-series'));
  expect(said(screen)).toContain(w.before.byFamily['c-nibe-s-series']);
  await press(screen, w.before.next);
  expect(field(screen, w.where.unit)).toBeUndefined();
  await type(screen, w.where.address, A.heatPump);
  await press(screen, w.where.look);
  expect(said(screen)).toContain(fillWords(w.busy.look, { address: A.heatPump }));
  expect(said(screen)).toContain(w.busy.patience);
  expect(button(screen, w.where.look)).toBeUndefined();
  await until(() => said(screen).includes('Is this your NIBE S-series?'));
  expect(said(screen)).toContain(w.found.fitsHint);
  expect(said(screen)).toContain('48.5 °C');
  expect(sent()).toHaveLength(1);
  await type(screen, m.name, 'Heat pump');
  await press(screen, w.found.yesAdd);
  await until(() => said(screen).includes(w.done.asks));
  await press(screen, m.actions);
  expect(next.actions).toHaveBeenCalledWith('c-nibe-s-series');
});

it('keeps the form after a refusal, with the number of a gateway’s device in the open', async () => {
  const { here, sent, target } = home();
  const { screen } = await draw(here, await target('c-orcon'));
  await press(screen, w.before.next);
  await type(screen, w.where.address, A.ventilationGateway);
  await type(screen, w.where.unit, '9');
  await press(screen, w.where.look);
  await until(() => said(screen).includes(w.problem.unit_silent));
  expect(field(screen, w.where.address)?.props.value).toBe(A.ventilationGateway);
  await type(screen, w.where.unit, '300');
  await press(screen, w.where.look);
  await until(() => said(screen).includes(w.where.badUnit));
  expect(sent()).toHaveLength(1);
});

it('hands a connector that asks for a key over to its own steps', async () => {
  const { here, target } = home();
  const { screen, next } = await draw(here, await target('c-motion-blinds'));
  await press(screen, w.before.next);
  expect(button(screen, w.where.more)).toBeUndefined();
  await type(screen, w.where.address, A.blinds);
  await press(screen, w.where.look);
  await press(screen, w.found.yesAdd);
  await until(() => next.setup.mock.calls.length === 1);
  expect(next.setup).toHaveBeenCalledWith(
    expect.objectContaining({ state: 'step', step: expect.objectContaining({ kind: 'fields' }) }),
    'Motion Blinds',
    { address: A.blinds, port: '', unit: '' },
  );
});

it('moves a device Home knows at another address', async () => {
  const { here, fake, target, families } = home();
  const solar = await target('c-solaredge');
  const out = await fake.session.call('connectors.address', {
    action: 'look',
    for: { family: 'c-solaredge' },
    address: A.inverter,
  });
  if (out.status !== 'found') throw new Error(out.status);
  const saved = await fake.session.call('connectors.address', {
    action: 'save',
    look: out.found.look,
    name: 'Inverter',
  });
  if (saved.status !== 'setup' || saved.setup.state !== 'done') throw new Error(saved.status);
  const device = saved.setup.added[0]?.id as string;
  const first = await draw(here, solar);
  await press(first.screen, w.before.next);
  await type(first.screen, w.where.address, A.inverterMoved);
  await press(first.screen, w.where.look);
  await until(() => said(first.screen).includes('This is Inverter'));
  await press(first.screen, w.change);
  expect(first.move).toHaveBeenCalledWith({ address: A.inverterMoved, port: '', unit: '' });
  const own = connectorMove(await families(), { id: device, name: 'Inverter' }, 'en')?.action.target;
  if (!own?.device) throw new Error('cannot move');
  const where = addressMovedTo({ address: A.inverterMoved, port: '', unit: '' }, own.device.at);
  const second = await draw(here, own, where);
  await press(second.screen, w.where.look);
  await until(() => said(second.screen).includes(w.found.stays));
  await press(second.screen, w.found.yesMove);
  await until(() => said(second.screen).includes(fillWords(w.done.moved, { name: 'Inverter' })));
});
