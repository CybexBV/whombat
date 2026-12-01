import { QueryClient } from '@tanstack/query-core';
import { api } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { BURROW, message, t } from '../test/fixtures';
import { bumpChannel, patchChannelThreads, removeFromChannelThreads, setChannelUnread } from './channels';
import { endpointKey, infiniteEndpointKey } from './keys';

const B = { burrow: BURROW };
const CHAN = { ...B, conversationId: 'cnv_chan' };
const OTHER = { ...B, conversationId: 'cnv_other' };

const channel = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  name: id,
  topic: '',
  assistantListens: 'mentions' as const,
  archived: false,
  createdAt: t(-100),
  lastMessageAt: t(-10),
  unread: 0,
  mentions: 0,
  visibility: 'everyone' as const,
  memberIds: [] as string[],
  working: false,
  notify: 'all' as const,
  ...o,
});

const row = (rootId: string, lastAt: string, conversationId = 'cnv_chan') => ({
  conversationId,
  rootId,
  lastAt,
  settled: null,
});

type Paged = { pages: { threads: { rootId: string }[] }[] };

function seeded() {
  const qc = new QueryClient();
  const list = endpointKey(api.channels.list, { params: B });
  const threads = infiniteEndpointKey(api.channels.threads, { params: CHAN });
  const others = infiniteEndpointKey(api.channels.threads, { params: OTHER });
  qc.setQueryData(list, { channels: [channel('cnv_chan'), channel('cnv_other')] });
  qc.setQueryData(threads, {
    pages: [{ threads: [row('msg_a', t(-5)), row('msg_b', t(-8))], next: null, settledCount: 0 }],
    pageParams: [undefined],
  });
  qc.setQueryData(others, {
    pages: [{ threads: [row('msg_x', t(-5), 'cnv_other')], next: null, settledCount: 0 }],
    pageParams: [undefined],
  });
  return { qc, list, threads, others };
}

describe('channels in the cache', () => {
  it('a new message in a channel moves its row on and says it was a channel', () => {
    const { qc, list } = seeded();
    expect(bumpChannel(qc, message('msg_new', { conversationId: 'cnv_chan', createdAt: t(1) }))).toBe(true);
    const d = qc.getQueryData<{ channels: { id: string; lastMessageAt: string }[] }>(list);
    expect(d?.channels.find((c) => c.id === 'cnv_chan')?.lastMessageAt).toBe(t(1));
    expect(d?.channels.find((c) => c.id === 'cnv_other')?.lastMessageAt).toBe(t(-10));
    expect(bumpChannel(qc, message('msg_dm', { conversationId: 'cnv_chat' }))).toBe(false);
  });

  it('a new top-level message starts a thread at the top of its own channel only', () => {
    const { qc, threads, others } = seeded();
    patchChannelThreads(qc, message('msg_new', { conversationId: 'cnv_chan', createdAt: t(1) }));
    expect(qc.getQueryData<Paged>(threads)?.pages[0]?.threads.map((x) => x.rootId)).toEqual([
      'msg_new',
      'msg_a',
      'msg_b',
    ]);
    expect(qc.getQueryData<Paged>(others)?.pages[0]?.threads.map((x) => x.rootId)).toEqual(['msg_x']);
  });

  it('a reply moves its thread up', () => {
    const { qc, threads } = seeded();
    patchChannelThreads(
      qc,
      message('msg_r', { conversationId: 'cnv_chan', threadRootId: 'msg_b', createdAt: t(1) }),
    );
    expect(qc.getQueryData<Paged>(threads)?.pages[0]?.threads.map((x) => x.rootId)).toEqual([
      'msg_b',
      'msg_a',
    ]);
  });

  it('a deleted first message leaves the list', () => {
    const { qc, threads } = seeded();
    removeFromChannelThreads(qc, 'cnv_chan', 'msg_a');
    expect(qc.getQueryData<Paged>(threads)?.pages[0]?.threads.map((x) => x.rootId)).toEqual(['msg_b']);
  });

  it('a badge takes the count it is given, for that channel only', () => {
    const { qc, list } = seeded();
    setChannelUnread(qc, 'cnv_chan', 3, 1);
    const d = qc.getQueryData<{ channels: { id: string; unread: number; mentions: number }[] }>(list);
    expect(d?.channels.map((c) => [c.id, c.unread, c.mentions])).toEqual([
      ['cnv_chan', 3, 1],
      ['cnv_other', 0, 0],
    ]);
  });
});
