import { QueryClient } from '@tanstack/query-core';
import { type InboxRowOptions, inboxRows } from '@whombat/client/chat/inbox';
import { clientTree } from '@whombat/client/i18n/catalog';
import { CHAT_AREA_WORDS } from '@whombat/client/i18n/messages/chatWork/chat';
import { QUERY_ROOT } from '@whombat/client/query/keys';
import { mergeLogLines } from '@whombat/client/query/reducers';
import { collectSavedReads, SAVED_READ_ENDPOINTS, savedReadPolicy } from '@whombat/client/query/savedReads';
import type { ChatThread, RunLogLine } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { inboxRowsBaseline, mergeLogLinesBaseline } from '../baselines/12-client-inbox-baseline.ts';
import {
  collectSavedReadsFast,
  SavedReadsJsonCache,
  serializeSavedReads,
  WEB_SNAPSHOT_MAX_CHARS,
} from '../prototypes/12-client-inbox-cache.ts';

function makeThreads(timestamps: readonly string[]): ChatThread[] {
  return timestamps.map((iso, i) => ({
    conversationId: 'conv_main',
    room: 'chat',
    rootId: `msg_r_${i}`,
    authorId: i % 2 === 0 ? 'usr_me' : 'usr_other',
    text: `Check https://app.example.com/item/${i}`,
    createdAt: iso,
    replyCount: i % 4,
    lastAt: iso,
    working: i % 5 === 0,
    waiting: i % 7 === 0,
    handedOver: i % 9 === 0,
    last:
      i % 6 === 0
        ? undefined
        : {
            authorId: i % 2 === 0 ? 'agt_dusty' : 'usr_me',
            text: `Reply ${i} with https://www.example.com/path`,
            at: iso,
          },
    repo: i % 3 === 0 ? { fullName: 'org/whombat', name: 'whombat', iconUrl: null } : null,
    title: i % 4 === 0 ? { text: `Fix #${i} · whombat`, by: 'person' } : null,
    job: i % 8 === 0 ? { outcome: 'completed', endedAt: iso } : null,
  }));
}

describe('Path 12: Integrated Client Inbox, Immutable Log Merge & Persisted Reads equivalence', () => {
  it('12a integrated clientTree returns deep-frozen trees preserving en, nl, and pseudo locales', () => {
    const enTree = clientTree('en', CHAT_AREA_WORDS);
    const nlTree = clientTree('nl', CHAT_AREA_WORDS);
    const pseudoTree = clientTree('pseudo', CHAT_AREA_WORDS);

    expect(Object.isFrozen(enTree)).toBe(true);
    expect(Object.isFrozen(enTree.inbox)).toBe(true);
    expect(clientTree('en', CHAT_AREA_WORDS)).toBe(enTree);
    expect(nlTree.inbox.waitingForYou).not.toBe(enTree.inbox.waitingForYou);
    expect(pseudoTree.inbox.waitingForYou).not.toBe(enTree.inbox.waitingForYou);
  });

  it('12a integrated inboxRows matches frozen baseline identically across EN, NL, pseudo, and Europe/Amsterdam DST days', () => {
    // Include spring-forward (2026-03-29 23h day) & fall-back (2026-10-25 25h day) in Europe/Amsterdam!
    const scenarios: { label: string; now: number; times: string[] }[] = [
      {
        label: 'spring-forward 23h DST day',
        now: Date.parse('2026-03-29T18:15:00+02:00'),
        times: [
          '2026-03-29T00:30:00+01:00', // before 02:00->03:00 jump
          '2026-03-29T01:45:00+01:00', // 15 min before jump
          '2026-03-29T03:05:00+02:00', // 5 min after jump
          '2026-03-29T17:50:00+02:00', // afternoon same day
          '2026-03-28T23:55:00+01:00', // yesterday
          '2026-03-25T12:00:00+01:00', // 4 days ago
          '2026-03-10T10:00:00+01:00', // same year > 7 days ago
          '2025-12-31T23:30:00+01:00', // previous year
        ],
      },
      {
        label: 'fall-back 25h DST day',
        now: Date.parse('2026-10-25T20:00:00+01:00'),
        times: [
          '2026-10-25T00:15:00+02:00', // before 03:00->02:00 fallback
          '2026-10-25T02:30:00+02:00', // first 02:30
          '2026-10-25T02:30:00+01:00', // second 02:30
          '2026-10-25T19:45:00+01:00', // evening same day
          '2026-10-24T22:00:00+02:00', // yesterday
          '2026-10-20T09:00:00+02:00', // 5 days ago
          '2026-10-01T10:00:00+02:00', // > 7 days ago
          '2025-10-25T10:00:00+01:00', // previous year
        ],
      },
      {
        label: 'normal summer day + DST day within 7-day window',
        now: Date.parse('2026-04-01T12:00:00+02:00'),
        times: [
          '2026-04-01T11:30:00+02:00',
          '2026-03-31T10:00:00+02:00',
          '2026-03-30T10:00:00+02:00',
          '2026-03-29T01:30:00+01:00', // DST day inside 7-day window!
          '2026-03-29T15:00:00+02:00',
          '2026-03-27T08:00:00+01:00',
          '2026-03-20T08:00:00+01:00',
        ],
      },
    ];

    for (const sc of scenarios) {
      const threads = makeThreads(sc.times);
      const unread = new Map<string, number>([[threads[1]?.rootId ?? '', 3]]);
      for (const locale of [undefined, 'en', 'nl', 'pseudo'] as const) {
        const opts: InboxRowOptions = {
          me: 'usr_me',
          agentId: 'agt_dusty',
          agentName: 'Dusty',
          nameOf: () => 'Sam',
          now: sc.now,
          timeZone: 'Europe/Amsterdam',
          openRootId: threads[0]?.rootId,
          locale,
        };
        const expected = inboxRowsBaseline(threads, unread, opts);
        const actual = inboxRows(threads, unread, opts);
        expect(actual, `${sc.label} (${String(locale)})`).toEqual(expected);
      }
    }
  });

  it('12b savedReads produces byte-identical JSON across cold, 1-query mutation, 304 refetch, archived/error exclusion, and budget eviction', () => {
    vi.useFakeTimers();
    const t0 = Date.UTC(2026, 6, 15, 12, 0, 0);
    vi.setSystemTime(t0);

    try {
      const qc = new QueryClient();
      const policy = savedReadPolicy(SAVED_READ_ENDPOINTS);
      const cache = new SavedReadsJsonCache();

      const meKey = [QUERY_ROOT, 'me.get', {}, {}] as const;
      const conv1Key = [QUERY_ROOT, 'messages.list', { conversationId: 'conv_1' }, {}] as const;
      const conv2Key = [QUERY_ROOT, 'messages.list', { conversationId: 'conv_2' }, {}] as const;
      const archivedConvKey = [QUERY_ROOT, 'conversations.get', { conversationId: 'conv_arch' }, {}] as const;
      const archivedMsgsKey = [QUERY_ROOT, 'messages.list', { conversationId: 'conv_arch' }, {}] as const;

      const sharedMeData = { id: 'usr_1', name: 'Alice' };
      qc.setQueryData(meKey, sharedMeData);
      qc.setQueryData(conv1Key, {
        messages: [
          { id: 'm1', text: 'hello' },
          { id: 'msg_local-1', text: 'unsent' },
        ],
      });
      qc.setQueryData(conv2Key, {
        messages: [{ id: 'm2', text: 'world' }],
      });
      qc.setQueryData(archivedConvKey, {
        conversation: { id: 'conv_arch', archivedAt: '2026-01-01T00:00:00Z' },
      });
      qc.setQueryData(archivedMsgsKey, { messages: [{ id: 'ma', text: 'should be excluded' }] });

      // Real query hashes in `opened`
      const opened = new Map<string, number>();
      const q1 = qc.getQueryCache().find({ queryKey: conv1Key });
      const q2 = qc.getQueryCache().find({ queryKey: conv2Key });
      if (q1) opened.set(q1.queryHash, t0);
      if (q2) opened.set(q2.queryHash, t0 - 5000);

      // 1. Cold full save
      const baseCold = serializeSavedReads(collectSavedReads(qc, policy, { opened }), t0);
      const fastCold = serializeSavedReads(collectSavedReadsFast(qc, policy, cache, { opened }), t0);
      expect(fastCold).toBe(baseCold);
      expect(fastCold).not.toContain('conv_arch');
      expect(fastCold).not.toContain('msg_local-1');

      // 2. 1-query mutation
      vi.setSystemTime(t0 + 10_000);
      qc.setQueryData(conv1Key, {
        messages: [
          { id: 'm1', text: 'hello' },
          { id: 'm3', text: 'new' },
        ],
      });
      const baseMut = serializeSavedReads(collectSavedReads(qc, policy, { opened }), t0 + 10_000);
      const fastMut = serializeSavedReads(collectSavedReadsFast(qc, policy, cache, { opened }), t0 + 10_000);
      expect(fastMut).toBe(baseMut);

      // 3. 304 structural-sharing refetch: SAME `data` ref, bumped `dataUpdatedAt` & `dataUpdateCount`!
      vi.setSystemTime(t0 + 25_000);
      qc.setQueryData(meKey, sharedMeData);
      const base304 = serializeSavedReads(collectSavedReads(qc, policy, { opened }), t0 + 25_000);
      const fast304 = serializeSavedReads(collectSavedReadsFast(qc, policy, cache, { opened }), t0 + 25_000);
      expect(fast304).toBe(base304);
      expect(fast304).toContain(`"dataUpdatedAt":${t0 + 25_000}`);

      // 4. Error query exclusion (query with failed state after data -> carry/drop)
      const errKey = [QUERY_ROOT, 'hosts.status', {}, {}] as const;
      qc.setQueryData(errKey, { hosts: [] });
      const errQuery = qc.getQueryCache().find({ queryKey: errKey });
      errQuery?.setState({ status: 'error', error: new Error('forbidden'), errorUpdatedAt: t0 + 30_000 });
      const baseErr = serializeSavedReads(collectSavedReads(qc, policy, { opened }), t0 + 30_000);
      const fastErr = serializeSavedReads(collectSavedReadsFast(qc, policy, cache, { opened }), t0 + 30_000);
      expect(fastErr).toBe(baseErr);

      // 5. Budget eviction at 450,000-char limit (use tight budget to exercise eviction path cleanly)
      const tightBudget = (baseErr?.length ?? 1000) - 80;
      const baseEvict = serializeSavedReads(
        collectSavedReads(qc, policy, { opened }),
        t0 + 30_000,
        tightBudget,
      );
      const fastEvict = serializeSavedReads(
        collectSavedReadsFast(qc, policy, cache, { opened }),
        t0 + 30_000,
        tightBudget,
      );
      expect(fastEvict).toBe(baseEvict);
      expect(WEB_SNAPSHOT_MAX_CHARS).toBe(450_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('integrated mergeLogLines matches frozen baseline identically on ascending, out-of-order, no-op ref, dupes, and 500-line cap', () => {
    const mk = (seq: number, label = ''): RunLogLine => ({
      seq,
      at: '2026-07-15T10:00:00.000Z',
      text: `line ${seq}${label}`,
    });

    // 1. Strictly ascending append
    const base = [mk(1), mk(2), mk(3)];
    const inc = [mk(4), mk(5)];
    expect(mergeLogLines(base, inc)).toEqual(mergeLogLinesBaseline(base, inc));

    // 2. No-op returns exact same reference
    expect(mergeLogLines(base, [])).toBe(base);
    expect(mergeLogLines(base, [mk(1), mk(3)])).toBe(base);

    // 3. Out-of-order merge with overlapping duplicates
    const ooo = [mk(5), mk(2, 'dup'), mk(0), mk(4)];
    expect(mergeLogLines(base, ooo)).toEqual(mergeLogLinesBaseline(base, ooo));

    // 4. Intra-incoming duplicate seq retention (matches baseline Set(lines) behavior)
    const dupes = [mk(4, 'a'), mk(4, 'b'), mk(6)];
    expect(mergeLogLines(base, dupes)).toEqual(mergeLogLinesBaseline(base, dupes));

    // 5. Unsorted existing lines fallback
    const unsorted = [mk(3), mk(1), mk(2)];
    expect(mergeLogLines(unsorted, [mk(4), mk(0)])).toEqual(mergeLogLinesBaseline(unsorted, [mk(4), mk(0)]));

    // 6. 500-line cap enforcement (both ascending and out-of-order)
    const full500 = Array.from({ length: 500 }, (_, i) => mk(i + 1));
    const more10 = Array.from({ length: 10 }, (_, i) => mk(501 + i));
    const resCap = mergeLogLines(full500, more10, 500);
    expect(resCap).toEqual(mergeLogLinesBaseline(full500, more10, 500));
    expect(resCap).toHaveLength(500);
    expect(resCap[0]?.seq).toBe(11);
    expect(resCap[499]?.seq).toBe(510);
  });
});
