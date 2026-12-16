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
import { IDLE_EXECUTION, RetryDispatchResponse } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decideApproval } from '../commands/approvals';
import { updateBurrow } from '../commands/burrows';
import { defineCommand } from '../commit/types';
import { evaluateSchema, resolveCompat } from '../db/compat';
import { MIGRATIONS_FOLDER, readMigrations, readSchemaState } from '../db/migrate';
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
  t3Watches,
} from '../db/schema/index';
import { briefAgent } from '../domain/agent-brief';
import { postMessage } from '../domain/messages';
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
import { forgetRetiredWatches } from './retired';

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

const watchedThreads = async () =>
  (await db().select({ threadId: t3Watches.threadId }).from(t3Watches)).map((r) => r.threadId).sort();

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

    expect(await watchedThreads()).toEqual(['mcp:kept', 'mcp:ordinary']);
    expect(await stateOf(retiredWake)).toBe('cancelled');
    expect(await stateOf(sharedWake)).toBe('queued');
    for (const id of [councilTurn, readingTurn, projectChatTurn, oldCode, retriedAgain])
      expect(await stateOf(id)).toBe('cancelled');
    for (const id of [plainCode, ownPrompt, tracker]) expect(await stateOf(id)).toBe('queued');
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
    expect(await watchedThreads()).toEqual(['mcp:kept', 'mcp:ordinary']);
    for (const id of [sharedWake, plainCode, ownPrompt, tracker]) expect(await stateOf(id)).toBe('queued');
    await db()
      .update(dispatches)
      .set({ state: 'done' })
      .where(inArray(dispatches.id, [sharedWake, plainCode, ownPrompt, tracker]));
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
  });

  it('ends what the release before made after the update, once the box runs this one again', async () => {
    // What the tests before left queued (the turns their messages started) doesn't stand in the claim's way.
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.state, 'queued'));
    // As a box rolled back to the release before writes them: watches of a council, a hand-over in the Projects place
    // and a project chat, each with the wake it asked for, and one ordinary hand-over with its own.
    const councilWake = await turn({ trigger: 't3_thread' });
    const handedWake = await turn({ trigger: 't3_thread' });
    const keptWake = await turn({ trigger: 't3_thread' });
    await watch('mcp:council-again', { dispatchId: councilWake });
    await t.services.sql`update t3_watches set council_id = 'cnl_old1' where thread_id = 'mcp:council-again'`;
    await watch('mcp:project-chat-again', { dispatchId: councilWake, conversationId: PROJECT_CHAT });
    await watch('mcp:kept-again', { dispatchId: keptWake });

    // The watcher starts: it forgets the retired watches and the wakes only they asked for.
    await forgetRetiredWatches(t.services);
    expect(await watchedThreads()).toEqual(['mcp:kept', 'mcp:kept-again', 'mcp:ordinary']);
    expect(await stateOf(councilWake)).toBe('cancelled');
    expect(await stateOf(keptWake)).toBe('queued');
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, keptWake));

    // A hand-over in the Projects place whose wake comes before the watcher's start, a council's turn, a Try again on
    // one, a turn in a project's chat and a /code prompt sent as a project: the claim ends each at once.
    await watch('mcp:handed-again', { dispatchId: handedWake });
    await t.services.sql`update t3_watches set handed = true where thread_id = 'mcp:handed-again'`;
    const council = await turn({ trigger: 'council' });
    const councilRetry = await turn({ trigger: 'retry', retryOfId: council });
    const inProjectChat = await turn({ conversationId: PROJECT_CHAT });
    const oldCode = await turn({ messageId: await briefedMessage('/code Fix the menu', AS_PROJECT) });
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toBeNull();
    for (const id of [handedWake, council, councilRetry, inProjectChat, oldCode]) {
      const [row] = await db().select().from(dispatches).where(eq(dispatches.id, id));
      expect(row, id).toMatchObject({ state: 'cancelled', error: 'retired' });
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

  it('keeps working once a later release drops the columns Projects and the council’s cards left', async () => {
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
  });
});
