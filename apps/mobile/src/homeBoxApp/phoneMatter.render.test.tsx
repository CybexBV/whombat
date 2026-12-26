/** A new Matter device set up with the phone, from the Matter page to the Home box, with the system's part scripted. */
import { homeDeviceSetupWords, homeEverydayWords, homePhoneMatterWords } from '@whombat/client/home-box-app';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneMatterEnd, PhoneMatterStatus } from '../../modules/whombat-matter';
import { AddDeviceFlow } from '../screens/homeBox/HomeAddDevice';
import { renderOnPhone } from '../test/render';
import type { HomeBoxHere } from './here';
import { startPhoneMatter } from './phoneMatter';

const nav = vi.hoisted(() => ({ dispatch: vi.fn(), navigate: vi.fn() }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../managed/QrScanner', () => ({ QrScanner: () => null }));
vi.mock('../screens/homeBox/DeviceGuide', () => ({ DeviceGuide: () => null }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../data/toast', () => ({ showToast: toast }));

type SetUp = (options: { add: (code: string) => Promise<boolean> }) => Promise<PhoneMatterEnd>;
const phone = vi.hoisted(() => ({ status: 'ready' as string, setUp: (async () => {}) as unknown }));
vi.mock('../../modules/whombat-matter', () => ({
  phoneMatterStatus: async () => phone.status as PhoneMatterStatus,
  setUpWithPhone: (options: unknown) => (phone.setUp as (o: unknown) => unknown)(options),
}));

const CODE = 'MT:Y.K9042C00KA0648G00';
const o = { locale: 'en', now: new Date('2026-12-16T14:20:00Z'), timeZone: 'Europe/Amsterdam' };
const w = homePhoneMatterWords('en');
const m = homeDeviceSetupWords('en').matter;
const lamp = { id: 'dev_lamp', name: 'Matter lamp' };

/** A Home box whose session can drop and come back. */
function home(commission: () => Promise<unknown> = async () => ({ device: lamp })) {
  const listeners = new Set<() => void>();
  const open = { phase: 'open', you: { person: 'per_1' } };
  let state: object = open;
  const calls: [string, Record<string, unknown>][] = [];
  const call = vi.fn((name: string, input: Record<string, unknown>) => {
    if (name === 'matter.commission' || name === 'devices.update') calls.push([name, { ...input }]);
    if (name === 'matter.commission') return commission();
    if (name === 'devices.update') return Promise.resolve({});
    return new Promise(() => {});
  });
  const here = {
    box: 'box_1',
    name: 'Canal house',
    api: { call: () => new Promise(() => {}) },
    app: { call },
    connection: {
      onLive: () => () => {},
      state: () => state,
      retry: vi.fn(),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    state: open,
    powers: { setUp: true, decide: true },
  } as unknown as HomeBoxHere;
  const go = (next: object) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return { here, calls, go, open };
}
const page = (here: HomeBoxHere) =>
  renderOnPhone(<AddDeviceFlow here={here} o={o} flow={{ kind: 'matter' }} close={() => {}} />);
type Screen = Awaited<ReturnType<typeof page>>;
const press = async (screen: Screen, label: string) => {
  await screen
    .buttons()
    .find((b) => b.label === label)
    ?.press();
  await screen.settle();
};
const labels = (screen: Screen) => screen.buttons().map((b) => b.label);

beforeEach(() => {
  phone.status = 'ready';
});
afterEach(() => {
  toast.mockReset();
});

describe('a new Matter device with the phone', () => {
  it('gives the phone’s code to the Home box and shows the device under its new name', async () => {
    const { here, calls } = home();
    let done: (end: PhoneMatterEnd) => void = () => {};
    phone.setUp = (async ({ add }) => {
      await add(CODE);
      return new Promise((resolve) => (done = resolve));
    }) satisfies SetUp;
    const screen = await page(here);
    await screen.settle();
    expect(labels(screen)).toEqual(expect.arrayContaining([w.start, m.scan, m.start]));
    await press(screen, w.start);
    expect(calls).toEqual([['matter.commission', { code: CODE }]]);
    expect(screen.texts().join('\n')).toContain('Matter lamp was added.');
    await act(async () => done({ end: 'added', name: 'Reading lamp' }));
    await screen.settle();
    expect(calls.at(-1)).toEqual(['devices.update', { device: 'dev_lamp', name: 'Reading lamp' }]);
    expect(screen.texts().join('\n')).toContain('Reading lamp was added.');
    expect(toast).not.toHaveBeenCalled();
    expect(JSON.stringify(screen.texts())).not.toContain(CODE);
    await screen.unmount();
  });

  it('keeps the way with a code on a phone that can’t do it', async () => {
    phone.status = 'unavailable';
    const screen = await page(home().here);
    await screen.settle();
    expect(labels(screen)).not.toContain(w.start);
    expect(labels(screen)).toEqual(
      expect.arrayContaining([m.scan, m.start, homeEverydayWords('en').matter.open]),
    );
    await screen.unmount();
    phone.status = 'update';
    const old = await page(home().here);
    await old.settle();
    expect(old.texts().join('\n')).toContain(w.update);
    expect(labels(old)).toContain(m.scan);
    await old.unmount();
  });

  it('says why the phone stopped, and offers both ways again', async () => {
    const { here, calls } = home();
    phone.setUp = (async () => ({ end: 'stopped', why: 'thread' })) satisfies SetUp;
    const screen = await page(here);
    await screen.settle();
    await press(screen, w.start);
    expect(screen.texts().join('\n')).toContain(w.stops.thread);
    expect(labels(screen)).toEqual(expect.arrayContaining([w.again, m.scan]));
    expect(calls).toEqual([]);
    await screen.unmount();
  });

  it('waits for a session that dropped meanwhile, and gives up for another person', async () => {
    const { here, calls, go, open } = home();
    phone.setUp = (async ({ add }) => {
      go({ phase: 'connecting' });
      const added = add(CODE);
      expect(calls).toEqual([]);
      go(open);
      return (await added) ? { end: 'added', name: null } : { end: 'refused' };
    }) satisfies SetUp;
    // No page: the connector page was drawn again when the session dropped.
    await startPhoneMatter(here, { name: 'Hall' }, 'en');
    expect(calls).toEqual([['matter.commission', { code: CODE, name: 'Hall' }]]);
    expect(toast).toHaveBeenCalledExactlyOnceWith('Matter lamp was added.');

    toast.mockReset();
    const second = home();
    phone.setUp = (async ({ add }) => {
      second.go({ phase: 'open', you: { person: 'per_2' } });
      return (await add(CODE)) ? { end: 'added', name: null } : { end: 'refused' };
    }) satisfies SetUp;
    await startPhoneMatter(second.here, {}, 'en');
    expect(second.calls).toEqual([]);
    expect(toast).toHaveBeenCalledExactlyOnceWith(w.stops.offline);
  });

  it('continues with the device guide after the page remounts during setup', async () => {
    const { here, calls } = home();
    let finish: (end: PhoneMatterEnd) => void = () => {};
    phone.setUp = (async ({ add }) => {
      await add(CODE);
      return new Promise((resolve) => (finish = resolve));
    }) satisfies SetUp;
    const setup = startPhoneMatter(here, {}, 'en');
    const screen = await page(here);
    await screen.settle();
    await act(async () => {
      finish({ end: 'added', name: null });
      await setup;
    });
    expect(screen.texts().join(' ')).toContain('Matter lamp was added.');
    expect(calls.map((c) => c[0])).toEqual(['matter.commission']);
    await screen.unmount();
  });

  it('never applies a late system name after the user has changed', async () => {
    const { here, calls, go } = home();
    phone.setUp = (async ({ add }) => {
      await add(CODE);
      go({ phase: 'open', you: { person: 'per_2' } });
      return { end: 'added', name: 'Private room' };
    }) satisfies SetUp;
    await startPhoneMatter(here, {}, 'en');
    expect(calls.map((c) => c[0])).toEqual(['matter.commission']);
    expect(toast).toHaveBeenCalledExactlyOnceWith(w.stops.offline);
  });

  it('says it couldn’t reach the Home box when the session stays away', async () => {
    const { here, calls, go } = home();
    phone.setUp = (async ({ add }) => {
      go({ phase: 'connecting' });
      return (await add(CODE)) ? { end: 'added', name: null } : { end: 'refused' };
    }) satisfies SetUp;
    await startPhoneMatter(here, {}, 'en', 1);
    expect(calls).toEqual([]);
    expect(toast).toHaveBeenCalledExactlyOnceWith(w.stops.offline);
  });
});
