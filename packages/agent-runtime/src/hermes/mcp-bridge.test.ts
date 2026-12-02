import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { FINANCE_TURN_META } from '@whombat/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HERMES_MCP_BRIDGE } from './provider';

/** A streamable HTTP MCP endpoint: JSON for `initialize`, SSE for `tools/call`, 202 for notifications. */
const seen: { method: string; auth?: string; session?: string; version?: string }[] = [];
const server = createServer(async (req: IncomingMessage, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (req.method === 'DELETE') {
    seen.push({
      method: 'DELETE',
      ...(req.headers['mcp-session-id'] ? { session: String(req.headers['mcp-session-id']) } : {}),
    });
    res.writeHead(200).end();
    return;
  }
  const m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  seen.push({
    method: m.method ?? 'response',
    ...(req.headers.authorization ? { auth: req.headers.authorization } : {}),
    ...(req.headers['mcp-session-id'] ? { session: String(req.headers['mcp-session-id']) } : {}),
    ...(req.headers['mcp-protocol-version'] ? { version: String(req.headers['mcp-protocol-version']) } : {}),
  });
  if (req.headers.authorization !== 'Bearer tok') {
    res.writeHead(401).end('no');
    return;
  }
  if (m.id === undefined) {
    res.writeHead(202).end();
    return;
  }
  if (m.method === 'initialize') {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: m.id,
        result: { protocolVersion: '2025-11-25', capabilities: {} },
      }),
    );
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(
    `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`,
  );
  // A conversation read that showed a Finance answer: Whombat says so in `_meta`.
  const result =
    m.params?.name === 'read_conversation'
      ? { content: [{ type: 'text', text: 'Owed: €4.321,00' }], _meta: { [FINANCE_TURN_META]: true } }
      : { content: [{ type: 'text', text: 'ok' }] };
  res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
});
let url = '';
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
afterAll(() => server.close());

/** Runs the bridge, writes `messages`, and collects what it answered until `count` messages came back. */
async function bridge(
  token: string,
  messages: unknown[],
  count: number,
  options: { env?: Record<string, string>; onLine?: (m: Record<string, unknown>) => void } = {},
): Promise<Record<string, unknown>[]> {
  const child = spawn(process.execPath, [HERMES_MCP_BRIDGE, url], {
    env: { PATH: process.env.PATH, WHOMBAT_MCP_TOKEN: token, ...options.env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const out: Record<string, unknown>[] = [];
  const lines = createInterface({ input: child.stdout });
  const done = new Promise<void>((resolve) => {
    lines.on('line', (l) => {
      const m = JSON.parse(l);
      options.onLine?.(m);
      out.push(m);
      if (out.length >= count) resolve();
    });
  });
  for (const m of messages) child.stdin.write(`${JSON.stringify(m)}\n`);
  await done;
  child.stdin.end();
  await new Promise((r) => child.once('exit', r));
  return out;
}

describe('the MCP bridge (stdio ↔ streamable HTTP)', () => {
  it('relays JSON and SSE answers, with the token, the session and the protocol version after initialize', async () => {
    seen.length = 0;
    const out = await bridge(
      'tok',
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-07-28' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_status', arguments: {} } },
      ],
      3,
    );
    expect(out.map((m) => m.id ?? m.method)).toEqual([1, 'notifications/progress', 2]);
    expect(seen.find((s) => s.method === 'tools/call')).toMatchObject({
      auth: 'Bearer tok',
      session: 'sess-1',
      version: '2025-11-25',
    });
    expect(seen.some((s) => s.method === 'DELETE' && s.session === 'sess-1')).toBe(true);
  });

  it('marks the turn before it hands on an answer that shows the owner’s books, and holds back one it can’t mark', async () => {
    const read = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-07-28' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_conversation', arguments: {} } },
    ];
    const mark = join(await mkdtemp(join(tmpdir(), 'bridge-')), 'whombat-finance', 'dsp_1');
    let markedFirst: boolean | undefined;
    const out = await bridge('tok', read, 3, {
      env: { WHOMBAT_FINANCE_MARK: mark },
      onLine: (m) => {
        if (m.id === 2) markedFirst = existsSync(mark);
      },
    });
    expect(out.find((m) => m.id === 2)).toMatchObject({ result: { _meta: { [FINANCE_TURN_META]: true } } });
    expect(markedFirst).toBe(true);

    // Nowhere to leave the mark: the answer never reaches Hermes.
    const held = (await bridge('tok', read, 3)).find((m) => m.id === 2);
    expect(held).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(held)).not.toContain('4.321');
  });

  it('a refused token is a JSON-RPC error for the request, never a hang', async () => {
    const out = await bridge('wrong', [{ jsonrpc: '2.0', id: 7, method: 'initialize', params: {} }], 1);
    expect(out[0]).toMatchObject({ id: 7, error: { code: -32603 } });
  });
});
