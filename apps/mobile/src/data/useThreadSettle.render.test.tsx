import { type InfiniteData, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { threadOfMessage } from '@whombat/client';
import { applyRealtimeEvent, queryKeys } from '@whombat/client/query';
import { api, type ChatThreadsResponse, type ThreadSettle } from '@whombat/core';
import { at, msg_dm_dusty_mara_0912, SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { useLayoutEffect } from 'react';
import { Alert, Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import { renderOnPhone } from '../test/render';
import { BurrowProvider } from './BurrowProvider';
import { FIXTURE_BURROW } from './config';
import { toasts } from './toast';
import { useSettleThread } from './useThreadSettle';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));

it.each([
  'later reopen',
  'refusal after a live settle',
  'refusal after deletion',
  'refused Settle and Undo',
  'successful Settle and refused Undo',
] as const)('keeps the correct Chat settlement on the phone after a %s', async (scenario) => {
  const root = { ...msg_dm_dusty_mara_0912, settled: null };
  const mark: ThreadSettle = { at: at('11:23'), how: 'person' };
  const confirmedSettle = scenario === 'successful Settle and refused Undo';
  const refused = scenario !== 'later reopen' && !confirmedSettle;
  const deleted = scenario === 'refusal after deletion';
  const undo = scenario === 'refused Settle and Undo' || confirmedSettle;
  const { conversationId } = root;
  const thread = queryKeys.messages.thread({ params: { burrow: FIXTURE_BURROW, messageId: root.id } });
  const open = queryKeys.infinite(api.chats.threads, {
    params: { burrow: FIXTURE_BURROW },
    query: { state: 'open' },
  });
  const entered = deferred<void>();
  const receipt = deferred<Response>();
  const complete = deferred<void>();
  const enteredUndo = deferred<void>();
  const undoReceipt = deferred<Response>();
  const undoComplete = deferred<void>();
  let cache!: QueryClient;
  // A refusal is an alert the person taps away (never a toast that goes by itself).
  const alert = vi.spyOn(Alert, 'alert').mockImplementation((_title, body) => {
    if (refused && body?.includes('Still working')) complete.resolve();
    if (undo && body?.includes('Undo refused')) undoComplete.resolve();
  });
  const stop = () => alert.mockRestore();
  function Settle() {
    const qc = useQueryClient();
    const settle = useSettleThread();
    useLayoutEffect(() => {
      cache = qc;
      qc.setQueryData(thread, {
        root,
        conversationId,
        replies: [],
        where: 'Chat',
        topic: null,
        more: null,
      });
      if (deleted || undo)
        qc.setQueryData<InfiniteData<ChatThreadsResponse>>(open, {
          pages: [{ threads: [threadOfMessage(root, 'chat')], next: null, settledCount: 0 }],
          pageParams: [undefined],
        });
    }, [qc]);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Settle"
        onPress={() => settle({ rootId: root.id, room: 'chat' }, true, { onDone: complete.resolve })}
      />
    );
  }
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
      <Settle />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      reply(url, answer, init) {
        if (!url.endsWith(`/chats/threads/${root.id}/settled`)) return answer;
        if (undo && typeof init?.body === 'string' && !JSON.parse(init.body).settled) {
          enteredUndo.resolve();
          return undoReceipt.promise;
        }
        entered.resolve();
        return receipt.promise;
      },
    },
  );
  const live = (settled: ThreadSettle | null) =>
    applyRealtimeEvent(cache, {
      type: 'chat.settled',
      room: 'chat',
      conversationId,
      rootId: root.id,
      settled,
    });
  const shown = () => cache.getQueryData(thread)?.root.settled;
  try {
    await phone.settle();
    const settle = phone.buttons().find((button) => button.label === 'Settle');
    if (!settle) throw new Error('Missing Settle action');
    await settle.press();
    await entered.promise;
    expect(shown()?.how).toBe('person');
    const expected = scenario === 'refusal after a live settle' || confirmedSettle ? mark : null;
    const openRows = () => cache.getQueryData<InfiniteData<ChatThreadsResponse>>(open)?.pages[0]?.threads;
    if (deleted) {
      act(() => {
        applyRealtimeEvent(cache, { type: 'message.deleted', conversationId, messageId: root.id });
      });
      expect(openRows()).toEqual([]);
    } else if (undo) {
      const toast = toasts.get();
      if (!toast?.action) throw new Error('Missing Undo action');
      await act(async () => {
        toasts.press(toast.id);
        await enteredUndo.promise;
      });
      expect(shown()).toBeNull();
    } else {
      act(() => {
        live(mark);
        if (!refused) live(null);
      });
      expect(shown()).toEqual(expected);
    }
    await act(async () => {
      receipt.resolve(
        refused
          ? Response.json({ error: { code: 'conflict', message: 'Still working' } }, { status: 409 })
          : Response.json({ thread: threadOfMessage({ ...root, settled: mark }, 'chat') }),
      );
      await complete.promise;
    });
    if (undo) {
      await act(async () => {
        undoReceipt.resolve(
          Response.json({ error: { code: 'conflict', message: 'Undo refused' } }, { status: 409 }),
        );
        await undoComplete.promise;
      });
    }
    if (undo) {
      const page = cache.getQueryData<InfiniteData<ChatThreadsResponse>>(open)?.pages[0];
      expect.soft(page?.settledCount).toBe(confirmedSettle ? 1 : 0);
    }
    if (deleted) expect(openRows()).toEqual([]);
    else expect(shown()).toEqual(expected);
  } finally {
    stop();
    toasts.dismiss();
    await phone.unmount();
  }
});
