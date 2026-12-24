/**
 * What Projects, Software development, Whombat's council and checklists left: the migration that drops it
 * (`0142_drop_projects.sql`) first ends the retired work a box rolled back from 0141 made meanwhile, deletes the project
 * chats with what was said in them and nothing else, and drops the tables and columns; a backup from before 0141 is
 * restored across both migrations; and what stays for old rows and older apps still works: a retired turn is never run
 * or tried again, old council cards are dropped when read and their search entries written from their own words, and
 * older apps' retired calls get answers their contracts accept. Postgres because the migrations are SQL over real
 * tables, a retry, a claim and a failure are commits, and the floors are what the migration authority recorded.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RetryDispatchResponse } from '@whombat/core';
import { eq, inArray } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { loadConfig } from '../config';
import { BACKFILLS } from '../db/backfills';
import { evaluateSchema, resolveCompat } from '../db/compat';
import { MIGRATIONS_FOLDER, readMigrations, readSchemaState, runMigrations } from '../db/migrate';
import { accounts, burrows, dispatches, messages, principals, searchDocuments } from '../db/schema/index';
import { briefAgent } from '../domain/agent-brief';
import { postMessage } from '../domain/messages';
import { tServer } from '../i18n/catalog';
import { clearLocaleCache } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import { chatRootAnswer } from '../managed/chat-root';
import { loadConversationRow } from '../read/conversations';
import { retiredRoutes } from '../routes/retired';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { recordTurnFailure } from '../runtime/failure';
import { OLD_PROJECT_BRIEF } from '../runtime/retired';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { accountOf, sessionFor } from '../test/tokens';

const t = useTestServer({ seed: true, app: true });
const DROP = '0142_drop_projects';
const RETIRE = '0141_retire_projects';
const RUNNER = 'rnr_retire';
/** A conversation no Whombat has (any more): the project chats went with the drop. */
const GONE_CHAT = 'cnv_gone_project_chat';
/** A brief as the release before 0141 wrote it for a `/code` prompt sent as a project. */
const AS_PROJECT = `${OLD_PROJECT_BRIEF}, with its T3 Code project. Then project_roadmap with one milestone.`;
/** The person's own prompt that only names a project tool. */
const OWN_WORDS = 'Rename project_start_date to started_on, and leave project_roadmap as it is.';

const db = () => t.services.db;
let mara = '';

/* Databases of their own, migrated up to a migration ------------------------------------------------------------- */

const base = loadConfig().DATABASE_URL;
const names: string[] = [];
const pools: postgres.Sql[] = [];
const all = readMigrations();
const at = (tag: string) => all.findIndex((m) => m.tag === tag);

async function admin(statement: string) {
  const conn = postgres(base, { max: 1, onnotice: () => {} });
  try {
    await conn.unsafe(statement);
  } finally {
    await conn.end({ timeout: 5 });
  }
}

/** A new database with the migrations before `tag` applied, as a box running that release (or a restore of its backup). */
async function databaseBefore(tag: string): Promise<postgres.Sql> {
  const name = `whombat_test_drop_${randomBytes(5).toString('hex')}`;
  await admin(`create database "${name}"`);
  names.push(name);
  const url = new URL(base);
  url.pathname = `/${name}`;
  const sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
  pools.push(sql);
  expect(at(tag)).toBeGreaterThan(0);
  await runMigrations(sql, { upTo: at(tag) });
  return sql;
}

afterAll(async () => {
  for (const p of pools) await p.end({ timeout: 5 }).catch(() => {});
  for (const n of names) await admin(`drop database if exists "${n}" with (force)`);
});

/** A Whombat with a person, the assistant, Chat, an old project chat and a T3 Code connection, as rows. */
const WORLD = `
  insert into accounts (id, email) values ('acc_mara', 'mara@example.com');
  insert into burrows (id, name, slug) values ('bur_d', 'Home', 'home');
  insert into principals (id, burrow_id, kind, name, handle, public_key, fingerprint, secret_key_enc, account_id)
    values ('prn_mara', 'bur_d', 'person', 'Mara', 'mara', 'pk1', 'fp1', 'sk1', 'acc_mara'),
           ('prn_dusty', 'bur_d', 'agent', 'Dusty', 'dusty', 'pk2', 'fp2', 'sk2', null);
  insert into conversations (id, burrow_id, kind, slug, title, task_key)
    values ('cnv_chat', 'bur_d', 'dm', 'chat', 'Chat', null),
           ('cnv_project', 'bur_d', 'dm', 'demo-site', 'Demo site', 'code-project:cdp_old1');
  insert into catalog_connections (id, catalog_id, burrow_id, label, handle, transport, sign_in, base_url)
    values ('cnc_t3', 't3code', 'bur_d', 'thetitan', 't3', 'mcp', 'password', 'http://t3.invalid');
`;

const steps = (...states: string[]) =>
  JSON.stringify(
    states.map((state, i) => ({
      id: `s${i}`,
      title: `Milestone ${i}`,
      state,
      stateLabel: state,
      runId: null,
      approvalId: null,
      automationRunId: null,
      dispatchId: null,
      note: null,
      updatedAt: null,
      refs: { runNumber: null, approvalNumber: null, automationRunNumber: null },
    })),
  );

const ids = async (sql: postgres.Sql, table: string, where = 'true') =>
  (await sql.unsafe<{ id: string }[]>(`select id from ${table} where ${where} order by id`)).map((r) => r.id);

describe('the drop (0142)', () => {
  it('ends what a rollback left, deletes the project chats and nothing else, drops the rest, and floors at 0141', async () => {
    const sql = await databaseBefore(DROP);
    await sql.unsafe(`${WORLD}
      -- What was said: in Chat and in the project chat, with a reaction, an inbox row, a search entry, a file and a
      -- read marker each; one more file saved straight into the project chat's Files, and an inbox row linking there.
      insert into messages (id, burrow_id, conversation_id, author_id, created_at, text, thread_root_id)
        values ('msg_chat', 'bur_d', 'cnv_chat', 'prn_mara', now(), 'Is the backup done?', null),
               ('msg_project', 'bur_d', 'cnv_project', 'prn_dusty', now(), 'The menu is fixed.', null),
               ('msg_project_reply', 'bur_d', 'cnv_project', 'prn_mara', now(), 'Thanks.', 'msg_project');
      insert into reactions (message_id, principal_id, value, burrow_id)
        values ('msg_chat', 'prn_dusty', '+1', 'bur_d'), ('msg_project', 'prn_mara', '+1', 'bur_d');
      insert into notifications (id, burrow_id, principal_id, kind, actor_id, text, link, created_at, message_id)
        values ('ntf_chat', 'bur_d', 'prn_mara', 'message', 'prn_dusty', 'Done.',
                '{"type":"message","conversationId":"cnv_chat","messageId":"msg_chat"}', now(), 'msg_chat'),
               ('ntf_project', 'bur_d', 'prn_mara', 'message', 'prn_dusty', 'Fixed.',
                '{"type":"message","conversationId":"cnv_project","messageId":"msg_project"}', now(), 'msg_project'),
               ('ntf_project_room', 'bur_d', 'prn_mara', 'mention', 'prn_dusty', 'Look.',
                '{"type":"chat","conversationId":"cnv_project"}', now(), null);
      insert into search_documents (id, burrow_id, type, conversation_id, author_id, text, link, created_at)
        values ('msg_chat', 'bur_d', 'MESSAGE', 'cnv_chat', 'prn_mara', 'Is the backup done?', '{}', now()),
               ('msg_project', 'bur_d', 'MESSAGE', 'cnv_project', 'prn_dusty', 'The menu is fixed.', '{}', now());
      insert into attachments (id, burrow_id, name, content_type, size, url, uploaded_by_id, conversation_id, message_id, filed_at)
        values ('att_chat', 'bur_d', 'a.png', 'image/png', 1, '/a', 'prn_mara', 'cnv_chat', 'msg_chat', null),
               ('att_project', 'bur_d', 'b.png', 'image/png', 1, '/b', 'prn_dusty', 'cnv_project', 'msg_project', null),
               ('att_project_filed', 'bur_d', 'c.png', 'image/png', 1, '/c', 'prn_mara', 'cnv_project', null, now());
      insert into read_states (conversation_id, principal_id) values ('cnv_chat', 'prn_mara'), ('cnv_project', 'prn_mara');
      insert into thread_reads (root_id, principal_id, last_read_ord, updated_at)
        values ('msg_project', 'prn_mara', 1, now());

      -- Asks, plans and schedules in both; a project's roadmap posted in Chat.
      insert into approvals (id, burrow_id, number, requester_id, action, title, question, conditions, execution,
                             conversation_id, created_at)
        values ('apr_chat', 'bur_d', 1, 'prn_dusty', '{}', 'Check', 'May I?', '[]', '{}', 'cnv_chat', now()),
               ('apr_project', 'bur_d', 2, 'prn_dusty', '{}', 'Merge', 'May I?', '[]', '{}', 'cnv_project', now());
      insert into plans (id, burrow_id, title, conversation_id, steps)
        values ('pln_roadmap', 'bur_d', 'Roadmap', 'cnv_chat', '${steps('done', 'active')}'),
               ('pln_project', 'bur_d', 'Fix the menu', 'cnv_project', '${steps('queued')}'),
               ('pln_chat', 'bur_d', 'Backups', 'cnv_chat', '${steps('active')}');
      insert into projects (id, burrow_id, title, plan_id, conversation_id, agent_id, person_id, created_at, updated_at)
        values ('prj_old', 'bur_d', 'Demo site', 'pln_roadmap', 'cnv_chat', 'prn_dusty', 'prn_mara', now(), now());
      insert into agent_schedules (id, burrow_id, agent_id, conversation_id, for_account_id, prompt, "when", status,
                                   anchor_at, created_at, updated_at)
        values ('sch_project', 'bur_d', 'prn_dusty', 'cnv_project', 'acc_mara', 'Check the build.', '{}', 'active', now(), now(), now()),
               ('sch_chat', 'bur_d', 'prn_dusty', 'cnv_chat', 'acc_mara', 'Check the backup.', '{}', 'active', now(), now(), now());

      -- Councils, checklists and their watches, as a box rolled back to the release before 0141 makes them again.
      insert into councils (id, burrow_id, conversation_id, agent_id, connection_id, kind, seats, title, question, stage,
                            rounds_max, created_at, updated_at)
        values ('cnl_old', 'bur_d', 'cnv_chat', 'prn_dusty', 'cnc_t3', 'review', '[]', 'Review', 'Right?', 'research', 1, now(), now());
      insert into delegations (id, burrow_id, conversation_id, agent_id, connection_id, title, stage, at_once, created_at, updated_at)
        values ('dlg_old', 'bur_d', 'cnv_chat', 'prn_dusty', 'cnc_t3', 'Tidy', 'working', 2, now(), now());
      insert into delegation_tasks (id, delegation_id, burrow_id, position, title, brief, state, created_at)
        values ('dlt_old', 'dlg_old', 'bur_d', 0, 'Footer', 'Tidy the footer.', 'working', now());
      insert into dispatches (id, burrow_id, agent_id, trigger, conversation_id, state, created_at, error, lease_expires_at, usage)
        values ('dsp_council_failed', 'bur_d', 'prn_dusty', 't3_thread', 'cnv_chat', 'failed', now(), null, null, null),
               ('dsp_council_wake', 'bur_d', 'prn_dusty', 't3_thread', 'cnv_chat', 'queued', now(), null, null, null),
               ('dsp_shared_wake', 'bur_d', 'prn_dusty', 't3_thread', 'cnv_chat', 'queued', now(), null, null, null),
               ('dsp_handed_wake', 'bur_d', 'prn_dusty', 't3_thread', 'cnv_chat', 'running', now(), null, now() + interval '10 minutes', null),
               ('dsp_task_wake', 'bur_d', 'prn_dusty', 't3_thread', 'cnv_chat', 'queued', now(), null, null, null),
               ('dsp_chat', 'bur_d', 'prn_dusty', 'dm', 'cnv_chat', 'queued', now(), null, null, null),
               ('dsp_project', 'bur_d', 'prn_dusty', 'dm', 'cnv_project', 'queued', now(), null, null, null),
               ('dsp_project_done', 'bur_d', 'prn_dusty', 'dm', 'cnv_project', 'done', now(), null, null,
                '{"inputTokens":10,"outputTokens":5}');
      insert into dispatches (id, burrow_id, agent_id, trigger, conversation_id, state, created_at, retry_of_id)
        values ('dsp_council_retry', 'bur_d', 'prn_dusty', 'retry', 'cnv_chat', 'queued', now(), 'dsp_council_failed');
      insert into t3_watches (burrow_id, connection_id, thread_id, title, conversation_id, agent_id, armed_at, dispatch_id,
                              council_id, delegation_task_id, handed)
        values ('bur_d', 'cnc_t3', 'mcp:council', 'Review', 'cnv_chat', 'prn_dusty', now(), 'dsp_council_failed', 'cnl_old', null, false),
               ('bur_d', 'cnc_t3', 'mcp:council-wake', 'Review', 'cnv_chat', 'prn_dusty', now(), 'dsp_council_wake', 'cnl_old', null, false),
               ('bur_d', 'cnc_t3', 'mcp:council-shared', 'Review', 'cnv_chat', 'prn_dusty', now(), 'dsp_shared_wake', 'cnl_old', null, false),
               ('bur_d', 'cnc_t3', 'mcp:kept', 'Fix', 'cnv_chat', 'prn_dusty', now(), 'dsp_shared_wake', null, null, false),
               ('bur_d', 'cnc_t3', 'mcp:handed', 'Theirs', 'cnv_chat', 'prn_dusty', now(), 'dsp_handed_wake', null, null, true),
               ('bur_d', 'cnc_t3', 'mcp:task', 'Footer', 'cnv_chat', 'prn_dusty', now(), 'dsp_task_wake', null, 'dlt_old', false),
               ('bur_d', 'cnc_t3', 'mcp:project', 'Menu', 'cnv_project', 'prn_dusty', now(), null, null, null, false);

      -- The Projects place's own rows, and the leftovers on tables that stay.
      insert into code_projects (id, burrow_id, connection_id, t3_project_id, name, chat_conversation_id, last_seen_at,
                                 created_at, updated_at)
        values ('cdp_old1', 'bur_d', 'cnc_t3', 'p1', 'Demo site', 'cnv_project', now(), now(), now());
      insert into code_project_threads (connection_id, thread_id, burrow_id, code_project_id, t3_project_id, origin, state,
                                        handed_at, first_seen_at, updated_at)
        values ('cnc_t3', 'mcp:mine', 'bur_d', 'cdp_old1', 'p1', 'whombat', 'handed', now(), now(), now());
      insert into code_project_settles (connection_id, thread_id, burrow_id, code_project_id, title, origin, why, source, mode, at)
        values ('cnc_t3', 'mcp:settled', 'bur_d', 'cdp_old1', 'Done', 'whombat', 'landed', 'watcher', 'settled', now());
      update burrows set projects = true, software = true where id = 'bur_d';
    `);

    const result = await runMigrations(sql);
    // Later migrations run too; what matters is that the drop is the first that runs.
    expect(result.applied).toEqual(all.slice(at(DROP)).map((m) => m.tag));
    expect(result.backfilled).toEqual(['retired_card_search_again']);
    expect(result.check.verdict).toBe('current');

    // The work a rollback left ends: retired wakes and what goes back to them, never a wake a kept watch needs.
    const turns = new Map(
      (
        await sql<{ id: string; state: string; error: string | null; lease: Date | null }[]>`
          select id, state, error, lease_expires_at as lease from dispatches`
      ).map((r) => [r.id, r]),
    );
    expect(turns.get('dsp_council_failed')).toMatchObject({ state: 'failed', error: 'retired' });
    for (const id of [
      'dsp_council_wake',
      'dsp_council_retry',
      'dsp_handed_wake',
      'dsp_task_wake',
      'dsp_project',
    ])
      expect(turns.get(id), id).toMatchObject({ state: 'cancelled', error: 'retired', lease: null });
    expect(turns.get('dsp_shared_wake')).toMatchObject({ state: 'queued', error: null });
    expect(turns.get('dsp_chat')).toMatchObject({ state: 'queued' });
    // A turn of the project chat stays, with what it used: Spend counts it as before.
    expect(turns.get('dsp_project_done')).toMatchObject({ state: 'done' });
    expect(
      (await sql<{ thread: string }[]>`select thread_id as thread from t3_watches order by 1`).map(
        (r) => r.thread,
      ),
    ).toEqual(['mcp:kept']);
    const plan = async (id: string) =>
      (
        await sql<
          { s: string[] }[]
        >`select array(select x ->> 'state' from jsonb_array_elements(steps) x) as s
        from plans where id = ${id}`
      )[0]?.s;
    expect(await plan('pln_roadmap')).toEqual(['done', 'cancelled']);
    expect(await plan('pln_project')).toEqual(['cancelled']);
    expect(await plan('pln_chat')).toEqual(['active']);

    // The project chat is gone with what was said in it; Chat keeps everything.
    expect(await ids(sql, 'conversations')).toEqual(['cnv_chat']);
    expect(await ids(sql, 'messages')).toEqual(['msg_chat']);
    expect(await sql`select message_id from reactions`).toEqual([{ message_id: 'msg_chat' }]);
    expect(await ids(sql, 'notifications')).toEqual(['ntf_chat']);
    expect(await ids(sql, 'search_documents')).toEqual(['msg_chat']);
    expect(await ids(sql, 'attachments')).toEqual(['att_chat']);
    expect(await sql`select conversation_id from read_states`).toEqual([{ conversation_id: 'cnv_chat' }]);
    expect(await sql`select root_id from thread_reads`).toEqual([]);
    // What the rest of Whombat keeps of work done there stays, ended: the ask with its number, the schedule.
    expect(await sql`select id, state from approvals order by id`).toEqual([
      { id: 'apr_chat', state: 'pending' },
      { id: 'apr_project', state: 'declined' },
    ]);
    expect(await sql`select id, status from agent_schedules order by id`).toEqual([
      { id: 'sch_chat', status: 'active' },
      { id: 'sch_project', status: 'ended' },
    ]);

    // The tables and columns are gone; who started a thread, and what was settled, stay.
    const gone = await sql<{ name: string }[]>`
      select table_name as name from information_schema.tables where table_schema = 'public' and table_name in ${sql(
        [
          'projects',
          'project_launches',
          'project_shots',
          'councils',
          'council_members',
          'council_shots',
          'council_setups',
          'delegations',
          'delegation_tasks',
          'delegation_shots',
          'code_projects',
          'repo_changes',
          'repo_days',
          'project_visits',
          'project_morning',
        ],
      )}`;
    expect(gone).toEqual([]);
    const dropped = [
      ...['projects', 'software', 'software_setup'].map((c) => `burrows.${c}`),
      ...['moved_card', 'earlier_card'].map((c) => `messages.${c}`),
      ...['council_id', 'delegation_task_id', 'handed'].map((c) => `t3_watches.${c}`),
      'code_project_settles.code_project_id',
      ...[
        'code_project_id',
        'state',
        'handed_at',
        'handed_by',
        'handed_how',
        'taken_back_at',
        'sends',
        'work_kind',
        'quiet_reason',
        'quiet_since',
        'settle_look_at',
      ].map((c) => `code_project_threads.${c}`),
    ];
    const columns = await sql<{ name: string }[]>`
      select table_name || '.' || column_name as name from information_schema.columns
       where table_schema = 'public' and table_name || '.' || column_name in ${sql(dropped)}`;
    expect(columns).toEqual([]);
    expect(await sql`select thread_id, origin from code_project_threads`).toEqual([
      { thread_id: 'mcp:mine', origin: 'whombat' },
    ]);
    expect(await sql`select thread_id from code_project_settles`).toEqual([{ thread_id: 'mcp:settled' }]);
    await expect(
      sql`insert into code_project_threads (connection_id, thread_id, burrow_id, origin, first_seen_at, updated_at)
          values ('cnc_t3', 'mcp:odd', 'bur_d', 'somebody', now(), now())`,
    ).rejects.toMatchObject({ constraint_name: 'code_project_threads_origin' });

    // Floors at 0141: the release before (0141) reads and writes the database; the one before 0141 is refused.
    const manifest = () => JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'compat.json'), 'utf8'));
    // The release before `tag`: it knows none of the migrations from `tag` on, later ones included.
    const binaryBefore = (tag: string) => {
      const m = manifest();
      const later = all.slice(at(tag)).map((x) => x.tag);
      for (const t of later) delete m.migrations[t];
      return resolveCompat(
        m,
        all.filter((x) => !later.includes(x.tag)),
      );
    };
    const state = await readSchemaState(sql);
    expect(evaluateSchema(state, binaryBefore(DROP))).toMatchObject({
      verdict: 'newer_compatible',
      access: 'read-write',
    });
    expect(evaluateSchema(state, binaryBefore(RETIRE))).toMatchObject({ access: 'none' });
  });

  it('restores a backup from before 0141 across both migrations, its backfills run after them', async () => {
    // A restore rebuilds the backup's schema first, then loads its rows.
    const sql = await databaseBefore(RETIRE);
    await sql.unsafe(`${WORLD}
      insert into messages (id, burrow_id, conversation_id, author_id, created_at, text, card)
        values ('msg_council', 'bur_d', 'cnv_chat', 'prn_dusty', now(), 'The council agreed.',
                '{"kind":"council","title":"Review the buttons","note":"Three agreed.","tasks":[]}'),
               ('msg_plain', 'bur_d', 'cnv_chat', 'prn_mara', now(), 'Lunch at noon.', null),
               ('msg_project', 'bur_d', 'cnv_project', 'prn_dusty', now(), 'The menu is fixed.', null);
      insert into search_documents (id, burrow_id, type, conversation_id, author_id, text, link, created_at)
        values ('msg_council', 'bur_d', 'MESSAGE', 'cnv_chat', 'prn_dusty', 'The council agreed. Review the buttons', '{}', now()),
               ('msg_plain', 'bur_d', 'MESSAGE', 'cnv_chat', 'prn_mara', 'Lunch at noon.', '{}', now()),
               ('msg_project', 'bur_d', 'MESSAGE', 'cnv_project', 'prn_dusty', 'The menu is fixed.', '{}', now());
      insert into projects (id, burrow_id, title, conversation_id, agent_id, person_id, state, created_at, updated_at)
        values ('prj_old', 'bur_d', 'Demo site', 'cnv_project', 'prn_dusty', 'prn_mara', 'running', now(), now());
    `);

    // No checkpoint: nothing that may run on the database uses what goes.
    const result = await runMigrations(sql);
    expect(result.applied).toEqual(all.slice(at(RETIRE)).map((m) => m.tag));
    expect(result.backfilled.sort()).toEqual(['retired_card_search', 'retired_card_search_again']);
    expect(result.check.verdict).toBe('current');
    expect(await ids(sql, 'conversations')).toEqual(['cnv_chat']);
    expect(await ids(sql, 'messages')).toEqual(['msg_council', 'msg_plain']);
    expect(await sql`select id, text from search_documents order by id`).toEqual([
      { id: 'msg_council', text: 'The council agreed.' },
      { id: 'msg_plain', text: 'Lunch at noon.' },
    ]);
    expect(await sql`select to_regclass('projects') as there`).toEqual([{ there: null }]);
  });
});

/* The running server ------------------------------------------------------------------------------------------------ */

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

const stateOf = async (id: string) =>
  (await db().select({ state: dispatches.state }).from(dispatches).where(eq(dispatches.id, id)))[0]?.state;

const turnOf = async (id: string) => (await db().select().from(dispatches).where(eq(dispatches.id, id)))[0];

/** A message of Dusty's in Mara's chat, with a card of Whombat's own council or of a checklist. */
async function cardMessage(id: string, text: string, kind: string | null) {
  await db()
    .insert(messages)
    .values({
      id,
      text,
      card: (kind ? { kind, title: 'Review the buttons', note: 'Three agreed.', tasks: [] } : null) as never,
      burrowId: t.burrowId,
      conversationId: IDS.dmDusty,
      authorId: IDS.dusty,
      createdAt: new Date(),
    });
}

const entryText = async (id: string) =>
  (
    await db().select({ text: searchDocuments.text }).from(searchDocuments).where(eq(searchDocuments.id, id))
  )[0]?.text;

beforeAll(async () => {
  mara = await accountOf(t.services, IDS.mara);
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

  it('never tries retired work again: its kinds, its marked wakes, chats that are gone, old /code projects', async () => {
    const oldCode = await failed(await briefedMessage('/code Add dark mode', AS_PROJECT));
    const council = await failed(null, { trigger: 'council' });
    const councilRetry = await failed(null, { trigger: 'retry', retryOfId: council });
    const inGoneChat = await failed(null, { conversationId: GONE_CHAT });
    // A wake the migrations marked as retired work's.
    const markedWake = await failed(null, { trigger: 't3_thread', error: 'retired' });
    for (const id of [oldCode, council, councilRetry, inGoneChat, markedWake]) {
      const res = await retry(id);
      expect(res.statusCode, id).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'conflict' } });
    }
    const tried = await db()
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(inArray(dispatches.retryOfId, [oldCode, council, councilRetry, inGoneChat, markedWake]));
    expect(tried.filter((r) => r.id !== councilRetry)).toEqual([]);

    // The mark counts only in a chain that began as a wake: an ordinary turn whose error reads the same is tried again,
    // and so are a wake without it, a /code job, and a prompt of the person's own that only names project tools.
    const ordinary = await failed(null, { error: 'retired' });
    const wake = await failed(null, { trigger: 't3_thread' });
    const job = await failed(
      await briefedMessage('/code Add light mode', 'Hand this to T3 Code with t3_thread_launch.'),
    );
    const own = await failed(await briefedMessage('/code Rename it', OWN_WORDS));
    for (const id of [ordinary, wake, job, own]) {
      const res = await retry(id);
      expect(res.statusCode, res.body).toBe(200);
      const again = RetryDispatchResponse.parse(res.json()).dispatchId;
      expect(await stateOf(again)).toBe('queued');
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, again));
    }
  });

  it('ends at the claim what an older release queued for retired work, and a wake that goes back to a marked one', async () => {
    // What the tests before left queued (the turns their messages started) doesn't stand in the claim's way.
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.state, 'queued'));
    // The marked wake in a thread of its own, so the turn carried on after a limit isn't one a newer turn replaced.
    const markedWake = await turn({
      trigger: 't3_thread',
      state: 'failed',
      error: 'retired',
      threadRootId: 'msg_carried',
    });
    const queued = [
      await turn({ trigger: 'council' }),
      await turn({ trigger: 'code_kinds' }),
      await turn({ trigger: 'retry', retryOfId: markedWake }),
      await turn({
        trigger: 't3_thread',
        retryOfId: markedWake,
        threadRootId: 'msg_carried',
        requeuedFor: 'usage_limit',
      }),
      await turn({ conversationId: GONE_CHAT }),
      await turn({ messageId: await briefedMessage('/code Fix the menu', AS_PROJECT) }),
    ];
    // A turn in a thread waits behind the chat's own turns: the second claim reaches it.
    for (let i = 0; i < 2; i++) expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toBeNull();
    for (const id of queued)
      expect(await turnOf(id), id).toMatchObject({ state: 'cancelled', error: 'retired' });
    // An ordinary turn is claimed.
    const kept = await turn();
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toMatchObject({
      id: kept,
      state: 'claimed',
    });
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, kept));
  });

  it('records a failure in a chat that is gone without a word, and carries nothing on after a limit', async () => {
    const id = await turn({ conversationId: GONE_CHAT, state: 'failed' });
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

  it('drops a council’s card from a thread read on the root socket, keeping the message’s words', async () => {
    await cardMessage('msg_old_council', 'The council agreed.', 'council');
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
    // A picture has no empty answer: this read is refused in plain words too.
    const refusedReads = new Set(['hosts.findMyPicture']);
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
    expect(retiredRoutes).toHaveLength(31);
    for (const def of retiredRoutes) {
      const { id, method } = def.endpoint;
      if ((method === 'GET' && !refusedReads.has(id)) || answers.has(id)) {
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

  it('writes the search entries of old council and checklist cards again from their messages’ own words', async () => {
    await cardMessage('msg_council_bare', '', 'delegation');
    await cardMessage('msg_council_words', 'The **council** agreed.', 'council');
    await cardMessage('msg_plain_words', 'Lunch at noon.', null);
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
    await db()
      .insert(searchDocuments)
      .values([
        entry('msg_council_words', 'The council agreed. Review the buttons Three agreed.'),
        entry('msg_council_bare', 'Tidy the footer Three agreed.'),
        entry('msg_plain_words', 'Lunch at noon.'),
      ]);
    // Both migrations' backfills are this one.
    const backfill = BACKFILLS.retired_card_search;
    if (!backfill) throw new Error('no backfill');
    expect(BACKFILLS.retired_card_search_again).toBe(backfill);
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
});
