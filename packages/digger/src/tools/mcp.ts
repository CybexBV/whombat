/**
 * Per-turn MCP client for Whombat's `/mcp` server (and turn-scoped HTTP MCP servers).
 *
 * Each turn creates its own `@modelcontextprotocol/sdk` Client + StreamableHTTPClientTransport bound
 * to that turn's URL, bearer token and served tool list. The connection is reused across all tool
 * calls within the turn, never shared across turns, and closed cleanly when the turn ends.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { FINANCE_TURN_META, MCP_SERVER_NAME } from '@whombat/core';
import { contentText, jsonObject, makeToolResult } from './output';
import type { DiggerTool, JsonSchema, ToolResult } from './types';

const MAX_TOOL_LIST_PAGES = 50;
const DEFAULT_CALL_TIMEOUT_MS = 300_000;
const TERMINATE_TIMEOUT_MS = 2_000;

export interface TurnMcpTarget {
  url: string;
  /** Bearer token (required for Whombat's `/mcp`; optional for header-authenticated Vault MCP servers). */
  token?: string;
  /** Dispatch id for traceability (never shared across turns). */
  dispatchId?: string;
  /** Lease attempt number for this turn. */
  attempt?: number;
  /** Optional extra static headers for non-Whombat HTTP MCP servers. */
  headers?: Readonly<Record<string, string>>;
}

export interface ConnectTurnMcpOptions {
  clientName?: string;
  clientVersion?: string;
  /** Server logical name (defaults to Whombat's `whombat`). */
  serverName?: string;
  /** Abort signal for the initial connect and tools/list handshake. */
  signal?: AbortSignal;
  /** Default timeout for individual tool calls in milliseconds (default 300,000). */
  callTimeoutMs?: number;
}

export interface McpServedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly readOnlyHint: boolean;
}

export interface McpCallOutcome {
  ok: boolean;
  isError: boolean;
  text: string;
  structured?: Record<string, unknown>;
  /** The answer's `_meta` says the turn has the owner's books in view (`FINANCE_TURN_META`). */
  financeTurn?: true;
}

/** A single-turn MCP client whose credentials, transport and served tool list belong only to that turn. */
export interface TurnMcpClient {
  readonly serverName: string;
  readonly url: string;
  readonly closed: boolean;
  /** Immutable snapshot of the tools this turn was served on connect. */
  readonly servedTools: readonly McpServedTool[];
  /** Calls one of this turn's served tools, reusing the turn's connected MCP client. */
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallOutcome>;
  /** Ends the MCP session (best effort) and closes the transport and client. Idempotent. */
  close(): Promise<void>;
}

function normalizeSchema(raw: unknown): JsonSchema {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    return {
      ...obj,
      type: 'object',
    };
  }
  return { type: 'object', properties: {} };
}

/**
 * Connects a fresh MCP client bound to one turn's URL and bearer token, reads the served tool list
 * once for this turn, and returns a handle that reuses that connection until `close()`.
 */
export async function connectTurnMcp(
  target: TurnMcpTarget,
  options: ConnectTurnMcpOptions = {},
): Promise<TurnMcpClient> {
  if (!target.url?.trim()) throw new Error('Turn MCP target requires a URL.');
  const hasHeaders = Boolean(target.headers && Object.keys(target.headers).length > 0);
  if (!target.token?.trim() && !hasHeaders) {
    throw new Error('Turn MCP target requires a bearer token.');
  }

  const serverName = options.serverName ?? MCP_SERVER_NAME;
  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const client = new Client({
    name: options.clientName ?? 'whombat-digger',
    version: options.clientVersion ?? '0.0.0',
  });
  const headers: Record<string, string> = {
    ...(target.headers ?? {}),
    ...(target.token?.trim() ? { Authorization: `Bearer ${target.token}` } : {}),
  };
  const transport = new StreamableHTTPClientTransport(new URL(target.url), {
    requestInit: { headers },
  });

  await client.connect(transport, options.signal ? { signal: options.signal } : undefined);

  const collected: McpServedTool[] = [];
  const seenNames = new Set<string>();
  try {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const response = await client.listTools(
        cursor ? { cursor } : undefined,
        options.signal ? { signal: options.signal } : undefined,
      );
      for (const tool of response.tools) {
        if (!tool.name || seenNames.has(tool.name)) continue;
        seenNames.add(tool.name);
        collected.push(
          Object.freeze({
            name: tool.name,
            description: tool.description ?? '',
            inputSchema: normalizeSchema(tool.inputSchema),
            readOnlyHint: tool.annotations?.readOnlyHint === true,
          }),
        );
      }
      if (!response.nextCursor) break;
      cursor = response.nextCursor;
    }
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }

  const servedTools: readonly McpServedTool[] = Object.freeze(collected);
  const servedByName = new Map<string, McpServedTool>(servedTools.map((t) => [t.name, t]));
  let closed = false;
  let closingPromise: Promise<void> | null = null;

  return {
    serverName,
    url: target.url,
    get closed() {
      return closed;
    },
    servedTools,

    async call(name, args, signal) {
      if (closed) {
        throw new Error('This turn’s MCP connection is closed.');
      }
      if (!servedByName.has(name)) {
        throw new Error(`Tool '${name}' was not served to this turn.`);
      }
      if (signal?.aborted) {
        throw new Error('Tool call cancelled.');
      }
      const res = await client.callTool({ name, arguments: args }, undefined, {
        ...(signal ? { signal } : {}),
        timeout: callTimeoutMs,
      });
      const isError = res.isError === true;
      const rawStructured =
        typeof res.structuredContent === 'object' &&
        res.structuredContent !== null &&
        !Array.isArray(res.structuredContent)
          ? (res.structuredContent as Record<string, unknown>)
          : undefined;
      const extractedText = contentText(res.content);
      const text = extractedText ?? (rawStructured !== undefined ? JSON.stringify(rawStructured) : '');
      const structured = rawStructured ?? jsonObject(text);
      const ok = !isError && structured?.status !== 'blocked';
      const meta = res._meta as Record<string, unknown> | undefined;
      return {
        ok,
        isError,
        text,
        ...(structured ? { structured } : {}),
        ...(meta?.[FINANCE_TURN_META] === true ? { financeTurn: true as const } : {}),
      };
    },

    close() {
      if (closingPromise) return closingPromise;
      closed = true;
      closingPromise = (async () => {
        try {
          if (transport.sessionId) {
            // Best-effort bounded session teardown; stateless servers reply 405 Method Not Allowed.
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([
              transport.terminateSession().catch(() => {}),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, TERMINATE_TIMEOUT_MS);
                timer.unref?.();
              }),
            ]);
            clearTimeout(timer);
          }
        } finally {
          await client.close().catch(() => {});
          await transport.close().catch(() => {});
        }
      })();
      return closingPromise;
    },
  };
}

export interface McpToolsOptions {
  /**
   * Prefix placed on exposed model/policy tool names (defaults to `mcp__<serverName>__`,
   * e.g. `mcp__whombat__post_message`, matching Whombat's policy patterns).
   */
  namePrefix?: string;
  /**
   * Trust `annotations.readOnlyHint === true` from this MCP server for read-only classification
   * and parallel allowlisting. Defaults to true for Whombat's own MCP server, false for others.
   */
  trustReadOnlyHints?: boolean;
}

/**
 * Wraps every tool in a turn's `TurnMcpClient` as a `DiggerTool` bound to that client.
 * Never shares state across turns; fails cleanly when the turn closes or aborts.
 */
export function mcpToolsFromClient(client: TurnMcpClient, options: McpToolsOptions = {}): DiggerTool[] {
  const isWhombatServer = client.serverName === MCP_SERVER_NAME;
  const prefix = options.namePrefix ?? `mcp__${client.serverName}__`;
  const trustReadOnly = options.trustReadOnlyHints ?? isWhombatServer;

  return client.servedTools.map((tool): DiggerTool => {
    const readOnly = trustReadOnly && tool.readOnlyHint === true;
    const exposedName = `${prefix}${tool.name}`;
    const eventName = isWhombatServer ? tool.name : exposedName;

    return {
      name: exposedName,
      eventName,
      description: tool.description,
      inputSchema: tool.inputSchema,
      category: 'mcp',
      readOnly,
      parallelSafe: readOnly,
      async run(input, ctx): Promise<ToolResult> {
        if (ctx.signal.aborted) {
          return makeToolResult({ ok: false, output: 'Tool call cancelled.', error: 'cancelled' });
        }
        const args =
          typeof input === 'object' && input !== null && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : {};
        try {
          const res = await client.call(tool.name, args, ctx.signal);
          // Whombat says the answer holds the owner's books (a conversation read that showed a Finance answer): the turn
          // keeps to Finance's short list from here, before the model reads it, and its activity to kind and state.
          const financeTurn = isWhombatServer && res.financeTurn === true;
          if (financeTurn) ctx.policy.markPrivate?.();
          const errorKind = !res.ok ? (res.structured?.status === 'blocked' ? 'denied' : 'error') : undefined;
          const result = makeToolResult({
            ok: res.ok,
            output: res.text || (res.ok ? 'ok' : 'MCP tool failed.'),
            ...(errorKind ? { error: errorKind } : {}),
            ...(res.structured ? { structured: res.structured } : {}),
          });
          return financeTurn ? { ...result, outcome: { ...result.outcome, financeTurn: true } } : result;
        } catch (err) {
          if (ctx.signal.aborted) {
            return makeToolResult({ ok: false, output: 'Tool call cancelled.', error: 'cancelled' });
          }
          const msg = err instanceof Error ? err.message : String(err);
          return makeToolResult({
            ok: false,
            output: `Whombat tool '${tool.name}' failed: ${msg}`,
            error: 'error',
          });
        }
      },
    };
  });
}
