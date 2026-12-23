import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../commands/messages';
import { dispatches, messages } from '../db/schema/index';
import { loadMessage } from '../read/messages';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';

const t = useTestServer({ seed: true, app: true });
let mara = '';

beforeAll(async () => {
  mara = (await sessionFor(t.services, IDS.mara)).cookie;
});

const ask = (messageId: string, cookie = mara) =>
  t.api.inject({
    method: 'POST',
    url: `/api/v1/burrows/burrow-hq/messages/${messageId}/more`,
    headers: { cookie },
  });

async function post(authorId: string, input: Record<string, unknown>): Promise<string> {
  const res = await t.commit(authorId, sendMessage, { conversationId: IDS.billing, ...input });
  return (res as { result: { id: string } }).result.id;
}

const expands = (messageId: string) =>
  t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.messageId, messageId), eq(dispatches.trigger, 'expand')));

describe('more detail', () => {
  it('keeps an agent’s offer and drops a person’s', async () => {
    const short = await post(IDS.dusty, { text: 'Use Typeset.', more: 'why not the other two' });
    const [row] = await t.services.db.select().from(messages).where(eq(messages.id, short));
    expect(row?.more).toEqual({ hint: 'why not the other two', requestedById: null, requestedAt: null });

    const own = await post(IDS.mara, { text: 'Thanks', more: 'nothing' });
    const [person] = await t.services.db.select().from(messages).where(eq(messages.id, own));
    expect(person?.more).toBeNull();
    expect((await ask(own)).statusCode).toBe(400);
  });

  it('marks what the More detail turn posts, and nothing else', async () => {
    const short = await post(IDS.dusty, {
      text: 'The disk is nearly full.',
      more: 'which folders take the space',
    });
    expect((await ask(short)).statusCode).toBe(200);
    const [turn] = await expands(short);
    if (!turn) throw new Error('no expand turn queued');
    const detail = await runInDispatchScope(dispatchScopeOf(turn), () =>
      post(IDS.dusty, { text: 'Logs take 40 GB, photos 12 GB.' }),
    );
    expect((await loadMessage(t.services.db, detail, IDS.mara))?.detail).toBe(true);
    expect((await loadMessage(t.services.db, short, IDS.mara))?.detail).toBeUndefined();
  });

  it('marks the answer to a person’s message, and not what the assistant posts by itself', async () => {
    const answerTo = async (turn: { trigger: 'mention' | 'notify'; messageId: string | null }) => {
      const [row] = await t.services.db
        .insert(dispatches)
        .values({
          id: `dsp_fold-${turn.trigger}-${turn.messageId ? 'message' : 'none'}`,
          burrowId: TEST_BURROW_ID,
          agentId: IDS.dusty,
          conversationId: IDS.billing,
          state: 'done',
          createdAt: new Date(),
          ...turn,
        })
        .returning();
      if (!row) throw new Error('no turn');
      const id = await runInDispatchScope(dispatchScopeOf(row), () =>
        post(IDS.dusty, { text: 'Three disks.' }),
      );
      return (await loadMessage(t.services.db, id, IDS.mara))?.detail;
    };
    const question = await post(IDS.mara, { text: 'Which disks are nearly full?' });
    const own = await post(IDS.dusty, { text: 'I looked at the disks.' });
    expect(await answerTo({ trigger: 'mention', messageId: question })).toBe(true);
    expect(await answerTo({ trigger: 'notify', messageId: own })).toBeUndefined();
    expect(await answerTo({ trigger: 'notify', messageId: null })).toBeUndefined();
  });
});
