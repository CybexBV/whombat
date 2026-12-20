/** A channel reply uses the open session's real ThreadScreen, ChatView and send mutation. */
import { useWhombat } from '@whombat/client/react';
import { channelGroupWords } from '@whombat/client/unified';
import { DEFAULT_PREFERENCES, type Membership, type ThreadView } from '@whombat/core';
import { msg_dm_dusty_mara_0912, SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps } from 'react';
import { Pressable, View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { MemberBurrow } from '../data/MemberBurrow';
import { roleOfMe } from '../data/memberApp';
import { RoleContext } from '../data/role';
import { DEMO_ACCOUNT } from '../demo/session';
import { mobileTranslator } from '../i18n/translate';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { ScrollPositions, scrollPositions } from '../navigation/scrollPlace';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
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
vi.mock('../ui/primitives', () => ({
  ErrorState: ({ text, onRetry }: { text: string; onRetry?: () => void }) =>
    onRetry ? (
      <Pressable accessibilityRole="button" accessibilityLabel={text} onPress={onRetry} />
    ) : (
      <Text>{text}</Text>
    ),
  SkeletonRows: () => null,
}));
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
const { t } = mobileTranslator('en');
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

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
  preferences: DEFAULT_PREFERENCES,
};
const rootId = msg_dm_dusty_mara_0912.id;
const replyId = 'msg_a_reply';
function thread(name: string): ThreadView {
  const conversationId = `cnv_ch_${name}`;
  const root = { ...msg_dm_dusty_mara_0912, conversationId };
  return {
    root,
    conversationId,
    replies: [{ ...root, id: replyId, threadRootId: rootId }],
    where: `#${name}`,
    topic: null,
    more: null,
  };
}
const navigation = {
  canGoBack: () => true,
  goBack: vi.fn(),
  setParams: vi.fn(),
} as unknown as ComponentProps<typeof ThreadScreen>['navigation'];
type Viewer = 'owner' | 'admin' | 'member';
function Open({
  viewer,
  notification,
  expected,
}: {
  viewer: Viewer;
  notification: boolean;
  expected?: string;
}) {
  const { client } = useWhombat();
  const managed = {
    session: client.session,
    connection: client.session.state(),
    applianceId: 'b',
    whombats: { known: () => undefined },
  } as unknown as ManagedContextValue;
  const screen = (
    <ThreadScreen
      route={{
        key: notification ? 'push-1' : 'thread',
        name: 'Thread',
        params: {
          messageId: notification ? replyId : rootId,
          ...(expected && { channel: expected }),
        },
      }}
      navigation={navigation}
    />
  );
  const member = viewer === 'admin' ? { ...membership, principalId: 'prn_noor', admin: true } : membership;
  const account = { ...me, memberships: [member] };
  return (
    <ManagedContext.Provider value={managed}>
      {viewer === 'owner' ? (
        <BurrowProvider slug={membership.burrowSlug} mode="managed" clock={clock} renderState={() => null}>
          {screen}
        </BurrowProvider>
      ) : (
        <RoleContext.Provider value={roleOfMe(account)}>
          <MemberBurrow me={account} membership={member} clock={clock} renderState={() => null}>
            {screen}
          </MemberBurrow>
        </RoleContext.Provider>
      )}
    </ManagedContext.Provider>
  );
}

it.each([
  { viewer: 'member', name: 'general', notification: false },
  { viewer: 'member', name: 'general', notification: true },
  { viewer: 'admin', name: 'ops', notification: true },
  { viewer: 'owner', name: 'general', notification: false },
  { viewer: 'admin', name: 'old-shop', notification: false },
  { viewer: 'admin', name: 'old-shop', notification: true },
  { viewer: 'owner', name: 'old-shop', notification: false },
  { viewer: 'owner', name: 'old-shop', notification: true },
] as const)(
  '$viewer replies in #$name on its own Whombat (notification $notification)',
  async ({ viewer, name, notification }) => {
    world.all = !notification;
    const view = thread(name);
    const channel = view.conversationId;
    const calls: string[] = [];
    const sends: unknown[] = [];
    const positions = scrollPositions();
    const key = `thread/${rootId}`;
    positions.record(key, 124);
    const screen = (expected?: string) => (
      <ScrollPositions.Provider value={positions}>
        <Open viewer={viewer} notification={notification} {...(expected && { expected })} />
      </ScrollPositions.Provider>
    );
    const phone = await renderOnPhone(null, {
      open: true,
      inner: createFixtureFetch(),
      reply(url, answer, init) {
        const path = new URL(url).pathname;
        calls.push(url);
        if (path.endsWith(`/messages/${notification ? replyId : rootId}/thread`)) return Response.json(view);
        if (path.endsWith('/messages') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          sends.push({ path, body });
          return Response.json(
            { message: { ...view.root, ...body, id: 'msg_reply' }, dispatches: [] },
            { status: 201 },
          );
        }
        return answer;
      },
    });
    const reply = () =>
      phone.buttons().find((b) => b.label === channelGroupWords('en').replyIn(name, world.name));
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
          body: { text: 'A reply', threadRootId: rootId },
        },
      ]);
      expect(positions.read(key)).toBe(notification ? 124 : undefined);
      expect(calls.some((url) => url.includes('archived=true'))).toBe(name === 'old-shop');
      if (viewer !== 'owner') {
        const other = calls.filter((url) => !url.includes('/channels') && !url.includes('/messages'));
        expect(other).toEqual([]);
      }
      await phone.rerender(screen('cnv_ch_shop'));
      expect(phone.texts()).toContain(t('channel.gone'));
      expect(phone.buttons()).toEqual([]);
    } finally {
      await phone.unmount();
    }
  },
);

it.each([
  { viewer: 'member', name: 'old-shop', notification: true },
  { viewer: 'member', name: 'removed', notification: false },
  { viewer: 'admin', name: 'removed', notification: true },
  { viewer: 'owner', name: 'removed', notification: false },
] as const)(
  'keeps #$name closed when absent from the $viewer’s lists',
  async ({ viewer, name, notification }) => {
    world.all = !notification;
    const view = thread(name);
    const calls: string[] = [];
    const phone = await renderOnPhone(
      <Open
        viewer={viewer}
        notification={notification}
        {...(!notification && { expected: view.conversationId })}
      />,
      {
        open: true,
        inner: createFixtureFetch(),
        reply(url, answer) {
          calls.push(url);
          return new URL(url).pathname.endsWith(`/messages/${notification ? replyId : rootId}/thread`)
            ? Response.json(view)
            : answer;
        },
      },
    );
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.texts()).toContain(t('channel.gone')));
      expect(phone.buttons()).toEqual([]);
      if (viewer === 'member') expect(calls.some((url) => url.includes('archived=true'))).toBe(false);
      if (viewer !== 'owner') expect(calls.some((url) => /\/(chats|conversations)\b/.test(url))).toBe(false);
    } finally {
      await phone.unmount();
    }
  },
);

it('retries the archive on the sender before opening an owner’s notification', async () => {
  world.all = false;
  const view = thread('old-shop');
  let attempts = 0;
  const phone = await renderOnPhone(<Open viewer="owner" notification />, {
    open: true,
    inner: createFixtureFetch(),
    reply(url, answer) {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith(`/messages/${replyId}/thread`)) return Response.json(view);
      if (pathname.endsWith('/workshop/channels') && searchParams.get('archived') === 'true') {
        attempts++;
        if (attempts === 1)
          return Response.json({ error: { code: 'server_error', message: 'Unavailable' } }, { status: 500 });
      }
      return answer;
    },
  });
  try {
    await phone.settle();
    await vi.waitFor(() =>
      expect(phone.buttons().map((button) => button.label)).toEqual([t('rooms.failed')]),
    );
    await phone.buttons()[0]?.press();
    await phone.settle();
    await vi.waitFor(() =>
      expect(phone.buttons().map((button) => button.label)).toContain(
        channelGroupWords('en').replyIn('old-shop', world.name),
      ),
    );
    expect(attempts).toBe(2);
  } finally {
    await phone.unmount();
  }
});
