import { StackRouter } from '@react-navigation/routers';
import type { PushOpen } from '@whombat/client/managed';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { knownPushRefs, targetRefKey } from '../push/knownRefs';
import { deferred } from '../test/deferred';
import { SCREEN_IDS } from './routes';
import { usePushTaps } from './usePushTaps';

const phone = vi.hoisted(() => ({
  active: 'active',
  listeners: new Set<(next: string) => void>(),
  managed: null as unknown,
  owner: true,
  resolve: vi.fn<() => Promise<PushOpen>>(),
  bootstrap: () => ({ sidebar: { dms: [], branchRooms: [] } }),
  root: vi.fn(),
  reset: vi.fn(),
}));
vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return phone.active;
    },
    addEventListener(_type: string, listener: (next: string) => void) {
      phone.listeners.add(listener);
      return { remove: () => phone.listeners.delete(listener) };
    },
  },
}));
vi.mock('@react-navigation/native', () => ({
  getStateFromPath: (path: string) =>
    path.startsWith('/needs-you/')
      ? {
          routes: [
            {
              name: 'NeedsYouItem',
              params: { itemId: decodeURIComponent(path.split('/')[2] ?? ''), decide: 'approve' },
            },
          ],
        }
      : null,
}));
vi.mock('@whombat/client/managed', () => ({ resolvePushRef: phone.resolve }));
vi.mock('../managed/context', () => ({ useManaged: () => phone.managed }));
vi.mock('../data/role', () => ({ useIsOwner: () => phone.owner }));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq', currentBootstrap: phone.bootstrap }),
}));
vi.mock('../i18n', () => ({ useMobileT: () => ({ t: () => 'Back' }) }));
vi.mock('./hooks', () => ({
  APP_ORIGINS: ['https://app.example.com'],
  navigationRef: { isReady: () => true, getRootState: phone.root, resetRoot: phone.reset },
}));

const options = {
  routeNames: ['Tabs', 'Thread', 'Approval', 'NeedsYouItem', 'Whombat'],
  routeParamList: {},
  routeGetIdList: SCREEN_IDS as never,
};
const router = StackRouter({});
const opened = {
  status: 'open',
  info: { account: { id: 'local' }, appliance: { id: 'peer' }, authzGeneration: 1, endpointId: 'endpoint' },
};
const ref = 'n'.repeat(22);
function visit() {
  return {
    phase: 'pending',
    tap: { ref, kind: 'message' },
    target: { peerId: 'peer', accountId: 'local' },
    close: vi.fn(),
    back: vi.fn(),
    show: vi.fn(),
  };
}

describe('opening a notification above the phone stack', () => {
  let state: ReturnType<typeof router.getInitialState>;
  let rendered: ReactTestRenderer | null;
  let changed: () => void;
  let connection = opened;
  let current = visit();
  const session = { state: () => connection };
  function App({ ready }: { ready: boolean }) {
    changed = usePushTaps(ready);
    return null;
  }
  async function draw(ready = true) {
    phone.managed = { connection, session, visit: current, cacheScope: 'org/peer/local/1' };
    await act(async () => {
      if (rendered) rendered.update(<App ready={ready} />);
      else rendered = create(<App ready={ready} />);
    });
  }
  const foreground = async () =>
    act(async () => {
      phone.active = 'active';
      for (const change of phone.listeners) change('active');
    });
  beforeEach(() => {
    vi.clearAllMocks();
    knownPushRefs.clear();
    phone.active = 'active';
    phone.owner = true;
    current = visit();
    connection = opened;
    state = router.getInitialState(options);
    phone.root.mockImplementation(() => state);
    phone.reset.mockImplementation((payload) => {
      const updated = router.getStateForAction(state, { type: 'RESET', payload }, options);
      if (!updated) throw Error('rejected reset');
      state = updated as typeof state;
    });
  });
  afterEach(async () => {
    await act(async () => rendered?.unmount());
    rendered = null;
  });

  it('waits for the foreground, session and navigator, opens a member’s exact reply, and preserves both route keys on Back', async () => {
    phone.owner = false;
    phone.active = 'background';
    connection = { ...opened, status: 'reconnecting' };
    state = router.getStateForAction(
      state,
      { type: 'NAVIGATE', payload: { name: 'Thread', params: { messageId: 'msg_root' } } },
      options,
    ) as typeof state;
    const before = state.routes;
    phone.resolve.mockResolvedValue({
      to: 'link',
      burrow: 'hq',
      link: {
        type: 'message',
        in: { type: 'chat', id: 'cnv_channel' },
        messageId: 'msg_reply',
        threadRootId: 'msg_root',
      },
    });
    await draw(false);
    await draw();
    expect(phone.resolve).not.toHaveBeenCalled();
    connection = opened;
    await draw();
    expect(phone.resolve).not.toHaveBeenCalled();
    await foreground();
    expect(phone.resolve).toHaveBeenCalledWith(session, ref);
    expect(state.routes.slice(0, 2)).toEqual(before);
    expect(state.routes.at(-1)).toMatchObject({
      name: 'Thread',
      params: { messageId: 'msg_root', anchor: 'msg_reply' },
    });
    expect(state.routes.at(-1)?.key).not.toBe(before.at(-1)?.key);
    expect(current.show).toHaveBeenCalledWith('opened');
    changed();
    expect(current.back).not.toHaveBeenCalled();
    state = router.getStateForAction(state, { type: 'POP', payload: { count: 1 } }, options) as typeof state;
    changed();
    expect(current.back).toHaveBeenCalledOnce();
    expect(state.routes).toEqual(before);
  });

  it('shows the specific approval after retry and never guesses a newest unread item', async () => {
    phone.resolve
      .mockResolvedValueOnce({ to: 'inbox', missing: false })
      .mockResolvedValueOnce({ to: 'link', burrow: 'hq', link: { type: 'approval', number: 25 } });
    await draw();
    expect(current.show).toHaveBeenCalledWith('offline');
    expect(phone.reset).not.toHaveBeenCalled();
    current = { ...current };
    await draw();
    expect(state.routes.at(-1)).toMatchObject({ name: 'Approval', params: { number: 25 } });
    expect(phone.resolve).toHaveBeenCalledTimes(2);
  });

  it('opens the exact issue through its own address, ignoring an action and another person’s cached answer', async () => {
    knownPushRefs.set(targetRefKey('org/peer/other/1', ref), {
      burrow: 'hq',
      link: { type: 'approval', number: 7 },
    });
    phone.resolve.mockResolvedValue({
      to: 'link',
      burrow: 'hq',
      link: { type: 'external', url: '/needs-you?item=hosts.alert%3Aal_1' },
    });
    await draw();
    expect(state.routes.at(-1)?.name).toBe('NeedsYouItem');
    expect(state.routes.at(-1)?.params).toEqual({ itemId: 'hosts.alert:al_1' });
  });

  it('drops a mismatched account before resolving and refuses an answer from an old permission generation', async () => {
    connection = { ...opened, info: { ...opened.info, account: { id: 'other' } } };
    await draw();
    expect(current.close).toHaveBeenCalledOnce();
    expect(phone.resolve).not.toHaveBeenCalled();
    const waiting = deferred<PushOpen>();
    phone.resolve.mockImplementationOnce(() => waiting.promise);
    connection = opened;
    current = visit();
    await draw();
    connection = { ...opened, info: { ...opened.info, authzGeneration: 2 } };
    await act(async () =>
      waiting.resolve({ to: 'link', burrow: 'hq', link: { type: 'approval', number: 2 } }),
    );
    expect(knownPushRefs.size).toBe(0);
    expect(phone.reset).not.toHaveBeenCalled();
  });

  it.each<PushOpen>([
    { to: 'inbox', missing: true },
    { to: 'by_kind' },
    { to: 'link', burrow: 'hq', link: { type: 'external', url: 'https://example.com/needs-you/issue' } },
    { to: 'link', burrow: 'other', link: { type: 'approval', number: 77 } },
  ])('does not navigate on a missing, unsafe or unrelated answer %j', async (answer) => {
    phone.resolve.mockResolvedValue(answer);
    await draw();
    expect(current.show).toHaveBeenCalledWith('missing');
    expect(phone.reset).not.toHaveBeenCalled();
  });
});
