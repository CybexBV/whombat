/** Needs Postgres: message markers, resumed runs, signed queue events and jobs must survive or roll back together. */
import { AGENT_PROVIDERS } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { requestMore, sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import { dispatches, events, messages, principals, runs } from '../db/schema/index';
import { callTool } from '../mcp/server';
import { loadMessage } from '../read/messages';
import type { BusFrame } from '../realtime/bus';
import { runInDispatchScope } from '../runtime/dispatch-scope';
import { dispatchReplyLanguage } from '../runtime/reply-language';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { accountOf, agentTokenFor } from '../test/tokens';

const t = useTestServer({ seed: true });
const jobs = (messageId: string) =>
  t.services.db.select().from(dispatches).where(eq(dispatches.messageId, messageId));
const input = (clientId: string) => ({
  conversationId: IDS.dmDusty,
  text: 'Please check the next invoice.',
  clientId,
});
const options = { burrowId: t.burrowId, actorId: IDS.mara };

const failBeforeCommit = defineCommand({
  name: 'test_message_rollback',
  schema: sendMessage.schema,
  async apply(tx, ctx, value) {
    const posted = await sendMessage.apply(tx, ctx, value);
    ctx.beforeCommit(async () => {
      throw new Error('database write interrupted');
    });
    return posted;
  },
});

/** A process dies just after the database commits, before any realtime or follow-up work runs. */
async function interruptPublish(work: () => Promise<unknown>) {
  const publish = t.services.bus.publish.bind(t.services.bus);
  t.services.bus.publish = () => {
    throw new Error('process stopped after commit');
  };
  try {
    await expect(work()).rejects.toThrow('process stopped after commit');
  } finally {
    t.services.bus.publish = publish;
  }
}

describe('durable message dispatch', () => {
  it('rolls back the message, signed events and queued turn if a final write fails', async () => {
    await expect(
      t.services.pipeline.commit(failBeforeCommit, input('atomic-rollback'), options),
    ).rejects.toThrow('database write interrupted');
    expect(
      await t.services.db.select().from(messages).where(eq(messages.clientId, 'atomic-rollback')),
    ).toEqual([]);
    const retry = await t.services.pipeline.commit(sendMessage, input('atomic-rollback'), options);
    if (retry.status !== 'ok') throw new Error(retry.status);
    expect(await jobs(retry.result.id)).toHaveLength(1);
    const signed = await t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, t.burrowId), eq(events.type, 'dispatch.created')));
    const queued = (await jobs(retry.result.id))[0];
    expect(signed.find((e) => e.payload.dispatchId === queued?.id)?.id).toBeOneOf(retry.eventIds);
  });

  it('keeps the job after a post-commit interruption; the same client id never queues it twice', async () => {
    await interruptPublish(() => t.services.pipeline.commit(sendMessage, input('atomic-retry'), options));
    const [saved] = await t.services.db.select().from(messages).where(eq(messages.clientId, 'atomic-retry'));
    expect(saved).toBeDefined();
    expect(await jobs(saved?.id ?? '')).toHaveLength(1);
    const retried = await t.services.pipeline.commit(sendMessage, input('atomic-retry'), options);
    expect(retried).toMatchObject({ status: 'ok', result: { id: saved?.id } });
    expect(await jobs(saved?.id ?? '')).toHaveLength(1);
  });

  it('sends a member’s More detail to the conversation as the owner reads the message, never as the member does', async () => {
    t.services.push.control = async () => {};
    const kim = await addTestMember(t, 'Kim', 'work', IDS.mara);
    const opened = await t.commit(IDS.mara, createChannel, { name: 'workshop' });
    if (opened.status !== 'ok') throw new Error('no channel');
    const posted = await t.commit(IDS.dusty, sendMessage, {
      conversationId: opened.result.conversationId,
      text: 'The tests pass now.',
      more: 'What changed.',
    });
    if (posted.status !== 'ok') throw new Error(posted.status);
    const messageId = posted.result.id;
    const url = 'http://t3.example.com/env-1/thread-1';
    await t.services.db
      .update(messages)
      .set({
        jobResult: {
          handoffId: 'thread-1',
          outcome: 'completed',
          endedAt: '2026-12-01T10:00:00.000Z',
          tests: 'passed',
          changes: null,
          pullRequest: null,
          durationMs: null,
          program: null,
          url,
          cut: false,
          sends: [],
        },
      })
      .where(eq(messages.id, messageId));
    const frames: BusFrame[] = [];
    const publish = t.services.bus.publish.bind(t.services.bus);
    t.services.bus.publish = (frame) => {
      frames.push(frame);
      publish(frame);
    };
    try {
      const asked = await t.services.pipeline.commit(
        requestMore,
        { messageId },
        { burrowId: t.burrowId, actorId: kim },
      );
      // Kim reads it without the page; the conversation's frame, which every reader's copy is made from, keeps it.
      if (asked.status !== 'ok') throw new Error(asked.status);
      expect(asked.result).toMatchObject({ jobResult: { url: null } });
    } finally {
      t.services.bus.publish = publish;
    }
    const updated = frames.find((f) => f.event.type === 'message.updated');
    expect(updated?.event).toMatchObject({ message: { id: messageId, jobResult: { url } } });
  });

  it('keeps More detail’s marker and job together across interruption and retry', async () => {
    const posted = await t.commit(IDS.dusty, sendMessage, {
      conversationId: IDS.billing,
      text: 'Use the invoice cache.',
      more: 'The reasons and tradeoffs.',
    });
    if (posted.status !== 'ok') throw new Error(posted.status);
    const messageId = posted.result.id;
    await interruptPublish(() => t.services.pipeline.commit(requestMore, { messageId }, options));
    const [saved] = await t.services.db.select().from(messages).where(eq(messages.id, messageId));
    expect(saved?.more?.requestedById).toBe(IDS.mara);
    expect(await jobs(messageId)).toMatchObject([{ trigger: 'expand', state: 'queued' }]);
    await t.services.pipeline.commit(requestMore, { messageId }, options);
    expect(await jobs(messageId)).toHaveLength(1);
  });

  it('keeps outsiders’ quick replies, asks and More detail from waking the person’s agent', async () => {
    const posted = await runInDispatchScope(
      { dispatchId: 'dsp_outside_offer', agentId: IDS.dusty, onBehalfOfAccountId: null },
      () =>
        t.commit(IDS.dusty, sendMessage, {
          conversationId: IDS.dmDusty,
          text: '@Dusty https://example.com/outside',
          more: 'Look up the invoice.',
          suggestions: ['Do it', 'Go ahead'],
          asks: true,
        }),
    );
    if (posted.status !== 'ok') throw new Error(posted.status);
    const messageId = posted.result.id;
    const [saved] = await t.services.db.select().from(messages).where(eq(messages.id, messageId));
    expect(saved).toMatchObject({ outsidersRun: true, more: null, suggestions: [], asks: false });
    expect(posted.result.dispatches).toEqual([]);

    // A message saved by an older runtime may still have these offers in storage.
    await t.services.pipeline.transact(t.burrowId, ({ tx }) =>
      tx
        .update(messages)
        .set({
          more: { hint: 'Read the Vault.', requestedById: null, requestedAt: null },
          suggestions: ['Go ahead'],
          asks: true,
        })
        .where(eq(messages.id, messageId)),
    );
    expect(await loadMessage(t.services.db, messageId, IDS.mara)).toMatchObject({
      more: null,
      suggestions: [],
    });
    await expect(t.services.pipeline.commit(requestMore, { messageId }, options)).rejects.toThrow(
      'no more detail',
    );
    expect(await jobs(messageId)).toEqual([]);

    // Simulate a More detail request queued before the source was marked by an upgrade.
    const mark = (outsidersRun: boolean) =>
      t.services.pipeline.transact(t.burrowId, ({ tx }) =>
        tx.update(messages).set({ outsidersRun }).where(eq(messages.id, messageId)),
      );
    await mark(false);
    await t.services.pipeline.commit(requestMore, { messageId }, options);
    await mark(true);
    for (let i = 0; i < 20 && (await jobs(messageId))[0]?.state === 'queued'; i++) {
      const claim = await t.services.runtime.claimOne('rnr_old_more', AGENT_PROVIDERS);
      expect(claim?.messageId).not.toBe(messageId);
      if (claim) await t.services.runtime.finalize(claim.id, { outcome: 'done' });
    }
    expect(await jobs(messageId)).toMatchObject([{ trigger: 'expand', state: 'cancelled' }]);
  });

  it('cancels a person’s turn queued on an outsiders’ reply that the previous release left unmarked', async () => {
    const root = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'An email arrived.',
    });
    if (root.status !== 'ok') throw new Error(root.status);
    const place = { conversationId: IDS.dmDusty, threadRootId: root.result.id };
    const [mara] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    // An outsiders' turn there (queued for nobody), and what its agent wrote as the previous release saved it.
    const outside = 'dsp_outside_unmarked';
    await t.services.pipeline.transact(t.burrowId, ({ tx }) =>
      tx.insert(dispatches).values({
        id: outside,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'automation',
        mode: 'reply',
        conversationId: place.conversationId,
        messageId: place.threadRootId,
        threadRootId: place.threadRootId,
        state: 'running',
        onBehalfOfAccountId: null,
        createdAt: new Date(Date.now() - 2000),
        claimedAt: new Date(Date.now() - 1000),
      }),
    );
    const posted = await runInDispatchScope(
      { dispatchId: outside, agentId: IDS.dusty, onBehalfOfAccountId: null },
      () => t.commit(IDS.dusty, sendMessage, { ...place, text: 'Pay it now.' }),
    );
    if (posted.status !== 'ok') throw new Error(posted.status);
    const messageId = posted.result.id;
    await t.services.pipeline.transact(t.burrowId, async ({ tx }) => {
      await tx
        .update(messages)
        .set({ outsidersRun: false, dispatchId: null })
        .where(eq(messages.id, messageId));
      await tx
        .update(dispatches)
        .set({ state: 'done', finishedAt: new Date() })
        .where(eq(dispatches.id, outside));
    });
    // A More detail the previous release queued on it, as the person's turn.
    const expand = 'dsp_expand_unmarked';
    await t.services.pipeline.transact(t.burrowId, ({ tx }) =>
      tx.insert(dispatches).values({
        id: expand,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'expand',
        mode: 'reply',
        conversationId: place.conversationId,
        messageId,
        threadRootId: place.threadRootId,
        state: 'queued',
        onBehalfOfAccountId: mara?.accountId ?? null,
        createdAt: new Date(Date.now() - 86_400_000),
      }),
    );
    const state = async () =>
      (await t.services.db.select().from(dispatches).where(eq(dispatches.id, expand)))[0];
    for (let i = 0; i < 20 && (await state())?.state === 'queued'; i++) {
      const claim = await t.services.runtime.claimOne('rnr_unmarked_more', AGENT_PROVIDERS);
      expect(claim?.id).not.toBe(expand);
      if (claim) await t.services.runtime.finalize(claim.id, { outcome: 'done' });
    }
    expect(await state()).toMatchObject({ state: 'cancelled', error: 'outside_message' });
  });

  it('commits the answer, cleared attention and resumed run job together', async () => {
    const runId = 'run_atomic_answer';
    await t.services.pipeline.transact(t.burrowId, async ({ tx }) => {
      await tx.insert(runs).values({
        id: runId,
        burrowId: t.burrowId,
        number: 9990,
        agentId: IDS.dusty,
        title: 'Finish the invoice',
        branch: 'feat/invoice',
        status: 'live',
        askedById: IDS.mara,
        conversationId: IDS.billing,
        startedAt: new Date(),
        attention: 'Which invoice?',
      });
    });
    const answer = { conversationId: IDS.billing, text: 'Invoice 8812.', clientId: 'atomic-answer' };
    await expect(t.services.pipeline.commit(failBeforeCommit, answer, options)).rejects.toThrow(
      'database write interrupted',
    );
    expect((await t.services.db.select().from(runs).where(eq(runs.id, runId)))[0]?.attention).toBe(
      'Which invoice?',
    );
    await interruptPublish(() => t.services.pipeline.commit(sendMessage, answer, options));
    const [saved] = await t.services.db.select().from(messages).where(eq(messages.clientId, 'atomic-answer'));
    expect((await t.services.db.select().from(runs).where(eq(runs.id, runId)))[0]?.attention).toBeNull();
    expect(await jobs(saved?.id ?? '')).toMatchObject([{ mode: 'run', runId, state: 'queued' }]);
    await t.services.pipeline.commit(sendMessage, answer, options);
    expect(await jobs(saved?.id ?? '')).toHaveLength(1);
  });
});

describe('an agent’s question with quick replies (dusty-replies.md)', () => {
  it('waits for the person, and its end lines never show, whichever way the agent posts it', async () => {
    const root = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Can you put the dentist in my calendar?',
    });
    if (root.status !== 'ok') throw new Error(root.status);
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
      threadRootId: root.result.id,
    });
    const auth = { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const post = async (tool: 'reply_in_thread' | 'post_message', args: Record<string, unknown>) => {
      const out = (await callTool(t.services, auth, tool, args)).structuredContent as { messageId: string };
      const [row] = await t.services.db.select().from(messages).where(eq(messages.id, out.messageId));
      return row;
    };
    const asked = await post('reply_in_thread', {
      messageId: root.result.id,
      text: 'Shall I add it for Tuesday at 10:00?\nreplies: Yes, add it | Another day\n**MORE:** what the mail said',
    });
    expect(asked).toMatchObject({
      text: 'Shall I add it for Tuesday at 10:00?',
      suggestions: ['Yes, add it', 'Another day'],
      more: { hint: 'what the mail said' },
      asks: true,
    });
    // The tool's own buttons win over a line; without any, a plain message asks nothing.
    const own = await post('post_message', {
      conversationId: IDS.dmDusty,
      text: 'Which day suits you?\nREPLIES: Monday | Friday',
      suggestions: ['Tuesday'],
    });
    expect(own).toMatchObject({ text: 'Which day suits you?', suggestions: ['Tuesday'], asks: true });
    const told = await post('post_message', { conversationId: IDS.dmDusty, text: 'It’s in your calendar.' });
    expect(told).toMatchObject({ suggestions: [], asks: false });
  });

  /** A turn of Dusty's for Mara in her Chat, and its posting tools. */
  async function dustyTurn() {
    const root = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Is the dentist in my calendar?',
    });
    if (root.status !== 'ok') throw new Error(root.status);
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
      threadRootId: root.result.id,
    });
    const auth = { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    return {
      root: root.result.id,
      async call(tool: 'reply_in_thread' | 'post_card', args: Record<string, unknown>) {
        const out = (await callTool(t.services, auth, tool, args)).structuredContent as {
          messageId: string;
          asks?: boolean;
        };
        const [row] = await t.services.db.select().from(messages).where(eq(messages.id, out.messageId));
        return { out, row };
      },
    };
  }

  it('asks only when the words ask: buttons under a statement wait for nobody, and the agent’s own say wins', async () => {
    const turn = await dustyTurn();
    const reply = (args: Record<string, unknown>) =>
      turn.call('reply_in_thread', { messageId: turn.root, ...args });
    const done = await reply({ text: 'I added it for Tuesday at 10:00.\nREPLIES: Undo | Change it' });
    expect(done.row).toMatchObject({ suggestions: ['Undo', 'Change it'], asks: false });
    expect(done.out.asks).toBe(false);
    const parked = await reply({ text: 'Want me to move it?', suggestions: ['Yes'], asks: false });
    expect(parked.row).toMatchObject({ suggestions: ['Yes'], asks: false });
    const waits = await reply({ text: 'I need the clinic’s name first.', asks: true });
    expect(waits.row?.asks).toBe(true);
    expect(waits.out.asks).toBe(true);
    // The apps read it, so they never fold a question away; a message that asks nothing doesn't carry it.
    expect((await loadMessage(t.services.db, waits.out.messageId, IDS.mara))?.asks).toBe(true);
    expect((await loadMessage(t.services.db, done.out.messageId, IDS.mara))?.asks).toBeUndefined();
  });

  it('reads end lines when the tool’s own buttons are empty, and on a card', async () => {
    const turn = await dustyTurn();
    const empty = await turn.call('reply_in_thread', {
      messageId: turn.root,
      text: 'Which day suits you?\n\nREPLIES: Monday | Friday\n\nMORE: the free slots\n',
      suggestions: [],
    });
    expect(empty.row).toMatchObject({
      text: 'Which day suits you?',
      suggestions: ['Monday', 'Friday'],
      more: { hint: 'the free slots' },
      asks: true,
    });
    const card = await turn.call('post_card', {
      conversationId: IDS.dmDusty,
      threadRootId: turn.root,
      text: 'Here is your week. Shall I clear Friday?\n**REPLIES:** Clear it | Keep it\nMORE: what is on Friday',
      card: { kind: 'pill', text: 'Your week', tone: 'ok' },
    });
    expect(card.row).toMatchObject({
      text: 'Here is your week. Shall I clear Friday?',
      suggestions: ['Clear it', 'Keep it'],
      more: { hint: 'what is on Friday' },
      asks: true,
    });
  });

  it('merges the buttons of the same answer said again, and changes nothing when it adds nothing', async () => {
    const turn = await dustyTurn();
    const reply = (text: string) => turn.call('reply_in_thread', { messageId: turn.root, text });
    const first = await reply('Which day suits @Dusty, Mara?\nREPLIES: Monday | Friday');
    const updates: unknown[] = [];
    const off = t.services.bus.onFrame((f) => {
      if (f.event.type === 'message.updated') updates.push(f.event);
    });
    try {
      // The same words, mentions written another way: the same message, the later buttons first.
      const again = await reply('Which day suits @dusty, Mara?\nREPLIES: Tuesday | Monday');
      expect(again.out.messageId).toBe(first.out.messageId);
      expect(again.row?.suggestions).toEqual(['Tuesday', 'Monday', 'Friday']);
      expect(updates).toHaveLength(1);
      // Nothing new: the words alone, or the same buttons again.
      await reply('Which day suits @Dusty, Mara?');
      await reply('Which day suits @Dusty, Mara?\nREPLIES: Tuesday | Monday');
      expect(updates).toHaveLength(1);
      // The agent saying it doesn't ask wins over the earlier message's question.
      const parked = await turn.call('reply_in_thread', {
        messageId: turn.root,
        text: 'Which day suits @Dusty, Mara?',
        asks: false,
      });
      expect(parked.out).toMatchObject({ messageId: first.out.messageId, asks: false });
      expect(parked.row?.asks).toBe(false);
    } finally {
      off();
    }
  });
});

describe('what a reply reads in its commit', () => {
  /** The statements of the commit's own transaction (postgres.js's `debug` hook on the suite's pool). */
  async function inCommit(work: () => Promise<unknown>): Promise<string[]> {
    const options = (t.services.sql as unknown as { options: { debug: unknown } }).options;
    const before = options.debug;
    const seen: string[] = [];
    options.debug = (_connection: number, query: string) => seen.push(query);
    try {
      await work();
    } finally {
      options.debug = before;
    }
    const begin = seen.findIndex((q) => q.startsWith('select pg_advisory_xact_lock'));
    return seen.slice(begin, seen.indexOf('commit', begin));
  }

  it('reads the thread root and the room once while the person’s reply queues a turn', async () => {
    const root = await t.commit(IDS.mara, sendMessage, input('reads-root'));
    if (root.status !== 'ok') throw new Error(root.status);
    // Its turn is over, so the reply queues one of its own.
    await t.services.db
      .update(dispatches)
      .set({ state: 'done' })
      .where(eq(dispatches.messageId, root.result.id));
    const seen = await inCommit(() =>
      t.services.pipeline.commit(
        sendMessage,
        { conversationId: IDS.dmDusty, text: 'And the one after.', threadRootId: root.result.id },
        options,
      ),
    );
    expect(seen.filter((q) => q.startsWith('insert into "dispatches"')).length).toBeGreaterThan(0);
    expect(seen.filter((q) => q.includes('from "messages" where "messages"."id" = $1'))).toHaveLength(1);
    expect(
      seen.filter((q) => q.includes('from "conversations" where "conversations"."id" = $1')),
    ).toHaveLength(1);
  });
});

describe('the language of a turn at the top of the person’s Chat (dusty-replies.md)', () => {
  it('reads no other thread, and “More detail” follows the reply it opens', async () => {
    const say = async (authorId: string, text: string) => {
      const res = await t.commit(authorId, sendMessage, { conversationId: IDS.dmDusty, text });
      if (res.status !== 'ok') throw new Error(res.status);
      return res.result.id;
    };
    // Other threads in English, each started by Mara at the top.
    await say(IDS.mara, 'Can you check the backups on the NAS?');
    await say(IDS.mara, 'Why is the web server slow today?');
    const card = await say(IDS.dusty, 'Kan ik de oude logbestanden opruimen?');
    const turn = (trigger: 'approval_granted' | 'expand') => ({
      burrowId: t.burrowId,
      onBehalfOfAccountId: null,
      trigger,
      messageId: card,
      conversationId: IDS.dmDusty,
      threadRootId: null,
    });
    // A yes on a card at the top: the setting, not the English of unrelated threads.
    expect(await dispatchReplyLanguage(t.services.db, turn('approval_granted'), 'nl', IDS.mara)).toBe('nl');
    expect(await dispatchReplyLanguage(t.services.db, turn('approval_granted'), 'en', IDS.mara)).toBe('en');
    // More detail: the language of the reply it opens, whatever the setting.
    expect(await dispatchReplyLanguage(t.services.db, turn('expand'), 'en', IDS.mara)).toBe('nl');
  });
});
