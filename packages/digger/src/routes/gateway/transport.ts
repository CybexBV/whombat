/**
 * AI gateway (ChatGPT Responses form) `ModelTransport`: sends OpenAI Responses requests to
 * Whombat's loopback relay (`/ai-gateway/codex/v1/responses`) authenticated only by the per-turn
 * agent token (or pod forwarder placeholder), never touching a person's ChatGPT sign-in.
 */
import { aiGatewayRelayPath } from '@whombat/core';
import { GatewayConfigError } from '../../claude/env.js';
import type { ModelEvent, ModelRequest, ModelTransport } from '../../model/types.js';
import { DEFAULT_OPENAI_TIMEOUT_MS, OpenAiResponsesModelTransport } from '../openai/transport.js';
import { trimTrailingSlashes } from '../shared/transforms.js';

export const CHATGPT_GATEWAY_PATH = `${aiGatewayRelayPath('codex')}/v1`;

export interface ChatGptGatewayValidationInput {
  /** Loopback Whombat relay URL (`http://127.0.0.1:47104/ai-gateway/codex/v1` or `.../ai-gateway/codex`). */
  gatewayBaseUrl: string;
  /** Per-turn relay token (`wat_…`) or pod placeholder (`whombat-pod`). */
  gatewayToken: string;
  /** Forbidden on the gateway route so a personal ChatGPT `auth.json` is never mixed in. */
  profileDir?: string;
  /** Allow non-`/ai-gateway/codex/v1` loopback paths in isolated unit tests only. */
  allowCustomPath?: boolean;
}

export interface ChatGptGatewayTransportOptions extends ChatGptGatewayValidationInput {
  /** Display name of the connected gateway (e.g. `'Fusebox'`), used in error messages. */
  gatewayName?: string;
  /** Extra HTTP headers forwarded to the relay. */
  headers?: Readonly<Record<string, string>>;
  /** Optional session ID forwarded as `prompt_cache_key`. */
  promptCacheKey?: string;
  /** Custom `fetch` implementation (tests). */
  fetch?: typeof globalThis.fetch;
  /** Default request timeout in milliseconds (default `180000`). */
  timeoutMs?: number;
  /** Optional clock override for deterministic Fusebox reset-time calculations in tests. */
  now?: () => number;
}

/**
 * Validates Whombat's ChatGPT AI gateway route configuration: loopback HTTP/HTTPS only,
 * `/ai-gateway/codex/v1` (or `/ai-gateway/codex`, normalized to `/v1`), no credentials or query
 * in the URL, a non-empty turn token, and never mixed with a personal profile directory.
 */
export function validateChatGptGatewayOptions(input: ChatGptGatewayValidationInput): {
  baseUrl: string;
  token: string;
} {
  if (input.profileDir?.trim()) {
    throw new GatewayConfigError(
      'ChatGPT’s AI gateway route requires Whombat’s relay configuration (cannot set a personal profile directory)',
    );
  }
  let target: URL;
  try {
    target = new URL(input.gatewayBaseUrl);
  } catch {
    throw new GatewayConfigError('ChatGPT’s AI gateway route requires Whombat’s relay configuration');
  }
  const host = target.hostname;
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  const normalizedPath = target.pathname.replace(/\/+$/, '');
  const codexBasePath = aiGatewayRelayPath('codex');
  const validPath = input.allowCustomPath
    ? true
    : normalizedPath === CHATGPT_GATEWAY_PATH || normalizedPath === codexBasePath;

  if (
    (target.protocol !== 'http:' && target.protocol !== 'https:') ||
    !isLoopback ||
    !validPath ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  ) {
    throw new GatewayConfigError('ChatGPT’s AI gateway route requires Whombat’s relay configuration');
  }

  const token = input.gatewayToken.trim();
  if (!token) {
    throw new GatewayConfigError('ChatGPT’s AI gateway route has no active turn token');
  }

  const trimmed = trimTrailingSlashes(input.gatewayBaseUrl.trim());
  const baseUrl = !input.allowCustomPath && normalizedPath === codexBasePath ? `${trimmed}/v1` : trimmed;

  return { baseUrl, token };
}

/**
 * ChatGPT AI gateway `ModelTransport`: sends Responses API traffic through Whombat's relay
 * (`/ai-gateway/codex/v1/responses`), keeps fast replies off, suppresses personal subscription
 * rate-limit reporting, and classifies Fusebox 429/503 responses identically to Hermes.
 */
export class ChatGptGatewayModelTransport implements ModelTransport {
  readonly name = 'whombat-chatgpt-gateway';
  readonly baseUrl: string;
  readonly #inner: OpenAiResponsesModelTransport;

  constructor(options: ChatGptGatewayTransportOptions) {
    const validated = validateChatGptGatewayOptions(options);
    this.baseUrl = validated.baseUrl;
    this.#inner = new OpenAiResponsesModelTransport({
      name: this.name,
      providerLabel: options.gatewayName?.trim() || 'AI gateway',
      routeKind: 'chatgpt-gateway',
      apiKey: validated.token,
      baseUrl: validated.baseUrl,
      headers: options.headers,
      promptCacheKey: options.promptCacheKey,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs ?? DEFAULT_OPENAI_TIMEOUT_MS,
      suppressRateLimits: true,
      now: options.now,
    });
  }

  close(): void {
    this.#inner.close();
  }

  stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    return this.#inner.stream(request);
  }
}
