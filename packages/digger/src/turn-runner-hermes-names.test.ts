/**
 * In a live turn, a call by one of Hermes Agent's tool names reaches the model as a pointer to Digger's own tool, not
 * as the policy's refusal of an unknown tool.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiggerTurnEvent, DiggerTurnStart } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeModelTransport, fakeTextReply, fakeToolCallReply } from './model/index.js';
import { type TurnContext, WarmSessionStore } from './runner.js';
import { DiggerTurnRunner } from './turn-runner.js';

describe('a Hermes tool name in a live turn', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'digger-hermes-names-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('points the model to Bash instead of refusing `terminal` through the policy', async () => {
    const profileDir = join(root, 'profile');
    const workspaceDir = join(root, 'workspace');
    await mkdir(join(profileDir, 'memories'), { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'tc_terminal', name: 'terminal', input: { command: 'ls' } }]),
      fakeTextReply('I’ll use Bash.'),
    ]);
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => transport,
      connectMcp: async () => ({
        serverName: 'whombat',
        url: 'http://127.0.0.1:1/mcp',
        closed: false,
        servedTools: [],
        call: async () => ({ ok: true, isError: false, text: '' }),
        close: async () => {},
      }),
      compression: { enabled: false, backgroundEnabled: false },
      review: { enabled: false },
    });

    const events: DiggerTurnEvent[] = [];
    const ctx: TurnContext = {
      emit: (ev) => events.push(ev),
      ask: async () => ({ allow: false, reason: 'denied' }),
      steered: () => {},
      onSteer: () => () => {},
      sessions: new WarmSessionStore(),
      signal: new AbortController().signal,
    };
    const start: DiggerTurnStart = {
      type: 'turn.start',
      dispatchId: 'dsp_hermes_names',
      attempt: 1,
      resumeSessionId: null,
      prompt: 'List the files.',
      attachments: [],
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      fast: false,
      cwd: workspaceDir,
      sandbox: 'workspace-write',
      network: false,
      mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok_hermes' },
      // Unknown names are blocked, as in a real turn.
      policy: {
        default: 'block',
        rules: [
          { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'], action: 'allow' },
          { tools: ['*'], action: 'block', message: 'Policy blocked this tool.' },
        ],
      },
      persona: { soul: 'You are Dusty.', whombat: 'Answer in short plain English.', notes: '' },
      replyLanguage: 'en',
      disabledSkills: [],
      route: { kind: 'none' },
      attemptRef: 'digger-att-hermes-names',
    };

    const result = await runner.run(start, ctx);

    expect(result.stopReason).not.toBe('error');
    expect(transport.requests[0]?.request.tools?.map((t) => t.name)).toContain('Bash');
    expect(events.some((e) => e.type === 'permission' && e.tool === 'terminal')).toBe(false);
    expect(events.find((e) => e.type === 'tool_result' && e.id === 'tc_terminal')).toMatchObject({
      ok: false,
      outcome: { error: 'error' },
    });
    const reply = transport.requests[1]?.request.messages.find(
      (m) => m.role === 'tool' && m.toolCallId === 'tc_terminal',
    );
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply?.content)).toContain('Bash');
    expect(String(reply?.content)).not.toContain('Policy blocked');
  });
});
