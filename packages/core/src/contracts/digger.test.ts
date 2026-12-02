import { describe, expect, it } from 'vitest';
import {
  DIGGER_ASK_DETAIL_MAX,
  DIGGER_ID_MAX,
  DIGGER_LINE_MAX,
  DIGGER_PROTOCOL_VERSION,
  DIGGER_TOOL_INPUT_MAX,
  type DiggerClientMessage,
  type DiggerServerMessage,
  type DiggerTurnEvent,
  encodeDiggerLine,
  formatDiggerSessionId,
  parseDiggerClientLine,
  parseDiggerServerLine,
  stripDiggerSessionPrefix,
} from './digger.js';

function sampleTurnStart(): Extract<DiggerClientMessage, { type: 'turn.start' }> {
  return {
    type: 'turn.start',
    dispatchId: 'dsp_01',
    attempt: 1,
    resumeSessionId: 'digger:11111111-2222-4333-8444-555555555555',
    freshIfSessionGone: false,
    replyOnly: false,
    prompt: 'Check the garden lights.',
    attachments: [
      {
        id: 'att_1',
        name: 'note.txt',
        mediaType: 'text/plain',
        size: 120,
        kind: 'text',
        path: '/var/lib/whombat/attachments/note.txt',
      },
    ],
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    fast: false,
    cwd: '/home/agent/work',
    sandbox: 'workspace-write',
    network: true,
    mcp: { url: 'http://127.0.0.1:47100/mcp', token: 'tok_dispatch_1' },
    vaultMcpServers: [
      {
        name: 'vault_home',
        url: 'http://127.0.0.1:47109/mcp',
        headers: [{ name: 'authorization', value: 'Bearer secret-ref' }],
        tools: ['list_lights'],
      },
    ],
    policy: {
      rules: [
        { tools: ['mcp__whombat__*'], action: 'allow' },
        { tools: ['web_search'], action: 'approve', key: 'web.browse' },
        { tools: ['*'], action: 'block', message: 'Not allowed.' },
      ],
      default: 'block',
      review: false,
      // Finance's short list rides along: Digger closes its own tools with it once the books come into view.
      privateTools: {
        tools: ['mcp__whombat__finance_*'],
        message: 'Not saved now.',
        allow: ['mcp__whombat__finance_*', 'read_file'],
        refused: 'The books are open.',
      },
    },
    persona: {
      soul: 'You are Dusty.',
      whombat: 'Reply in one to three short sentences.',
      notes: 'Keep answers plain.',
    },
    replyLanguage: 'en',
    braveApiKey: 'brave_key_example',
    disabledSkills: ['noisy-skill'],
    route: {
      kind: 'gateway',
      name: 'Fusebox',
      baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
      home: '/var/lib/whombat/gateway/con_1/claude',
      credentialRef: 'digger-att-ref-1',
    },
    attemptRef: 'digger-att-ref-1',
    env: { GIT_AUTHOR_NAME: 'Dusty', GIT_AUTHOR_EMAIL: 'dusty@example.com' },
  };
}

describe('digger wire protocol', () => {
  it('round-trips every runner → Digger message', () => {
    const ownPlanStart: DiggerClientMessage = {
      ...sampleTurnStart(),
      resumeSessionId: null,
      braveApiKey: null,
      route: {
        kind: 'own_plan',
        stage: 'pilot',
        provider: 'claude',
        credentialHome: '/var/lib/whombat/credentials/claude',
        authMode: 'subscription_cli',
      },
    };
    const chatgptStart: DiggerClientMessage = {
      ...sampleTurnStart(),
      outside: true,
      assessment: true,
      profileDir: '/var/lib/whombat/hermes/profiles/_feedback',
      browser: {
        cdpUrl: 'http://127.0.0.1:47103',
        sites: ['example.com'],
        logins: [
          {
            entryId: 'vlt_1',
            name: 'Example login',
            origin: 'https://example.com',
            username: 'alice',
            otp: true,
          },
        ],
      },
      disabledToolsets: ['file', 'terminal', 'memory', 'skills'],
      route: {
        kind: 'chatgpt',
        stage: 'parity',
        profileDir: '/var/lib/whombat/hermes/profiles/_feedback',
        authMode: 'access_token',
        gatewayFallback: { from: 'claude', code: 'gateway.unreachable', name: 'Fusebox' },
      },
    };
    const apiKeyStart: DiggerClientMessage = {
      ...sampleTurnStart(),
      route: {
        kind: 'api_key',
        stage: 'parity',
        provider: 'codex',
        apiKeyFile: '/var/lib/whombat/credentials/codex/key',
      },
    };
    const localStart: DiggerClientMessage = {
      ...sampleTurnStart(),
      route: {
        kind: 'local',
        stage: 'parity',
        baseUrl: 'http://10.100.0.20:11434/v1',
        model: 'qwen2.5-coder:32b',
        apiKeyFile: '/var/lib/whombat/hermes/whombat-local-model.key',
      },
    };
    const messages: DiggerClientMessage[] = [
      { type: 'hello', v: DIGGER_PROTOCOL_VERSION },
      sampleTurnStart(),
      ownPlanStart,
      chatgptStart,
      apiKeyStart,
      localStart,
      { ...sampleTurnStart(), route: { kind: 'none', stage: 'parity', provider: 'claude' } },
      // A turn with the owner's books open from its start says so, so Digger counts them in view before its first call.
      { ...sampleTurnStart(), financeTurn: true },
      { type: 'turn.steer', dispatchId: 'dsp_01', id: 'msg_2', prompt: 'Also check the shed.' },
      { type: 'turn.cancel', dispatchId: 'dsp_01', reason: 'cancelled' },
      {
        type: 'turn.ask_answer',
        dispatchId: 'dsp_01',
        askId: 'ask_1',
        allow: true,
        reason: 'allowed once',
        message: 'Go ahead.',
      },
      { type: 'session.forget', sessionId: 'digger:11111111-2222-4333-8444-555555555555' },
    ];
    for (const msg of messages) {
      const encoded = encodeDiggerLine(msg);
      expect(encoded.endsWith('\n')).toBe(true);
      const parsed = parseDiggerClientLine(encoded.slice(0, -1));
      expect(parsed).toEqual({ ok: true, message: msg });
    }
  });

  it('round-trips every Digger → runner message and TurnEvent kind (including prompt-cache usage and timing)', () => {
    const events: DiggerTurnEvent[] = [
      { type: 'session', sessionId: 'digger:abc-123' },
      { type: 'thinking' },
      { type: 'text_delta', text: 'Checking now.' },
      {
        type: 'tool_call',
        name: 'read_file',
        input: { path: 'README.md' },
        category: 'read',
        paths: ['/home/agent/work/README.md'],
        id: 'tc_1',
        parentId: 'tc_0',
      },
      {
        type: 'tool_result',
        name: 'read_file',
        ok: true,
        id: 'tc_1',
        outcome: { exitCode: 0, output: 'hello', structured: { status: 'ok' } },
      },
      // A Whombat answer that showed the owner's books: the runner's activity keeps to kind and state from here.
      {
        type: 'tool_result',
        name: 'read_conversation',
        ok: true,
        id: 'tc_r',
        outcome: { financeTurn: true },
      },
      {
        type: 'permission',
        tool: 'web_search',
        allowed: false,
        reason: 'declined',
        target: 'example.com',
        id: 'tc_2',
      },
      {
        type: 'rate_limits',
        usage: {
          provider: 'claude',
          kind: 'subscription',
          plan: 'Max',
          windows: [
            {
              kind: 'five_hour',
              label: '5-hour',
              usedPct: 42,
              resetsAt: '2026-11-30T20:00:00.000Z',
              status: 'ok',
              windowMinutes: 300,
            },
          ],
          observedAt: '2026-11-30T17:00:00.000Z',
          error: null,
        },
      },
      { type: 'speed', fast: false, skipped: 'busy' },
      {
        type: 'final',
        text: 'All done.',
        usage: {
          inputTokens: 12000,
          outputTokens: 320,
          cacheReadTokens: 10500,
          cacheWriteTokens: 1200,
          largestCallInputTokens: 6400,
          costUsd: 0.04,
        },
      },
      { type: 'answered' },
      { type: 'steered', id: 'msg_2' },
      {
        type: 'error',
        message: 'Quota reached.',
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2026-11-30T20:00:00.000Z',
        code: 'rate_limit',
      },
      { type: 'timing', phase: 'first_request', atMs: 1796050000123 },
      { type: 'timing', phase: 'model_response', atMs: 1796050000456, usedSpare: true },
      { type: 'timing', phase: 'model_response', atMs: 1796050000789, usedSpare: false },
    ];
    const messages: DiggerServerMessage[] = [
      { type: 'ready', v: DIGGER_PROTOCOL_VERSION, version: '0.0.0' },
      ...events.map((event): DiggerServerMessage => ({ type: 'turn.event', dispatchId: 'dsp_01', event })),
      {
        type: 'turn.ask',
        dispatchId: 'dsp_01',
        askId: 'ask_1',
        keyId: 'web.browse',
        tool: 'web_search',
        detail: 'whombat status',
        toolCallId: 'tc_3',
      },
      { type: 'turn.steered', dispatchId: 'dsp_01', id: 'msg_2' },
      { type: 'turn.done', dispatchId: 'dsp_01', stopReason: 'end_turn' },
      { type: 'session.forgotten', sessionId: 'digger:abc-123', dropped: true },
      { type: 'protocol.error', message: 'Bad handshake.' },
    ];
    for (const msg of messages) {
      const encoded = encodeDiggerLine(msg);
      const parsed = parseDiggerServerLine(encoded.slice(0, -1));
      expect(parsed).toEqual({ ok: true, message: msg });
    }
  });

  it('rejects wrong protocol versions, malformed JSON, unknown types and size-limit violations', () => {
    expect(parseDiggerClientLine('{not json')).toMatchObject({ ok: false });
    expect(parseDiggerClientLine(JSON.stringify({ type: 'hello', v: 99 }))).toMatchObject({ ok: false });
    expect(parseDiggerServerLine(JSON.stringify({ type: 'ready', v: 2, version: '0.0.0' }))).toMatchObject({
      ok: false,
    });
    expect(parseDiggerClientLine(JSON.stringify({ type: 'unknown' }))).toMatchObject({ ok: false });
    expect(
      parseDiggerClientLine(
        JSON.stringify({ ...sampleTurnStart(), dispatchId: 'x'.repeat(DIGGER_ID_MAX + 1) }),
      ),
    ).toMatchObject({ ok: false });
    expect(parseDiggerClientLine(JSON.stringify({ ...sampleTurnStart(), attempt: 0 }))).toMatchObject({
      ok: false,
    });
    expect(
      parseDiggerServerLine(
        JSON.stringify({
          type: 'turn.ask',
          dispatchId: 'dsp_1',
          askId: 'ask_1',
          keyId: 'web.browse',
          tool: 'web_search',
          detail: 'a'.repeat(DIGGER_ASK_DETAIL_MAX + 1),
        }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseDiggerServerLine(
        JSON.stringify({
          type: 'turn.event',
          dispatchId: 'dsp_1',
          event: {
            type: 'tool_call',
            name: 'read_file',
            input: { big: 'x'.repeat(DIGGER_TOOL_INPUT_MAX + 10) },
          },
        }),
      ),
    ).toMatchObject({ ok: false });
    // Line size limit (explicit short bound and default bound).
    expect(parseDiggerClientLine(JSON.stringify({ type: 'hello', v: 1 }), 8)).toMatchObject({ ok: false });
    expect(DIGGER_LINE_MAX).toBeGreaterThan(1024 * 1024);
  });

  it('normalizes digger: session prefixes', () => {
    expect(stripDiggerSessionPrefix('digger:abc')).toBe('abc');
    expect(stripDiggerSessionPrefix('abc')).toBe('abc');
    expect(formatDiggerSessionId('abc')).toBe('digger:abc');
    expect(formatDiggerSessionId('digger:abc')).toBe('digger:abc');
  });
});
