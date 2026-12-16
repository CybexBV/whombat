/**
 * The update that removes Projects, Software development, Whombat's council and checklists: its one-time data
 * migration (`0141_retire_projects.sql`) ends only what that work left behind, a `/code` prompt sent as a project
 * before the update is never tried again, what a box rolled back to the release before makes meanwhile never runs after
 * it updates again, the old apps' calls get answers their contracts accept, and the release before can still read and
 * write the database. Postgres because the migration is SQL over the real tables, a retry, a claim and a decision are
 * commits, and the rollback check reads what the migration authority recorded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IDLE_EXECUTION, RetryDispatchResponse, T3ThreadUpdate } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decideApproval } from '../commands/approvals';
import { updateBurrow } from '../commands/burrows';
import { defineCommand } from '../commit/types';
import { BACKFILLS } from '../db/backfills';
import { evaluateSchema, resolveCompat } from '../db/compat';
import { MIGRATIONS_FOLDER, readMigrations, readSchemaState } from '../db/migrate';
import { endRetiredWork } from '../db/retired-work';
import {
  accounts,
  approvals,
  burrows,
  catalogConnections,
  codeProjectThreads,
  conversations,
  councils,
  delegations,
  dispatches,
  messages,
  plans,
  principals,
  projects,
  searchDocuments,
  t3Watches,
} from '../db/schema/index';
import { briefAgent } from '../domain/agent-brief';
import { postMessage } from '../domain/messages';
import { tServer } from '../i18n/catalog';
import { clearLocaleCache } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import { chatRootAnswer } from '../managed/chat-root';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow, loadMessages } from '../read/messages';
import { decidablePendingCount } from '../read/work';
import { retiredRoutes } from '../routes/retired';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { recordTurnFailure } from '../runtime/failure';
import { OLD_PROJECT_BRIEF } from '../runtime/retired';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { accountOf, sessionFor } from '../test/tokens';
import { dispatchWaitsOnPlan, t3ThreadsOf } from './follow';
import { t3HandoffsOf } from './handoffs';
import { T3Watcher } from './watch';

const t = useTestServer({ seed: true, app: true });
const MIGRATION = '0141_retire_projects';
const CONNECTION = 'cnc_t3_retire';
const PROJECT_CHAT = 'cnv_old_project_chat';
const RUNNER = 'rnr_retire';
/** A brief as the release before wrote it for a `/code` prompt sent as a project. */
const AS_PROJECT = `${OLD_PROJECT_BRIEF}, with its T3 Code project. Then project_roadmap with one milestone.`;
/** The person's own prompt that only names a project tool. */
const OWN_WORDS = 'Rename project_start_date to started_on, and leave project_roadmap as it is.';

const db = () => t.services.db;
let mara = '';

/** The migration's statements, run as the migration authority runs them. */
async function migrate() {
  const text = readFileSync(join(MIGRATIONS_FOLDER, `${MIGRATION}.sql`), 'utf8');
  for (const statement of text.split('--> statement-breakpoint')) await t.services.sql.unsafe(statement);
}

/** A message of Mara's in her chat with Dusty, with the brief Whombat gave Dusty with it. */
const briefed = defineCommand({
  name: 'test_briefed_message',
  schema: z.object({ text: z.string(), brief: z.string() }),
  async apply(tx, ctx, input) {
    const conversation = await loadConversationRow(tx, IDS.dmDusty);
    if (!conversation) throw new Error('no chat');
    const posted = await postMessage(ctx, { conversation, text: input.text });
    await briefAgent(ctx, { messageId: posted.id, agentId: IDS.dusty, brief: input.brief });
    return posted.id;
  },
});

async function briefedMessage(text: string, brief: string): Promise<string> {
  const res = await t.commit(IDS.mara, briefed, { text, brief });
  if (res.status !== 'ok') throw new Error('post failed');
  return res.result;
}

let n = 0;
async function turn(over: Partial<typeof dispatches.$inferInsert> = {}): Promise<string> {
  const id = `dsp_retire_${++n}`;
  await db()
    .insert(dispatches)
    .values({
      id,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'dm',
      conversationId: IDS.dmDusty,
      state: 'queued',
      onBehalfOfAccountId: mara,
      createdAt: new Date(),
      ...over,
    });
  return id;
}

async function watch(threadId: string, over: Partial<typeof t3Watches.$inferInsert> = {}) {
  await db()
    .insert(t3Watches)
    .values({
      burrowId: t.burrowId,
      connectionId: CONNECTION,
      threadId,
      title: `Dusty - ${threadId}`,
      conversationId: IDS.dmDusty,
      agentId: IDS.dusty,
      personId: IDS.mara,
      armedAt: new Date(),
      ...over,
    });
}

/** Marks a watch as the release before marked a council's member: inserts leave that column out, as the runtime does. */
const ofCouncil = (threadId: string) =>
  t.services.sql`update t3_watches set council_id = 'cnl_old1' where thread_id = ${threadId}`;

/** Something the assistant asked, waiting for the person, in `conversationId`. */
let asks = 9000;
async function ask(conversationId: string): Promise<number> {
  const number = ++asks;
  await db()
    .insert(approvals)
    .values({
      id: `apr_retire_${number}`,
      burrowId: t.burrowId,
      number,
      requesterId: IDS.dusty,
      keyId: 'connections.read',
      action: { type: 'custom', params: { name: 'Check', keyId: 'connections.read', data: {} } },
      title: 'Check the build',
      question: 'May I check the build?',
      conditions: [
        { id: 'person', kind: 'person_approves', label: 'Mara', met: false, approverIds: [IDS.mara] },
      ],
      execution: IDLE_EXECUTION,
      conversationId,
      createdAt: new Date(),
    });
  return number;
}

const approvalOf = async (number: number) =>
  (
    await db()
      .select()
      .from(approvals)
      .where(and(eq(approvals.burrowId, t.burrowId), eq(approvals.number, number)))
  )[0];

const stateOf = async (id: string) =>
  (await db().select({ state: dispatches.state }).from(dispatches).where(eq(dispatches.id, id)))[0]?.state;

const turnOf = async (id: string) => (await db().select().from(dispatches).where(eq(dispatches.id, id)))[0];

const watchedThreads = async () =>
  (await db().select({ threadId: t3Watches.threadId }).from(t3Watches)).map((r) => r.threadId).sort();

/** A card of Whombat's own council or of a checklist, as the release before wrote it. */
const card = (kind: string, title: string) => ({ kind, title, note: 'Three agreed.', tasks: [] }) as never;

/** A message of Dusty's in Mara's chat, with `card`. */
async function cardMessage(id: string, text: string, withCard: unknown) {
  await db()
    .insert(messages)
    .values({
      id,
      text,
      card: withCard as never,
      burrowId: t.burrowId,
      conversationId: IDS.dmDusty,
      authorId: IDS.dusty,
      createdAt: new Date(),
    });
}

/** The search entry of message `id`, with `text`. */
const entry = (id: string, text: string) => ({
  id,
  burrowId: t.burrowId,
  type: 'MESSAGE' as const,
  conversationId: IDS.dmDusty,
  authorId: IDS.dusty,
  text,
  link: { type: 'message', conversationId: IDS.dmDusty, messageId: id } as never,
  createdAt: new Date(),
});

const entryText = async (id: string) =>
  (
    await db().select({ text: searchDocuments.text }).from(searchDocuments).where(eq(searchDocuments.id, id))
  )[0]?.text;

const step = (id: string, state: 'done' | 'active' | 'queued', stateLabel: string) => ({
  id,
  title: `Milestone ${id}`,
  state,
  stateLabel,
  runId: null,
  approvalId: null,
  automationRunId: null,
  dispatchId: null,
  note: null,
  updatedAt: null,
  refs: { runNumber: null, approvalNumber: null, automationRunNumber: null },
});

beforeAll(async () => {
  mara = await accountOf(t.services, IDS.mara);
  const now = new Date();
  await db().insert(catalogConnections).values({
    id: CONNECTION,
    burrowId: t.burrowId,
    catalogId: 't3code',
    label: 'thetitan',
    handle: 't3',
    transport: 'mcp',
    signIn: 'password',
    baseUrl: 'http://t3.invalid',
  });
  await db().insert(conversations).values({
    id: PROJECT_CHAT,
    burrowId: t.burrowId,
    kind: 'dm',
    slug: 'old-project-chat',
    title: 'Demo site',
    taskKey: 'code-project:cdp_old1',
  });
  await db()
    .insert(councils)
    .values({
      id: 'cnl_old1',
      burrowId: t.burrowId,
      conversationId: IDS.dmDusty,
      agentId: IDS.dusty,
      connectionId: CONNECTION,
      kind: 'review' as never,
      seats: [],
      title: 'Review the buttons',
      question: 'Are the buttons right?',
      stage: 'research' as never,
      roundsMax: 1,
      createdAt: now,
      updatedAt: now,
    });
  await db().insert(delegations).values({
    id: 'dlg_old1',
    burrowId: t.burrowId,
    conversationId: IDS.dmDusty,
    agentId: IDS.dusty,
    connectionId: CONNECTION,
    title: 'Tidy the footer',
    stage: 'working',
    atOnce: 2,
    createdAt: now,
    updatedAt: now,
  });
});

describe('the one-time migration', () => {
  it('stops only what retired work left: mixed watches, their wakes, retired turns and old /code projects', async () => {
    // A wake only a handed-over thread needs, and one a council's thread shares with an ordinary hand-over.
    const retiredWake = await turn({ trigger: 't3_thread' });
    const sharedWake = await turn({ trigger: 't3_thread' });
    await watch('mcp:handed', { dispatchId: retiredWake });
    await watch('mcp:council', { dispatchId: sharedWake });
    // Inserts leave the retired columns out, as the runtime does: the release before wrote them.
    await t.services.sql`update t3_watches set handed = true where thread_id = 'mcp:handed'`;
    await t.services.sql`update t3_watches set council_id = 'cnl_old1' where thread_id = 'mcp:council'`;
    await watch('mcp:ordinary', { dispatchId: sharedWake });
    await watch('mcp:project-chat', { conversationId: PROJECT_CHAT });
    await watch('mcp:kept');
    // A wake only a council's thread asked for that failed, its Try again and the turn it carried on as after a usage
    // limit; and an ordinary wake that failed, with its Try again.
    const failedWake = await turn({ trigger: 't3_thread', state: 'failed' });
    await watch('mcp:council-failed', { dispatchId: failedWake });
    await ofCouncil('mcp:council-failed');
    const wakeRetry = await turn({ trigger: 'retry', retryOfId: failedWake });
    const wakeCarried = await turn({
      trigger: 't3_thread',
      retryOfId: failedWake,
      requeuedFor: 'usage_limit',
    });
    const keptFailed = await turn({ trigger: 't3_thread', state: 'failed' });
    await watch('mcp:kept-failed', { dispatchId: keptFailed });
    const keptRetry = await turn({ trigger: 'retry', retryOfId: keptFailed });
    // Turns of retired kinds, one in a project chat, and `/code` prompts sent before the update.
    const councilTurn = await turn({ trigger: 'council' });
    const readingTurn = await turn({ trigger: 'code_kinds', state: 'claimed' });
    const projectChatTurn = await turn({ conversationId: PROJECT_CHAT });
    const asProject = await briefedMessage('/code Fix the login', AS_PROJECT);
    const oldCode = await turn({ messageId: asProject });
    const asJob = await briefedMessage('/code Fix the logout', 'Hand this to T3 Code with t3_thread_launch.');
    const plainCode = await turn({ messageId: asJob });
    // The person's own prompt names project tools without being one the release before sent as a project.
    const ownPrompt = await turn({ messageId: await briefedMessage('/code Rename the field', OWN_WORDS) });
    const tracker = await turn({ trigger: 'automation' });
    const finished = await turn({ trigger: 'council', state: 'done' });
    // Try again on a council's turn, and on that try: a retry's own kind is `retry`.
    const retried = await turn({ trigger: 'retry', retryOfId: finished, state: 'failed' });
    const retriedAgain = await turn({ trigger: 'retry', retryOfId: retried });
    // Asked in a project's chat, and asked in Chat.
    const projectAsk = await ask(PROJECT_CHAT);
    const chatAsk = await ask(IDS.dmDusty);
    // A thread the person handed over, and one Dusty only shows.
    await db()
      .insert(codeProjectThreads)
      .values([
        {
          connectionId: CONNECTION,
          threadId: 'mcp:handed',
          burrowId: t.burrowId,
          origin: 'person',
          firstSeenAt: new Date(),
          updatedAt: new Date(),
        },
        {
          connectionId: CONNECTION,
          threadId: 'mcp:shown',
          burrowId: t.burrowId,
          origin: 'person',
          firstSeenAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
    await t.services
      .sql`update code_project_threads set state = 'handed', handed_at = now() where thread_id = 'mcp:handed'`;
    // A project's roadmap, and a plan that is no project's.
    await db()
      .insert(plans)
      .values([
        {
          id: 'pln_roadmap',
          burrowId: t.burrowId,
          title: 'Roadmap',
          conversationId: IDS.dmDusty,
          steps: [step('a', 'done', 'Done'), step('b', 'active', 'In progress'), step('c', 'queued', 'Next')],
        },
        {
          id: 'pln_other',
          burrowId: t.burrowId,
          title: 'Move the office',
          conversationId: IDS.dmDusty,
          steps: [step('a', 'active', 'In progress')],
        },
      ]);
    await db().insert(projects).values({
      id: 'prj_old1',
      burrowId: t.burrowId,
      title: 'Demo site',
      planId: 'pln_roadmap',
      conversationId: IDS.dmDusty,
      agentId: IDS.dusty,
      personId: IDS.mara,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await migrate();

    expect(await watchedThreads()).toEqual(['mcp:kept', 'mcp:kept-failed', 'mcp:ordinary']);
    expect(await stateOf(retiredWake)).toBe('cancelled');
    expect(await stateOf(sharedWake)).toBe('queued');
    for (const id of [
      councilTurn,
      readingTurn,
      projectChatTurn,
      oldCode,
      retriedAgain,
      wakeRetry,
      wakeCarried,
    ])
      expect(await stateOf(id)).toBe('cancelled');
    for (const id of [plainCode, ownPrompt, tracker, keptRetry]) expect(await stateOf(id)).toBe('queued');
    // The failed wake keeps the mark that says whose it was, now that its watch is gone; the kept one has none.
    expect(await turnOf(failedWake)).toMatchObject({ state: 'failed', error: 'retired' });
    expect(await turnOf(keptFailed)).toMatchObject({ state: 'failed', error: null });
    expect(await stateOf(finished)).toBe('done');
    // What the release before would carry on, were it run again, has ended: nothing of it starts there.
    expect((await db().select().from(projects).where(eq(projects.id, 'prj_old1')))[0]).toMatchObject({
      state: 'withdrawn',
      endedAt: expect.any(Date),
    });
    expect((await db().select().from(councils).where(eq(councils.id, 'cnl_old1')))[0]).toMatchObject({
      state: 'stopped',
      endedAt: expect.any(Date),
    });
    expect((await db().select().from(delegations).where(eq(delegations.id, 'dlg_old1')))[0]).toMatchObject({
      stage: 'stopped',
      endedAt: expect.any(Date),
    });
    expect(await approvalOf(projectAsk)).toMatchObject({
      state: 'declined',
      decidedById: IDS.dusty,
      decidedAt: expect.any(Date),
    });
    expect(await approvalOf(chatAsk)).toMatchObject({ state: 'pending', decidedAt: null });
    const threads = await t.services.sql<{ state: string }[]>`
      select state from code_project_threads where connection_id = ${CONNECTION}`;
    expect(threads.map((r) => r.state)).toEqual(['shown', 'shown']);
    const [roadmap, other] = await Promise.all(
      ['pln_roadmap', 'pln_other'].map(
        async (id) => (await db().select().from(plans).where(eq(plans.id, id)))[0],
      ),
    );
    expect(roadmap?.steps.map((s) => s.state)).toEqual(['done', 'cancelled', 'cancelled']);
    expect(other?.steps.map((s) => s.state)).toEqual(['active']);

    // Running it again changes nothing: the surviving work stays as it is.
    await migrate();
    expect(await watchedThreads()).toEqual(['mcp:kept', 'mcp:kept-failed', 'mcp:ordinary']);
    for (const id of [sharedWake, plainCode, ownPrompt, tracker, keptRetry])
      expect(await stateOf(id)).toBe('queued');
    await db()
      .update(dispatches)
      .set({ state: 'done' })
      .where(inArray(dispatches.id, [sharedWake, plainCode, ownPrompt, tracker, keptRetry]));
    await db().update(approvals).set({ state: 'declined' }).where(eq(approvals.number, chatAsk));
  });
});

describe('after the update', () => {
  async function failed(messageId: string | null, over: Partial<typeof dispatches.$inferInsert> = {}) {
    return turn({
      messageId,
      ...over,
      state: 'failed',
      failure: {
        code: 'provider',
        reason: 'The AI was busy.',
        messageId: null,
        retriedAt: null,
        retryDispatchId: null,
      },
    });
  }

  async function retry(dispatchId: string) {
    const { cookie } = await sessionFor(t.services, IDS.mara);
    return t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/dispatches/${dispatchId}/retry`,
      headers: { cookie },
    });
  }

  it('never tries an old /code prompt sent as a project again, nor a retired kind of turn; a /code job still is', async () => {
    const asProject = await briefedMessage('/code Add dark mode', AS_PROJECT);
    const oldCode = await failed(asProject);
    const council = await failed(null, { trigger: 'council' });
    // A Try again on a council's turn that failed too, and a turn in a project's chat.
    const councilRetry = await failed(null, { trigger: 'retry', retryOfId: council });
    const inProjectChat = await failed(null, { conversationId: PROJECT_CHAT });
    for (const id of [oldCode, council, councilRetry, inProjectChat]) {
      const res = await retry(id);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'conflict' } });
    }
    const tried = await db()
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(inArray(dispatches.retryOfId, [oldCode, council, councilRetry, inProjectChat]));
    expect(tried.filter((r) => r.id !== councilRetry)).toEqual([]);

    // A wake only a council's thread asked for: refused while its watch is there, and once the start's clean-up took the
    // watch away. A wake an ordinary hand-over asked for is tried again.
    const councilWake = await failed(null, { trigger: 't3_thread' });
    await watch('mcp:council-wake', { dispatchId: councilWake });
    await ofCouncil('mcp:council-wake');
    expect((await retry(councilWake)).statusCode).toBe(409);
    await endRetiredWork(t.services);
    expect((await retry(councilWake)).statusCode).toBe(409);
    expect(await db().select().from(dispatches).where(eq(dispatches.retryOfId, councilWake))).toEqual([]);
    const keptWake = await failed(null, { trigger: 't3_thread' });
    await watch('mcp:kept-wake', { dispatchId: keptWake });
    const keptRetry = await retry(keptWake);
    expect(keptRetry.statusCode, keptRetry.body).toBe(200);
    await db()
      .update(dispatches)
      .set({ state: 'done' })
      .where(eq(dispatches.id, RetryDispatchResponse.parse(keptRetry.json()).dispatchId));
    await db().delete(t3Watches).where(eq(t3Watches.threadId, 'mcp:kept-wake'));

    // An ordinary turn whose error reads as the mark the start-up leaves: the mark counts only in a chain that began as a
    // wake, so it is tried again, and the start-up leaves that try queued.
    const ordinary = await failed(null, { error: 'retired' });
    const ordinaryRetry = await retry(ordinary);
    expect(ordinaryRetry.statusCode, ordinaryRetry.body).toBe(200);
    const ordinaryAgain = RetryDispatchResponse.parse(ordinaryRetry.json()).dispatchId;
    await endRetiredWork(t.services);
    expect(await stateOf(ordinaryAgain)).toBe('queued');
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, ordinaryAgain));

    // A /code job, and a prompt of the person's own that only names project tools, are tried again.
    for (const brief of ['Hand this to T3 Code with t3_thread_launch.', OWN_WORDS]) {
      const job = await failed(await briefedMessage('/code Add light mode', brief));
      const res = await retry(job);
      expect(res.statusCode, res.body).toBe(200);
      const again = RetryDispatchResponse.parse(res.json()).dispatchId;
      expect(await stateOf(again)).toBe('queued');
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, again));
    }
  });

  it('records a failure in a project’s chat without a word there, and carries nothing on after a limit', async () => {
    const id = await turn({ conversationId: PROJECT_CHAT, state: 'failed' });
    const [row] = await db().select().from(dispatches).where(eq(dispatches.id, id));
    if (!row) throw new Error('no turn');
    const res = await runInDispatchScope(dispatchScopeOf(row), () =>
      t.commit(IDS.dusty, recordTurnFailure, {
        dispatchId: id,
        code: 'usage_limit',
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
        fallbackText: 'I hit a limit.',
      }),
    );
    expect(res).toMatchObject({ status: 'ok', result: { code: 'usage_limit', messageId: null } });
    expect(await db().select().from(dispatches).where(eq(dispatches.retryOfId, id))).toEqual([]);
    expect(await db().select().from(messages).where(eq(messages.conversationId, PROJECT_CHAT))).toEqual([]);
  });

  it('says nothing in Chat when a turn of retired work fails there', async () => {
    const id = await turn({ trigger: 'council', state: 'failed' });
    const [row] = await db().select().from(dispatches).where(eq(dispatches.id, id));
    if (!row) throw new Error('no turn');
    const before = await db()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.conversationId, IDS.dmDusty));
    const res = await runInDispatchScope(dispatchScopeOf(row), () =>
      t.commit(IDS.dusty, recordTurnFailure, {
        dispatchId: id,
        code: 'provider',
        fallbackText: 'I got stuck.',
      }),
    );
    expect(res).toMatchObject({ status: 'ok', result: { messageId: null } });
    const after = await db()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.conversationId, IDS.dmDusty));
    expect(after).toHaveLength(before.length);
  });

  it('lets the person clear an ask left in a project’s chat, never run it, and counts it nowhere', async () => {
    const viewer = { id: IDS.mara, kind: 'person' as const };
    const before = await decidablePendingCount(db(), t.burrowId, viewer);
    const number = await ask(PROJECT_CHAT);
    expect(await decidablePendingCount(db(), t.burrowId, viewer)).toBe(before);
    await expect(t.commit(IDS.mara, decideApproval, { number, decision: 'approve' })).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(await approvalOf(number)).toMatchObject({ state: 'pending' });
    expect(await t.commit(IDS.mara, decideApproval, { number, decision: 'decline' })).toMatchObject({
      status: 'ok',
    });
    expect(await approvalOf(number)).toMatchObject({ state: 'declined', decidedById: IDS.mara });
    // Nothing is said in the hidden chat, and nobody is woken there.
    expect(await db().select().from(messages).where(eq(messages.conversationId, PROJECT_CHAT))).toEqual([]);
    expect(
      await db()
        .select()
        .from(dispatches)
        .where(and(eq(dispatches.conversationId, PROJECT_CHAT), eq(dispatches.state, 'queued'))),
    ).toEqual([]);
  });

  it('drops a council’s card from a thread read on the root socket, keeping the message’s words', async () => {
    await db()
      .insert(messages)
      .values({
        id: 'msg_old_council',
        burrowId: t.burrowId,
        conversationId: IDS.dmDusty,
        authorId: IDS.dusty,
        createdAt: new Date(),
        text: 'The council agreed.',
        card: { kind: 'council', councilId: 'cnl_old1' } as never,
      });
    const res = await chatRootAnswer(t.services, 'GET', ['threads', 'msg_old_council']);
    expect(res.status).toBe(200);
    const body = res.body as { messages: { id: string; text: string; card: unknown }[] };
    expect(body.messages.find((m) => m.id === 'msg_old_council')).toMatchObject({
      text: 'The council agreed.',
      card: null,
    });
  });

  it('answers every retired call of an older app as its contract says: reads empty or off, changes refused', async () => {
    const [account] = await db().select().from(accounts).where(eq(accounts.id, mara));
    const [principal] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
    const [burrow] = await db().select().from(burrows).where(eq(burrows.id, t.burrowId));
    if (!account || !principal || !burrow) throw new Error('seed');
    // Only switching something off (or forgetting it) goes through, changing nothing; one read is sent as a visit.
    const answers = new Set([
      'software.setOn',
      'burrows.setProjects',
      'councils.resetSetup',
      'codeProjects.visit',
    ]);
    const call = (def: (typeof retiredRoutes)[number], body: Record<string, unknown>) =>
      def.handler({
        params: {
          burrow: 'burrow-hq',
          codeProjectId: 'cdp_old1',
          tile: 'landed',
          conversationId: IDS.dmDusty,
        },
        query: { range: 'today' },
        body,
        auth: { account },
        access: { burrow, principal },
        services: t.services,
      } as never);
    expect(retiredRoutes).toHaveLength(29);
    for (const def of retiredRoutes) {
      const { id, method } = def.endpoint;
      if (method === 'GET' || answers.has(id)) {
        const answer = await call(def, { on: false, projects: false });
        expect(def.endpoint.response.safeParse(answer).success, id).toBe(true);
      } else {
        const refused = await call(def, {}).then(
          () => null,
          (err: unknown) => err,
        );
        expect(refused, id).toBeInstanceOf(ApiError);
        expect(refused, id).toMatchObject({ code: 'conflict', message: expect.stringMatching(/\S/) });
      }
    }
    // Switching one on is a change, and refused.
    for (const id of ['software.setOn', 'burrows.setProjects']) {
      const def = retiredRoutes.find((d) => d.endpoint.id === id);
      if (!def) throw new Error(id);
      await expect(call(def, { on: true, projects: true })).rejects.toMatchObject({ code: 'conflict' });
    }
    // A person who reads Whombat in Dutch is told in Dutch.
    const stop = retiredRoutes.find((d) => d.endpoint.id === 'councils.stop');
    if (!stop) throw new Error('councils.stop');
    await db()
      .update(accounts)
      .set({ preferences: { ...account.preferences, locale: 'nl-NL' } })
      .where(eq(accounts.id, mara));
    clearLocaleCache(t.services);
    try {
      const dutch = tServer('nl-NL', 'retired.council');
      expect(dutch).not.toBe(tServer('en-GB', 'retired.council'));
      await expect(call(stop, {})).rejects.toMatchObject({ code: 'conflict', message: dutch });
    } finally {
      await db().update(accounts).set({ preferences: account.preferences }).where(eq(accounts.id, mara));
      clearLocaleCache(t.services);
    }
  });

  it('ends what the release before made after the update, once the box runs this one again', async () => {
    // What the tests before left queued (the turns their messages started) doesn't stand in the claim's way.
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.state, 'queued'));
    // As a box rolled back to the release before writes them: watches of a council, a hand-over in the Projects place
    // and a project chat, each with the wake it asked for (the council's already at work), and one ordinary hand-over
    // with its own.
    const councilWake = await turn({
      trigger: 't3_thread',
      state: 'running',
      claimedAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 600_000),
    });
    const handedWake = await turn({ trigger: 't3_thread' });
    const keptWake = await turn({ trigger: 't3_thread' });
    await watch('mcp:council-again', { dispatchId: councilWake });
    await ofCouncil('mcp:council-again');
    await watch('mcp:project-chat-again', { dispatchId: councilWake, conversationId: PROJECT_CHAT });
    await watch('mcp:kept-again', { dispatchId: keptWake });
    // A council's wake that failed, with a Try again and the turn it carried on as after a usage limit.
    const failedWake = await turn({ trigger: 't3_thread', state: 'failed' });
    await watch('mcp:council-failed-again', { dispatchId: failedWake });
    await ofCouncil('mcp:council-failed-again');
    const wakeRetry = await turn({ trigger: 'retry', retryOfId: failedWake });
    const wakeCarried = await turn({
      trigger: 't3_thread',
      retryOfId: failedWake,
      requeuedFor: 'usage_limit',
    });
    // A project's roadmap made meanwhile, and a plan that is no project's.
    await db()
      .insert(plans)
      .values({
        id: 'pln_roadmap_again',
        burrowId: t.burrowId,
        title: 'Roadmap',
        conversationId: IDS.dmDusty,
        steps: [step('a', 'done', 'Done'), step('b', 'active', 'In progress')],
      });
    await db().insert(projects).values({
      id: 'prj_again',
      burrowId: t.burrowId,
      title: 'Demo site again',
      planId: 'pln_roadmap_again',
      conversationId: IDS.dmDusty,
      agentId: IDS.dusty,
      personId: IDS.mara,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // This release starts: what retired work left ends, the wakes only it asked for with their lease.
    await endRetiredWork(t.services);
    expect(await watchedThreads()).toEqual(['mcp:kept', 'mcp:kept-again', 'mcp:kept-failed', 'mcp:ordinary']);
    expect(await turnOf(councilWake)).toMatchObject({
      state: 'cancelled',
      error: 'retired',
      leaseExpiresAt: null,
    });
    for (const id of [wakeRetry, wakeCarried])
      expect(await turnOf(id), id).toMatchObject({ state: 'cancelled' });
    expect(await turnOf(failedWake)).toMatchObject({ state: 'failed', error: 'retired' });
    expect(await stateOf(keptWake)).toBe('queued');
    const plan = async (id: string) =>
      (await db().select().from(plans).where(eq(plans.id, id)))[0]?.steps.map((s) => s.state);
    expect(await plan('pln_roadmap_again')).toEqual(['done', 'cancelled']);
    expect(await plan('pln_other')).toEqual(['active']);
    // Again: nothing changes.
    await endRetiredWork(t.services);
    expect(await stateOf(keptWake)).toBe('queued');
    expect(await turnOf(failedWake)).toMatchObject({ state: 'failed', error: 'retired' });
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, keptWake));

    // A hand-over in the Projects place whose wake comes before the start's clean-up, a council's turn, a Try again on
    // one, a turn in a project's chat, a /code prompt sent as a project, and a Try again on the council's failed wake
    // made after the clean-up took its watch away: the claim ends each at once.
    await watch('mcp:handed-again', { dispatchId: handedWake });
    await t.services.sql`update t3_watches set handed = true where thread_id = 'mcp:handed-again'`;
    const council = await turn({ trigger: 'council' });
    const councilRetry = await turn({ trigger: 'retry', retryOfId: council });
    const inProjectChat = await turn({ conversationId: PROJECT_CHAT });
    const oldCode = await turn({ messageId: await briefedMessage('/code Fix the menu', AS_PROJECT) });
    const lateRetry = await turn({ trigger: 'retry', retryOfId: failedWake });
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toBeNull();
    for (const id of [handedWake, council, councilRetry, inProjectChat, oldCode, lateRetry])
      expect(await turnOf(id), id).toMatchObject({ state: 'cancelled', error: 'retired' });

    // The same for a turn the release before carried on after a usage limit, in a thread of its own.
    const threadWake = await turn({ trigger: 't3_thread', state: 'failed', threadRootId: 'msg_carried' });
    await watch('mcp:council-thread', { dispatchId: threadWake, threadRootId: 'msg_carried' });
    await ofCouncil('mcp:council-thread');
    await endRetiredWork(t.services);
    const lateCarried = await turn({
      trigger: 't3_thread',
      threadRootId: 'msg_carried',
      retryOfId: threadWake,
      requeuedFor: 'usage_limit',
    });
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toBeNull();
    expect(await turnOf(lateCarried)).toMatchObject({ state: 'cancelled', error: 'retired' });
  });

  it('reads no watch until what retired work left has ended, and tries again on the next pass', async () => {
    // A watch long untouched goes idle on a pass, which reads it no further: the connection is away meanwhile, so the
    // passes ask T3 Code nothing.
    await watch('mcp:long-ago', { armedAt: new Date(Date.now() - 10 * 86_400_000) });
    await db()
      .update(catalogConnections)
      .set({ status: 'needs_reauth' })
      .where(eq(catalogConnections.id, CONNECTION));
    const stateOfWatch = async () =>
      (
        await db()
          .select({ state: t3Watches.state })
          .from(t3Watches)
          .where(eq(t3Watches.threadId, 'mcp:long-ago'))
      )[0]?.state;
    const watcher = new T3Watcher(t.services);
    const pool = db();
    const transaction = pool.transaction;
    pool.transaction = (() => Promise.reject(new Error('the database is away'))) as never;
    try {
      await watcher.pass();
    } finally {
      pool.transaction = transaction;
    }
    expect(await stateOfWatch()).toBe('watching');
    await watcher.pass();
    expect(await stateOfWatch()).toBe('idle');
    await db()
      .update(catalogConnections)
      .set({ status: 'active' })
      .where(eq(catalogConnections.id, CONNECTION));
    await db().delete(t3Watches).where(eq(t3Watches.threadId, 'mcp:long-ago'));
  });

  it('tells a turn nothing of retired work’s threads before the start’s clean-up, also when a kept one woke it too', async () => {
    const told = (threadId: string, plan: boolean) =>
      T3ThreadUpdate.parse({
        connection: 't3',
        threadId,
        title: `Dusty - ${threadId}`,
        event: 'finished',
        status: 'completed',
        answer: 'Done.',
        requestId: null,
        questions: [],
        approval: null,
        url: null,
        plan,
        at: new Date().toISOString(),
      });
    // One wake both a council's thread, whose plan waits, and an ordinary hand-over asked for.
    const wake = await turn({ trigger: 't3_thread' });
    await watch('mcp:council-mixed', { dispatchId: wake, told: told('mcp:council-mixed', true) });
    await ofCouncil('mcp:council-mixed');
    await watch('mcp:kept-mixed', { dispatchId: wake, told: told('mcp:kept-mixed', false) });
    const row = await turnOf(wake);
    if (!row) throw new Error('no turn');
    expect((await t3ThreadsOf(db(), row))?.map((r) => r.threadId)).toEqual(['mcp:kept-mixed']);
    expect(await dispatchWaitsOnPlan(db(), row)).toBe(false);
    const handoffs = (await t3HandoffsOf(db(), row, false))?.map((h) => h.threadId) ?? [];
    expect(handoffs).toContain('mcp:kept-mixed');
    expect(handoffs).not.toContain('mcp:council-mixed');
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, wake));
    await db()
      .delete(t3Watches)
      .where(inArray(t3Watches.threadId, ['mcp:council-mixed', 'mcp:kept-mixed']));
  });

  it('writes the search entries of old council and checklist cards again from their messages’ own words', async () => {
    await cardMessage('msg_council_bare', '', card('delegation', 'Tidy the footer'));
    await cardMessage('msg_council_words', 'The **council** agreed.', card('council', 'Review the buttons'));
    await cardMessage('msg_plain_words', 'Lunch at noon.', null);
    const old = 'The council agreed. Review the buttons Three agreed.';
    await db()
      .insert(searchDocuments)
      .values([
        entry('msg_council_words', old),
        entry('msg_council_bare', 'Tidy the footer Three agreed.'),
        entry('msg_plain_words', 'Lunch at noon.'),
      ]);
    const backfill = BACKFILLS.retired_card_search;
    if (!backfill) throw new Error('no backfill');
    const batch = (cursor: string | null) => t.services.sql.begin((tx) => backfill.batch(tx, cursor));
    // A run that stopped after a message goes on after it.
    expect(await batch('msg_council_bare')).toMatchObject({
      cursor: 'msg_council_words',
      processed: 1,
      done: true,
    });
    expect(await entryText('msg_council_bare')).toBe('Tidy the footer Three agreed.');
    expect(await batch(null)).toMatchObject({ processed: 1, done: true });
    const entries = await db()
      .select({ id: searchDocuments.id, text: searchDocuments.text })
      .from(searchDocuments)
      .where(inArray(searchDocuments.id, ['msg_council_words', 'msg_council_bare', 'msg_plain_words']));
    expect(entries.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'msg_council_words', text: 'The council agreed.' },
      { id: 'msg_plain_words', text: 'Lunch at noon.' },
    ]);
    // Again: nothing left to write.
    expect(await batch(null)).toMatchObject({ processed: 0, done: true });
  });

  it('fails its housekeeping job until what retired work left has ended, then writes old cards’ entries again once', async () => {
    // A council's card indexed with its words again, as a box rolled back to the release before does.
    const stale = 'Agreed. Review the menu Three agreed.';
    await cardMessage('msg_council_again', 'Agreed.', card('council', 'Review the menu'));
    await db().insert(searchDocuments).values(entry('msg_council_again', stale));
    // The connection is away meanwhile, so the passes ask T3 Code nothing.
    await db()
      .update(catalogConnections)
      .set({ status: 'needs_reauth' })
      .where(eq(catalogConnections.id, CONNECTION));
    let job: (() => Promise<unknown>) | null = null;
    const housekeeping = {
      add: (_name: string, _every: number, run: () => Promise<unknown>) => {
        job = run;
        return () => {};
      },
    };
    const tick = () => (job ?? (() => Promise.reject(new Error('no job'))))();
    const watcher = new T3Watcher({ ...t.services, housekeeping } as unknown as typeof t.services);
    const stop = watcher.start();
    const pool = db();
    const transaction = pool.transaction;
    try {
      pool.transaction = (() => Promise.reject(new Error('the database is away'))) as never;
      try {
        await expect(tick()).rejects.toThrow();
      } finally {
        pool.transaction = transaction;
      }
      expect(await entryText('msg_council_again')).toBe(stale);
      await tick();
      await watcher.pass();
      expect(await entryText('msg_council_again')).toBe('Agreed.');
      // Once in a process: the passes after it leave search as it is.
      await db()
        .update(searchDocuments)
        .set({ text: stale })
        .where(eq(searchDocuments.id, 'msg_council_again'));
      await tick();
      await watcher.pass();
      expect(await entryText('msg_council_again')).toBe(stale);
    } finally {
      stop();
      await db()
        .update(catalogConnections)
        .set({ status: 'active' })
        .where(eq(catalogConnections.id, CONNECTION));
    }
  });

  it('leaves a database the release before can still read and write (rollback)', async () => {
    const before = readMigrations().filter((m) => m.tag !== MIGRATION);
    const manifest = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'compat.json'), 'utf8'));
    delete manifest.migrations[MIGRATION];
    const releaseBefore = resolveCompat(manifest, before);
    const check = evaluateSchema(await readSchemaState(t.services.sql), releaseBefore);
    expect(check).toMatchObject({ verdict: 'newer_compatible', access: 'read-write' });
  });

  it('keeps working once a later release drops the columns Projects, councils and their cards left', async () => {
    await t.services.sql.unsafe(
      'alter table messages drop column moved_card, drop column earlier_card; ' +
        'alter table burrows drop column projects, drop column software, drop column software_setup',
    );
    const id = await briefedMessage('Is the backup done?', 'Answer from the backup page.');
    const row = await loadMessageRow(db(), id);
    expect(row?.text).toBe('Is the backup done?');
    const [read] = await loadMessages(db(), row ? [row] : [], IDS.mara);
    expect(read?.id).toBe(id);
    const renamed = await t.commit(IDS.mara, updateBurrow, { name: 'Attic' });
    expect(renamed.status).toBe('ok');
    const [burrow] = await db()
      .select({ name: burrows.name })
      .from(burrows)
      .where(eq(burrows.id, TEST_BURROW_ID));
    expect(burrow?.name).toBe('Attic');

    // Without the watches' marks, a kept hand-over's wake stays queued at the start and is claimed.
    await t.services.sql.unsafe(
      'alter table t3_watches drop column council_id, drop column delegation_task_id, drop column handed',
    );
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.state, 'queued'));
    const wake = await turn({ trigger: 't3_thread' });
    await watch('mcp:kept-later', { dispatchId: wake });
    await endRetiredWork(t.services);
    expect(await stateOf(wake)).toBe('queued');
    expect(await watchedThreads()).toContain('mcp:kept-later');
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toMatchObject({
      id: wake,
      state: 'claimed',
    });
  });
});
