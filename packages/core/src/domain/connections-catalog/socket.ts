/**
 * A socket connection's methods (0.97, CT-472; CM-14, CM-16): which only read, which stream, which are never sent, and
 * the `call` tool that sends one. Kept apart from the catalog's main module, which re-exports them.
 */
import type { JsonObject } from '../common.js';
import {
  type CatalogEntry,
  type ConnectionToolAccess,
  SOCKET_STREAM_SECONDS_DEFAULT,
  SOCKET_STREAM_SECONDS_MAX,
  SOCKET_TOOL_NAME,
} from './shared.js';

function wholeName(patterns: readonly string[], method: string): boolean {
  return patterns.some((p) => new RegExp(`^(?:${p})$`, 'i').test(method));
}

/** Whether a socket method only reads (CM-14): it matches one of the entry's `reads`; anything else is a write. */
export function socketReads(entry: CatalogEntry, method: string): boolean {
  return entry.socket !== null && !socketRefused(entry, method) && wholeName(entry.socket.reads, method);
}

/** Whether a socket method streams events until its result (ESPHome's `devices/logs`), read for `seconds`. */
export function socketStreams(entry: CatalogEntry, method: string): boolean {
  return entry.socket !== null && wholeName(entry.socket.streams, method);
}

/** Whether a socket method is never sent (CM-16): signing in again, subscriptions that never end, internals. */
export function socketRefused(entry: CatalogEntry, method: string): boolean {
  return entry.socket === null || wholeName(entry.socket.refused, method);
}

/** What an agent hears for a socket method Whombat never sends (CM-16). */
export function socketRefusedText(method: string, connectionLabel: string): string {
  return `${method} can’t be called through ${connectionLabel}: Whombat signs in itself, and calls that never end aren’t sent.`;
}

/**
 * The `call` tool's definition on a socket connection (CT-472; stored and hashed like any tool): one method of the
 * service's API at the connection's address, its reads and streams named so the agent knows what runs at once.
 */
export function socketToolDef(
  entry: CatalogEntry,
  baseUrl: string,
): { name: string; description: string; inputSchema: JsonObject; access: ConnectionToolAccess } {
  const spec = entry.socket;
  const what = spec?.dialect === 'esphome' ? 'command' : 'JSON-RPC method';
  const params: JsonObject =
    spec?.dialect === 'esphome'
      ? { type: 'object', description: 'The command’s args, as an object' }
      : {
          description: 'The method’s params: an array (positional, the usual) or an object',
          anyOf: [{ type: 'array' }, { type: 'object' }],
        };
  const description = [
    `One ${what} of ${entry.name} at ${baseUrl}, over its WebSocket API; Whombat signs in.`,
    // The reads are patterns; the guide names them in words, so the description doesn't spell out regular expressions.
    'Reads, as the guide names them, run at once; other methods follow this tool’s setting.',
    spec?.streams.length
      ? `Streams (${spec.streams.map((r) => r.replace(/\\/g, '')).join(', ')}) are read for seconds (default ${SOCKET_STREAM_SECONDS_DEFAULT}, at most ${SOCKET_STREAM_SECONDS_MAX}).`
      : '',
    'JSON answers up to 64 KB.',
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 1000);
  const inputSchema: JsonObject = {
    type: 'object',
    properties: {
      method: { type: 'string', description: `The ${what}’s name` },
      params,
      seconds: {
        type: 'integer',
        minimum: 1,
        maximum: SOCKET_STREAM_SECONDS_MAX,
        description: `Only for a streaming method: how long to read its events (default ${SOCKET_STREAM_SECONDS_DEFAULT})`,
      },
    },
    required: ['method'],
    additionalProperties: false,
  };
  return { name: SOCKET_TOOL_NAME, description, inputSchema, access: 'write' };
}
