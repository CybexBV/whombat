/**
 * Brave Search's limit per second, kept by waiting instead of by failing. A key on Brave's free credit takes one search a
 * second, and an agent asks several at once: started together, half of them were refused. Pure: it hands out how long to
 * wait, the caller waits. One `SearchPace` per process, as a Whombat has one key; what another process asks meanwhile is
 * met by the retry (`retryMs`).
 */

/** Until Brave says what the key takes: one search a second, with a little room for the clock. */
const DEFAULT_GAP_MS = 1_050;
/** A refusal asks for a second or two; anything longer is a used-up month, which no wait here helps. */
const RETRY_MAX_MS = 5_000;
/** How often a refused search is tried again. */
export const SEARCH_RETRIES = 2;

/** A header's value by name; null when it isn't there. */
export type HeaderReader = (name: string) => string | null | undefined;

const numbers = (raw: string | null | undefined): number[] =>
  (raw ?? '')
    .split(',')
    .map((part) => Number.parseFloat(part.trim()))
    .filter((n) => Number.isFinite(n));

export class SearchPace {
  #gapMs: number;
  #nextAt = 0;

  constructor(gapMs = DEFAULT_GAP_MS) {
    this.#gapMs = gapMs;
  }

  /** Takes the next free moment for a search and says how long to wait for it. */
  reserve(nowMs: number): number {
    const at = Math.max(nowMs, this.#nextAt);
    this.#nextAt = at + this.#gapMs;
    return at - nowMs;
  }

  /**
   * Learns the key's own limit from an answer: `X-RateLimit-Policy: 20;w=1, 0;w=2592000` allows 20 a second. An answer
   * without it changes nothing.
   */
  learn(header: HeaderReader): void {
    for (const part of (header('x-ratelimit-policy') ?? '').split(',')) {
      const m = /^\s*(\d+)\s*;\s*w=1\s*$/.exec(part);
      if (m && Number(m[1]) > 0) this.#gapMs = DEFAULT_GAP_MS / Number(m[1]);
    }
  }

  /**
   * How long to wait before trying a refused (429) search again, or null when a wait won't help: the month's searches
   * are used up (the second of Brave's limits), or it asks for more than a few seconds.
   */
  retryMs(header: HeaderReader): number | null {
    const [, monthLeft] = numbers(header('x-ratelimit-remaining'));
    const [, monthLimit] = numbers(header('x-ratelimit-limit'));
    // A limit of 0 means none.
    if (monthLeft === 0 && monthLimit !== 0) return null;
    const asked = numbers(header('retry-after'))[0] ?? numbers(header('x-ratelimit-reset'))[0] ?? 1;
    const ms = Math.max(asked, 1) * 1_000 + 50;
    return ms <= RETRY_MAX_MS ? ms : null;
  }
}
