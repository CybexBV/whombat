import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { MEMOIZED_READ_OPS } from '../../../apps/server/src/managed/read-cache.ts';
import { RealtimeBus } from '../../../apps/server/src/realtime/bus.ts';
import { REALTIME_EVENT_TOPICS, type RealtimeEvent } from '../../../packages/core/src/contracts/realtime.ts';
import { SeededRng } from '../lib/prng.ts';
import { bundleWorker } from '../lib/runner-process.ts';

// Load the same server dependency graph as the isolated benchmark. The
// standalone test aliases omit several non-directory package exports.
const bundle = await bundleWorker(resolve(import.meta.dirname, '../prototypes/05-realtime-event-log.ts'));
afterAll(bundle.cleanup);
const { at, automationFrame, burrow, fixture, jsonBytes, listen, logFrame, names, replay, VectorMemo } =
  (await import(
    /* @vite-ignore */ pathToFileURL(bundle.bundlePath).href
  )) as typeof import('../prototypes/05-realtime-event-log.ts');

it('counts JSON in UTF-8 bytes including controls, surrogate pairs and object omissions', () => {
  for (const data of [
    null,
    true,
    -0,
    NaN,
    1e-10,
    ['\\', '"', '\b\n\f\r\t\x10', '❄️', '\ud800', '\ud800\udf11', '\udfff'],
    { x: undefined, '\n': false, a: new Array(1).concat([1, undefined]) },
  ]) {
    expect(jsonBytes(data)).toBe(Buffer.byteLength(JSON.stringify(data)));
  }
});
it('matches eviction, age sweep, replay, and fanout order across topic and chunk boundaries', async () => {
  for (const limits of [
    { maxCount: 750, maxAgeMs: 1000 },
    { maxCount: 200000, maxAgeMs: 1000, maxBytes: 200000 },
  ]) {
    const rng = new SeededRng(5);
    const fixtures = [fixture(false, limits), fixture(true, limits)];
    const deliveries: number[][] = [];
    for (const { log } of fixtures) {
      await log.start();
      for (let i = 0; i < 2; i++) {
        const ids: number[] = [];
        deliveries.push(ids);
        await listen(log, String(i), (e) => ids.push(Number(e.cursor?.split('.').at(-1))));
      }
    }
    try {
      for (let i = 1; i <= 3600; i++) {
        const f = i % 8 ? logFrame(i, rng.hex(i % 100)) : automationFrame(`arn_${i}`);
        for (const { bus } of fixtures) bus.publish(f);
        if (!(i % 300)) await Promise.all(fixtures.map((x) => x.log.flushed()));
        if (!(i % 800)) for (const { bus } of fixtures) bus.erase({ burrowId: burrow, runIds: [`arn_${i}`] });
      }
      const [a, b] = fixtures.map((f) => f.log);
      if (!a || !b) throw Error();
      expect(a.currentFloor).toBeGreaterThan(2000);
      expect(b.currentFloor).toBe(a.currentFloor);
      for (const since of [0, a.currentFloor, 3400, 3599, 3600]) {
        expect(replay(b, names, since)).toEqual(replay(a, names, since));
      }
      // Every 800th row was erased. Rows already delivered at a 300-row
      // flush remain visible, while queued rows must never reach the viewer.
      const expected = Array.from({ length: 3600 }, (_, i) => i + 1).filter(
        (id) => id % 800 !== 0 || id % 300 === 0,
      );
      for (const ids of deliveries) expect(ids).toEqual(expected);
      for (const log of [a, b]) {
        const result = await listen(log, 'stale', () => {}, undefined, log.cursor(1, 1));
        expect(result.snapshotRequired).toBe('cursor_expired');
        const ids: string[] = [];
        await listen(log, 'resume', (e) => ids.push(e.cursor ?? ''), undefined, log.cursor(1, 3598));
        expect(ids).toEqual([log.cursor(1, 3599), log.cursor(1, 3600)]);
      }
      const now = new Date(Date.parse(at) + 1000);
      expect(await b.sweep(now)).toEqual(await a.sweep(now));
      expect(b.currentFloor).toBe(3600);
      expect(replay(b, names, 0)).toEqual([]);
    } finally {
      for (const { log } of fixtures) log.close();
    }
  }
});
for (const optimized of [false, true]) {
  it(`disconnects at the pending limit and survives close during send (candidate ${optimized})`, async () => {
    const { log, bus } = fixture(optimized);
    await log.start();
    try {
      let overflows = 0,
        sent = 0;
      await listen(
        log,
        'slow',
        () => {
          sent++;
        },
        () => {
          overflows++;
        },
      );
      for (let i = 0; i < 1000; i++) bus.publish(logFrame(i, 'example'));
      expect(overflows).toBe(0);
      bus.publish(logFrame(1000, 'example'));
      expect(overflows).toBe(1);
      const sub = await listen(log, 'close', () => {
        sent++;
        sub.close();
      });
      await listen(
        log,
        'error',
        () => {
          throw Error('closed');
        },
        () => {
          overflows++;
        },
      );
      bus.publish(logFrame(1001, 'example'));
      bus.publish(logFrame(1002, 'example'));
      await log.flushed();
      expect(sent).toBe(1);
      expect(overflows).toBe(2);
    } finally {
      log.close();
    }
  });
  it(`erases an in-flight event even after eviction (candidate ${optimized})`, async () => {
    const { log, bus } = fixture(optimized, { maxCount: 1, maxAgeMs: 1000 });
    await log.start();
    try {
      const sent: string[] = [];
      await listen(log, 'test', (e) => sent.push(e.event.type));
      bus.publish(automationFrame('arn_erase'));
      await Promise.resolve();
      bus.publish(logFrame(2, 'next'));
      bus.erase({ burrowId: burrow, runIds: ['arn_erase'] });
      await log.flushed();
      expect(sent).toEqual(['run.log']);
    } finally {
      log.close();
    }
  });
}
it('groups pending fills for one viewer, rechecks erasure and never passes a pending row', async () => {
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let calls = 0;
  const { log, bus } = fixture(true, undefined, async (_db, event) => {
    calls++;
    started.resolve();
    await release.promise;
    return event;
  });
  await log.start();
  try {
    const sent: string[] = [];
    for (const id of ['one', 'two']) await listen(log, id, (e) => sent.push(e.event.type));
    bus.publish(automationFrame('arn_remove'));
    await started.promise;
    bus.publish(logFrame(3, 'next'));
    expect(sent).toEqual([]);
    bus.erase({ burrowId: burrow, runIds: ['arn_remove'] });
    release.resolve();
    await log.flushed();
    expect(calls).toBe(1);
    expect(sent).toEqual(['run.log', 'run.log']);
  } finally {
    log.close();
  }
});
it('matches fresh read models for every event type, including missed bus revisions and late fills', () => {
  const b = new RealtimeBus();
  const cache = new VectorMemo(b);
  const ops = [...MEMOIZED_READ_OPS, 'things.page'];
  let all = 0,
    progress = 0;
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
      const hit = cache.get(op, 'viewer', 0);
      if (op === 'things.page') expect(hit).toBeNull();
      if (hit) expect(hit.output).toEqual(expected);
      else cache.set(op, 'viewer', expected, b.globalRevision(), 0);
    }
  }
  try {
    read();
    for (const type of Object.keys(REALTIME_EVENT_TOPICS)) {
      // The bus observes only the discriminant. Model state is independent of
      // the candidate, including progress on the Home screen.
      b.publish({ at, topic: names[0] as string, eventId: null, event: { type } as RealtimeEvent });
      if (type === 'run.log' || type === 'run.updated') {
        progress++;
        expect(cache.get('channels.list', 'viewer', 0)).not.toBeNull();
        expect(cache.get('audit.list', 'viewer', 0)).not.toBeNull();
        expect(cache.get('home.overview', 'viewer', 0)).toBeNull();
      } else if (type !== 'typing' && type !== 'hosts.metrics') all++;
      read();
    }
    for (const mutate of [
      () => b.bumpRevision(),
      () => b.control({ type: 'authz.changed', generation: 2, accountId: 'acc_example' }),
      () => b.erase({ burrowId: burrow }),
      () => {
        b.bumpRevision();
        b.publish(logFrame(1, 'progress'));
      },
    ]) {
      const revision = b.globalRevision();
      mutate();
      all++;
      for (const op of ops) {
        cache.set(op, 'viewer', { stale: true }, revision, 0);
        expect(cache.get(op, 'viewer', 0)).toBeNull();
      }
      read();
    }
    expect(cache.get('audit.list', 'other', 0)).toBeNull();
    expect(cache.get('audit.list', 'viewer', 15000)).toBeNull();
  } finally {
    cache.close();
  }
});
