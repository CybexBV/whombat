/**
 * The repeat guard stops a stuck loop without stopping real work: a call that changes something is caught on its
 * arguments alone, a call that only reads is caught only when its result stays the same, a check made again later
 * is fine, and a round of calls sent in one reply is blocked as a whole.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FakeModelTransport,
  fakeTextReply,
  fakeToolCallReply,
  type ModelMessage,
  type ModelToolCall,
} from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { WriteRecordStore } from '../writes/index.js';
import {
  checkToolRepeat,
  createRepeatGuardState,
  DEFAULT_REPEAT_SPACING_MS,
  formatRepeatBlockedToolResult,
  type LoopTool,
  type LoopTurnEvent,
  observeToolResult,
  type RepeatGuardState,
  type ResolvedRepeatGuardConfig,
  type RunDiggerLoopOptions,
  resolveRepeatGuardConfig,
  runDiggerLoop,
  wrapUpNote,
} from './index.js';

function tool(name: string, readOnly: boolean, result: () => string = () => 'ok') {
  const runs: Record<string, unknown>[] = [];
  const loopTool: LoopTool = {
    name,
    description: name,
    inputSchema: { type: 'object' },
    readOnly,
    run: (input) => {
      runs.push(input);
      return { content: result() };
    },
  };
  return { tool: loopTool, runs };
}

/** Checks a call the way the loop does, runs it when it isn't blocked and records its result. */
function step(
  state: RepeatGuardState,
  config: ResolvedRepeatGuardConfig,
  loopTool: LoopTool | undefined,
  call: ModelToolCall,
  result: string,
  at: number,
): 'blocked' | 'ran' {
  if (checkToolRepeat(state, call, loopTool, config, at)) return 'blocked';
  observeToolResult(state, call, loopTool, result, config, at);
  return 'ran';
}

async function run(transport: FakeModelTransport, extra: Partial<RunDiggerLoopOptions>) {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-repeat-'));
  const events: LoopTurnEvent[] = [];
  const result = await runDiggerLoop({
    transport,
    sessionStore: new SessionStore(profileDir),
    writeStore: new WriteRecordStore(profileDir),
    dispatchId: `dsp_${Math.random().toString(36).slice(2)}`,
    model: 'claude-sonnet-5-5',
    prompt: 'Do the job',
    emit: (ev) => {
      events.push(ev);
    },
    ...extra,
  });
  return { result, events };
}

function toolResults(transport: FakeModelTransport, request: number): ModelMessage[] {
  return (transport.requests[request]?.request.messages ?? []).filter((m) => m.role === 'tool');
}

describe('calls that change something', () => {
  it('are caught on their arguments alone, even when each result differs', async () => {
    let id = 0;
    const send = tool('send_message', false, () => `sent message ${++id}`);
    const transport = new FakeModelTransport([
      ...Array.from({ length: 5 }, (_, i) =>
        fakeToolCallReply([{ id: `s${i + 1}`, name: 'send_message', input: { to: 'team', text: 'Hi' } }]),
      ),
      fakeTextReply('Sent.'),
    ]);
    const { result } = await run(transport, { tools: [send.tool], now: () => 1_000 });

    expect(result.status).toBe('done');
    // Sends 1–4 ran; the fifth identical send was blocked before it ran.
    expect(send.runs).toHaveLength(4);
    expect(String(toolResults(transport, 3).at(-1)?.content)).toContain('3 times in a row');
    expect(toolResults(transport, 5).at(-1)).toMatchObject({ toolCallId: 's5', isError: true });
  });

  it('counts a shell command that changes something on its arguments, and one that only reads on its result', () => {
    const config = resolveRepeatGuardConfig();
    const bash: LoopTool = {
      name: 'Bash',
      description: 'Bash',
      inputSchema: {},
      run: () => ({ content: '' }),
    };
    const post = { id: 'p', name: 'Bash', input: { command: 'curl -X POST https://example.com/hook' } };
    const posting = createRepeatGuardState();
    const postOutcomes = Array.from({ length: 5 }, (_, i) =>
      step(posting, config, bash, post, `request id ${i}`, i * 1000),
    );
    expect(postOutcomes).toEqual(['ran', 'ran', 'ran', 'ran', 'blocked']);

    const status = { id: 'g', name: 'Bash', input: { command: 'ls -la build' } };
    const reading = createRepeatGuardState();
    const readOutcomes = Array.from({ length: 6 }, (_, i) =>
      step(reading, config, bash, status, `${i} files changed`, i * 1000),
    );
    expect(readOutcomes).toEqual(['ran', 'ran', 'ran', 'ran', 'ran', 'ran']);
  });
});

describe('calls that only read', () => {
  it('are caught only when the result stays the same', () => {
    const config = resolveRepeatGuardConfig();
    const status = tool('job_status', true).tool;
    const call = { id: 'j', name: 'job_status', input: { job: 7 } };

    const changing = createRepeatGuardState();
    const changingOutcomes = Array.from({ length: 6 }, (_, i) =>
      step(changing, config, status, call, `step ${i}`, i * 1000),
    );
    expect(changingOutcomes.every((o) => o === 'ran')).toBe(true);

    const same = createRepeatGuardState();
    const sameOutcomes = Array.from({ length: 5 }, (_, i) =>
      step(same, config, status, call, 'pending', i * 1000),
    );
    expect(sameOutcomes).toEqual(['ran', 'ran', 'ran', 'ran', 'blocked']);
  });
});

describe('checking again later', () => {
  it('does not count identical calls spaced at least the spacing apart', () => {
    const config = resolveRepeatGuardConfig();
    expect(config.spacingMs).toBe(DEFAULT_REPEAT_SPACING_MS);
    const status = tool('job_status', true).tool;
    const call = { id: 'j', name: 'job_status', input: { job: 7 } };
    const state = createRepeatGuardState();
    const outcomes = Array.from({ length: 8 }, (_, i) =>
      step(state, config, status, call, 'pending', i * DEFAULT_REPEAT_SPACING_MS),
    );
    expect(outcomes.every((o) => o === 'ran')).toBe(true);
  });

  it('lets the blocked call through once enough time has passed, and the spacing can be set', () => {
    const config = resolveRepeatGuardConfig({ spacingMs: 10_000 });
    const send = tool('send_message', false).tool;
    const call = { id: 's', name: 'send_message', input: { text: 'Hi' } };
    const state = createRepeatGuardState();
    for (let i = 0; i < 4; i += 1) expect(step(state, config, send, call, 'sent', i * 1000)).toBe('ran');
    expect(checkToolRepeat(state, call, send, config, 4_000)).toMatchObject({ kind: 'block', count: 5 });
    // Ten seconds after the last send, the same send counts as a new one.
    expect(checkToolRepeat(state, call, send, config, 13_000)).toBeUndefined();
  });

  it('counts from the end of a slow call that changes something, and from the start of one that only reads', async () => {
    let clock = 0;
    const deploy = tool('deploy', false, () => {
      clock += 40_000;
      return 'deployed';
    });
    const deploys = new FakeModelTransport([
      ...Array.from({ length: 5 }, (_, i) =>
        fakeToolCallReply([{ id: `d${i + 1}`, name: 'deploy', input: { app: 'web' } }]),
      ),
      fakeTextReply('Deployed.'),
    ]);
    const first = await run(deploys, { tools: [deploy.tool], now: () => clock });
    expect(first.result.status).toBe('done');
    // Each deploy took 40 s and the next started at once: the fifth is a repeat and was blocked.
    expect(deploy.runs).toHaveLength(4);
    expect(toolResults(deploys, 5).at(-1)).toMatchObject({ toolCallId: 'd5', isError: true });

    // A check that waits 40 s inside itself before it reads is a check made again later.
    const watch = tool('watch_ci', true, () => {
      clock += 40_000;
      return 'still running';
    });
    const watches = new FakeModelTransport([
      ...Array.from({ length: 6 }, (_, i) =>
        fakeToolCallReply([{ id: `w${i + 1}`, name: 'watch_ci', input: {} }]),
      ),
      fakeTextReply('CI is still running.'),
    ]);
    const second = await run(watches, { tools: [watch.tool], now: () => clock });
    expect(second.result.status).toBe('done');
    expect(watch.runs).toHaveLength(6);
  });

  it('runs a wait-then-check round through the loop without blocking it', async () => {
    let clock = 0;
    const wait = tool('wait_a_while', true, () => {
      clock += 31_000;
      return 'waited';
    });
    const status = tool('job_status', true, () => 'pending');
    const transport = new FakeModelTransport([
      ...Array.from({ length: 6 }, (_, i) => [
        fakeToolCallReply([{ id: `w${i}`, name: 'wait_a_while', input: {} }]),
        fakeToolCallReply([{ id: `c${i}`, name: 'job_status', input: {} }]),
      ]).flat(),
      fakeTextReply('Still pending after a few minutes.'),
    ]);
    const { result } = await run(transport, { tools: [wait.tool, status.tool], now: () => clock });

    expect(result.status).toBe('done');
    expect(status.runs).toHaveLength(6);
    expect(wait.runs).toHaveLength(6);
  });
});

describe('a round of calls sent in one reply', () => {
  it('blocks every call of the round, and wraps the turn up after three blocked replies, not three blocked calls', async () => {
    const reads = ['read_a', 'read_b', 'read_c'].map((name) => tool(name, true, () => `same ${name}`));
    const round = (n: number) =>
      fakeToolCallReply(reads.map(({ tool: t }) => ({ id: `${t.name}#${n}`, name: t.name, input: {} })));
    const transport = new FakeModelTransport([
      ...Array.from({ length: 7 }, (_, i) => round(i + 1)),
      fakeTextReply('Nothing changed in any file.'),
    ]);
    const { result, events } = await run(transport, { tools: reads.map((r) => r.tool), now: () => 0 });

    expect(result.status).toBe('done');
    expect(result.finalText).toContain('Nothing changed');
    // Four rounds ran; rounds 5, 6 and 7 were blocked as a whole, and the third blocked reply wrapped the turn up.
    for (const { runs } of reads) expect(runs).toHaveLength(4);
    const blockedRounds = new Set(
      events.flatMap((e) =>
        e.type === 'tool_result' && e.outcome?.error === 'denied' ? [e.id?.split('#')[1]] : [],
      ),
    );
    expect([...blockedRounds]).toEqual(['5', '6', '7']);
    expect(transport.requests).toHaveLength(8);
    expect(transport.requests[6]?.request.messages.at(-1)?.content).not.toBe(wrapUpNote('stuck'));
    expect(transport.requests[7]?.request.messages.at(-1)?.content).toBe(wrapUpNote('stuck'));
  });

  it('blocks the round in one reply for calls that run one after another too', () => {
    const config = resolveRepeatGuardConfig();
    const post = tool('post', false).tool;
    const note = tool('note', false).tool;
    const state = createRepeatGuardState();
    const a = { id: 'a', name: 'post', input: { text: 'x' } };
    const b = { id: 'b', name: 'note', input: { text: 'y' } };
    for (let lap = 0; lap < 4; lap += 1) {
      expect(step(state, config, post, a, `id ${lap}`, lap)).toBe('ran');
      expect(step(state, config, note, b, `id ${lap}`, lap)).toBe('ran');
    }
    expect(step(state, config, post, a, 'id 9', 10)).toBe('blocked');
    expect(step(state, config, note, b, 'id 9', 10)).toBe('blocked');
    // A different call is new work: it runs.
    expect(step(state, config, post, { ...a, input: { text: 'z' } }, 'id 10', 11)).toBe('ran');
  });
});

describe('the block message', () => {
  it('suggests waiting before checking again, with the spacing in seconds', () => {
    const text = formatRepeatBlockedToolResult(
      { kind: 'block', toolName: 'job_status', count: 5, period: 1, changes: false },
      45_000,
    );
    expect(text).toContain('Not run');
    expect(text).toContain('job_status');
    expect(text).toContain('45 seconds');
  });
});
