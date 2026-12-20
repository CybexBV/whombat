/** A channel reply uses the open session's real ThreadScreen, ChatView and send mutation. */
import { useWhombat } from '@whombat/client/react';
import { channelGroupWords } from '@whombat/client/unified';
import { DEFAULT_PREFERENCES, type Membership, type ThreadView } from '@whombat/core';
import { msg_dm_dusty_mara_0912, SEED_NOW } from '@whombat/fixtures';
import type { ComponentProps } from 'react';
import { Pressable, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { MemberBurrow } from '../data/MemberBurrow';
import { RoleContext } from '../data/role';
import { DEMO_ACCOUNT } from '../demo/session';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { ScrollPositions, scrollPositions } from '../navigation/scrollPlace';
import { renderOnPhone } from '../test/render';
import { ThreadScreen } from './ThreadScreen';

const world = vi.hoisted(() => ({ all: true, name: 'Workshop' }));
vi.mock('../all/host', () => ({ useAllOn: () => world.all }));
vi.mock('../managed/config', () => ({ UI_ORIGINS: [] }));
vi.mock('../managed/useHostStatus', () => ({ useForeground: () => true }));
vi.mock('../navigation/ViewingReport', () => ({ useShowsConversation: () => {} }));
vi.mock('../navigation/hooks', () => ({
  useAppNavigation: () => ({ isFocused: () => true }),
  useOpenLink: vi.fn(),
  useOpenUrl: vi.fn(),
}));
vi.mock('../data/secureBoxNative', () => ({ deviceBox: vi.fn() }));
vi.mock('../data/fileAccess', () => ({ useFileAccess: vi.fn() }));
vi.mock('../data/useWebUrl', () => ({ useWebUrl: () => () => null }));
vi.mock('../data/useComposerUploads', () => ({
  useComposerUploads: () => ({ readyIds: [], clearSent: vi.fn() }),
}));
vi.mock('../voice/useComposerVoice', () => ({ useVoiceSource: () => null }));
vi.mock('../ui/whombatButton', () => ({ useWhombatName: () => world.name }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/headers', () => ({
  BackButton: () => null,
  ChatHeader: () => null,
  LinedHeader: View,
  ListToggleButton: () => null,
  ROOM_HEADER_HEIGHT: 44,
  Screen: View,
}));
vi.mock('../ui/threadSettle', () => ({
  SettleButton: () => null,
  SettledThreadLine: () => null,
  ShareThreadButton: () => null,
}));
vi.mock('../ui/job', () => ({ JobPanel: () => null }));
vi.mock('../ui/subjectChip', () => ({ SubjectChip: () => null }));
vi.mock('../ui/primitives', () => ({ ErrorState: () => null, SkeletonRows: () => null }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: View,
  useKeyboardRoom: () => ({ keyboardOpen: false, available: 700 }),
}));
vi.mock('../ui/sheet', () => ({ useAfterSheet: () => ({}) }));
vi.mock('../ui/swipeRow', () => ({ closeSwipeRows: vi.fn() }));
vi.mock('../ui/messageMenu', () => ({
  MessageMenuSheet: () => null,
  EmojiSheet: () => null,
  useRecentEmoji: () => [[], vi.fn()],
}));
vi.mock('../ui/updatingPill', () => ({ ReadStatePill: () => null }));
vi.mock('../ui/outbox', () => ({ OutboxRows: () => null }));
vi.mock('../ui/attachments', () => ({ attachChoices: () => [] }));
vi.mock('../ui/chat', () => ({
  Composer: ({ placeholder, onSend }: { placeholder: string; onSend: (text: string) => void }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={placeholder}
      onPress={() => onSend('A reply')}
    />
  ),
}));
vi.mock('./MessageRow', () => ({ MessageRow: () => null, useLatestHandlers: (value: unknown) => value }));
vi.mock('./PromptPicker', () => ({ usePromptsInChat: () => null }));
vi.mock('./EditMessageSheet', () => ({ EditMessageSheet: () => null }));
vi.mock('./chatAttach', () => ({ useAttachPicker: vi.fn() }));

const clock = () => SEED_NOW;
const membership: Membership = {
  burrowId: 'bur_hq',
  burrowName: 'HQ',
  burrowSlug: 'workshop',
  role: 'member',
  principalId: 'prn_sam',
  access: 'talk',
};
const me = {
  account: { ...DEMO_ACCOUNT, email: 'mara@example.com', title: '', createdAt: SEED_NOW.toISOString() },
  memberships: [membership],
  preferences: DEFAULT_PREFERENCES,
};
const channel = 'cnv_ch_general';
const root = { ...msg_dm_dusty_mara_0912, conversationId: channel };
const linkedReply = { ...root, id: 'msg_a_reply', threadRootId: root.id };
const view: ThreadView = {
  root,
  conversationId: channel,
  replies: [linkedReply],
  where: '#general',
  topic: null,
  more: null,
};
const navigation = {
  canGoBack: () => true,
  goBack: vi.fn(),
  setParams: vi.fn(),
} as unknown as ComponentProps<typeof ThreadScreen>['navigation'];
function Open({ notification, expected }: { notification: boolean; expected?: string }) {
  const { client } = useWhombat();
  const managed = {
    session: client.session,
    connection: client.session.state(),
    applianceId: 'b',
    whombats: { known: () => undefined },
  } as unknown as ManagedContextValue;
  return (
    <ManagedContext.Provider value={managed}>
      <RoleContext.Provider value={{ role: 'member', access: 'talk', admin: false }}>
        <MemberBurrow me={me} membership={membership} clock={clock} renderState={() => null}>
          <ThreadScreen
            route={{
              key: notification ? 'push-1' : 'thread',
              name: 'Thread',
              params: {
                messageId: notification ? linkedReply.id : root.id,
                ...(expected && { channel: expected }),
              },
            }}
            navigation={navigation}
          />
        </MemberBurrow>
      </RoleContext.Provider>
    </ManagedContext.Provider>
  );
}

it.each([false, true])(
  'replies in the selected channel without owner reads (notification %s)',
  async (notification) => {
    world.all = !notification;
    const calls: string[] = [];
    const sends: unknown[] = [];
    const positions = scrollPositions();
    const key = `thread/${root.id}`;
    positions.record(key, 124);
    const screen = (expected?: string) => (
      <ScrollPositions.Provider value={positions}>
        <Open notification={notification} {...(expected && { expected })} />
      </ScrollPositions.Provider>
    );
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const phone = await renderOnPhone(null, {
      open: true,
      reply(url, answer, init) {
        const path = new URL(url).pathname;
        calls.push(path);
        if (path.endsWith(`/messages/${notification ? linkedReply.id : root.id}/thread`))
          return Response.json(view);
        if (path.endsWith('/messages') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          sends.push({ path, body });
          return Response.json(
            { message: { ...root, ...body, id: 'msg_reply' }, dispatches: [] },
            { status: 201 },
          );
        }
        return answer;
      },
    });
    const reply = () =>
      phone.buttons().find((b) => b.label === channelGroupWords('en').replyIn('general', world.name));
    try {
      await phone.rerender(screen(notification ? undefined : channel));
      await phone.settle();
      await vi.waitFor(() => expect(reply()).toBeDefined());
      expect(phone.texts()).toContain(world.name);
      await reply()?.press();
      await phone.settle();
      expect(sends).toMatchObject([
        {
          path: `/api/v1/burrows/workshop/conversations/${channel}/messages`,
          body: { text: 'A reply', threadRootId: root.id },
        },
      ]);
      expect(positions.read(key)).toBe(notification ? 124 : undefined);
      expect(calls.filter((path) => !path.includes('/channels') && !path.includes('/messages'))).toEqual([]);
      await phone.rerender(screen('cnv_ch_shop'));
      expect(reply()).toBeUndefined();
    } finally {
      await phone.unmount();
      vi.unstubAllGlobals();
    }
  },
);
