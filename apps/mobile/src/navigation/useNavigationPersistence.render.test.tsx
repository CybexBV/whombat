import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TABS } from '../data/shell';
import type { NavigationStateLike, SavedNavigation } from './persist';
import { ScrollPositions, useScrollPlace } from './scrollPlace';
import { useNavigationPersistence } from './useNavigationPersistence';

const phone = vi.hoisted(() => ({
  writes: new Map<string, SavedNavigation>(),
  wiped: new Set<() => void>(),
  changes: new Set<(state: string) => void>(),
  state: { routes: [] } as NavigationStateLike,
  url: null as string | null,
}));
vi.mock('./launch', () => ({ initialNavigationUrl: async () => phone.url, navigationStarted: vi.fn() }));
vi.mock('./hooks', () => ({
  navigationRef: {
    isReady: () => true,
    getRootState: () => phone.state,
    getCurrentRoute: () => phone.state.routes.at(-1),
  },
}));
vi.mock('../data/secureBoxNative', () => ({
  deviceBox: () => ({
    load: async (scope: string) => phone.writes.get(scope),
    save: async (scope: string, _key: string, nav: SavedNavigation) => phone.writes.set(scope, nav),
    onWipe: (f: () => void) => {
      phone.wiped.add(f);
      return () => phone.wiped.delete(f);
    },
  }),
}));
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, f: (state: string) => void) => {
      phone.changes.add(f);
      return { remove: () => phone.changes.delete(f) };
    },
  },
}));
vi.mock('@react-navigation/native', () => ({ StackActions: { popToTop: vi.fn() } }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: 'en' }) }));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq', currentBootstrap: () => ({ sidebar: { dms: [], branchRooms: [] } }) }),
}));

describe('where the phone was before opening another Whombat', () => {
  let view: ReturnType<typeof useNavigationPersistence>;
  let list: ReturnType<typeof useScrollPlace>;
  let screen: ReactTestRenderer | null = null;
  const tabs = { name: 'Tabs', state: { index: 1, routes: TABS.map((name) => ({ name })) } };
  const room = { name: 'Thread', params: { messageId: 'msg_a' } };
  const original = { index: 1, routes: [tabs, room] };
  const qc = new QueryClient();
  function List({ linked }: { linked: boolean }) {
    list = useScrollPlace('thread/msg_a', linked);
    return null;
  }
  function Navigator({ scope, person, linked }: { scope: string; person: string; linked: boolean }) {
    view = useNavigationPersistence(scope, true, person, TABS);
    return view.ready ? (
      <ScrollPositions.Provider value={view.positions}>
        <List linked={linked} />
      </ScrollPositions.Provider>
    ) : null;
  }
  async function show(scope: string, person = 'viewer', linked = false) {
    const next = (
      <QueryClientProvider client={qc}>
        <Navigator key={scope + person} scope={scope} person={person} linked={linked} />
      </QueryClientProvider>
    );
    await act(async () => {
      if (screen) screen.update(next);
      else screen = create(next);
    });
    expect(view.ready).toBe(true);
  }
  beforeEach(() => {
    phone.state = original;
    phone.writes.clear();
    phone.url = null;
  });
  afterEach(async () => {
    await act(async () => screen?.unmount());
    screen = null;
    qc.clear();
  });
  it('flushes before switching even when the shared ref already points to the new box, restoring the former tab, thread and scroll', async () => {
    await show('A');
    view.onReady();
    list.record(340);
    phone.state = { routes: [tabs, { name: 'Approval', params: { number: 24 } }] };
    await show('B');
    expect(view.initialState).toBeUndefined();
    expect(list.pending()).toBe(false);
    view.onReady();
    await show('A');
    expect(view.initialState).toEqual(original);
    expect(phone.writes.get('B')?.state.routes.at(-1)?.name).toBe('Approval');
    const move = vi.fn();
    expect(list.sized(100, move)).toBe(false);
    list.record(0);
    expect(list.sized(1700, move)).toBe(true);
    expect(move).toHaveBeenCalledWith(340);
    expect(list.sized(1800, move)).toBe(false);
  });
  it('saves on background, omits temporary notification pages, and cannot rewrite the place after a wipe', async () => {
    await show('A');
    view.onReady();
    phone.state = {
      routes: [...original.routes, { key: 'push-1', name: 'Approval', params: { number: 30 } }],
    };
    view.onStateChange();
    list.record(450);
    for (const change of phone.changes) change('background');
    expect(phone.writes.get('A')?.state.routes.map((r) => r.name)).toEqual(['Tabs', 'Thread']);
    expect(phone.writes.get('A')?.scroll).toEqual({ 'thread/msg_a': 450 });
    for (const wipe of phone.wiped) wipe();
    phone.writes.clear();
    view.onStateChange();
    await show('B');
    expect(phone.writes.has('A')).toBe(false);
  });
  it('applies no old place for another person or over an explicit launch link', async () => {
    await show('A');
    view.onReady();
    list.record(67);
    await show('A', 'second-person');
    expect(view.initialState).toBeUndefined();
    expect(list.pending()).toBe(false);
    phone.url = 'whombat://approvals/8';
    await show('A');
    expect(view.initialState).toBeUndefined();
    expect(list.pending()).toBe(false);
  });
  it('discards mixed list offsets from an older box record and keeps its thread position', async () => {
    phone.writes.set('A', {
      v: 1,
      savedAt: Date.now(),
      burrow: 'hq',
      person: 'viewer',
      state: original,
      scroll: { 'all/chat/all': 90, 'all/inbox': 120, 'thread/msg_a': 225 },
    });
    await show('A');
    expect(view.positions.snapshot()).toEqual({ 'thread/msg_a': 225 });
    view.onReady();
    await show('B');
    expect(phone.writes.get('A')?.scroll).toEqual({ 'thread/msg_a': 225 });
  });
  it('keeps a deliberate message jump or drag ahead of the old scroll position', async () => {
    await show('A');
    view.onReady();
    list.record(245);
    await show('B');
    await show('A', 'viewer', true);
    expect(list.pending()).toBe(false);
    await show('A');
    expect(list.pending()).toBe(false);
    await show('B');
    await show('A');
    expect(list.pending()).toBe(true);
    list.drag();
    expect(list.sized(850, vi.fn())).toBe(false);
  });
});
