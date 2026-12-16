/**
 * The update that removes Projects, Software development, Whombat's council and checklists: its one-time data
 * migration (`0141_retire_projects.sql`) stops only what that work left behind, a `/code` prompt sent as a project
 * before the update is never tried again, and the release before it can still read and write the database. Postgres
 * because the migration is SQL over the real tables, a retry is a commit, and the rollback check reads what the
 * migration authority recorded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RetryDispatchResponse } from '@whombat/core';
import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { evaluateSchema, resolveCompat } from '../db/compat';
import { MIGRATIONS_FOLDER, readMigrations, readSchemaState } from '../db/migrate';
import {
  catalogConnections,
  codeProjectThreads,
  conversations,
  councils,
  dispatches,
  plans,
  projects,
  t3Watches,
} from '../db/schema/index';
import { briefAgent } from '../domain/agent-brief';
import { postMessage } from '../domain/messages';
import { loadConversationRow } from '../read/conversations';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { accountOf, sessionFor } from '../test/tokens';

const t = useTestServer({ seed: true, app: true });
const MIGRATION = '0141_retire_projects';
const CONNECTION = 'cnc_t3_retire';
const PROJECT_CHAT = 'cnv_old_project_chat';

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
    const asProject = await briefedMessage('/code Fix the login', 'First project_start with a short title.');
    const oldCode = await turn({ messageId: asProject });
    const asJob = await briefedMessage('/code Fix the logout', 'Hand this to T3 Code with t3_thread_launch.');
    const plainCode = await turn({ messageId: asJob });
    const tracker = await turn({ trigger: 'automation' });
    const finished = await turn({ trigger: 'council', state: 'done' });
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
    for (const id of [councilTurn, readingTurn, projectChatTurn, oldCode])
      expect(await stateOf(id)).toBe('cancelled');
    for (const id of [plainCode, tracker]) expect(await stateOf(id)).toBe('queued');
    expect(await stateOf(finished)).toBe('done');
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
    for (const id of [sharedWake, plainCode, tracker]) expect(await stateOf(id)).toBe('queued');
    await db()
      .update(dispatches)
      .set({ state: 'done' })
      .where(inArray(dispatches.id, [sharedWake, plainCode, tracker]));
  });
});

describe('after the update', () => {
  async function failed(messageId: string, trigger: 'dm' | 'council' = 'dm') {
    return turn({
      trigger,
      messageId,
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
    const asProject = await briefedMessage('/code Add dark mode', 'Then project_roadmap with one milestone.');
    const oldCode = await failed(asProject);
    expect((await retry(oldCode)).statusCode).toBe(409);
    const council = await failed(asProject, 'council');
    expect((await retry(council)).statusCode).toBe(409);
    expect(
      await db()
        .select({ id: dispatches.id })
        .from(dispatches)
        .where(inArray(dispatches.retryOfId, [oldCode, council])),
    ).toEqual([]);

    const asJob = await briefedMessage('/code Add light mode', 'Hand this to T3 Code with t3_thread_launch.');
    const job = await failed(asJob);
    const res = await retry(job);
    expect(res.statusCode, res.body).toBe(200);
    expect(await stateOf(RetryDispatchResponse.parse(res.json()).dispatchId)).toBe('queued');
  });

  it('leaves a database the release before can still read and write (rollback)', async () => {
    const before = readMigrations().filter((m) => m.tag !== MIGRATION);
    const manifest = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'compat.json'), 'utf8'));
    delete manifest.migrations[MIGRATION];
    const releaseBefore = resolveCompat(manifest, before);
    const check = evaluateSchema(await readSchemaState(t.services.sql), releaseBefore);
    expect(check).toMatchObject({ verdict: 'newer_compatible', access: 'read-write' });
  });
});
