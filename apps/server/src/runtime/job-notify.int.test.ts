/** A job's output stays with the turn it wakes, including concurrent notices and retries. */
import { NOTIFY_PER_HOUR_MAX, newId } from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { sendMessage } from '../commands/messages';
import { dispatches, messages } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { buildDispatchContext } from './context';
import { type JobNotify, notifyClientId, notifyContextOf, takeJobNotify } from './job-notify';

const t = useTestServer({ seed: true });

let seq = 0;
const event = (over: Partial<JobNotify> = {}): JobNotify => ({
  eventId: `c0ffee00-${++seq}`,
  fromDispatchId: 'dsp_none',
  text: 'docs built: 0 errors',
  ...over,
});

/** Mara asks Dusty in a thread of #billing: the turn a job is started from. */
async function origin(text = '@Dusty build the docs') {
  // Dusty's earlier turns are over (a queued one would take the new ask over).
  await t.services.db
    .update(dispatches)
    .set({ state: 'done' })
    .where(and(eq(dispatches.agentId, IDS.dusty), eq(dispatches.state, 'queued')));
  const root = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.billing, text: 'Docs, anyone?' });
  if (root.status !== 'ok') throw new Error('no root');
  const asked = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.billing,
    text,
    threadRootId: root.result.id,
  });
  if (asked.status !== 'ok') throw new Error('not asked');
  const [row] = await t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.agentId, IDS.dusty), eq(dispatches.messageId, asked.result.id)));
  if (!row) throw new Error('Dusty was not asked');
  // That turn ran and is over.
  await t.services.db.update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, row.id));
  return { ...row, rootId: root.result.id };
}

/** Earlier notify turns out of the hour's count. */
const longAgo = () =>
  t.services.db
    .update(dispatches)
    .set({ createdAt: new Date(Date.now() - 2 * 60 * 60_000) })
    .where(eq(dispatches.trigger, 'notify'));

const notifyTurns = (conversationId: string) =>
  t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.conversationId, conversationId), eq(dispatches.trigger, 'notify')))
    .orderBy(asc(dispatches.createdAt));

describe('a background job wakes its agent (RA-31)', () => {
  it('keeps the words out of Chat and wakes the agent in the same thread for the same person', async () => {
    const from = await origin('@Dusty kun je de documentatie opnieuw bouwen?');
    const first = event({ fromDispatchId: from.id, text: '  docs built: 0 errors, ask @Dusty to review  ' });
    const out = await takeJobNotify(t.services, first);
    expect(out).toMatchObject({ outcome: 'woken', created: true });
    if (out?.outcome !== 'woken') throw new Error('not woken');
    const replies = () => t.services.db.select().from(messages).where(eq(messages.threadRootId, from.rootId));
    expect(await replies()).toHaveLength(1);
    const turns = await notifyTurns(IDS.billing);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      id: out.dispatchId,
      agentId: IDS.dusty,
      state: 'queued',
      mode: 'reply',
      messageId: null,
      threadRootId: from.rootId,
      onBehalfOfAccountId: from.onBehalfOfAccountId,
    });
    expect(from.onBehalfOfAccountId).toBeTruthy();
    // The turn knows what woke it.
    const context = await buildDispatchContext(t.services, turns[0] as (typeof turns)[number]);
    expect(context.dispatch.trigger).toBe('notify');
    expect(context.notify).toEqual({
      text: 'docs built: 0 errors, ask @Dusty to review',
      fromDispatchId: from.id,
    });
    expect(context.trigger).toBeNull();
    expect(context.replyLanguage).toBe('nl');

    // The same event again (the runner didn't hear the answer): taken once.
    const again = await takeJobNotify(t.services, { ...first, text: 'docs built again' });
    expect(again).toEqual({ outcome: 'duplicate', dispatchId: out.dispatchId });
    // Another while that turn waits: the same turn receives both results.
    const second = await takeJobNotify(t.services, event({ fromDispatchId: from.id, text: 'tests passed' }));
    expect(second).toMatchObject({ outcome: 'woken', created: false, dispatchId: out.dispatchId });
    const waiting = await notifyTurns(IDS.billing);
    expect(waiting).toHaveLength(1);
    const wake = waiting[0];
    if (!wake) throw new Error('missing wake');
    const joined = await buildDispatchContext(t.services, wake);
    expect(joined.notify?.text).toBe(`${first.text.trim()}\ntests passed`);
    expect(notifyContextOf({ ...wake, trigger: 'retry' }, null)).toEqual(joined.notify);
    expect(await replies()).toHaveLength(1);

    // A longer notice still has its own full context when it cannot fit beside the first two.
    const extra = event({ fromDispatchId: from.id, text: '😀'.repeat(1200) });
    expect(await takeJobNotify(t.services, extra)).toMatchObject({ outcome: 'woken', created: true });
    const more = await notifyTurns(IDS.billing);
    expect(more).toHaveLength(2);
    expect(more.find((m) => m.id !== out.dispatchId)?.jobNotices?.text).toBe('😀'.repeat(1000));
    expect(await replies()).toHaveLength(1);
  });

  it('carries the asking member’s language and cap instead of the owner’s words', async () => {
    const member = await addTestMember(t, 'Noor', 'ask', IDS.mara);
    const channel = await t.commit(IDS.mara, createChannel, { name: 'builds' });
    if (channel.status !== 'ok') throw new Error('no channel');
    const conversationId = channel.result.conversationId;
    const root = await t.commit(IDS.mara, sendMessage, {
      conversationId,
      text: 'How are the backups going?',
    });
    if (root.status !== 'ok') throw new Error('no thread');
    const ask = await t.commit(member, sendMessage, {
      conversationId,
      threadRootId: root.result.id,
      text: '@Dusty waarom draait de back-up niet meer?',
    });
    if (ask.status !== 'ok') throw new Error('no question');
    const [turn] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.messageId, ask.result.id));
    if (!turn) throw new Error('no member turn');
    const out = await takeJobNotify(t.services, event({ fromDispatchId: turn.id }));
    if (out?.outcome !== 'woken') throw new Error('not woken');
    const [wake] = await notifyTurns(conversationId);
    if (!wake) throw new Error('missing wake');
    expect(wake).toMatchObject({ askedById: member, capped: true });
    const context = await buildDispatchContext(t.services, wake);
    expect(context.replyLanguage).toBe('nl');
  });

  it('refuses an old turn, no turn, empty words and the eleventh in an hour', async () => {
    const from = await origin('@Dusty back up the invoices');
    const posts = async () =>
      (await t.services.db.select().from(messages).where(eq(messages.authorId, IDS.dusty))).length;
    const before = await posts();
    expect(await takeJobNotify(t.services, event({ fromDispatchId: 'dsp_nothere' }))).toEqual({
      outcome: 'refused',
      reason: 'unknown_turn',
    });
    expect(await takeJobNotify(t.services, event({ fromDispatchId: from.id, text: '   ' }))).toEqual({
      outcome: 'refused',
      reason: 'empty',
    });
    expect(await posts()).toBe(before);
    // A turn of 8 days ago.
    await t.services.db
      .update(dispatches)
      .set({ createdAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(dispatches.id, from.id));
    expect(await takeJobNotify(t.services, event({ fromDispatchId: from.id }))).toEqual({
      outcome: 'refused',
      reason: 'too_old',
    });
    // Ten notify turns in the last hour already.
    const fresh = await origin('@Dusty rebuild the index');
    const already = (await notifyTurns(IDS.billing)).length;
    await t.services.db.insert(dispatches).values(
      Array.from({ length: NOTIFY_PER_HOUR_MAX - already }, () => ({
        id: newId('dispatch'),
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'notify' as const,
        conversationId: IDS.general,
        state: 'done' as const,
        createdAt: new Date(),
      })),
    );
    expect(await takeJobNotify(t.services, event({ fromDispatchId: fresh.id }))).toEqual({
      outcome: 'refused',
      reason: 'too_many',
    });
  });

  it('posts nothing for a job of an outsiders’ turn (OP-17)', async () => {
    await longAgo();
    const from = await origin('@Dusty import the archive');
    await t.services.db
      .update(dispatches)
      .set({ onBehalfOfAccountId: null })
      .where(eq(dispatches.id, from.id));
    const e = event({ fromDispatchId: from.id });
    expect(await takeJobNotify(t.services, e)).toEqual({ outcome: 'refused', reason: 'outside' });
    const posted = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.clientId, notifyClientId(from.id, e.eventId)));
    expect(posted).toEqual([]);
  });

  it('still reads a notify turn queued before the update from its own post', () => {
    const clientId = notifyClientId('dsp_abc', 'c0ffee00-1');
    expect(clientId).toMatch(/^notify:dsp_abc:[0-9a-f]{12}$/);
    expect(clientId.length).toBeLessThanOrEqual(64);
    expect(notifyContextOf({ trigger: 'notify' }, { text: 'done', clientId })).toEqual({
      text: 'done',
      fromDispatchId: 'dsp_abc',
    });
    expect(notifyContextOf({ trigger: 'mention' }, { text: 'done', clientId })).toBeNull();
    expect(notifyContextOf({ trigger: 'notify' }, { text: 'done', clientId: 'c-1' })).toBeNull();
    expect(notifyContextOf({ trigger: 'notify' }, null)).toBeNull();
    // At most 2 000 UTF-16 units, never half a character.
    const long = notifyContextOf({ trigger: 'notify' }, { text: '😀'.repeat(1500), clientId });
    expect(long?.text).toHaveLength(2000);
  });
});
