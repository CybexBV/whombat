import { chatWords, type InboxRow } from '@whombat/client';
import { channelGroups, channelGroupWords, listedWhombat } from '@whombat/client/unified';
import { createElement, type ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { RoleContext } from '../data/role';
import { mobileTranslator } from '../i18n/translate';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { BesideContext } from '../navigation/panes';
import { AllScrollPositions, scrollPositions } from '../navigation/scrollPlace';
import { renderOnPhone } from '../test/render';
import { ChatTab } from './AllChat';
import { type AllData, type ChannelList, type ChatList, DataContext, DrawerContext } from './dataContext';
import { threadHop } from './model';
import type { ScopeValue } from './scope';

const env = vi.hoisted(() => ({
  device: null as string | null,
  waiting: false,
  canStart: true,
  newChat: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('./host', () => ({ useAllOn: () => true }));
vi.mock('./privateChat', () => ({ usePrivateChat: () => env }));
vi.mock('./scope', () => ({
  RowScope: ({ children }: { children: ReactNode }) => children,
  sessionStillOpen: (box: ManagedContextValue, device: string) => box.applianceId === device,
}));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq' }),
  useNow: () => new Date(),
}));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate: env.navigate }) }));
vi.mock('../screens/ChatRoomScreen', () => ({
  ChatRoomScreen: ({ allList }: { allList: ReactNode }) => allList,
}));
vi.mock('../screens/ChatInbox', () => ({
  FilterBar: (props: object) => createElement('FilterBar', props),
  InboxRowView: (props: object) => createElement('Row', props),
  InboxEmpty: (props: object) => createElement('InboxEmpty', props),
}));
vi.mock('../ui/whombatButton', () => ({ useWhombatName: () => 'Studio', whombatAccentColor: () => '' }));
vi.mock('../ui/topRow', () => ({ TabTop: () => null }));
vi.mock('./ChatNavigation', () => ({ AllChatHeader: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/swipeRow', () => ({ closeSwipeRows: vi.fn() }));
vi.mock('../ui/nativeMenu', () => ({ hasNativeMenu: true }));

const root = 'msg_same';
const mounted = 'studio';
const managed = (device: string) =>
  ({
    applianceId: device,
    whombats: { known: () => undefined },
    cacheScope: `scope/${device}`,
  }) as unknown as ManagedContextValue;

function chat(device: string, unread: number, at: string): ChatList {
  const row = { rootId: root, unread, settleable: true } as InboxRow;
  return {
    device,
    rows: [{ row, at }],
    unread,
    privateUnread: unread,
    failed: false,
    loading: false,
    hasMore: true,
    scope:
      device === mounted
        ? null
        : ({ device, managed: managed(device), hop: vi.fn() } as unknown as ScopeValue),
    act: vi.fn(),
    prefetch: vi.fn(),
    loadMore: vi.fn(),
    refetch: vi.fn(async () => {}),
  };
}

async function start(locale = 'en') {
  env.newChat.mockClear();
  env.navigate.mockClear();
  const studio = chat(mounted, 1, '2026-12-10T09:00:00Z');
  const lab = chat('lab', 0, '2026-12-11T09:00:00Z');
  const channel: ChannelList = {
    device: mounted,
    channels: [],
    failed: false,
    loading: false,
    scope: null,
    refetch: vi.fn(async () => {}),
    toggle: vi.fn(),
  };
  const boxes = [
    listedWhombat({ device: mounted, name: 'Studio', status: 'open' }),
    listedWhombat({ device: 'lab', name: 'Lab', status: 'open' }),
    listedWhombat({ device: 'away', name: 'Workshop', status: 'offline' }),
  ];
  const positions = scrollPositions();
  const drawer = { expanded: false, privateBox: null, show: vi.fn() };
  const move = vi.fn();
  const phone = await renderOnPhone(null, {
    locale,
    nodeMock: ({ type }) => (type === 'FlatList' ? { scrollToOffset: move } : null),
  });
  const show = async (device: string | null, lists = [studio, lab], member = false, waiting = false) => {
    env.device = device;
    env.waiting = waiting;
    env.canStart = !member && !waiting;
    const data: AllData = {
      mounted,
      boxes,
      devices: boxes.map((b) => b.device),
      chats: new Map(lists.map((l) => [l.device, l])),
      channels: new Map([[mounted, channel]]),
      groups: channelGroups([channel]),
      inboxes: new Map(),
    };
    await phone.rerender(
      <AllScrollPositions.Provider value={positions}>
        <ManagedContext.Provider value={managed(mounted)}>
          <RoleContext.Provider
            value={
              member
                ? { role: 'member', admin: true, access: 'ask' }
                : { role: 'owner', admin: false, access: null }
            }
          >
            <DataContext.Provider value={data}>
              <BesideContext.Provider value={{ name: 'Thread', params: { messageId: root } }}>
                <DrawerContext.Provider value={drawer}>
                  <ChatTab />
                </DrawerContext.Provider>
              </BesideContext.Provider>
            </DataContext.Provider>
          </RoleContext.Provider>
        </ManagedContext.Provider>
      </AllScrollPositions.Provider>,
    );
  };
  const list = () => phone.all('FlatList')[0]?.props;
  const filters = () => phone.all('FilterBar')[0]?.props;
  const rows = () => phone.all('Row').map((r) => r.props);
  return { phone, show, list, filters, rows, move, studio, lab, channel, drawer, boxes };
}

it('limits rows, actions, paging, refresh and New chat to the selected assistant', async () => {
  const { phone, show, list, filters, rows, studio, lab, channel } = await start();
  try {
    await show(null);
    expect(list()?.ListHeaderComponent).toBeUndefined();
    expect(rows().map((r) => [r.whombat.device, r.selected])).toEqual([
      ['lab', false],
      [mounted, true],
    ]);
    expect(phone.texts().join(' ')).toContain('Workshop');
    const old = rows()[0];
    const pending = list();
    old?.onOpen(root);
    expect(lab.scope?.hop).toHaveBeenCalledWith(threadHop(root, chatWords('en').chat));
    list()?.onEndReached();
    expect(lab.loadMore).toHaveBeenCalledOnce();
    expect(studio.loadMore).toHaveBeenCalledOnce();
    await act(async () => list()?.refreshControl.props.onRefresh());
    expect(lab.refetch).toHaveBeenCalledOnce();
    expect(channel.refetch).toHaveBeenCalledOnce();
    await show(mounted);
    expect(rows().map((r) => r.whombat.device)).toEqual([mounted]);
    expect(filters()?.counts.unread).toBe(1);
    expect(phone.texts().join(' ')).not.toContain('Workshop');
    old?.onAct(root, 'settle');
    pending?.onEndReached();
    await act(async () => pending?.refreshControl.props.onRefresh());
    expect(lab.act).not.toHaveBeenCalled();
    const here = rows()[0];
    here?.onOpen(root);
    here?.onPressIn(root);
    here?.onAct(root, 'mark_read');
    expect(env.navigate).toHaveBeenCalledWith('Thread', expect.objectContaining({ messageId: root }));
    expect(studio.prefetch).toHaveBeenCalledWith(root);
    expect(studio.act).toHaveBeenCalledWith(root, 'mark_read');
    list()?.onEndReached();
    await act(async () => list()?.refreshControl.props.onRefresh());
    expect(studio.loadMore).toHaveBeenCalledTimes(2);
    expect(studio.refetch).toHaveBeenCalledTimes(2);
    expect(lab.loadMore).toHaveBeenCalledOnce();
    expect(lab.refetch).toHaveBeenCalledOnce();
    expect(channel.refetch).toHaveBeenCalledOnce();
    await phone
      .buttons()
      .find((b) => b.label === chatWords('en').newChat)
      ?.press();
    expect(env.newChat).toHaveBeenCalledOnce();
  } finally {
    await phone.unmount();
  }
});

it('drops a menu action when a list goes away and the same Whombat reconnects', async () => {
  const { phone, show, rows, studio, lab } = await start();
  try {
    await show(null);
    const old = rows()[0];
    await show(null, [studio]);
    const reconnected = chat('lab', 0, '2026-12-11T09:00:00Z');
    await show(null, [studio, reconnected]);
    old?.onAct(root, 'settle');
    expect(lab.act).not.toHaveBeenCalled();
    expect(reconnected.act).not.toHaveBeenCalled();
    rows()[0]?.onAct(root, 'settle');
    expect(reconnected.act).toHaveBeenCalledOnce();
  } finally {
    await phone.unmount();
  }
});

it('restores each list’s filter and waits for enough rows to restore its own offset across a hop', async () => {
  const { phone, list, show, filters, move, studio, lab } = await start();
  const scroll = (y: number) => list()?.onScroll({ nativeEvent: { contentOffset: { y } } });
  const layout = () => list()?.onLayout({ nativeEvent: { layout: { height: 600 } } });
  try {
    await show(null);
    await act(async () => filters()?.onChange('unread'));
    expect(list()?.data).toHaveLength(1);
    scroll(220);
    await show(mounted);
    expect(filters()?.filter).toBe('all');
    scroll(520);
    await phone.rerender(null);
    await show(null);
    expect(filters()?.filter).toBe('unread');
    layout();
    list()?.onContentSizeChange(400, 710);
    expect(move).not.toHaveBeenCalled();
    list()?.onContentSizeChange(400, 860);
    expect(move).toHaveBeenCalledWith({ offset: 220, animated: false });
    await show(mounted);
    layout();
    list()?.onContentSizeChange(400, 1000);
    expect(studio.loadMore).toHaveBeenCalledOnce();
    expect(lab.loadMore).not.toHaveBeenCalled();
    list()?.onContentSizeChange(400, 1160);
    expect(move).toHaveBeenLastCalledWith({ offset: 520, animated: false });
  } finally {
    await phone.unmount();
  }
});

it('waits for the selected source and retries just that Chat even while channels are loading', async () => {
  const { phone, show, studio, lab, channel } = await start();
  const { t } = mobileTranslator('en');
  const loading = () =>
    phone.all('View').some((v) => v.props.accessibilityLabel === t('screens.loading-the-threads'));
  try {
    await show(null, []);
    expect(loading()).toBe(true);
    expect(phone.texts()).not.toContain(t('chatRoom.chatCopy.failed'));
    channel.loading = true;
    await show(mounted, [lab]);
    expect(loading()).toBe(true);
    await show(mounted, [{ ...studio, rows: [], failed: true }, lab]);
    expect(loading()).toBe(false);
    expect(phone.texts()).toContain(t('chatRoom.chatCopy.failed'));
    await phone
      .buttons()
      .find((b) => b.label !== chatWords('en').newChat)
      ?.press();
    expect(studio.refetch).toHaveBeenCalledOnce();
    expect(lab.refetch).not.toHaveBeenCalled();
    expect(channel.refetch).not.toHaveBeenCalled();
    await show(mounted, [
      { ...studio, rows: [] },
      { ...lab, loading: true },
    ]);
    expect(phone.all('InboxEmpty')).toHaveLength(1);
  } finally {
    await phone.unmount();
  }
});

it('holds the Private list’s place without showing other chats or acting on old rows while reconnecting', async () => {
  const { phone, show, list, filters, rows, studio, lab, move } = await start();
  try {
    await show(mounted);
    await act(async () => filters()?.onChange('unread'));
    list()?.onScroll({ nativeEvent: { contentOffset: { y: 240 } } });
    const old = rows()[0];
    const oldList = list();
    await show(mounted, [lab], false, true);
    expect(rows()).toHaveLength(0);
    expect(phone.buttons().map((button) => button.label)).not.toContain(chatWords('en').newChat);
    old?.onAct(root, 'settle');
    oldList?.onEndReached();
    expect(studio.act).not.toHaveBeenCalled();
    expect(studio.loadMore).not.toHaveBeenCalled();
    await show(mounted);
    expect(filters()?.filter).toBe('unread');
    list()?.onLayout({ nativeEvent: { layout: { height: 600 } } });
    list()?.onContentSizeChange(400, 900);
    expect(move).toHaveBeenCalledWith({ offset: 240, animated: false });
  } finally {
    await phone.unmount();
  }
});

it('opens Channels for a member without offering private filters or a composer', async () => {
  const { phone, show, filters, drawer } = await start('nl');
  try {
    await show(null, [], true);
    expect(phone.texts()).toContain(channelGroupWords('nl').channels);
    expect(filters()).toBeUndefined();
    expect(phone.buttons().map((b) => b.label)).not.toContain(chatWords('nl').newChat);
    await phone
      .buttons()
      .find((b) => b.label === channelGroupWords('nl').channels)
      ?.press();
    expect(drawer.show).toHaveBeenCalledOnce();
  } finally {
    await phone.unmount();
  }
});

it('waits for a known owner’s list when the open Whombat is shared with the viewer', async () => {
  const { phone, show, boxes, rows } = await start();
  try {
    const lab = boxes.find((box) => box.device === 'lab');
    if (!lab) throw Error('missing Lab fixture');
    lab.viewerRole = 'owner';
    lab.status = 'connecting';
    await show(null, [], true);
    const { t } = mobileTranslator('en');
    expect(
      phone.all('View').some((v) => v.props.accessibilityLabel === t('screens.loading-the-threads')),
    ).toBe(true);
    expect(rows()).toHaveLength(0);
    expect(phone.buttons().map((b) => b.label)).not.toContain(chatWords('en').newChat);
  } finally {
    await phone.unmount();
  }
});
