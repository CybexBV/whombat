/**
 * A waiting claim needs no 500 ms re-check (docs/decisions/server-efficiency.md SV-03): with the default 5 s safety
 * re-check, a new turn and a turn that frees its (agent, conversation) slot both reach a waiting runner at once,
 * because every dispatch change wakes the long-poll.
 */
import { topics } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { sendMessage } from '../commands/messages';
import { dispatches } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';

const t = useTestServer({ seed: true });
const RUNNER = 'rnr_wake';

const WAIT_MS = 4_000;
/** Well before the claim's own end, when it finds the turn by itself: only a wake gets it there. */
const AT_ONCE_MS = 3_000;
const claim = () => t.services.runtime.claim({ runnerId: RUNNER, providers: ['claude'], waitMs: WAIT_MS });

async function mention(text: string): Promise<string> {
  const res = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.incidents, text });
  if (res.status !== 'ok') throw new Error('send failed');
  const [d] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, res.result.id));
  if (!d) throw new Error('no dispatch');
  return d.id;
}

describe('the claim long-poll is woken, not polled (SV-03)', () => {
  it('leaves a waiting claim alone when the runner refreshes its typing indicator', () => {
    const wake = vi.spyOn(t.services.runtime, 'wake');
    const at = t.services.clock().toISOString();
    try {
      t.services.bus.publish({
        topic: topics.conversation(IDS.incidents),
        event: {
          type: 'typing',
          conversationId: IDS.incidents,
          principalId: IDS.dusty,
          threadRootId: null,
          active: true,
          expiresAt: at,
        },
        at,
        eventId: null,
        outboxId: null,
      });
      expect(wake).not.toHaveBeenCalled();
    } finally {
      wake.mockRestore();
    }
  });

  it('hands a waiting runner a new turn at once', async () => {
    // The default re-check doesn't come round within the wait, so a turn found in time was woken for.
    expect(t.services.runtime.options.pollMs).toBeGreaterThan(WAIT_MS);
    const waiting = claim();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = performance.now();
    const id = await mention('@Dusty is 8812 settled?');
    const ctx = await waiting;
    expect(ctx?.dispatch.id).toBe(id);
    expect(performance.now() - started).toBeLessThan(AT_ONCE_MS);
  });

  it('hands it the next turn of the same agent and room as soon as the one before ends', async () => {
    const [first] = await t.services.db.select().from(dispatches).where(eq(dispatches.state, 'claimed'));
    if (!first) throw new Error('nothing claimed');
    const second = await mention('@Dusty and 8813?');
    // Held back while Dusty's turn here runs.
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toBeNull();
    const waiting = claim();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ended = performance.now();
    await t.services.runtime.complete(first.id, {
      outcome: 'done',
      runnerId: RUNNER,
      attempt: first.attempts,
    });
    const ctx = await waiting;
    expect(ctx?.dispatch.id).toBe(second);
    expect(performance.now() - ended).toBeLessThan(AT_ONCE_MS);
  }, 15_000);
});
