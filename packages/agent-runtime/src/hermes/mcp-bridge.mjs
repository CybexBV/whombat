#!/usr/bin/env node
// Whombat's MCP tools for Hermes (docs/decisions/hermes-engine.md, step 1 interfaces): Hermes's ACP takes only stdio
// MCP servers from its client, so the runner passes this bridge — `node mcp-bridge.mjs <server>/mcp` — with the
// dispatch's agent token in WHOMBAT_MCP_TOKEN. Each JSON-RPC line on stdin is POSTed to Whombat's streamable HTTP
// endpoint (the bearer token, the MCP session id and protocol version the server gave); the answer — JSON, or the
// events of an SSE stream — goes to stdout, one line per message. A request the server can't take is answered with a
// JSON-RPC error, so the client never waits forever. No dependencies: it runs in the task sandbox with Node alone.
//
// An answer whose `_meta` says the turn has the owner's books in view (`FINANCE_TURN_META`, a conversation read that
// showed a Finance answer) first leaves a mark at WHOMBAT_FINANCE_MARK, synchronously, before Hermes gets the answer:
// the plugin's policy reads it before any further tool runs, and the runner's activity keeps kind and state only. An
// answer that can't be marked is held back.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';

const url = process.argv[2];
const token = process.env.WHOMBAT_MCP_TOKEN ?? '';
const financeMark = process.env.WHOMBAT_FINANCE_MARK ?? '';
// `FINANCE_TURN_META` in `@whombat/core` (runner-finance.ts): the bridge has no dependencies.
const FINANCE_TURN_META = 'whombat/financeTurn';
const FINANCE_UNMARKED =
  'Whombat held this answer back: this chat has the owner’s books open, and they couldn’t be kept to it here.';
if (!url) {
  process.stderr.write('usage: mcp-bridge.mjs <url>\n');
  process.exit(2);
}

/** The MCP session the server opened at `initialize`, and the protocol version it chose. */
let session = null;
let protocol = null;
/** Messages wait until the session is known: `initialize` first, everything after it in order of arrival. */
let ready = null;
let closed = false;

const write = (message) => {
  if (!closed) process.stdout.write(`${JSON.stringify(message)}\n`);
};

const errorFor = (message, text, code = -32603) => {
  if (message && message.id !== undefined && message.id !== null && typeof message.method === 'string')
    write({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });
};

function headers() {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(session ? { 'mcp-session-id': session } : {}),
    ...(protocol ? { 'mcp-protocol-version': protocol } : {}),
  };
}

/** The `data:` messages of an SSE body, as they arrive. */
async function relayEvents(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const text = data.join('\n');
    data = [];
    try {
      relay(JSON.parse(text));
    } catch {
      // Not JSON: not a message (a comment or keep-alive the server sent as data).
    }
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl < 0) break;
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (line === '') flush();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
  }
  flush();
}

/** Whether the turn's mark is there (written now when it wasn't): false when it can't be written. */
function markFinance() {
  if (!financeMark) return false;
  try {
    mkdirSync(dirname(financeMark), { recursive: true, mode: 0o700 });
    writeFileSync(financeMark, '', { mode: 0o600, flag: 'a' });
    return true;
  } catch {
    return false;
  }
}

/** One message (or a batch) from the server to the client; the initialize answer names the protocol version. */
function relay(message) {
  for (const m of Array.isArray(message) ? message : [message]) {
    const version = m?.result?.protocolVersion;
    if (typeof version === 'string' && !protocol) protocol = version;
    if (m?.result?._meta?.[FINANCE_TURN_META] === true && !markFinance()) {
      write({
        jsonrpc: '2.0',
        id: m.id,
        result: { content: [{ type: 'text', text: FINANCE_UNMARKED }], isError: true },
      });
      continue;
    }
    write(m);
  }
}

const shutdown = new AbortController();

async function post(message) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(message),
      signal: shutdown.signal,
    });
  } catch (err) {
    if (shutdown.signal.aborted) return;
    errorFor(message, `Whombat’s tools can’t be reached: ${err?.cause?.code ?? err?.message ?? err}`);
    return;
  }
  const sid = res.headers.get('mcp-session-id');
  if (sid && !session) session = sid;
  if (res.status === 202 || res.status === 204) return;
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    let answered = false;
    try {
      const body = JSON.parse(text);
      if (body && body.jsonrpc === '2.0' && body.error && body.id !== undefined) {
        write(body);
        answered = true;
      }
    } catch {
      // Not JSON-RPC: said below.
    }
    if (!answered)
      errorFor(
        message,
        res.status === 401 || res.status === 403
          ? 'Whombat refused this turn’s token.'
          : `Whombat’s tools answered ${res.status}${text ? `: ${text}` : ''}`,
      );
    return;
  }
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/event-stream') && res.body) {
    await relayEvents(res.body);
    return;
  }
  const text = await res.text();
  if (!text.trim()) return;
  try {
    relay(JSON.parse(text));
  } catch {
    errorFor(message, 'Whombat’s tools answered something that isn’t JSON.');
  }
}

const pending = new Set();
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const first = !ready;
  const run = first
    ? post(message)
    : // After the session exists, requests run side by side (a slow tool doesn't hold the next one back).
      ready.then(() => post(message));
  if (first) ready = run.catch(() => {});
  const p = run
    .catch((err) => errorFor(message, String(err?.message ?? err)))
    .finally(() => pending.delete(p));
  pending.add(p);
});
rl.on('close', async () => {
  if (pending.size > 0) {
    let timer;
    await Promise.race([
      Promise.allSettled([...pending]),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          shutdown.abort();
          resolve();
        }, 2000);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (shutdown.signal.aborted) {
      await Promise.allSettled([...pending]);
    }
  }
  closed = true;
  // Ends the server's session, when it keeps one.
  if (session)
    await fetch(url, { method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(2000) }).catch(
      () => {},
    );
  process.exit(0);
});
