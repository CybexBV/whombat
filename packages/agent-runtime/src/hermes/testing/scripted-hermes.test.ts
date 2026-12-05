/**
 * The scripted Hermes behind the real `HermesProvider` (HE-33): the profile it reads, ACP, Whombat's MCP through the
 * stdio bridge to a stub server, sessions across processes (on the provider they began with) and Stop. The provider's
 * own handling of resumes, follow-ups and permission cards is hermes.test.ts's, against the fake ACP agent.
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DispatchContext } from '@whombat/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundleForTest } from '../../../../../scripts/vitest-bundle.js';
import type { TurnEvent, TurnInput } from '../../contract';
import { base } from '../../testing/contexts';
import { type StubMcpServer, startStubMcpServer } from '../../testing/stub-mcp-server';
import { HERMES_SESSION_PREFIX, HermesProvider } from '../provider';
import { CANNED_REPLY, SCRIPTED_HERMES } from './index';
import { STORYLINE } from './scripted-story';

const NOW = 'It is Wednesday 23 Sep 2026, 11:22 in Europe/Amsterdam; times in messages are in that zone.';

let stub: StubMcpServer;
let dir: string;
let bin: string;
let provider: HermesProvider;

beforeAll(async () => {
  stub = await startStubMcpServer();
  dir = mkdtempSync(join(tmpdir(), 'wb-scripted-hermes-'));
  // The scripted Hermes runs bundled: unbundled, each process loads the storyline's fixtures through tsx before its
  // first tool, a second or more per process and several on a busy machine. In the bundle they are already there, so
  // the loader it registers for them is a stand-in.
  const script = await bundleForTest(SCRIPTED_HERMES, {
    'tsx/esm/api': 'export const register = () => () => {};',
  });
  bin = join(dir, 'hermes');
  writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@" --think-ms 20 --tick-ms 5\n`);
  chmodSync(bin, 0o755);
  provider = new HermesProvider({
    kind: 'claude',
    bin,
    root: join(dir, 'root'),
    env: { ...process.env, WHOMBAT_CLAUDE_PATH: '/usr/bin/true' },
    settleMs: 0,
    killGraceMs: 300,
    cancelGraceMs: 2000,
  });
});

afterAll(async () => {
  await stub?.close();
});

function input(prompt: string, extra: Partial<TurnInput> = {}): TurnInput {
  return {
    context: DispatchContext.parse(base({ dispatch: { ...base().dispatch, trigger: 'dm' } })),
    prompt,
    mcp: { url: stub.url, token: stub.token },
    cwd: dir,
    sandbox: 'workspace-write',
    network: false,
    model: 'sonnet',
    ...extra,
  };
}

async function collect(
  turn: TurnInput,
  signal = new AbortController().signal,
  onEvent?: (e: TurnEvent) => void,
  on: HermesProvider = provider,
) {
  const events: TurnEvent[] = [];
  for await (const e of on.runTurn(turn, signal)) {
    events.push(e);
    onEvent?.(e);
  }
  return events;
}

const asked = (text: string) =>
  [
    NOW,
    'Conversation: Mara’s Chat with you (conversationId cnv_dm-dusty)',
    '',
    `[11:21] Mara: ${text} (id msg_1)`,
    '',
    'Mara is asking you in the message above (id msg_1).',
  ].join('\n');

const runPrompt = (activity: string) =>
  [
    NOW,
    'Conversation: #billing-v2 (conversationId cnv_billing-v2)',
    `Your run #1907 “Address review on PR #482” on feat/invoice-pdf is live: pick up where it stands.`,
    `Steps: ${STORYLINE.steps.map((s, i) => `${i}. ${s.title} (${i === 0 ? 'active' : 'queued'})`).join('; ')}`,
    `Latest: ${activity}`,
  ].join('\n');

const finals = (events: TurnEvent[]) =>
  events.filter((e) => e.type === 'final').map((e) => (e as { text: string }).text);
const sessionOf = (events: TurnEvent[]) =>
  (events.find((e) => e.type === 'session') as { sessionId: string } | undefined)?.sessionId;

describe('the scripted Hermes', () => {
  it('thinks, then answers with the canned reply in a session of its own', async () => {
    const events = await collect(input(asked('Can you look at the PDF cache?')));
    expect(sessionOf(events)).toMatch(new RegExp(`^${HERMES_SESSION_PREFIX}local-[0-9a-f]{64}$`));
    expect(events.some((e) => e.type === 'thinking')).toBe(true);
    expect(finals(events)).toEqual([CANNED_REPLY]);
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
  });

  it('plays the storyline run through Whombat’s MCP tools, each call as Hermes reports it', async () => {
    const before = stub.calls.length;
    const events = await collect(input(runPrompt(STORYLINE.lines[5] as string)));
    const calls = stub.calls.slice(before);
    expect(calls.filter((c) => c.name === 'run_log').map((c) => c.arguments.lines)).toEqual([
      [STORYLINE.lines[6]],
      [STORYLINE.lines[7]],
    ]);
    expect(calls.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'run_tests',
        'run_step',
        'run_files',
        'post_message',
        'finish_run',
        'set_status',
      ]),
    );
    expect(calls.every((c) => c.authorization === `Bearer ${stub.token}`)).toBe(true);
    const toolCalls = events.filter((e) => e.type === 'tool_call') as Extract<
      TurnEvent,
      { type: 'tool_call' }
    >[];
    expect(toolCalls.length).toBe(calls.length);
    expect(toolCalls.every((e) => e.category === 'mcp' && /^tc-[0-9a-f]{12}$/.test(e.id ?? ''))).toBe(true);
    expect(toolCalls.find((e) => e.name === 'finish_run')?.input).toMatchObject({
      run: 1907,
      outcome: 'done',
    });
    const results = events.filter((e) => e.type === 'tool_result') as Extract<
      TurnEvent,
      { type: 'tool_result' }
    >[];
    expect(results.length).toBe(calls.length);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(finals(events)).toEqual(['']);
  }, 30_000);

  it('stops at Stop, and picks the run up again on the same session from where it stood', async () => {
    const before = stub.calls.length;
    const controller = new AbortController();
    const logs = () => stub.calls.slice(before).filter((c) => c.name === 'run_log');
    const first = await collect(
      input(runPrompt('Reading Joris’s review on PR #482')),
      controller.signal,
      (e) => {
        if (e.type === 'tool_result' && e.name === 'run_log' && logs().length === 2) controller.abort();
      },
    );
    expect(logs()).toHaveLength(2);
    expect(stub.calls.slice(before).some((c) => c.name === 'finish_run')).toBe(false);
    expect(finals(first)).toEqual([]);
    const session = sessionOf(first);

    const second = await collect(
      input(runPrompt(logs().at(-1)?.arguments.lines?.toString() ?? ''), { resumeSessionId: session }),
    );
    expect(sessionOf(second)).toBe(session);
    // No line played twice; every line played.
    const played = logs().map((c) => (c.arguments.lines as string[])[0]);
    expect(played).toEqual(STORYLINE.lines);
    expect(finals(second)).toEqual(['']);
  }, 30_000);
});

describe('a resumed session stays on the provider it began with', () => {
  const DIRECTSDK = 'claude-subscription-directsdk-experimental';
  /** The provider and model the scripted Hermes keeps with a session, as Hermes does. */
  const routeOf = (turn: TurnInput, session: string | undefined) =>
    JSON.parse(
      readFileSync(
        join(
          provider.profileOf(turn),
          'scripted-hermes',
          'sessions',
          `${(session ?? '').slice(HERMES_SESSION_PREFIX.length)}.json`,
        ),
        'utf8',
      ),
    ).route;

  it('never runs a turn in a session on another provider', async () => {
    const first = input(asked('Is the NAS still full?'));
    const session = sessionOf(await collect(first));
    const codex = new HermesProvider({
      kind: 'codex',
      bin,
      root: join(dir, 'root'),
      env: process.env,
      settleMs: 0,
      killGraceMs: 300,
    });
    const turn = input(asked('And now?'), { model: 'gpt-6.1-sol', resumeSessionId: session });
    // Only what is new in the prompt: the turn fails, and the server's retry starts afresh with the whole window.
    const refused = await collect(turn, undefined, undefined, codex);
    expect(refused.find((e) => e.type === 'error')).toMatchObject({ retryable: true });
    expect(finals(refused)).toEqual([]);
    // A prompt with the whole conversation: a new session on ChatGPT, the Claude one as it was.
    const fresh = await collect({ ...turn, freshIfSessionGone: true }, undefined, undefined, codex);
    expect(sessionOf(fresh)).not.toBe(session);
    expect(finals(fresh)).toEqual([CANNED_REPLY]);
    expect(routeOf(first, session)).toEqual({ provider: DIRECTSDK, model: 'sonnet' });
    expect(routeOf(first, sessionOf(fresh))).toEqual({ provider: 'openai-codex', model: 'gpt-6.1-sol' });
  });
});
