import { describe, expect, it, vi } from 'vitest';
import { FakeModelTransport, fakeErrorReply, fakeTextReply } from '../model/fake.js';
import type { ModelMessage } from '../model/types.js';
import {
  BackgroundCompressor,
  type BackgroundSessionJob,
  type BackgroundSessionSnapshot,
} from './background.js';
import { shouldCompact } from './compact.js';
import { isCompactionSummaryMessage } from './prompt.js';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function longText(label: string, chars: number): string {
  return `${label}: ${'lorem ipsum dolor sit amet '.repeat(Math.ceil(chars / 27)).slice(0, chars)}`;
}

interface FakeSessionRecord {
  revision: number;
  messages: ModelMessage[];
  system: string;
  contextWindow: number;
}

function makeSessionJob(record: FakeSessionRecord): {
  job: BackgroundSessionJob;
  commits: number;
} {
  const tracker = {
    commits: 0,
    job: {
      getSnapshot(): BackgroundSessionSnapshot {
        return {
          revision: record.revision,
          model: 'sonnet',
          system: record.system,
          messages: record.messages,
          contextWindow: record.contextWindow,
        };
      },
      commit(outcome, expectedRevision) {
        if (record.revision !== expectedRevision) return false;
        record.messages = outcome.messages;
        record.revision += 1;
        tracker.commits += 1;
        return true;
      },
    } satisfies BackgroundSessionJob,
  };
  return tracker;
}

function makeGrowHistory(): ModelMessage[] {
  // ~1400 tokens total: above 65% of 2000 (1300), yet below in-turn threshold (2000 - 300 = 1700).
  return [
    { role: 'user', content: longText('turn1-u', 1600) },
    { role: 'assistant', content: longText('turn1-a', 1600) },
    { role: 'user', content: longText('turn2-u', 1200) },
    { role: 'assistant', content: longText('turn2-a', 1200) },
  ];
}

describe('BackgroundCompressor', () => {
  it('compacts an idle session between turns past the lower threshold so the next turn starts small', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('## Goal\nKeep the session compact between turns.'),
    ]);
    const session: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };

    // Confirm this history is STILL below the in-turn threshold, yet above the 65% background threshold.
    const inTurn = shouldCompact({
      model: 'sonnet',
      contextWindow: session.contextWindow,
      reserveTokens: 300,
      system: session.system,
      messages: session.messages,
    });
    expect(inTurn.needed).toBe(false);

    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });

    const { job } = makeSessionJob(session);
    const result = await compressor.schedule('digger:sess-1', job);

    expect(result.status).toBe('compacted');
    expect(result.outcome?.compacted).toBe(true);
    expect(result.outcome?.stats.tokensAfter).toBeLessThan(result.outcome?.stats.tokensBefore ?? 0);
    expect(transport.requests).toHaveLength(1);
    expect(session.revision).toBe(2);
    expect(session.messages[0] && isCompactionSummaryMessage(session.messages[0])).toBe(true);
    expect(session.messages.length).toBeLessThan(4);
  });

  it('does nothing when disabled or below the background threshold', async () => {
    const transport = new FakeModelTransport();
    const smallSession: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 10_000,
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi!' },
      ],
    };

    const enabledCompressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
    });
    const below = await enabledCompressor.schedule('digger:sess-small', makeSessionJob(smallSession).job);
    expect(below.status).toBe('skipped_below_threshold');
    expect(transport.requests).toHaveLength(0);

    const disabledCompressor = new BackgroundCompressor({
      transport,
      enabled: false,
      thresholdRatio: 0.65,
      reserveTokens: 300,
    });
    const bigSession: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const disabled = await disabledCompressor.schedule('digger:sess-big', makeSessionJob(bigSession).job);
    expect(disabled.status).toBe('skipped_disabled');
    expect(transport.requests).toHaveLength(0);
  });

  it('never starts background compression while a turn of the same session is running', async () => {
    const transport = new FakeModelTransport([fakeTextReply('should never run')]);
    const session: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });

    const releaseTurn = await compressor.acquireTurn('digger:sess-active');
    expect(compressor.isTurnActive('sess-active')).toBe(true);

    // Scheduling with either prefixed or bare session ID is refused immediately.
    const r1 = await compressor.schedule('digger:sess-active', makeSessionJob(session).job);
    const r2 = await compressor.schedule('sess-active', makeSessionJob(session).job);
    expect(r1.status).toBe('skipped_active_turn');
    expect(r2.status).toBe('skipped_active_turn');
    expect(transport.requests).toHaveLength(0);
    expect(session.revision).toBe(1);

    // Once the turn finishes, scheduling compacts normally.
    releaseTurn();
    expect(compressor.isTurnActive('digger:sess-active')).toBe(false);

    const r3 = await compressor.schedule('digger:sess-active', makeSessionJob(session).job);
    expect(r3.status).toBe('compacted');
    expect(transport.requests).toHaveLength(1);
    expect(session.revision).toBe(2);
  });

  it('aborts an in-flight background pass before a new turn on the same session starts and never commits stale state', async () => {
    const modelStarted = deferred();
    const holdModel = deferred();
    const transport = new FakeModelTransport([
      async (_req) => {
        modelStarted.resolve();
        return {
          text: '## Goal\nLate summary that must be discarded.',
          waitFor: holdModel.promise,
        };
      },
    ]);

    const session: FakeSessionRecord = {
      revision: 4,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const originalMessages = [...session.messages];
    const tracked = makeSessionJob(session);
    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });

    const bgPromise = compressor.schedule('digger:sess-race', tracked.job);
    await modelStarted.promise;
    expect(compressor.isRunning('digger:sess-race')).toBe(true);

    // A new turn starts on the exact same session: beginTurn MUST abort the background call and
    // wait for it to finish unwinding before returning.
    await compressor.beginTurn('digger:sess-race');
    expect(compressor.isRunning('digger:sess-race')).toBe(false);
    expect(compressor.isTurnActive('digger:sess-race')).toBe(true);

    const bgResult = await bgPromise;
    expect(bgResult.status).toBe('cancelled_by_turn');
    expect(transport.requests[0]?.aborted).toBe(true);
    expect(tracked.commits).toBe(0);
    expect(session.revision).toBe(4);
    expect(session.messages).toEqual(originalMessages);

    compressor.endTurn('digger:sess-race');
  });

  it('allows background compression on an idle session while a different session has an active turn', async () => {
    const transport = new FakeModelTransport([fakeTextReply('## Goal\nCompacted idle session B cleanly.')]);
    const sessionB: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });

    const releaseA = await compressor.acquireTurn('digger:sess-A');
    const resultB = await compressor.schedule('digger:sess-B', makeSessionJob(sessionB).job);
    expect(resultB.status).toBe('compacted');
    expect(sessionB.revision).toBe(2);
    releaseA();
  });

  it('discards stale results if the session revision moved before commit, and deduplicates concurrent schedules', async () => {
    const modelStarted = deferred();
    const allowFinish = deferred();
    const transport = new FakeModelTransport([
      async () => {
        modelStarted.resolve();
        return {
          text: '## Goal\nSummary of stale revision.',
          waitFor: allowFinish.promise,
        };
      },
    ]);
    const session: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });

    const tracked = makeSessionJob(session);
    const first = compressor.schedule('digger:sess-stale', tracked.job);
    const duplicate = await compressor.schedule('digger:sess-stale', tracked.job);
    expect(duplicate.status).toBe('skipped_already_running');

    await modelStarted.promise;
    // Simulate another writer advancing the session revision while the summary was running.
    session.revision = 99;
    allowFinish.resolve();

    const firstResult = await first;
    expect(firstResult.status).toBe('stale');
    expect(tracked.commits).toBe(0);
    expect(transport.requests).toHaveLength(1);
  });

  it('aborts in-flight work on forgetSession/close and isolates errors with cooldown', async () => {
    let clockMs = 1_000;
    const onResult = vi.fn();
    const transport = new FakeModelTransport([
      fakeErrorReply({ message: 'upstream overloaded', code: 'overloaded', retryable: true }),
      fakeTextReply('## Goal\nRecovered after cooldown.'),
    ]);
    const session: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
      failureCooldownMs: 30_000,
      now: () => clockMs,
      onResult,
    });

    const errRes = await compressor.schedule('digger:sess-err', makeSessionJob(session).job);
    expect(errRes.status).toBe('error');
    expect(errRes.error).toContain('overloaded');

    // Immediate retry is suppressed by cooldown.
    clockMs += 5_000;
    const cooled = await compressor.schedule('digger:sess-err', makeSessionJob(session).job);
    expect(cooled.status).toBe('skipped_cooldown');
    expect(transport.requests).toHaveLength(1);

    // After cooldown expires, background compaction runs and commits cleanly.
    clockMs += 30_000;
    const okRes = await compressor.schedule('digger:sess-err', makeSessionJob(session).job);
    expect(okRes.status).toBe('compacted');
    expect(onResult).toHaveBeenCalledTimes(3);

    // forgetSession aborts an active pass and prevents commit.
    const started = deferred();
    const hold = deferred();
    const transport2 = new FakeModelTransport([
      async () => {
        started.resolve();
        return { text: '## Goal\nShould be dropped.', waitFor: hold.promise };
      },
    ]);
    const compressor2 = new BackgroundCompressor({
      transport: transport2,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });
    const session2: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const tracked2 = makeSessionJob(session2);
    const pass2 = compressor2.schedule('digger:sess-forget', tracked2.job);
    await started.promise;
    await compressor2.forgetSession('digger:sess-forget');
    const forgottenResult = await pass2;
    expect(forgottenResult.status).toBe('cancelled');
    expect(tracked2.commits).toBe(0);

    await compressor2.close();
    expect(compressor2.closed).toBe(true);
    const afterClose = await compressor2.schedule('digger:sess-other', makeSessionJob(session2).job);
    expect(afterClose.status).toBe('cancelled');

    // A synchronous throw from getSnapshot is caught cleanly and never leaves the session stuck running.
    const compressor3 = new BackgroundCompressor({ transport: new FakeModelTransport() });
    const syncThrow = await compressor3.schedule('digger:sess-throw', {
      getSnapshot() {
        throw new Error('store unavailable');
      },
      commit() {
        return false;
      },
    });
    expect(syncThrow.status).toBe('error');
    expect(syncThrow.error).toContain('store unavailable');
    expect(compressor3.isRunning('digger:sess-throw')).toBe(false);
  });

  it('uses per-session summaryModel and falls back to the session model if rejected', async () => {
    const transport = new FakeModelTransport([
      fakeErrorReply({ message: 'Model not allowed', code: 'request_rejected', retryable: false }),
      fakeTextReply('## Goal\nSummarized on main model.'),
    ]);
    const compressor = new BackgroundCompressor({
      transport,
      thresholdRatio: 0.65,
      reserveTokens: 300,
      keepRecentTokens: 350,
    });
    const session: FakeSessionRecord = {
      revision: 1,
      system: 'You are Dusty.',
      contextWindow: 2000,
      messages: makeGrowHistory(),
    };
    const res = await compressor.schedule('digger:sess-summary-fallback', {
      getSnapshot() {
        return {
          revision: session.revision,
          model: 'gpt-6.3-astra',
          summaryModel: 'gpt-6-luna',
          summaryMaxTokens: 4_096,
          system: session.system,
          messages: session.messages,
          contextWindow: session.contextWindow,
        };
      },
      commit(outcome, expectedRevision) {
        if (expectedRevision !== session.revision) return false;
        session.messages = outcome.messages;
        session.revision += 1;
        return true;
      },
    });
    expect(res.status).toBe('compacted');
    expect(transport.requests.map((r) => r.request.model)).toEqual(['gpt-6-luna', 'gpt-6.3-astra']);
    expect(transport.requests[0]?.request.maxTokens).toBe(4_096);
    expect(res.outcome?.stats.summaryModel).toBe('gpt-6.3-astra');
  });
});
