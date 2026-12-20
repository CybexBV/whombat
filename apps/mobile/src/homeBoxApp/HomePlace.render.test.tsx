import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import type { HomeDevice } from './device';
import { HomePlace } from './HomePlace';
import type { HomeOnlyRoute } from './homeOnly';

const page = vi.hoisted(() => ({
  focused: true,
  route: { name: 'HomeBox', params: { box: 'a', resume: true } } as HomeOnlyRoute,
  joined: 'first',
  load: vi.fn<() => Promise<HomeOnlyRoute | null>>(),
  save: vi.fn(),
  last: vi.fn(),
  dispatch: vi.fn(),
  setParams: vi.fn(),
}));
vi.mock('@react-navigation/native', () => ({
  useRoute: () => page.route,
  useIsFocused: () => page.focused,
  StackActions: { push: (name: string, params: object) => ({ name, params }) },
}));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({
    isFocused: () => page.focused,
    dispatch: page.dispatch,
    setParams: page.setParams,
  }),
}));
vi.mock('../managed/lastBox', () => ({ notePhoneLastBox: page.last }));
vi.mock('./startCache', () => ({ loadHomePlace: page.load, saveHomePlace: page.save }));

describe('resuming a home on the phone', () => {
  const device = {
    own: { list: () => [{ box: 'a', joined: page.joined }] },
    identity: { get: async () => ({ peerId: 'phone' }) },
  } as unknown as HomeDevice;
  const room = { name: 'HomeRoom', params: { homeBox: 'a', room: 'kitchen' } } as const;
  let screen: ReactTestRenderer | null;
  async function draw(person: string | null) {
    const node = <HomePlace box="a" person={person} device={device} />;
    await act(async () => {
      if (screen) screen.update(node);
      else screen = create(node);
    });
  }
  beforeEach(() => {
    vi.clearAllMocks();
    page.focused = true;
    page.joined = 'first';
    page.route = { name: 'HomeBox', params: { box: 'a', resume: true } };
  });
  afterEach(async () => {
    await act(async () => screen?.unmount());
    screen = null;
  });
  it('resumes only after the person is known and leaves an explicit tab choice alone', async () => {
    page.load.mockResolvedValue(room);
    await draw(null);
    expect(page.load).not.toHaveBeenCalled();
    await draw('member');
    const viewer = JSON.stringify(['phone', 'first', 'member']);
    expect(page.load).toHaveBeenCalledWith('a', viewer);
    expect(page.dispatch).toHaveBeenCalledWith(room);
    expect(page.setParams).toHaveBeenCalledWith({ resume: false });
    page.route = { name: 'HomeBox', params: { box: 'a', tab: 'activity' } };
    await draw('member');
    expect(page.save).toHaveBeenCalledWith('a', viewer, page.route);
    expect(page.load).toHaveBeenCalledOnce();
  });
  it.each(['left', 'rejoined'])('drops the pending read when the viewer has %s', async (when) => {
    const pending = deferred<HomeOnlyRoute>();
    page.load.mockImplementation(() => pending.promise);
    await draw('member');
    expect(page.load).toHaveBeenCalledOnce();
    if (when === 'left') page.focused = false;
    else page.joined = 'second';
    await act(async () => pending.resolve(room));
    expect(page.dispatch).not.toHaveBeenCalled();
    expect(page.setParams).not.toHaveBeenCalled();
  });
});
