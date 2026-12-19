/**
 * Ask on the phone under the person's assistant choice for the home (PAPP-18): the phone reads the choice where it is
 * kept (the Home box from Home API 2.47 for an owner, else this phone) and offers the hand-off to the website only
 * while it allows something on that page. Off, a choice the Home box hasn't answered, or a page the chosen assistant
 * may not help with shows no Ask; Skip for now and nothing chosen keep it. The address names the page alone.
 */
import {
  type HomeAskStart,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeHandoffWords,
  homePowers,
  homeQuestionWords,
  homeSessionApi,
  memoryHomeAgentLinkStore,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { type HomeDevice, HomeDeviceContext } from './device';
import { HomeAsk } from './HomeQuestion';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import { HomeWebHostProvider } from './questionHost';
import type { HomeWebOpener } from './questionHostWeb';
import { memoryHomeIdentityStore } from './stores';

const links = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./agentLinks', async (original) => {
  const real = await original<typeof import('./agentLinks')>();
  return { ...real, phoneHomeAgentLinks: () => links.current };
});
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/sheet', async () => {
  const { ScrollView } = await import('react-native');
  return {
    Sheet: ({ visible, children }: { visible: boolean; children?: ReactNode }) => (visible ? children : null),
    SheetScrollView: ScrollView,
    useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
  };
});

const w = homeQuestionWords('en');
const OFFICE = `12D3KooW${'Desk'.repeat(11)}`;
const PIN = {
  device: 'dev_office',
  appliance: OFFICE,
  account: 'acc_mara',
  assistant: 'prn_dusty',
  name: 'Office',
  assistantName: 'Dusty',
};
const READ = { read: true, suggest: false, control: false };
const SUGGEST = { read: true, suggest: true, control: false };
const DEVICE: HomeAskStart = { kind: 'device', device: 'kitchen-ceiling' };
const RULE: HomeAskStart = { kind: 'rule' };

function homeFor(minor?: number) {
  const fake = createFakeHomeApp({ as: 'owner', ...(minor !== undefined && { minor }) });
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
    role: 'owner',
    powers: homePowers('owner'),
    forget: () => {},
  };
  const call = fake.session.call as (name: string, input: unknown) => Promise<{ revision: string | null }>;
  return {
    fake,
    here,
    person: state.phase === 'open' ? state.you.person : '',
    /** The person's choice, written on another of their devices over what the Home box holds. */
    setElsewhere: async (choice: unknown) => {
      const { revision } = await call('assistant.choice', { action: 'read' });
      return call('assistant.choice', { action: 'set', revision, choice });
    },
  };
}

const device: HomeDevice = {
  own: memoryOwnHomeBoxStore(),
  identity: memoryHomeIdentityStore(),
  appVersion: 'test',
  phoneName: () => 'Phone',
  demo: null,
};
const opened: string[] = [];
const opener: HomeWebOpener = {
  platform: 'ios',
  browser: async (url) => {
    opened.push(url);
    return { type: 'cancel' };
  },
  system: async () => {},
  watch: () => ({ remove: () => {} }),
};

async function draw(home: ReturnType<typeof homeFor>, start: HomeAskStart, locale = 'en') {
  const screen = await renderOnPhone(
    <HomeDeviceContext.Provider value={device}>
      <HomeBoxHereProvider value={home.here}>
        <HomeWebHostProvider value={{ origin: 'https://app.whombat.com', opener }}>
          <HomeAsk start={start} />
        </HomeWebHostProvider>
      </HomeBoxHereProvider>
    </HomeDeviceContext.Provider>,
    { locale },
  );
  // The Home box answers the choice after a moment.
  for (let i = 0; i < 6; i++) await screen.settle();
  return screen;
}
const asks = (screen: Awaited<ReturnType<typeof draw>>, label = w.ask) =>
  screen.buttons().some((b) => b.label === label);

beforeEach(() => {
  links.current = memoryHomeAgentLinkStore();
  opened.length = 0;
});

describe('Ask on the phone under the person’s assistant choice', () => {
  it('hands only the page to the website while nothing is chosen, after the person read what happens there', async () => {
    const home = homeFor();
    const screen = await draw(home, DEVICE);
    const ask = screen.buttons().find((b) => b.label === w.ask);
    expect(ask).toBeDefined();
    await ask?.press();
    await screen.settle();
    const hw = homeHandoffWords('en');
    expect(screen.texts()).toContain(hw.private);
    expect(opened).toEqual([]);
    await screen
      .buttons()
      .find((b) => b.label === hw.open)
      ?.press();
    await screen.settle();
    expect(opened).toEqual([`https://app.whombat.com/homebox/${home.here.box}/devices/kitchen-ceiling`]);
    await screen.unmount();
  });

  it('offers no Ask once the assistant is off, or while the Home box hasn’t said what the choice is', async () => {
    const home = homeFor();
    await home.setElsewhere({ kind: 'off' });
    for (const start of [DEVICE, RULE]) {
      const screen = await draw(home, start);
      expect(asks(screen) || asks(screen, w.newRule), start.kind).toBe(false);
      await screen.unmount();
    }
    const silent = homeFor();
    const real = silent.fake.session.call.bind(silent.fake.session);
    vi.spyOn(silent.fake.session, 'call').mockImplementation(((name: string, input: unknown) =>
      name === 'assistant.choice'
        ? new Promise(() => {})
        : real(name as never, input as never)) as typeof silent.fake.session.call);
    const waiting = await draw(silent, DEVICE);
    expect(asks(waiting)).toBe(false);
    await waiting.unmount();
  });

  it('offers only what the chosen assistant may help with, in Dutch too', async () => {
    const home = homeFor();
    await home.setElsewhere({ kind: 'chosen', pin: PIN, rights: READ });
    const reading = await draw(home, DEVICE);
    expect(asks(reading)).toBe(true);
    await reading.unmount();
    const rule = await draw(home, RULE);
    expect(asks(rule, w.newRule)).toBe(false);
    await rule.unmount();
    await home.setElsewhere({ kind: 'chosen', pin: PIN, rights: SUGGEST });
    const nl = await draw(home, RULE, 'nl');
    expect(asks(nl, homeQuestionWords('nl').newRule)).toBe(true);
    await nl.unmount();
  });

  it('follows this phone’s own word where the Home box doesn’t keep the choice', async () => {
    const home = homeFor(46);
    const key = { home: home.here.box, person: home.person };
    const store = links.current as ReturnType<typeof memoryHomeAgentLinkStore>;
    store.put(key, { kind: 'off', at: '2026-12-19T10:00:00.000Z' });
    const off = await draw(home, DEVICE);
    expect(asks(off)).toBe(false);
    await off.unmount();
    store.put(key, { kind: 'skipped', at: '2026-12-19T10:00:00.000Z' });
    const skipped = await draw(home, DEVICE);
    expect(asks(skipped)).toBe(true);
    await skipped.unmount();
  });
});
