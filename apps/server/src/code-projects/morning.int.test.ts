/**
 * Real Postgres integration tests for the opt-in daily Projects morning briefing:
 * owner-only writes, stale revision 409, signed `code_project.morning_changed`, scheduled delivery
 * via `projectsPass` into private owner Chat only (EN and NL), quiet-day skipping, dedupe under races,
 * non-consumption of `project_visits`, restart/outage no-spam behaviour, and DST spring-forward/fall-back.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, buildPath, newId } from '@whombat/core';
import { and, desc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { sendMessage } from '../commands/messages';
import {
  accounts,
  burrows,
  catalogConnections,
  codeProjects,
  conversations,
  dispatches,
  events,
  messages,
  projectMorningSettings,
  projects,
  projectVisits,
  repoChanges,
} from '../db/schema/index';
import { clearLocaleCache } from '../i18n/locale';
import { projectsPass } from '../projects/sweep';
import { IDS, TEST_TZ } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { accountOf, sessionFor } from '../test/tokens';
import { visitProjects } from './briefing';
import { openProjectChat } from './chat';
import { projectMorning, saveProjectMorning } from './morning';

const t = useTestServer({ seed: true });
const db = () => t.services.db;

let ownerCookie = '';
let memberCookie = '';
let maraAccountId = '';
let connectionId = '';
let projectAId = '';
let projectBId = '';
let projectAChatId = '';
let clockNow = new Date('2026-12-16T06:30:00.000Z'); // 07:30 CET in Europe/Amsterdam

const REPO_A_ID = 991001;
const REPO_B_ID = 991002;

function ok<R>(res: { status: string; result?: R }): R {
  if (res.status !== 'ok' || res.result === undefined) throw new Error(res.status);
  return res.result;
}

async function putMorning(cookie: string, payload: Record<string, unknown>) {
  const ep = api.codeProjects.morning;
  return t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload,
  });
}

async function morningMessages() {
  return db()
    .select()
    .from(messages)
    .where(and(eq(messages.burrowId, t.burrowId), sql`${messages.clientId} like 'project-morning:%'`))
    .orderBy(desc(messages.ord));
}

beforeAll(async () => {
  // Apply 0140_project_morning.sql if the shared migration journal has not registered it yet.
  const [exists] = await t.services.sql<{ t: string | null }[]>`
    select to_regclass('public.project_morning') as t`;
  if (!exists?.t) {
    const file = join(import.meta.dirname, '..', 'db', 'migrations', '0140_project_morning.sql');
    const text = readFileSync(file, 'utf8');
    for (const stmt of text.split('--> statement-breakpoint')) {
      if (stmt.trim()) await t.services.sql.unsafe(stmt);
    }
  }

  t.services.clock = () => clockNow;
  await db().update(burrows).set({ timeZone: TEST_TZ, software: false }).where(eq(burrows.id, t.burrowId));

  ({ cookie: ownerCookie } = await sessionFor(t.services, IDS.mara));
  maraAccountId = await accountOf(t.services, IDS.mara);
  const memberId = await addTestMember(t, 'Milo', 'ask', IDS.mara);
  ({ cookie: memberCookie } = await sessionFor(t.services, memberId));

  connectionId = newId('connection');
  await db()
    .insert(catalogConnections)
    .values({
      id: connectionId,
      catalogId: 't3code',
      burrowId: t.burrowId,
      label: 'T3 Code',
      handle: 'morning-t3',
      transport: 'mcp' as never,
      signIn: 'token' as never,
      baseUrl: 'http://127.0.0.1:1',
    });

  projectAId = newId('codeProject');
  projectBId = newId('codeProject');
  await db()
    .insert(codeProjects)
    .values([
      {
        id: projectAId,
        burrowId: t.burrowId,
        connectionId,
        t3ProjectId: 't3:demo-site',
        name: 'Demo site',
        repo: 'acme/site',
        githubRepoId: REPO_A_ID,
        lastSeenAt: clockNow,
        createdAt: clockNow,
        updatedAt: clockNow,
      },
      {
        id: projectBId,
        burrowId: t.burrowId,
        connectionId,
        t3ProjectId: 't3:billing',
        name: 'Billing',
        repo: 'acme/billing',
        githubRepoId: REPO_B_ID,
        lastSeenAt: clockNow,
        createdAt: clockNow,
        updatedAt: clockNow,
      },
    ]);

  const opened = ok(await t.commit(IDS.mara, openProjectChat, { codeProjectId: projectAId }));
  projectAChatId = opened.conversationId;
});

afterEach(async () => {
  await t.services.background.settle();
});

describe('Projects daily morning briefing', () => {
  it('defaults to disabled at 08:00, enforces owner-only writes, rejects stale revisions with 409, and signs audit events', async () => {
    expect(await projectMorning(db(), t.burrowId)).toEqual({ enabled: false, hour: 8, revision: 0 });

    // Refused while Projects (`burrows.software`) is off.
    const whileOff = await putMorning(ownerCookie, { enabled: true, hour: 8, revision: 0 });
    expect(whileOff.statusCode).toBe(403);

    await db().update(burrows).set({ software: true }).where(eq(burrows.id, t.burrowId));

    // Refused for invited members and agents.
    const asMember = await putMorning(memberCookie, { enabled: true, hour: 8, revision: 0 });
    expect(asMember.statusCode).toBe(403);
    await expect(
      t.commit(IDS.dusty, saveProjectMorning, { enabled: true, hour: 8, revision: 0 }),
    ).rejects.toMatchObject({ code: 'forbidden' });

    // Owner enables morning briefing at 08:00 local time.
    const enabled = await putMorning(ownerCookie, { enabled: true, hour: 8, revision: 0 });
    expect(enabled.statusCode).toBe(200);
    expect(enabled.json()).toEqual({ enabled: true, hour: 8, revision: 1 });
    expect(await projectMorning(db(), t.burrowId)).toEqual({ enabled: true, hour: 8, revision: 1 });

    // Stale revision fails with 409 and leaves stored state untouched.
    const stale = await putMorning(ownerCookie, { enabled: false, hour: 9, revision: 0 });
    expect(stale.statusCode).toBe(409);
    expect(await projectMorning(db(), t.burrowId)).toEqual({ enabled: true, hour: 8, revision: 1 });

    // Signed audit event recorded under System kind.
    const audit = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, t.burrowId), eq(events.type, 'code_project.morning_changed')));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      kind: 'System',
      actorId: IDS.mara,
      text: null,
      payload: { enabled: true, hour: 8, revision: 1 },
    });
  });

  it('skips quiet days, delivers concise updates to private owner Chat only without model turns or consuming visits, and dedupes races', async () => {
    // 07:55 CET: before 08:00 -> nothing posted.
    clockNow = new Date('2026-12-16T06:55:00.000Z');
    await projectsPass(t.services);
    expect(await morningMessages()).toHaveLength(0);

    // An unrelated question in main Chat (not belonging to any code project) must not trigger a Projects briefing.
    ok(
      await t.commit(IDS.dusty, sendMessage, {
        conversationId: IDS.dmDusty,
        text: 'Want me to order coffee?',
        asks: true,
      }),
    );

    // 08:00:05 CET on a quiet day: skips posting and advances to tomorrow without creating dispatches.
    const dispatchesBefore = (await db().select().from(dispatches)).length;
    clockNow = new Date('2026-12-16T07:00:05.000Z');
    await projectsPass(t.services);
    expect(await morningMessages()).toHaveLength(0);
    expect((await db().select().from(dispatches)).length).toBe(dispatchesBefore);
    const [afterQuiet] = await db()
      .select()
      .from(projectMorningSettings)
      .where(eq(projectMorningSettings.burrowId, t.burrowId));
    expect(afterQuiet?.lastDay).toBe('2026-12-16');
    expect(afterQuiet?.lastSentAt).toBeNull();
    expect(afterQuiet?.nextAt?.toISOString()).toBe('2026-12-17T07:00:00.000Z');

    // Add stored changes, a failed job and a project-chat question overnight for 2026-12-17.
    const overnight = new Date('2026-12-17T03:00:00.000Z');
    await db().insert(repoChanges).values({
      burrowId: t.burrowId,
      githubRepoId: REPO_A_ID,
      sha: 'abc1111',
      repo: 'acme/site',
      title: 'fix: align footer',
      whatsNew: 'The footer lines up.',
      landedAt: overnight,
      readAt: overnight,
    });

    await db()
      .insert(projects)
      .values({
        id: newId('project'),
        burrowId: t.burrowId,
        conversationId: IDS.dmDusty,
        threadRootId: 'msg_dm-mara-1402',
        personId: IDS.mara,
        agentId: IDS.dusty,
        connectionId,
        t3ProjectId: 't3:billing',
        repo: 'acme/billing',
        title: 'Invoice export',
        state: 'paused',
        pausedWhy: 'tries',
        pausedFrom: 'running',
        pausedAt: overnight,
        brief: { goal: 'Export invoices', success: 'CSV downloads' },
        milestones: [],
        decisions: [],
        questions: [],
        createdAt: overnight,
        updatedAt: overnight,
      });

    clockNow = overnight;
    ok(
      await t.commit(IDS.dusty, sendMessage, {
        conversationId: projectAChatId,
        text: 'Should we keep the old API?',
        asks: true,
      }),
    );

    // 2026-12-17 08:00:05 CET: two concurrent passes race -> exactly ONE message in private owner Chat.
    clockNow = new Date('2026-12-17T07:00:05.000Z');
    const dispatchesBeforeSend = (await db().select().from(dispatches)).length;
    await Promise.all([projectsPass(t.services), projectsPass(t.services)]);
    await t.services.background.settle();

    const posted = await morningMessages();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      conversationId: IDS.dmDusty,
      authorId: IDS.dusty,
      threadRootId: null,
      clientId: 'project-morning:2026-12-17',
      asks: false,
    });
    expect(posted[0]?.text).toContain('Billing');
    expect(posted[0]?.text).toContain('Invoice export');
    expect(posted[0]?.text).toContain('Demo site');
    expect(posted[0]?.text).toContain('The footer lines up');
    expect(posted[0]?.text).toContain('Should we keep the old API?');
    // Zero model turns queued.
    expect((await db().select().from(dispatches)).length).toBe(dispatchesBeforeSend);

    // Confirm nothing was posted in public channels or project chats as a morning briefing.
    const [dmRow] = await db()
      .select()
      .from(conversations)
      .where(eq(conversations.id, posted[0]?.conversationId as string));
    expect(dmRow).toMatchObject({ kind: 'dm', dmPersonId: IDS.mara, dmAgentId: IDS.dusty, taskKey: null });

    // Morning briefing MUST NOT consume `project_visits`: an explicit visit still sees both updates.
    expect(await db().select().from(projectVisits)).toHaveLength(0);
    const visit = ok(await t.commit(IDS.mara, visitProjects, { beta: false }));
    expect(visit.updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ codeProjectId: projectAId, landed: 1 }),
        expect.objectContaining({ codeProjectId: projectBId, failed: 1 }),
      ]),
    );

    // Changing the hour later the same day must not send a second briefing today.
    clockNow = new Date('2026-12-17T08:05:00.000Z'); // 09:05 CET
    const changed = await putMorning(ownerCookie, { enabled: true, hour: 10, revision: 1 });
    expect(changed.statusCode).toBe(200);
    clockNow = new Date('2026-12-17T09:05:00.000Z'); // 10:05 CET
    await projectsPass(t.services);
    expect(await morningMessages()).toHaveLength(1);
  });

  it('delivers in Dutch, handles restarts and outages without missed-day spam, and respects DST and Projects-off', async () => {
    // Switch owner locale to Dutch and clear the cache.
    await db()
      .update(accounts)
      .set({ preferences: { theme: 'system', timeZone: null, locale: 'nl-NL' } })
      .where(eq(accounts.id, maraAccountId));
    clearLocaleCache(t.services);

    // Clean out previous rows so this test is self-contained and idempotent.
    await db().delete(projects).where(eq(projects.burrowId, t.burrowId));
    await db().delete(messages).where(eq(messages.conversationId, projectAChatId));
    await db().delete(repoChanges).where(eq(repoChanges.burrowId, t.burrowId));

    // Simulate a 4-day outage: change landed on Dec 19, server boots Dec 21 at 15:00 CET (past 10:00 + 2h grace).
    await db()
      .insert(repoChanges)
      .values({
        burrowId: t.burrowId,
        githubRepoId: REPO_A_ID,
        sha: 'old19',
        repo: 'acme/site',
        title: 'Old outage change',
        landedAt: new Date('2026-12-19T12:00:00.000Z'),
        readAt: new Date('2026-12-19T12:00:00.000Z'),
      });
    clockNow = new Date('2026-12-21T14:00:00.000Z'); // 15:00 CET
    const countBeforeOutage = (await morningMessages()).length;
    await projectsPass(t.services);
    // No missed-day or late-afternoon spam.
    expect((await morningMessages()).length).toBe(countBeforeOutage);

    // Next morning (Dec 22), restart lands 40m after 10:00 CET (10:40 CET, within grace):
    // posts ONE Dutch briefing containing only the fresh Dec 22 change (not Dec 19).
    await db()
      .insert(repoChanges)
      .values({
        burrowId: t.burrowId,
        githubRepoId: REPO_A_ID,
        sha: 'new22',
        repo: 'acme/site',
        title: 'Snellere startpagina',
        landedAt: new Date('2026-12-22T07:00:00.000Z'),
        readAt: new Date('2026-12-22T07:00:00.000Z'),
      });
    clockNow = new Date('2026-12-22T09:40:00.000Z'); // 10:40 CET
    await projectsPass(t.services);
    const afterDutch = await morningMessages();
    expect(afterDutch).toHaveLength(countBeforeOutage + 1);
    expect(afterDutch[0]?.clientId).toBe('project-morning:2026-12-22');
    expect(afterDutch[0]?.text).toContain('Dagelijkse projectupdate');
    expect(afterDutch[0]?.text).toContain('Snellere startpagina');
    expect(afterDutch[0]?.text).not.toContain('Old outage change');

    // DST spring-forward skipped hour (Europe/Amsterdam 2027-03-28, 02:00 jumps to 03:00 CEST = 01:00Z).
    await db()
      .update(projectMorningSettings)
      .set({
        hour: 2,
        lastDay: '2027-03-27',
        lastCheckedAt: new Date('2027-03-27T01:00:00.000Z'),
        nextAt: new Date('2027-03-28T01:00:00.000Z'),
        timeZone: TEST_TZ,
      })
      .where(eq(projectMorningSettings.burrowId, t.burrowId));
    await db()
      .insert(repoChanges)
      .values({
        burrowId: t.burrowId,
        githubRepoId: REPO_A_ID,
        sha: 'dstspring',
        repo: 'acme/site',
        title: 'Zomertijd wijziging',
        landedAt: new Date('2027-03-27T22:00:00.000Z'),
        readAt: new Date('2027-03-27T22:00:00.000Z'),
      });
    clockNow = new Date('2027-03-28T00:55:00.000Z'); // 01:55 CET (before gap)
    await projectsPass(t.services);
    expect(await morningMessages()).toHaveLength(countBeforeOutage + 1);

    clockNow = new Date('2027-03-28T01:01:00.000Z'); // 03:01 CEST (immediately after gap)
    await projectsPass(t.services);
    const afterSpring = await morningMessages();
    expect(afterSpring).toHaveLength(countBeforeOutage + 2);
    expect(afterSpring[0]?.clientId).toBe('project-morning:2027-03-28');

    // DST fall-back repeated hour (Europe/Amsterdam 2027-10-31, 02:00 occurs at 00:00Z CEST and 01:00Z CET).
    await db()
      .update(projectMorningSettings)
      .set({
        hour: 2,
        lastDay: '2027-10-30',
        lastCheckedAt: new Date('2027-10-30T00:00:00.000Z'),
        nextAt: new Date('2027-10-31T00:00:00.000Z'),
        timeZone: TEST_TZ,
      })
      .where(eq(projectMorningSettings.burrowId, t.burrowId));
    await db()
      .insert(repoChanges)
      .values({
        burrowId: t.burrowId,
        githubRepoId: REPO_A_ID,
        sha: 'dstfall',
        repo: 'acme/site',
        title: 'Herfsttijd wijziging',
        landedAt: new Date('2027-10-30T22:00:00.000Z'),
        readAt: new Date('2027-10-30T22:00:00.000Z'),
      });
    clockNow = new Date('2027-10-31T00:01:00.000Z'); // First 02:01 CEST
    await projectsPass(t.services);
    const afterFirstFall = await morningMessages();
    expect(afterFirstFall).toHaveLength(countBeforeOutage + 3);
    expect(afterFirstFall[0]?.clientId).toBe('project-morning:2027-10-31');

    clockNow = new Date('2027-10-31T01:01:00.000Z'); // Second 02:01 CET (must not repeat)
    await projectsPass(t.services);
    expect(await morningMessages()).toHaveLength(countBeforeOutage + 3);

    // When Projects is switched off, scheduled passes do nothing.
    await db().update(burrows).set({ software: false }).where(eq(burrows.id, t.burrowId));
    await db()
      .insert(repoChanges)
      .values({
        burrowId: t.burrowId,
        githubRepoId: REPO_A_ID,
        sha: 'offday',
        repo: 'acme/site',
        title: 'Quiet while off',
        landedAt: new Date('2027-10-31T20:00:00.000Z'),
        readAt: new Date('2027-10-31T20:00:00.000Z'),
      });
    clockNow = new Date('2027-11-01T01:01:00.000Z'); // 02:01 CET next day
    await projectsPass(t.services);
    expect(await morningMessages()).toHaveLength(countBeforeOutage + 3);
  });
});
