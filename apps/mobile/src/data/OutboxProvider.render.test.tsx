import { defaultCrypto } from '@libp2p/noise/crypto';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { applyRealtimeEvent, queryKeys } from '@whombat/client/query';
import { OutcomeRedactedError } from '@whombat/client/session';
import { replySuggestions, type ThreadView } from '@whombat/core';
import { msg_dm_dusty_dusty_0913, msg_dm_dusty_mara_0912 } from '@whombat/fixtures';
import { useLayoutEffect } from 'react';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import { renderOnPhone } from '../test/render';
import { QuickReplies } from '../ui/quickReplies';
import { threadRoute } from './chatRoom';
import { OutboxProvider, useOutbox, useOutboxSend } from './OutboxProvider';
import type { OutboxMessage } from './outbox';
import { type BoxCrypto, createSecureBox, memoryBoxDeps } from './secureBox';

const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
const read = box.load.bind(box);
const load = vi.spyOn(box, 'load');
vi.mock('./secureBoxNative', () => ({ deviceBox: () => box }));
const { writeMessage } = vi.hoisted(() => ({ writeMessage: vi.fn() }));
vi.mock('@whombat/client/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client/react')>()),
  useWhombat: () => ({
    client: {
      messages: {
        send: writeMessage,
        get: async ({ params }: { params: { messageId: string } }) => ({
          message: { id: params.messageId, threadRootId: null },
        }),
      },
    },
  }),
}));

const root = {
  id: 'previous',
  burrow: 'burrow-hq',
  conversationId: 'cnv_dm-dusty',
  threadRootId: null,
  text: 'Earlier message',
  createdAt: 0,
  state: 'failed',
  attempts: 1,
} satisfies OutboxMessage;

function NewChat({ onStarted, sendNow }: { onStarted: (id: string) => void; sendNow: () => void }) {
  const { burrow, conversationId, threadRootId } = root;
  const target = { burrow, conversationId, threadRootId, onStarted };
  const { hold } = useOutboxSend(target);
  const { items } = useOutbox(conversationId, threadRootId);
  const message = { text: 'New chat message', clientId: 'new-client-id' };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Send (${items.map((item) => item.text).join(', ')})`}
      onPress={() => {
        if (!hold(message)) sendNow();
      }}
    />
  );
}

function DeleteEarlier() {
  const { remove } = useOutbox(root.conversationId, root.threadRootId);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Delete earlier"
      onPress={() => remove(root.id)}
    />
  );
}

function button(phone: Awaited<ReturnType<typeof renderOnPhone>>, label: string) {
  const found = phone.buttons().find((button) => button.label === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

it('queues one quick answer per thread and enables the options again after Delete', async () => {
  const scope = 'managed:test/quick-answer';
  const earlier = { ...root, threadRootId: 'msg_a' };
  await box.save(scope, 'outbox', [earlier]);
  const sendNow = vi.fn();
  function Answers({ threadRootId }: { threadRootId: string }) {
    const { burrow, conversationId } = earlier;
    const send = useOutboxSend({ burrow, conversationId, threadRootId });
    const { items, remove } = useOutbox(conversationId, threadRootId);
    return (
      <>
        <QuickReplies
          suggestions={[`Yes ${threadRootId}`]}
          onPick={(text) =>
            send.sendReply({ text }, `msg_asked-${threadRootId}`, () => sendNow(threadRootId))
          }
          disabled={send.answerPending}
        />
        {items
          .filter(({ id }) => id !== earlier.id)
          .map(({ id }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel="Delete answer"
              onPress={() => remove(id)}
            />
          ))}
      </>
    );
  }
  const screen = (instance: string) => (
    <OutboxProvider key={instance} scope={scope} connected>
      <Answers threadRootId="msg_a" />
      <Answers threadRootId="msg_b" />
    </OutboxProvider>
  );
  const phone = await renderOnPhone(screen('initial'));
  try {
    expect(button(phone, 'Yes msg_a').disabled).toBe(false);
    const answer = phone.all('Pressable').find((node) => node.props.accessibilityLabel === 'Yes msg_a');
    if (!answer) throw new Error('Missing quick answer');
    await act(async () => {
      answer.props.onPress({});
      answer.props.onPress({});
    });
    expect(phone.buttons().filter(({ label }) => label === 'Delete answer')).toHaveLength(1);
    expect(button(phone, 'Yes msg_a').disabled).toBe(true);
    expect(button(phone, 'Yes msg_b').disabled).toBe(false);
    await button(phone, 'Yes msg_b').press();
    expect(sendNow.mock.calls).toEqual([['msg_b']]);
    const saved = await read<OutboxMessage[]>(scope, 'outbox');
    expect(saved).toEqual([
      { ...earlier, resolvedThreadRootId: earlier.threadRootId },
      expect.objectContaining({ quickReplyTo: 'msg_asked-msg_a', text: 'Yes msg_a' }),
    ]);
    await phone.rerender(screen('restored'));
    expect(button(phone, 'Yes msg_a').disabled).toBe(true);
    await button(phone, 'Delete answer').press();
    expect(button(phone, 'Yes msg_a').disabled).toBe(false);
  } finally {
    await phone.unmount();
  }
});

it.each(['message', 'redacted', 'deleted-before-read', 'live-before-receipt', 'missed-deletion'] as const)(
  'retires a queued quick answer on %s confirmation without waiting for a read',
  async (receipt) => {
    const scope = `managed:test/quick-answer-confirmed-${receipt}`;
    const threadRoot = msg_dm_dusty_mara_0912;
    const { conversationId } = threadRoot;
    const threadRootId = threadRoot.id;
    const question = { ...msg_dm_dusty_dusty_0913, threadRootId, suggestions: ['Yes'] };
    const answer = {
      ...threadRoot,
      id: 'msg_answer',
      text: 'Yes',
      threadRootId,
      createdAt: '2026-09-24T11:00:00Z',
    };
    const initial: ThreadView = {
      root: threadRoot,
      replies: [question],
      conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    };
    const latest = deferred<ThreadView>();
    const earlyRead = deferred<ThreadView>();
    const aliasRead = deferred<ThreadView>();
    const confirm = deferred<{ status: 'ok'; data: { message: typeof answer } }>();
    const readThread = vi.fn(() => latest.promise).mockImplementationOnce(() => earlyRead.promise);
    const sendNow = vi.fn();
    const enabledWhileConfirming = vi.fn();
    let publishReply = () => {};
    let confirming = false;
    writeMessage.mockReset().mockReturnValue(confirm.promise);
    function Answers() {
      const qc = useQueryClient();
      useQuery({
        queryKey: queryKeys.messages.thread({ params: { burrow: root.burrow, messageId: question.id } }),
        queryFn: () => aliasRead.promise,
        staleTime: Infinity,
      });
      publishReply = () =>
        applyRealtimeEvent(qc, {
          type: 'message.created',
          message: { ...answer, clientId: writeMessage.mock.calls[0]?.[0].body.clientId },
        });
      const { data } = useQuery({
        queryKey: queryKeys.messages.thread({ params: { burrow: root.burrow, messageId: threadRootId } }),
        queryFn: readThread,
        initialData: initial,
        staleTime: Infinity,
        refetchOnMount: 'always',
      });
      const messages = [data.root, ...data.replies];
      const { sendReply, answerPending, answered } = useOutboxSend({
        burrow: root.burrow,
        conversationId,
        threadRootId,
      });
      const quick = replySuggestions(messages, answer.authorId, (id) => id === question.authorId);
      useLayoutEffect(() => {
        if (confirming && quick && !answerPending && !answered.has(quick.messageId)) enabledWhileConfirming();
      });
      return (
        <>
          {quick && !answered.has(quick.messageId) ? (
            <QuickReplies
              suggestions={quick.suggestions}
              disabled={answerPending}
              onPick={(text) => sendReply({ text }, quick.messageId, sendNow)}
            />
          ) : null}
          {data.replies.some((item) => item.id === answer.id) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Delete posted answer"
              onPress={() =>
                applyRealtimeEvent(qc, { type: 'message.deleted', conversationId, messageId: answer.id })
              }
            />
          ) : null}
        </>
      );
    }
    const screen = (connected: boolean) => (
      <OutboxProvider scope={scope} connected={connected}>
        <Answers />
      </OutboxProvider>
    );
    const phone = await renderOnPhone(screen(false));
    try {
      await button(phone, 'Yes').press();
      expect(button(phone, 'Yes').disabled).toBe(true);
      await phone.rerender(screen(true));
      expect(writeMessage).toHaveBeenCalledTimes(1);
      confirming = true;
      const accepted = { ...answer, clientId: writeMessage.mock.calls[0]?.[0].body.clientId };
      if (receipt === 'live-before-receipt') await act(async () => publishReply());
      await act(async () => {
        if (receipt === 'message' || receipt === 'missed-deletion')
          confirm.resolve({ status: 'ok', data: { message: accepted } });
        else confirm.reject(new OutcomeRedactedError('messages.send', 'req_answer', 'completed'));
      });
      await phone.settle();
      expect(readThread).toHaveBeenCalledTimes(1);
      expect(phone.buttons().find(({ label }) => label === 'Yes')).toBeUndefined();
      if (receipt === 'redacted' || receipt === 'deleted-before-read') {
        await act(async () => publishReply());
        await phone.settle();
        expect(button(phone, 'Delete posted answer')).toBeDefined();
      }
      if (receipt === 'deleted-before-read' || receipt === 'live-before-receipt') {
        confirming = false;
        await button(phone, 'Delete posted answer').press();
        expect(button(phone, 'Yes').disabled).toBe(false);
        await act(async () => {
          earlyRead.resolve(initial);
          aliasRead.resolve(initial);
          latest.resolve(initial);
        });
        await phone.settle();
        expect(button(phone, 'Yes').disabled).toBe(false);
        return;
      }
      await act(async () => aliasRead.resolve({ ...initial, replies: [question, accepted] }));
      await phone.settle();
      await act(async () => earlyRead.resolve(initial));
      await phone.settle();
      expect(readThread).toHaveBeenCalledTimes(2);
      const oldAnswer = phone.buttons().find(({ label }) => label === 'Yes');
      if (oldAnswer && !oldAnswer.disabled) await oldAnswer.press();
      expect(sendNow).not.toHaveBeenCalled();
      expect(oldAnswer).toBeUndefined();
      expect(enabledWhileConfirming).not.toHaveBeenCalled();
      confirming = false;
      await act(async () =>
        latest.resolve(
          receipt === 'missed-deletion' ? initial : { ...initial, replies: [question, accepted] },
        ),
      );
      await phone.settle();
      if (receipt !== 'missed-deletion') await button(phone, 'Delete posted answer').press();
      await phone.settle();
      expect(button(phone, 'Yes').disabled).toBe(false);
    } finally {
      earlyRead.resolve(initial);
      aliasRead.resolve(initial);
      latest.resolve({ ...initial, replies: [question, answer] });
      await phone.unmount();
    }
  },
);

it('preserves a reaction received before a queued send is confirmed in a reply-linked thread', async () => {
  const scope = 'managed:test/quick-answer-reaction';
  const threadRoot = msg_dm_dusty_mara_0912;
  const { conversationId, id: threadRootId } = threadRoot;
  const anchor = { ...msg_dm_dusty_dusty_0913, threadRootId };
  const reply = { ...threadRoot, id: 'msg_queued', threadRootId, text: 'Queued reply' };
  const view: ThreadView = {
    root: threadRoot,
    replies: [anchor],
    conversationId,
    where: 'Chat',
    topic: null,
    more: null,
  };
  const key = queryKeys.messages.thread({ params: { burrow: root.burrow, messageId: anchor.id } });
  const reading = deferred<ThreadView>();
  const confirm = deferred<{ status: 'ok'; data: { message: typeof reply } }>();
  const readThread = vi.fn(() => reading.promise);
  writeMessage.mockReset().mockReturnValue(confirm.promise);
  function Thread() {
    const qc = useQueryClient();
    const { data } = useQuery({ queryKey: key, queryFn: readThread, initialData: view, staleTime: Infinity });
    const { hold } = useOutboxSend({ burrow: root.burrow, conversationId, threadRootId });
    return (
      <>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Queue reply"
          onPress={() => hold({ text: reply.text })}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Deliver reply and reaction"
          onPress={() => {
            applyRealtimeEvent(
              qc,
              { type: 'message.created', message: reply },
              { at: '2026-09-24T11:00:00Z' },
            );
            applyRealtimeEvent(
              qc,
              {
                type: 'message.updated',
                message: {
                  ...reply,
                  reactions: [{ value: '👍', count: 1, mine: false, principalIds: [anchor.authorId] }],
                },
              },
              { at: '2026-09-24T11:00:01Z' },
            );
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Reactions: ${data.replies.find((m) => m.id === reply.id)?.reactions.length ?? 0}`}
        />
      </>
    );
  }
  const screen = (connected: boolean) => (
    <OutboxProvider scope={scope} connected={connected}>
      <Thread />
    </OutboxProvider>
  );
  const phone = await renderOnPhone(screen(false));
  try {
    await button(phone, 'Queue reply').press();
    await phone.rerender(screen(true));
    expect(writeMessage).toHaveBeenCalledTimes(1);
    await button(phone, 'Deliver reply and reaction').press();
    await phone.settle();
    expect(button(phone, 'Reactions: 1')).toBeDefined();
    await act(async () => confirm.resolve({ status: 'ok', data: { message: reply } }));
    await phone.settle();
    expect(phone.buttons().map(({ label }) => label)).toContain('Reactions: 1');
    expect(readThread).toHaveBeenCalledTimes(1);
  } finally {
    reading.resolve(view);
    await phone.unmount();
  }
});

it('waits for the saved queue before deciding whether to send', async () => {
  const scope = 'managed:test/delayed';
  await box.save(scope, 'outbox', [root]);
  const pending = deferred();
  load.mockImplementation(async (readScope, name) => {
    const kept = await read(readScope, name);
    if (readScope === scope && name === 'outbox') await pending.promise;
    return kept;
  });
  const sendNow = vi.fn();
  writeMessage.mockClear();
  const phone = await renderOnPhone(
    <OutboxProvider scope={scope} connected>
      <NewChat onStarted={vi.fn()} sendNow={sendNow} />
    </OutboxProvider>,
  );
  try {
    await button(phone, 'Send ()').press();
    expect(sendNow).not.toHaveBeenCalled();
    expect(writeMessage).not.toHaveBeenCalled();
    const held = await read<OutboxMessage[]>(scope, 'outbox');
    expect(held?.map(({ id }) => id)).toEqual([root.id, 'new-client-id']);
    await act(async () => pending.resolve());
    expect(button(phone, 'Send (Earlier message, New chat message)')).toBeDefined();
    expect(writeMessage).not.toHaveBeenCalled();
    const saved = await read<OutboxMessage[]>(scope, 'outbox');
    expect(saved?.map(({ id }) => id)).toEqual([root.id, 'new-client-id']);
  } finally {
    pending.resolve();
    load.mockRestore();
    await phone.unmount();
  }
});

it.each(['online', 'offline'] as const)(
  'shows a saved failed reply through a reply link while %s',
  async (mode) => {
    const scope = `managed:test/reply-link-${mode}`;
    const threadRoot = msg_dm_dusty_mara_0912;
    const { conversationId, id: threadRootId } = threadRoot;
    const anchor = { ...msg_dm_dusty_dusty_0913, threadRootId };
    const route = threadRoute(`/chat?thread=${anchor.id}`, 'Chat');
    if (!route) throw new Error('Missing thread route');
    const { messageId } = route.params;
    const earlier =
      mode === 'online'
        ? { ...root, conversationId, threadRootId, resolvedThreadRootId: threadRootId }
        : { ...root, conversationId, threadRootId: messageId };
    await box.save(scope, 'outbox', [earlier]);
    const sendNow = vi.fn();
    function Composer() {
      useQuery({
        queryKey: queryKeys.messages.thread({ params: { burrow: root.burrow, messageId } }),
        queryFn: async () => ({
          root: threadRoot,
          replies: [anchor],
          conversationId,
          where: 'Chat',
          topic: null,
          more: null,
        }),
        staleTime: Infinity,
      });
      const target = { burrow: root.burrow, conversationId, threadRootId: messageId };
      const { hold } = useOutboxSend(target);
      const { items, remove } = useOutbox(conversationId, messageId);
      return (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Send reply (${items.length})`}
            onPress={() => {
              if (!hold({ text: 'Later reply' })) sendNow();
            }}
          />
          {items.some((item) => item.id === earlier.id) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Delete failed reply"
              onPress={() => remove(earlier.id)}
            />
          ) : null}
        </>
      );
    }
    const phone = await renderOnPhone(
      <OutboxProvider scope={scope} connected={mode === 'online'}>
        <Composer />
      </OutboxProvider>,
    );
    try {
      await phone.settle();
      const send = phone.buttons().find(({ label }) => label.startsWith('Send reply'));
      if (!send) throw new Error('Missing Send reply button');
      await send.press();
      expect(sendNow).not.toHaveBeenCalled();
      expect(button(phone, 'Send reply (2)')).toBeDefined();
      if (mode === 'offline') {
        await button(phone, 'Delete failed reply').press();
        expect((await read<OutboxMessage[]>(scope, 'outbox'))?.some(({ id }) => id === earlier.id)).toBe(
          false,
        );
      }
    } finally {
      await phone.unmount();
    }
  },
);

it.each([true, false])(
  'opens a queued New chat only if its composer remains available (%s)',
  async (stays) => {
    const scope = `managed:test/new-chat-${stays}`;
    await box.save(scope, 'outbox', [root]);
    const onStarted = vi.fn();
    const sendNow = vi.fn();
    writeMessage.mockReset().mockResolvedValue({
      status: 'ok',
      data: { message: { ...msg_dm_dusty_mara_0912, id: 'msg_new' } },
    });
    const screen = (compose: boolean) => (
      <OutboxProvider scope={scope} connected>
        {compose ? <NewChat onStarted={onStarted} sendNow={sendNow} /> : null}
        <DeleteEarlier />
      </OutboxProvider>
    );
    const phone = await renderOnPhone(screen(true));
    try {
      await button(phone, 'Send (Earlier message)').press();
      expect(sendNow).not.toHaveBeenCalled();
      expect(writeMessage).not.toHaveBeenCalled();
      if (!stays) await phone.rerender(screen(false));
      await button(phone, 'Delete earlier').press();
      expect(writeMessage).toHaveBeenCalledTimes(1);
      expect(onStarted.mock.calls).toEqual(stays ? [['msg_new']] : []);
      expect(writeMessage.mock.calls[0]?.[0].body.clientId).toBe('new-client-id');
      if (stays) expect(button(phone, 'Send ()')).toBeDefined();
    } finally {
      await phone.unmount();
    }
  },
);

it.each(['typed', 'quick'])(
  'holds a %s online reply behind a failed reply in the same thread',
  async (kind) => {
    const scope = 'managed:test/box';
    const earlier: OutboxMessage = {
      id: 'previous',
      burrow: 'burrow-hq',
      conversationId: 'cnv_chat',
      threadRootId: 'msg_a',
      text: 'Earlier reply',
      createdAt: 0,
      state: 'failed',
      attempts: 1,
    };
    await box.save(scope, 'outbox', [earlier]);
    const sendNow = vi.fn();
    function Composer({ threadRootId }: { threadRootId: string }) {
      const { burrow, conversationId } = earlier;
      const { hold, sendReply } = useOutboxSend({ burrow, conversationId, threadRootId });
      const { items } = useOutbox(conversationId, threadRootId);
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${threadRootId} ${items.length}`}
          onPress={() => {
            const reply = { text: 'New reply' };
            if (kind === 'quick') sendReply(reply, `msg_asked-${threadRootId}`, () => sendNow(threadRootId));
            else if (!hold(reply)) sendNow(threadRootId);
          }}
        />
      );
    }
    const phone = await renderOnPhone(
      <OutboxProvider scope={scope} connected>
        <Composer threadRootId="msg_a" />
        <Composer threadRootId="msg_b" />
      </OutboxProvider>,
    );
    try {
      const button = (label: string) => {
        const found = phone.buttons().find((button) => button.label === label);
        if (!found) throw new Error(`Missing button: ${label}`);
        return found;
      };
      await button('msg_a 1').press();
      await button('msg_b 0').press();
      expect(sendNow.mock.calls).toEqual([['msg_b']]);
      expect(phone.buttons().map(({ label }) => label)).toContain('msg_a 2');
    } finally {
      await phone.unmount();
    }
  },
);
