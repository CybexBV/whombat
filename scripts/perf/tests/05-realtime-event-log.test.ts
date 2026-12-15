import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { MEMOIZED_READ_OPS, mayMemoizeRead } from '../../../apps/server/src/managed/read-cache.ts';
import type { SessionPrincipal } from '../../../apps/server/src/managed/trust.ts';
import {
  REALTIME_EVENT_TOPICS,
  type RealtimeEvent,
  topics,
} from '../../../packages/core/src/contracts/realtime.ts';
import { SeededRng } from '../lib/prng.ts';
import { bundleWorker } from '../lib/runner-process.ts';

// Load the same server dependency graph as the isolated benchmark so the standalone
// vitest config tests the actual integrated production SessionEventLog and ReadMemoCache.
const bundle = await bundleWorker(
  resolve(import.meta.dirname, '../baselines/05-realtime-event-log-baseline.ts'),
);
afterAll(bundle.cleanup);
const {
  automationFrame05,
  fixturePath05,
  jsonByteLength,
  listenPath05,
  logFrame05,
  PATH05_AT,
  PATH05_BURROW,
  PATH05_CONV,
  PATH05_NAMES,
  PATH05_RUN,
  ReadMemoCache,
  RealtimeBus,
  replayPath05,
  scheduleMessageFrame05,
} = (await import(
  /* @vite-ignore */ pathToFileURL(bundle.bundlePath).href
)) as typeof import('../baselines/05-realtime-event-log-baseline.ts');

it('counts JSON in UTF-8 bytes including controls, surrogate pairs, toJSON and object omissions', () => {
  for (const data of [
    null,
    true,
    -0,
    Number.NaN,
    1e-10,
    ['\\', '"', '\b\n\f\r\t\x10', '❄️', '\ud800', '\ud800\udf11', '\udfff'],
    {
      x: undefined,
      '\n': false,
      a: new Array(1).concat([1, undefined]),
      when: new Date(PATH05_AT),
      skip: { toJSON: () => undefined },
    },
  ]) {
    expect(jsonByteLength(data)).toBe(Buffer.byteLength(JSON.stringify(data)));
  }
});

it('matches frozen baseline eviction, age sweep, replay, and fanout order across topic and chunk boundaries', async () => {
  for (const limits of [
    { maxCount: 750, maxAgeMs: 1000 },
    { maxCount: 200_000, maxAgeMs: 1000, maxBytes: 200_000 },
  ]) {
    const rng = new SeededRng(5);
    const fixtures = [fixturePath05(false, limits), fixturePath05(true, limits)];
    const deliveries: number[][] = [];
    for (const { log } of fixtures) {
      await log.start();
      for (let i = 0; i < 2; i++) {
        const ids: number[] = [];
        deliveries.push(ids);
        await listenPath05(log, String(i), (e) => ids.push(Number(e.cursor?.split('.').at(-1))));
      }
    }
    try {
      for (let i = 1; i <= 3600; i++) {
        const f = i % 8 ? logFrame05(i, rng.hex(i % 100)) : automationFrame05(`arn_${i}`);
        for (const { bus } of fixtures) bus.publish(f);
        if (!(i % 300)) await Promise.all(fixtures.map((x) => x.log.flushed()));
        if (!(i % 800))
          for (const { bus } of fixtures) bus.erase({ burrowId: PATH05_BURROW, runIds: [`arn_${i}`] });
      }
      const [a, b] = fixtures.map((f) => f.log);
      if (!a || !b) throw Error();
      expect(a.currentFloor).toBeGreaterThan(2000);
      expect(b.currentFloor).toBe(a.currentFloor);
      for (const since of [0, a.currentFloor, 3400, 3599, 3600]) {
        expect(replayPath05(b, PATH05_NAMES, since)).toEqual(replayPath05(a, PATH05_NAMES, since));
      }
      // Every 800th row was erased. Rows already delivered at a 300-row
      // flush remain visible, while queued rows must never reach the viewer.
      const expected = Array.from({ length: 3600 }, (_, i) => i + 1).filter(
        (id) => id % 800 !== 0 || id % 300 === 0,
      );
      for (const ids of deliveries) expect(ids).toEqual(expected);
      for (const log of [a, b]) {
        const result = await listenPath05(log, 'stale', () => {}, undefined, log.cursor(1, 1));
        expect(result.snapshotRequired).toBe('cursor_expired');
        const ids: string[] = [];
        await listenPath05(log, 'resume', (e) => ids.push(e.cursor ?? ''), undefined, log.cursor(1, 3598));
        expect(ids).toEqual([log.cursor(1, 3599), log.cursor(1, 3600)]);
      }
      const now = new Date(Date.parse(PATH05_AT) + 1000);
      expect(await b.sweep(now)).toEqual(await a.sweep(now));
      expect(b.currentFloor).toBe(3600);
      expect(replayPath05(b, PATH05_NAMES, 0)).toEqual([]);
      const ring = (b as unknown as { ring: { capacity: number } }).ring;
      expect(ring.capacity).toBe(32);
    } finally {
      for (const { log } of fixtures) log.close();
    }
  }
});

for (const integrated of [false, true]) {
  it(`disconnects at the pending limit and survives close during send (integrated ${integrated})`, async () => {
    const { log, bus } = fixturePath05(integrated);
    await log.start();
    try {
      let overflows = 0;
      let sent = 0;
      await listenPath05(
        log,
        'slow',
        () => {
          sent++;
        },
        () => {
          overflows++;
        },
      );
      for (let i = 0; i < 1000; i++) bus.publish(logFrame05(i, 'example'));
      expect(overflows).toBe(0);
      bus.publish(logFrame05(1000, 'example'));
      expect(overflows).toBe(1);
      const sub = await listenPath05(log, 'close', () => {
        sent++;
        sub.close();
      });
      await listenPath05(
        log,
        'error',
        () => {
          throw Error('closed');
        },
        () => {
          overflows++;
        },
      );
      bus.publish(logFrame05(1001, 'example'));
      bus.publish(logFrame05(1002, 'example'));
      await log.flushed();
      expect(sent).toBe(1);
      expect(overflows).toBe(2);
    } finally {
      log.close();
    }
  });
  it(`erases an in-flight event even after eviction (integrated ${integrated})`, async () => {
    const { log, bus } = fixturePath05(integrated, { maxCount: 1, maxAgeMs: 1000 });
    await log.start();
    try {
      const sent: string[] = [];
      await listenPath05(log, 'test', (e) => sent.push(e.event.type));
      bus.publish(automationFrame05('arn_erase'));
      await Promise.resolve();
      bus.publish(logFrame05(2, 'next'));
      bus.erase({ burrowId: PATH05_BURROW, runIds: ['arn_erase'] });
      await log.flushed();
      expect(sent).toEqual(['run.log']);
    } finally {
      log.close();
    }
  });
}

it('groups pending fills for one viewer, isolates another viewer, rechecks erasure and never overtakes pending rows', async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let scheduleQueries = 0;
  let activePrincipal = 'prn_one';
  const { log, bus } = fixturePath05(true, undefined, {
    principalIdForSelect: () => ({
      id: activePrincipal,
      burrowId: PATH05_BURROW,
      b: PATH05_BURROW,
      memberAccess: null,
    }),
    onScheduleSelect: async () => {
      scheduleQueries++;
      started.resolve();
      await release.promise;
      return [];
    },
  });
  await log.start();
  try {
    const convAndRun = [topics.conversation(PATH05_CONV), topics.run(PATH05_RUN)];
    const sentOne: string[] = [];
    const sentTwo: string[] = [];
    const sentOther: string[] = [];
    await listenPath05(log, 'one', (e) => sentOne.push(e.event.type), undefined, null, convAndRun);
    await listenPath05(log, 'two', (e) => sentTwo.push(e.event.type), undefined, null, convAndRun);
    activePrincipal = 'prn_other';
    await listenPath05(log, 'other', (e) => sentOther.push(e.event.type), undefined, null, convAndRun);
    bus.publish(scheduleMessageFrame05('msg_remove', 'sch_1'));
    await started.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    bus.publish(logFrame05(3, 'next'));
    expect(sentOne).toEqual([]);
    expect(sentTwo).toEqual([]);
    expect(sentOther).toEqual([]);
    bus.erase({ burrowId: PATH05_BURROW, rooms: [PATH05_CONV], messageIds: ['msg_remove'] });
    release.resolve();
    await log.flushed();
    // two subscriptions for prn_one share 1 query; prn_other gets its own separate query.
    expect(scheduleQueries).toBe(2);
    expect(sentOne).toEqual(['run.log']);
    expect(sentTwo).toEqual(['run.log']);
    expect(sentOther).toEqual(['run.log']);
  } finally {
    log.close();
  }
});

it('matches fresh read models for every event type on integrated ReadMemoCache, including missed revisions and late fills', () => {
  const b = new RealtimeBus();
  const cache = new ReadMemoCache(b);
  const viewer: SessionPrincipal = {
    peerId: 'example',
    publicKey: '0'.repeat(64),
    account: null,
    endpoint: null,
    authzGeneration: 1,
  };
  const other: SessionPrincipal = { ...viewer, peerId: 'other' };
  const ops = [...MEMOIZED_READ_OPS, 'things.page'];
  const keyOf = (op: string, who: SessionPrincipal = viewer) => cache.key(who, op, {}, 'en');
  let all = 0;
  let progress = 0;
  function fresh(op: string) {
    switch (op) {
      case 'channels.list':
      case 'audit.list':
        return { all };
      default:
        return { all, progress };
    }
  }
  function read() {
    for (const op of ops) {
      const expected = fresh(op);
      const hit = mayMemoizeRead(op) ? cache.get(keyOf(op), 0) : null;
      if (op === 'things.page') expect(hit).toBeNull();
      if (hit) expect(hit.output).toEqual(expected);
      else if (mayMemoizeRead(op)) cache.set(keyOf(op), expected, b.globalRevision(), 0);
    }
  }
  try {
    read();
    for (const type of Object.keys(REALTIME_EVENT_TOPICS)) {
      b.publish({
        at: PATH05_AT,
        topic: PATH05_NAMES[0] as string,
        eventId: null,
        event: { type } as RealtimeEvent,
      });
      if (type === 'run.log' || type === 'run.updated') {
        progress++;
        expect(cache.getEntry(keyOf('channels.list'), 0)).not.toBeNull();
        expect(cache.getEntry(keyOf('audit.list'), 0)).not.toBeNull();
        expect(cache.getEntry(keyOf('home.overview'), 0)).toBeNull();
      } else if (type !== 'typing' && type !== 'hosts.metrics') all++;
      read();
    }
    for (const mutate of [
      () => b.bumpRevision(),
      () => b.control({ type: 'authz.changed', generation: 2, accountId: 'acc_example' }),
      () => b.erase({ burrowId: PATH05_BURROW }),
      () => {
        b.bumpRevision();
        b.publish(logFrame05(1, 'progress'));
      },
    ]) {
      const revision = b.globalRevision();
      mutate();
      all++;
      for (const op of ops) {
        if (mayMemoizeRead(op)) cache.set(keyOf(op), { stale: true }, revision, 0);
        expect(cache.getEntry(keyOf(op), 0)).toBeNull();
      }
      read();
    }
    expect(cache.getEntry(keyOf('audit.list', other), 0)).toBeNull();
    expect(cache.getEntry(keyOf('audit.list'), 15_000)).toBeNull();
  } finally {
    cache.close();
  }
});
