/**
 * What Home does with the energy on the phone, over the made-up Home box: the card tells control and advice apart, the
 * setup leads a new home part by part, a switch saves by itself and an admin only sees what the owner decides.
 */
import {
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeEnergySetupWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_ENERGY_SETUP_STORIES,
  FAKE_ENERGY_UNITS,
  fakeEnergySetupSetup,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { Alert } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { EnergyNowCard } from './EnergyNowCard';
import { EnergySetupPage } from './EnergySetupScreen';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
const navigation = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: () => {},
  canGoBack: () => true,
  isFocused: () => true,
  addListener: () => () => {},
}));
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => navigation }));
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
// The place states draw the agent's figure, which a test can't load; plain stand-ins with the same words.
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const w = homeEnergySetupWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
type Who = 'owner' | 'admin' | 'member';

function hereFor(story: string, as: Who, minor?: number) {
  const fake = createFakeHomeApp({
    as,
    energySetup: fakeEnergySetupSetup(story),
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
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
  return { here, call };
}

const drawn: { unmount: () => Promise<void> }[] = [];

async function draw(
  story: string,
  ui: (box: string) => ReactNode,
  { as = 'owner', minor }: { as?: Who; minor?: number } = {},
) {
  const { here, call } = hereFor(story, as, minor);
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {ui(here.box)}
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
  const says = (text: string) => screen.texts().some((t) => t.includes(text));
  return {
    screen,
    until,
    says,
    has: (id: string) => screen.all('View').some((n) => n.props.testID === id),
    switches: () => screen.all('Switch').map((n) => String(n.props.accessibilityLabel)),
    flip: async (label: string, on: boolean) => {
      const found = screen.all('Switch').find((n) => n.props.accessibilityLabel === label);
      await act(async () => {
        found?.props.onValueChange?.(on);
      });
      await screen.settle();
    },
    press: async (label: string) => {
      const found = screen.all('Pressable').find((n) => n.props.accessibilityLabel === label);
      if (!found) throw new Error(`no button “${label}”`);
      await act(async () => {
        found.props.onPress?.({});
      });
      await screen.settle();
    },
    saved: () => call.mock.calls.filter(([n]) => n === 'energy.setup.save').map(([, input]) => input),
    asked: (name: string) => call.mock.calls.filter(([n]) => n === name).length,
  };
}
const card = () => <EnergyNowCard o={O} back="Home" open={() => {}} />;
const page = (box: string) => <EnergySetupPage box={box} />;

afterEach(async () => {
  for (const screen of drawn.splice(0)) await screen.unmount();
  navigation.navigate.mockClear();
});

describe('the card', () => {
  it('says what Home does and opens the setup', async () => {
    const { until, says, press, screen } = await draw('on', card);
    await until(() => says(w.now.doing.car.active));
    expect(says(w.now.rehearsal)).toBe(false);
    await press(w.open);
    expect(navigation.navigate).toHaveBeenCalledWith(
      'HomeEnergySetup',
      expect.objectContaining({ back: 'Home' }),
    );
    expect(screen.texts().join(' ')).toContain(w.now.earlier);
  });

  it('keeps advice apart, in words that say it isn’t done', async () => {
    const { until, says, has } = await draw('rehearsal', card);
    await until(() => has('energy-advice'));
    expect(says(w.now.would.car.active)).toBe(true);
    expect(says(w.now.doing.car.active)).toBe(false);
    expect(says(w.state.rehearsal)).toBe(true);
  });

  it('sends the owner’s word that they switched it off only after they confirmed it', async () => {
    const { until, press, saved, says } = await draw('notstopping stillOn', card);
    const button = `${w.now.switchedOff.button}: Car charger`;
    await until(() => says(w.now.switchedOff.button));
    const asked = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
    await press(button);
    expect(saved()).toEqual([]);
    const yes = asked.mock.calls[0]?.[2]?.at(-1);
    await act(async () => yes?.onPress?.());
    await until(() => says('Car charger still says it is on.'));
    expect(saved()).toEqual([{ revision: 6, stopped: ['car-charger'] }]);
    asked.mockRestore();
    const other = await draw('notstopping', card, { as: 'admin' });
    await other.until(() => other.says('Switch it off yourself'));
    expect(other.says(w.now.switchedOff.button)).toBe(false);
  });

  it('says while it is off that something may still be on, on the card and the screen', async () => {
    const button = w.now.switchedOff.button;
    for (const ui of [card, page]) {
      const { until, says } = await draw('notstopping off', ui);
      await until(() => says(button));
      await until(() => says(w.now.switchedOff.whileOff));
      expect(says(w.stateSub.off)).toBe(false);
    }
    const theirs = await draw('notstopping off', card, { as: 'member' });
    await theirs.until(() => theirs.says('Switch it off yourself'));
    expect(theirs.says(button)).toBe(false);
    expect(theirs.says(w.open)).toBe(false);
  });

  it('isn’t there for the household while it is off, nor on an older box', async () => {
    const off = await draw('fresh', card, { as: 'member' });
    await off.until(() => off.asked('energy.now') > 0);
    expect(off.says(w.title)).toBe(false);
    const old = await draw('on', card, { minor: 55 });
    expect(old.asked('energy.now')).toBe(0);
    expect(old.says(w.now.title)).toBe(false);
  });
});

describe('the setup', () => {
  it.each(FAKE_ENERGY_SETUP_STORIES)('draws every story: %s', async (story) => {
    const { until, says, screen } = await draw(story, page);
    await until(() => says(w.steps.equipment));
    expect(screen.texts().join(' ')).not.toMatch(/\{\w+\}|undefined/);
  });

  it('leads a new home part by part', async () => {
    const { until, says, press, saved, has } = await draw('fresh', page);
    await until(() => says('1 / 4'));
    expect(says(w.advice.later)).toBe(true);
    expect(has('energy-next')).toBe(false);
    await press(`${w.equipment.use}: Smart meter`);
    await until(() => saved().length === 1);
    await until(() => says(w.equipment.readsTitle));
    for (const step of [2, 3, 4]) {
      await press(w.next);
      await until(() => says(`${step} / 4`));
    }
    await press(w.done);
    await until(() => has('energy-next'));
    expect(has('energy-does')).toBe(false);
    expect(says(' / 4')).toBe(false);
  });

  it('saves a switch by itself', async () => {
    const { until, switches, flip, saved } = await draw('on', page);
    const cheap = w.functions.car_cheap.name;
    await until(() => switches().includes(cheap));
    await flip(cheap, false);
    await until(() => saved().length === 1);
    expect(saved()[0]).toEqual({ revision: 6, functions: { car_cheap: false } });
  });

  it('says what is advice in a home Home doesn’t steer', async () => {
    const { until, has, switches, says } = await draw('rehearsal', page);
    await until(() => has('energy-advises'));
    expect(has('energy-does')).toBe(false);
    await until(() => says(w.now.would.car.active));
    expect(says(w.advice.later)).toBe(true);
    expect(switches()).toContain(w.onAdvice);
    expect(switches()).not.toContain(w.on);
  });

  it('gives an admin the functions, and the owner’s decisions as text', async () => {
    const { until, switches, screen } = await draw('on', page, { as: 'admin' });
    await until(() => switches().length > 0);
    expect(switches()).not.toContain(w.functions.legionella.name);
    expect(switches()).not.toContain(w.on);
    expect(screen.all('TextInput')).toHaveLength(0);
  });

  it('opens at the unit it was sent to', async () => {
    const { until, says } = await draw('on', (box) => (
      <EnergySetupPage box={box} unit={FAKE_ENERGY_UNITS.charger} />
    ));
    await until(() => says(w.equipment.settingsTitle));
    expect(says(w.settings.maxA)).toBe(true);
  });
});
