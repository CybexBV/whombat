import { createServer, type Server as HttpServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { FINANCE_TURN_META } from '@whombat/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTurnAsker } from './asks';
import { connectTurnMcp, mcpToolsFromClient } from './mcp';
import { parseToolPolicy } from './policy';
import { TOOL_OUTPUT_TAIL, type ToolContext } from './types';
import { noopWriteRecorder } from './writes';

interface RecordedRequest {
  method: string;
  rpcMethod?: string;
  token: string;
}

const TURN_A_TOOLS: Tool[] = [
  {
    name: 'read_thread',
    description: 'Read messages in a thread.',
    inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'post_message',
    description: 'Post a message to a conversation.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'connection_call',
    description: 'Invoke a connected service.',
    inputSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] },
    annotations: { readOnlyHint: false },
  },
];

const TURN_B_TOOLS: Tool[] = [
  {
    name: 'read_thread',
    description: 'Read messages in a thread (turn B only).',
    inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'] },
    annotations: { readOnlyHint: true },
  },
];

/** A turn whose conversation read shows the owner's books: Whombat's answer says so in `_meta`. */
const BOOKS_TOOLS: Tool[] = [
  {
    name: 'read_conversation',
    description: 'Read a conversation.',
    inputSchema: { type: 'object', properties: { conversationId: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
];

const TOKENS: Record<string, Tool[]> = {
  'tok-turn-a': TURN_A_TOOLS,
  'tok-turn-b': TURN_B_TOOLS,
  'tok-turn-books': BOOKS_TOOLS,
};

let httpServer: HttpServer;
let mcpUrl = '';
const requests: RecordedRequest[] = [];

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function makeMcpServer(token: string, tools: Tool[]): Server {
  const server = new Server(
    { name: 'whombat', version: '1.0.0' },
    { capabilities: { tools: { listChanged: false } } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    if (req.params.name === 'read_thread') {
      const payload = {
        status: 'ok',
        token,
        threadId: args.threadId,
        text: 'a'.repeat(TOOL_OUTPUT_TAIL + 500),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    }
    if (req.params.name === 'post_message') {
      if (args.text === 'pending') {
        const out = { status: 'pending_approval', approvalId: 'apr_1' };
        return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
      }
      if (args.text === 'blocked') {
        const out = { status: 'blocked', reason: 'key is off' };
        return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
      }
      const out = { status: 'ok', posted: args.text, byToken: token };
      return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
    }
    if (req.params.name === 'read_conversation') {
      const out = { status: 'ok', messages: [{ text: 'Owed to Acme Supplies B.V.: €4.321,00' }] };
      return {
        content: [{ type: 'text', text: JSON.stringify(out) }],
        structuredContent: out,
        _meta: { [FINANCE_TURN_META]: true },
      };
    }
    if (req.params.name === 'connection_call') {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: { code: 'upstream', message: 'failed' } }) }],
        structuredContent: { error: { code: 'upstream', message: 'failed' } },
      };
    }
    return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] };
  });
  return server;
}

beforeAll(async () => {
  httpServer = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const tools = TOKENS[token];
    if (req.method !== 'POST') {
      requests.push({ method: req.method ?? 'UNKNOWN', token });
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    if (!tools) {
      requests.push({ method: 'POST', token });
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized' } }));
      return;
    }
    const body = (await readJsonBody(req)) as { method?: string } | undefined;
    requests.push({
      method: 'POST',
      token,
      ...(typeof body?.method === 'string' ? { rpcMethod: body.method } : {}),
    });

    const server = makeMcpServer(token, tools);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  mcpUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

beforeEach(() => {
  requests.length = 0;
});

function makeCtx(): ToolContext {
  const asker = createTurnAsker();
  return {
    signal: new AbortController().signal,
    dispatchId: 'dsp_mcp_1',
    attempt: 1,
    cwd: '/tmp',
    sandbox: 'workspace-write',
    network: false,
    policy: parseToolPolicy({ rules: [{ tools: 'mcp__whombat__*', action: 'allow' }], default: 'block' }),
    ask: asker.ask,
    recordWrite: noopWriteRecorder,
  };
}

describe('per-turn Whombat MCP client (connectTurnMcp)', () => {
  it('sends the turn bearer token, binds the served list, reuses the connection, and closes cleanly', async () => {
    const client = await connectTurnMcp({
      url: mcpUrl,
      token: 'tok-turn-a',
      dispatchId: 'dsp_a',
      attempt: 1,
    });
    try {
      expect(client.servedTools.map((t) => t.name)).toEqual([
        'read_thread',
        'post_message',
        'connection_call',
      ]);

      // Call twice on the same turn client: initialize + tools/list ran only once!
      const first = await client.call('post_message', { text: 'hello' });
      const second = await client.call('post_message', { text: 'world' });
      expect(first.ok).toBe(true);
      expect(first.structured).toEqual({ status: 'ok', posted: 'hello', byToken: 'tok-turn-a' });
      expect(second.ok).toBe(true);
      expect(second.structured).toEqual({ status: 'ok', posted: 'world', byToken: 'tok-turn-a' });

      const initCount = requests.filter((r) => r.rpcMethod === 'initialize').length;
      const listCount = requests.filter((r) => r.rpcMethod === 'tools/list').length;
      const callCount = requests.filter((r) => r.rpcMethod === 'tools/call').length;
      expect(initCount).toBe(1);
      expect(listCount).toBe(1);
      expect(callCount).toBe(2);
      expect(requests.every((r) => r.token === 'tok-turn-a')).toBe(true);

      // Calling a tool not in this turn's served list fails locally without hitting the server.
      const before = requests.length;
      await expect(client.call('unserved_tool', {})).rejects.toThrow(/not served/);
      expect(requests.length).toBe(before);
    } finally {
      await client.close();
    }

    // After close, further calls are rejected locally without network traffic.
    expect(client.closed).toBe(true);
    const afterClose = requests.length;
    await expect(client.call('post_message', { text: 'late' })).rejects.toThrow(/closed/);
    expect(requests.length).toBe(afterClose);
  });

  it('keeps separate turns isolated with their own tokens and served tool lists (never shared)', async () => {
    const turnA = await connectTurnMcp({ url: mcpUrl, token: 'tok-turn-a', dispatchId: 'dsp_a', attempt: 1 });
    const turnB = await connectTurnMcp({ url: mcpUrl, token: 'tok-turn-b', dispatchId: 'dsp_b', attempt: 1 });
    try {
      expect(turnA.servedTools.map((t) => t.name)).toContain('post_message');
      expect(turnB.servedTools.map((t) => t.name)).toEqual(['read_thread']);

      // Turn B cannot call a tool served only to Turn A.
      await expect(turnB.call('post_message', { text: 'leak' })).rejects.toThrow(/not served/);

      // Each turn sends only its own bearer token.
      const resA = await turnA.call('read_thread', { threadId: 't1' });
      const resB = await turnB.call('read_thread', { threadId: 't2' });
      expect(resA.structured?.token).toBe('tok-turn-a');
      expect(resB.structured?.token).toBe('tok-turn-b');

      // Closing Turn A does not affect Turn B.
      await turnA.close();
      const resB2 = await turnB.call('read_thread', { threadId: 't3' });
      expect(resB2.ok).toBe(true);
    } finally {
      await turnA.close();
      await turnB.close();
    }
  });

  it('rejects a turn with an invalid bearer token on connect', async () => {
    await expect(connectTurnMcp({ url: mcpUrl, token: 'wrong-token' })).rejects.toThrow();
  });

  it('keeps the turn to Finance’s short list once Whombat’s answer says it shows the owner’s books', async () => {
    const client = await connectTurnMcp({ url: mcpUrl, token: 'tok-turn-books' });
    try {
      const policy = parseToolPolicy({
        rules: [{ tools: ['*'], action: 'allow' }],
        default: 'block',
        privateTools: {
          tools: ['mcp__whombat__finance_*'],
          message: 'Not saved now.',
          allow: ['mcp__whombat__finance_*', 'mcp__whombat__read_conversation'],
          refused: 'The books are open.',
        },
      });
      const ctx = { ...makeCtx(), policy };
      const at = { cwd: '/tmp' };
      expect(await policy.evaluate('terminal', { command: 'ls' }, at)).toMatchObject({ action: 'allow' });
      const [read] = mcpToolsFromClient(client);

      const res = await read?.run({ conversationId: 'cnv_1' }, ctx);
      // Switched by the time the answer reaches the loop, which hands it to the model and the runner's activity.
      expect(res?.ok).toBe(true);
      expect(res?.outcome.financeTurn).toBe(true);
      expect(policy.review).toBe(false);
      for (const tool of ['terminal', 'web_search', 'memory'])
        expect(await policy.evaluate(tool, {}, at), tool).toMatchObject({
          action: 'block',
          message: 'The books are open.',
        });
      expect(policy.canAllowTool('web_search')).toBe(false);
    } finally {
      await client.close();
    }
  });

  it('wraps served MCP tools as DiggerTools with readOnly hints, structured outcomes and output tail caps', async () => {
    const client = await connectTurnMcp({ url: mcpUrl, token: 'tok-turn-a' });
    try {
      const tools = mcpToolsFromClient(client);
      const byName = new Map(tools.map((t) => [t.name, t]));

      const readThread = byName.get('mcp__whombat__read_thread');
      const postMessage = byName.get('mcp__whombat__post_message');
      const connCall = byName.get('mcp__whombat__connection_call');
      expect(readThread?.readOnly).toBe(true);
      expect(readThread?.parallelSafe).toBe(true);
      expect(readThread?.eventName).toBe('read_thread');
      expect(readThread?.category).toBe('mcp');
      expect(postMessage?.readOnly).toBe(false);
      expect(postMessage?.parallelSafe).toBe(false);

      const ctx = makeCtx();
      // Large MCP output has outcome.output tail-capped to TOOL_OUTPUT_TAIL.
      const readRes = await readThread?.run({ threadId: 'thr_1' }, ctx);
      expect(readRes?.ok).toBe(true);
      expect((readRes?.outcome.output ?? '').length).toBeLessThanOrEqual(TOOL_OUTPUT_TAIL);

      // pending_approval is ok: true with structured status preserved.
      const pendingRes = await postMessage?.run({ text: 'pending' }, ctx);
      expect(pendingRes?.ok).toBe(true);
      expect(pendingRes?.outcome.structured).toEqual({ status: 'pending_approval', approvalId: 'apr_1' });

      // blocked is ok: false with error: 'denied' and structured status preserved.
      const blockedRes = await postMessage?.run({ text: 'blocked' }, ctx);
      expect(blockedRes?.ok).toBe(false);
      expect(blockedRes?.outcome.error).toBe('denied');
      expect(blockedRes?.outcome.structured).toEqual({ status: 'blocked', reason: 'key is off' });

      // isError: true maps to ok: false, error: 'error'.
      const errRes = await connCall?.run({ action: 'fail' }, ctx);
      expect(errRes?.ok).toBe(false);
      expect(errRes?.outcome.error).toBe('error');

      // Aborted signal returns cancelled without calling the server.
      const abortedController = new AbortController();
      abortedController.abort();
      const beforeAbort = requests.length;
      const cancelledRes = await readThread?.run(
        { threadId: 'thr_cancelled' },
        { ...ctx, signal: abortedController.signal },
      );
      expect(cancelledRes?.ok).toBe(false);
      expect(cancelledRes?.outcome.error).toBe('cancelled');
      expect(requests.length).toBe(beforeAbort);
    } finally {
      await client.close();
    }
  });
});
