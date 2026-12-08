/**
 * Quiet agent steps (docs/decisions/quiet-runs.md) on a real database: Postgres holds the run's thread, the Chat list
 * read from it and the Inbox rows. A check that runs every quarter hour and finds nothing (`NO_REPLY`) leaves no thread
 * and no notification in Chat, yet stays in the automation's run list; when the agent does post, its answer is told
 * and the thread stays; a run that goes wrong after a quiet step still says so in Chat.
 */
import type { AutomationDefinitionInput } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { listThreads } from '../chats/read';
import { messages, notifications } from '../db/schema/index';
import { loadMessageRow } from '../read/messages';
import { IDS, useAutomationWorld } from '../test/automations';
import { controlAutomationRun, runAutomationNow } from './commands';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
settleUntilQuiet(w);

const checking = (
  quiet: boolean,
  after: AutomationDefinitionInput['steps'] = [],
): AutomationDefinitionInput => ({
  version: 1,
  conversationId: IDS.dmDusty,
  triggers: [{ kind: 'manual' }],
  steps: [
    {
      id: 'tickets',
      name: 'Check new tickets',
      kind: 'dispatch_agent',
      prompt: 'Look for new tickets in the help desk.',
      ...(quiet ? { quiet: true } : {}),
    },
    ...after,
  ],
  limits: { runTimeoutMinutes: 600, maxConcurrentRuns: 1, maxRunsPerDay: 50 },
});

/** Runs it once and hands back the run, the agent's turn and its request, with Inbox rows written. */
async function started(automationId: string) {
  const { runId } = await w.ok(IDS.mara, runAutomationNow, { automationId, test: false });
  await w.settle();
  await w.services.background.settle();
  const run = await w.run(runId as string);
  const step = run.steps[0];
  expect(step?.state).toBe('waiting');
  return { runId: run.id, dispatchId: step?.dispatchId as string, requestId: run.threadRootId as string };
}

async function finished(runId: string) {
  await w.settle();
  await w.services.background.settle();
  return w.run(runId);
}

const inboxRowsAbout = (ids: string[]) =>
  w.services.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.principalId, IDS.mara), inArray(notifications.messageId, ids)));

const chatThreadIds = async () =>
  (await listThreads(w.services.db, { id: IDS.mara, burrowId: w.burrowId }, { room: 'chat' })).threads.map(
    (t) => t.rootId,
  );

describe('a quiet agent step', () => {
  it('leaves no thread and no notification in Chat when its agent answers NO_REPLY, and stays in the run list', async () => {
    const id = await w.publish(checking(true), { name: 'Helpdesk tickets' });
    const { runId, dispatchId, requestId } = await started(id);
    expect(requestId).toBeTruthy();
    // Its request tells nobody, even while the turn works.
    expect(await inboxRowsAbout([requestId])).toEqual([]);

    await w.fakeAgentReply(dispatchId, []);
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    expect(run.steps[0]?.state).toBe('succeeded');
    expect(run.steps[0]?.output.quietRemoved).toBe(true);
    expect(run.threadRootId).toBeNull();
    expect(await loadMessageRow(w.services.db, requestId)).toBeUndefined();
    expect(await chatThreadIds()).not.toContain(requestId);
    expect(await inboxRowsAbout([requestId])).toEqual([]);
    // The run list still has it.
    expect((await w.runs(id)).map((r) => r.id)).toContain(runId);
  });

  it('keeps the thread and tells the person when its agent does post', async () => {
    const id = await w.publish(checking(true), { name: 'Helpdesk tickets, urgent' });
    const { runId, dispatchId, requestId } = await started(id);
    await w.fakeAgentReply(dispatchId, 'An urgent ticket came in: the shop’s checkout is down.');
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    expect(run.steps[0]?.output.quietRemoved).toBeUndefined();
    expect(run.threadRootId).toBe(requestId);
    expect(await chatThreadIds()).toContain(requestId);
    const [answer] = await w.services.db
      .select()
      .from(messages)
      .where(and(eq(messages.threadRootId, requestId), eq(messages.authorId, IDS.dusty)));
    expect(answer).toBeTruthy();
    // The answer is news; the request never was.
    expect((await inboxRowsAbout([answer?.id as string])).length).toBe(1);
    expect(await inboxRowsAbout([requestId])).toEqual([]);
  });

  it('says so in Chat when the run goes wrong after it, in a thread of its own', async () => {
    const id = await w.publish(checking(true, [{ id: 'later', kind: 'wait', minutes: 60 }]), {
      name: 'Helpdesk tickets, then wait',
    });
    const { runId, dispatchId, requestId } = await started(id);
    await w.fakeAgentReply(dispatchId, []);
    const halfway = await finished(runId);
    expect(halfway.steps[0]?.output.quietRemoved).toBe(true);
    expect(halfway.threadRootId).toBeNull();
    await w.ok(IDS.mara, controlAutomationRun, { number: halfway.number, action: 'cancel' });
    const stopped = await finished(runId);
    expect(stopped.threadRootId).toBeTruthy();
    expect(stopped.threadRootId).not.toBe(requestId);
    const notice = await loadMessageRow(w.services.db, stopped.threadRootId as string);
    expect(notice?.text).toContain('automation-runs');
    expect(await chatThreadIds()).toContain(stopped.threadRootId);
  });
});

describe('a quiet request in a thread the run already had', () => {
  it('goes from that thread and its counts, which stay for what was posted before', async () => {
    const id = await w.publish(
      {
        ...checking(true),
        steps: [
          { id: 'hello', kind: 'post_message', text: 'Checking the help desk.' },
          ...checking(true).steps,
        ],
      },
      { name: 'Helpdesk tickets, announced' },
    );
    const { runId: asked } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
    const runId = asked as string;
    await w.settle();
    const waiting = await w.run(runId);
    const root = waiting.threadRootId as string;
    const dispatchId = waiting.steps[1]?.dispatchId as string;
    expect(dispatchId).toBeTruthy();
    // The request is the one reply under what the run posted first.
    const replies = () => w.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect((await replies()).length).toBe(1);
    expect((await loadMessageRow(w.services.db, root))?.replyCount).toBe(1);
    await w.fakeAgentReply(dispatchId, []);
    const run = await finished(runId);
    expect(run.steps[1]?.output.quietRemoved).toBe(true);
    // The run's thread is what it posted first, and stays; the request in it is gone.
    expect(run.threadRootId).toBe(root);
    expect(await replies()).toEqual([]);
    expect((await loadMessageRow(w.services.db, root))?.replyCount).toBe(0);
    expect(await chatThreadIds()).toContain(root);
  });
});

describe('an agent step that isn’t quiet', () => {
  it('keeps its thread after NO_REPLY and tells the person about the request, as before', async () => {
    const id = await w.publish(checking(false), { name: 'Helpdesk tickets, loud' });
    const { runId, dispatchId, requestId } = await started(id);
    expect((await inboxRowsAbout([requestId])).length).toBe(1);
    await w.fakeAgentReply(dispatchId, []);
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    expect(run.threadRootId).toBe(requestId);
    expect(await chatThreadIds()).toContain(requestId);
  });
});
