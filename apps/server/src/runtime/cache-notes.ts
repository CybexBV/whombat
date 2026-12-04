/**
 * A resumed chat turn's prompt cache result in the runtime log (PE-12), and a warning when one agent's resumed turns
 * keep missing within their cache's lifetime: something changes the prefix (a prompt, the tools, the history), and it
 * costs the session's whole context on every turn.
 */
import { CACHE_MISS_WARN_AFTER, type CacheJudgement } from '../domain/cache-result';
import type { Logger } from '../services';

export class CacheNotes {
  /** Resumed turns in a row of each agent whose prompt cache missed (PE-12); a hit starts the count over. */
  private readonly misses = new Map<string, number>();

  constructor(private readonly log: () => Logger) {}

  note(row: { id: string; agentId: string }, cache: CacheJudgement): void {
    const fields = {
      dispatchId: row.id,
      agentId: row.agentId,
      cache: cache.result,
      unreadTokens: cache.unreadTokens,
      priorContextTokens: cache.priorContextTokens,
      gapMs: cache.gapMs,
      ttlMs: cache.ttlMs,
    };
    this.log().info(fields, `resumed turn: prompt cache ${cache.result}`);
    if (cache.result === 'hit') this.misses.delete(row.agentId);
    if (cache.result !== 'miss') return;
    const misses = (this.misses.get(row.agentId) ?? 0) + 1;
    this.misses.set(row.agentId, misses);
    if (misses >= CACHE_MISS_WARN_AFTER)
      this.log().warn(
        { ...fields, misses },
        `${misses} resumed turns in a row missed the prompt cache: something changes the prefix (prompt-efficiency.md PE-12)`,
      );
  }
}
