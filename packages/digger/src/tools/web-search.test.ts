import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SearchPace } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTurnAsker } from './asks';
import { parseToolPolicy } from './policy';
import { createTurnRegistry } from './registry';
import type { PermissionEvent, ToolAsk, ToolAskAnswer, ToolContext } from './types';
import {
  BRAVE_KEY_MAX,
  createWebSearchTool,
  MAX_WEB_SEARCH_LIMIT,
  normalizeBraveApiKey,
  webSearchToolsForTurn,
} from './web-search';
import { MemoryWriteRecorder } from './writes';

const FAKE_BRAVE_KEY = 'BSA-example-test-key-012345';
/** A pace of their own that never waits: tests don't share the engine's. */
const noWait = { pace: new SearchPace(0), sleep: async () => {} };

interface RecordedBraveRequest {
  path: string;
  query: string | null;
  count: string | null;
  tokenHeader: string | string[] | undefined;
  acceptHeader: string | string[] | undefined;
}

interface FakeBraveServer {
  endpoint: string;
  requests: RecordedBraveRequest[];
  close: () => Promise<void>;
}

const activeServers: FakeBraveServer[] = [];

async function startFakeBraveServer(
  handler: (req: IncomingMessage, res: ServerResponse, recorded: RecordedBraveRequest) => void,
): Promise<FakeBraveServer> {
  const requests: RecordedBraveRequest[] = [];
  const openSockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    const recorded: RecordedBraveRequest = {
      path: parsed.pathname,
      query: parsed.searchParams.get('q'),
      count: parsed.searchParams.get('count'),
      tokenHeader: req.headers['x-subscription-token'],
      acceptHeader: req.headers.accept,
    };
    requests.push(recorded);
    handler(req, res, recorded);
  });
  server.on('connection', (socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const fake: FakeBraveServer = {
    endpoint: `http://127.0.0.1:${port}/res/v1/web/search`,
    requests,
    close: async () => {
      for (const socket of openSockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  activeServers.push(fake);
  return fake;
}

function makeTestContext(params: {
  policy: ToolContext['policy'];
  network?: boolean;
  signal?: AbortSignal;
  raiseAsk?: (ask: ToolAsk, signal: AbortSignal) => Promise<ToolAskAnswer>;
  recorder?: MemoryWriteRecorder;
  events?: PermissionEvent[];
}): ToolContext {
  const asker = createTurnAsker(params.raiseAsk);
  return {
    signal: params.signal ?? new AbortController().signal,
    dispatchId: 'dsp_web_1',
    attempt: 1,
    cwd: process.cwd(),
    sandbox: 'workspace-write',
    network: params.network ?? true,
    policy: params.policy,
    ask: asker.ask,
    recordWrite: params.recorder ?? new MemoryWriteRecorder(),
    onEvent(ev) {
      params.events?.push(ev);
    },
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
});

describe('web_search key handling and tool omission', () => {
  it('omits web_search completely when no valid Brave key is provided and ignores process.env', () => {
    const prevEnv = process.env.BRAVE_SEARCH_API_KEY;
    process.env.BRAVE_SEARCH_API_KEY = FAKE_BRAVE_KEY;
    try {
      expect(normalizeBraveApiKey(null)).toBeNull();
      expect(normalizeBraveApiKey('')).toBeNull();
      expect(normalizeBraveApiKey('   ')).toBeNull();
      expect(normalizeBraveApiKey('two words')).toBeNull();
      expect(normalizeBraveApiKey('bad\x00key')).toBeNull();
      expect(normalizeBraveApiKey('k'.repeat(BRAVE_KEY_MAX + 1))).toBeNull();
      expect(normalizeBraveApiKey(`  ${FAKE_BRAVE_KEY}\n`)).toBe(FAKE_BRAVE_KEY);

      expect(createWebSearchTool({})).toBeNull();
      expect(createWebSearchTool({ braveApiKey: 'two words' })).toBeNull();
      expect(webSearchToolsForTurn({ braveApiKey: null })).toEqual([]);

      // Even when policy allows web_search, no key means web_search is left out of the model tool list.
      const policy = parseToolPolicy({
        rules: [{ tools: ['web_search'], action: 'allow' }],
        default: 'block',
      });
      const registry = createTurnRegistry({
        policy,
        builtins: [],
        extra: webSearchToolsForTurn({ braveApiKey: null }),
      });
      expect(registry.modelTools()).toEqual([]);
    } finally {
      if (prevEnv === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
      else process.env.BRAVE_SEARCH_API_KEY = prevEnv;
    }
  });
});

describe('web_search against local fake Brave Search server', () => {
  it('sends the turn key and parameters, normalizes results to whombat-brave shape, and caps limits', async () => {
    const brave = await startFakeBraveServer((_req, res, rec) => {
      const requestedCount = Number(rec.count ?? 5);
      // Return more rows than asked so we verify client-side slicing too.
      const rows = Array.from({ length: requestedCount + 2 }, (_, idx) => ({
        title: `Result ${idx + 1}`,
        url: `https://example.com/page-${idx + 1}`,
        description: `Snippet for ${rec.query} #${idx + 1}`,
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ web: { results: rows } }));
    });

    const policy = parseToolPolicy({
      rules: [{ tools: ['web_search'], action: 'allow' }],
      default: 'block',
    });
    const recorder = new MemoryWriteRecorder();
    const registry = createTurnRegistry({
      policy,
      builtins: [],
      extra: webSearchToolsForTurn({ braveApiKey: FAKE_BRAVE_KEY, endpoint: brave.endpoint, ...noWait }),
    });
    const ctx = makeTestContext({ policy, recorder });

    // Read-only and parallel-safe when allowed by policy.
    expect(await registry.canRunCallInParallel({ name: 'web_search', input: { query: 'test' } }, ctx)).toBe(
      true,
    );

    // 1. Default limit (5) and exact whombat-brave result shape.
    const defaultRes = await registry.execute(
      { id: 'ws1', name: 'web_search', input: { query: 'site:example.com "status page"' } },
      ctx,
    );
    expect(defaultRes.ok).toBe(true);
    expect(brave.requests).toHaveLength(1);
    expect(brave.requests[0]).toMatchObject({
      path: '/res/v1/web/search',
      query: 'site:example.com "status page"',
      count: '5',
      tokenHeader: FAKE_BRAVE_KEY,
      acceptHeader: 'application/json',
    });
    const parsedDefault = JSON.parse(defaultRes.output) as {
      success: boolean;
      data: { web: { title: string; url: string; description: string; position: number }[] };
    };
    expect(parsedDefault.success).toBe(true);
    expect(parsedDefault.data.web).toHaveLength(5);
    expect(parsedDefault.data.web[0]).toEqual({
      title: 'Result 1',
      url: 'https://example.com/page-1',
      description: 'Snippet for site:example.com "status page" #1',
      position: 1,
    });
    expect(parsedDefault.data.web[4]?.position).toBe(5);
    expect(Object.keys(parsedDefault.data.web[0] ?? {})).toEqual(['title', 'url', 'description', 'position']);
    expect(defaultRes.outcome.structured).toEqual(parsedDefault);

    // 2. Limit above Brave's 20 cap is clamped to 20.
    const cappedRes = await registry.execute(
      { id: 'ws2', name: 'web_search', input: { query: 'whombat', limit: 50 } },
      ctx,
    );
    expect(cappedRes.ok).toBe(true);
    expect(brave.requests[1]?.count).toBe(String(MAX_WEB_SEARCH_LIMIT));
    const parsedCapped = JSON.parse(cappedRes.output) as { data: { web: unknown[] } };
    expect(parsedCapped.data.web).toHaveLength(MAX_WEB_SEARCH_LIMIT);

    // 3. Read-only tool never invokes write hooks.
    expect(recorder.entries).toEqual([]);

    // 4. Empty Brave results and rows with missing descriptions normalize cleanly.
    const emptyBrave = await startFakeBraveServer((_req, res, rec) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rec.query === 'sparse') {
        res.end(JSON.stringify({ web: { results: [{ title: 'Title Only', url: 'https://example.org' }] } }));
        return;
      }
      res.end(JSON.stringify({}));
    });
    const emptyReg = createTurnRegistry({
      policy,
      builtins: [],
      extra: webSearchToolsForTurn({ braveApiKey: FAKE_BRAVE_KEY, endpoint: emptyBrave.endpoint, ...noWait }),
    });
    const emptyRes = await emptyReg.execute(
      { id: 'ws3', name: 'web_search', input: { query: 'no hits' } },
      ctx,
    );
    expect(emptyRes.ok).toBe(true);
    expect(JSON.parse(emptyRes.output)).toEqual({ success: true, data: { web: [] } });

    const sparseRes = await emptyReg.execute(
      { id: 'ws4', name: 'web_search', input: { query: 'sparse' } },
      ctx,
    );
    expect(sparseRes.ok).toBe(true);
    expect(JSON.parse(sparseRes.output)).toEqual({
      success: true,
      data: {
        web: [{ title: 'Title Only', url: 'https://example.org', description: '', position: 1 }],
      },
    });
  });

  it('sends searches that start together one after another, and tries again when Brave says too many', async () => {
    let refuse = 1;
    const brave = await startFakeBraveServer((_req, res) => {
      const busy = refuse-- > 0;
      res.writeHead(busy ? 429 : 200, {
        'Content-Type': 'application/json',
        'X-RateLimit-Limit': '1, 1000',
        'X-RateLimit-Remaining': busy ? '0, 900' : '1, 900',
        'X-RateLimit-Reset': '1, 90000',
      });
      res.end(JSON.stringify({ web: { results: [] } }));
    });
    const waits: number[] = [];
    const policy = parseToolPolicy({ rules: [{ tools: ['web_search'], action: 'allow' }], default: 'block' });
    const registry = createTurnRegistry({
      policy,
      builtins: [],
      extra: webSearchToolsForTurn({
        braveApiKey: FAKE_BRAVE_KEY,
        endpoint: brave.endpoint,
        pace: new SearchPace(1_000),
        sleep: async (ms) => {
          if (ms > 0) waits.push(ms);
        },
      }),
    });
    const ctx = makeTestContext({ policy });
    const all = await Promise.all(
      ['a', 'b', 'c'].map((q) =>
        registry.execute({ id: `ws-${q}`, name: 'web_search', input: { query: q } }, ctx),
      ),
    );
    expect(all.map((r) => r.ok)).toEqual([true, true, true]);
    // One search was turned away and asked again.
    expect(brave.requests).toHaveLength(4);
    // The second and third waited for their own second.
    expect(waits.some((ms) => ms > 900 && ms <= 1_000)).toBe(true);
    expect(waits.some((ms) => ms > 1_900 && ms <= 2_000)).toBe(true);
  });

  it('returns plain-English errors without leaking the API key for HTTP failures, invalid JSON, redirects, timeouts and cancellation', async () => {
    let mode: '401' | '402' | '429' | '503' | '302' | 'bad_json' | 'hang' = '401';
    const brave = await startFakeBraveServer((_req, res) => {
      if (mode === 'hang') {
        // Leave connection open until client times out or cancels.
        return;
      }
      if (mode === '302') {
        res.writeHead(302, { Location: 'https://example.org/redirected' });
        res.end();
        return;
      }
      if (mode === 'bad_json') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>not json</html>');
        return;
      }
      const status = Number(mode);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { code: 'SUBSCRIPTION_TOKEN_INVALID', detail: `bad token ${FAKE_BRAVE_KEY}` },
        }),
      );
    });

    const policy = parseToolPolicy({
      rules: [{ tools: ['web_search'], action: 'allow' }],
      default: 'block',
    });
    // Every answer the server gives is asked with a long timeout: on a busy machine even a local reply can take longer
    // than a short one, and the tool then rightly says it timed out. Only the hanging server gets the short timeout.
    const tool = createWebSearchTool({
      braveApiKey: FAKE_BRAVE_KEY,
      endpoint: brave.endpoint,
      timeoutMs: 10_000,
      ...noWait,
    });
    const shortTool = createWebSearchTool({
      braveApiKey: FAKE_BRAVE_KEY,
      endpoint: brave.endpoint,
      timeoutMs: 40,
      ...noWait,
    });
    if (!tool || !shortTool) throw new Error('expected web_search tool');
    const registry = createTurnRegistry({ policy, builtins: [], extra: [tool] });
    const shortRegistry = createTurnRegistry({ policy, builtins: [], extra: [shortTool] });
    const ctx = makeTestContext({ policy });

    const assertPlainError = (
      res: Awaited<ReturnType<typeof registry.execute>>,
      expectedFragment: RegExp,
    ) => {
      expect(res.ok).toBe(false);
      expect(res.output).toMatch(expectedFragment);
      expect(res.output).not.toContain(FAKE_BRAVE_KEY);
      expect(JSON.stringify(res.outcome)).not.toContain(FAKE_BRAVE_KEY);
    };

    // Empty query.
    assertPlainError(
      await registry.execute({ id: 'e0', name: 'web_search', input: { query: '   ' } }, ctx),
      /search query/i,
    );

    // No network access.
    const noNetRes = await registry.execute(
      { id: 'e_net', name: 'web_search', input: { query: 'whombat' } },
      makeTestContext({ policy, network: false }),
    );
    expect(noNetRes.ok).toBe(false);
    expect(noNetRes.outcome.error).toBe('denied');
    expect(noNetRes.output).toMatch(/network/i);

    // HTTP 401 rejected key.
    mode = '401';
    assertPlainError(
      await registry.execute({ id: 'e1', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /rejected the API key/i,
    );

    // HTTP 402 out of credit.
    mode = '402';
    assertPlainError(
      await registry.execute({ id: 'e3', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /credit/i,
    );

    // HTTP 429 rate-limited.
    mode = '429';
    assertPlainError(
      await registry.execute({ id: 'e4', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /rate-limited/i,
    );

    // HTTP 503 server error.
    mode = '503';
    assertPlainError(
      await registry.execute({ id: 'e5', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /server error|temporarily unavailable/i,
    );

    // HTTP 302 redirect (never followed so token is not leaked to another host).
    mode = '302';
    assertPlainError(
      await registry.execute({ id: 'e6', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /redirect/i,
    );

    // Non-JSON 200 body.
    mode = 'bad_json';
    assertPlainError(
      await registry.execute({ id: 'e7', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /unreadable/i,
    );

    // Timeout against hanging server.
    mode = 'hang';
    assertPlainError(
      await shortRegistry.execute({ id: 'e8', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /timed out/i,
    );

    // Caller AbortSignal cancels promptly.
    const abortCtrl = new AbortController();
    const cancelCtx = makeTestContext({ policy, signal: abortCtrl.signal });
    const pending = registry.execute(
      { id: 'e9', name: 'web_search', input: { query: 'whombat' } },
      cancelCtx,
    );
    abortCtrl.abort();
    const cancelledRes = await pending;
    expect(cancelledRes.ok).toBe(false);
    expect(cancelledRes.outcome.error).toBe('cancelled');
    expect(cancelledRes.output).toMatch(/cancelled/i);

    // Unreachable server.
    await brave.close();
    assertPlainError(
      await registry.execute({ id: 'e10', name: 'web_search', input: { query: 'whombat' } }, ctx),
      /couldn’t reach/i,
    );
  });

  it('enforces the web.browse keyed ask when policy says approve and blocks when policy says block', async () => {
    const brave = await startFakeBraveServer((_req, res, rec) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          web: {
            results: [
              { title: 'Example', url: 'https://example.com/', description: `Answer for ${rec.query}` },
            ],
          },
        }),
      );
    });

    const approvePolicy = parseToolPolicy({
      rules: [{ tools: ['web_search'], action: 'approve', key: 'web.browse' }],
      default: 'block',
    });
    const registry = createTurnRegistry({
      policy: approvePolicy,
      builtins: [],
      extra: webSearchToolsForTurn({ braveApiKey: FAKE_BRAVE_KEY, endpoint: brave.endpoint, ...noWait }),
    });

    // Approval-gated web_search must NOT run in parallel until allowed without asking.
    expect(
      await registry.canRunCallInParallel(
        { name: 'web_search', input: { query: 'weather in Amsterdam' } },
        { cwd: process.cwd(), policy: approvePolicy },
      ),
    ).toBe(false);

    // 1. Declined ask blocks the call before contacting Brave Search.
    const deniedAsks: ToolAsk[] = [];
    const deniedEvents: PermissionEvent[] = [];
    const deniedCtx = makeTestContext({
      policy: approvePolicy,
      events: deniedEvents,
      raiseAsk: async (ask) => {
        deniedAsks.push(ask);
        return { allow: false, reason: 'person declined', message: 'You said no to searching the web.' };
      },
    });
    const deniedRes = await registry.execute(
      { id: 'ask1', name: 'web_search', input: { query: 'weather in Amsterdam' } },
      deniedCtx,
    );
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.outcome.error).toBe('denied');
    expect(deniedRes.output).toContain('You said no');
    expect(deniedAsks).toHaveLength(1);
    expect(deniedAsks[0]).toMatchObject({
      keyId: 'web.browse',
      tool: 'web_search',
      detail: 'weather in Amsterdam',
    });
    expect(deniedEvents[0]).toMatchObject({
      type: 'permission',
      tool: 'web_search',
      allowed: false,
      target: 'weather in Amsterdam',
    });
    expect(brave.requests).toHaveLength(0);

    // 2. Allowed ask (with remember: true) contacts Brave Search and skips prompting on the second search.
    const raiseAllow = vi.fn(async () => ({
      allow: true,
      reason: 'allowed for this turn',
      remember: true,
    }));
    const allowedCtx = makeTestContext({ policy: approvePolicy, raiseAsk: raiseAllow });
    const ok1 = await registry.execute(
      { id: 'ask2', name: 'web_search', input: { query: 'whombat docs' } },
      allowedCtx,
    );
    const ok2 = await registry.execute(
      { id: 'ask3', name: 'web_search', input: { query: 'whombat releases' } },
      allowedCtx,
    );
    expect(ok1.ok).toBe(true);
    expect(ok2.ok).toBe(true);
    expect(raiseAllow).toHaveBeenCalledTimes(1);
    expect(brave.requests).toHaveLength(2);

    // 3. Blocked policy omits web_search from modelTools and refuses execution without calling Brave.
    const blockPolicy = parseToolPolicy({
      rules: [{ tools: ['web_search'], action: 'block', message: '“Browse the web” is off for you.' }],
      default: 'block',
    });
    const blockedReg = createTurnRegistry({
      policy: blockPolicy,
      builtins: [],
      extra: webSearchToolsForTurn({ braveApiKey: FAKE_BRAVE_KEY, endpoint: brave.endpoint, ...noWait }),
    });
    expect(blockedReg.modelTools()).toEqual([]);
    const blockedRes = await blockedReg.execute(
      { id: 'blk1', name: 'web_search', input: { query: 'blocked' } },
      makeTestContext({ policy: blockPolicy }),
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.outcome.error).toBe('denied');
    expect(brave.requests).toHaveLength(2);
  });
});
