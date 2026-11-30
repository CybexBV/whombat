import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentProvider,
  BASIC_CAPABILITIES,
  TIMING_PHASES,
  type TurnEvent,
} from '@whombat/agent-runtime';
import type { DispatchContext } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { RunnerApi } from '../api';
import type { ProviderRegistry } from '../registry';
import { maraAsks, testContext } from '../test-context';
import { testPolicy } from '../test-sandbox';
import { runDispatch, type TurnDeps } from '../turn';
import { TURN_TIMING_EVENT, TurnTiming, type TurnTimingRecord } from './timing';

function makeContext(
  over: {
    dispatch?: Partial<DispatchContext['dispatch']>;
    runtime?: Partial<DispatchContext['agent']['runtime']>;
    triggerCreatedAt?: string | null;
    localModel?: DispatchContext['localModel'];
  } = {},
): DispatchContext {
  const base = testContext();
  return {
    ...base,
    dispatch: { ...base.dispatch, ...over.dispatch },
    agent: { ...base.agent, runtime: { ...base.agent.runtime, ...over.runtime } },
    trigger:
      over.triggerCreatedAt === null
        ? null
        : over.triggerCreatedAt
          ? { ...maraAsks, createdAt: over.triggerCreatedAt }
          : base.trigger,
    ...(over.localModel !== undefined ? { localModel: over.localModel } : {}),
  };
}

function fakeClock(start: number) {
  let now = start;
  return {
    now: () => now,
    set: (ms: number) => {
      now = ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('TurnTiming (fake clock)', () => {
  it('records all phases from Send and Claim, tool intervals, further model call overhead, and cache usage', async () => {
    const sendAt = Date.parse('2026-11-30T12:00:00.000Z');
    const clock = fakeClock(sendAt + 50); // claim at +50 ms from Send
    const ctx = makeContext({
      dispatch: {
        id: 'dsp_timing_1',
        trigger: 'dm',
        engine: 'hermes',
        attempts: 1,
        providerSessionId: 'hermes:s1',
      },
      runtime: { provider: 'claude', model: 'claude-sonnet-4-6' },
      triggerCreatedAt: '2026-11-30T12:00:00.000Z',
    });
    const cgroupDir = mkdtempSync(join(tmpdir(), 'wb-timing-cg-'));
    writeFileSync(join(cgroupDir, 'memory.current'), '300000000\n');
    writeFileSync(join(cgroupDir, 'memory.peak'), '350000000\n');

    const logged: { level: string; msg: string; extra?: Record<string, unknown> }[] = [];
    const timing = new TurnTiming(ctx, {
      lease: { runnerId: 'rnr_1', attempt: 1 },
      now: clock.now,
      memorySampleMs: 0,
      log: (level, msg, extra) => logged.push({ level, msg, extra }),
    });

    timing.attachPod({ opened: false, waited: false, cgroupPath: cgroupDir });
    await timing.sampleMemory();
    timing.onPrepared({
      provider: { kind: 'claude' } as AgentProvider,
      input: {
        context: ctx,
        prompt: 'Hi',
        mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok' },
        cwd: '/work',
        sandbox: 'read-only',
        network: false,
        model: 'claude-sonnet-4-6',
        resumeSessionId: 'hermes:s1',
      },
      viaGateway: null,
      credential: null,
    });

    // Session opens at claim + 400 ms (send + 450 ms)
    clock.set(sendAt + 450);
    timing.observe({ type: 'session', sessionId: 'hermes:s1' });

    // Tool round 1 (parallel tools) after first model call
    clock.set(sendAt + 1900);
    timing.observe({ type: 'tool_call', id: 'tc_1', name: 'read_file', input: {} });
    clock.set(sendAt + 1910);
    timing.observe({ type: 'tool_call', id: 'tc_2', name: 'search_files', input: {} });
    writeFileSync(join(cgroupDir, 'memory.current'), '480000000\n');
    writeFileSync(join(cgroupDir, 'memory.peak'), '510000000\n');
    clock.set(sendAt + 2100);
    timing.observe({ type: 'tool_result', id: 'tc_1', name: 'read_file', ok: true });
    clock.set(sendAt + 2250);
    timing.observe({ type: 'tool_result', id: 'tc_2', name: 'search_files', ok: true });

    // First visible text streams after second model call starts
    clock.set(sendAt + 3400);
    timing.observe({ type: 'text_delta', text: '   ' }); // whitespace only, ignored
    clock.set(sendAt + 3500);
    timing.observe({ type: 'text_delta', text: 'Here is what I found.' });
    clock.set(sendAt + 3600);
    timing.observe({ type: 'text_delta', text: ' More words.' });

    // Hermes flushes its model-request timing events just before final (backdated by epoch atMs).
    timing.observe({ type: 'timing', phase: TIMING_PHASES.firstModelRequest, atMs: sendAt + 550 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelResponse, atMs: sendAt + 1880 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelRequest, atMs: sendAt + 2340 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelResponse, atMs: sendAt + 3650 });

    clock.set(sendAt + 3700);
    timing.observe({
      type: 'final',
      text: 'Here is what I found. More words.',
      usage: {
        inputTokens: 50_000,
        outputTokens: 250,
        cacheReadTokens: 45_000,
        cacheWriteTokens: 2_000,
        costUsd: 0.03,
      },
    });

    await timing.stopMemory();
    const record = timing.log('done');

    expect(logged).toHaveLength(1);
    expect(logged[0]?.msg).toBe(TURN_TIMING_EVENT);
    expect(logged[0]?.extra).toEqual(record);

    expect(record).toMatchObject({
      v: 1,
      dispatchId: 'dsp_timing_1',
      trigger: 'dm',
      outcome: 'done',
      engine: 'hermes',
      provider: 'claude',
      route: 'subscription',
      model: 'claude-sonnet-4-6',
      pod: 'warm',
      waited: false,
      attempt: 1,
      resumed: true,
      sendAtMs: sendAt,
      claimAtMs: sendAt + 50,
      fromSend: {
        claim: 50,
        ready: 450,
        firstModelRequest: 550,
        firstVisibleText: 3500,
        final: 3700,
      },
      fromClaim: {
        claim: 0,
        ready: 400,
        firstModelRequest: 500,
        firstVisibleText: 3450,
        final: 3650,
      },
      modelCalls: [
        {
          startFromSendMs: 550,
          startFromClaimMs: 500,
          endFromSendMs: 1880,
          endFromClaimMs: 1830,
          overheadMs: null,
        },
        {
          startFromSendMs: 2340,
          startFromClaimMs: 2290,
          endFromSendMs: 3650,
          endFromClaimMs: 3600,
          // Max of tool ends (2250) to call #2 start (2340) = 90 ms
          overheadMs: 90,
        },
      ],
      tools: [
        {
          name: 'read_file',
          id: 'tc_1',
          startFromSendMs: 1900,
          startFromClaimMs: 1850,
          endFromSendMs: 2100,
          endFromClaimMs: 2050,
          durationMs: 200,
          ok: true,
        },
        {
          name: 'search_files',
          id: 'tc_2',
          startFromSendMs: 1910,
          startFromClaimMs: 1860,
          endFromSendMs: 2250,
          endFromClaimMs: 2200,
          durationMs: 340,
          ok: true,
        },
      ],
      usage: {
        inputTokens: 50_000,
        outputTokens: 250,
        cacheReadTokens: 45_000,
        cacheWriteTokens: 2_000,
        cacheReadRatio: 0.9,
        costUsd: 0.03,
      },
    });
    expect(record.memory?.peakBytes).toBe(510_000_000);
    expect(record.memory?.cgroupPeakBytes).toBe(510_000_000);
  });

  it('infers digger engine from session id, counts visible posting tools, and handles consecutive calls without tools', () => {
    const clock = fakeClock(10_000);
    const ctx = makeContext({
      dispatch: { id: 'dsp_digger_1', trigger: 'schedule', attempts: 2 },
      triggerCreatedAt: null,
    });
    const timing = new TurnTiming(ctx, { now: clock.now });
    timing.attachPod({ opened: true, waited: false, cgroupPath: null });

    clock.advance(80);
    timing.observe({ type: 'session', sessionId: 'digger:sess_abc' });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.ready, atMs: 10_070 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelRequest, atMs: 10_110 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelResponse, atMs: 10_900 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelRequest, atMs: 10_925 });

    // No text_delta: visible post via reply_in_thread marks firstVisibleText.
    clock.set(11_400);
    timing.observe({ type: 'tool_call', id: 'p1', name: 'reply_in_thread', input: { text: 'Done' } });
    clock.set(11_440);
    timing.observe({
      type: 'tool_result',
      id: 'p1',
      name: 'reply_in_thread',
      ok: true,
      outcome: { structured: { status: 'ok' } },
    });

    clock.set(11_500);
    timing.observe({ type: 'final', text: 'NO_REPLY' });

    const rec = timing.snapshot('done');
    expect(rec.engine).toBe('digger');
    expect(rec.pod).toBe('opened');
    expect(rec.attempt).toBe(2);
    expect(rec.sendAtMs).toBeNull();
    expect(rec.fromSend).toEqual({
      claim: null,
      ready: null,
      firstModelRequest: null,
      firstVisibleText: null,
      final: null,
    });
    expect(rec.fromClaim).toEqual({
      claim: 0,
      ready: 70,
      firstModelRequest: 110,
      firstVisibleText: 1440,
      final: 1500,
    });
    expect(rec.modelCalls[1]?.overheadMs).toBe(25);
  });

  it('marks waited when the pod setup lock waited behind another turn', () => {
    const clock = fakeClock(5000);
    const timing = new TurnTiming(testContext(), { now: clock.now });
    timing.attachPod({ opened: false, waited: false, cgroupPath: null });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.waitedSetup, atMs: 5200 });
    expect(timing.snapshot('done').waited).toBe(true);
  });

  it('records per-call usedSpare on Digger timing events while omitting it on Hermes', () => {
    const clock = fakeClock(20_000);
    const timing = new TurnTiming(
      makeContext({ dispatch: { id: 'dsp_spare_1', trigger: 'dm', attempts: 1 } }),
      {
        now: clock.now,
      },
    );
    timing.attachPod({ opened: false, waited: false, cgroupPath: null });
    timing.observe({ type: 'session', sessionId: 'digger:s_spare' });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.firstModelRequest, atMs: 20_050 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelResponse, atMs: 20_500, usedSpare: false });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelRequest, atMs: 20_550 });
    timing.observe({ type: 'timing', phase: TIMING_PHASES.modelResponse, atMs: 20_900, usedSpare: true });
    timing.observe({ type: 'final', text: 'Done' });

    const rec = timing.snapshot('done');
    expect(rec.modelCalls[0]?.usedSpare).toBe(false);
    expect(rec.modelCalls[1]?.usedSpare).toBe(true);

    const hermesTiming = new TurnTiming(testContext(), { now: clock.now });
    hermesTiming.observe({ type: 'timing', phase: TIMING_PHASES.firstModelRequest, atMs: 20_100 });
    hermesTiming.observe({ type: 'timing', phase: TIMING_PHASES.modelResponse, atMs: 20_600 });
    expect('usedSpare' in (hermesTiming.snapshot('done').modelCalls[0] ?? {})).toBe(false);
  });
});

describe('runDispatch turn.timing integration', () => {
  it('logs one structured turn.timing line when a turn finishes', async () => {
    const sendAt = Date.parse('2026-11-30T15:00:00.000Z');
    const clock = fakeClock(sendAt + 30);
    const api: RunnerApi = {
      claim: async () => null,
      progress: async () => ({ cancel: false, reason: null }),
      complete: async () => {},
      heartbeat: async () => ({ cancel: [] }),
      gitCredentials: async () => {
        throw new Error('no git');
      },
    };
    const p: AgentProvider = {
      kind: 'local',
      available: async () => ({ ok: true, version: 'test' }),
      capabilities: () => BASIC_CAPABILITIES,
      async *runTurn(): AsyncIterable<TurnEvent> {
        clock.advance(40);
        yield { type: 'session', sessionId: 'hermes:s_int' };
        yield { type: 'timing', phase: TIMING_PHASES.firstModelRequest, atMs: clock.now() + 20 };
        clock.advance(120);
        yield { type: 'text_delta', text: 'All good.' };
        clock.advance(30);
        yield {
          type: 'final',
          text: 'All good.',
          usage: { inputTokens: 1000, outputTokens: 20, cacheReadTokens: 800 },
        };
      },
    };
    const registry: ProviderRegistry = {
      claims: () => ['local'],
      for: () => p,
      report: () => [],
      hermesScripted: () => true,
    };
    const timings: TurnTimingRecord[] = [];
    const deps: TurnDeps = {
      api,
      registry,
      serverUrl: 'http://whombat.test',
      workspacesRoot: mkdtempSync(join(tmpdir(), 'wb-timing-ws-')),
      log: (_level, msg, extra) => {
        if (msg === TURN_TIMING_EVENT && extra) timings.push(extra as unknown as TurnTimingRecord);
      },
      progressMs: 5000,
      connectMcp: async () => ({
        call: async () => ({ ok: true, isError: false, body: { status: 'ok' } }),
        close: async () => {},
      }),
      managed: testPolicy(),
      now: clock.now,
    };
    const ctx = makeContext({
      dispatch: { id: 'dsp_int_1', trigger: 'dm', attempts: 1 },
      runtime: { provider: 'local', model: 'qwen-test' },
      localModel: {
        v: 1,
        baseUrl: 'http://10.100.0.10:11434/v1',
        model: 'qwen-test',
        defaultModel: 'qwen-test',
        apiKey: null,
      },
      triggerCreatedAt: '2026-11-30T15:00:00.000Z',
    });

    const outcome = await runDispatch(ctx, deps, new AbortController().signal);
    expect(outcome.outcome).toBe('done');
    expect(timings).toHaveLength(1);
    expect(timings[0]).toMatchObject({
      v: 1,
      dispatchId: 'dsp_int_1',
      outcome: 'done',
      engine: 'hermes',
      provider: 'local',
      route: 'local',
      model: 'qwen-test',
      attempt: 1,
      fromSend: {
        claim: 30,
        ready: 70,
        firstModelRequest: 90,
        firstVisibleText: 190,
        final: 220,
      },
      fromClaim: {
        claim: 0,
        ready: 40,
        firstModelRequest: 60,
        firstVisibleText: 160,
        final: 190,
      },
      usage: {
        inputTokens: 1000,
        outputTokens: 20,
        cacheReadTokens: 800,
        cacheReadRatio: 0.8,
      },
    });
  });
});
