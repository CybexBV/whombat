/**
 * A Finance answer's words stay in the owner's Chat when the assistant says the same words again or someone reacts to
 * it (`turn-post.ts`, the `react` command, `automations/engine/event-facts.ts`): the same words said once Finance came
 * into view are a Finance answer of their own rather than new buttons on a message read beyond the owner's Chat, a
 * reaction's words stay out of the signed event, and neither the answer nor a reaction to it starts an automation.
 * Needs Postgres: turns, messages, activity rows and signed events are rows, and posting goes through the commit
 * pipeline. A card that moves to the end of its thread off a Finance answer stays a Finance answer (`card-move.ts`), and
 * its files go with it as Finance files.
 */
import { attachmentUrl, newId } from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { eventFacts } from '../automations/engine/event-facts';
import { reactToMessage, sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import { attachments, events, messages } from '../db/schema/index';
import { financeSetEnabled } from '../finance/commands/settings';
import { callTool } from '../mcp/server';
import { withToolActivity } from '../runtime/activity-mcp';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { accountOf, agentTokenFor } from '../test/tokens';
import { placeCard } from './card-move';

const t = useTestServer({ seed: true });
const db = () => t.services.db;

beforeAll(async () => {
  expect((await t.commit(IDS.mara, financeSetEnabled, { enabled: true })).status).toBe('ok');
});

/** A turn of Dusty's in a new thread of Mara's Chat, woken by her words. */
async function dustyTurn() {
  const root = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Anything to pay?',
  });
  if (root.status !== 'ok') throw new Error(root.status);
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: root.result.id,
    threadRootId: root.result.id,
    onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
  });
  const auth = { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
  return {
    auth,
    root: root.result.id,
    async reply(text: string) {
      const res = await callTool(t.services, auth, 'reply_in_thread', { messageId: root.result.id, text });
      expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
      const id = (res.structuredContent as { messageId: string }).messageId;
      const [row] = await db().select().from(messages).where(eq(messages.id, id));
      if (!row) throw new Error('no message');
      return row;
    },
    async readBooks() {
      const res = await withToolActivity(t.services, auth, 'finance_overview', {}, () =>
        callTool(t.services, auth, 'finance_overview', {}),
      );
      expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
    },
  };
}

async function reactedEvent(messageId: string) {
  const [event] = await db()
    .select()
    .from(events)
    .where(and(eq(events.type, 'message.reacted'), eq(events.burrowId, t.burrowId)))
    .orderBy(desc(events.seq))
    .limit(1);
  if (!event || (event.payload as { messageId?: string }).messageId !== messageId)
    throw new Error('no reaction event');
  return event;
}

describe('the same words again, once Finance came into view', () => {
  it('posts them as a Finance answer of their own, and the earlier message keeps its buttons', async () => {
    const turn = await dustyTurn();
    const first = await turn.reply('Can you confirm?');
    expect(first.finance).toBe(false);
    await turn.readBooks();

    const again = await turn.reply('Can you confirm?\nREPLIES: Pay the 4.321,00 | Wait');
    expect(again.id).not.toBe(first.id);
    expect(again).toMatchObject({ finance: true, suggestions: ['Pay the 4.321,00', 'Wait'] });
    const [kept] = await db().select().from(messages).where(eq(messages.id, first.id));
    expect(kept).toMatchObject({ finance: false, suggestions: [], more: null });

    // Said once more, the words join the Finance answer as before.
    const third = await turn.reply('Can you confirm?\nREPLIES: Later');
    expect(third.id).toBe(again.id);
  });
});

describe('a reaction to a Finance answer', () => {
  it('is signed without its words, and neither it nor the answer starts an automation', async () => {
    const turn = await dustyTurn();
    await turn.readBooks();
    const answer = await turn.reply('Acme Supplies B.V. is owed 4.321,00.');
    expect(answer.finance).toBe(true);
    const reacted = await t.commit(IDS.mara, reactToMessage, {
      messageId: answer.id,
      value: 'INV-2026-0042',
      on: true,
    });
    expect(reacted.status).toBe('ok');
    const event = await reactedEvent(answer.id);
    expect(event.payload).toEqual({ messageId: answer.id, on: true });
    expect(await eventFacts(db(), event)).toBeNull();
    const [posted] = await db()
      .select()
      .from(events)
      .where(and(eq(events.type, 'message.posted'), eq(events.burrowId, t.burrowId)))
      .orderBy(desc(events.seq))
      .limit(1);
    if (!posted) throw new Error('no posted event');
    expect((posted.payload as { messageId?: string }).messageId).toBe(answer.id);
    expect(await eventFacts(db(), posted)).toBeNull();

    // Any other message's reaction keeps its words, for the automations that listen for it.
    await t.commit(IDS.mara, reactToMessage, { messageId: turn.root, value: 'thanks', on: true });
    expect((await reactedEvent(turn.root)).payload).toMatchObject({ value: 'thanks' });
  });
});

/** A test-only command giving a message's card its news, moving it to the end of its thread when it was buried. */
const cardNews = defineCommand({
  name: 'test_card_news',
  schema: z.object({ messageId: z.string(), text: z.string() }),
  apply: (_tx, ctx, input) =>
    placeCard(ctx, input.messageId, { kind: 'pill', text: input.text, tone: 'ok' }, true),
});

describe('a card moving off a Finance answer', () => {
  it('stays a Finance answer at the end of its thread, whoever moves it', async () => {
    const turn = await dustyTurn();
    await turn.readBooks();
    const answer = await turn.reply('Acme Supplies B.V. is owed 4.321,00.');
    expect(answer.finance).toBe(true);
    // A picture of the assistant's on the answer, linked without the command that would mark it.
    const picture = newId('attachment');
    await db()
      .insert(attachments)
      .values({
        id: picture,
        burrowId: t.burrowId,
        conversationId: IDS.dmDusty,
        name: 'payment-plan.png',
        contentType: 'image/png',
        size: 1,
        state: 'ready',
        url: attachmentUrl('burrow-hq', picture),
        uploadedById: IDS.dusty,
        messageId: answer.id,
      });
    await db()
      .update(messages)
      .set({ card: { kind: 'pill', text: 'Paid 2 of 3', tone: 'ok' }, attachmentIds: [picture] })
      .where(eq(messages.id, answer.id));
    const later = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      threadRootId: turn.root,
      text: 'And the third?',
    });
    expect(later.status).toBe('ok');
    // The card's news comes in outside the turn that made it (the watcher, a person's press): it moves to the end.
    const moved = await t.commit(IDS.mara, cardNews, { messageId: answer.id, text: 'Paid 3 of 3' });
    if (moved.status !== 'ok') throw new Error(moved.status);
    expect(moved.result).not.toBe(answer.id);
    const [row] = await db()
      .select()
      .from(messages)
      .where(eq(messages.id, moved.result ?? ''));
    expect(row).toMatchObject({ finance: true, card: { kind: 'pill', text: 'Paid 3 of 3' } });
    const [file] = await db().select().from(attachments).where(eq(attachments.id, picture));
    expect(file).toMatchObject({ messageId: moved.result, finance: true });
  });
});
