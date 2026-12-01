/**
 * A call by one of Hermes Agent's tool names (from a skill written for Hermes) gets a plain pointer to the tool to use,
 * not a policy refusal: the loop answers it before `beforeToolCall`, with no permission event.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeModelTransport, fakeTextReply, fakeToolCallReply } from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { WriteRecordStore } from '../writes/index.js';
import { type LoopTool, type LoopTurnEvent, runDiggerLoop } from './index.js';

const bash: LoopTool = {
  name: 'Bash',
  description: 'Run a command',
  inputSchema: { type: 'object' },
  run: () => ({ content: 'ran' }),
};

async function runWith(transport: FakeModelTransport) {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-hermes-pointer-'));
  const events: LoopTurnEvent[] = [];
  const hookCalls: string[] = [];
  const result = await runDiggerLoop({
    transport,
    sessionStore: new SessionStore(profileDir),
    writeStore: new WriteRecordStore(profileDir),
    dispatchId: `dsp_${Math.random().toString(36).slice(2)}`,
    model: 'claude-sonnet-5-5',
    prompt: 'List the files',
    tools: [bash],
    // Like the turn runner's policy hook: unknown names are refused.
    beforeToolCall: (call, tool) => {
      hookCalls.push(call.name);
      return tool ? { allow: true } : { allow: false, reason: 'Policy blocked this tool.' };
    },
    emit: (ev) => {
      events.push(ev);
    },
  });
  return { result, events, hookCalls };
}

describe('a call by a Hermes tool name', () => {
  it('gets a pointer to the right tool, without asking the policy or showing a refusal', async () => {
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'h1', name: 'terminal', input: { command: 'ls' } }]),
      fakeTextReply('Done.'),
    ]);
    const { result, events, hookCalls } = await runWith(transport);

    expect(result.status).toBe('done');
    expect(hookCalls).not.toContain('terminal');
    expect(events.some((e) => e.type === 'permission')).toBe(false);
    expect(events.find((e) => e.type === 'tool_result' && e.id === 'h1')).toMatchObject({
      ok: false,
      outcome: { error: 'error' },
    });
    const reply = transport.requests[1]?.request.messages.at(-1);
    expect(reply).toMatchObject({ role: 'tool', toolCallId: 'h1', isError: true });
    expect(String(reply?.content)).toContain('Bash');
  });

  it('leaves any other unknown name to the policy hook', async () => {
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'u1', name: 'launch_rockets', input: {} }]),
      fakeTextReply('Done.'),
    ]);
    const { events, hookCalls } = await runWith(transport);

    expect(hookCalls).toEqual(['launch_rockets']);
    expect(events.find((e) => e.type === 'permission')).toMatchObject({ id: 'u1', allowed: false });
  });
});
