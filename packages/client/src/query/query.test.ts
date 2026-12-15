import { QueryClient } from '@tanstack/query-core';
import type { ApprovalResponse, RunLogLine } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { approval, BURROW, bootstrap, message, t } from '../test/fixtures';
import { drivenRealtime } from '../test/session';
import { connectRealtimeToQueryClient } from './connect';
import { queryKeys } from './keys';
import {
  addOptimisticMessage,
  applyOptimisticDecision,
  confirmOptimisticMessage,
  findCachedApproval,
  restore,
  rollbackOptimisticMessage,
} from './optimistic';
import { mergeLogLines } from './reducers';

const B = { burrow: BURROW };
const CONV = { ...B, conversationId: 'cnv_chat' };

describe('connectRealtimeToQueryClient', () => {
  it('a resync invalidates what its topics feed', () => {
    const qc = new QueryClient();
    const rt = drivenRealtime();
    connectRealtimeToQueryClient(rt, qc);
    const billing = queryKeys.messages.list({ params: CONV });
    const general = queryKeys.messages.list({ params: { ...B, conversationId: 'cnv_general' } });
    qc.setQueryData(billing, { messages: [], before: null, hasMore: false });
    qc.setQueryData(general, { messages: [], before: null, hasMore: false });
    rt.subscribe(['conv:cnv_chat', 'conv:cnv_general']);
    rt.connect();
    rt.open();
    rt.event('conv:cnv_chat', { type: 'message.created', message: message('msg_1') });
    expect(qc.getQueryState(billing)?.isInvalidated).toBe(false);
    rt.resync({ reason: 'snapshot', topics: ['conv:cnv_chat', 'conv:cnv_general'] });
    expect(qc.getQueryState(billing)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(general)?.isInvalidated).toBe(true);
  });
});

describe('optimistic updates', () => {
  const seed = () => {
    const qc = new QueryClient();
    qc.setQueryData(queryKeys.conversations.bootstrap({ params: B }), bootstrap());
    qc.setQueryData(queryKeys.messages.list({ params: CONV }), {
      messages: [
        message('msg_1', {
          reactions: [
            {
              value: 'finally',
              count: 3,
              mine: false,
              principalIds: ['prn_banjo', 'prn_waffle', 'prn_neo'],
            },
          ],
        }),
      ],
      before: null,
      hasMore: false,
    });
    return qc;
  };
  const ids = (qc: QueryClient) =>
    qc.getQueryData(queryKeys.messages.list({ params: CONV }))?.messages.map((m) => m.id);

  it('keeps one copy when the realtime echo beats the HTTP response', () => {
    const qc = seed();
    addOptimisticMessage(qc, {
      conversationId: 'cnv_chat',
      authorId: 'prn_mara',
      text: 'Ship it',
      clientId: 'c1',
      createdAt: t(2),
    });
    const server = message('msg_2', { createdAt: t(2), text: 'Ship it', clientId: 'c1' });
    confirmOptimisticMessage(qc, 'c1', server); // as the realtime reducer would
    confirmOptimisticMessage(qc, 'c1', server);
    expect(ids(qc)).toEqual(['msg_1', 'msg_2']);
  });

  it('rolls a failed send back', () => {
    const qc = seed();
    addOptimisticMessage(qc, {
      conversationId: 'cnv_chat',
      authorId: 'prn_mara',
      text: 'Ship it',
      clientId: 'c1',
      createdAt: t(2),
    });
    rollbackOptimisticMessage(qc, 'cnv_chat', 'c1');
    expect(ids(qc)).toEqual(['msg_1']);
  });

  it('decides an approval everywhere and rolls it back', () => {
    const qc = seed();
    const modal = queryKeys.approvals.get({ params: { ...B, number: 12 } });
    qc.setQueryData(modal, { approval: approval(), eventId: null } satisfies ApprovalResponse);
    expect(findCachedApproval(qc, 12)?.id).toBe('apr_12');
    const snap = applyOptimisticDecision(qc, 12, 'approve', 'prn_mara', t(20));
    const decided = qc.getQueryData(modal)?.approval;
    expect(decided).toMatchObject({ state: 'approved', decidedById: 'prn_mara', decidedAt: t(20) });
    expect(decided?.conditions[0]?.met).toBe(true);
    applyOptimisticDecision(qc, 12, 'undo', 'prn_mara', t(21));
    expect(qc.getQueryData(modal)?.approval).toMatchObject({ state: 'pending', decidedById: null });
    restore(qc, snap ?? []);
    expect(qc.getQueryData(modal)?.approval.state).toBe('pending');
    expect(applyOptimisticDecision(qc, 99, 'approve', 'prn_mara')).toBeNull();
  });
});

describe('mergeLogLines', () => {
  const mk = (seq: number, label = ''): RunLogLine => ({
    seq,
    at: '2026-07-15T10:00:00.000Z',
    text: `line ${seq}${label}`,
  });

  const referenceMerge = (lines: readonly RunLogLine[], incoming: readonly RunLogLine[], cap = 500) => {
    const known = new Set(lines.map((l) => l.seq));
    const fresh = incoming.filter((l) => !known.has(l.seq));
    if (!fresh.length) return lines as RunLogLine[];
    const effCap = cap > 0 ? cap : 0;
    if (effCap === 0) return [];
    const merged = [...lines, ...fresh].sort((a, b) => a.seq - b.seq);
    return merged.length > effCap ? merged.slice(merged.length - effCap) : merged;
  };

  it('keeps immutability, exact no-op references, ascending append, and cap trimming', () => {
    const base = Object.freeze([mk(1), mk(2), mk(3)]);
    const inc = Object.freeze([mk(4), mk(5)]);

    expect(mergeLogLines(base, [])).toBe(base);
    expect(mergeLogLines(base, [mk(1), mk(3)])).toBe(base);

    const appended = mergeLogLines(base, inc);
    expect(appended).not.toBe(base);
    expect(appended).toEqual(referenceMerge(base, inc));

    // Cap enforcement on large ascending streaming input
    const full = Object.freeze(Array.from({ length: 500 }, (_, i) => mk(i + 1)));
    const next = Object.freeze(Array.from({ length: 40 }, (_, i) => mk(501 + i)));
    const trimmed = mergeLogLines(full, next, 500);
    expect(trimmed).toEqual(referenceMerge(full, next, 500));
    expect(trimmed).toHaveLength(500);
    expect(trimmed[0]?.seq).toBe(41);
    expect(trimmed[499]?.seq).toBe(540);

    // Incoming larger than cap on its own, plus cap <= 0
    const huge = Array.from({ length: 600 }, (_, i) => mk(1000 + i));
    expect(mergeLogLines(base, huge, 500)).toEqual(referenceMerge(base, huge, 500));
    expect(mergeLogLines(base, inc, 0)).toEqual([]);
    expect(mergeLogLines(base, inc, -5)).toEqual([]);
    expect(mergeLogLines(base, [mk(2)], 0)).toBe(base);
  });

  it('matches reference behavior on out-of-order batches, overlaps, intra-batch duplicates, unsorted lines, and NaN seq', () => {
    const base = [mk(10), mk(20), mk(30)];
    const ooo = [mk(35), mk(20, 'dup'), mk(5), mk(25), mk(25, 'second')];
    expect(mergeLogLines(base, ooo)).toEqual(referenceMerge(base, ooo));
    expect(mergeLogLines(base, ooo, 4)).toEqual(referenceMerge(base, ooo, 4));

    const unsorted = [mk(30), mk(10), mk(20)];
    expect(mergeLogLines(unsorted, [mk(40), mk(5), mk(10, 'dup')])).toEqual(
      referenceMerge(unsorted, [mk(40), mk(5), mk(10, 'dup')]),
    );

    const withNaN = [mk(Number.NaN, 'nan'), mk(15)];
    expect(mergeLogLines(base, withNaN)).toEqual(referenceMerge(base, withNaN));
  });
});
