import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDiggerSessionId } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  FakeModelTransport,
  fakeErrorReply,
  fakeTextReply,
  fakeToolCallReply,
  type ModelToolResultMessage,
  type ModelTransport,
} from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { UNCERTAIN_WRITE_ERROR_CODE, WriteRecordStore } from '../writes/index.js';
import {
  buildCacheBreakpoints,
  LOOP_TIMING_PHASES,
  LoopMessageQueue,
  type LoopTool,
  type LoopTurnEvent,
  runDiggerLoop,
} from './index.js';

async function makeStores(): Promise<{
  profileDir: string;
  sessionStore: SessionStore;
  writeStore: WriteRecordStore;
}> {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-loop-'));
  return {
    profileDir,
    sessionStore: new SessionStore(profileDir),
    writeStore: new WriteRecordStore(profileDir),
  };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Digger agent loop', () => {
  it('streams text deltas as they arrive and emits session, timing, final, and answered', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const transport = new FakeModelTransport([
      fakeTextReply(['Hello, ', 'from ', 'Digger!'], {
        thinking: 'Considering the answer',
        usage: {
          uncachedInputTokens: 20,
          cacheReadTokens: 80,
          cacheWriteTokens: 10,
          outputTokens: 12,
          costUsd: 0.01,
        },
        rateLimits: [
          {
            window: 'five_hour',
            overageStatus: 'allowed',
            usingOverage: false,
            observation: {
              provider: 'claude',
              kind: 'subscription',
              plan: null,
              windows: [],
              observedAt: '2026-11-30T12:00:00Z',
              error: null,
            },
          },
        ],
      }),
    ]);

    let clock = 1000;
    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_basic',
      model: 'claude-sonnet-5-5',
      system: 'Be concise.',
      effort: 'low',
      prompt: 'Say hi',
      now: () => (clock += 25),
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(isDiggerSessionId(result.sessionId)).toBe(true);
    expect(result.finalText).toBe('Hello, from Digger!');
    expect(result.modelCalls).toBe(1);
    expect(result.usage).toEqual({
      inputTokens: 110,
      outputTokens: 12,
      cacheReadTokens: 80,
      cacheWriteTokens: 10,
      largestCallInputTokens: 110,
      costUsd: 0.01,
    });

    expect(events.map((e) => e.type)).toEqual([
      'session',
      'timing',
      'timing',
      'rate_limits',
      'thinking',
      'text_delta',
      'text_delta',
      'text_delta',
      'timing',
      'final',
      'answered',
    ]);
    expect(events.filter((e) => e.type === 'text_delta').map((e) => e.text)).toEqual([
      'Hello, ',
      'from ',
      'Digger!',
    ]);
    const timingPhases = events.filter((e) => e.type === 'timing').map((e) => e.phase);
    expect(timingPhases).toEqual([
      LOOP_TIMING_PHASES.ready,
      LOOP_TIMING_PHASES.firstModelRequest,
      LOOP_TIMING_PHASES.modelResponse,
    ]);
  });

  it('starts the next call’s size estimate after the reply the last call measured, not counting that reply twice', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      readOnly: true,
      run: () => ({ content: 'hello' }),
    };
    const anchors: { measured: number; length: number }[] = [];
    await runDiggerLoop({
      transport: new FakeModelTransport([
        fakeToolCallReply([{ id: 'tc_1', name: 'read_file', input: { path: 'a.txt' } }], {
          usage: { uncachedInputTokens: 900, outputTokens: 40 },
        }),
        fakeTextReply('Done.'),
      ]),
      sessionStore,
      writeStore,
      dispatchId: 'dsp_anchor',
      model: 'claude-sonnet-5-5',
      prompt: 'Read a.txt',
      tools: [readTool],
      beforeModelCall: (ctx) => {
        if (ctx.lastCallUsage) {
          anchors.push({ measured: ctx.lastCallUsage.measuredMessageCount, length: ctx.messages.length });
        }
        return undefined;
      },
      emit: () => {},
    });
    // Second call: the history is prompt, reply, tool result. The measured part covers the prompt and the reply.
    expect(anchors).toEqual([{ measured: 2, length: 3 }]);
  });

  it('still estimates the reply when the server reported no output tokens for it', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      readOnly: true,
      run: () => ({ content: 'hello' }),
    };
    const anchors: { measured: number; length: number }[] = [];
    await runDiggerLoop({
      transport: new FakeModelTransport([
        // A compatible server that reports the prompt's tokens but leaves out the reply's.
        fakeToolCallReply([{ id: 'tc_1', name: 'read_file', input: { path: 'a.txt' } }], {
          usage: { uncachedInputTokens: 900, outputTokens: 0 },
        }),
        fakeTextReply('Done.'),
      ]),
      sessionStore,
      writeStore,
      dispatchId: 'dsp_anchor_no_output',
      model: 'claude-sonnet-5-5',
      prompt: 'Read a.txt',
      tools: [readTool],
      beforeModelCall: (ctx) => {
        if (ctx.lastCallUsage) {
          anchors.push({ measured: ctx.lastCallUsage.measuredMessageCount, length: ctx.messages.length });
        }
        return undefined;
      },
      emit: () => {},
    });
    // The measured part covers only the prompt, so the reply is estimated with the tool result.
    expect(anchors).toEqual([{ measured: 1, length: 3 }]);
  });

  it('sends the current tool list, system prompt, and effort on every request without resetting the session', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      readOnly: true,
      run: () => ({ content: 'hello' }),
    };
    const searchTool: LoopTool = {
      name: 'search_files',
      description: 'Search files',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      readOnly: true,
      run: () => ({ content: 'match' }),
    };

    const transport1 = new FakeModelTransport([fakeTextReply('Turn 1 done.')]);
    const turn1 = await runDiggerLoop({
      transport: transport1,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_t1',
      model: 'claude-sonnet-5-5',
      system: 'System v1',
      effort: 'low',
      tools: [readTool],
      prompt: 'First question',
      emit: () => {},
    });
    expect(turn1.status).toBe('done');
    expect(turn1.sessionId).toBeTruthy();
    expect(transport1.requests[0]?.request.tools?.map((t) => t.name)).toEqual(['read_file']);
    expect(transport1.requests[0]?.request.effort).toBe('low');

    // Resume the SAME session with a different tool list, system prompt, and effort.
    let activeTools: LoopTool[] = [readTool, searchTool];
    const transport2 = new FakeModelTransport([
      fakeToolCallReply([{ id: 'tc_1', name: 'read_file', input: { path: 'a.txt' } }]),
      fakeTextReply('Turn 2 done.'),
    ]);
    const turn2 = await runDiggerLoop({
      transport: transport2,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_t2',
      resumeSessionId: turn1.sessionId ?? undefined,
      model: 'claude-sonnet-5-5',
      system: 'System v2',
      effort: 'high',
      tools: () => activeTools,
      beforeToolCall: () => {
        // Dynamically narrow tools mid-turn to verify the next model request sends the updated list.
        activeTools = [searchTool];
        return { allow: true };
      },
      prompt: 'Second question',
      emit: () => {},
    });

    expect(turn2.status).toBe('done');
    expect(turn2.sessionId).toBe(turn1.sessionId);
    expect(transport2.requests).toHaveLength(2);
    expect(transport2.requests[0]?.request.system).toBe('System v2');
    expect(transport2.requests[0]?.request.effort).toBe('high');
    expect(transport2.requests[0]?.request.tools?.map((t) => t.name)).toEqual(['read_file', 'search_files']);
    // Previous turn's history was preserved on the resumed session.
    expect(transport2.requests[0]?.request.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
    ]);
    // Second model call inside turn 2 carries the updated tool list.
    expect(transport2.requests[1]?.request.tools?.map((t) => t.name)).toEqual(['search_files']);
    expect(transport2.requests[1]?.request.effort).toBe('high');
  });

  it('places at most four prompt-cache breakpoints and omits message marks for one-shot requests', () => {
    const bp = buildCacheBreakpoints({
      system: [
        { type: 'text', text: 'Shared guidance' },
        { type: 'text', text: 'Session persona' },
      ],
      tools: [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }],
      messages: [
        { role: 'user', content: 'm0' },
        { role: 'assistant', content: 'm1' },
        { role: 'user', content: 'm2' },
      ],
      ttl: '5m',
    });
    expect(bp.ttl).toBe('5m');
    expect(bp.positions).toHaveLength(4);
    expect(bp.positions?.map((p) => p.target)).toEqual(['system', 'system', 'message', 'message']);
    expect(bp.positions?.[0]).toMatchObject({ target: 'system', index: 0 });
    expect(bp.positions?.[1]).toMatchObject({ target: 'system', index: 1 });
    expect(bp.positions?.[2]).toMatchObject({ target: 'message', messageIndex: 1 });
    expect(bp.positions?.[3]).toMatchObject({ target: 'message', messageIndex: 2 });

    const oneShot = buildCacheBreakpoints({
      system: 'Summary prompt',
      messages: [{ role: 'user', content: 'Summarize this' }],
      oneShot: true,
    });
    expect(oneShot.oneShot).toBe(true);
    expect(oneShot.positions?.some((p) => p.target === 'message')).toBe(false);
  });

  it('runs allowlisted read-only calls in parallel and saves results strictly in model order', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const checkOrder: string[] = [];
    const bothStarted = deferred<void>();
    const releaseFirst = deferred<void>();
    let startedCount = 0;

    const makeReader = (name: string, waitForFirstRelease: boolean): LoopTool => ({
      name,
      description: name,
      inputSchema: { type: 'object' },
      readOnly: true,
      category: 'read',
      run: async () => {
        startedCount += 1;
        if (startedCount === 2) bothStarted.resolve();
        // Both readers MUST be running concurrently for this barrier to resolve (deadlocks if sequential).
        await bothStarted.promise;
        if (waitForFirstRelease) {
          await releaseFirst.promise;
        } else {
          // Second tool finishes BEFORE first tool!
          releaseFirst.resolve();
        }
        return { content: `result-from-${name}` };
      },
    });

    const transport = new FakeModelTransport([
      fakeToolCallReply([
        { id: 'c_first', name: 'read_a', input: {} },
        { id: 'c_second', name: 'read_b', input: {} },
      ]),
      fakeTextReply('Combined.'),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_parallel',
      model: 'claude-sonnet-5-5',
      tools: [makeReader('read_a', true), makeReader('read_b', false)],
      readOnlyAllowlist: new Set(['read_a', 'read_b']),
      beforeToolCall: (call) => {
        checkOrder.push(call.id);
        return { allow: true };
      },
      prompt: 'Read both',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    // Checked in exact model order.
    expect(checkOrder).toEqual(['c_first', 'c_second']);
    // Even though c_second finished first, saved history AND next model request keep model order [c_first, c_second].
    const secondReqMessages = transport.requests[1]?.request.messages ?? [];
    const toolResults = secondReqMessages.filter((m): m is ModelToolResultMessage => m.role === 'tool');
    expect(toolResults.map((m) => m.toolCallId)).toEqual(['c_first', 'c_second']);
    expect(toolResults.map((m) => m.content)).toEqual(['result-from-read_a', 'result-from-read_b']);
    // Read-only calls never create a per-dispatch write record.
    expect((await writeStore.inspect('dsp_parallel')).completed).toHaveLength(0);
  });

  it('runs writes, asks, edits, and non-allowlisted tools strictly sequentially across mixed segments', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const trace: string[] = [];
    let activeNonParallel = 0;
    let maxNonParallelOverlap = 0;

    // Two-party barrier proving read_1 & read_2 run concurrently, and read_3 & read_4 run concurrently.
    const pair1Started = deferred<void>();
    let pair1Count = 0;
    const pair2Started = deferred<void>();
    let pair2Count = 0;

    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: async (input) => {
        const tag = String(input.tag);
        trace.push(`start:${tag}`);
        if (tag === 'r1' || tag === 'r2') {
          pair1Count += 1;
          if (pair1Count === 2) pair1Started.resolve();
          await pair1Started.promise;
        } else {
          pair2Count += 1;
          if (pair2Count === 2) pair2Started.resolve();
          await pair2Started.promise;
        }
        trace.push(`end:${tag}`);
        return { content: `ok:${tag}` };
      },
    };

    const makeSequentialTool = (
      name: string,
      extra: Partial<Pick<LoopTool, 'readOnly' | 'asks' | 'category'>>,
    ): LoopTool => ({
      name,
      description: name,
      inputSchema: { type: 'object' },
      ...extra,
      run: async (input) => {
        const tag = String(input.tag);
        activeNonParallel += 1;
        maxNonParallelOverlap = Math.max(maxNonParallelOverlap, activeNonParallel);
        trace.push(`start:${tag}`);
        await Promise.resolve();
        trace.push(`end:${tag}`);
        activeNonParallel -= 1;
        return { content: `ok:${tag}` };
      },
    });

    const transport = new FakeModelTransport([
      fakeToolCallReply([
        { id: 'c1', name: 'read_file', input: { tag: 'r1' } },
        { id: 'c2', name: 'read_file', input: { tag: 'r2' } },
        { id: 'c3', name: 'write_file', input: { tag: 'w1' } },
        { id: 'c4', name: 'ask_web', input: { tag: 'a1' } },
        { id: 'c5', name: 'unlisted_read', input: { tag: 'u1' } },
        { id: 'c6', name: 'read_file', input: { tag: 'r3' } },
        { id: 'c7', name: 'read_file', input: { tag: 'r4' } },
      ]),
      fakeTextReply('All done.'),
    ]);

    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_mixed_segments',
      model: 'claude-sonnet-5-5',
      tools: [
        readTool,
        makeSequentialTool('write_file', { readOnly: false, category: 'edit' }),
        makeSequentialTool('ask_web', { readOnly: true, asks: true, category: 'web' }),
        makeSequentialTool('unlisted_read', { readOnly: true, category: 'read' }),
      ],
      readOnlyAllowlist: new Set(['read_file', 'ask_web']),
      prompt: 'Mixed batch',
      emit: () => {},
    });

    expect(result.status).toBe('done');
    expect(maxNonParallelOverlap).toBe(1);

    // First parallel pair finishes completely before w1 starts; w1 finishes before a1; a1 before u1; u1 before second parallel pair.
    expect(trace.indexOf('end:r1')).toBeLessThan(trace.indexOf('start:w1'));
    expect(trace.indexOf('end:r2')).toBeLessThan(trace.indexOf('start:w1'));
    expect(trace.indexOf('end:w1')).toBeLessThan(trace.indexOf('start:a1'));
    expect(trace.indexOf('end:a1')).toBeLessThan(trace.indexOf('start:u1'));
    expect(trace.indexOf('end:u1')).toBeLessThan(trace.indexOf('start:r3'));
    expect(trace.indexOf('end:u1')).toBeLessThan(trace.indexOf('start:r4'));

    // Results saved in exact model order c1..c7.
    const results = (transport.requests[1]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(results.map((m) => m.toolCallId)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']);

    // Write record logged write_file and unlisted_read (not on readOnlyAllowlist), but NOT read_file or ask_web (readOnly + allowlisted).
    const writeLog = await writeStore.inspect('dsp_mixed_segments');
    expect(writeLog.completed.map((w) => w.tool)).toEqual(['write_file', 'unlisted_read']);
  });

  it('validates tool calls, blocks policy denials without running, and rejects truncated max_tokens tool calls', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let ranCount = 0;
    const guardedTool: LoopTool = {
      name: 'write_file',
      description: 'Write file',
      inputSchema: { type: 'object', required: ['path'] },
      readOnly: false,
      run: () => {
        ranCount += 1;
        return { content: 'wrote' };
      },
    };

    const transport = new FakeModelTransport([
      // Round 1: unknown tool, missing required arg, unparsed JSON, and policy-denied call.
      fakeToolCallReply([
        { id: 'c1', name: 'missing_tool', input: {} },
        { id: 'c2', name: 'write_file', input: {} },
        { id: 'c3', name: 'write_file', input: {}, rawArguments: '{"path":', unparsed: true },
        { id: 'c4', name: 'write_file', input: { path: '/etc/secret' } },
      ]),
      // Round 2: truncated max_tokens tool call must not execute.
      {
        toolCalls: [{ id: 'c5', name: 'write_file', input: { path: 'partial.txt' } }],
        stopReason: 'max_tokens',
      },
      fakeTextReply('Recovered cleanly.'),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_validate',
      model: 'claude-sonnet-5-5',
      tools: [guardedTool],
      beforeToolCall: (call) => {
        if (call.id === 'c4') {
          return { allow: false, reason: 'Blocked by policy', target: '/etc/secret' };
        }
        return { allow: true };
      },
      prompt: 'Try guarded calls',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(ranCount).toBe(0);
    expect((await writeStore.inspect('dsp_validate')).completed).toHaveLength(0);
    expect(events.some((e) => e.type === 'permission' && !e.allowed && e.id === 'c4')).toBe(true);
    const r2Tools = (transport.requests[1]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(r2Tools.map((m) => m.toolCallId)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(r2Tools.every((m) => m.isError === true)).toBe(true);
  });

  it('delivers steering between model calls and runs follow-ups only after the agent would stop', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const queue = new LoopMessageQueue();

    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => {
        // Queue BOTH a steer and a follow-up while the tool runs.
        expect(queue.steer({ id: 'msg_steer_1', content: 'Also check the logs.' })).toBe(true);
        expect(queue.followUp({ id: 'msg_followup_1', content: 'Now summarize everything.' })).toBe(true);
        return { content: 'status: ok' };
      },
    };

    const transport = new FakeModelTransport([
      // Call 1: requests read_file.
      fakeToolCallReply([{ id: 'c1', name: 'read_file', input: {} }]),
      // Call 2: receives tool result + steer (NOT yet follow-up!) and produces first final answer.
      fakeTextReply('Checked status and logs.'),
      // Call 3: receives follow-up in outer loop and produces second final answer.
      fakeTextReply('Final summary.'),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_queues',
      model: 'claude-sonnet-5-5',
      tools: [readTool],
      queue,
      prompt: 'Check status',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Final summary.');
    expect(transport.requests).toHaveLength(3);

    // Call 2 saw the steer immediately after the tool result, but NOT the follow-up yet.
    const req2Texts = transport.requests[1]?.request.messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
    expect(req2Texts).toEqual(['Check status', 'Also check the logs.']);

    // Call 3 saw the follow-up only after Call 2 produced its `final` answer.
    const req3Texts = transport.requests[2]?.request.messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
    expect(req3Texts).toEqual(['Check status', 'Also check the logs.', 'Now summarize everything.']);

    // Check event order: steered(msg_steer_1) before first final; follow-up steered after first final; answered last.
    const milestones = events
      .filter((e) => e.type === 'steered' || e.type === 'final' || e.type === 'answered')
      .map((e) =>
        e.type === 'steered' ? `steered:${e.id}` : e.type === 'final' ? `final:${e.text}` : 'answered',
      );
    expect(milestones).toEqual([
      'steered:msg_steer_1',
      'final:Checked status and logs.',
      'steered:msg_followup_1',
      'final:Final summary.',
      'answered',
    ]);

    // Queue is atomically closed once the answer stands.
    expect(queue.isClosed).toBe(true);
    expect(queue.steer({ id: 'msg_late', content: 'Too late' })).toBe(false);
    expect(queue.followUp({ content: 'Too late' })).toBe(false);
  });

  it('handles a steer that arrives while the final answer is streaming before declaring answered', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const queue = new LoopMessageQueue();

    const transport = new FakeModelTransport([
      async () => {
        // Steer arrives while call 1 is producing the answer.
        queue.steer({ id: 'msg_mid_final', content: 'One more thing.' });
        return fakeTextReply('First answer.');
      },
      fakeTextReply('Second answer.'),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_steer_final',
      model: 'claude-sonnet-5-5',
      queue,
      prompt: 'Initial ask',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Second answer.');
    const milestones = events
      .filter((e) => e.type === 'steered' || e.type === 'final' || e.type === 'answered')
      .map((e) =>
        e.type === 'steered' ? `steered:${e.id}` : e.type === 'final' ? `final:${e.text}` : 'answered',
      );
    expect(milestones).toEqual([
      'final:First answer.',
      'steered:msg_mid_final',
      'final:Second answer.',
      'answered',
    ]);
  });

  it('warns about repeated identical calls, then blocks only the repeat and lets the turn carry on', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let runCount = 0;
    const flakyTool: LoopTool = {
      name: 'lookup',
      description: 'Lookup',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => {
        runCount += 1;
        return { content: 'still empty' };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c1', name: 'lookup', input: { q: 'same' } }]),
      fakeToolCallReply([{ id: 'c2', name: 'lookup', input: { q: 'same' } }]),
      fakeToolCallReply([{ id: 'c3', name: 'lookup', input: { q: 'same' } }]),
      fakeToolCallReply([{ id: 'c4', name: 'lookup', input: { q: 'same' } }]),
      fakeTextReply('Nothing turned up, so the record is not there yet.'),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_repeat',
      model: 'claude-sonnet-5-5',
      tools: [flakyTool],
      repeatGuard: { warnAt: 2, stopAt: 4 },
      prompt: 'Find it',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toContain('not there yet');
    // Calls 1, 2, 3 ran; call 4 was blocked before running.
    expect(runCount).toBe(3);

    // Call 2's tool result carried the redirect note into request 3.
    const req3Tools = (transport.requests[2]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(String(req3Tools[1]?.content)).toContain('2 times in a row');
    // The person's tool card shows the plain result, not the note for the model.
    const results = events.filter((e) => e.type === 'tool_result');
    expect(results[1]).toMatchObject({ ok: true, outcome: { output: 'still empty' } });
    // The blocked repeat says why, and the model got to answer.
    const req5Tools = (transport.requests[4]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(req5Tools.at(-1)).toMatchObject({ toolCallId: 'c4', isError: true });
    expect(String(req5Tools.at(-1)?.content)).toContain('Not run');
    expect(results.at(-1)).toMatchObject({ ok: false, outcome: { error: 'denied' } });

    // A repeatable polling tool never trips the guard.
    let polls = 0;
    const pollTool: LoopTool = {
      name: 'poll_status',
      description: 'Poll',
      inputSchema: { type: 'object' },
      readOnly: true,
      repeatable: true,
      run: () => {
        polls += 1;
        return { content: `poll ${polls}` };
      },
    };
    const pollTransport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'p1', name: 'poll_status', input: { id: 'job1' } }]),
      fakeToolCallReply([{ id: 'p2', name: 'poll_status', input: { id: 'job1' } }]),
      fakeToolCallReply([{ id: 'p3', name: 'poll_status', input: { id: 'job1' } }]),
      fakeTextReply('Ready now.'),
    ]);
    const pollResult = await runDiggerLoop({
      transport: pollTransport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_poll',
      model: 'claude-sonnet-5-5',
      tools: [pollTool],
      repeatGuard: { warnAt: 2, stopAt: 3 },
      prompt: 'Wait for job',
      emit: () => {},
    });
    expect(pollResult.status).toBe('done');
    expect(polls).toBe(3);
  });

  it('enforces the cap on model calls per turn without executing unobservable tools or leaving dangling calls', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let toolRuns = 0;
    const stepTool: LoopTool = {
      name: 'step',
      description: 'Step',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: (input) => {
        toolRuns += 1;
        return { content: `done ${String(input.n)}` };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: { n: 1 } }]),
      fakeToolCallReply([{ id: 's2', name: 'step', input: { n: 2 } }]),
      fakeToolCallReply([{ id: 's3', name: 'step', input: { n: 3 } }]),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cap',
      model: 'claude-sonnet-5-5',
      tools: [stepTool],
      maxModelCalls: 2,
      prompt: 'Keep stepping',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('max_model_calls');
    expect(result.modelCalls).toBe(2);
    expect(transport.requests).toHaveLength(2);
    // Call 1's tool ran; Call 2 hit the cap so s2 was NOT executed (closed with an error result in session).
    expect(toolRuns).toBe(1);
    const errEvent = events.find((e) => e.type === 'error');
    expect(errEvent).toMatchObject({ type: 'error', code: 'max_model_calls', retryable: false });

    // Session history must remain structurally valid with a tool result for s2.
    expect(result.sessionId).toBeTruthy();
    const resumed = await sessionStore.resume(result.sessionId ?? '');
    const tail = resumed?.messages[resumed.messages.length - 1];
    expect(tail).toMatchObject({ role: 'tool', toolCallId: 's2', isError: true });
  });

  it('aborts immediately on Stop during a model call and emits no final, answered, or error', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const requestStarted = deferred<void>();
    const neverFinish = deferred<void>();
    const ac = new AbortController();

    const transport = new FakeModelTransport([
      async () => {
        requestStarted.resolve();
        return fakeTextReply('never', { waitFor: neverFinish.promise });
      },
    ]);

    const events: LoopTurnEvent[] = [];
    const pending = runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_stop_model',
      model: 'claude-sonnet-5-5',
      prompt: 'Wait forever',
      signal: ac.signal,
      emit: (ev) => {
        events.push(ev);
      },
    });

    await requestStarted.promise;
    ac.abort();
    const result = await pending;
    neverFinish.resolve();

    expect(result.status).toBe('cancelled');
    expect(transport.requests[0]?.aborted).toBe(true);
    expect(events.some((e) => e.type === 'final' || e.type === 'answered' || e.type === 'error')).toBe(false);
  });

  it('closes a model stream that ended in an error, so its slot is given back', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let released = 0;
    const transport: ModelTransport = {
      name: 'slot-holding',
      async *stream() {
        try {
          // Like the Claude client: the slot is given back only in the stream's own finally.
          yield {
            type: 'error',
            error: { message: 'Upstream overloaded', code: 'overloaded', retryable: false },
          };
        } finally {
          released += 1;
        }
      },
    };

    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_failed_call',
      model: 'claude-sonnet-5-5',
      prompt: 'Hello',
      emit: () => {},
    });

    expect(result.status).toBe('error');
    expect(released).toBe(1);
  });

  it('aborts immediately on Stop during running tools and keeps the session resumable', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const toolStarted = deferred<void>();
    const ac = new AbortController();
    let toolSawAbort = false;

    const slowTool: LoopTool = {
      name: 'slow_read',
      description: 'Slow',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          toolStarted.resolve();
          ctx.signal.addEventListener(
            'abort',
            () => {
              toolSawAbort = true;
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([
        { id: 't_1', name: 'slow_read', input: {} },
        { id: 't_2', name: 'slow_read', input: {} },
      ]),
    ]);

    const pending = runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_stop_tool',
      model: 'claude-sonnet-5-5',
      tools: [slowTool],
      readOnlyAllowlist: new Set(['slow_read']),
      prompt: 'Run slow tools',
      signal: ac.signal,
      emit: () => {},
    });

    await toolStarted.promise;
    ac.abort();
    const result = await pending;

    expect(result.status).toBe('cancelled');
    expect(toolSawAbort).toBe(true);

    // Every open tool_use was closed with a cancelled tool result so a follow-up turn can resume cleanly.
    expect(result.sessionId).toBeTruthy();
    const resumed = await sessionStore.resume(result.sessionId ?? '');
    const toolResults = (resumed?.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(toolResults.map((m) => m.toolCallId)).toEqual(['t_1', 't_2']);
    expect(toolResults.every((m) => m.isError === true)).toBe(true);
  });

  it('sums usage across multiple calls including cache read/write tokens and reports accurate timing phases', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let clock = 5000;
    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => ({ content: 'ok' }),
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c1', name: 'read_file', input: {} }], {
        usage: {
          uncachedInputTokens: 100,
          cacheReadTokens: 0,
          cacheWriteTokens: 400,
          outputTokens: 25,
          costUsd: 0.02,
        },
      }),
      fakeToolCallReply([{ id: 'c2', name: 'read_file', input: { b: 2 } }], {
        usage: {
          uncachedInputTokens: 50,
          cacheReadTokens: 500,
          cacheWriteTokens: 100,
          outputTokens: 30,
          costUsd: 0.015,
        },
      }),
      fakeTextReply('Finished.', {
        usage: {
          uncachedInputTokens: 40,
          cacheReadTokens: 600,
          cacheWriteTokens: 60,
          outputTokens: 20,
          costUsd: 0.01,
        },
      }),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_usage_timing',
      model: 'claude-sonnet-5-5',
      tools: [readTool],
      prompt: 'Three rounds',
      now: () => (clock += 100),
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(result.modelCalls).toBe(3);
    expect(result.usage).toEqual({
      inputTokens: 500 + 650 + 700,
      outputTokens: 75,
      cacheReadTokens: 1100,
      cacheWriteTokens: 560,
      largestCallInputTokens: 700,
      costUsd: 0.045,
    });

    const finalEv = events.find((e) => e.type === 'final');
    expect(finalEv).toMatchObject({ type: 'final', text: 'Finished.', usage: result.usage });

    const timingPhases = events.filter((e) => e.type === 'timing').map((e) => e.phase);
    expect(timingPhases).toEqual([
      LOOP_TIMING_PHASES.ready,
      LOOP_TIMING_PHASES.firstModelRequest,
      LOOP_TIMING_PHASES.modelResponse,
      LOOP_TIMING_PHASES.modelRequest,
      LOOP_TIMING_PHASES.modelResponse,
      LOOP_TIMING_PHASES.modelRequest,
      LOOP_TIMING_PHASES.modelResponse,
    ]);
  });

  it('replays completed writes into history on retry without running them again and keeps the session', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let sideEffects = 0;
    const writeTool: LoopTool = {
      name: 'write_file',
      description: 'Write file',
      inputSchema: { type: 'object', required: ['path'] },
      readOnly: false,
      writeLabel: 'saving a file',
      run: (input) => {
        sideEffects += 1;
        return { content: `Wrote ${String(input.path)} (#${sideEffects})` };
      },
    };

    // Attempt 1: write_file succeeds, then the follow-up model call fails transiently.
    const transport1 = new FakeModelTransport([
      fakeToolCallReply([{ id: 'w_1', name: 'write_file', input: { path: 'report.txt' } }]),
      fakeErrorReply({ message: 'Upstream overloaded', code: 'overloaded', retryable: true }),
    ]);

    const attempt1 = await runDiggerLoop({
      transport: transport1,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_retry_ok',
      attempt: 1,
      model: 'claude-sonnet-5-5',
      tools: [writeTool],
      prompt: 'Write report.txt',
      retry: { maxRetries: 0 },
      emit: () => {},
    });

    expect(attempt1.status).toBe('error');
    expect(attempt1.sessionId).toBeTruthy();
    expect(sideEffects).toBe(1);

    // Attempt 2 on the SAME session: even if the model attempts the exact same write again, it never runs twice.
    const transport2 = new FakeModelTransport([
      fakeToolCallReply([{ id: 'w_dup', name: 'write_file', input: { path: 'report.txt' } }]),
      fakeTextReply('Report saved.'),
    ]);

    const attempt2 = await runDiggerLoop({
      transport: transport2,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_retry_ok',
      attempt: 2,
      resumeSessionId: attempt1.sessionId ?? undefined,
      model: 'claude-sonnet-5-5',
      tools: [writeTool],
      prompt: 'Write report.txt',
      emit: () => {},
    });

    expect(attempt2.status).toBe('done');
    expect(attempt2.sessionId).toBe(attempt1.sessionId);
    expect(attempt2.finalText).toBe('Report saved.');
    // The completed write from attempt 1 was already in history before call 1 of attempt 2.
    const retryInitialHistory = transport2.requests[0]?.request.messages ?? [];
    expect(retryInitialHistory.some((m) => m.role === 'tool' && m.toolCallId === 'w_1')).toBe(true);
    // And the duplicate write attempt on retry was short-circuited without executing side effects again.
    expect(sideEffects).toBe(1);
  });

  it('on a retry, says an earlier write was not run again and runs it when the model calls it once more', async () => {
    const { sessionStore, writeStore } = await makeStores();
    let restarts = 0;
    const restartTool: LoopTool = {
      name: 'restart_app',
      description: 'Restart the app',
      inputSchema: { type: 'object' },
      readOnly: false,
      run: () => {
        restarts += 1;
        return { content: `Restarted (#${restarts})` };
      },
    };
    const attempt1 = await runDiggerLoop({
      transport: new FakeModelTransport([
        fakeToolCallReply([{ id: 'r_1', name: 'restart_app', input: {} }]),
        fakeErrorReply({ message: 'Upstream overloaded', code: 'overloaded', retryable: true }),
      ]),
      sessionStore,
      writeStore,
      dispatchId: 'dsp_rerun',
      attempt: 1,
      model: 'claude-sonnet-5-5',
      tools: [restartTool],
      prompt: 'Restart the app',
      retry: { maxRetries: 0 },
      emit: () => {},
    });
    expect(restarts).toBe(1);

    // The model repeats the restart blindly, then once more on purpose after reading that it wasn't run again.
    const transport2 = new FakeModelTransport([
      fakeToolCallReply([{ id: 'r_dup', name: 'restart_app', input: {} }]),
      fakeToolCallReply([{ id: 'r_again', name: 'restart_app', input: {} }]),
      fakeTextReply('Restarted again.'),
    ]);
    const attempt2 = await runDiggerLoop({
      transport: transport2,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_rerun',
      attempt: 2,
      resumeSessionId: attempt1.sessionId ?? undefined,
      model: 'claude-sonnet-5-5',
      tools: [restartTool],
      prompt: 'Restart the app',
      emit: () => {},
    });
    expect(attempt2.status).toBe('done');
    const reused = (transport2.requests[1]?.request.messages ?? []).find(
      (m) => m.role === 'tool' && m.toolCallId === 'r_dup',
    );
    expect(JSON.stringify(reused)).toMatch(/not run again/i);
    expect(JSON.stringify(reused)).toContain('Restarted (#1)');
    expect(restarts).toBe(2);
  });

  it('refuses immediately with provider.uncertain_write on retry when a prior write has no recorded result', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const session = await sessionStore.create();
    await session.append({ role: 'user', content: 'Send the email' }, { dispatchId: 'dsp_uncertain' });
    await writeStore.recordStart('dsp_uncertain', {
      callId: 'w_open',
      tool: 'send_mail',
      input: { to: 'alex@example.com' },
      label: 'sending an email',
      attempt: 1,
    });

    const transport = new FakeModelTransport([fakeTextReply('Should never be called')]);
    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_uncertain',
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Send the email',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('uncertain_write');
    expect(result.sessionId).toBe(session.id);
    expect(result.modelCalls).toBe(0);
    expect(transport.requests).toHaveLength(0);
    expect(result.error).toMatchObject({
      code: UNCERTAIN_WRITE_ERROR_CODE,
      retryable: false,
    });
    expect(result.error?.message).toContain('sending an email');
    expect(result.error?.message).toMatch(/may or may not/i);

    const errEv = events.find((e) => e.type === 'error');
    expect(errEv).toMatchObject({
      type: 'error',
      code: 'provider.uncertain_write',
      retryable: false,
    });
    expect(events.some((e) => e.type === 'final' || e.type === 'answered')).toBe(false);
  });

  it('reconciles a completed write into a session that crashed before saving the tool_result', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const session = await sessionStore.create();
    // Simulate a crash after writeStore.recordResult succeeded, before session.appendMany saved tool_result.
    await session.append({ role: 'user', content: 'Update config' }, { dispatchId: 'dsp_gap' });
    await session.append(
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          { id: 'w_1', name: 'write_file', input: { path: 'cfg.json' } },
          { id: 'r_2', name: 'read_file', input: { path: 'other.json' } },
        ],
      },
      { dispatchId: 'dsp_gap' },
    );
    await writeStore.recordStart('dsp_gap', {
      callId: 'w_1',
      tool: 'write_file',
      input: { path: 'cfg.json' },
      attempt: 1,
    });
    await writeStore.recordResult('dsp_gap', {
      callId: 'w_1',
      tool: 'write_file',
      attempt: 1,
      ok: true,
      content: 'cfg.json written',
    });

    const transport = new FakeModelTransport([fakeTextReply('Config is updated.')]);
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_gap',
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Update config',
      emit: () => {},
    });

    expect(result.status).toBe('done');
    expect(result.sessionId).toBe(session.id);
    const msgs = transport.requests[0]?.request.messages ?? [];
    const toolResults = msgs.filter((m): m is ModelToolResultMessage => m.role === 'tool');
    expect(toolResults).toEqual([
      { role: 'tool', toolCallId: 'w_1', content: 'cfg.json written' },
      {
        role: 'tool',
        toolCallId: 'r_2',
        content: 'This tool call did not finish because the previous attempt was interrupted.',
        isError: true,
      },
    ]);
  });

  it('unblocks Stop immediately even when a running write tool ignores AbortSignal and leaves the write uncertain', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const writeStarted = deferred<void>();
    const ac = new AbortController();

    const hungWriteTool: LoopTool = {
      name: 'hung_write',
      description: 'Write that ignores abort',
      inputSchema: { type: 'object' },
      readOnly: false,
      writeLabel: 'updating a setting',
      run: async () => {
        writeStarted.resolve();
        // Deliberately ignore ctx.signal and never resolve.
        return await new Promise(() => {});
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'hw_1', name: 'hung_write', input: { k: 'v' } }]),
    ]);

    const pending = runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_stop_hung_write',
      model: 'claude-sonnet-5-5',
      tools: [hungWriteTool],
      prompt: 'Change setting',
      signal: ac.signal,
      emit: () => {},
    });

    await writeStarted.promise;
    ac.abort();
    const result = await pending;

    expect(result.status).toBe('cancelled');
    // Leaving the interrupted write without a result ensures a retry after shutdown fails closed.
    const inspection = await writeStore.inspect('dsp_stop_hung_write');
    expect(inspection.uncertain).toHaveLength(1);
    expect(inspection.uncertain[0]?.callId).toBe('hw_1');
  });

  it('resets the repeat-guard streak when a steering message arrives and supports one-at-a-time draining', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const queue = new LoopMessageQueue();
    let count = 0;
    const lookupTool: LoopTool = {
      name: 'lookup',
      description: 'Lookup',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => {
        count += 1;
        if (count === 2) {
          queue.steer({ id: 'steer_a', content: 'Try once more now.' });
          queue.steer({ id: 'steer_b', content: 'And confirm after.' });
        }
        return { content: `try ${count}` };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c1', name: 'lookup', input: { k: 1 } }]),
      fakeToolCallReply([{ id: 'c2', name: 'lookup', input: { k: 1 } }]),
      // Steer reset the streak, so c3 (3rd identical call overall, 1st after steer_a) runs cleanly!
      fakeToolCallReply([{ id: 'c3', name: 'lookup', input: { k: 1 } }]),
      fakeTextReply('Done with both steers.'),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_steer_reset',
      model: 'claude-sonnet-5-5',
      tools: [lookupTool],
      queue,
      queueMode: 'one-at-a-time',
      repeatGuard: { warnAt: 2, stopAt: 3 },
      prompt: 'Check k=1',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(count).toBe(3);
    // One-at-a-time mode drained steer_a before call 3, then steer_b before call 4.
    expect(events.filter((e) => e.type === 'steered').map((e) => e.id)).toEqual(['steer_a', 'steer_b']);
    expect(
      transport.requests[2]?.request.messages.filter((m) => m.role === 'user').map((m) => m.content),
    ).toEqual(['Check k=1', 'Try once more now.']);
    expect(
      transport.requests[3]?.request.messages.filter((m) => m.role === 'user').map((m) => m.content),
    ).toEqual(['Check k=1', 'Try once more now.', 'And confirm after.']);
  });

  it('handles missing or forgotten resumeSessionId according to freshIfSessionGone', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const original = await sessionStore.create();
    await sessionStore.forget(original.id);

    const transport1 = new FakeModelTransport([fakeTextReply('never')]);
    const failMissing = await runDiggerLoop({
      transport: transport1,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_missing_fail',
      resumeSessionId: original.id,
      freshIfSessionGone: false,
      model: 'claude-sonnet-5-5',
      prompt: 'Hi',
      emit: () => {},
    });
    expect(failMissing.status).toBe('error');
    expect(failMissing.error).toMatchObject({ code: 'session_not_found', retryable: true });
    expect(transport1.requests).toHaveLength(0);

    const transport2 = new FakeModelTransport([fakeTextReply('Fresh start!')]);
    const freshStart = await runDiggerLoop({
      transport: transport2,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_missing_fresh',
      resumeSessionId: original.id,
      freshIfSessionGone: true,
      model: 'claude-sonnet-5-5',
      prompt: 'Hi',
      emit: () => {},
    });
    expect(freshStart.status).toBe('done');
    expect(freshStart.sessionId).not.toBe(original.id);
    expect(isDiggerSessionId(freshStart.sessionId)).toBe(true);
  });
});
