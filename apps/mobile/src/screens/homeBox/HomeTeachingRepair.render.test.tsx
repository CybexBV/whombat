/**
 * Repairing a connector built on the Home box, and putting back a version that worked, on the phone (Home API 2.21):
 * Learning devices lists the connectors built for this home, a connector shows its versions, and a version goes back
 * only after the owner ticked what that does. An admin reads the same without the buttons.
 */
import {
  type HomeAppApi,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeLearningSettings } from './HomeTeaching';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../managed/openSignInPage', () => ({ openSignInPage: vi.fn(async () => {}) }));

const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };

// The design's made-up home: Home learned the AirGradient ONE, repaired it after a firmware change, and keeps 1.0.0.
const SINCE = '2026-12-01T09:00:00+01:00';
const REPAIRED = '2026-12-16T10:00:00+01:00';
const RESTORED = '2026-12-16T14:40:00+01:00';
const AIR_GRADIENT = {
  id: 'c-airgradient-one',
  version: '1.1.0',
  title: 'AirGradient ONE',
  brand: 'airgradient',
  runtime: 'profile',
  origin: 'this_home',
  state: 'reading',
  problem: null,
  devices: 1,
  actions: [
    {
      action: 'display_brightness',
      label: 'Display brightness',
      permission: 'ask',
      confirmedUses: 3,
      allowedOffered: true,
    },
  ],
  shared: false,
  since: REPAIRED,
};
const ANSWERS: Record<string, unknown> = {
  'builder.status': {
    learning: true,
    ai: { state: 'signed_in', provider: 'claude', method: 'subscription', account: null, since: SINCE },
    build: null,
    canCancel: false,
    cannot: null,
    client: null,
  },
  connectors: {
    connectors: [AIR_GRADIENT, { ...AIR_GRADIENT, id: 'c-wled', title: 'WLED light', origin: 'catalog' }],
    code: { used: 0, max: 8 },
  },
  'connectors.repair': {
    status: 'versions',
    connector: AIR_GRADIENT,
    retained: [
      {
        version: '1.0.0',
        runtime: 'profile',
        from: SINCE,
        until: REPAIRED,
        replacedBy: 'repair',
        knownGood: true,
        confirmed: 5760,
      },
    ],
    repair: null,
  },
};
const RESTORE_ANSWER = {
  status: 'restored',
  connector: { ...AIR_GRADIENT, version: '1.1.1', since: RESTORED },
  replaced: '1.1.0',
  from: '1.0.0',
  signedAt: RESTORED,
};

/** The made-up Home box at Home API 2.21, answering the learning calls as the contract's examples do. */
function hereFor(as: FakeHomePerson, calls: (call: string, input: unknown) => void) {
  const fake = createFakeHomeApp({ as, via: HOME_WHOMBAT });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state = opened.phase === 'open' ? { ...opened, api: { ...opened.api, minor: 21 } } : opened;
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.session);
  const app: HomeAppApi = {
    call: (async (call, input) => {
      calls(call, input);
      if (call === 'connectors.repair' && (input as { action: string }).action === 'restore')
        return RESTORE_ANSWER;
      return call in ANSWERS ? ANSWERS[call] : base.call(call, input);
    }) as HomeAppApi['call'],
  };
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
  return here;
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
  await screen.settle();
  return screen;
}

type Drawn = Awaited<ReturnType<typeof draw>>;
const button = (screen: Drawn, label: string | RegExp) =>
  screen.buttons().find((b) => (typeof label === 'string' ? b.label === label : label.test(b.label)));

describe('Repairing and putting back a connector on the phone', () => {
  it('lets the owner put back a version that worked, only after ticking what it does', async () => {
    const calls = vi.fn();
    const here = hereFor('owner', calls);
    const screen = await draw(here, <HomeLearningSettings here={here} />);
    await button(screen, 'Learning devices')?.press();
    await screen.settle();
    expect(screen.texts()).toContain('Built for this home');
    expect(screen.texts()).not.toContain('WLED light');
    await button(screen, /^AirGradient ONE, Version 1\.1\.0/)?.press();
    await screen.settle();
    expect(screen.texts()).toEqual(expect.arrayContaining(['Earlier versions', 'Worked well']));
    const putBack = button(screen, 'Put back version 1.0.0');
    expect(putBack?.disabled).toBe(false);
    await putBack?.press();
    await screen.settle();
    expect(screen.texts()).toContain('Put back version 1.0.0?');
    const restore = () => button(screen, 'Put back 1.0.0');
    expect(restore()?.disabled).toBe(true);
    const tick = screen.all('Pressable').find((node) => node.props.accessibilityRole === 'checkbox');
    expect(tick?.props.accessibilityState).toMatchObject({ checked: false });
    await act(async () => {
      tick?.props.onPress();
    });
    expect(restore()?.disabled).toBe(false);
    await restore()?.press();
    await screen.settle();
    expect(calls).toHaveBeenCalledWith('connectors.repair', {
      action: 'restore',
      connector: AIR_GRADIENT.id,
      version: '1.1.0',
      to: '1.0.0',
      understood: true,
    });
    expect(screen.texts().some((text) => text.includes('version 1.1.1'))).toBe(true);
    await screen.unmount();
  });

  it('shows an admin the versions without Repair or Put back', async () => {
    const calls = vi.fn();
    const here = hereFor('admin', calls);
    const screen = await draw(here, <HomeLearningSettings here={here} />);
    await button(screen, 'Learning devices')?.press();
    await screen.settle();
    await button(screen, /^AirGradient ONE/)?.press();
    await screen.settle();
    expect(screen.texts()).toContain('Earlier versions');
    expect(button(screen, /Put back/)).toBeUndefined();
    expect(button(screen, 'Repair')).toBeUndefined();
    expect(screen.texts().some((text) => text.includes('Only the owner'))).toBe(true);
    expect(calls.mock.calls.map(([call]) => call)).not.toContain('connectors.build.start');
    await screen.unmount();
  });
});
