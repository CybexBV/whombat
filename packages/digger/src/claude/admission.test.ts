import http from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  AdmissionRelay,
  dropMessageBreakpoints,
  gzipEligible,
  matchesNoProxy,
  pinMessageBreakpoint,
  QueriedTurnMismatch,
  rejectedWindowReset,
  rejectionKind,
  restoreQueriedTurn,
  SseCapture,
  stableRequestContext,
  streamToolInput,
  transportPhrase,
  upstreamProxy,
} from './index.js';

const MARKER = { type: 'ephemeral', ttl: '1h' };
const ASSISTANT = {
  role: 'assistant',
  content: [
    { type: 'thinking', thinking: 'signed', signature: 'sig' },
    { type: 'tool_use', id: 't1', name: 'mcp__digger__probe', input: {} },
  ],
};
const RESULT = { type: 'tool_result', tool_use_id: 't1', content: 'real output' };
const QUESTION = { type: 'text', text: 'the real question' };

const wire = (messages: unknown[]) => Buffer.from(JSON.stringify({ model: 'm', messages }), 'utf8');

function marksOf(payload: Buffer): [number, number][] {
  const body = JSON.parse(payload.toString('utf8')) as { messages: { content: unknown }[] };
  const out: [number, number][] = [];
  for (let i = 0; i < body.messages.length; i++) {
    const content = body.messages[i]?.content;
    if (!Array.isArray(content)) continue;
    for (let j = 0; j < content.length; j++) {
      if (typeof content[j] === 'object' && content[j] !== null && 'cache_control' in content[j]) {
        out.push([i, j]);
      }
    }
  }
  return out;
}

describe('Admission pure transforms (ported from DirectSDK upstream tests)', () => {
  it('restores host tool_result frames stripped of native trailing reminders and fails closed on mismatch', () => {
    const annotated = {
      ...RESULT,
      content: `${RESULT.content}\n<system-reminder>userEmail: a@example.com</system-reminder>`,
    };
    const out = JSON.parse(
      restoreQueriedTurn(
        wire([ASSISTANT, { role: 'user', content: [annotated, { type: 'text', text: 'native note' }] }]),
        [RESULT],
      ).toString('utf8'),
    );
    expect(out.messages[1].content).toEqual([RESULT]);

    // Original host reminder inside tool_result stays intact.
    const hostWithReminder = { ...RESULT, content: 'real output\n<system-reminder>quoted</system-reminder>' };
    const nativeWithExtra = {
      ...hostWithReminder,
      content: `${hostWithReminder.content}\n<system-reminder>email</system-reminder>`,
    };
    const kept = JSON.parse(
      restoreQueriedTurn(wire([ASSISTANT, { role: 'user', content: [nativeWithExtra] }]), [
        hostWithReminder,
      ]).toString('utf8'),
    );
    expect(kept.messages[1].content).toEqual([hostWithReminder]);

    // Mismatched tool_use_id or invalid is_error fails closed.
    expect(() =>
      restoreQueriedTurn(
        wire([ASSISTANT, { role: 'user', content: [{ ...RESULT, tool_use_id: 'other' }] }]),
        [RESULT],
      ),
    ).toThrow(QueriedTurnMismatch);
    expect(() =>
      restoreQueriedTurn(wire([ASSISTANT, { role: 'user', content: [{ ...RESULT, is_error: true }] }]), [
        RESULT,
      ]),
    ).toThrow(QueriedTurnMismatch);

    // Plain user frame (no tool_result) is outside restoration scope and forwards byte-identical.
    const plainRaw = wire([ASSISTANT, { role: 'user', content: [{ ...QUESTION, text: 'changed' }] }]);
    expect(restoreQueriedTurn(plainRaw, [QUESTION])).toEqual(plainRaw);
  });

  it('stabilizes per-request trailing date lines and strips prepended reminders on later user turns', () => {
    const envMsg = 'Fixture environment';
    const dateLine = "<system-reminder>\nToday's date is 2031-01-01.\n</system-reminder>";
    const reminder = { type: 'text', text: 'Native preamble', cache_control: MARKER };
    const messages = [
      { role: 'system', content: envMsg },
      ASSISTANT,
      { role: 'user', content: [reminder, QUESTION] },
      { role: 'system', content: [{ type: 'text', text: dateLine, cache_control: MARKER }] },
    ];
    const out = JSON.parse(stableRequestContext(wire(messages), [QUESTION]).toString('utf8'));
    expect(out.messages).toHaveLength(3);
    expect(out.messages[0].content).toBe(`${envMsg}\n\n${dateLine}`);
    expect(out.messages[2].content).toEqual([{ ...QUESTION, cache_control: MARKER }]);

    // Multi-block trailing system message moves only the leading date block.
    const multi = [
      { role: 'system', content: envMsg },
      ASSISTANT,
      { role: 'user', content: [QUESTION] },
      {
        role: 'system',
        content: [
          { type: 'text', text: dateLine },
          { type: 'text', text: 'Step note' },
        ],
      },
    ];
    const multiOut = JSON.parse(stableRequestContext(wire(multi), [QUESTION]).toString('utf8'));
    expect(multiOut.messages[0].content).toBe(`${envMsg}\n\n${dateLine}`);
    expect(multiOut.messages[3].content).toEqual([{ type: 'text', text: 'Step note' }]);

    // Idempotent and leaves unparseable payloads unchanged.
    const once = stableRequestContext(wire(messages), [QUESTION]);
    expect(stableRequestContext(once, [QUESTION])).toEqual(once);
    const bad = Buffer.from('not json');
    expect(stableRequestContext(bad, [QUESTION])).toEqual(bad);
  });

  it('pins recurring message breakpoints, drops opening preamble on turn 1, and preserves long-loop turn start', () => {
    // Opening turn preamble dropped and marker moved onto host frame.
    const openingRaw = wire([
      {
        role: 'user',
        content: [{ type: 'text', text: 'Email reminder', cache_control: MARKER }, QUESTION],
      },
    ]);
    const openingOut = JSON.parse(pinMessageBreakpoint(openingRaw, [QUESTION]).toString('utf8'));
    expect(openingOut.messages[0].content).toEqual([{ ...QUESTION, cache_control: MARKER }]);

    // Parallel tool results where last result was modified: breakpoint pins to preceding assistant, not mid-results.
    const r0 = { type: 'tool_result', tool_use_id: 't0', content: 'out 0' };
    const r1 = { type: 'tool_result', tool_use_id: 't1', content: 'out 1' };
    const asst = {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 't0', name: 'p0', input: {} },
        { type: 'tool_use', id: 't1', name: 'p1', input: {} },
      ],
    };
    const parallelRaw = wire([
      asst,
      {
        role: 'user',
        content: [
          r0,
          { ...r1, content: 'out 1\n<system-reminder>x</system-reminder>', cache_control: MARKER },
        ],
      },
    ]);
    expect(marksOf(pinMessageBreakpoint(parallelRaw, [r0, r1]))).toEqual([[0, 1]]);

    // Long tool loop (> 20 blocks) adds a second turn-start mark before the first thinking block within the 4-mark cap.
    const longMessages: Record<string, unknown>[] = [
      { role: 'user', content: [{ type: 'text', text: 'Start task' }] },
      { role: 'system', content: 'Primary cwd' },
    ];
    for (let n = 0; n < 12; n++) {
      longMessages.push({
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: `plan ${n}`, signature: `s${n}` },
          { type: 'tool_use', id: `t${n}`, name: 'mcp__digger__run', input: {} },
        ],
      });
      longMessages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: `ok ${n}` }],
      });
    }
    const followUp = { type: 'text', text: 'Next turn' };
    longMessages.push({ role: 'assistant', content: [{ type: 'text', text: 'Done' }] });
    longMessages.push({ role: 'user', content: [followUp] });
    longMessages.push({
      role: 'system',
      content: [{ type: 'text', text: "Today's date is 2026-11-30.", cache_control: MARKER }],
    });
    const fullBody = Buffer.from(
      JSON.stringify({
        model: 'claude-opus-5-5',
        tools: [{ name: 'mcp__digger__run', description: 'run', input_schema: { type: 'object' } }],
        system: [{ type: 'text', text: 'sys', cache_control: MARKER }],
        messages: longMessages,
      }),
      'utf8',
    );
    const pinnedLong = pinMessageBreakpoint(fullBody, [followUp]);
    const marks = marksOf(pinnedLong);
    // Mark 0 at opening turn (0, 0), and recurring mark on followUp user turn.
    expect(marks).toContainEqual([0, 0]);
    expect(marks).toContainEqual([longMessages.length - 2, 0]);
  });

  it('drops message breakpoints for one-shots while keeping system/tools marks and injects eager_input_streaming', () => {
    const raw = Buffer.from(
      JSON.stringify({
        system: [{ type: 'text', text: 'sys', cache_control: MARKER }],
        tools: [
          { name: 'a', description: '', input_schema: { type: 'object' }, cache_control: MARKER },
          { name: 'b', description: '', input_schema: { type: 'object' }, eager_input_streaming: false },
        ],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'once', cache_control: MARKER }] }],
      }),
      'utf8',
    );
    const dropped = JSON.parse(dropMessageBreakpoints(raw).toString('utf8'));
    expect(dropped.system[0].cache_control).toEqual(MARKER);
    expect(dropped.tools[0].cache_control).toEqual(MARKER);
    expect(dropped.messages[0].content[0].cache_control).toBeUndefined();

    const eager = JSON.parse(streamToolInput(raw).toString('utf8'));
    expect(eager.tools[0].eager_input_streaming).toBe(true);
    expect(eager.tools[1].eager_input_streaming).toBe(false);
  });

  it('checks gzip eligibility, rejection kinds, 429 unified reset, proxy rules, SSE capture, and transport phrases', () => {
    const anthropic = new URL('https://api.anthropic.com');
    expect(
      gzipEligible({
        upstream: anthropic,
        hasProxy: false,
        payloadLength: 5000,
        requestHeaders: {},
        latchedReason: null,
        env: {},
      }),
    ).toBe(true);
    expect(
      gzipEligible({
        upstream: anthropic,
        hasProxy: false,
        payloadLength: 100,
        requestHeaders: {},
        latchedReason: null,
        env: {},
      }),
    ).toBe(false);
    expect(
      gzipEligible({
        upstream: anthropic,
        hasProxy: false,
        payloadLength: 5000,
        requestHeaders: {},
        latchedReason: null,
        env: { NODE_EXTRA_CA_CERTS: '/etc/ca.pem' },
      }),
    ).toBe(false);

    expect(rejectionKind(415, { 'request-id': 'req_abc123' }, Buffer.from('{}'))).toBe(
      'unsupported_encoding',
    );
    expect(
      rejectionKind(
        400,
        { 'request-id': 'req_abc123' },
        Buffer.from(
          '{"type":"error","error":{"type":"invalid_request_error","message":"The request body is not valid JSON"}}',
        ),
      ),
    ).toBe('invalid_json_at_origin');
    expect(rejectionKind(403, {}, Buffer.from('proxy denied'))).toBe('non_anthropic_rejection');
    expect(
      rejectionKind(
        400,
        { 'request-id': 'req_abc123' },
        Buffer.from(
          '{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long"}}',
        ),
      ),
    ).toBeNull();

    // 429 unified reset only when rejected with finite positive epoch.
    expect(
      rejectedWindowReset(429, {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-reset': '1900000000',
      }),
    ).toBe(1900000000);
    expect(
      rejectedWindowReset(429, {
        'anthropic-ratelimit-unified-status': 'allowed',
        'anthropic-ratelimit-unified-reset': '1900000000',
      }),
    ).toBeNull();
    expect(
      rejectedWindowReset(529, {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-reset': '1900000000',
      }),
    ).toBeNull();

    // Proxy and NO_PROXY matching.
    expect(matchesNoProxy('api.anthropic.com', 443, 'example.com, .anthropic.com:443')).toBe(true);
    expect(matchesNoProxy('api.anthropic.com', 443, '.anthropic.com:8443')).toBe(false);
    expect(
      upstreamProxy(new URL('http://127.0.0.1:47104'), { HTTPS_PROXY: 'http://10.100.0.1:8080' }),
    ).toBeNull();
    expect(upstreamProxy(anthropic, { https_proxy: 'http://user:pass@10.100.0.1:3128' })).toEqual({
      host: '10.100.0.1',
      port: 3128,
      tunnelHeaders: { 'Proxy-Authorization': `Basic ${Buffer.from('user:pass').toString('base64')}` },
    });

    // SSE capture drops unparsed tool calls at message_stop and records them for recovery.
    const cap = new SseCapture();
    const events = [
      {
        type: 'message_start',
        message: { id: 'm1', role: 'assistant', content: [], usage: { input_tokens: 5, output_tokens: 0 } },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'tu1', name: 'mcp__digger__f', input: {} },
      },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"x":' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ];
    cap.feed(Buffer.from(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), 'utf8'));
    expect(cap.complete).toBe(true);
    expect(cap.unparsedCalls).toEqual([{ id: 'tu1', nativeName: 'mcp__digger__f', rawArguments: '{"x":' }]);
    expect((cap.message?.content as unknown[] | undefined)?.length).toBe(1);

    // Transport phrases.
    expect(transportPhrase('UpstreamIdle')).toBe('response ended prematurely');
    expect(transportPhrase('ConnectionResetError')).toBe('connection reset');
    expect(transportPhrase('TimeoutError')).toBe('timed out');
    expect(transportPhrase('')).toBe('');
  });
});

describe('AdmissionRelay live loopback server', () => {
  it('enforces one request per admission, allows one 401 authentication_error retry, and blocks Origin/non-POST', async () => {
    const answers: { status: number; body: string; headers?: Record<string, string> }[] = [
      {
        status: 401,
        body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'revoked' } }),
      },
      {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'request-id': 'req_retry_ok' },
        body:
          'data: {"type":"message_start","message":{"id":"m","role":"assistant","content":[],"usage":{"input_tokens":2,"output_tokens":0}}}\n\n' +
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"OK"}}\n\n' +
          'data: {"type":"content_block_stop","index":0}\n\n' +
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n' +
          'data: {"type":"message_stop"}\n\n',
      },
    ];
    let upstreamHits = 0;
    const peer = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        upstreamHits += 1;
        const next = answers.shift() ?? { status: 500, body: '{}' };
        res.writeHead(next.status, next.headers ?? { 'Content-Type': 'application/json' });
        res.end(next.body);
      });
    });
    await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
    const peerPort = (peer.address() as { port: number }).port;

    const relay = await AdmissionRelay.start({
      upstreamUrl: `http://127.0.0.1:${peerPort}`,
      timeoutMs: 5000,
    });
    try {
      // Non-POST warm-up probe -> 501 without consuming admission.
      const probe = await fetch(`${relay.url}/api/hello`, { method: 'GET' });
      expect(probe.status).toBe(501);
      expect(relay.used).toBe(false);

      // Origin header rejected -> 404.
      const browserReq = await fetch(`${relay.url}/v1/messages`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(browserReq.status).toBe(404);
      expect(relay.used).toBe(false);

      // Attempt 1: 401 authentication_error.
      const r1 = await fetch(`${relay.url}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(r1.status).toBe(401);
      await r1.text();

      // Attempt 2: allowed once for OAuth refresh retry -> 200 SSE captured!
      const r2 = await fetch(`${relay.url}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(r2.status).toBe(200);
      await r2.text();
      expect(relay.capture.complete).toBe(true);
      expect(relay.requestId).toBe('req_retry_ok');

      // Attempt 3: denied locally with 400 and never reaches upstream.
      const r3 = await fetch(`${relay.url}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(r3.status).toBe(400);
      expect(await r3.text()).toContain('DIGGER_MODEL_ADMISSION_CONSUMED');
      expect(upstreamHits).toBe(2);
      expect(relay.denied).toBe(1);
    } finally {
      await relay.close();
      await new Promise<void>((r) => peer.close(() => r()));
    }
  });

  it('forgets the first 401 when the sign-in retry is cut off before an answer, so a blip isn’t read as signed out', async () => {
    let hits = 0;
    const peer = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        hits += 1;
        if (hits === 1) {
          res.writeHead(401, { 'Content-Type': 'application/json', 'request-id': 'req_first' });
          res.end(
            JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'expired' } }),
          );
          return;
        }
        // The retry's connection drops before any answer.
        req.socket.destroy();
      });
    });
    await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
    const peerPort = (peer.address() as { port: number }).port;
    const relay = await AdmissionRelay.start({
      upstreamUrl: `http://127.0.0.1:${peerPort}`,
      timeoutMs: 5000,
    });
    try {
      const first = await fetch(`${relay.url}/v1/messages`, { method: 'POST', body: '{}' });
      expect(first.status).toBe(401);
      await first.text();
      await fetch(`${relay.url}/v1/messages`, { method: 'POST', body: '{}' })
        .then((r) => r.text())
        .catch(() => '');
      expect(hits).toBe(2);
      expect(relay.status).not.toBe(401);
      expect(relay.requestId).not.toBe('req_first');
    } finally {
      await relay.close();
      await new Promise<void>((r) => peer.close(() => r()));
    }
  });
});
