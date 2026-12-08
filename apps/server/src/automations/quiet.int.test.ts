/**
 * Quiet agent steps (docs/decisions/quiet-runs.md) on a real database: Postgres holds the run's thread, the Chat list
 * read from it and the Inbox rows. A check that runs every quarter hour and finds nothing (`NO_REPLY`) leaves no thread
 * and no notification in Chat, yet stays in the automation's run list; when the agent does post, its answer is told
 * and the thread stays; a run that goes wrong after a quiet step still says so in Chat.
 */
import type { AutomationDefinitionInput, RealtimeEvent } from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { markThreadUnread } from '../chats/mark-unread';
import { listChats, listThreads } from '../chats/read';
import { unreadInThread, unreadRootIds } from '../chats/unread';
import { deleteMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import {
  attachments,
  automationRunSteps,
  automationRuns,
  dispatches,
  messages,
  notifications,
  readStates,
  searchDocuments,
  threadReads,
} from '../db/schema/index';
import { loadMessageRow } from '../read/messages';
import { messagePage, threadView } from '../read/views';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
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

/** The thread the run goes on in, as the server keeps it (its page shows it only once Chat does). */
const threadOf = async (runId: string) =>
  (await w.services.db.select().from(automationRuns).where(eq(automationRuns.id, runId)))[0]?.threadRootId ??
  null;

/** Runs it once and hands back the run, the agent's turn and its request, with Inbox rows written. */
async function started(automationId: string) {
  const { runId } = await w.ok(IDS.mara, runAutomationNow, { automationId, test: false });
  await w.settle();
  await w.services.background.settle();
  const run = await w.run(runId as string);
  const step = run.steps[0];
  expect(step?.state).toBe('waiting');
  return {
    runId: run.id,
    dispatchId: step?.dispatchId as string,
    requestId: (await threadOf(run.id)) as string,
  };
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

/** Mara's Chat: its open threads, those with something new, the Settled shelf and its count. */
const shelf = async () => {
  const listed = await listThreads(
    w.services.db,
    { id: IDS.mara, burrowId: w.burrowId },
    { room: 'chat', state: 'settled' },
  );
  return { settled: listed.threads.map((t) => t.rootId), settledCount: listed.settledCount };
};

const chatNow = async () => ({
  ...(await shelf()),
  open: (
    await listThreads(w.services.db, { id: IDS.mara, burrowId: w.burrowId }, { room: 'chat', state: 'open' })
  ).threads.map((t) => t.rootId),
  unread: [...(await unreadRootIds(w.services.db, IDS.mara, IDS.dmDusty))],
});

/** The preview of Mara's Chat in the list of her chats. */
const chatPreview = async () =>
  (await listChats(w.services.db, { id: IDS.mara, burrowId: w.burrowId })).find((c) => c.id === IDS.dmDusty)
    ?.lastText;

/** What Mara's apps read of a thread and of the room's messages, and what Search finds. */
const asRead = {
  thread: (rootId: string) => threadView(w.services.db, IDS.mara, rootId, {}, { hideQuiet: true }),
  room: async () =>
    (await messagePage(w.services.db, IDS.mara, IDS.dmDusty, { limit: 100, hideQuiet: true })).messages.map(
      (m) => m.id,
    ),
  searchable: async (id: string) =>
    (await w.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id))).length > 0,
};

describe('a quiet agent step', () => {
  it('leaves no thread and no notification in Chat when its agent answers NO_REPLY, and stays in the run list', async () => {
    const id = await w.publish(checking(true), { name: 'Helpdesk tickets' });
    const before = await shelf();
    const previewBefore = await chatPreview();
    const { runId, dispatchId, requestId } = await started(id);
    expect(requestId).toBeTruthy();
    // Its request tells nobody, even while the turn works: no Inbox row, no thread open or settled, no badge in Chat.
    expect(await inboxRowsAbout([requestId])).toEqual([]);
    const during = await chatNow();
    expect(during.open).not.toContain(requestId);
    expect(during.unread).not.toContain(requestId);
    expect(during.settled).not.toContain(requestId);
    expect(during.settledCount).toBe(before.settledCount);
    // Nor in what the apps read or Search finds.
    expect(await asRead.room()).not.toContain(requestId);
    await expect(asRead.thread(requestId)).rejects.toThrow();
    expect(await asRead.searchable(requestId)).toBe(false);
    // Nor as the preview of her Chat.
    expect(await chatPreview()).toBe(previewBefore);
    // The run's page offers no thread to open while Chat has none.
    expect((await w.run(runId)).threadRootId).toBeNull();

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
    expect((await chatNow()).open).not.toContain(requestId);
    expect((await w.run(runId)).threadRootId).toBeNull();
    await w.fakeAgentReply(dispatchId, 'An urgent ticket came in: the shop’s checkout is down.');
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    expect(run.steps[0]?.output.quietRemoved).toBeUndefined();
    expect(run.threadRootId).toBe(requestId);
    // The answer opens the thread in Chat, with something new in it.
    const after = await chatNow();
    expect(after.open).toContain(requestId);
    expect(after.unread).toContain(requestId);
    // The request reads as the start of the agent's answer.
    expect((await asRead.thread(requestId)).root.id).toBe(requestId);
    expect(await asRead.room()).toContain(requestId);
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

describe('a quiet agent step tried again', () => {
  it('leaves nothing in Chat from either attempt when the first was stopped and the second ends with NO_REPLY', async () => {
    const id = await w.publish(
      {
        ...checking(true),
        steps: [{ ...checking(true).steps[0], retries: 1 } as AutomationDefinitionInput['steps'][number]],
      },
      { name: 'Helpdesk tickets, tried again' },
    );
    const { runId, dispatchId: firstTurn, requestId: firstRequest } = await started(id);
    // The first turn is stopped before it said anything, so the step tries again after its pause.
    await w.services.db
      .update(dispatches)
      .set({ state: 'cancelled', cancelReason: 'cancelled', finishedAt: w.now() })
      .where(eq(dispatches.id, firstTurn));
    await w.settle();
    w.advance(10 * 60_000);
    await w.settle();
    await w.services.background.settle();
    const again = await w.run(runId);
    // Attempts count from 0: this is the second.
    expect(again.steps[0]?.attempt).toBe(1);
    expect(again.steps[0]?.state).toBe('waiting');
    const secondTurn = again.steps[0]?.dispatchId as string;
    expect(secondTurn).not.toBe(firstTurn);
    // The first attempt's request, with nothing after it, went before the second asked: that one starts afresh.
    expect(await loadMessageRow(w.services.db, firstRequest)).toBeUndefined();
    const secondRequest = (await threadOf(runId)) as string;
    expect(secondRequest).toBeTruthy();
    expect(secondRequest).not.toBe(firstRequest);
    // While the second turn works, Chat shows no request.
    const during = await chatNow();
    expect(during.open).not.toContain(secondRequest);
    expect(during.unread).not.toContain(secondRequest);

    await w.fakeAgentReply(secondTurn, []);
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    expect(run.threadRootId).toBeNull();
    expect(await loadMessageRow(w.services.db, secondRequest)).toBeUndefined();
    expect(await chatThreadIds()).not.toContain(secondRequest);
  });
});

describe('a quiet agent step tried again', () => {
  it('keeps the earlier request, and says what went wrong under it, when the second try can’t start', async () => {
    const id = await w.publish(
      {
        ...checking(true),
        steps: [{ ...checking(true).steps[0], retries: 1 } as AutomationDefinitionInput['steps'][number]],
        limits: { runTimeoutMinutes: 600, maxConcurrentRuns: 1, maxRunsPerDay: 50, maxTokensPerRun: 1000 },
      },
      { name: 'Helpdesk tickets, out of budget' },
    );
    const { runId, dispatchId: firstTurn, requestId: firstRequest } = await started(id);
    await w.services.db
      .update(dispatches)
      .set({ state: 'cancelled', cancelReason: 'cancelled', finishedAt: w.now() })
      .where(eq(dispatches.id, firstTurn));
    await w.settle();
    // Its first try used up the run's AI budget, so the second can't start.
    await w.services.db
      .update(automationRunSteps)
      .set({ output: sql`${automationRunSteps.output} || '{"earlierTokens": 5000}'::jsonb` })
      .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.idx, 0)));
    w.advance(10 * 60_000);
    const run = await finished(runId);
    expect(run.status).toBe('failed');
    expect(run.threadRootId).toBe(firstRequest);
    const [notice] = await w.services.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.threadRootId, firstRequest),
          eq(messages.authorId, (await loadMessageRow(w.services.db, firstRequest))?.authorId as string),
        ),
      );
    expect(notice?.text).toContain('automation-runs');
    expect(await chatThreadIds()).toContain(firstRequest);
  });
});

describe('a quiet request in a thread the person settled', () => {
  it('leaves the thread settled while the agent works and after NO_REPLY', async () => {
    const id = await w.publish(
      {
        ...checking(true),
        steps: [
          { id: 'hello', kind: 'post_message', text: 'Checking the help desk.' },
          { id: 'pause', kind: 'wait', minutes: 1 },
          ...checking(true).steps,
        ],
      },
      { name: 'Helpdesk tickets, after a pause' },
    );
    const { runId: asked } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
    const runId = asked as string;
    await w.settle();
    const root = (await w.run(runId)).threadRootId as string;
    expect(root).toBeTruthy();
    // Mara settles the run's thread while it waits.
    await w.services.db
      .update(messages)
      .set({ settledAt: w.now(), settledHow: 'person' })
      .where(eq(messages.id, root));
    w.advance(2 * 60_000);
    await w.settle();
    await w.services.background.settle();
    const asking = await w.run(runId);
    const dispatchId = asking.steps[2]?.dispatchId as string;
    expect(dispatchId).toBeTruthy();
    const settled = async () => (await loadMessageRow(w.services.db, root))?.settledAt ?? null;
    expect(await settled()).not.toBeNull();
    expect((await chatNow()).open).not.toContain(root);
    await w.fakeAgentReply(dispatchId, []);
    const run = await finished(runId);
    expect(run.steps[2]?.output.quietRemoved).toBe(true);
    expect(await settled()).not.toBeNull();
    const after = await chatNow();
    expect(after.open).not.toContain(root);
    expect(after.unread).not.toContain(root);
  });
});

describe('a quiet step with the files of what started the run, tried again', () => {
  it('keeps the files for the next try, and they go with its requests when it ends with NO_REPLY', async () => {
    const id = await w.publish(
      {
        ...checking(true),
        steps: [{ ...checking(true).steps[0], retries: 1 } as AutomationDefinitionInput['steps'][number]],
      },
      { name: 'Helpdesk tickets, with a file, tried again' },
    );
    const { runId, dispatchId: firstTurn, requestId: firstRequest } = await started(id);
    const fileId = 'att_quiet-copy-retried';
    await w.services.db.insert(attachments).values({
      id: fileId,
      burrowId: w.burrowId,
      messageId: firstRequest,
      name: 'ticket.pdf',
      contentType: 'application/pdf',
      size: 10,
      state: 'ready',
      url: `/files/${fileId}`,
      uploadedById: IDS.mara,
    });
    await w.services.db
      .update(messages)
      .set({ attachmentIds: [fileId] })
      .where(eq(messages.id, firstRequest));
    const file = async () =>
      (await w.services.db.select().from(attachments).where(eq(attachments.id, fileId)))[0];
    await w.services.db
      .update(dispatches)
      .set({ state: 'cancelled', cancelReason: 'cancelled', finishedAt: w.now() })
      .where(eq(dispatches.id, firstTurn));
    await w.settle();
    w.advance(10 * 60_000);
    await w.settle();
    await w.services.background.settle();
    const again = await w.run(runId);
    expect(again.steps[0]?.attempt).toBe(1);
    // The second try may still read the file it was handed.
    expect(await file()).toBeTruthy();
    expect((await chatNow()).settled).not.toContain(firstRequest);
    await w.fakeAgentReply(again.steps[0]?.dispatchId as string, []);
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    expect(await file()).toBeUndefined();
    expect(await loadMessageRow(w.services.db, firstRequest)).toBeUndefined();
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
    // The request is the one reply under what the run posted first, and moves nothing in Chat: the thread keeps its
    // place, its reply count and its preview.
    const replies = () => w.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect((await replies()).length).toBe(1);
    const first = await loadMessageRow(w.services.db, root);
    expect(first?.replyCount).toBe(0);
    expect(first?.lastReplyAt).toBeNull();
    const row = (
      await listThreads(
        w.services.db,
        { id: IDS.mara, burrowId: w.burrowId },
        { room: 'chat', state: 'open' },
      )
    ).threads.find((t) => t.rootId === root);
    expect(row?.replyCount).toBe(0);
    expect(row?.last).toBeUndefined();
    expect(row?.lastAt).toBe(first?.createdAt.toISOString());
    const [request] = await replies();
    expect((await asRead.thread(root)).replies.map((m) => m.id)).not.toContain(request?.id);
    expect(await asRead.searchable(request?.id as string)).toBe(false);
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

describe('a quiet request in a thread the person had read', () => {
  it.each(['thread', 'room'] as const)(
    'adds nothing new to it while the agent works (read in the %s), and the answer is new',
    async (how) => {
      const id = await w.publish(
        {
          ...checking(true),
          steps: [
            { id: 'hello', kind: 'post_message', text: 'Checking the help desk.' },
            { id: 'pause', kind: 'wait', minutes: 1 },
            ...checking(true).steps,
          ],
        },
        { name: `Helpdesk tickets, read in the ${how}` },
      );
      const { runId: asked } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
      const runId = asked as string;
      await w.settle();
      const root = (await w.run(runId)).threadRootId as string;
      const ord = (await loadMessageRow(w.services.db, root))?.ord as number;
      // Mara reads what the run posted: in the thread, or the room past it.
      if (how === 'thread')
        await w.services.db
          .insert(threadReads)
          .values({ rootId: root, principalId: IDS.mara, lastReadOrd: ord, updatedAt: w.now() })
          .onConflictDoUpdate({
            target: [threadReads.rootId, threadReads.principalId],
            set: { lastReadOrd: ord },
          });
      else
        await w.services.db
          .insert(readStates)
          .values({
            conversationId: IDS.dmDusty,
            principalId: IDS.mara,
            lastReadOrd: ord,
            updatedAt: w.now(),
          })
          .onConflictDoUpdate({
            target: [readStates.conversationId, readStates.principalId],
            set: { lastReadOrd: ord },
          });
      expect((await chatNow()).unread).not.toContain(root);
      w.advance(2 * 60_000);
      await w.settle();
      await w.services.background.settle();
      const dispatchId = (await w.run(runId)).steps[2]?.dispatchId as string;
      expect(dispatchId).toBeTruthy();
      expect((await chatNow()).unread).not.toContain(root);
      await w.fakeAgentReply(dispatchId, 'An urgent ticket came in.');
      await finished(runId);
      expect((await chatNow()).unread).toContain(root);
    },
  );
});

describe('a quiet request after what the person last saw in a thread', () => {
  it('leaves Mark as unread to what was said before it', async () => {
    const id = await w.publish(
      {
        ...checking(true),
        steps: [
          { id: 'hello', kind: 'post_message', text: 'Checking the help desk.' },
          { id: 'pause', kind: 'wait', minutes: 1 },
          ...checking(true).steps,
        ],
      },
      { name: 'Helpdesk tickets, marked unread' },
    );
    const { runId: asked } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
    const runId = asked as string;
    await w.settle();
    const root = (await w.run(runId)).threadRootId as string;
    const first = await loadMessageRow(w.services.db, root);
    await w.services.db
      .insert(threadReads)
      .values({ rootId: root, principalId: IDS.mara, lastReadOrd: first?.ord as number, updatedAt: w.now() });
    w.advance(2 * 60_000);
    await w.settle();
    await w.services.background.settle();
    const [request] = await w.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(request?.quiet).toBe(true);
    expect(request?.authorId).not.toBe(IDS.mara);
    // What the run posted is new again, as if the request weren't there.
    await w.ok(IDS.mara, markThreadUnread, { rootId: root });
    expect(await unreadInThread(w.services.db, IDS.mara, IDS.dmDusty, root)).toBe(1);
  });
});

describe('a quiet request another run goes on in', () => {
  it('leaves that run a thread of its own when it is removed', async () => {
    const id = await w.publish(checking(true), { name: 'Helpdesk tickets, one ticket twice' });
    const { runId, dispatchId, requestId } = await started(id);
    // A second event about the same ticket queues a run that goes on in the first run's thread.
    const { runId: next } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
    const nextId = next as string;
    await w.services.db
      .update(automationRuns)
      .set({ threadRootId: requestId })
      .where(eq(automationRuns.id, nextId));
    await w.fakeAgentReply(dispatchId, []);
    expect((await finished(runId)).steps[0]?.output.quietRemoved).toBe(true);
    await w.settle();
    await w.services.background.settle();
    const second = await w.run(nextId);
    expect(second.status).toBe('waiting');
    const own = await threadOf(nextId);
    expect(own).toBeTruthy();
    expect(own).not.toBe(requestId);
    await w.fakeAgentReply(second.steps[0]?.dispatchId as string, []);
    expect((await finished(nextId)).status).toBe('succeeded');
  });
});

describe('a quiet request with the files of what started the run', () => {
  it('goes with its copies when no later step can use them', async () => {
    const id = await w.publish(checking(true), { name: 'Helpdesk tickets, with a file' });
    const { runId, dispatchId, requestId } = await started(id);
    // The copy of an email's file the run put on its request (the email keeps its own).
    const fileId = 'att_quiet-copy';
    await w.services.db.insert(attachments).values({
      id: fileId,
      burrowId: w.burrowId,
      messageId: requestId,
      name: 'ticket.pdf',
      contentType: 'application/pdf',
      size: 10,
      state: 'ready',
      url: `/files/${fileId}`,
      uploadedById: IDS.mara,
    });
    await w.services.db
      .update(messages)
      .set({ attachmentIds: [fileId] })
      .where(eq(messages.id, requestId));
    await w.fakeAgentReply(dispatchId, []);
    const run = await finished(runId);
    expect(run.steps[0]?.output.quietRemoved).toBe(true);
    expect(await loadMessageRow(w.services.db, requestId)).toBeUndefined();
    expect((await shelf()).settled).not.toContain(requestId);
  });

  it('stays out of Chat while a later step may still use them, and after', async () => {
    const id = await w.publish(checking(true, [{ id: 'later', kind: 'wait', minutes: 1 }]), {
      name: 'Helpdesk tickets, with a file, then wait',
    });
    const { runId, dispatchId, requestId } = await started(id);
    const fileId = 'att_quiet-copy-kept';
    await w.services.db.insert(attachments).values({
      id: fileId,
      burrowId: w.burrowId,
      messageId: requestId,
      name: 'ticket.pdf',
      contentType: 'application/pdf',
      size: 10,
      state: 'ready',
      url: `/files/${fileId}`,
      uploadedById: IDS.mara,
    });
    await w.services.db
      .update(messages)
      .set({ attachmentIds: [fileId] })
      .where(eq(messages.id, requestId));
    await w.fakeAgentReply(dispatchId, []);
    await finished(runId);
    w.advance(2 * 60_000);
    const run = await finished(runId);
    expect(run.status).toBe('succeeded');
    const now = await chatNow();
    expect([...now.open, ...now.settled, ...now.unread]).not.toContain(requestId);
    // Once the run is done with them, the request and its copies go: the run keeps no link to a thread.
    expect(run.threadRootId).toBeNull();
    expect(await loadMessageRow(w.services.db, requestId)).toBeUndefined();
    expect(await w.services.db.select().from(attachments).where(eq(attachments.id, fileId))).toEqual([]);
  });
});

describe('quiet runs about the same item in one thread', () => {
  it.each([
    ['in the order they started', [0, 1]],
    ['the later one first', [1, 0]],
    ['three, in the order they started', [0, 1, 2]],
    ['three, the middle one last', [0, 2, 1]],
  ] as const)('leave nothing in Chat at any point when all end with NO_REPLY: %s', async (named, order) => {
    const id = await w.publish(
      {
        ...checking(true),
        limits: { runTimeoutMinutes: 600, maxConcurrentRuns: 3, maxRunsPerDay: 50 },
      },
      { name: `Helpdesk tickets, one ticket, ${named}` },
    );
    const before = await shelf();
    const frames: RealtimeEvent[] = [];
    const off = w.services.bus.onFrame((f) => frames.push(f.event));
    const first = await started(id);
    const root = first.requestId;
    const runs = [{ runId: first.runId, turn: first.dispatchId }];
    // Later events about the same ticket start runs that go on in the first run's thread.
    for (let n = 1; n < order.length; n++) {
      const { runId: next } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
      await w.services.db
        .update(automationRuns)
        .set({ threadRootId: root })
        .where(eq(automationRuns.id, next as string));
      await w.settle();
      await w.services.background.settle();
      const run = await w.run(next as string);
      expect(await threadOf(run.id)).toBe(root);
      runs.push({ runId: run.id, turn: run.steps[0]?.dispatchId as string });
    }
    const nowhere = async () => {
      const now = await chatNow();
      expect([...now.open, ...now.settled, ...now.unread]).not.toContain(root);
      expect(now.settledCount).toBe(before.settledCount);
    };
    await nowhere();
    for (const n of order) {
      // Between a turn's end and its step settling too.
      await w.fakeAgentReply(runs[n]?.turn as string, []);
      await nowhere();
      await w.settle();
      await w.services.background.settle();
      await nowhere();
    }
    for (const r of runs) expect((await w.run(r.runId)).status).toBe('succeeded');
    // Every run's page heard that its thread is gone, not only the run that ended last.
    for (const r of runs) {
      const last = frames.filter((f) => f.type === 'automation.run.updated' && f.run.id === r.runId).at(-1) as
        | { run: { threadRootId: string | null } }
        | undefined;
      expect(last?.run.threadRootId).toBeNull();
    }
    off();
    expect(await loadMessageRow(w.services.db, root)).toBeUndefined();
    expect(await w.services.db.select().from(messages).where(eq(messages.threadRootId, root))).toEqual([]);
  });
});

describe('a quiet request in a thread where another run’s step waits for T3 Code', () => {
  it('stays while that step will go on in a new turn there', async () => {
    const id = await w.publish(
      { ...checking(true), limits: { runTimeoutMinutes: 600, maxConcurrentRuns: 2, maxRunsPerDay: 50 } },
      { name: 'Helpdesk tickets, one ticket, handed over' },
    );
    const first = await started(id);
    const root = first.requestId;
    const { runId: next } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
    const nextId = next as string;
    await w.services.db
      .update(automationRuns)
      .set({ threadRootId: root })
      .where(eq(automationRuns.id, nextId));
    await w.settle();
    await w.services.background.settle();
    const waiting = await w.run(nextId);
    const handed = waiting.steps[0]?.dispatchId as string;
    // A T3 Code connection that doesn't answer: the engine keeps waiting for its thread.
    const t3 = await insertConnection(w.services, {
      catalogId: 't3code',
      burrowId: w.burrowId,
      label: 'T3 Code',
      handle: 't3',
      fields: { url: 'http://t3.example.com:9' },
      secret: 'not-a-token',
    });
    // Its turn handed its wait for a T3 Code thread to Whombat and ended: the step waits on, and a new turn of it will
    // answer in this thread.
    await w.services.db
      .update(dispatches)
      .set({
        state: 'done',
        finishedAt: w.now(),
        waitsOn: { connectionId: t3, threadId: 'thread-1', settled: false, at: w.now().toISOString() },
      })
      .where(eq(dispatches.id, handed));
    await w.settle();
    expect((await w.run(nextId)).steps[0]?.state).toBe('waiting');
    await w.fakeAgentReply(first.dispatchId, []);
    expect((await finished(first.runId)).status).toBe('succeeded');
    // The thread the waiting step answers in is still there, out of Chat.
    expect(await loadMessageRow(w.services.db, root)).toBeTruthy();
    expect(await threadOf(nextId)).toBe(root);
    expect((await chatNow()).open).not.toContain(root);
  });
});

/** A quiet step that asks under what the run posted first: the run, the request's thread and the step's turn. */
async function askedUnder(name: string) {
  const id = await w.publish(
    {
      ...checking(true),
      steps: [
        { id: 'hello', kind: 'post_message', text: 'Checking the help desk.' },
        ...checking(true).steps,
      ],
    },
    { name },
  );
  const { runId: asked } = await w.ok(IDS.mara, runAutomationNow, { automationId: id, test: false });
  const runId = asked as string;
  await w.settle();
  const waiting = await w.run(runId);
  const root = waiting.threadRootId as string;
  const dispatchId = waiting.steps[1]?.dispatchId as string;
  expect(dispatchId).toBeTruthy();
  const [request] = await w.services.db.select().from(messages).where(eq(messages.threadRootId, root));
  expect(request?.quiet).toBe(true);
  return { runId, root, dispatchId, requestId: request?.id as string };
}

describe('a quiet request in a thread the person acts in', () => {
  it('keeps the thread when the person removes its first message while the agent works on the request', async () => {
    const { runId, root, dispatchId, requestId } = await askedUnder('Helpdesk tickets, thread removed');
    await expect(w.commit(IDS.mara, deleteMessage, { messageId: root })).rejects.toThrow();
    expect(await loadMessageRow(w.services.db, root)).toBeTruthy();
    expect(await loadMessageRow(w.services.db, requestId)).toBeTruthy();
    await w.fakeAgentReply(dispatchId, 'An urgent ticket came in.');
    expect((await finished(runId)).status).toBe('succeeded');
    expect((await asRead.thread(root)).replies.map((m) => m.id)).toContain(requestId);
  });

  it('removes the request when the agent says nothing, though the person replied there meanwhile', async () => {
    const { runId, root, dispatchId, requestId } = await askedUnder('Helpdesk tickets, a reply meanwhile');
    await w.ok(IDS.mara, sendMessage, { conversationId: IDS.dmDusty, threadRootId: root, text: 'Any news?' });
    // Her reply doesn't show the request, which nobody answered yet.
    expect((await asRead.thread(root)).replies.map((m) => m.id)).not.toContain(requestId);
    await w.fakeAgentReply(dispatchId, []);
    const run = await finished(runId);
    expect(run.steps[1]?.output.quietRemoved).toBe(true);
    expect(await loadMessageRow(w.services.db, requestId)).toBeUndefined();
    const replies = (await asRead.thread(root)).replies;
    expect(replies.map((m) => m.text)).toContain('Any news?');
    expect(replies.map((m) => m.id)).not.toContain(requestId);
  });
});

describe('a quiet request and other automations', () => {
  it('starts none that listens for messages', async () => {
    const listener = await w.publish(
      {
        version: 1,
        conversationId: IDS.dmDusty,
        triggers: [
          {
            kind: 'message_posted',
            conversationId: IDS.dmDusty,
            contains: ['tickets'],
            includeAgents: true,
            includeReplies: true,
          },
        ],
        steps: [{ id: 'tell', kind: 'post_message', text: 'Seen.' }],
        limits: { runTimeoutMinutes: 60, maxConcurrentRuns: 2, maxRunsPerDay: 10 },
      },
      { name: 'Anything about tickets' },
    );
    const id = await w.publish(checking(true), { name: 'Helpdesk tickets, others listen' });
    const { runId, dispatchId } = await started(id);
    await w.fakeAgentReply(dispatchId, []);
    expect((await finished(runId)).status).toBe('succeeded');
    await w.settle();
    expect(await w.runs(listener)).toEqual([]);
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
