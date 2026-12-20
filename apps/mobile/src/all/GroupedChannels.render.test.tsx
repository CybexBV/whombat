import { QueryClient } from '@tanstack/react-query';
import { useWhombat } from '@whombat/client/react';
import { channelGroupWords, channelPrefsKey, parseChannelPrefs } from '@whombat/client/unified';
import { DEFAULT_PREFERENCES, type Membership, type MeResponse } from '@whombat/core';
import { SEED_NOW } from '@whombat/fixtures';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { MemberBurrow } from '../data/MemberBurrow';
import { RoleContext } from '../data/role';
import { DEMO_ACCOUNT, demoClient } from '../demo/session';
import { createChannelFixtures } from '../fixtures/channels';
import { mobileTranslator } from '../i18n/translate';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { BesideContext } from '../navigation/panes';
import { ScrollPositions, scrollPositions } from '../navigation/scrollPlace';
import { FeedbackScreen, NewChatScreen } from '../screens/ChatRoomScreen';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { AppFrame } from '../ui/screenShape';
import { ChatTab } from './AllChat';
import { AllDataProvider } from './data';
import { useAllCounts } from './dataContext';
import { channelHop } from './model';

const env = vi.hoisted(() => ({
  saved: new Map<string, Record<string, string>>(),
  setParams: vi.fn(),
  dispatch: vi.fn(),
  width: 669,
  room: undefined as string | undefined,
  mode: { on: true, hop: vi.fn(), scopeOf: vi.fn() },
  boxes: [
    { device: 'a', name: 'Studio', status: 'open', viewerRole: 'member', burrowSlug: 'hq' },
    { device: 'b', name: 'Workshop', status: 'open', viewerRole: 'member', burrowSlug: 'hq' },
  ],
}));
vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  useWindowDimensions: () => ({ width: env.width, height: 951, scale: 3, fontScale: 1 }),
}));
vi.mock('./host', () => ({
  useAllOn: () => true,
  useAllWhombats: () => env.mode,
  useAllSnapshots: () => env.boxes,
}));
vi.mock('@react-navigation/native', async () => {
  const { createContext, useContext } = await import('react');
  const NavigationContext = createContext({ setParams: env.setParams });
  return {
    NavigationContext,
    StackActions: { popToTop: () => ({ type: 'POP_TO_TOP' }) },
    useNavigation: () => useContext(NavigationContext),
    useRoute: () => ({ params: { room: env.room } }),
    useFocusEffect: vi.fn(),
  };
});
vi.mock('../data/secureBoxNative', () => ({
  deviceBox: () => ({
    load: async (key: string) => env.saved.get(key) ?? null,
    update: async (
      scope: string,
      _name: string,
      change: (saved: Record<string, string> | null) => Record<string, string>,
    ) => env.saved.set(scope, change(env.saved.get(scope) ?? null)),
    onWipe: () => () => {},
  }),
}));
vi.mock('../managed/config', () => ({ UI_ORIGINS: [] }));
vi.mock('../navigation/hooks', () => ({
  openHref: vi.fn(),
  useAppNavigation: () => ({ setParams: env.setParams, dispatch: env.dispatch, addListener: vi.fn() }),
}));
vi.mock('../navigation/tabAgain', () => ({ useTabPressedAgain: vi.fn() }));
vi.mock('../navigation/ViewingReport', () => ({ useShowsConversation: vi.fn() }));
vi.mock('../data/useWebUrl', () => ({ useWebUrl: () => () => null }));
vi.mock('../data/useMarkRoomRead', () => ({ useMarkRoomRead: vi.fn() }));
vi.mock('../screens/ChatInbox', () => ({
  ChatInbox: ({ conversationId }: { conversationId: string }) => <Text>{conversationId}</Text>,
  InboxEmpty: () => null,
}));
vi.mock('../screens/ChatView', () => ({ ChatView: ({ inbox }: { inbox: ReactNode }) => inbox }));
vi.mock('../screens/ChannelSheets', () => ({ ChannelMenuSheet: () => null }));
vi.mock('../avatars/Avatars', () => ({ WhombatAvatar: () => null }));
vi.mock('../avatars/DustyFigure', () => ({}));
vi.mock('../ui/headers', () => ({
  LARGE_TITLE_LEFT: 16,
  Screen: View,
  LinedHeader: View,
  BackButton: ({ onPress }: { onPress: () => void }) => (
    <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onPress} />
  ),
  ListToggleButton: () => null,
  useScreenReach: () => 0,
}));
vi.mock('../ui/whombatButton', () => ({ useWhombatName: () => 'Studio', whombatAccentColor: () => '' }));
vi.mock('../ui/job', () => ({}));
vi.mock('../ui/sheet', () => ({}));
vi.mock('../ui/clipboard', () => ({}));
vi.mock('../ui/roomList', () => ({}));
vi.mock('../ui/nativeMenu', () => ({ hasNativeMenu: true }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/newChatButton', () => ({ NEW_CHAT_BUTTON: 44, NEW_CHAT_BUTTON_EDGE: 8 }));
vi.mock('../ui/topRow', () => ({ TAB_TOP_HEIGHT: 52, TabTop: () => null }));
vi.mock('../ui/chat', () => ({ useReducedMotion: () => true }));
vi.mock('../ui/slideOver', () => ({
  SlideOver: ({ under, over }: { under: ReactNode; over: ReactNode }) => (
    <>
      {under}
      {over}
    </>
  ),
}));
vi.mock('../ui/swipeRow', () => ({ closeSwipeRows: vi.fn() }));
vi.mock('../ui/workingDot', () => ({ WorkingDot: () => null }));
vi.mock('../ui/primitives', () => ({
  SectionLabel: ({ children }: { children: ReactNode }) => <Text>{children}</Text>,
  SkeletonRows: () => null,
  ThemedRefreshControl: () => null,
  ErrorState: ({ text }: { text: string }) => <Text>{text}</Text>,
}));

const membership: Membership = {
  burrowId: 'bur_hq',
  burrowSlug: 'hq',
  burrowName: 'HQ',
  principalId: 'prn_sam',
  role: 'member',
  access: 'talk',
};
const me: MeResponse = {
  account: { ...DEMO_ACCOUNT, email: 'mara@example.com', title: '', createdAt: SEED_NOW.toISOString() },
  memberships: [membership],
  preferences: DEFAULT_PREFERENCES,
};
const clock = () => SEED_NOW;
const peers = { a: 'peer-studio', b: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH' };
const positions = scrollPositions();
function List() {
  const counts = useAllCounts();
  return (
    <ScrollPositions.Provider value={positions}>
      <AppFrame>
        <BesideContext.Provider value={env.room ? { name: 'Thread', params: { channel: env.room } } : null}>
          <ChatTab />
        </BesideContext.Provider>
      </AppFrame>
      <Text>{counts?.chat}</Text>
    </ScrollPositions.Provider>
  );
}

function Member({ account = DEMO_ACCOUNT.id }) {
  const { client } = useWhombat();
  const session = client.session;
  const state = session.state();
  if (state.status !== 'open') throw new Error('test session did not open');
  const connection = { ...state, info: { ...state.info, account: { id: account } } };
  const managed = {
    session: account === state.info.account?.id ? session : { ...session, state: () => connection },
    connection,
    applianceId: 'a',
    appliancePeerId: peers.a,
    orgId: 'org_1',
    whombats: { known: () => undefined },
  } as unknown as ManagedContextValue;
  const viewer = account === me.account.id ? me : { ...me, account: { ...me.account, id: account } };
  return (
    <ManagedContext.Provider value={managed}>
      <RoleContext.Provider value={{ role: 'member', access: 'talk', admin: false }}>
        <MemberBurrow me={viewer} membership={membership} clock={clock} renderState={() => null}>
          <AllDataProvider>
            <List />
          </AllDataProvider>
        </MemberBurrow>
      </RoleContext.Provider>
    </ManagedContext.Provider>
  );
}

it('does not ask for private rooms when a member restores a private chat or opens Feedback', async () => {
  const reads: string[] = [];
  const phone = await renderOnPhone(
    <RoleContext.Provider value={{ role: 'member', access: 'talk', admin: true }}>
      <FeedbackScreen />
      <NewChatScreen route={{ params: { room: 'chat' } }} />
    </RoleContext.Provider>,
    { open: true, onRequest: (url) => reads.push(url) },
  );
  try {
    await phone.settle();
    expect(reads).toEqual([]);
    const unavailable = mobileTranslator('en').t('data.messages.notInConversation');
    expect(phone.texts().filter((text) => text === unavailable)).toHaveLength(2);
  } finally {
    await phone.unmount();
  }
});

it('keeps duplicate channels, folded totals, favourites and taps on their own member session', async () => {
  const reads: string[] = [];
  const fixtures = createChannelFixtures(clock);
  const client = demoClient(async (url) => {
    const path = new URL(url).pathname;
    reads.push(`b:${path}`);
    if (path.endsWith('/me')) return Response.json(me);
    const op = path.endsWith('/channels/people')
      ? 'channels.people'
      : path.endsWith('/channels')
        ? 'channels.list'
        : undefined;
    return fixtures.handle(op, {}) ?? new Response(null, { status: 404 });
  });
  client.session.connect();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  env.mode.scopeOf.mockReturnValue({
    device: 'b',
    appliance: { peerId: peers.b },
    session: client.session,
    client,
    queryClient,
    cacheScope: 'org/b/mara/1',
  });
  const scrollToOffset = vi.fn();
  positions.record('all/chat/all', 220);
  const phone = await renderOnPhone(null, {
    open: true,
    nodeMock: ({ type }) => (type === 'FlatList' ? { scrollToOffset } : null),
    onRequest: (url) => reads.push(`a:${new URL(url).pathname}`),
  });
  const words = channelGroupWords('en');
  const button = (label: string) => phone.buttons().find((b) => b.label.startsWith(label));
  const press = async (label: string) => {
    const target = button(label);
    expect(target?.disabled, label).toBe(false);
    await target?.press();
  };
  try {
    await phone.rerender(<Member />);
    await phone.settle();
    await vi.waitFor(() => expect(phone.texts().filter((t) => t === 'general')).toHaveLength(2));
    const list = phone.all('FlatList')[0]?.props;
    list?.onLayout({ nativeEvent: { layout: { height: 600 } } });
    list?.onContentSizeChange(400, 690);
    expect(scrollToOffset).not.toHaveBeenCalled();
    list?.onContentSizeChange(400, 860);
    // The channels scroll beside the empty member list. They cannot restore a conversation offset.
    expect(scrollToOffset).not.toHaveBeenCalled();
    expect(list?.ListHeaderComponent).toBeUndefined();
    expect(phone.all('ScrollView')).toHaveLength(1);
    expect(phone.texts()).not.toContain(words.allPrivateChats);
    expect(phone.texts()).not.toContain(words.private);
    expect(phone.texts()).not.toContain('old-shop');
    expect(phone.texts().filter((t) => t === 'Studio')).toHaveLength(1);
    expect(phone.texts().filter((t) => t === 'Workshop')).toHaveLength(1);
    for (const box of ['Studio', 'Workshop']) {
      await press(words.favouriteLabel('general', box, false));
      await press(words.groupLabel(box, false));
      expect(button(words.groupLabel(box, true))?.label).toContain('1');
    }
    expect(phone.texts().filter((t) => t === '#general')).toHaveLength(2);
    expect(phone.texts()).not.toContain('general');
    expect(phone.texts().at(-1)).toBe('2');
    const saved = (device: keyof typeof peers) => {
      const key = channelPrefsKey(peers[device], me.account.id) ?? '';
      return parseChannelPrefs([...env.saved.values()].find((byViewer) => key in byViewer)?.[key]);
    };
    expect(saved('b')).toEqual({
      collapsed: true,
      favouriteIds: ['cnv_ch_general'],
    });
    await phone.rerender(null);
    await phone.rerender(<Member />);
    await phone.settle();
    expect(phone.texts().filter((t) => t === '#general')).toHaveLength(2);
    expect(phone.texts()).not.toContain('general');
    await press(words.channelOn('general', 'Workshop'));
    expect(env.mode.hop).toHaveBeenCalledWith('b', channelHop('cnv_ch_general'));
    expect(env.setParams).not.toHaveBeenCalled();
    await press(words.channelOn('general', 'Studio'));
    expect(env.setParams).toHaveBeenCalledWith({ room: 'cnv_ch_general' });
    env.room = env.setParams.mock.calls[0]?.[0].room;
    env.width = 950;
    await phone.rerender(<Member />);
    expect(phone.texts()).toContain('cnv_ch_general');
    expect(button(words.channelOn('general', 'Workshop'))).toBeDefined();
    await press('Back');
    expect(env.dispatch).toHaveBeenCalledWith({ type: 'POP_TO_TOP' });
    expect(env.setParams).toHaveBeenLastCalledWith({ room: undefined });
    env.room = 'cnv_gone';
    await phone.rerender(<Member />);
    expect(phone.texts()).not.toContain('cnv_ch_general');
    expect(phone.texts()).not.toContain('cnv_gone');
    env.room = undefined;
    // A cached favourite confers no access while disconnected, or when the pool and session disagree.
    const original = env.boxes;
    for (const change of [{ status: 'offline' }, { viewerRole: 'owner' }]) {
      env.boxes = original.map((box) => (box.device === 'b' ? { ...box, ...change } : box));
      await phone.rerender(<Member />);
      await phone.settle();
      expect(button(words.channelOn('general', 'Workshop'))).toBeUndefined();
      expect(phone.texts()).toContain('Workshop');
      expect(button(words.privateOn('Workshop'))).toBeUndefined();
      expect(phone.texts().at(-1)).toBe('1');
      expect(button(words.channelOn('general', 'Studio'))).toBeDefined();
    }
    env.boxes = original;
    await phone.rerender(<Member />);
    await phone.settle();
    expect(phone.texts().filter((t) => t === '#general')).toHaveLength(2);
    await press(words.favouriteLabel('general', 'Workshop', true));
    expect(saved('b').favouriteIds).toEqual([]);
    expect(saved('a').favouriteIds).toEqual(['cnv_ch_general']);
    await phone.rerender(<Member account="acc_sam" />);
    await phone.settle();
    expect(phone.texts()).not.toContain('#general');
    expect(button(words.groupLabel('Studio', false))).toBeDefined();
    expect([...new Set(reads)].sort()).toEqual([
      'a:/api/v1/burrows/hq/channels',
      'a:/api/v1/burrows/hq/channels/people',
      'b:/api/v1/burrows/hq/channels',
      'b:/api/v1/burrows/hq/channels/people',
      'b:/api/v1/me',
    ]);
  } finally {
    await phone.unmount();
    queryClient.clear();
  }
});
