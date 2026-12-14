import { threadOfMessage } from '@whombat/client';
import type { ProjectWork, ThreadView } from '@whombat/core';
import { at, msg_dm_dusty_dusty_0913, msg_dm_dusty_mara_0912, SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { toasts } from '../data/toast';
import { deferred } from '../test/deferred';
import { renderOnPhone } from '../test/render';
import { ThreadScreen } from './ThreadScreen';

// The thread's timeline is ChatView's own; here it only draws what the screen puts at the thread's end.
vi.mock('./ChatView', () => ({
  ChatView: ({ footer }: { footer?: ReactNode }) => <View testID="chat-view">{footer ?? null}</View>,
}));
vi.mock('../all/host', () => ({ useAllOn: () => false }));
vi.mock('../managed/context', () => ({ useManaged: () => null }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/job', () => ({ JobPanel: () => null }));
vi.mock('../ui/projectCard', () => ({
  // The strip itself is projectCard's: here, that a tap on it opens the project's plan.
  ProjectWorkBar: ({ work, onOpenPlan }: { work: ProjectWork; onOpenPlan?: (planId: string) => void }) => (
    <View testID={`project-${work.id}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={work.title}
        onPress={() => work.planId && onOpenPlan?.(work.planId)}
      />
    </View>
  ),
  useProjectPress: () => ({ press: () => {}, pressing: null }),
}));
vi.mock('../ui/primitives', () => ({ ErrorState: () => null, SkeletonRows: () => null }));
vi.mock('../ui/subjectChip', () => ({ SubjectChip: () => null }));
vi.mock('../ui/whombatButton', () => ({ useWhombatName: () => null }));
vi.mock('../navigation/ViewingReport', () => ({ useShowsConversation: () => {} }));
vi.mock('../ui/headers', () => ({
  BackButton: () => null,
  ChatHeader: () => null,
  LinedHeader: ({ children }: ComponentProps<typeof Pressable>) => children,
  ListToggleButton: () => null,
  ROOM_HEADER_HEIGHT: 44,
  Screen: ({ children }: ComponentProps<typeof Pressable>) => children,
}));
vi.mock('../ui/threadSettle', () => ({
  SettleButton: ({ onPress }: { onPress: () => void }) => (
    <Pressable accessibilityRole="button" accessibilityLabel="Settle" onPress={onPress} />
  ),
  SettledThreadLine: ({ onOpenAgain }: { onOpenAgain: () => void }) => (
    <Pressable accessibilityRole="button" accessibilityLabel="Open again" onPress={onOpenAgain} />
  ),
  ShareThreadButton: () => null,
}));

it.each(['Settle', 'Open again'] as const)(
  'uses the root for %s when a reply link opens the phone thread',
  async (action) => {
    const mark = { at: at('11:23'), how: 'person' } as const;
    const opens = action === 'Open again';
    const root = { ...msg_dm_dusty_mara_0912, settled: opens ? mark : null };
    const reply = { ...msg_dm_dusty_dusty_0913, threadRootId: root.id };
    const { conversationId } = root;
    const view: ThreadView = {
      root,
      conversationId,
      replies: [reply],
      where: 'Chat',
      topic: null,
      more: null,
    };
    const sent = deferred<string>();
    const navigation = {
      canGoBack: () => true,
      goBack: vi.fn(),
      setParams: vi.fn(),
    } as unknown as ComponentProps<typeof ThreadScreen>['navigation'];
    const phone = await renderOnPhone(
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
        <ThreadScreen
          route={{ key: 'thread', name: 'Thread', params: { messageId: reply.id } }}
          navigation={navigation}
        />
      </BurrowProvider>,
      {
        inner: createFixtureFetch(),
        reply(url, answer, init) {
          const path = new URL(url).pathname;
          if (path.endsWith(`/messages/${reply.id}/thread`)) return Response.json(view);
          if (path.endsWith('/chats')) {
            return Response.json({
              chats: [
                {
                  id: conversationId,
                  title: 'Chat',
                  lastAt: root.createdAt,
                  unread: 0,
                  default: true,
                  room: 'chat',
                },
              ],
            });
          }
          if (path.endsWith('/chats/threads'))
            return Response.json({ threads: [], next: null, settledCount: 0 });
          if (path.endsWith('/settled') && init?.method === 'PUT') {
            sent.resolve(path);
            return Response.json({
              thread: threadOfMessage({ ...root, settled: opens ? null : mark }, 'chat'),
            });
          }
          return answer;
        },
      },
    );
    try {
      await phone.settle();
      await vi.waitFor(() => expect(phone.buttons().some((button) => button.label === action)).toBe(true));
      const button = phone.buttons().find((button) => button.label === action);
      await button?.press();
      expect(await sent.promise).toBe(`/api/v1/burrows/${FIXTURE_BURROW}/chats/threads/${root.id}/settled`);
    } finally {
      toasts.dismiss();
      await phone.unmount();
    }
  },
);

it('pins the project of a thread opened from one of its replies on top, and its strip opens the project', async () => {
  const root = msg_dm_dusty_mara_0912;
  const reply = { ...msg_dm_dusty_dusty_0913, threadRootId: root.id };
  const { conversationId } = root;
  const view: ThreadView = { root, conversationId, replies: [reply], where: 'Chat', topic: null, more: null };
  const project = {
    id: 'prj_here',
    conversationId,
    rootId: root.id,
    agentId: root.authorId,
    title: 'Whombat Home stage two',
    state: 'running',
    needsYou: false,
    live: true,
    steps: 8,
    done: 4,
    step: { n: 5, title: 'Rooms page' },
    label: 'Frontend · Being reviewed',
    waiting: null,
    activity: null,
    activityAt: null,
    thread: null,
    planId: 'pln_here',
  } as ProjectWork;
  const navigate = vi.fn();
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    setParams: vi.fn(),
    navigate,
  } as unknown as ComponentProps<typeof ThreadScreen>['navigation'];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
      <ThreadScreen
        route={{ key: 'thread', name: 'Thread', params: { messageId: reply.id } }}
        navigation={navigation}
      />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      reply(url, answer) {
        const path = new URL(url).pathname;
        if (path.endsWith(`/messages/${reply.id}/thread`)) return Response.json(view);
        if (path.endsWith('/chats'))
          return Response.json({
            chats: [
              {
                id: conversationId,
                title: 'Chat',
                lastAt: root.createdAt,
                unread: 0,
                default: true,
                room: 'chat',
              },
            ],
          });
        if (path.endsWith('/chats/threads'))
          return Response.json({ threads: [], next: null, settledCount: 0 });
        if (path.endsWith(`/conversations/${conversationId}/handoffs`))
          return Response.json({ conversationId, handoffs: [], projects: [project] });
        return answer;
      },
    },
  );
  try {
    await phone.settle();
    await vi.waitFor(() =>
      expect(phone.all('View').some((n) => n.props.testID === 'project-prj_here')).toBe(true),
    );
    const chat = phone.all('View').find((n) => n.props.testID === 'chat-view');
    expect(chat?.findAll((n) => n.props.testID === 'project-prj_here')).toHaveLength(0);
    await phone
      .buttons()
      .find((b) => b.label === 'Whombat Home stage two')
      ?.press();
    expect(navigate).toHaveBeenCalledWith('Plan', expect.objectContaining({ planId: 'pln_here' }));
  } finally {
    await phone.unmount();
  }
});
