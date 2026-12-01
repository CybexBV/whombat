/**
 * Identical reading calls in one reply run once and share the result: each call id still gets its own events and
 * its own result message, and the repeat guard counts them as one call.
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
import { type LoopTool, type LoopTurnEvent, type RunDiggerLoopOptions, runDiggerLoop } from './index.js';

function reader(name: string, result: (input: Record<string, unknown>) => string = () => 'contents') {
  const runs: Record<string, unknown>[] = [];
  const tool: LoopTool = {
    name,
    description: name,
    inputSchema: { type: 'object' },
    readOnly: true,
    category: 'read',
    run: (input) => {
      runs.push(input);
      return { content: result(input) };
    },
  };
  return { tool, runs };
}

async function run(transport: FakeModelTransport, extra: Partial<RunDiggerLoopOptions>) {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-identical-'));
  const events: LoopTurnEvent[] = [];
  const result = await runDiggerLoop({
    transport,
    sessionStore: new SessionStore(profileDir),
    writeStore: new WriteRecordStore(profileDir),
    dispatchId: `dsp_${Math.random().toString(36).slice(2)}`,
    model: 'claude-sonnet-5-5',
    prompt: 'Read the notes',
    now: () => 1_000,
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

function idsOf(events: readonly LoopTurnEvent[], type: 'tool_call' | 'tool_result' | 'permission'): string[] {
  return events.flatMap((e) => (e.type === type && e.id !== undefined ? [e.id] : []));
}

const ids = Array.from({ length: 10 }, (_, i) => `r${i + 1}`);

describe('identical reads in one reply', () => {
  it('run the tool once and give every call id its own result', async () => {
    const read = reader('read_notes', () => 'line one\nline two');
    const calls: ModelToolCall[] = ids.map((id) => ({
      id,
      name: 'read_notes',
      input: { path: 'notes.txt' },
    }));
    const transport = new FakeModelTransport([fakeToolCallReply(calls), fakeTextReply('Two lines.')]);
    const { result, events } = await run(transport, { tools: [read.tool] });

    expect(result.status).toBe('done');
    expect(read.runs).toHaveLength(1);
    const results = toolResults(transport, 1);
    expect(results.map((m) => m.role === 'tool' && m.toolCallId)).toEqual(ids);
    expect(results.every((m) => m.content === 'line one\nline two')).toBe(true);
    expect(idsOf(events, 'tool_call').sort()).toEqual([...ids].sort());
    expect(idsOf(events, 'tool_result').sort()).toEqual([...ids].sort());
    expect(
      events.filter((e) => e.type === 'tool_result').every((e) => e.type === 'tool_result' && e.ok),
    ).toBe(true);
  });

  it('runs each different call once, whatever order the arguments come in', async () => {
    const read = reader('read_notes', (input) => `contents of ${String(input.path)}`);
    const transport = new FakeModelTransport([
      fakeToolCallReply([
        { id: 'a1', name: 'read_notes', input: { path: 'a.txt', limit: 5 } },
        { id: 'b1', name: 'read_notes', input: { path: 'b.txt' } },
        { id: 'a2', name: 'read_notes', input: { limit: 5, path: 'a.txt' } },
        { id: 'b2', name: 'read_notes', input: { path: 'b.txt' } },
      ]),
      fakeTextReply('Read both.'),
    ]);
    const { result } = await run(transport, { tools: [read.tool] });

    expect(result.status).toBe('done');
    expect(read.runs.map((input) => input.path)).toEqual(['a.txt', 'b.txt']);
    const results = toolResults(transport, 1);
    expect(results.map((m) => [m.role === 'tool' && m.toolCallId, m.content])).toEqual([
      ['a1', 'contents of a.txt'],
      ['b1', 'contents of b.txt'],
      ['a2', 'contents of a.txt'],
      ['b2', 'contents of b.txt'],
    ]);
  });

  it('asks the policy once and gives every twin the same refusal', async () => {
    const read = reader('read_notes');
    const asked: string[] = [];
    const calls: ModelToolCall[] = ids
      .slice(0, 3)
      .map((id) => ({ id, name: 'read_notes', input: { path: '/etc/shadow' } }));
    const transport = new FakeModelTransport([fakeToolCallReply(calls), fakeTextReply('Not allowed.')]);
    const { events } = await run(transport, {
      tools: [read.tool],
      beforeToolCall: (call) => {
        asked.push(call.id);
        return { allow: false, reason: 'That file is off limits.' };
      },
    });

    expect(asked).toEqual(['r1']);
    expect(read.runs).toHaveLength(0);
    expect(idsOf(events, 'permission').sort()).toEqual(['r1', 'r2', 'r3']);
    const results = toolResults(transport, 1);
    expect(results.map((m) => m.role === 'tool' && m.toolCallId)).toEqual(['r1', 'r2', 'r3']);
    expect(results.every((m) => m.role === 'tool' && m.isError === true)).toBe(true);
  });

  it('count once for the repeat guard', async () => {
    const read = reader('read_notes', () => 'unchanged');
    const same = { name: 'read_notes', input: { path: 'notes.txt' } };
    const transport = new FakeModelTransport([
      fakeToolCallReply(ids.map((id) => ({ id, ...same }))),
      fakeToolCallReply([{ id: 'again1', ...same }]),
      fakeToolCallReply([{ id: 'again2', ...same }]),
      fakeTextReply('The notes did not change.'),
    ]);
    const { result } = await run(transport, { tools: [read.tool] });

    expect(result.status).toBe('done');
    // Ten calls in one reply were one read; the two single reads after it ran too, and only the third read of the
    // same result gets the guard's note.
    expect(read.runs).toHaveLength(3);
    expect(String(toolResults(transport, 2).at(-1)?.content)).toBe('unchanged');
    expect(String(toolResults(transport, 3).at(-1)?.content)).toContain('3 times in a row');
  });
});
