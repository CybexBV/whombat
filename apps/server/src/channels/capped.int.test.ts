/**
 * A member's turn in a channel (docs/decisions/members-channels.md): it is the owner's turn, it knows who
 * asked, and an `ask` member's is capped — every key the agent holds at Go ahead asks the owner first, except the keys
 * that only look, in the commit pipeline and in the turn's own keys; what it queues stays capped; and only the owner
 * answers the card. The automatic settle round covers channels too. Needs Postgres: grants, dispatches, approvals and
 * the turn's context are read from the database.
 */
import { DispatchContext, type RealtimeEvent, topics } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { settleRound } from '../chats/settle';
import { decideApproval } from '../commands/approvals';
import { sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import { approvals, dispatches, messages } from '../db/schema/index';
import { enqueueDispatches } from '../domain/dispatch';
import { loadGrants } from '../read/principals';
import { memberMayReceive } from '../realtime/hub';
import { buildDispatchContext } from '../runtime/context';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS } from '../seed/test-world';
import { grantKey } from '../test/grants';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { createChannel } from './commands';
import { addTestMember } from './testing';

const t = useTestServer({ seed: true, app: true });
let ask: string;
let channelId: string;

/** A change behind “Write canvases”: what the keys engine decides for it is the point. */
const writeSomething = defineCommand({
  name: 'test_capped_write',
  schema: z.object({}),
  requiredKey: () => ({ keyId: 'canvas.write', attempt: 'write a canvas', where: null }),
  async apply() {
    return { done: true };
  },
});

async function post(authorId: string, text: string, threadRootId?: string) {
  const res = await t.commit(authorId, sendMessage, {
    conversationId: channelId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id as string;
}

async function turnFor(messageId: string) {
  const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, messageId));
  if (!row) throw new Error('no turn');
  return row;
}

beforeAll(async () => {
  ask = await addTestMember(t, 'Noor', 'ask', IDS.mara);
  await grantKey(t, IDS.dusty, 'canvas.write', 'can');
  await grantKey(t, IDS.dusty, 'mail.read', 'can');
  await grantKey(t, IDS.dusty, 'browser.use', 'can');
  const made = await t.commit(IDS.mara, createChannel, { name: 'general' });
  if (made.status !== 'ok') throw new Error('no channel');
  channelId = made.result.conversationId;
  t.services.push.control = async () => {};
});

describe('a capped turn', () => {
  it('asks the owner for every change but lets it look', async () => {
    const turn = await turnFor(await post(ask, '@Dusty please tidy the canvas'));
    expect(turn).toMatchObject({ capped: true, askedById: ask });
    const scope = dispatchScopeOf(turn);

    const held = await runInDispatchScope(scope, () => loadGrants(t.services.db, IDS.dusty));
    const tier = (key: string) => held.find((g) => g.keyId === key)?.tier;
    expect([tier('canvas.write'), tier('browser.use'), tier('mail.read'), tier('web.browse')]).toEqual([
      'ask',
      'ask',
      'can',
      'can',
    ]);
    // Read as they are kept for code that writes them back.
    const stored = await runInDispatchScope(scope, () =>
      loadGrants(t.services.db, IDS.dusty, { asStored: true }),
    );
    expect(stored.find((g) => g.keyId === 'canvas.write')?.tier).toBe('can');

    const capped = await runInDispatchScope(scope, () => t.commit(IDS.dusty, writeSomething, {}));
    expect(capped.status).toBe('pending_approval');
    const free = await t.commit(IDS.dusty, writeSomething, {});
    expect(free.status).toBe('ok');

    // The card waits in the thread the member asked in, and only the owner answers it.
    if (capped.status !== 'pending_approval') throw new Error('no card');
    const [card] = await t.services.db
      .select({ conversationId: approvals.conversationId, threadRootId: messages.threadRootId })
      .from(approvals)
      .innerJoin(messages, eq(messages.id, approvals.messageId))
      .where(and(eq(approvals.burrowId, t.burrowId), eq(approvals.number, capped.approvalNumber)));
    expect(card).toEqual({ conversationId: channelId, threadRootId: turn.threadRootId });
    expect(turn.threadRootId).toBeTruthy();
    const { cookie } = await sessionFor(t.services, ask);
    const refused = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/approvals/${capped.approvalNumber}/decide`,
      headers: { cookie },
      payload: { decision: 'approve' },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { details: { code: 'owner_only' } } });
  });

  it('tells the turn who asked, with its keys capped', async () => {
    const turn = await turnFor(await post(ask, '@Dusty what is on my calendar?'));
    const ctx = DispatchContext.parse(await buildDispatchContext(t.services, turn));
    expect(ctx.askedBy).toMatchObject({ id: ask, name: 'Noor', access: 'ask', capped: true });
    expect(ctx.agent.keys.can.map((k) => k.id)).not.toContain('canvas.write');
    expect(ctx.agent.keys.ask.map((k) => k.id)).toContain('canvas.write');
    expect(ctx.conversation.kind).toBe('channel');
    // It is still the owner's turn.
    expect(ctx.onBehalfOf?.person.id).toBe(IDS.mara);

    const own = await turnFor(await post(IDS.mara, '@Dusty and mine?'));
    const owners = DispatchContext.parse(await buildDispatchContext(t.services, own));
    expect(owners.askedBy ?? null).toBeNull();
    expect(owners.agent.keys.can.map((k) => k.id)).toContain('canvas.write');
  });

  it('stays capped for the runner when who asked can’t be read', async () => {
    const turn = await turnFor(await post(ask, '@Dusty one more look'));
    await t.services.db.update(dispatches).set({ askedById: 'prn_gone' }).where(eq(dispatches.id, turn.id));
    const ctx = DispatchContext.parse(
      await buildDispatchContext(t.services, { ...turn, askedById: 'prn_gone' }),
    );
    expect(ctx.askedBy).toMatchObject({ capped: true, access: 'ask' });
  });

  it('keeps what it queues capped', async () => {
    const turn = await turnFor(await post(ask, '@Dusty start on it'));
    const queued = await runInDispatchScope(dispatchScopeOf(turn), () =>
      enqueueDispatches(t.services, {
        burrowId: t.burrowId,
        causedById: IDS.dusty,
        conversationId: IDS.dmDusty,
        messageId: null,
        threadRootId: null,
        requests: [{ agentId: IDS.dusty, trigger: 'mention' }],
        at: t.services.clock(),
      }),
    );
    const [follow] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, queued[0]?.dispatchId ?? ''));
    expect(follow).toMatchObject({ capped: true, askedById: ask });
  });
});

describe('a member’s open thread', () => {
  it('reads again once the owner answered the card', async () => {
    const turn = await turnFor(await post(ask, '@Dusty please tidy the canvas again'));
    const capped = await runInDispatchScope(dispatchScopeOf(turn), () =>
      t.commit(IDS.dusty, writeSomething, {}),
    );
    if (capped.status !== 'pending_approval') throw new Error('no card');
    const frames: { topic: string; event: RealtimeEvent }[] = [];
    const off = t.services.bus.onFrame((f) => frames.push({ topic: f.topic, event: f.event }));
    try {
      const decided = await t.commit(IDS.mara, decideApproval, {
        number: capped.approvalNumber,
        decision: 'decline',
      });
      expect(decided.status).toBe('ok');
    } finally {
      off();
    }
    const told = frames.find((f) => f.event.type === 'channel.settled');
    expect(told).toMatchObject({
      topic: topics.conversation(channelId),
      event: { conversationId: channelId, rootId: null },
    });
    if (!told) throw new Error('not told');
    expect(
      await memberMayReceive(t.services, { id: ask, burrowId: t.burrowId }, told.topic, told.event),
    ).toBe(true);
  });
});

describe('the automatic settle round', () => {
  it('settles a channel’s quiet threads by the owner’s preferences, once everyone in it has read them', async () => {
    const root = await post(IDS.mara, 'Notes from Monday');
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: new Date() })
      .where(and(eq(dispatches.conversationId, channelId), eq(dispatches.state, 'queued')));
    const later = new Date(t.services.clock().getTime() + 30 * 24 * 3600_000);
    const settledHow = async () =>
      (await t.services.db.select().from(messages).where(eq(messages.id, root)))[0]?.settledHow ?? null;
    // The owner wrote it, but Noor hasn't read it yet: it stays open for her.
    await settleRound(t.services, later);
    expect(await settledHow()).toBeNull();
    const { cookie } = await sessionFor(t.services, ask);
    const read = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/channels/${channelId}/threads/${root}/read`,
      headers: { cookie },
      payload: { messageId: root },
    });
    expect(read.statusCode, read.body).toBe(200);
    await settleRound(t.services, later);
    expect(await settledHow()).toBe('quiet');
  });
});
