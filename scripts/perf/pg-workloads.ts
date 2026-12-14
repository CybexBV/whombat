/**
 * Real PostgreSQL 17 workload setup for server database hot paths (`chats.threads`, `home.overview`,
 * `Pipeline.commit(sendMessage)`).
 *
 * Addresses Council Methodology Review 1 requirements:
 * - Seeds realistic non-empty join tables (`approvals`, `dispatches`, `runs`, `projects`, `repo_icons`,
 *   `asks=true` messages, `t3_watches`, `councils`, `delegations`, `thread_titles`, `thread_reads`).
 * - Supports both person-posted and agent-posted `sendMessage` commits across rotating target threads.
 * - Drains `ctx.background` hooks cleanly between timed samples so background jobs cannot corrupt next sample.
 * - Works against an isolated leased PostgreSQL 17 instance (`DATABASE_URL` via `fast-test with-postgres`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sendMessage } from '../../apps/server/src/commands/messages.ts';
import { loadConfig } from '../../apps/server/src/config.ts';
import { type HomeViewer, homeOverview } from '../../apps/server/src/home/overview.ts';
import { MemoryMailer } from '../../apps/server/src/mail/mailer.ts';
import { loadPrincipalRow } from '../../apps/server/src/read/principals.ts';
import { loadSeedWorld } from '../../apps/server/src/seed/load.ts';
import { TEST_BURROW_ID, testWorld } from '../../apps/server/src/seed/test-world.ts';
import { createServices, type Services } from '../../apps/server/src/services.ts';
import { createTestDb } from '../../apps/server/src/test/db-resource.ts';
import { testLogger } from '../../apps/server/src/test/log.ts';

export { homeOverview, sendMessage };

export interface PgPerfContext {
  services: Services;
  burrowId: string;
  conversationId: string;
  personId: string;
  agentId: string;
  accountId: string;
  viewer: HomeViewer;
  rootIds: string[];
  drainBackground(): Promise<void>;
  close(): Promise<void>;
}

export async function createPgPerfContext(scale: 'typical' | 'large'): Promise<PgPerfContext> {
  const testDb = await createTestDb(8);
  const filesDir = mkdtempSync(join(tmpdir(), 'whombat-perf-files-'));
  const backupDir = mkdtempSync(join(tmpdir(), 'whombat-perf-backups-'));
  const financeDir = mkdtempSync(join(tmpdir(), 'whombat-perf-finance-'));

  const config = loadConfig({
    WHOMBAT_FILES_DIR: filesDir,
    WHOMBAT_BACKUP_FILES_DIR: backupDir,
    WHOMBAT_FINANCE_DIR: financeDir,
    WHOMBAT_MASTER_KEY: Buffer.alloc(32, 0x42).toString('base64'),
    RUNNER_TOKEN: 'perf-lab-ephemeral-runner-token-00000000',
    WHOMBAT_CONTENT_KEY_FILE: join(filesDir, 'content.key'),
    WHOMBAT_MANAGER_SOCKET: join(filesDir, 'manager.sock'),
    DATABASE_URL: testDb.url,
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
  });
  const services = createServices({
    config,
    sql: testDb.sql,
    mailer: new MemoryMailer(),
    log: testLogger(),
  });

  try {
    await loadSeedWorld(services, testWorld());

    const convRows = await testDb.sql<{ id: string }[]>`
      select id from conversations where burrow_id = ${TEST_BURROW_ID} and kind = 'dm' order by id asc limit 1
    `;
    const principalRows = await testDb.sql<{ id: string; kind: string; account_id: string | null }[]>`
      select id, kind, account_id from principals where burrow_id = ${TEST_BURROW_ID}
    `;
    const chatConv = convRows[0];
    const person = principalRows.find((p) => p.kind === 'person');
    const agent = principalRows.find((p) => p.kind === 'agent');
    if (!chatConv || !person || !agent || !person.account_id) {
      throw new Error('pg-workloads: seeded burrow missing conversation, person, account or agent');
    }

    const threadCount = scale === 'typical' ? 120 : 360;
    const repliesPerThread = scale === 'typical' ? 6 : 10;
    // Relative to now so `QUESTION_LEAVES_AFTER_MS` (30d) never silently expires questions.
    const baseMs = Date.now() - 5 * 86_400_000;
    const tag = scale[0] ?? 't';
    const connId = 'con_t3perf0001';
    const rootIds: string[] = [];

    await testDb.sql.begin(async (tx) => {
      await tx`
        insert into catalog_connections (
          id, catalog_id, burrow_id, connected_by_id, label, handle, transport, sign_in, base_url
        ) values (
          ${connId}, 't3code', ${TEST_BURROW_ID}, ${person.id}, 'T3 Code', 't3code',
          'mcp', 'token', 'http://127.0.0.1:4310'
        )
        on conflict (id) do nothing
      `;

      await tx`
        insert into repo_icons (burrow_id, repo, checked_at, next_check_at)
        values
          (${TEST_BURROW_ID}, 'example/whombat', ${new Date(baseMs).toISOString()}, ${new Date(baseMs + 86_400_000).toISOString()}),
          (${TEST_BURROW_ID}, 'example/infra', ${new Date(baseMs).toISOString()}, ${new Date(baseMs + 86_400_000).toISOString()})
        on conflict do nothing
      `;

      let runNumber = 9000;
      let approvalNumber = 9000;

      for (let t = 0; t < threadCount; t++) {
        const rootId = `msg_p${tag}r${String(t).padStart(6, '0')}`;
        rootIds.push(rootId);
        const createdAt = new Date(baseMs + t * 120_000).toISOString();
        const lastReplyAt = new Date(baseMs + t * 120_000 + repliesPerThread * 1000).toISOString();
        const settledAt =
          t % 5 === 0
            ? new Date(baseMs + t * 120_000 + repliesPerThread * 1000 + 60_000).toISOString()
            : null;
        const asks = t % 12 === 1 && !settledAt;

        const [rootInserted] = await tx<{ ord: number }[]>`
          insert into messages (
            id, burrow_id, conversation_id, author_id, text, created_at, reply_count, last_reply_at,
            settled_at, settled_how, asks
          ) values (
            ${rootId}, ${TEST_BURROW_ID}, ${chatConv.id}, ${asks ? agent.id : t % 2 === 0 ? person.id : agent.id},
            ${`Thread ${t}: verify nightly backup and disk health on node-${t % 12}.example.com`},
            ${createdAt}, ${repliesPerThread}, ${lastReplyAt}, ${settledAt}, ${settledAt ? 'person' : null}, ${asks}
          )
          returning ord
        `;
        const rootOrd = Number(rootInserted?.ord ?? 0);

        let lastOrd = rootOrd;
        // Leave unanswered `asks=true` threads with only agent follow-ups so `questionItems()` returns real questions.
        const keepUnansweredAsk = asks && t % 24 === 1;
        for (let r = 0; r < repliesPerThread; r++) {
          const replyId = `msg_p${tag}m${String(t).padStart(4, '0')}_${r}`;
          const replyAuthor = keepUnansweredAsk ? agent.id : r % 2 === 0 ? agent.id : person.id;
          const [replyInserted] = await tx<{ ord: number }[]>`
            insert into messages (id, burrow_id, conversation_id, thread_root_id, author_id, text, created_at)
            values (
              ${replyId}, ${TEST_BURROW_ID}, ${chatConv.id}, ${rootId},
              ${replyAuthor},
              ${`Reply ${r} on thread ${t}: checks passed cleanly with 0 warnings.`},
              ${new Date(baseMs + t * 120_000 + (r + 1) * 1000).toISOString()}
            )
            returning ord
          `;
          lastOrd = Number(replyInserted?.ord ?? lastOrd);
        }

        await tx`
          insert into thread_titles (root_id, burrow_id, conversation_id, title, title_by, titled_at, state, updated_at)
          values (${rootId}, ${TEST_BURROW_ID}, ${chatConv.id}, ${`Nightly check #${t}`}, 'auto', ${createdAt}, 'done', ${createdAt})
        `;

        await tx`
          insert into thread_reads (root_id, principal_id, last_read_ord)
          values (${rootId}, ${person.id}, ${t % 4 === 0 ? rootOrd : lastOrd})
        `;

        // Seed realistic dispatches, runs, approvals, projects, T3 watches, councils, and delegations
        // so listThreadsIn and homeOverview execute real non-empty index plans.
        if (t % 8 === 0) {
          const dispId = `dsp_p${tag}${String(t).padStart(6, '0')}`;
          const state = t < 16 ? 'running' : 'done';
          await tx`
            insert into dispatches (
              id, burrow_id, agent_id, trigger, mode, conversation_id, message_id, thread_root_id,
              state, created_at, finished_at
            ) values (
              ${dispId}, ${TEST_BURROW_ID}, ${agent.id}, 'mention', 'reply', ${chatConv.id}, ${rootId},
              ${rootId}, ${state}, ${createdAt}, ${state === 'done' ? lastReplyAt : null}
            )
          `;
        }

        if (t % 16 === 0) {
          const runId = `run_p${tag}${String(t).padStart(6, '0')}`;
          await tx`
            insert into runs (
              id, burrow_id, number, agent_id, title, branch, status, asked_by_id,
              conversation_id, message_id, started_at, finished_at
            ) values (
              ${runId}, ${TEST_BURROW_ID}, ${++runNumber}, ${agent.id}, ${`Check cluster ${t}`},
              ${`feat/check-${t}`}, ${t < 32 ? 'running' : 'done'}, ${person.id},
              ${chatConv.id}, ${rootId}, ${createdAt}, ${t < 32 ? null : lastReplyAt}
            )
          `;
        }

        if (t % 20 === 2 && !settledAt) {
          const aprId = `apr_p${tag}${String(t).padStart(6, '0')}`;
          await tx`
            insert into approvals (
              id, burrow_id, number, requester_id, key_id, action, title, question, target,
              conditions, state, execution, conversation_id, message_id, created_at
            ) values (
              ${aprId}, ${TEST_BURROW_ID}, ${++approvalNumber}, ${agent.id}, 'deploy.production',
              '{"type":"custom","summary":"Restart staging worker","params":{}}'::jsonb,
              ${`Approve restart #${t}`}, 'May I restart the staging worker now?', 'worker-01',
              '[]'::jsonb, ${t < 60 ? 'pending' : 'approved'},
              '{"state":"idle"}'::jsonb, ${chatConv.id}, ${rootId}, ${createdAt}
            )
          `;
        }

        if (t % 5 === 0) {
          await tx`
            insert into t3_watches (
              burrow_id, connection_id, thread_id, title, conversation_id, thread_root_id,
              agent_id, person_id, state, armed_at, run_started_at, run_ended_at, repo
            ) values (
              ${TEST_BURROW_ID}, ${connId}, ${`mcp:perf:${scale}:${t}`}, ${`Perf task ${t}`},
              ${chatConv.id}, ${rootId}, ${agent.id}, ${person.id},
              ${t % 10 === 0 ? 'watching' : 'done'}, ${createdAt}, ${createdAt},
              ${t % 10 === 0 ? null : lastReplyAt}, ${t % 2 === 0 ? 'example/whombat' : 'example/infra'}
            )
          `;
        }

        if (t % 15 === 0) {
          await tx`
            insert into councils (
              id, burrow_id, conversation_id, thread_root_id, agent_id, person_id,
              connection_id, kind, seats, title, question, stage, round, rounds_max,
              state, created_at, updated_at, ended_at
            ) values (
              ${`cnl_p${tag}${String(t).padStart(6, '0')}`}, ${TEST_BURROW_ID}, ${chatConv.id},
              ${rootId}, ${agent.id}, ${person.id}, ${connId}, 'review', '[]'::jsonb,
              ${`Review #${t}`}, ${`Review performance plan #${t}`}, 'done', 1, 3,
              'done', ${createdAt}, ${lastReplyAt}, ${lastReplyAt}
            )
          `;
        }

        if (t % 18 === 0) {
          await tx`
            insert into delegations (
              id, burrow_id, conversation_id, thread_root_id, agent_id, person_id,
              connection_id, title, stage, at_once, created_at, updated_at, ended_at
            ) values (
              ${`dlg_p${tag}${String(t).padStart(6, '0')}`}, ${TEST_BURROW_ID}, ${chatConv.id},
              ${rootId}, ${agent.id}, ${person.id}, ${connId}, ${`Delegation #${t}`},
              'done', 2, ${createdAt}, ${lastReplyAt}, ${lastReplyAt}
            )
          `;
        }

        if (t % 30 === 0) {
          await tx`
            insert into projects (
              id, burrow_id, title, conversation_id, thread_root_id, agent_id, person_id,
              connection_id, repo, state, created_at, updated_at, ended_at
            ) values (
              ${`prj_p${tag}${String(t).padStart(6, '0')}`}, ${TEST_BURROW_ID}, ${`Perf Project #${t}`},
              ${chatConv.id}, ${rootId}, ${agent.id}, ${person.id}, ${connId},
              'example/whombat', ${t === 0 ? 'running' : 'done'}, ${createdAt}, ${lastReplyAt},
              ${t === 0 ? null : lastReplyAt}
            )
          `;
        }
      }
    });

    await testDb.sql`ANALYZE`;

    const burrowRow = await services.db.query.burrows.findFirst();
    const principalRow = await loadPrincipalRow(services.db, person.id);
    if (!burrowRow || !principalRow) {
      throw new Error('pg-workloads: missing burrow or principal row for HomeViewer');
    }

    return {
      services,
      burrowId: TEST_BURROW_ID,
      conversationId: chatConv.id,
      personId: person.id,
      agentId: agent.id,
      accountId: person.account_id,
      viewer: { burrow: burrowRow, principal: principalRow },
      rootIds,
      async drainBackground() {
        await services.background.settle();
      },
      async close() {
        await services.github.idle().catch(() => {});
        await services.background.settle().catch(() => {});
        services.github.close();
        services.typing.close();
        services.files.close();
        await testDb.drop();
        rmSync(filesDir, { recursive: true, force: true });
        rmSync(backupDir, { recursive: true, force: true });
        rmSync(financeDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await testDb.drop().catch(() => {});
    rmSync(filesDir, { recursive: true, force: true });
    rmSync(backupDir, { recursive: true, force: true });
    rmSync(financeDir, { recursive: true, force: true });
    throw err;
  }
}
