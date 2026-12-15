/**
 * Unit tests for `RingBuffer`, `jsonByteLength`, and `SessionEventLog` (no Postgres required):
 * eviction, shrink-after-burst memory release, single- and multi-topic replay, GDPR erasure across
 * ring/buffer/in-flight/evicted/awaiting states, same-viewer vs distinct-viewer `fillFrame` coalescing
 * and member access separation, strict FIFO ordering, overflow, and subscription cleanup.
 */
import { type RealtimeEvent, topics } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as memberViews from '../members/approval-view';
import type { PrincipalRow } from '../read/principals';
import { type BusFrame, RealtimeBus } from '../realtime/bus';
import * as frameFilling from '../realtime/fill';
import * as hub from '../realtime/hub';
import type { Services } from '../services';
import { jsonByteLength, MAX_PENDING_PER_SUBSCRIPTION, RingBuffer, SessionEventLog } from './events';

const BURROW = 'bur_example';
const RUN = 'run_example';
const CONV = 'cnv_example';
const AT = '2026-12-15T06:00:00.000Z';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makePrincipalRow(id: string, accountId: string, memberAccess: string | null = null): PrincipalRow {
  return {
    id,
    burrowId: BURROW,
    accountId,
    kind: 'person',
    memberAccess,
    b: BURROW,
  } as unknown as PrincipalRow;
}

function logFrame(seq: number, text: string): BusFrame {
  return {
    topic: topics.run(RUN),
    at: AT,
    eventId: null,
    event: { type: 'run.log', runId: RUN, runNumber: 1, lines: [{ seq, at: AT, text }] },
  };
}

function automationFrame(id: string): BusFrame {
  return {
    topic: topics.burrow(BURROW),
    at: AT,
    eventId: null,
    event: {
      type: 'automation.run.updated',
      run: {
        id,
        number: 1,
        burrowId: BURROW,
        automationId: 'aut_example',
        automationName: 'Example',
        version: 1,
        status: 'running',
        trigger: {
          kind: 'manual',
          summary: 'Example',
          actorId: null,
          eventId: null,
          messageId: null,
          scheduledFor: null,
        },
        conversationId: CONV,
        threadRootId: null,
        causalDepth: 0,
        startedById: null,
        test: false,
        createdAt: AT,
        startedAt: AT,
        finishedAt: null,
        error: null,
        tokens: null,
        steps: [],
      },
    },
  };
}

function messageFrame(id: string, text: string): BusFrame {
  return {
    topic: topics.conversation(CONV),
    at: AT,
    eventId: null,
    event: {
      type: 'message.created',
      message: {
        id,
        burrowId: BURROW,
        conversationId: CONV,
        authorId: 'prn_owner',
        text,
        createdAt: AT,
        editedAt: null,
        deletedAt: null,
        threadRootId: null,
        replyCount: 0,
        lastReplyAt: null,
        threadParticipantIds: [],
        reactions: [],
        attachments: [],
        mentions: [],
        pinned: false,
        card: null,
      },
    } as unknown as RealtimeEvent,
  };
}

function typingFrame(): BusFrame {
  return {
    topic: topics.conversation(CONV),
    at: AT,
    eventId: null,
    event: {
      type: 'typing',
      conversationId: CONV,
      threadRootId: null,
      principalId: 'prn_agent',
      active: true,
      expiresAt: AT,
    },
  };
}

function createHarness(
  options: { maxAgeMs?: number; maxCount?: number; maxBytes?: number } = {},
  principalsByAccount: Record<string, PrincipalRow> = {
    acc_owner: makePrincipalRow('prn_owner', 'acc_owner'),
  },
) {
  const bus = new RealtimeBus();
  let currentAccount = 'acc_owner';
  const warn = vi.fn();
  const db = {
    delete: async () => {},
    select: () => ({
      from: () => ({
        where: async () => [principalsByAccount[currentAccount] ?? principalsByAccount.acc_owner],
      }),
    }),
  };
  const services = {
    bus,
    clock: () => new Date(AT),
    db,
    log: { warn },
  } as unknown as Services;
  const log = new SessionEventLog(services, {
    maxAgeMs: options.maxAgeMs ?? 60_000,
    maxCount: options.maxCount ?? 100_000,
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
  });
  return {
    bus,
    log,
    warn,
    setAccount(accountId: string) {
      currentAccount = accountId;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RingBuffer', () => {
  it('preserves FIFO order across wrap-around, growth, deletion, contiguous append, and shrink', () => {
    const ring = new RingBuffer<number>();
    const expected: number[] = [];
    for (let i = 0; i < 500; i += 1) {
      ring.push(i);
      expected.push(i);
      if (i % 3 === 0) {
        expect(ring.shift()).toBe(expected.shift());
      }
    }
    expect(ring.capacity).toBeGreaterThanOrEqual(512);
    // Delete a middle item while wrapped.
    expect(ring.delete(expected[100] as number)).toBe(true);
    expected.splice(100, 1);
    expect(ring.delete(-999)).toBe(false);

    const out: number[] = [];
    expect(ring.appendMatchingFrom(50, out, (n) => n % 2 === 0)).toBe(true);
    expect(out).toEqual(expected.slice(50).filter((n) => n % 2 === 0));

    while (expected.length > 0) expect(ring.shift()).toBe(expected.shift());
    expect(ring.length).toBe(0);
    expect(ring.shift()).toBeUndefined();
    expect(ring.capacity).toBe(32);

    const rebuilt = RingBuffer.fromArray([10, 20, 30, 40]);
    expect(rebuilt.length).toBe(4);
    expect(rebuilt.peek()).toBe(10);
    expect(rebuilt.at(3)).toBe(40);
  });
});

describe('jsonByteLength', () => {
  it('matches Buffer.byteLength(JSON.stringify(value)) across tricky inputs', () => {
    const deep: Record<string, unknown> = { leaf: 'ok' };
    let cursor = deep;
    for (let i = 0; i < 160; i += 1) {
      const next: Record<string, unknown> = { i };
      cursor.next = next;
      cursor = next;
    }
    const samples: unknown[] = [
      null,
      true,
      false,
      0,
      -0,
      42.125,
      1e-10,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '',
      'plain ascii',
      'quotes " and slash \\',
      '\x00\x07\b\t\n\x0b\f\r\x10\x1f',
      'café € ❄️ 🚀',
      '\ud800',
      '\udfff',
      '\ud800\udf11',
      'tail-\ud83d',
      ['a', undefined, () => {}, Symbol('s'), new Date(AT), { toJSON: () => 'custom' }],
      {
        keep: 1,
        dropUndef: undefined,
        dropFn: () => {},
        dropSym: Symbol('s'),
        dropToJson: { toJSON: () => undefined },
        keepToJson: { toJSON: (k: string) => `k:${k}` },
        when: new Date(AT),
        '\n\ud800': [1].concat(new Array(1), [3]),
      },
      Object.assign(Object.create(null), { bare: 'yes' }),
      deep,
    ];
    for (const sample of samples) {
      expect(jsonByteLength(sample)).toBe(Buffer.byteLength(JSON.stringify(sample), 'utf8'));
    }
    expect(() => jsonByteLength(1n)).toThrow(TypeError);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => jsonByteLength(cyclic)).toThrow(TypeError);
  });
});

describe('SessionEventLog', () => {
  it('replays across multiple topics in strict id order, skips empty buckets, and shrinks ring capacity on sweep', async () => {
    const { bus, log } = createHarness({ maxCount: 200 });
    await log.start();
    try {
      const runTopic = topics.run(RUN);
      const burrowTopic = topics.burrow(BURROW);
      const emptyTopic = topics.conversation(CONV);
      for (let i = 1; i <= 500; i += 1) {
        bus.publish(i % 4 === 0 ? automationFrame(`arn_${i}`) : logFrame(i, `line-${i}`));
      }
      expect(log.currentFloor).toBe(300);
      const seen: number[] = [];
      const res = await log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: (e) => seen.push(Number(e.cursor?.split('.').at(-1))),
          overflow: () => {
            throw new Error('unexpected overflow');
          },
        },
        { id: 'multi', topics: [runTopic, emptyTopic, burrowTopic], after: log.cursor(1, 300) },
      );
      expect(res.snapshotRequired).toBeNull();
      expect(seen).toEqual(Array.from({ length: 200 }, (_, i) => 301 + i));

      // Non-matching erase leaves buckets and deliveries intact.
      expect(log.erase({ burrowId: BURROW, runIds: ['arn_missing'] })).toBe(0);

      // Erase one automation run and publish on a third topic to cover both 2-way merge (with erasure) and 3+ topic sort.
      expect(log.erase({ burrowId: BURROW, runIds: ['arn_304'] })).toBe(1);
      const twoTopicSeen: number[] = [];
      await log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: (e) => twoTopicSeen.push(Number(e.cursor?.split('.').at(-1))),
          overflow: () => {
            throw new Error('unexpected overflow');
          },
        },
        { id: 'two-erased', topics: [runTopic, burrowTopic], after: log.cursor(1, 300) },
      );
      expect(twoTopicSeen).toEqual(Array.from({ length: 200 }, (_, i) => 301 + i).filter((id) => id !== 304));

      vi.spyOn(hub, 'authorizeTopic').mockResolvedValue({ ok: true });
      bus.publish(messageFrame('msg_501', 'third topic'));
      const threeTopicSeen: number[] = [];
      await log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: (e) => threeTopicSeen.push(Number(e.cursor?.split('.').at(-1))),
          overflow: () => {
            throw new Error('unexpected overflow');
          },
        },
        { id: 'three', topics: [runTopic, emptyTopic, burrowTopic], after: log.cursor(1, 495) },
      );
      expect(threeTopicSeen).toEqual([496, 497, 498, 499, 500, 501]);

      // Sweeping everything releases the ring's backing array back to the minimum capacity.
      const internal = log as unknown as { ring: RingBuffer<unknown> };
      expect(internal.ring.capacity).toBeGreaterThanOrEqual(256);
      expect(await log.sweep(new Date(Date.parse(AT) + 60_000))).toBe(200);
      expect(log.currentFloor).toBe(501);
      expect(internal.ring.capacity).toBe(32);
    } finally {
      log.close();
    }
  });

  it('coalesces simultaneous in-flight fillFrame per (row, viewer), separates distinct viewers, never caches post-settlement, and respects member revocation', async () => {
    const owner = makePrincipalRow('prn_owner', 'acc_owner', null);
    const memberA = makePrincipalRow('prn_member_a', 'acc_member_a', 'talk');
    const memberB = makePrincipalRow('prn_member_b', 'acc_member_b', 'talk');
    const h = createHarness({}, { acc_owner: owner, acc_member_a: memberA, acc_member_b: memberB });
    vi.spyOn(hub, 'authorizeTopic').mockResolvedValue({ ok: true });
    let memberAAllowed = true;
    vi.spyOn(hub, 'memberMayReceive').mockImplementation(async (_svc, who) =>
      who.id === 'prn_member_a' ? memberAAllowed : true,
    );
    vi.spyOn(memberViews, 'memberActivityFacts').mockResolvedValue(new Map() as never);
    vi.spyOn(memberViews, 'eventForMember').mockImplementation((event) => {
      if (event.type === 'message.created') {
        return { ...event, message: { ...event.message, text: `${event.message.text} [member]` } };
      }
      return event;
    });

    const gate = deferred();
    const fillCalls: string[] = [];
    vi.spyOn(frameFilling, 'fillFrame').mockImplementation(async (_db, event, viewerId) => {
      fillCalls.push(viewerId);
      if (event.type === 'message.created' && event.message.id === 'msg_shared') {
        await gate.promise;
      }
      if (event.type === 'message.created') {
        return { ...event, message: { ...event.message, text: `${event.message.text} (${viewerId})` } };
      }
      return event;
    });

    await h.log.start();
    try {
      const convTopic = topics.conversation(CONV);
      const got: Record<string, string[]> = { o1: [], o2: [], ma: [], mb: [] };
      const subFor = async (account: string, id: string) => {
        h.setAccount(account);
        const r = await h.log.subscribe(
          {
            accountId: account,
            generation: 1,
            protocolMinor: 200,
            send: (e) => {
              if (e.event.type === 'message.created') got[id]?.push(e.event.message.text);
            },
            overflow: () => {
              throw new Error('unexpected overflow');
            },
          },
          { id, topics: [convTopic], after: null },
        );
        expect(r.denied).toEqual([]);
        return r;
      };
      await subFor('acc_owner', 'o1');
      await subFor('acc_owner', 'o2');
      await subFor('acc_member_a', 'ma');
      await subFor('acc_member_b', 'mb');

      h.bus.publish(messageFrame('msg_shared', 'hello'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      gate.resolve();
      await h.log.flushed();

      // Two owner subscriptions share 1 fillFrame; each member gets its own.
      expect(fillCalls.filter((v) => v === 'prn_owner')).toHaveLength(1);
      expect(fillCalls.filter((v) => v === 'prn_member_a')).toHaveLength(1);
      expect(fillCalls.filter((v) => v === 'prn_member_b')).toHaveLength(1);
      expect(got.o1).toEqual(['hello (prn_owner)']);
      expect(got.o2).toEqual(['hello (prn_owner)']);
      expect(got.ma).toEqual(['hello (prn_member_a) [member]']);
      expect(got.mb).toEqual(['hello (prn_member_b) [member]']);

      // Replaying after settlement runs fillFrame again (no post-settlement cache).
      h.setAccount('acc_owner');
      await h.log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: () => {},
          overflow: () => {},
        },
        { id: 'o3', topics: [convTopic], after: h.log.cursor(1, 0) },
      );
      expect(fillCalls.filter((v) => v === 'prn_owner')).toHaveLength(2);

      // Revoking memberA's channel access drops subsequent frames for memberA only.
      memberAAllowed = false;
      h.bus.publish(messageFrame('msg_next', 'secret'));
      await h.log.flushed();
      expect(got.ma).toEqual(['hello (prn_member_a) [member]']);
      expect(got.o1).toEqual(['hello (prn_owner)', 'secret (prn_owner)']);
      expect(got.mb).toEqual(['hello (prn_member_b) [member]', 'secret (prn_member_b) [member]']);
    } finally {
      h.log.close();
    }
  });

  it('keeps run.log strictly behind pending async-enriched rows, suppresses erased in-flight rows, and handles re-entrant publish and close', async () => {
    const h = createHarness({ maxCount: 2 });
    const started = deferred();
    const release = deferred();
    vi.spyOn(frameFilling, 'fillFrame').mockImplementation(async (_db, event) => {
      if (event.type === 'automation.run.updated') {
        started.resolve();
        await release.promise;
      }
      return event;
    });
    await h.log.start();
    try {
      const order: string[] = [];
      let publishedReentrant = false;
      const sub = await h.log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: (e) => {
            if (e.event.type === 'run.log') {
              const line = e.event.lines?.[0]?.text ?? '';
              order.push(`log:${line}`);
              if (!publishedReentrant) {
                publishedReentrant = true;
                h.bus.publish(logFrame(99, 'reentrant'));
              }
            } else {
              order.push(e.event.type);
            }
          },
          overflow: () => {
            throw new Error('unexpected overflow');
          },
        },
        {
          id: 'ord',
          topics: [topics.burrow(BURROW), topics.run(RUN), topics.conversation(CONV)],
          after: null,
        },
      );
      h.bus.publish(automationFrame('arn_erase'));
      await started.promise;
      h.bus.publish(logFrame(1, 'after-async'));
      h.bus.publish(typingFrame());
      // Nothing overtakes the pending async-enriched frame.
      expect(order).toEqual([]);
      // Evict and erase arn_erase while its fill is still awaited.
      h.bus.publish(logFrame(2, 'evict-1'));
      h.bus.publish(logFrame(3, 'evict-2'));
      h.bus.erase({ burrowId: BURROW, runIds: ['arn_erase'] });
      release.resolve();
      await h.log.flushed();
      expect(order).toEqual(['log:after-async', 'typing', 'log:evict-1', 'log:evict-2', 'log:reentrant']);
      sub.close();

      // Closing while pending items are queued immediately clears inFlight/pending and suppresses delivery.
      let overflows = 0;
      const slow = await h.log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: () => {
            throw new Error('should not send after overflow');
          },
          overflow: () => {
            overflows += 1;
          },
        },
        { id: 'slow', topics: [topics.run(RUN)], after: null },
      );
      const subs = (
        h.log as unknown as { subs: Set<{ id: string; inFlight: Set<unknown>; pending: number }> }
      ).subs;
      const slowState = [...subs].find((s) => s.id === 'slow');
      for (let i = 0; i < MAX_PENDING_PER_SUBSCRIPTION; i += 1) h.bus.publish(logFrame(100 + i, 'x'));
      expect(overflows).toBe(0);
      expect(slowState?.pending).toBe(MAX_PENDING_PER_SUBSCRIPTION);
      h.bus.publish(logFrame(9999, 'overflow'));
      expect(overflows).toBe(1);
      expect(slowState?.pending).toBe(0);
      expect(slowState?.inFlight.size).toBe(0);
      slow.close();

      // Throwing during run.log send logs a warning and triggers overflow.
      await h.log.subscribe(
        {
          accountId: 'acc_owner',
          generation: 1,
          protocolMinor: 200,
          send: () => {
            throw new Error('socket gone');
          },
          overflow: () => {
            overflows += 1;
          },
        },
        { id: 'err', topics: [topics.run(RUN)], after: null },
      );
      h.bus.publish(logFrame(10000, 'boom'));
      await h.log.flushed();
      expect(overflows).toBe(2);
      expect(h.warn).toHaveBeenCalledTimes(1);
    } finally {
      h.log.close();
    }
  });
});
