/**
 * Unit tests for `ReadMemoCache`, `isValidJsonValue`, `etagFromJson`, and `spliceResult`:
 * validation parity, identity isolation, single-flight coalescing & abort safety, erasure barriers,
 * freshness across bus/control/TTL invalidation, and strict memory bounds (no Postgres required).
 */
import { REALTIME_EVENT_TOPICS, type RealtimeEvent } from '@whombat/core';
import { SESSION_MAX_CONTROL_BYTES, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES } from '@whombat/protocol';
import { decodeApplianceMessage, encodeSessionMessage, SessionEncodeError } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { RealtimeBus } from '../realtime/bus';
import {
  computeContentEtagWithSize,
  ETAG_MIN_BYTES,
  encodeSplicedNotModifiedPayload,
  encodeSplicedResultPayload,
  isValidJsonValue,
  MEMOIZED_READ_OPS,
  ReadMemoCache,
  RUN_PROGRESS_INDEPENDENT_OPS,
  spliceResult,
} from './read-cache';
import type { SessionPrincipal } from './trust';

function makePrincipal(overrides: Partial<SessionPrincipal> = {}): SessionPrincipal {
  return {
    peerId: '12D3KooWTestOwnerPeer1111111111111111111111111111111',
    publicKey: '00'.repeat(32),
    endpoint: null,
    account: { id: 'acc_owner_1', preferences: { locale: 'nl-NL' } },
    authzGeneration: 1,
    protocolMinor: 110,
    ...overrides,
  } as unknown as SessionPrincipal;
}

describe('validation parity and wire splicing', () => {
  it('accepts valid JSON values and rejects every non-JSON value that encodeSessionMessage rejects', () => {
    expect(isValidJsonValue(null)).toBe(true);
    expect(isValidJsonValue('hello')).toBe(true);
    expect(isValidJsonValue(42.5)).toBe(true);
    expect(isValidJsonValue(false)).toBe(true);
    expect(isValidJsonValue([1, 'a', { nested: [true, null] }])).toBe(true);
    expect(isValidJsonValue(Object.assign(Object.create(null), { ok: 1 }))).toBe(true);

    const sym = Symbol('extra');
    const ownProto = Object.defineProperty({}, '__proto__', {
      value: { bad: 1 },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;

    expect(isValidJsonValue(undefined)).toBe(false);
    // Top-level undefined normalizes via `output ?? null` just like `SessionConnection.answer`.
    expect(computeContentEtagWithSize(undefined).outputJson).toBe('null');

    const invalidCases: unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      { a: undefined },
      [1, undefined],
      new Date(),
      { at: new Date() },
      new Map(),
      new Set(),
      /abc/,
      { [sym]: 'x' },
      ownProto,
      cyclic,
      () => {},
    ];

    for (const bad of invalidCases) {
      expect(isValidJsonValue(bad)).toBe(false);
      // computeContentEtagWithSize must never attach `outputJson` for invalid JSON values.
      expect(computeContentEtagWithSize(bad).outputJson).toBeUndefined();
    }
  });

  it('produces byte-identical result, compressed, and notModified payloads to encodeSessionMessage', () => {
    const sample = {
      summary: { needsYou: 3, working: 1, problems: 0 },
      things: Array.from({ length: 10 }, (_, i) => ({
        id: `thing_${i}`,
        name: `Service ${i}`,
        line: `Alles werkt normaal (${i})`,
      })),
      generatedAt: '2026-12-15T04:00:00.000Z',
    };
    const { etag, bytes, outputJson } = computeContentEtagWithSize(sample);
    expect(outputJson).toBeDefined();
    expect(bytes).toBeGreaterThanOrEqual(ETAG_MIN_BYTES);

    const read = { outputJson: outputJson as string, etag, bytes, busRev: 1 };
    for (const id of ['req_splice_00000001', 'req_splice_00000002', 'another_valid-ID_99']) {
      for (const emitEtag of [true, false]) {
        const spliced = spliceResult(id, read, undefined, { etag: emitEtag, deflate: true });
        const expected = encodeSessionMessage(
          {
            t: 'result',
            id,
            kind: 'ok',
            output: sample as never,
            ...(emitEtag ? { etag } : {}),
          },
          SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
        );
        expect(Buffer.from(spliced.payload).equals(Buffer.from(expected))).toBe(true);
        expect(spliced.notModified).toBe(false);
        expect(spliced.compressed).not.toBeNull();
        const decoded = decodeApplianceMessage(spliced.payload, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES);
        expect(decoded.ok).toBe(true);
        if (decoded.ok && decoded.message.t === 'result') {
          expect(decoded.message.id).toBe(id);
          expect(decoded.message.etag).toBe(emitEtag ? etag : undefined);
        }
      }
    }

    // Conditional 304 notModified is also byte-identical to encodeSessionMessage.
    const notMod = spliceResult('req_splice_00000003', read, etag, { etag: true, deflate: true });
    const expectedNotMod = encodeSessionMessage(
      { t: 'result', id: 'req_splice_00000003', kind: 'ok', output: null, etag, notModified: true },
      SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
    );
    expect(notMod.notModified).toBe(true);
    expect(notMod.compressed).toBeNull();
    expect(Buffer.from(notMod.payload).equals(Buffer.from(expectedNotMod))).toBe(true);
  });

  it('refuses invalid request ids, invalid etags, and payloads exceeding the ceiling', () => {
    expect(() => encodeSplicedResultPayload('bad id', '{"ok":true}', undefined)).toThrow(SessionEncodeError);
    expect(() => encodeSplicedResultPayload('short', '{"ok":true}', undefined)).toThrow(SessionEncodeError);
    expect(() => encodeSplicedResultPayload('req_valid_00000001', '{"ok":true}', '')).toThrow(
      SessionEncodeError,
    );
    expect(() => encodeSplicedResultPayload('req_valid_00000001', '{"ok":true}', 'x'.repeat(129))).toThrow(
      SessionEncodeError,
    );
    expect(() => encodeSplicedNotModifiedPayload('bad id', 'r1:0123456789abcdef')).toThrow(
      SessionEncodeError,
    );
    expect(() =>
      encodeSplicedResultPayload(
        'req_valid_00000001',
        JSON.stringify({ big: 'a'.repeat(SESSION_MAX_CONTROL_BYTES) }),
        undefined,
        SESSION_MAX_CONTROL_BYTES,
      ),
    ).toThrow(SessionEncodeError);
  });
});

describe('ReadMemoCache single-flight, isolation, erasure, freshness, and memory bounds', () => {
  it('isolates cache keys across account, peer, authzGeneration, member role, assistant, protocolMinor, locale, and input', () => {
    const bus = new RealtimeBus();
    const cache = new ReadMemoCache(bus);
    try {
      const owner = makePrincipal();
      const keys = new Set([
        cache.key(owner, 'home.overview', {}, 'nl-NL'),
        cache.key(owner, 'home.overview', {}, 'en-GB'),
        cache.key(makePrincipal({ account: { id: 'acc_other' } as never }), 'home.overview', {}, 'nl-NL'),
        cache.key(makePrincipal({ account: null, peerId: '12D3KooWPeerA' }), 'home.overview', {}, 'nl-NL'),
        cache.key(makePrincipal({ account: null, peerId: '12D3KooWPeerB' }), 'home.overview', {}, 'nl-NL'),
        cache.key(makePrincipal({ authzGeneration: 2 }), 'home.overview', {}, 'nl-NL'),
        cache.key(
          makePrincipal({
            member: { admin: false, burrowId: 'brw_1', principalId: 'prn_m1' } as never,
          }),
          'home.overview',
          {},
          'nl-NL',
        ),
        cache.key(
          makePrincipal({
            member: { admin: true, burrowId: 'brw_1', principalId: 'prn_m1' } as never,
          }),
          'home.overview',
          {},
          'nl-NL',
        ),
        cache.key(makePrincipal({ assistant: { agentId: 'agt_1' } as never }), 'home.overview', {}, 'nl-NL'),
        cache.key(makePrincipal({ protocolMinor: 102 }), 'home.overview', {}, 'nl-NL'),
        cache.key(owner, 'home.shell', {}, 'nl-NL'),
        cache.key(owner, 'home.overview', { params: { burrow: 'other' } }, 'nl-NL'),
      ]);
      expect(keys.size).toBe(12);
    } finally {
      cache.close();
    }
  });

  it('coalesces identical concurrent misses, isolates aborting callers, and never caches invalid or uncacheable results', async () => {
    const bus = new RealtimeBus();
    const cache = new ReadMemoCache(bus);
    try {
      const key = cache.key(makePrincipal(), 'home.overview', {}, 'nl-NL');
      let resolveCompute!: (value: { ok: boolean; seq: number }) => void;
      let runs = 0;
      const compute = () => {
        runs += 1;
        return new Promise<{ ok: boolean; seq: number }>((resolve) => {
          resolveCompute = resolve;
        });
      };

      const abort0 = new AbortController();
      const pending = Array.from({ length: 6 }, (_, i) =>
        cache.read(key, compute, { nowMs: 1000, signal: i === 0 ? abort0.signal : undefined }),
      );
      abort0.abort(new Error('caller left'));
      resolveCompute({ ok: true, seq: 1 });

      const settled = await Promise.allSettled(pending);
      expect(settled[0]?.status).toBe('rejected');
      for (const r of settled.slice(1)) {
        expect(r.status).toBe('fulfilled');
        if (r.status === 'fulfilled') {
          expect(r.value.entry?.outputJson).toBe('{"ok":true,"seq":1}');
        }
      }
      expect(runs).toBe(1);
      expect(cache.stats()).toMatchObject({ computes: 1, joins: 5, inflight: 0, entries: 1 });

      // Subsequent read hits cache synchronously without recomputing.
      const hit = await cache.read(key, compute, { nowMs: 2000 });
      expect(hit.kind).toBe('cached');
      expect(runs).toBe(1);

      // Invalid JSON values (e.g. NaN) are never cached and return entry: null so encodeSessionMessage rejects them.
      const badKey = cache.key(makePrincipal(), 'home.shell', {}, 'nl-NL');
      const bad = await cache.read(badKey, async () => ({ bad: Number.NaN }), { nowMs: 2000 });
      expect(bad.kind).toBe('computed');
      expect(bad.entry).toBeNull();
      expect(cache.getEntry(badKey, 2000)).toBeNull();

      // Sync throw and async rejection clean up inflight without leaking or unhandled rejections.
      const errKey = cache.key(makePrincipal(), 'chats.list', {}, 'nl-NL');
      await expect(
        cache.read(
          errKey,
          () => {
            throw new Error('sync boom');
          },
          { nowMs: 2000 },
        ),
      ).rejects.toThrow('sync boom');
      expect(cache.stats().inflight).toBe(0);
    } finally {
      cache.close();
    }
  });

  it('prevents in-flight pre-erasure or pre-revocation reads from populating the cache and honors TTL', async () => {
    const bus = new RealtimeBus();
    const cache = new ReadMemoCache(bus, { ttlMs: 5_000 });
    try {
      const key = cache.key(makePrincipal(), 'home.overview', {}, 'nl-NL');
      let finishOld!: (v: { secret: string }) => void;
      const oldRead = cache.read(
        key,
        () =>
          new Promise<{ secret: string }>((resolve) => {
            finishOld = resolve;
          }),
        { nowMs: 1_000 },
      );

      // Erase happens while `oldRead` is in flight: cache clears and `oldRead` must NOT populate it afterward.
      bus.erase({ burrowId: 'brw_1', messageIds: ['msg_secret'] });
      finishOld({ secret: 'ERASED_TEXT' });
      await oldRead;
      expect(cache.getEntry(key, 1_500)).toBeNull();
      expect(cache.stats()).toMatchObject({ entries: 0, bytes: 0, inflight: 0 });

      // Populate cache cleanly, then check TTL expiry and bus.control invalidation.
      await cache.read(key, async () => ({ fresh: 1 }), { nowMs: 1_500 });
      expect(cache.getEntry(key, 6_499)).not.toBeNull();
      expect(cache.getEntry(key, 6_500)).toBeNull();

      await cache.read(key, async () => ({ fresh: 2 }), { nowMs: 7_000 });
      expect(cache.getEntry(key, 7_500)).not.toBeNull();
      bus.control({ type: 'authz.changed', accountId: 'acc_owner_1', generation: 2 });
      expect(cache.getEntry(key, 7_500)).toBeNull();
      expect(cache.stats()).toMatchObject({ entries: 0, bytes: 0 });
    } finally {
      cache.close();
    }
  });

  it('strictly bounds entry count and UTF-16 memory bytes and skips oversized single entries', async () => {
    const bus = new RealtimeBus();
    const maxBytes = 16 * 1024;
    const cache = new ReadMemoCache(bus, { maxEntries: 5, maxBytes });
    try {
      for (let i = 0; i < 20; i++) {
        const key = cache.key(makePrincipal(), 'home.overview', { i }, 'nl-NL');
        await cache.read(key, async () => ({ i, pad: 'x'.repeat(800) }), { nowMs: 1_000 });
        expect(cache.stats().entries).toBeLessThanOrEqual(5);
        expect(cache.stats().bytes).toBeLessThanOrEqual(maxBytes);
      }

      // Entry larger than maxBytes is returned to the caller but never stored in the cache.
      const bigKey = cache.key(makePrincipal(), 'home.overview', { big: true }, 'nl-NL');
      const res = await cache.read(bigKey, async () => ({ big: 'y'.repeat(maxBytes) }), { nowMs: 1_000 });
      expect(res.entry).not.toBeNull();
      expect(cache.getEntry(bigKey, 1_000)).toBeNull();
      expect(cache.stats().bytes).toBeLessThanOrEqual(maxBytes);
    } finally {
      cache.close();
    }
  });

  it('keeps channels.list and audit.list fresh across run progress while invalidating all other ops and failing closed on gaps', async () => {
    const bus = new RealtimeBus();
    const cache = new ReadMemoCache(bus);
    const owner = makePrincipal();
    const member = makePrincipal({
      account: { id: 'acc_member_1', preferences: { locale: 'en-GB' } } as never,
      member: { admin: false, burrowId: 'bur_1', principalId: 'prn_m1' } as never,
    });
    const at = '2026-12-15T06:00:00.000Z';
    const keyOf = (op: string, who: SessionPrincipal = owner) => cache.key(who, op, { limit: 20 }, 'en-GB');
    const ops = [...MEMOIZED_READ_OPS];
    try {
      let globalVer = 0;
      let runVer = 0;
      const expected = (op: string) =>
        RUN_PROGRESS_INDEPENDENT_OPS.has(op) ? { globalVer } : { globalVer, runVer };
      const populate = (nowMs = 1_000) => {
        const rev = bus.globalRevision();
        for (const op of ops) cache.set(keyOf(op), expected(op), rev, nowMs);
      };
      populate();

      for (const type of Object.keys(REALTIME_EVENT_TOPICS)) {
        bus.publish({ at, topic: 'run:run_1', eventId: null, event: { type } as RealtimeEvent });
        if (type === 'run.log' || type === 'run.updated') {
          runVer += 1;
          for (const op of ops) {
            const hit = cache.get(keyOf(op), 1_000);
            if (RUN_PROGRESS_INDEPENDENT_OPS.has(op)) {
              expect(hit?.output, `${op} should survive ${type}`).toEqual(expected(op));
            } else {
              expect(hit, `${op} must invalidate on ${type}`).toBeNull();
            }
          }
        } else if (type === 'typing' || type === 'hosts.metrics') {
          for (const op of ops) expect(cache.get(keyOf(op), 1_000)?.output).toEqual(expected(op));
        } else {
          globalVer += 1;
          for (const op of ops)
            expect(cache.get(keyOf(op), 1_000), `${op} must invalidate on ${type}`).toBeNull();
        }
        populate();
      }

      // Raw keys not created via cache.key() fail closed on run.log.
      cache.set('raw-custom-key', { ok: true }, bus.globalRevision(), 1_000);
      bus.publish({ at, topic: 'run:run_1', eventId: null, event: { type: 'run.log' } as RealtimeEvent });
      expect(cache.getEntry('raw-custom-key', 1_000)).toBeNull();

      // Zero-frame bumpRevision, control, erase, and bumpRevision + run.log/typing all fail closed.
      for (const act of [
        () => bus.bumpRevision(),
        () => bus.control({ type: 'authz.changed', accountId: 'acc_owner_1', generation: 2 }),
        () => bus.erase({ burrowId: 'bur_1' }),
        () => {
          bus.bumpRevision();
          bus.publish({ at, topic: 'run:run_1', eventId: null, event: { type: 'run.log' } as RealtimeEvent });
        },
        () => {
          bus.bumpRevision();
          bus.publish({ at, topic: 'run:run_1', eventId: null, event: { type: 'typing' } as RealtimeEvent });
        },
      ]) {
        const rev = bus.globalRevision();
        cache.set(keyOf('channels.list'), { stale: true }, rev, 1_000);
        cache.set(keyOf('audit.list'), { stale: true }, rev, 1_000);
        act();
        expect(cache.getEntry(keyOf('channels.list'), 1_000)).toBeNull();
        expect(cache.getEntry(keyOf('audit.list'), 1_000)).toBeNull();
        // Late set using the pre-mutation revision must not populate the cache.
        cache.set(keyOf('channels.list'), { stale: true }, rev, 1_000);
        expect(cache.getEntry(keyOf('channels.list'), 1_000)).toBeNull();
      }

      // Late set across a run.log revision bump also fails closed (never caches a cross-revision read).
      const beforeRunLog = bus.globalRevision();
      bus.publish({ at, topic: 'run:run_1', eventId: null, event: { type: 'run.log' } as RealtimeEvent });
      cache.set(keyOf('channels.list'), { fromOldRev: true }, beforeRunLog, 1_000);
      expect(cache.getEntry(keyOf('channels.list'), 1_000)).toBeNull();

      // Access separation and single-flight hit across run.log.
      const ownerKey = keyOf('channels.list', owner);
      const memberKey = keyOf('channels.list', member);
      let ownerRuns = 0;
      let memberRuns = 0;
      await cache.read(
        ownerKey,
        async () => {
          ownerRuns += 1;
          return { who: 'owner' };
        },
        { nowMs: 1_000 },
      );
      await cache.read(
        memberKey,
        async () => {
          memberRuns += 1;
          return { who: 'member' };
        },
        { nowMs: 1_000 },
      );
      bus.publish({ at, topic: 'run:run_1', eventId: null, event: { type: 'run.updated' } as RealtimeEvent });
      const ownerHit = await cache.read(ownerKey, async () => ({ who: 'recomputed' }), { nowMs: 1_500 });
      const memberHit = await cache.read(memberKey, async () => ({ who: 'recomputed' }), { nowMs: 1_500 });
      expect(ownerHit.kind).toBe('cached');
      expect(memberHit.kind).toBe('cached');
      if (ownerHit.kind === 'cached') expect(JSON.parse(ownerHit.entry.outputJson)).toEqual({ who: 'owner' });
      if (memberHit.kind === 'cached')
        expect(JSON.parse(memberHit.entry.outputJson)).toEqual({ who: 'member' });
      expect(ownerRuns).toBe(1);
      expect(memberRuns).toBe(1);
    } finally {
      cache.close();
    }

    // An earlier bus listener reading during publish(run.log) before ReadMemoCache's listener runs fails closed.
    const orderedBus = new RealtimeBus();
    let seenMidPublish: unknown = 'unset';
    let orderedCache!: ReadMemoCache;
    let orderedKey = '';
    const offEarly = orderedBus.onFrame(() => {
      seenMidPublish = orderedCache.getEntry(orderedKey, 1_000);
    });
    orderedCache = new ReadMemoCache(orderedBus);
    orderedKey = orderedCache.key(owner, 'channels.list', {}, 'en-GB');
    try {
      orderedCache.set(orderedKey, { ok: true }, orderedBus.globalRevision(), 1_000);
      orderedBus.publish({
        at,
        topic: 'run:run_1',
        eventId: null,
        event: { type: 'run.log' } as RealtimeEvent,
      });
      expect(seenMidPublish).toBeNull();
      expect(orderedCache.getEntry(orderedKey, 1_000)).toBeNull();
    } finally {
      offEarly();
      orderedCache.close();
    }
  });
});
