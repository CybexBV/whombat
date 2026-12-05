/**
 * Needs Postgres: an automation's run, its agent's turn, the Finance mark on what that turn posts and the copies a later
 * step makes all live in the database, and the leak only shows once the engine runs them in order.
 *
 * Nothing carries a Finance answer out of the owner's private Chat: an agent step whose turn answered with Finance in
 * view hands later steps the fixed line, never its words or files, and a Finance file is never copied anywhere.
 */
import { type AutomationDefinitionInput, newId } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../commands/messages';
import { awaitAnswer } from '../commands/run-answers';
import { attachments, dispatches, financeModule, messages, runs } from '../db/schema/index';
import { loadMessage } from '../read/messages';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, useAutomationWorld } from '../test/automations';
import { runAutomationNow } from './commands';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
settleUntilQuiet(w);
/** Words only a Finance answer has: none of them may show up outside Mara's Chat. */
const BOOKS = 'Example Trading B.V. still owes €1.250,00 on invoice 2026-0042.';
const FIGURE = '1.250,00';

const def = (d: Omit<AutomationDefinitionInput, 'version'>) =>
  ({ version: 1, ...d }) as AutomationDefinitionInput;

beforeAll(async () => {
  // Finance is on here, so a turn with one of its answers in view is a Finance turn.
  await w.services.db
    .insert(financeModule)
    .values({ burrowId: w.burrowId, enabled: true, changedAt: w.now() });
});

/** An agent's ready upload for a room (no bytes are read in these tests). */
async function upload(agentId: string, conversationId: string, name: string) {
  const id = newId('attachment');
  const sha = 'b'.repeat(64);
  await w.services.db.insert(attachments).values({
    id,
    burrowId: w.burrowId,
    conversationId,
    name,
    contentType: 'text/plain',
    kind: 'file',
    size: 12,
    sha256: sha,
    blobKey: `sha256/bb/bb/${sha}`,
    state: 'ready',
    url: `/api/v1/burrows/burrow-hq/attachments/${id}`,
    uploadedById: agentId,
    createdAt: w.now(),
    uploadedAt: w.now(),
  });
  return id;
}

/** FAKE AGENT: answers a step's turn in its thread with a file, as itself in that turn, then completes it. */
async function replyWithFile(dispatchId: string, text: string, name: string) {
  const [d] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  if (!d) throw new Error('no dispatch');
  const file = await upload(d.agentId, d.conversationId, name);
  const posted = await runInDispatchScope(dispatchScopeOf(d), () =>
    w.ok(d.agentId, sendMessage, {
      conversationId: d.conversationId,
      text,
      attachmentIds: [file],
      ...(d.threadRootId ? { threadRootId: d.threadRootId } : {}),
    }),
  );
  await w.services.runtime.finalize(dispatchId, { outcome: 'done' });
  return { file, messageId: posted.id };
}

/** The attachment rows of a conversation, by name. */
async function filesIn(conversationId: string, names: readonly string[]) {
  return w.services.db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(eq(attachments.conversationId, conversationId), inArray(attachments.name, [...names])));
}

describe('an automation never carries a Finance answer out of the owner’s Chat', () => {
  it('a step’s Finance answer reaches a channel as the fixed line, without its file', async () => {
    // Mara asked in her Chat; Dusty answered in Finance in that thread.
    const asked = await w.ok(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'How are my books?',
    });
    const answered = await w.ok(IDS.dusty, sendMessage, {
      conversationId: IDS.dmDusty,
      threadRootId: asked.id,
      text: BOOKS,
    });
    await w.services.db.update(messages).set({ finance: true }).where(eq(messages.id, answered.id));

    // An automation she has: an ordinary reply in her Chat asks Dusty there, and its answer goes to #general.
    const id = await w.publish(
      def({
        conversationId: IDS.dmDusty,
        triggers: [
          { kind: 'message_posted', conversationId: IDS.dmDusty, contains: ['totals'], includeReplies: true },
        ],
        steps: [
          { id: 'ask', kind: 'dispatch_agent', prompt: 'Sum it up.' },
          {
            id: 'tell',
            kind: 'post_message',
            conversation: IDS.general,
            text: 'Dusty says: {{steps.ask.text}} / {{steps.ask.reply}}',
            attachFrom: ['ask'],
          },
        ],
      }),
      { by: IDS.mara, name: 'Pass on the totals' },
    );
    await w.ok(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      threadRootId: asked.id,
      text: 'Thanks, send the totals on',
    });
    await w.settle();
    const [run] = await w.runs(id);
    const dispatchId = run?.steps[0]?.dispatchId as string;
    const [turn] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
    // The step's turn runs in her Chat, in the thread with the Finance answer.
    expect(turn?.conversationId).toBe(IDS.dmDusty);
    expect(turn?.threadRootId).toBe(asked.id);

    const reply = await replyWithFile(dispatchId, `Summed up: ${BOOKS}`, 'books-summary.txt');
    // It had the answer in view, so what it said is a Finance answer, and its file is a Finance file.
    const [said] = await w.services.db.select().from(messages).where(eq(messages.id, reply.messageId));
    expect(said?.finance).toBe(true);
    await w.settle();

    const done = await w.run(run?.id as string);
    expect(done.steps.map((s) => s.state)).toEqual(['succeeded', 'succeeded']);
    // What later steps, templates and the run's page read is the fixed line, with no file.
    const output = done.steps[0]?.output as { text?: string; reply?: string; attachmentIds?: string[] };
    expect(output.text).toContain('answered in Finance');
    expect(output.reply).toContain('answered in Finance');
    expect(JSON.stringify(done.steps)).not.toContain(FIGURE);
    expect(output.attachmentIds ?? []).toEqual([]);

    const posted = await loadMessage(w.services.db, done.steps[1]?.messageIds[0] ?? '', IDS.mara);
    expect(posted?.conversationId).toBe(IDS.general);
    expect(posted?.text).toContain('answered in Finance');
    expect(posted?.text).not.toContain(FIGURE);
    expect(posted?.attachments).toEqual([]);
    expect(await filesIn(IDS.general, ['books-summary.txt'])).toEqual([]);
  });

  it('a step’s file with the Finance mark of its own is never copied', async () => {
    // A step's turn in a room without Finance in view whose reply carries a file with the Finance mark of its own.
    const id = await w.publish(
      def({
        conversationId: IDS.general,
        triggers: [{ kind: 'manual' }],
        steps: [
          { id: 'ask', kind: 'dispatch_agent', conversation: IDS.incidents, prompt: 'Evidence?' },
          {
            id: 'share',
            kind: 'post_message',
            conversation: IDS.general,
            text: 'Evidence attached.',
            attachFrom: ['ask'],
          },
        ],
      }),
      { by: IDS.mara, name: 'Share the evidence' },
    );
    const { runId } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
    await w.settle();
    const run = await w.run(runId as string);
    const { file } = await replyWithFile(
      run.steps[0]?.dispatchId as string,
      'Found it.',
      'ledger-export.txt',
    );
    await w.services.db.update(attachments).set({ finance: true }).where(eq(attachments.id, file));
    await w.settle();

    const done = await w.run(runId as string);
    expect(done.steps[1]?.state).toBe('succeeded');
    const posted = await loadMessage(w.services.db, done.steps[1]?.messageIds[0] ?? '', IDS.mara);
    expect(posted?.attachments).toEqual([]);
    expect(await filesIn(IDS.general, ['ledger-export.txt'])).toEqual([]);
  });

  it('the files of what started a run reach its first prompt elsewhere, never a Finance one', async () => {
    const handed = await w.publish(
      def({
        conversationId: IDS.general,
        triggers: [{ kind: 'message_posted', conversationId: IDS.dmDusty, contains: ['forward'] }],
        steps: [{ id: 'look', kind: 'dispatch_agent', conversation: IDS.general, prompt: 'Look at it.' }],
      }),
      { by: IDS.mara, name: 'Look at what I forward' },
    );
    const mine = await upload(IDS.mara, IDS.dmDusty, 'statement-copy.txt');
    // Marked once it is on her message (a Finance file is never sent again), before the engine starts the run.
    await w.ok(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Please forward this',
      attachmentIds: [mine],
    });
    await w.services.db.update(attachments).set({ finance: true }).where(eq(attachments.id, mine));
    await w.settle();
    const [lookRun] = await w.runs(handed);
    expect(lookRun?.steps[0]?.state).toBe('waiting');
    expect(await filesIn(IDS.general, ['statement-copy.txt'])).toEqual([]);
  });
});

describe('a run’s question that is a Finance answer', () => {
  it('needs a person in the fixed line, not in its words', async () => {
    const runId = 'run_finance_question';
    await w.services.pipeline.transact(w.burrowId, async ({ tx }) => {
      await tx.insert(runs).values({
        id: runId,
        burrowId: w.burrowId,
        number: 9991,
        agentId: IDS.dusty,
        title: 'Tidy the export',
        branch: 'feat/export',
        status: 'live',
        askedById: IDS.mara,
        conversationId: IDS.dmDusty,
        startedAt: w.now(),
      });
    });
    const question = await w.ok(IDS.dusty, sendMessage, {
      conversationId: IDS.dmDusty,
      text: `Should I book ${BOOKS}?`,
    });
    await w.services.db
      .update(messages)
      .set({ finance: true, asks: true })
      .where(eq(messages.id, question.id));
    const turn = await w.turn(IDS.dusty, IDS.dmDusty);
    const { attention } = await w.ok(IDS.dusty, awaitAnswer, {
      runId,
      messageId: question.id,
      dispatchId: turn,
    });
    expect(attention).toContain('answered in Finance');
    const [row] = await w.services.db.select().from(runs).where(eq(runs.id, runId));
    expect(row?.attention).toBe(attention);
    expect(row?.attention).not.toContain(FIGURE);
  });
});
