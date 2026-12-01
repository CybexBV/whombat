import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTurnAsker } from './asks';
import { makeToolResult } from './output';
import { parseToolPolicy } from './policy';
import { createTurnRegistry } from './registry';
import type { DiggerTool, PermissionEvent, Sandbox, ToolAsk, ToolAskAnswer, ToolContext } from './types';
import { MemoryWriteRecorder } from './writes';

let root = '';
let work = '';

function fakeMcpTool(name: string, readOnly: boolean, runImpl?: DiggerTool['run']): DiggerTool {
  return {
    name: `mcp__whombat__${name}`,
    eventName: name,
    description: `Fake MCP tool ${name}`,
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    category: 'mcp',
    readOnly,
    parallelSafe: readOnly,
    run:
      runImpl ??
      (async (input) =>
        makeToolResult({ ok: true, output: JSON.stringify(input), structured: { status: 'ok' } })),
  };
}

function fakeWebSearchTool(): DiggerTool {
  return {
    name: 'web_search',
    description: 'Search the web.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    category: 'web',
    readOnly: true,
    parallelSafe: true,
    async run(input) {
      const q = (input as { query?: string }).query ?? '';
      return makeToolResult({ ok: true, output: `results for ${q}` });
    },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-registry-'));
  work = join(root, 'work');
  await mkdir(work, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('ToolRegistry model tool list', () => {
  it('builds plain JSON-serializable tool schemas filtered by policy and sandbox', () => {
    const policy = parseToolPolicy({
      rules: [
        { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'], action: 'allow' },
        { tools: ['Bash'], action: 'block', message: 'No shell.' },
        { tools: ['web_search'], action: 'approve', key: 'web.browse' },
        { tools: ['mcp__whombat__post_message'], action: 'allow' },
      ],
      default: 'block',
    });

    const rwRegistry = createTurnRegistry({
      policy,
      sandbox: 'workspace-write',
      extra: [fakeWebSearchTool()],
      mcp: [fakeMcpTool('post_message', false), fakeMcpTool('forbidden_mcp', false)],
    });

    const rwNames = rwRegistry.modelTools().map((t) => t.name);
    expect(rwNames).toEqual([
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      'web_search',
      'mcp__whombat__post_message',
    ]);
    // Unconditionally blocked tools and unnamed MCP tools are omitted.
    expect(rwNames).not.toContain('Bash');
    expect(rwNames).not.toContain('mcp__whombat__forbidden_mcp');

    // Every entry is plain data (name, description, inputSchema) with no functions.
    const serialized = JSON.parse(JSON.stringify(rwRegistry.modelTools()));
    expect(serialized).toEqual(rwRegistry.modelTools());
    for (const entry of rwRegistry.modelTools()) {
      expect(Object.keys(entry).sort()).toEqual(['description', 'inputSchema', 'name']);
    }

    // Read-only sandbox omits workspace-writing tools (Write, Edit) from modelTools.
    const roRegistry = createTurnRegistry({
      policy,
      sandbox: 'read-only',
      extra: [fakeWebSearchTool()],
      mcp: [fakeMcpTool('post_message', false)],
    });
    const roNames = roRegistry.modelTools().map((t) => t.name);
    expect(roNames).not.toContain('Write');
    expect(roNames).not.toContain('Edit');
    expect(roNames).toContain('Read');
    expect(roNames).toContain('mcp__whombat__post_message');
  });

  it('returns an empty tool list when the policy is missing or invalid (fail closed)', () => {
    const reg = createTurnRegistry({ policy: null, mcp: [fakeMcpTool('post_message', false)] });
    expect(reg.modelTools()).toEqual([]);
  });
});

describe('executeToolCall: policy, keyed asks, permission events, parallel safety and write hooks', () => {
  function makeTestContext(params: {
    policy: ToolContext['policy'];
    sandbox?: Sandbox;
    raiseAsk?: (ask: ToolAsk, signal: AbortSignal) => Promise<ToolAskAnswer>;
    recorder?: MemoryWriteRecorder;
    events?: PermissionEvent[];
  }): ToolContext {
    const asker = createTurnAsker(params.raiseAsk);
    return {
      signal: new AbortController().signal,
      dispatchId: 'dsp_reg_1',
      attempt: 2,
      cwd: work,
      sandbox: params.sandbox ?? 'workspace-write',
      network: true,
      policy: params.policy,
      ask: asker.ask,
      recordWrite: params.recorder ?? new MemoryWriteRecorder(),
      allowedRoots: [work],
      onEvent(ev) {
        params.events?.push(ev);
      },
    };
  }

  it('calls write hooks in strict before -> run -> after order for writes and skips them for reads and refusals', async () => {
    const order: string[] = [];
    const recorder = new MemoryWriteRecorder();
    const wrappedRecorder = {
      before: (rec: Parameters<MemoryWriteRecorder['before']>[0]) => {
        order.push(`before:${rec.tool}`);
        recorder.before(rec);
      },
      after: (rec: Parameters<MemoryWriteRecorder['after']>[0]) => {
        order.push(`after:${rec.tool}:${rec.ok}`);
        recorder.after(rec);
      },
    };

    const mcpWrite = fakeMcpTool('post_message', false, async () => {
      order.push('run:mcp__whombat__post_message');
      return makeToolResult({ ok: true, output: '{"status":"ok"}', structured: { status: 'ok' } });
    });
    const mcpRead = fakeMcpTool('read_thread', true, async () => {
      order.push('run:mcp__whombat__read_thread');
      return makeToolResult({ ok: true, output: 'messages' });
    });

    const policy = parseToolPolicy({
      rules: [
        { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'], action: 'allow' },
        { tools: ['mcp__whombat__*'], action: 'allow' },
      ],
      default: 'block',
    });
    const registry = createTurnRegistry({ policy, mcp: [mcpRead, mcpWrite] });
    const events: PermissionEvent[] = [];
    const ctx = makeTestContext({ policy, events });
    ctx.recordWrite = wrappedRecorder;

    // 1. Write file: before -> file write -> after.
    const writeRes = await registry.execute(
      { id: 'c1', name: 'Write', input: { file_path: 'hello.txt', content: 'hi\n' } },
      ctx,
    );
    expect(writeRes.ok).toBe(true);
    expect(await readFile(join(work, 'hello.txt'), 'utf8')).toBe('hi\n');

    // 2. Read file & read-only MCP: NO write hooks called.
    const readRes = await registry.execute(
      { id: 'c2', name: 'Read', input: { file_path: 'hello.txt' } },
      ctx,
    );
    expect(readRes.ok).toBe(true);
    const mcpReadRes = await registry.execute(
      { id: 'c3', name: 'mcp__whombat__read_thread', input: {} },
      ctx,
    );
    expect(mcpReadRes.ok).toBe(true);

    // 3. Write MCP: before -> run -> after.
    const mcpWriteRes = await registry.execute(
      { id: 'c4', name: 'mcp__whombat__post_message', input: { text: 'done' } },
      ctx,
    );
    expect(mcpWriteRes.ok).toBe(true);

    // 4. Blocked unknown tool: emits permission event (allowed: false) and NEVER invokes write hooks.
    const blockedRes = await registry.execute(
      { id: 'c5', name: 'Bash', input: { command: 'rm -rf /' } },
      ctx,
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.outcome.error).toBe('denied');
    expect(blockedRes.permission).toMatchObject({
      type: 'permission',
      tool: 'Bash',
      allowed: false,
      id: 'c5',
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'permission', tool: 'Bash', allowed: false, id: 'c5' });

    expect(order).toEqual([
      'before:Write',
      'after:Write:true',
      'run:mcp__whombat__read_thread',
      'before:mcp__whombat__post_message',
      'run:mcp__whombat__post_message',
      'after:mcp__whombat__post_message:true',
    ]);
    expect(recorder.uncertain('dsp_reg_1')).toEqual([]);
    expect(recorder.entries.filter((e) => e.phase === 'before').map((e) => e.dispatchId)).toEqual([
      'dsp_reg_1',
      'dsp_reg_1',
    ]);
  });

  it('fails closed if recordWrite.before throws, never running the tool', async () => {
    const ran = vi.fn(async () => makeToolResult({ ok: true, output: 'should not happen' }));
    const policy = parseToolPolicy({
      rules: [{ tools: 'mcp__whombat__*', action: 'allow' }],
      default: 'block',
    });
    const registry = createTurnRegistry({ policy, mcp: [fakeMcpTool('post_message', false, ran)] });
    const ctx = makeTestContext({ policy });
    ctx.recordWrite = {
      before() {
        throw new Error('disk full');
      },
      after() {},
    };

    const res = await registry.execute({ id: 'c1', name: 'mcp__whombat__post_message', input: {} }, ctx);
    expect(res.ok).toBe(false);
    expect(ran).not.toHaveBeenCalled();
  });

  it('records write completion even when a write tool throws, and skips write hooks on read-only refusal', async () => {
    const recorder = new MemoryWriteRecorder();
    const exploding = fakeMcpTool('post_message', false, async () => {
      throw new Error('unexpected crash');
    });
    const policy = parseToolPolicy({
      rules: [
        { tools: ['Write'], action: 'allow' },
        { tools: ['mcp__whombat__*'], action: 'allow' },
      ],
      default: 'block',
    });
    const registry = createTurnRegistry({ policy, mcp: [exploding] });

    // Read-only refusal for Write does not call recordWrite.before.
    const roCtx = makeTestContext({ policy, sandbox: 'read-only', recorder });
    const roRes = await registry.execute(
      { id: 'ro1', name: 'Write', input: { file_path: 'nope.txt', content: 'x' } },
      roCtx,
    );
    expect(roRes.ok).toBe(false);
    expect(roRes.outcome.error).toBe('denied');
    expect(recorder.entries).toEqual([]);

    // Throwing write tool records both before and after(ok: false), leaving no uncertain write.
    const rwCtx = makeTestContext({ policy, sandbox: 'workspace-write', recorder });
    const errRes = await registry.execute(
      { id: 'err1', name: 'mcp__whombat__post_message', input: { text: 'boom' } },
      rwCtx,
    );
    expect(errRes.ok).toBe(false);
    expect(errRes.outcome.error).toBe('error');
    expect(recorder.entries.map((e) => e.phase)).toEqual(['before', 'after']);
    expect(recorder.uncertain('dsp_reg_1')).toEqual([]);

    // Simulated crash between before and after is surfaced by MemoryWriteRecorder.uncertain().
    recorder.before({
      callId: 'crash1',
      dispatchId: 'dsp_reg_1',
      attempt: 2,
      tool: 'Write',
      category: 'edit',
      input: { file_path: 'partial.txt' },
      startedAt: new Date().toISOString(),
    });
    expect(recorder.uncertain('dsp_reg_1').map((r) => r.callId)).toEqual(['crash1']);
  });

  it('runs keyed asks through ctx.ask, emits permission events, and honours remembered answers', async () => {
    const policy = parseToolPolicy({
      rules: [{ tools: ['web_search'], action: 'approve', key: 'web.browse' }],
      default: 'block',
    });
    const registry = createTurnRegistry({ policy, extra: [fakeWebSearchTool()] });
    const events: PermissionEvent[] = [];

    // First test: declined ask blocks tool and returns the person's message.
    const declinedCtx = makeTestContext({
      policy,
      events,
      raiseAsk: async () => ({
        allow: false,
        reason: 'person said no',
        message: 'Mara said no; it did not happen.',
      }),
    });
    const denied = await registry.execute(
      { id: 'a1', name: 'web_search', input: { query: 'whombat' } },
      declinedCtx,
    );
    expect(denied.ok).toBe(false);
    expect(denied.outcome.error).toBe('denied');
    expect(denied.output).toContain('Mara said no');
    expect(events[0]).toMatchObject({
      type: 'permission',
      tool: 'web_search',
      allowed: false,
      target: 'whombat',
      id: 'a1',
    });

    // Second test: remembered yes runs both calls while asking only once.
    const raise = vi.fn(async () => ({
      allow: true,
      reason: 'allowed for this turn',
      remember: true,
    }));
    const allowedEvents: PermissionEvent[] = [];
    const allowedCtx = makeTestContext({ policy, events: allowedEvents, raiseAsk: raise });

    const r1 = await registry.execute(
      { id: 'a2', name: 'web_search', input: { query: 'first' } },
      allowedCtx,
    );
    const r2 = await registry.execute(
      { id: 'a3', name: 'web_search', input: { query: 'second' } },
      allowedCtx,
    );
    expect(r1.ok).toBe(true);
    expect(r1.output).toContain('results for first');
    expect(r2.ok).toBe(true);
    expect(r2.output).toContain('results for second');
    expect(raise).toHaveBeenCalledTimes(1);
    expect(allowedEvents.every((e) => e.allowed)).toBe(true);
  });

  it('points a call by a Hermes tool name to the tool to use, without a refusal or permission event', async () => {
    const policy = parseToolPolicy({
      rules: [{ tools: ['Read', 'Bash', 'patch'], action: 'allow' }],
      default: 'block',
    });
    const evaluate = vi.spyOn(policy, 'evaluate');
    const patchTool: DiggerTool = {
      name: 'patch',
      description: 'A real tool that happens to carry a Hermes name.',
      inputSchema: { type: 'object', properties: {} },
      category: 'read',
      readOnly: true,
      run: async () => makeToolResult({ ok: true, output: 'patched' }),
    };
    const registry = createTurnRegistry({ policy, extra: [patchTool] });
    const events: PermissionEvent[] = [];
    const ctx = makeTestContext({ policy, events });

    for (const [name, use] of [
      ['terminal', 'Bash'],
      ['read_file', 'Read'],
      ['search_files', 'Grep'],
      ['web_extract', 'curl'],
    ] as const) {
      const res = await registry.execute({ id: `h_${name}`, name, input: { command: 'ls' } }, ctx);
      expect(res.ok).toBe(false);
      expect(res.outcome.error).toBe('error');
      expect(res.output).toContain(use);
      expect(res.output).not.toContain('policy');
      expect(res.permission).toBeUndefined();
    }
    expect(events).toEqual([]);
    expect(evaluate).not.toHaveBeenCalled();

    // A registered tool keeps its own name, and any other unknown name is still refused by the policy.
    expect((await registry.execute({ id: 'h_patch', name: 'patch', input: {} }, ctx)).output).toBe('patched');
    const unknown = await registry.execute({ id: 'h_x', name: 'made_up_tool', input: {} }, ctx);
    expect(unknown.outcome.error).toBe('denied');
    expect(events.map((e) => e.tool)).toEqual(['made_up_tool']);
  });

  it('only allows read-only allowlisted tools with an allow policy decision to run in parallel', async () => {
    const policy = parseToolPolicy({
      rules: [
        { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'], action: 'allow' },
        { tools: ['web_search'], action: 'approve', key: 'web.browse' },
        { tools: ['mcp__whombat__*'], action: 'allow' },
      ],
      default: 'block',
    });
    const registry = createTurnRegistry({
      policy,
      extra: [fakeWebSearchTool()],
      mcp: [fakeMcpTool('read_thread', true), fakeMcpTool('post_message', false)],
    });
    const ctx = { cwd: work, policy };

    expect(await registry.canRunCallInParallel({ name: 'Read', input: { file_path: 'a.txt' } }, ctx)).toBe(
      true,
    );
    expect(await registry.canRunCallInParallel({ name: 'Glob', input: {} }, ctx)).toBe(true);
    expect(await registry.canRunCallInParallel({ name: 'Grep', input: { pattern: 'x' } }, ctx)).toBe(true);
    expect(await registry.canRunCallInParallel({ name: 'mcp__whombat__read_thread', input: {} }, ctx)).toBe(
      true,
    );

    // Writes, commands, write MCP tools and approval-gated tools MUST run sequentially.
    expect(await registry.canRunCallInParallel({ name: 'Write', input: {} }, ctx)).toBe(false);
    expect(await registry.canRunCallInParallel({ name: 'Edit', input: {} }, ctx)).toBe(false);
    expect(await registry.canRunCallInParallel({ name: 'Bash', input: {} }, ctx)).toBe(false);
    expect(await registry.canRunCallInParallel({ name: 'mcp__whombat__post_message', input: {} }, ctx)).toBe(
      false,
    );
    expect(await registry.canRunCallInParallel({ name: 'web_search', input: { query: 'x' } }, ctx)).toBe(
      false,
    );
  });
});
