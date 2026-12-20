import { Module } from 'node:module';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { channelFavourites, listedWhombat } from '@whombat/client/unified';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { RoleContext, type RoleView } from '../data/role';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { type AllData, type ChatList, useAllCounts, useAllData } from './dataContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = { id: 'cnv_private', unread: 2 };
const rooms = vi.fn(() => ({
  chat: null as typeof room | null,
  feedback: null as { unread: number } | null,
  known: false,
  error: new Error('offline') as Error | null,
}));
const shared = { id: 'cnv_shop', name: 'shop', unread: 4 };
const read = { data: { channels: [shared] }, isLoading: false, refetch: vi.fn() };
const rows = [{ rootId: 'msg_a', lastAt: '2026-12-11T09:00:00Z' }];
const boxes = [
  listedWhombat({ device: 'box-b', name: 'Studio', status: 'offline' }),
  listedWhombat({ device: 'box-a', name: 'Lab', status: 'open' }),
];
let account = 'acc_sam';
const saved = new Map<string, Record<string, string>>();

vi.mock('@whombat/client/react', () => ({
  useChatRooms: () => rooms(),
  useChannels: () => read,
  useHomeOverview: () => ({
    data: undefined,
    error: null,
    isPending: false,
    refetch: vi.fn(async () => ({})),
  }),
}));

vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq', timeZone: 'UTC', me: { accountId: account } }),
  useBurrowName: () => 'Lab',
  useNow: () => new Date('2026-12-11T10:00:00Z'),
}));

vi.mock('../data/secureBoxNative', () => ({
  deviceBox: () => ({
    load: async (scope: string) => saved.get(scope),
    update: async (scope: string, _key: string, change: (prev: unknown) => Record<string, string>) =>
      saved.set(scope, change(saved.get(scope))),
    onWipe: () => () => {},
  }),
}));
vi.mock('../data/useAgent', () => ({ useAgentWords: () => ({ name: 'Dusty' }) }));
vi.mock('../data/useThreadOpening', () => ({ usePrefetchThread: () => () => {} }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: 'en' }) }));
vi.mock('../screens/ChatInbox', () => ({
  useInboxRows: () => ({
    rows,
    listed: rows,
    threads: {
      hasMore: false,
      loadingMore: false,
      isLoading: false,
      error: null,
      read: { refetch: vi.fn() },
      loadMore: vi.fn(),
    },
  }),
  useInboxMarks: () => () => {},
}));
vi.mock('./host', () => ({
  useAllOn: () => true,
  useAllSnapshots: () => boxes,
}));
vi.mock('@react-navigation/native', () => ({ NavigationContext: {} }));
vi.mock('../navigation/hooks', () => ({}));
vi.mock('../managed/config', () => ({ UI_ORIGINS: [] }));
vi.mock('../data/MemberBurrow', () => ({}));
vi.mock('./scope', async (original) => ({
  ...(await original<object>()),
  useScopeValue: () => null,
}));

const { AllDataProvider, ChatCollect } = await import('./data');

describe('ChatCollect / ChatWaiting refetch', () => {
  it('refetches chats.list for the burrow when ChatWaiting.refetch is called after a failed room load', async () => {
    const qc = new QueryClient();
    const refetchSpy = vi.spyOn(qc, 'refetchQueries').mockResolvedValue();

    const reported: { current: ChatList | null } = { current: null };
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <ChatCollect
            device="box-a"
            scope={null}
            report={(_device, value) => {
              reported.current = value;
            }}
          />
        </QueryClientProvider>,
      );
    });

    expect(reported.current?.failed).toBe(true);
    expect(reported.current?.privateUnread).toBe(0);
    await reported.current?.refetch();
    expect(refetchSpy).toHaveBeenCalledWith({ queryKey: ['whombat', 'chats.list', { burrow: 'hq' }] });

    await act(async () => renderer.unmount());
  });
});

it('keeps every heading, counting Chat once in Private and Feedback only on the tab', async () => {
  const qc = new QueryClient();
  const owner: RoleView = { role: 'owner', access: null, admin: false };
  const admin: RoleView = { role: 'member', access: 'ask', admin: true };
  const peerId = 'peer-lab';
  const known = { orgId: 'org', peerId, enrolled: true };
  let live = true;
  let endpointId: string | null = 'phone';
  let data!: AllData;
  let badge: number | undefined;
  function List() {
    const current = useAllData();
    if (!current) throw Error('missing data');
    data = current;
    badge = useAllCounts()?.chat;
    return null;
  }
  const page = (role: RoleView) => {
    const connection = {
      status: 'open',
      info: {
        appliance: { id: peerId },
        account: { id: account },
        authzGeneration: 1,
        endpointId,
      },
    };
    const managed = {
      applianceId: 'box-a',
      appliancePeerId: peerId,
      connection,
      session: { state: () => (live ? connection : { status: 'closed' }) },
      whombats: { known: () => known },
      cacheScope: `org/${peerId}/${account}/1`,
    } as unknown as ManagedContextValue;
    return (
      <QueryClientProvider client={qc}>
        <ManagedContext.Provider value={managed}>
          <RoleContext.Provider value={role}>
            <AllDataProvider>
              <List />
            </AllDataProvider>
          </RoleContext.Provider>
        </ManagedContext.Provider>
      </QueryClientProvider>
    );
  };
  let renderer!: ReturnType<typeof create>;
  const show = async (role = owner) => act(async () => renderer.update(page(role)));
  const group = () => data.groups.groups.find((g) => g.device === 'box-a');
  const shortcuts = () => channelFavourites(data.groups.groups).map((r) => r.key);
  rooms.mockReturnValue({ chat: room, feedback: { unread: 3 }, known: true, error: null });
  // The Inbox loads this screen lazily through Metro's require, outside Vitest's module mocks.
  const load = Module.prototype.require;
  const lazy = vi.spyOn(Module.prototype, 'require').mockImplementation(function (this: Module, id: string) {
    if (id === '../screens/NeedsYouSheet') return { useNeedsYouPress: () => vi.fn() };
    return load.call(this, id);
  });
  try {
    await act(async () => {
      renderer = create(page(owner));
    });
    expect(data.groups.groups.map((g) => g.device)).toEqual(['box-b', 'box-a']);
    expect(data.groups.groups[0]?.privateRow).toBeUndefined();
    expect(group()?.privateRow?.unread).toBe(2);
    expect(data.chats.get('box-a')?.rows).toHaveLength(1);
    const press = data.channels.get('box-a')?.toggle;
    await act(async () => {
      press?.();
      press?.(null);
      press?.(shared.id);
    });
    expect(shortcuts()).toEqual(['box-a:private', 'box-a:cnv_shop']);
    expect(group()).toMatchObject({ collapsed: true, unread: 6 });
    expect(data.groups.unread).toBe(4);
    expect(badge).toBe(9);
    // A Whombat without a single channel or private thread still offers Private. A Feedback badge stays separate.
    read.data = { channels: [] };
    rooms.mockReturnValue({ chat: null, feedback: { unread: 3 }, known: true, error: null });
    await show();
    expect(group()?.rows).toHaveLength(0);
    expect(group()?.privateRow).toMatchObject({ favourite: true, unread: 0 });
    expect(group()?.unread).toBe(0);
    expect(badge).toBe(3);
    read.data = { channels: [shared] };
    rooms.mockReturnValue({ chat: room, feedback: { unread: 3 }, known: true, error: null });
    await show();
    rooms.mockClear();
    for (const role of [admin, { ...admin, admin: false }]) {
      await show(role);
      expect(data.chats.size).toBe(0);
      expect(group()?.privateRow).toBeUndefined();
      expect(shortcuts()).toEqual(['box-a:cnv_shop']);
      expect(badge).toBe(4);
      if (role.admin) await act(async () => data.channels.get('box-a')?.toggle(null));
    }
    expect(rooms).not.toHaveBeenCalled();
    await show();
    expect(group()?.privateRow?.favourite).toBe(true);
    live = false;
    await show();
    expect(data.chats.size).toBe(0);
    expect(data.channels.size).toBe(0);
    expect(group()?.privateRow).toBeUndefined();
    expect(shortcuts()).toEqual([]);
    live = true;
    endpointId = null;
    await show();
    expect(group()?.privateRow).toBeUndefined();
    expect(data.chats.size).toBe(0);
    endpointId = 'phone';
    account = 'acc_lee';
    await show();
    await act(async () => press?.(null));
    expect(group()?.privateRow?.favourite).toBe(false);
    expect(shortcuts()).toEqual([]);
    account = 'acc_sam';
    await show();
    expect(group()?.privateRow?.favourite).toBe(true);
    known.enrolled = false;
    await show();
    expect(group()?.privateRow).toBeUndefined();
  } finally {
    lazy.mockRestore();
    await act(async () => renderer?.unmount());
    qc.clear();
    rooms.mockReset();
    read.data = { channels: [shared] };
    saved.clear();
    account = 'acc_sam';
  }
});
