/**
 * What a turn reads (docs/decisions/one-person.md OP-17, OP-S71; outsiders-turns.md OT-01, OT-04): the person's turn
 * reads any room of the burrow and searches them; an outsiders' turn (queued for nobody) reads no plan or canvas and
 * never gets a room's window, so what strangers send can't pull the person's rooms into its answer. Its thread-only
 * reads and replies are in outsiders.int.test.ts.
 */
import { and, eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createCanvas } from '../commands/content';
import { sendMessage } from '../commands/messages';
import { canvases, dispatches } from '../db/schema/index';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { mcpClient, type TestMcp } from '../test/mcp';
import { makeRoom } from '../test/rooms';
import { agentTokenFor } from '../test/tokens';

const t = useTestServer({ seed: true, listen: true });
const clients: TestMcp[] = [];
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => {});
});

async function as(conversationId: string, options: { outside?: boolean } = {}) {
  const { token, dispatchId } = await agentTokenFor(
    t.services,
    t.burrowId,
    IDS.dusty,
    conversationId,
    options.outside ? { onBehalfOfAccountId: null, threadRootId: null } : {},
  );
  const mcp = await mcpClient(t.baseUrl, token);
  clients.push(mcp);
  return Object.assign(mcp, { dispatchId });
}

const WORD = 'wombatpagerSECRET';

describe('what a turn reads', () => {
  it('the person’s turn reads and searches another room of the burrow', async () => {
    await t.services.pipeline.commit(
      sendMessage,
      {
        conversationId: IDS.incidents,
        text: `Root cause ${WORD}: the signing key leaked in the deploy log.`,
      },
      { burrowId: t.burrowId, actorId: IDS.mara },
    );
    const dusty = await as(IDS.billing);
    const read = await dusty.call('read_conversation', { conversationId: IDS.incidents, limit: 20 });
    expect(read.body.status).toBe('ok');
    expect(JSON.stringify(read.body)).toContain(WORD);
    // The search index catches up with the message in the background.
    await vi.waitFor(
      async () => {
        const search = await dusty.call('search', { query: WORD, limit: 20 });
        expect(search.body.status).toBe('ok');
        expect(JSON.stringify(search.body.results)).toContain(WORD);
      },
      { timeout: 5_000, interval: 100 },
    );
  });

  it('an outsiders’ turn reads no plan or canvas, of another room or without one', async () => {
    const outside = await as(IDS.general, { outside: true });
    // The seeded plan and its canvas are in #billing-v2.
    expect((await outside.call('plan_read', { planId: 'pln_invoice-pdf' })).body).toMatchObject({
      error: { code: 'forbidden' },
    });
    expect((await outside.call('canvas_read', { canvas: 'invoice-pdf-export-plan' })).body).toMatchObject({
      error: { code: 'forbidden' },
    });
    const made = await t.services.pipeline.commit(
      createCanvas,
      { title: 'Burrow notes', markdown: `Notes ${WORD}` },
      { burrowId: t.burrowId, actorId: IDS.mara },
    );
    expect(made.status).toBe('ok');
    const [roomless] = await t.services.db
      .select({ slug: canvases.slug })
      .from(canvases)
      .where(and(eq(canvases.burrowId, t.burrowId), eq(canvases.title, 'Burrow notes')));
    const read = await outside.call('canvas_read', { canvas: roomless?.slug ?? '' });
    expect(read.body).toMatchObject({ error: { code: 'forbidden' } });
    expect(JSON.stringify(read.body)).not.toContain(WORD);
    // The person's turn reads it.
    const mine = await as(IDS.general);
    expect((await mine.call('canvas_read', { canvas: roomless?.slug ?? '' })).body).toMatchObject({
      status: 'ok',
    });
  });

  it('an outsiders’ turn never gets the room’s window, even in a pull request’s room', async () => {
    const room = await makeRoom(t.services, t.burrowId, 'feat/outside-window');
    await t.services.pipeline.commit(
      sendMessage,
      { conversationId: room, text: `Earlier: ${WORD}` },
      { burrowId: t.burrowId, actorId: IDS.mara },
    );
    const window = async (outside: boolean) => {
      const { dispatchId } = await agentTokenFor(
        t.services,
        t.burrowId,
        IDS.dusty,
        room,
        outside ? { onBehalfOfAccountId: null } : {},
      );
      const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
      if (!row) throw new Error('no dispatch');
      return (await buildDispatchContext(t.services, row)).window;
    };
    expect(JSON.stringify(await window(false))).toContain(WORD);
    expect(await window(true)).toEqual([]);
  });
});
