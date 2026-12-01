import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type LoopTool, type LoopTurnEvent, type LoopTurnUsage, runDiggerLoop } from '../loop/index.js';
import {
  FakeModelTransport,
  fakeTextReply,
  fakeToolCallReply,
  type ModelToolResultMessage,
  type ModelTransport,
} from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { writeLabelForTool } from '../tool-adapter.js';
import { UNCERTAIN_WRITE_ERROR_CODE, WriteRecordStore } from '../writes/index.js';
import { createTurnAsker } from './asks';
import { createCommandTool } from './commands';
import {
  adaptDiggerToolToLoopTool,
  createDelegateDiggerTool,
  createDelegateTool,
  DELEGATE_TASK_TOOL,
  type DelegateTaskEntry,
} from './delegate';
import { makeToolResult } from './output';
import { compileToolPolicy } from './policy';
import { createTurnRegistry } from './registry';
import type { DiggerTool, ToolAsk, ToolContext, ToolPolicyInput } from './types';
import { MemoryWriteRecorder } from './writes';

async function makeStores(): Promise<{
  profileDir: string;
  sessionStore: SessionStore;
  writeStore: WriteRecordStore;
}> {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-delegate-'));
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

function parseResults(content: string | readonly unknown[]): DelegateTaskEntry[] {
  const parsed = JSON.parse(String(content)) as { results: DelegateTaskEntry[] };
  return parsed.results;
}

describe('delegate_task', () => {
  it('restricts child tools to a subset of parent tools, strips blocked tools, and enforces parent policy and sandbox', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    const hermesHome = join(profileDir, 'hermes-home');
    const cwd = join(profileDir, 'work');

    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      readOnly: true,
      category: 'read',
      run: (input) => ({ content: `contents of ${String(input.path)}` }),
    };
    const writeTool: LoopTool = {
      name: 'write_file',
      description: 'Write a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      readOnly: false,
      category: 'edit',
      run: () => ({ content: 'written' }),
    };
    const memoryTool: LoopTool = {
      name: 'memory',
      description: 'Edit memory',
      inputSchema: { type: 'object' },
      readOnly: false,
      run: () => ({ content: 'memory updated' }),
    };
    const blockedTool: LoopTool = {
      name: 'browser_exec',
      description: 'Blocked tool',
      inputSchema: { type: 'object' },
      readOnly: false,
      run: () => ({ content: 'should never run' }),
    };

    const policy: ToolPolicyInput = {
      rules: [
        { tools: ['browser_exec'], action: 'block', message: 'browser_exec blocked' },
        {
          tools: ['read_file'],
          paths: ['$HERMES_HOME'],
          action: 'block',
          message: 'Profile folder is blocked.',
        },
        { tools: ['read_file', 'write_file', 'memory', 'delegate_task'], action: 'allow' },
        { tools: ['*'], action: 'block' },
      ],
      default: 'block',
    };

    // Child 1 tries to read inside $HERMES_HOME (must be blocked by path rule) and read a normal path (allowed).
    const transport = new FakeModelTransport([
      // Parent call 1: delegates with no explicit narrowing list.
      fakeToolCallReply([
        {
          id: 'p_1',
          name: DELEGATE_TASK_TOOL,
          input: { goal: 'Check config files', context: 'Read settings.json' },
        },
      ]),
      // Child call 1: tries blocked path inside $HERMES_HOME + allowed path.
      fakeToolCallReply([
        { id: 'c_1', name: 'read_file', input: { path: join(hermesHome, 'auth.json') } },
        { id: 'c_2', name: 'read_file', input: { path: join(cwd, 'settings.json') } },
      ]),
      // Child call 2: returns summary.
      fakeTextReply('Settings look healthy.'),
      // Parent call 2: delegates with a narrowing list that tries to sneak in memory and unknown_admin.
      fakeToolCallReply([
        {
          id: 'p_2',
          name: DELEGATE_TASK_TOOL,
          input: {
            goal: 'Read only check',
            tools: ['read_file', 'memory', 'browser_exec', 'unknown_admin', 'delegate_task'],
          },
        },
      ]),
      // Child 2 call 1: returns summary.
      fakeTextReply('Narrowed child done.'),
      // Parent call 3: final answer.
      fakeTextReply('Both checks completed.'),
    ]);

    const parentTools: LoopTool[] = [readTool, writeTool, memoryTool, blockedTool];
    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools,
      policy,
      cwd,
      hermesHome,
      sandbox: 'read-only',
    });
    parentTools.push(delegateTool);

    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_restrict',
      model: 'claude-sonnet-5-5',
      tools: parentTools,
      prompt: 'Run checks',
      emit: () => {},
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Both checks completed.');

    // Child 1 request (index 1): read-only sandbox excluded write_file, policy excluded browser_exec,
    // blocked list excluded memory, and depth=1 excluded delegate_task.
    expect(transport.requests[1]?.request.tools?.map((t) => t.name)).toEqual(['read_file']);
    expect(transport.requests[1]?.request.cache?.ttl).toBe('5m');

    // Child 1 call 2 (index 2): $HERMES_HOME read was denied by parent path rule, cwd read succeeded.
    const childToolResults = (transport.requests[2]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(childToolResults[0]).toMatchObject({ toolCallId: 'c_1', isError: true });
    expect(String(childToolResults[0]?.content)).toContain('Profile folder is blocked');
    expect(childToolResults[1]).toMatchObject({ toolCallId: 'c_2' });
    expect(childToolResults[1]?.isError).toBeUndefined();

    // Child 2 request (index 4): narrowing list never widened to memory, browser_exec, unknown_admin, or delegate_task.
    expect(transport.requests[4]?.request.tools?.map((t) => t.name)).toEqual(['read_file']);
  });

  it('forwards keyed asks from a child through the parent ask handler', async () => {
    const { profileDir, writeStore } = await makeStores();
    const asksSeen: ToolAsk[] = [];
    let webRuns = 0;

    const webTool: LoopTool = {
      name: 'web_search',
      description: 'Search the web',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      readOnly: true,
      asks: true,
      category: 'web',
      run: (input) => {
        webRuns += 1;
        return { content: `results for ${String(input.query)}` };
      },
    };

    const policy: ToolPolicyInput = {
      rules: [
        { tools: ['web_search'], action: 'approve', key: 'web.browse' },
        { tools: ['delegate_task'], action: 'allow' },
        { tools: ['*'], action: 'block' },
      ],
      default: 'block',
    };

    const asker = createTurnAsker(async (ask) => {
      asksSeen.push(ask);
      if (ask.detail.includes('blocked-topic')) {
        return { allow: false, reason: 'user said no', message: 'The person declined this search.' };
      }
      return { allow: true, reason: 'allowed once' };
    });

    const transport = new FakeModelTransport([
      fakeToolCallReply([
        { id: 'w_1', name: 'web_search', input: { query: 'blocked-topic' } },
        { id: 'w_2', name: 'web_search', input: { query: 'allowed-topic' } },
      ]),
      fakeTextReply('Searched allowed-topic after blocked-topic was declined.'),
    ]);

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [webTool],
      policy,
      ask: asker.ask,
      cwd: profileDir,
    });

    const res = await delegateTool.run(
      { goal: 'Look up topics' },
      {
        callId: 'p_ask',
        signal: new AbortController().signal,
        dispatchId: 'dsp_asks',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );

    expect(res.isError).toBe(false);
    expect(webRuns).toBe(1);
    expect(asksSeen.map((a) => ({ keyId: a.keyId, tool: a.tool, detail: a.detail }))).toEqual([
      { keyId: 'web.browse', tool: 'web_search', detail: 'blocked-topic' },
      { keyId: 'web.browse', tool: 'web_search', detail: 'allowed-topic' },
    ]);
    const toolMsgs = (transport.requests[1]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(toolMsgs[0]).toMatchObject({
      toolCallId: 'w_1',
      isError: true,
      content: 'The person declined this search.',
    });
    expect(toolMsgs[1]).toMatchObject({
      toolCallId: 'w_2',
      content: 'results for allowed-topic',
    });
  });

  it('enforces the depth limit by omitting delegate_task at leaf depth and rejecting direct depth-limit calls', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => ({ content: 'ok' }),
    };
    const policy: ToolPolicyInput = {
      rules: [{ tools: ['read_file', 'delegate_task'], action: 'allow' }],
      default: 'block',
    };

    // 1. Default maxDepth=1: child tries to call delegate_task anyway -> rejected, never recurses.
    const transport1 = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c_try_nested', name: DELEGATE_TASK_TOOL, input: { goal: 'Nested' } }]),
      fakeTextReply('Handled directly without delegating.'),
    ]);
    const depth0Tool = createDelegateTool({
      transport: transport1,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [readTool],
      policy,
      cwd: profileDir,
    });
    const res1 = await depth0Tool.run(
      { goal: 'Top task' },
      {
        callId: 'p_d1',
        signal: new AbortController().signal,
        dispatchId: 'dsp_depth1',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );
    expect(res1.isError).toBe(false);
    // Child never saw delegate_task in its advertised tools.
    expect(transport1.requests[0]?.request.tools?.map((t) => t.name)).toEqual(['read_file']);
    const childMsgs = (transport1.requests[1]?.request.messages ?? []).filter(
      (m): m is ModelToolResultMessage => m.role === 'tool',
    );
    expect(childMsgs[0]).toMatchObject({ toolCallId: 'c_try_nested', isError: true });

    // 2. Direct call on an instance already at depth === maxDepth fails closed with 0 model calls.
    const unusedTransport = new FakeModelTransport([]);
    const leafDelegate = createDelegateTool({
      transport: unusedTransport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [readTool],
      policy,
      cwd: profileDir,
      depth: 1,
      maxDepth: 1,
    });
    const denied = await leafDelegate.run(
      { goal: 'Should fail' },
      {
        callId: 'p_denied',
        signal: new AbortController().signal,
        dispatchId: 'dsp_depth_denied',
        sessionId: 'digger:child',
        attempt: 1,
      },
    );
    expect(denied.isError).toBe(true);
    expect(denied.outcome?.error).toBe('denied');
    expect(String(denied.content)).toContain('depth limit');
    expect(unusedTransport.requests).toHaveLength(0);

    // 3. maxDepth=2: depth 0 -> depth 1 (gets delegate_task) -> depth 2 (no delegate_task); usage rolls all the way up.
    const nestedTransport = new FakeModelTransport([
      // Depth 0 (parent) call 1
      fakeToolCallReply([{ id: 'd0_1', name: DELEGATE_TASK_TOOL, input: { goal: 'Orchestrate' } }], {
        usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.01 },
      }),
      // Depth 1 (child) call 1
      fakeToolCallReply([{ id: 'd1_1', name: DELEGATE_TASK_TOOL, input: { goal: 'Leaf work' } }], {
        usage: { inputTokens: 200, outputTokens: 20, costUsd: 0.02 },
      }),
      // Depth 2 (grandchild) call 1
      fakeTextReply('Grandchild finished.', {
        usage: { inputTokens: 300, outputTokens: 30, costUsd: 0.03 },
      }),
      // Depth 1 (child) call 2
      fakeTextReply('Child summarized grandchild.', {
        usage: { inputTokens: 400, outputTokens: 40, costUsd: 0.04 },
      }),
      // Depth 0 (parent) call 2
      fakeTextReply('Parent complete.', {
        usage: { inputTokens: 500, outputTokens: 50, costUsd: 0.05 },
      }),
    ]);

    const depth2Delegate = createDelegateTool({
      transport: nestedTransport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [readTool],
      policy,
      cwd: profileDir,
      maxDepth: 2,
    });
    const parentResult = await runDiggerLoop({
      transport: nestedTransport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_depth2',
      model: 'claude-sonnet-5-5',
      tools: [readTool, depth2Delegate],
      prompt: 'Two-level task',
      emit: () => {},
    });

    expect(parentResult.status).toBe('done');
    // Depth 1 (request 1) received delegate_task; depth 2 (request 2) did NOT.
    expect(nestedTransport.requests[1]?.request.tools?.map((t) => t.name)).toEqual([
      'read_file',
      DELEGATE_TASK_TOOL,
    ]);
    expect(nestedTransport.requests[2]?.request.tools?.map((t) => t.name)).toEqual(['read_file']);
    // Usage summed across depth 0 + depth 1 + depth 2.
    expect(parentResult.usage).toEqual({
      inputTokens: 1500,
      outputTokens: 150,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      largestCallInputTokens: 500,
      costUsd: 0.15,
    });
  });

  it('gives each child its own model-call cap without failing the parent turn', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    let stepCalls = 0;
    const stepTool: LoopTool = {
      name: 'step',
      description: 'Step',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => {
        stepCalls += 1;
        return { content: `step ${stepCalls}` };
      },
    };
    const policy: ToolPolicyInput = {
      rules: [{ tools: ['step', 'delegate_task'], action: 'allow' }],
      default: 'block',
    };

    const transport = new FakeModelTransport([
      // Parent call 1
      fakeToolCallReply([{ id: 'p_1', name: DELEGATE_TASK_TOOL, input: { goal: 'Long task' } }], {
        usage: { inputTokens: 50, outputTokens: 10 },
      }),
      // Child call 1 -> calls step
      fakeToolCallReply([{ id: 'c_1', name: 'step', input: {} }], {
        usage: { inputTokens: 60, outputTokens: 12 },
      }),
      // Child call 2 -> tries another tool call, hits child's maxModelCalls=2
      fakeToolCallReply([{ id: 'c_2', name: 'step', input: {} }], {
        usage: { inputTokens: 70, outputTokens: 14 },
      }),
      // Parent call 2 -> receives child's cap result and replies cleanly
      fakeTextReply('The helper hit its step cap, here is what I know.', {
        usage: { inputTokens: 80, outputTokens: 16 },
      }),
    ]);

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [stepTool],
      policy,
      cwd: profileDir,
      maxModelCalls: 2,
    });

    const parentResult = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_child_cap',
      model: 'claude-sonnet-5-5',
      tools: [stepTool, delegateTool],
      maxModelCalls: 10,
      prompt: 'Delegate this',
      emit: () => {},
    });

    expect(parentResult.status).toBe('done');
    expect(stepCalls).toBe(1);
    const parentToolMsg = (transport.requests[3]?.request.messages ?? []).find(
      (m): m is ModelToolResultMessage => m.role === 'tool' && m.toolCallId === 'p_1',
    );
    const entries = parseResults(parentToolMsg?.content ?? '');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ task_index: 0, status: 'max_model_calls' });
    expect(entries[0]?.error).toContain('model-call limit');
    // Partial usage from the capped child was still rolled into parent usage.
    expect(parentResult.usage.inputTokens).toBe(50 + 60 + 70 + 80);
    expect(parentResult.usage.outputTokens).toBe(10 + 12 + 14 + 16);
  });

  it('propagates Stop to running child model calls and child tool calls immediately', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    const policy: ToolPolicyInput = {
      rules: [{ tools: ['slow_tool', 'delegate_task'], action: 'allow' }],
      default: 'block',
    };

    // Case A: Stop while child is waiting on a model call.
    const childModelStarted = deferred<void>();
    const neverModel = deferred<void>();
    const transportModel = new FakeModelTransport([
      fakeToolCallReply([{ id: 'p_stop_m', name: DELEGATE_TASK_TOOL, input: { goal: 'Slow model child' } }]),
      async () => {
        childModelStarted.resolve();
        return fakeTextReply('never', { waitFor: neverModel.promise });
      },
    ]);

    const acModel = new AbortController();
    const delegateModel = createDelegateTool({
      transport: transportModel,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [],
      policy,
      cwd: profileDir,
    });

    const pendingModel = runDiggerLoop({
      transport: transportModel,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_stop_child_model',
      model: 'claude-sonnet-5-5',
      tools: [delegateModel],
      prompt: 'Start child',
      signal: acModel.signal,
      emit: () => {},
    });

    await childModelStarted.promise;
    acModel.abort('user pressed Stop');
    const modelResult = await pendingModel;
    neverModel.resolve();

    expect(modelResult.status).toBe('cancelled');
    expect(transportModel.requests[1]?.aborted).toBe(true);

    // Case B: Stop while child is running a tool.
    const childToolStarted = deferred<void>();
    const childToolAborted = deferred<void>();
    const slowTool: LoopTool = {
      name: 'slow_tool',
      description: 'Slow tool',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          childToolStarted.resolve();
          ctx.signal.addEventListener(
            'abort',
            () => {
              childToolAborted.resolve();
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    };

    const transportTool = new FakeModelTransport([
      fakeToolCallReply([{ id: 'p_stop_t', name: DELEGATE_TASK_TOOL, input: { goal: 'Slow tool child' } }]),
      fakeToolCallReply([{ id: 'c_slow', name: 'slow_tool', input: {} }]),
    ]);
    const acTool = new AbortController();
    const delegateTool = createDelegateTool({
      transport: transportTool,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [slowTool],
      policy,
      cwd: profileDir,
    });

    const pendingTool = runDiggerLoop({
      transport: transportTool,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_stop_child_tool',
      model: 'claude-sonnet-5-5',
      tools: [slowTool, delegateTool],
      prompt: 'Start tool child',
      signal: acTool.signal,
      emit: () => {},
    });

    await childToolStarted.promise;
    acTool.abort('user pressed Stop');
    await childToolAborted.promise;
    const toolResult = await pendingTool;
    expect(toolResult.status).toBe('cancelled');
  });

  it('sums usage across parallel batch children into parent turn usage and final event', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    const seenChildUsages: LoopTurnUsage[] = [];
    const policy: ToolPolicyInput = {
      rules: [{ tools: ['delegate_task'], action: 'allow' }],
      default: 'block',
    };

    const transport = new FakeModelTransport([
      // Parent call 1: spawns 2 children in parallel.
      fakeToolCallReply(
        [
          {
            id: 'p_batch',
            name: DELEGATE_TASK_TOOL,
            input: {
              tasks: [
                { goal: 'Check service A', context: 'Service A lives on port 8080' },
                { goal: 'Check service B', context: 'Service B lives on port 8081' },
              ],
            },
          },
        ],
        {
          usage: {
            uncachedInputTokens: 100,
            cacheReadTokens: 200,
            cacheWriteTokens: 50,
            outputTokens: 30,
            costUsd: 0.01,
          },
        },
      ),
      // Child 0 call
      fakeTextReply('Service A is up.', {
        usage: {
          uncachedInputTokens: 40,
          cacheReadTokens: 60,
          cacheWriteTokens: 20,
          outputTokens: 15,
          costUsd: 0.005,
        },
      }),
      // Child 1 call
      fakeTextReply('Service B is up.', {
        usage: {
          uncachedInputTokens: 50,
          cacheReadTokens: 70,
          cacheWriteTokens: 30,
          outputTokens: 25,
          costUsd: 0.007,
        },
      }),
      // Parent call 2: synthesizes results.
      fakeTextReply('Both services are healthy.', {
        usage: {
          uncachedInputTokens: 120,
          cacheReadTokens: 300,
          cacheWriteTokens: 0,
          outputTokens: 40,
          costUsd: 0.015,
        },
      }),
    ]);

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [],
      policy,
      cwd: profileDir,
      onUsage: (u) => seenChildUsages.push(u),
    });

    const parentEvents: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_usage_sum',
      model: 'claude-sonnet-5-5',
      tools: [delegateTool],
      prompt: 'Check both services',
      emit: (ev) => {
        parentEvents.push(ev);
      },
    });

    expect(result.status).toBe('done');
    expect(seenChildUsages).toHaveLength(2);
    // Parent call 1: 350 in, 30 out, 200 cr, 50 cw, $0.01
    // Child 0:       120 in, 15 out,  60 cr, 20 cw, $0.005
    // Child 1:       150 in, 25 out,  70 cr, 30 cw, $0.007
    // Parent call 2: 420 in, 40 out, 300 cr,  0 cw, $0.015
    const expectedUsage: LoopTurnUsage = {
      inputTokens: 350 + 120 + 150 + 420,
      outputTokens: 30 + 15 + 25 + 40,
      cacheReadTokens: 200 + 60 + 70 + 300,
      cacheWriteTokens: 50 + 20 + 30 + 0,
      largestCallInputTokens: 420,
      costUsd: 0.037,
    };
    expect(result.usage).toEqual(expectedUsage);
    const finalEvent = parentEvents.find((e) => e.type === 'final');
    expect(finalEvent).toEqual({
      type: 'final',
      text: 'Both services are healthy.',
      usage: expectedUsage,
    });
  });

  it('records child writes in the parent dispatch write record and blocks retry on uncertain child writes', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    const policy: ToolPolicyInput = {
      rules: [{ tools: ['read_file', 'write_file', 'delegate_task'], action: 'allow' }],
      default: 'block',
    };

    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => ({ content: 'data' }),
    };
    const writeTool: LoopTool = {
      name: 'write_file',
      description: 'Write file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      readOnly: false,
      category: 'edit',
      writeLabel: 'saving a file',
      run: (input) => ({ content: `saved ${String(input.path)}` }),
    };

    // 1. Completed child write is logged in the parent dispatch's write record; child session is ephemeral.
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'tc_1', name: DELEGATE_TASK_TOOL, input: { goal: 'Write report' } }]),
      // Child intentionally reuses id `tc_1` to prove child callIds never collide with parent callIds.
      fakeToolCallReply([
        { id: 'tc_read', name: 'read_file', input: {} },
        { id: 'tc_1', name: 'write_file', input: { path: 'report.txt' } },
      ]),
      fakeTextReply('Wrote report.txt.'),
      fakeTextReply('Report is ready.'),
    ]);

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [readTool, writeTool],
      policy,
      cwd: profileDir,
    });

    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_child_writes',
      attempt: 1,
      model: 'claude-sonnet-5-5',
      tools: [readTool, writeTool, delegateTool],
      prompt: 'Create report',
      emit: () => {},
    });

    expect(result.status).toBe('done');
    const inspection = await writeStore.inspect('dsp_child_writes');
    expect(inspection.uncertain).toHaveLength(0);
    expect(inspection.completed).toHaveLength(1);
    expect(inspection.completed[0]).toMatchObject({
      tool: 'write_file',
      label: 'saving a file',
      attempt: 1,
      ok: true,
      content: 'saved report.txt',
    });
    expect(inspection.completed[0]?.callId).toContain('delegate:tc_1:0:');
    // Only the parent session was persisted on disk; child session stayed ephemeral.
    const storedSessions = await sessionStore.listIds();
    expect(storedSessions).toEqual([result.sessionId]);

    // 2. Abort/crash while child write is in flight leaves an uncertain write in the parent dispatch record,
    // causing attempt 2 of the parent dispatch to fail closed without calling the model.
    const writeStarted = deferred<void>();
    const hangingWriteTool: LoopTool = {
      name: 'write_file',
      description: 'Write file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      readOnly: false,
      category: 'edit',
      writeLabel: 'saving a file',
      run: () =>
        new Promise(() => {
          writeStarted.resolve();
        }),
    };
    const crashTransport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'p_w', name: DELEGATE_TASK_TOOL, input: { goal: 'Save file' } }]),
      fakeToolCallReply([{ id: 'c_w', name: 'write_file', input: { path: 'important.txt' } }]),
    ]);
    const ac = new AbortController();
    const crashDelegate = createDelegateTool({
      transport: crashTransport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [hangingWriteTool],
      policy,
      cwd: profileDir,
    });

    const pendingAttempt1 = runDiggerLoop({
      transport: crashTransport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_child_uncertain',
      attempt: 1,
      model: 'claude-sonnet-5-5',
      tools: [hangingWriteTool, crashDelegate],
      prompt: 'Save important file',
      signal: ac.signal,
      emit: () => {},
    });

    await writeStarted.promise;
    ac.abort('crash');
    const attempt1 = await pendingAttempt1;
    expect(attempt1.status).toBe('cancelled');

    const uncertainCheck = await writeStore.inspect('dsp_child_uncertain');
    expect(uncertainCheck.uncertain).toHaveLength(1);
    expect(uncertainCheck.uncertain[0]).toMatchObject({ tool: 'write_file', label: 'saving a file' });

    // Attempt 2 must refuse immediately without calling the model.
    const retryTransport = new FakeModelTransport([fakeTextReply('should never be called')]);
    const retryResult = await runDiggerLoop({
      transport: retryTransport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_child_uncertain',
      attempt: 2,
      resumeSessionId: attempt1.sessionId ?? undefined,
      model: 'claude-sonnet-5-5',
      tools: [hangingWriteTool],
      prompt: 'Save important file',
      emit: () => {},
    });
    expect(retryResult.status).toBe('uncertain_write');
    expect(retryResult.error?.code).toBe(UNCERTAIN_WRITE_ERROR_CODE);
    expect(retryResult.error?.retryable).toBe(false);
    expect(retryTransport.requests).toHaveLength(0);
  });

  it('returns only the child summary to the parent without leaking intermediate tool calls, outputs or thinking', async () => {
    const { profileDir, sessionStore, writeStore } = await makeStores();
    const policy: ToolPolicyInput = {
      rules: [{ tools: ['read_file', 'delegate_task'], action: 'allow' }],
      default: 'block',
    };

    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => ({ content: 'INTERMEDIATE_TOOL_BLOB_98765' }),
    };

    const transport = new FakeModelTransport([
      // Parent call 1
      fakeToolCallReply([{ id: 'p_sum', name: DELEGATE_TASK_TOOL, input: { goal: 'Summarize logs' } }]),
      // Child call 1: emits thinking + interim text + tool call
      fakeToolCallReply([{ id: 'c_read', name: 'read_file', input: { path: 'app.log' } }], {
        thinking: 'SECRET_CHILD_THOUGHT_XYZ',
        text: 'INTERMEDIATE_CHILD_TEXT_ABC',
      }),
      // Child call 2: final concise summary
      fakeTextReply('Found 2 timeout errors in app.log.', {
        thinking: 'SECOND_CHILD_THOUGHT',
      }),
      // Parent call 2
      fakeTextReply('There were 2 timeout errors in app.log.'),
    ]);

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [readTool],
      policy,
      cwd: profileDir,
    });

    const parentEvents: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_summary_only',
      model: 'claude-sonnet-5-5',
      tools: [readTool, delegateTool],
      prompt: 'Check the logs',
      emit: (ev) => {
        parentEvents.push(ev);
      },
    });

    expect(result.status).toBe('done');

    // Parent event stream never saw child thinking, child text deltas, or child read_file calls.
    expect(parentEvents.some((e) => e.type === 'thinking')).toBe(false);
    expect(parentEvents.filter((e) => e.type === 'tool_call').map((e) => e.name)).toEqual([
      DELEGATE_TASK_TOOL,
    ]);
    const parentText = parentEvents
      .filter((e) => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');
    expect(parentText).toBe('There were 2 timeout errors in app.log.');
    expect(parentText).not.toContain('INTERMEDIATE_CHILD_TEXT_ABC');

    // Tool result passed back to the parent model carries ONLY the final summary.
    const parentToolResult = (transport.requests[3]?.request.messages ?? []).find(
      (m): m is ModelToolResultMessage => m.role === 'tool' && m.toolCallId === 'p_sum',
    );
    const rawToolText = String(parentToolResult?.content ?? '');
    expect(rawToolText).not.toContain('INTERMEDIATE_TOOL_BLOB_98765');
    expect(rawToolText).not.toContain('INTERMEDIATE_CHILD_TEXT_ABC');
    expect(rawToolText).not.toContain('SECRET_CHILD_THOUGHT_XYZ');
    expect(rawToolText).not.toContain('SECOND_CHILD_THOUGHT');
    expect(parseResults(rawToolText)).toEqual([
      {
        task_index: 0,
        status: 'completed',
        summary: 'Found 2 timeout errors in app.log.',
      },
    ]);
  });

  it('works through ToolRegistry via createDelegateDiggerTool', async () => {
    const { profileDir, writeStore } = await makeStores();
    const inspectTool: DiggerTool = {
      name: 'Inspect',
      description: 'Inspect something',
      inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
      readOnly: true,
      parallelSafe: true,
      category: 'read',
      async run(input) {
        const target = String((input as Record<string, unknown>).target);
        return { ok: true, output: `inspected ${target}`, outcome: { output: `inspected ${target}` } };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c_1', name: 'Inspect', input: { target: 'nginx' } }]),
      fakeTextReply('nginx looks fine.'),
    ]);

    const policy = compileToolPolicy({
      rules: [{ tools: ['Inspect', 'delegate_task'], action: 'allow' }],
      default: 'block',
    });

    const usages: LoopTurnUsage[] = [];
    const delegateDigger = createDelegateDiggerTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [inspectTool],
      onUsage: (u) => usages.push(u),
    });
    const registry = createTurnRegistry({
      policy,
      builtins: [inspectTool],
      extra: [delegateDigger],
    });

    const ctx: ToolContext = {
      signal: new AbortController().signal,
      dispatchId: 'dsp_reg_delegate',
      attempt: 1,
      cwd: profileDir,
      sandbox: 'workspace-write',
      network: false,
      policy,
      ask: createTurnAsker().ask,
      recordWrite: new MemoryWriteRecorder(),
    };

    const res = await registry.execute(
      { id: 'call_reg', name: DELEGATE_TASK_TOOL, input: { goal: 'Check nginx' } },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(parseResults(res.output)).toEqual([
      { task_index: 0, status: 'completed', summary: 'nginx looks fine.' },
    ]);
    expect(usages).toHaveLength(1);
  });

  it('gives a child’s tools the safety settings the parent turn gives them', () => {
    const policy = compileToolPolicy({
      rules: [
        { tools: ['web_search'], action: 'approve', key: 'web.browse' },
        { tools: ['*'], action: 'allow' },
      ],
      default: 'block',
    });
    const baseCtx = {
      cwd: '/work',
      sandbox: 'workspace-write' as const,
      network: true,
      policy,
      ask: createTurnAsker().ask,
    };
    const tool = (overrides: Partial<DiggerTool> & Pick<DiggerTool, 'name'>): DiggerTool => ({
      description: 'test tool',
      inputSchema: { type: 'object' },
      readOnly: true,
      category: 'read',
      run: async () => makeToolResult({ ok: true, output: 'ok' }),
      ...overrides,
    });

    // A reading tool that isn't safe side by side (the browser's one page) runs on its own, as in the parent turn.
    const page = adaptDiggerToolToLoopTool(
      tool({ name: 'browser_snapshot', parallelSafe: false, category: 'web' }),
      baseCtx,
    );
    expect(page.asks).toBe(true);
    expect(adaptDiggerToolToLoopTool(tool({ name: 'Read', parallelSafe: true }), baseCtx).asks).toBe(false);
    // A tool the policy may ask about never runs beside another call either.
    const search = adaptDiggerToolToLoopTool(
      tool({ name: 'web_search', parallelSafe: true, category: 'web' }),
      baseCtx,
    );
    expect(search.asks).toBe(true);

    // Stop waits for a command's clean-up, a write keeps its plain label, and events keep the tool's bare name.
    const bash = adaptDiggerToolToLoopTool(
      tool({ name: 'Bash', readOnly: false, category: 'command', abortGraceMs: 4000 }),
      baseCtx,
    );
    expect(bash.abortGraceMs).toBe(4000);
    expect(bash.writeLabel).toBe(writeLabelForTool('Bash'));
    expect(bash.writeLabel).toBeTruthy();
    const post = adaptDiggerToolToLoopTool(
      tool({
        name: 'mcp__whombat__post_message',
        eventName: 'post_message',
        readOnly: false,
        category: 'mcp',
      }),
      baseCtx,
    );
    expect(post.eventName).toBe('post_message');
  });

  it('waits on Stop for a child’s commands to be cleaned up', async () => {
    const { writeStore, profileDir } = await makeStores();
    const bashGrace = createCommandTool().abortGraceMs ?? 0;
    expect(bashGrace).toBeGreaterThan(0);
    const loopDelegate = createDelegateTool({
      transport: new FakeModelTransport([]),
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [],
      policy: null,
      cwd: profileDir,
    });
    expect(loopDelegate.abortGraceMs ?? 0).toBeGreaterThan(bashGrace);
    const diggerDelegate = createDelegateDiggerTool({
      transport: new FakeModelTransport([]),
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [],
    });
    expect(diggerDelegate.abortGraceMs ?? 0).toBeGreaterThan(bashGrace);
  });

  // Children of one delegate run share the turn's one browser page, so one child's browser call must never run while
  // another's is still going, nor two of one child's in a single batch.
  it.each([
    ['one call each', 1],
    ['two calls each in one reply', 2],
  ])('runs the children’s browser calls one at a time (%s)', async (_label, callsPerChild) => {
    const { writeStore, profileDir } = await makeStores();
    const childScript = (tag: string) =>
      new FakeModelTransport([
        fakeToolCallReply(
          Array.from({ length: callsPerChild }, (_, i) => ({
            id: `${tag}_${i}`,
            name: 'browser_snapshot',
            input: { ref: `${tag}${i}` },
          })),
        ),
        fakeTextReply(`${tag} done`),
      ]);
    const routes: [string, FakeModelTransport][] = [
      ['Goal: Look at page A', childScript('a')],
      ['Goal: Look at page B', childScript('b')],
    ];
    const transport: ModelTransport = {
      name: 'routed',
      stream(request) {
        const text = JSON.stringify(request.messages);
        const route = routes.find(([marker]) => text.includes(marker));
        if (!route) throw new Error('no scripted child for this request');
        return route[1].stream(request);
      },
    };

    // Every call has passed its checks once this resolves; from there to the tool's own code is only promise steps,
    // so a call let through without waiting is inside the tool by the next turn of the event loop.
    const totalCalls = callsPerChild * 2;
    let checked = 0;
    const allChecked = deferred();
    const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
    let active = 0;
    let mostAtOnce = 0;
    let firstHeld = false;
    const ran: string[] = [];
    const page: LoopTool = {
      name: 'browser_snapshot',
      description: 'Read the page',
      inputSchema: { type: 'object' },
      readOnly: true,
      category: 'web',
      async run(_input, ctx) {
        active += 1;
        mostAtOnce = Math.max(mostAtOnce, active);
        ran.push(ctx.callId);
        if (!firstHeld) {
          firstHeld = true;
          await allChecked.promise;
          await nextTurn();
          await nextTurn();
        } else {
          await nextTurn();
        }
        active -= 1;
        return { content: 'page' };
      },
    };

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [page],
      policy: {
        rules: [{ tools: ['browser_snapshot', 'delegate_task'], action: 'allow' }],
        default: 'block',
      },
      cwd: profileDir,
      beforeToolCall: () => {
        checked += 1;
        if (checked === totalCalls) allChecked.resolve();
        return { allow: true };
      },
    });
    const res = await delegateTool.run(
      { tasks: [{ goal: 'Look at page A' }, { goal: 'Look at page B' }] },
      {
        callId: 'p_browser',
        signal: new AbortController().signal,
        dispatchId: 'dsp_browser',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );

    expect(parseResults(res.content).map((entry) => entry.status)).toEqual(['completed', 'completed']);
    expect(ran).toHaveLength(totalCalls);
    expect(mostAtOnce).toBe(1);
  });

  it('never runs a browser call that was still waiting its turn when Stop came', async () => {
    const { writeStore, profileDir } = await makeStores();
    const childScript = (tag: string) =>
      new FakeModelTransport([
        fakeToolCallReply([{ id: `${tag}_0`, name: 'browser_snapshot', input: { ref: tag } }]),
        fakeTextReply(`${tag} done`),
      ]);
    const routes: [string, FakeModelTransport][] = [
      ['Goal: Look at page A', childScript('a')],
      ['Goal: Look at page B', childScript('b')],
    ];
    const transport: ModelTransport = {
      name: 'routed',
      stream(request) {
        const text = JSON.stringify(request.messages);
        const route = routes.find(([marker]) => text.includes(marker));
        if (!route) throw new Error('no scripted child for this request');
        return route[1].stream(request);
      },
    };

    const stop = new AbortController();
    let checked = 0;
    const bothChecked = deferred();
    const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const ran: string[] = [];
    const page: LoopTool = {
      name: 'browser_snapshot',
      description: 'Read the page',
      inputSchema: { type: 'object' },
      readOnly: true,
      category: 'web',
      async run(_input, ctx) {
        ran.push(ctx.callId);
        if (ran.length === 1) {
          // The other child's call is waiting behind this one by now; Stop arrives while it waits.
          await bothChecked.promise;
          await nextTurn();
          stop.abort();
        }
        return { content: 'page' };
      },
    };

    const delegateTool = createDelegateTool({
      transport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [page],
      policy: {
        rules: [{ tools: ['browser_snapshot', 'delegate_task'], action: 'allow' }],
        default: 'block',
      },
      cwd: profileDir,
      beforeToolCall: () => {
        checked += 1;
        if (checked === 2) bothChecked.resolve();
        return { allow: true };
      },
    });
    const res = await delegateTool.run(
      { tasks: [{ goal: 'Look at page A' }, { goal: 'Look at page B' }] },
      {
        callId: 'p_stop',
        signal: stop.signal,
        dispatchId: 'dsp_stop',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );
    // Whatever was still queued would have run by now.
    await nextTurn();
    await nextTurn();

    expect(res.outcome?.error).toBe('cancelled');
    expect(ran).toHaveLength(1);
  });

  it('trims overlong summaries, fails closed on missing policy, and rejects invalid or oversized batches', async () => {
    const { profileDir, writeStore } = await makeStores();
    const readTool: LoopTool = {
      name: 'read_file',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => ({ content: 'secret' }),
    };

    // 1. Missing policy fails closed: child receives no tools.
    const failClosedTransport = new FakeModelTransport([fakeTextReply('No tools available.')]);
    const failClosedTool = createDelegateTool({
      transport: failClosedTransport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [readTool],
      policy: null,
      cwd: profileDir,
    });
    await failClosedTool.run(
      { goal: 'Try reading' },
      {
        callId: 'p_fc',
        signal: new AbortController().signal,
        dispatchId: 'dsp_fc',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );
    expect(failClosedTransport.requests[0]?.request.tools).toBeUndefined();

    // 2. Overlong summary is trimmed with summary_truncated=true.
    const longText = `${'Header line\n'.repeat(20)}${'Middle line\n'.repeat(40)}${'Footer line\n'.repeat(10)}`;
    const trimTransport = new FakeModelTransport([fakeTextReply(longText)]);
    const trimTool = createDelegateTool({
      transport: trimTransport,
      writeStore,
      model: 'claude-sonnet-5-5',
      parentTools: [],
      policy: { rules: [{ tools: ['delegate_task'], action: 'allow' }], default: 'block' },
      cwd: profileDir,
      maxSummaryChars: 200,
      maxConcurrentChildren: 2,
    });
    const trimRes = await trimTool.run(
      { goal: 'Produce long summary' },
      {
        callId: 'p_trim',
        signal: new AbortController().signal,
        dispatchId: 'dsp_trim',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );
    const entries = parseResults(trimRes.content);
    expect(entries[0]?.summary_truncated).toBe(true);
    expect(entries[0]?.summary).toContain('summary trimmed');
    expect((entries[0]?.summary ?? '').length).toBeLessThan(longText.length);

    // 3. Batch larger than maxConcurrentChildren is rejected without model calls.
    const overBatch = await trimTool.run(
      { tasks: [{ goal: 'Task 1' }, { goal: 'Task 2' }, { goal: 'Task 3' }] },
      {
        callId: 'p_over',
        signal: new AbortController().signal,
        dispatchId: 'dsp_over',
        sessionId: 'digger:parent',
        attempt: 1,
      },
    );
    expect(overBatch.isError).toBe(true);
    expect(String(overBatch.content)).toContain('at most 2');
  });
});
