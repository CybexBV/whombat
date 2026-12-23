/**
 * Built-in `web_search` tool for Digger backed by the turn's Brave Search API key
 * (`turn.start.braveApiKey`), matching Whombat's `whombat-brave` Hermes backend.
 *
 * - Read-only and parallel-safe when the turn policy allows it directly; searches that start together go out at the
 *   pace the key allows (`SearchPace`), and one Brave turns away for that is tried again.
 * - Gated by `web.browse` keyed asks through `ToolRegistry` when policy is set to Ask.
 * - Omitted from the turn's tool list when no valid Brave API key is provided (`createWebSearchTool`
 *   returns null, `webSearchToolsForTurn` returns `[]`).
 * - Never reads ambient environment variables and never leaks the API key into tool outputs or errors.
 */
import { SEARCH_RETRIES, SearchPace } from '@whombat/core';
import { makeToolResult } from './output';
import type { DiggerTool, ToolResult } from './types';

/** Brave Search Data-for-Search web endpoint (same as Whombat's `whombat-brave` backend). */
export const BRAVE_SEARCH_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';

/** Default number of results requested when the caller omits `limit`. */
export const DEFAULT_WEB_SEARCH_LIMIT = 5;

/** Brave Search API hard cap on `count`. */
export const MAX_WEB_SEARCH_LIMIT = 20;

/** Default request timeout in milliseconds (matches Whombat's Brave search timeout). */
export const DEFAULT_WEB_SEARCH_TIMEOUT_MS = 15_000;

/** Maximum length accepted for a Brave Search API key. */
export const BRAVE_KEY_MAX = 200;

/** Upper bound on response body size read from Brave Search (2 MiB). */
const MAX_BRAVE_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Conservative cap keeping `outcome.structured` well inside the wire protocol's 64 KiB bound. */
const MAX_STRUCTURED_BYTES = 60_000;

export interface WebSearchHit {
  title: string;
  url: string;
  description: string;
  /** 1-based result rank matching `whombat-brave`'s `titled_rows` contract. */
  position: number;
}

export interface WebSearchSuccessPayload {
  success: true;
  data: {
    web: WebSearchHit[];
  };
}

export interface WebSearchFailurePayload {
  success: false;
  error: string;
}

export interface WebSearchToolOptions {
  /** Turn-scoped Brave Search API key from `turn.start.braveApiKey`; absent/invalid disables the tool. */
  braveApiKey?: string | null;
  /** Endpoint override for tests against a local fake Brave server. */
  endpoint?: string;
  /** Request timeout in milliseconds (default 15,000). */
  timeoutMs?: number;
  /** Optional `fetch` override (defaults to global `fetch`). */
  fetchImpl?: typeof fetch;
  /** The key's pace (default: the engine's own, shared by every turn). Tests pass one that never waits. */
  pace?: SearchPace;
  /** Waits (tests replace it); ends early when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Every turn's searches share the key's limit, so they share its pace. */
const enginePace = new SearchPace();

function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Obj) : null;
}

/**
 * Validates and trims a turn's Brave API key, matching `whombat_hermes/web_search.py`:
 * non-empty, at most 200 characters, printable, and containing no whitespace.
 */
export function normalizeBraveApiKey(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > BRAVE_KEY_MAX) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return null;
  }
  if (/\s/.test(trimmed)) return null;
  return trimmed;
}

function clampLimit(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(1, Math.min(MAX_WEB_SEARCH_LIMIT, Math.floor(raw)));
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(1, Math.min(MAX_WEB_SEARCH_LIMIT, Math.floor(parsed)));
    }
  }
  return DEFAULT_WEB_SEARCH_LIMIT;
}

function scrubKey(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join('[REDACTED]') : text;
}

function plainHttpError(status: number): string {
  if (status === 401 || status === 403 || status === 422) {
    return 'Web search failed: Brave Search rejected the API key. Check the key in Whombat’s settings.';
  }
  if (status === 402) {
    return 'Web search failed: the Brave Search account has no search credit left.';
  }
  if (status === 429) {
    return 'Web search is temporarily rate-limited by Brave Search. Try again in a moment.';
  }
  if (status >= 500 && status <= 599) {
    return 'Web search is temporarily unavailable because Brave Search had a server error. Try again in a moment.';
  }
  if (status >= 300 && status < 400) {
    return 'Web search failed: Brave Search returned an unexpected redirect.';
  }
  return `Web search failed: Brave Search returned an unexpected error (HTTP ${status}).`;
}

function failResult(
  message: string,
  apiKey: string,
  error: 'error' | 'denied' | 'cancelled' = 'error',
): ToolResult {
  const safe = scrubKey(message, apiKey);
  const structured: WebSearchFailurePayload = { success: false, error: safe };
  return makeToolResult({
    ok: false,
    output: safe,
    error,
    structured: structured as unknown as Record<string, unknown>,
  });
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false };
    return { ok: true, text };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return { ok: true, text: Buffer.concat(chunks, totalBytes).toString('utf8') };
}

function normalizeHits(data: Obj, limit: number): WebSearchHit[] {
  const web = asObject(data.web);
  const rawResults = Array.isArray(web?.results) ? web.results : [];
  const hits: WebSearchHit[] = [];
  for (let i = 0; i < rawResults.length && hits.length < limit; i += 1) {
    const row = asObject(rawResults[i]);
    if (!row) continue;
    const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
    hits.push({
      title: str(row.title),
      url: str(row.url),
      description: str(row.description),
      position: hits.length + 1,
    });
  }
  return hits;
}

/**
 * Creates Digger's `web_search` tool bound to the turn's Brave API key.
 * Returns `null` when no valid key is present so the caller omits the tool from the turn's list.
 */
export function createWebSearchTool(options: WebSearchToolOptions): DiggerTool | null {
  const apiKey = normalizeBraveApiKey(options.braveApiKey);
  if (!apiKey) return null;

  const endpoint = options.endpoint ?? BRAVE_SEARCH_ENDPOINT;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_WEB_SEARCH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const pace = options.pace ?? enginePace;
  const sleep = options.sleep ?? sleepUnlessAborted;

  /** One try: its own time limit, counted from when it goes out and not while it waits its turn. */
  const once = async (
    url: URL,
    limit: number,
    signal: AbortSignal,
    lastTry: boolean,
  ): Promise<ToolResult | number> => {
    const controller = new AbortController();
    let timedOut = false;
    const onOuterAbort = () => controller.abort();
    signal.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();

    try {
      const response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers: {
          'X-Subscription-Token': apiKey,
          Accept: 'application/json',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      const header = (name: string) => response.headers.get(name);
      pace.learn(header);
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => {});
        // Too many a second: the caller waits this long and tries again.
        const again = response.status === 429 && !lastTry ? pace.retryMs(header) : null;
        if (again !== null) return again;
        return failResult(plainHttpError(response.status), apiKey, 'error');
      }

      const body = await readBoundedText(response, MAX_BRAVE_RESPONSE_BYTES);
      if (!body.ok) {
        return failResult(
          'Web search received a response from Brave Search that was too large to read.',
          apiKey,
          'error',
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(body.text);
      } catch {
        return failResult('Web search received an unreadable response from Brave Search.', apiKey, 'error');
      }

      const data = asObject(parsed);
      if (!data) {
        return failResult('Web search received an unreadable response from Brave Search.', apiKey, 'error');
      }

      const payload: WebSearchSuccessPayload = {
        success: true,
        data: {
          web: normalizeHits(data, limit),
        },
      };
      const output = JSON.stringify(payload, null, 2);
      const includeStructured = Buffer.byteLength(output, 'utf8') <= MAX_STRUCTURED_BYTES;
      return makeToolResult({
        ok: true,
        output,
        ...(includeStructured ? { structured: payload as unknown as Record<string, unknown> } : {}),
      });
    } catch {
      if (signal.aborted) {
        return failResult('Web search was cancelled.', apiKey, 'cancelled');
      }
      if (timedOut) {
        return failResult(
          'Web search timed out waiting for Brave Search. Try again in a moment.',
          apiKey,
          'error',
        );
      }
      return failResult(
        'Web search couldn’t reach Brave Search. Check the connection and try again.',
        apiKey,
        'error',
      );
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onOuterAbort);
    }
  };

  return {
    name: 'web_search',
    description:
      'Search the web with Brave Search: returns titles, URLs and snippets (5 by default, up to 20). Operators such as site:example.com, filetype:pdf, intitle:word, -term and "exact phrase" are passed through to Brave Search.',
    category: 'web',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'The search query to look up on the web. You may include operators such as site:example.com, filetype:pdf, intitle:word, -term, or "exact phrase".',
        },
        limit: {
          type: 'integer',
          description: `Maximum number of results to return (default ${DEFAULT_WEB_SEARCH_LIMIT}, max ${MAX_WEB_SEARCH_LIMIT}).`,
          minimum: 1,
          maximum: MAX_WEB_SEARCH_LIMIT,
          default: DEFAULT_WEB_SEARCH_LIMIT,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },

    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return failResult('Web search was cancelled.', apiKey, 'cancelled');
      }
      if (!ctx.network) {
        return failResult(
          'Web search isn’t available because this turn has no network access.',
          apiKey,
          'denied',
        );
      }

      const args = asObject(input) ?? {};
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) {
        return failResult('Please provide a search query.', apiKey, 'error');
      }
      const limit = clampLimit(args.limit);

      let url: URL;
      try {
        url = new URL(endpoint);
      } catch {
        return failResult('Web search is misconfigured on this Whombat.', apiKey, 'error');
      }
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(limit));

      for (let tries = 0; ; tries += 1) {
        await sleep(pace.reserve(Date.now()), ctx.signal);
        if (ctx.signal.aborted) return failResult('Web search was cancelled.', apiKey, 'cancelled');
        const result = await once(url, limit, ctx.signal, tries >= SEARCH_RETRIES);
        if (typeof result !== 'number') return result;
        await sleep(result, ctx.signal);
      }
    },
  };
}

/**
 * Convenience helper returning `[web_search]` when the turn carries a valid Brave key, or `[]`
 * when absent so it can be spread directly into `createTurnRegistry({ extra: [...] })`.
 */
export function webSearchToolsForTurn(options: WebSearchToolOptions): DiggerTool[] {
  const tool = createWebSearchTool(options);
  return tool ? [tool] : [];
}
