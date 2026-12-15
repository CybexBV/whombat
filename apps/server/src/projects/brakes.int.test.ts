/**
 * A project's brakes (docs/decisions/projects.md), against a real Postgres, a stand-in T3 Code and the in-memory
 * FakeGitHub: the switch off and a paused project start nothing, a day's launches are capped, three failed tries stop
 * the milestone and ask the person, a sensitive change lands after its review without the person's yes and they are
 * told, what landed must be the approved commit with only a landing's own additions, and a sign-in that ended pauses the project
 * and says so. Postgres because each step is a commit.
 */
import { api, buildPath } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPlan } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  burrows,
  catalogConnections,
  messages,
  plans,
  projectLaunches,
  projects,
  vaultNetworks,
} from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { createProject, gateDecided, launchSent, resumeProject } from './commands';
import { landNow } from './gate';
import { launchProjectThread, SILENT_END_GRACE_MS } from './launch';
import { DAY_CAPS, LANDED_MARK, MAX_RESTARTS, newMilestone } from './record';
import { OWN_WAIT_MS } from './stages';
import { projectsPass } from './sweep';
import { eventOfWake } from './wake';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.brakes.test': '192.168.96.10' };
const REPO = 'CybexBV/whombat';
const MIGRATIONS = 'apps/server/src/db/migrations/';

let t3: T3CodeStub;
let connectionId = '';
const db = () => t.services.db;

function fake() {
  const f = t.services.github.fake;
  if (!f) throw new Error('no FakeGitHub');
  return f;
}

beforeAll(async () => {
  t3 = await startT3Code();
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.96.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_brakes_test',
      cidr: '192.168.96.0/24',
      ports: [t3.port],
      note: 'T3',
      addedAt: t.services.clock(),
    });
  const { cookie } = await sessionFor(t.services, IDS.mara);
  await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://t3.brakes.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  const [row] = await db()
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.catalogId, 't3code'));
  connectionId = row?.id ?? '';
  await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
  await fake().addRepo({ fullName: REPO, defaultBranch: 'main' });
  await fake().simulateCommitOn({ repo: REPO, branch: 'main', message: 'Start', files: ['README.md'] });
});

afterEach(async () => {
  // Each test's project ends with it: the pass drives every running project.
  await db()
    .update(projects)
    .set({ state: 'withdrawn', endedAt: t.services.clock() })
    .where(isNull(projects.endedAt));
});

afterAll(async () => {
  await t3?.close();
});

/** A running project whose roadmap the person approved, its milestones queued. */
async function approvedProject(steps = 1) {
  const made = await t.commit(IDS.dusty, createProject, {
    title: 'Invoice export',
    conversationId: IDS.dmDusty,
    threadRootId: null,
  });
  if (made.status !== 'ok') throw new Error('no project');
  const plan = await t.commit(IDS.dusty, createPlan, {
    conversationId: IDS.dmDusty,
    title: 'Roadmap',
    steps: Array.from({ length: steps }, (_, i) => ({ title: `Milestone ${i + 1}` })),
  });
  if (plan.status !== 'ok') throw new Error('no plan');
  const [planRow] = await db().select().from(plans).where(eq(plans.id, plan.result.planId));
  const milestones = (planRow?.steps ?? []).map((s, i, all) =>
    newMilestone({
      stepId: s.id,
      stages: ['backend'],
      doneCheck: 'It works',
      dependsOn: i > 0 ? (all[i - 1]?.id ?? null) : null,
    }),
  );
  await db()
    .update(projects)
    .set({
      planId: plan.result.planId,
      connectionId,
      t3ProjectId: 'mcp:project-1',
      repo: REPO,
      state: 'running',
      brief: { goal: 'Export invoices' },
      milestones,
      fingerprint: 'fp',
      approval: { fingerprint: 'fp', at: t.services.clock().toISOString(), by: IDS.mara },
    })
    .where(eq(projects.id, made.result.projectId));
  return {
    projectId: made.result.projectId,
    planId: plan.result.planId,
    stepIds: milestones.map((m) => m.stepId),
  };
}

async function row(id: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, id));
  if (!r) throw new Error('no project');
  return r;
}

async function leads(projectId: string) {
  return db()
    .select()
    .from(projectLaunches)
    .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')));
}

async function liveLead(projectId: string) {
  const [l] = await db()
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.kind, 'lead'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
  if (!l?.threadId) throw new Error('no lead at work');
  return l.threadId;
}

/** What Whombat posted in the person's Chat since `since` (its notices to the person). */
async function notices(since: Date) {
  const rows = await db()
    .select({ text: messages.text, authorId: messages.authorId, createdAt: messages.createdAt })
    .from(messages)
    .where(eq(messages.conversationId, IDS.dmDusty));
  return rows.filter((m) => m.authorId === IDS.dusty && m.createdAt >= since);
}

const sends = (threadId: string) =>
  t3.calls
    .filter((c) => c.name === 't3_thread_send' && c.args.threadId === threadId)
    .map((c) => String(c.args.message));

/** The default branch's newest commit. */
async function mainHead(): Promise<string> {
  const [head] = await fake().listCommits(REPO, { limit: 1 });
  if (!head) throw new Error('no main');
  return head.sha;
}

/** The review thread of a project's stage at work. */
async function reviewThread(projectId: string) {
  const [l] = await db()
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.kind, 'review'),
        eq(projectLaunches.state, 'started'),
      ),
    );
  if (!l?.threadId) throw new Error('no review at work');
  return l.threadId;
}

/** The lead hands its backend stage on; its review passes and the checks are green, so it goes to the gate. */
async function handOn(projectId: string, thread: string, commit: string) {
  t3.finish(thread, `Done.\n[whombat: stage backend done ${commit}]`);
  await projectsPass(t.services);
  t3.finish(await reviewThread(projectId), 'Fine.\n[whombat: review passed]');
  await fake().simulateCheckRun({ repo: REPO, sha: commit, name: 'ci', conclusion: 'success' });
  await projectsPass(t.services);
}

/** Puts the first milestone at work, as Whombat does once the roadmap was approved: only then may it launch. */
async function firstAtWork(projectId: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, projectId));
  if (!r) throw new Error('no project');
  await db()
    .update(projects)
    .set({
      milestones: r.milestones.map((m, i) =>
        i === 0 ? { ...m, state: 'running' as const, stage: 'backend' as const } : m,
      ),
    })
    .where(eq(projects.id, projectId));
}

describe('an approved independent pair', () => {
  it('launches one builder per repository and holds back the following step', async () => {
    const { projectId, stepIds } = await approvedProject(3);
    const r = await row(projectId);
    const repo = 'example/web';
    await fake().addRepo({ fullName: repo, defaultBranch: 'main' });
    await db()
      .update(projects)
      .set({
        milestones: r.milestones.map((m, i) =>
          i === 1
            ? { ...m, repo, t3ProjectId: 'mcp:project-2', dependsOn: null, parallelWithPrevious: true }
            : m,
        ),
      })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    await projectsPass(t.services);
    expect((await leads(projectId)).map((l) => l.milestoneId).sort()).toEqual(stepIds.slice(0, 2).sort());
    expect((await row(projectId)).milestones.map((m) => m.state)).toEqual(['running', 'running', 'queued']);
  });
});

describe('steps side by side in one repository', () => {
  it('starts both builders and lands them one after the other', async () => {
    const { projectId, stepIds } = await approvedProject(3);
    const [one, two] = stepIds as [string, string];
    const r = await row(projectId);
    const folders = [['server/'], ['android/'], ['gateway/']];
    await db()
      .update(projects)
      .set({
        milestones: r.milestones.map((m, i) => ({
          ...m,
          needs: i < 2 ? [] : [one, two],
          paths: folders[i] ?? [],
        })),
      })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    await projectsPass(t.services);
    expect((await leads(projectId)).map((l) => l.milestoneId).sort()).toEqual([one, two].sort());
    expect((await row(projectId)).milestones.map((m) => m.state)).toEqual(['running', 'running', 'queued']);
    // Each brief named the other's folders, so nothing more is sent. A step that may come to work beside them later
    // is told to the builders already at work.
    const threadOf = async (id: string) =>
      (await leads(projectId)).find((l) => l.milestoneId === id)?.threadId ?? '';
    expect(sends(await threadOf(one))).toEqual([]);
    const both = await row(projectId);
    await db()
      .update(projects)
      .set({
        milestones: both.milestones.map((m, i) => (i === 2 ? { ...m, needs: [], paths: ['web/'] } : m)),
      })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    expect(sends(await threadOf(one)).filter((x) => x.includes('web/'))).toHaveLength(1);
    await projectsPass(t.services);
    expect(sends(await threadOf(one)).filter((x) => x.includes('web/'))).toHaveLength(1);
    const ready = 'abcdef1234567890abcdef1234567890abcdef12';
    const now = await row(projectId);
    await db()
      .update(projects)
      .set({
        milestones: now.milestones.map((m, i) =>
          i === 0
            ? { ...m, state: 'landing' as const, approvedCommit: 'aaaaaaa' }
            : i === 1
              ? { ...m, state: 'gate' as const, handoffs: { ...m.handoffs, ready } }
              : m,
        ),
      })
      .where(eq(projects.id, projectId));
    const gate = () =>
      t.commit(IDS.dusty, gateDecided, {
        projectId,
        stepId: two,
        commit: ready,
        unknown: false,
        sensitive: false,
      });
    // The first is landing in the same repository: the second waits at the gate.
    expect(await gate()).toMatchObject({ status: 'ok', result: { next: 'stale' } });
    const landing = await row(projectId);
    await db()
      .update(projects)
      .set({
        milestones: landing.milestones.map((m, i) => (i === 0 ? { ...m, state: 'landed' as const } : m)),
      })
      .where(eq(projects.id, projectId));
    expect(await gate()).toMatchObject({ status: 'ok', result: { next: 'land' } });
  });
});

describe('starting nothing', () => {
  it('runs no project while software development is off, and refuses its launches', async () => {
    const { projectId, stepIds } = await approvedProject();
    await db().update(burrows).set({ projects: false, software: false }).where(eq(burrows.id, t.burrowId));
    try {
      await projectsPass(t.services);
      expect(await leads(projectId)).toHaveLength(0);
      const sent = await t.commit(IDS.dusty, launchSent, {
        projectId,
        milestoneId: stepIds[0] as string,
        stage: 'backend',
        attempt: 1,
        kind: 'lead',
        call: { title: 'x', message: 'y' },
      });
      expect(sent).toMatchObject({ status: 'ok', result: { status: 'paused' } });
    } finally {
      await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
    }
  });

  it('runs no paused project', async () => {
    const { projectId } = await approvedProject();
    await db()
      .update(projects)
      .set({ state: 'paused', pausedWhy: 'person' })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(0);
  });

  it('caps a project’s launches in a day, records the wait once quietly, and counts again the next', async () => {
    const { projectId, planId, stepIds } = await approvedProject();
    await firstAtWork(projectId);
    // The stage was handed on: it waits for its review.
    const [handed] = await db().select().from(projects).where(eq(projects.id, projectId));
    await db()
      .update(projects)
      .set({
        milestones: (handed?.milestones ?? []).map((m) => ({
          ...m,
          handoffs: { ...m.handoffs, backendCommit: 'b'.repeat(40) },
        })),
      })
      .where(eq(projects.id, projectId));
    const label = async () =>
      (await db().select().from(plans).where(eq(plans.id, planId)))[0]?.steps[0]?.stateLabel;
    const today = t.services.clock().toISOString().slice(0, 10);
    await db()
      .update(projects)
      .set({ day: { day: today, launches: DAY_CAPS.launches - 2, councils: 0, wakes: 0 } })
      .where(eq(projects.id, projectId));
    const launch = (attempt: number) =>
      t.commit(IDS.dusty, launchSent, {
        projectId,
        milestoneId: stepIds[0] as string,
        stage: 'backend',
        attempt,
        kind: 'review',
        call: { title: 'x', message: 'y' },
      });
    expect(await launch(1)).toMatchObject({ result: { status: 'send' } });
    // The plan card says it is being reviewed only once a review was sent.
    expect(await label()).toBe('Backend · Being reviewed');
    expect(await launch(2)).toMatchObject({ result: { status: 'send' } });
    const since = t.services.clock();
    expect(await launch(3)).toMatchObject({ result: { status: 'capped' } });
    expect(await launch(3)).toMatchObject({ result: { status: 'capped' } });
    // Recorded honestly on the milestone and on the plan card, with one quiet notice and no duplicates.
    expect((await row(projectId)).milestones[0]?.handoffs.launchCappedDay).toBe(today);
    expect(await label()).toBe('Backend · Carries on tomorrow');
    expect(await notices(since)).toHaveLength(1);
    // The same launch again isn't a new one: it still goes out.
    expect(await launch(1)).toMatchObject({ result: { status: 'send' } });
    const yesterday = new Date(t.services.clock().getTime() - 86_400_000).toISOString().slice(0, 10);
    await db()
      .update(projects)
      .set({ day: { day: yesterday, launches: DAY_CAPS.launches, councils: 0, wakes: 0 } })
      .where(eq(projects.id, projectId));
    expect(await launch(3)).toMatchObject({ result: { status: 'send' } });
    expect((await row(projectId)).milestones[0]?.handoffs.launchCappedDay).toBeNull();
  });
});

/** Marks a project's steps as having started again by themselves as often as they may. */
async function restartsSpent(projectId: string) {
  const r = await row(projectId);
  await db()
    .update(projects)
    .set({
      milestones: r.milestones.map((m) => ({ ...m, handoffs: { ...m.handoffs, restarts: MAX_RESTARTS } })),
    })
    .where(eq(projects.id, projectId));
}

describe('tries', () => {
  it('starts a milestone again by itself after three hard tries, without asking the person', async () => {
    const { projectId } = await approvedProject();
    const since = t.services.clock();
    for (let n = 1; n <= 3; n++) {
      await projectsPass(t.services);
      t3.finish(await liveLead(projectId), 'I could not get the tests to pass.');
    }
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({
      state: 'running',
      handoffs: { restarts: 1, restartWhy: 'tries' },
    });
    expect(r.milestones[0]?.handoffs.backendHard ?? null).toBeNull();
    // A fresh builder is at work and the agent is woken once to say so; nobody asks the person.
    expect(await leads(projectId)).toHaveLength(4);
    expect(
      Object.keys(r.milestones[0]?.handoffs ?? {}).filter((k) => k.startsWith('woke:restart:')),
    ).toHaveLength(1);
    expect((await notices(since)).some((m) => m.text.includes('failed three times'))).toBe(false);
  });

  it('stops a milestone after three hard tries and asks the person once its restarts ran out', async () => {
    const { projectId, stepIds } = await approvedProject();
    await restartsSpent(projectId);
    const since = t.services.clock();
    for (let n = 1; n <= 3; n++) {
      await projectsPass(t.services);
      expect(await leads(projectId)).toHaveLength(n);
      t3.finish(await liveLead(projectId), 'I could not get the tests to pass.');
    }
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r).toMatchObject({ state: 'paused', pausedWhy: 'tries' });
    // Hard tries count apart from review and check rounds.
    expect(r.milestones[0]).toMatchObject({ stepId: stepIds[0], state: 'failed', fails: {} });
    expect(r.milestones[0]?.handoffs.backendHard).toBe(3);
    expect(await leads(projectId)).toHaveLength(3);
    // No bare notice: the agent is woken once with the cause, to tell the person and recommend.
    const posted = await notices(since);
    // A project of one step names itself once when it starts.
    expect(posted.some((m) => m.text.startsWith('Started “Invoice export”'))).toBe(true);
    expect(posted.some((m) => m.text.includes('failed three times'))).toBe(false);
    const paused = Object.entries(r.milestones[0]?.handoffs ?? {}).filter(([k]) =>
      k.startsWith('woke:paused:'),
    );
    expect(paused).toHaveLength(1);
    const event = eventOfWake(r, String(paused[0]?.[1]));
    expect(event).toContain('step 1');
    expect(event).toContain('three times');
    // Paused: the next pass starts nothing.
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(3);
  });
});

describe('landing', () => {
  it('lands a sensitive change once its review passed without waiting for the person, then exactly what passed', async () => {
    const { projectId, stepIds } = await approvedProject();
    const step = stepIds[0] as string;
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const launch = t3.calls.find((c) => c.name === 't3_thread_launch' && c.args.clientRequestId);
    expect(String(launch?.args.message)).toContain('[whombat: stage backend done');
    expect(String(launch?.args.message)).toContain(MIGRATIONS);

    // The lead pushes a branch that changes a migration, and says it is ready.
    const base = await mainHead();
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch',
      parent: base,
      message: 'Add the export',
      files: [`${MIGRATIONS}0300_export.sql`, 'apps/server/src/export.ts'],
    });
    await handOn(projectId, thread, commit);
    // Its reviewer was told which files are sensitive.
    const reviewed = t3.calls.filter((c) => c.name === 't3_thread_launch').map((c) => String(c.args.message));
    expect(reviewed.some((x) => x.includes('second reviewer') && x.includes(MIGRATIONS))).toBe(true);

    // A Go ahead asked for it on a record from before doesn't hold it up: the gate withdraws it.
    await db()
      .update(projects)
      .set({
        ask: {
          kind: 'sensitive',
          stepId: step,
          fingerprint: null,
          commit,
          at: t.services.clock().toISOString(),
        },
      })
      .where(eq(projects.id, projectId));
    const since = t.services.clock();
    await projectsPass(t.services);
    let r = await row(projectId);
    expect(r.ask).toBeNull();
    expect(r.milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    expect(sends(thread)).toEqual([landNow(commit, 'backend')]);
    // No notice of its own: the agent's word on the landing says it changed sensitive files.
    expect(await notices(since)).toHaveLength(0);
    expect(r.milestones[0]?.handoffs.sensitiveLanded).toBe(true);

    // The default branch moves on meanwhile; Whombat notes it before the landing.
    const moved = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Someone else',
      files: ['x.ts'],
    });
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]?.handoffs.mainSeen).toBe(moved);
    expect(sends(thread)).toHaveLength(1);

    // The landing: that branch merged in, What's new on top, pushed.
    const merge = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: commit,
      merge: moved,
      message: 'Merge main',
      // A clean merge changes nothing of its own.
      files: [],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: merge,
      message: 'What’s new',
      files: ['docs/changelog.md'],
    });
    t3.finish(thread, `Landed.\n${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: landed });
    expect((await leads(projectId)).map((l) => l.state)).toEqual(['ended']);
  });

  it('counts a milestone that changes no runtime file as done once it landed, and finishes the project', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-docs',
      parent: await mainHead(),
      files: ['docs/export.md'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the docs',
      parent: await mainHead(),
      merge: commit,
      files: [],
    });
    const since = t.services.clock();
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.milestones[0]).toMatchObject({ state: 'done', landedCommit: landed });
    expect(r.state).toBe('finished');
    expect(r.endedAt).not.toBeNull();
    // The agent is woken once to write the closing word itself; Whombat's own line is only for when it can't be.
    expect(r.milestones[0]?.handoffs['woke:finished']).toBeTruthy();
    expect((await notices(since)).length).toBe(0);
  });

  it('checks a landing whose run didn’t say what landed, rather than doing the work again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-6',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: commit,
      files: [],
    });
    t3.finish(thread, 'Landed it.');
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: landed, fails: {} });
  });

  it('pauses when what landed isn’t what was checked', async () => {
    const { projectId, stepIds } = await approvedProject();
    const step = stepIds[0] as string;
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const base = await mainHead();
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-2',
      parent: base,
      files: ['apps/web/src/export.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    expect(sends(thread)).toEqual([landNow(commit, 'backend')]);
    await projectsPass(t.services);

    // The landing carries a commit nobody checked.
    const extra = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: commit,
      message: 'One more thing',
      files: ['apps/server/src/keys/extra.ts'],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: extra,
      files: ['docs/changelog.md'],
    });
    const since = t.services.clock();
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
    expect(r.milestones.find((m) => m.stepId === step)).toMatchObject({
      state: 'landing',
      landedCommit: null,
    });
    expect((await notices(since)).length).toBe(1);
  });

  it('follows a landing the person let go on until it reaches the default branch, without pausing again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-7',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    // It says it landed a commit that is only on its branch so far.
    const later = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-7',
      parent: commit,
      files: ['apps/web/src/report.test.tsx'],
    });
    t3.finish(thread, `${LANDED_MARK} ${later}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    let r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landing' });
    const merged = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: later,
      files: [],
    });
    await projectsPass(t.services);
    r = await row(projectId);
    expect(r.state).toBe('running');
    // What landed is the merge that brought it to the default branch, read there.
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: merged });
  });

  it('keeps what passed when the landing doesn’t go through: the same lead fixes it and is told to land again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const c1 = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-8',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, c1);
    await projectsPass(t.services);
    expect(sends(thread)).toEqual([landNow(c1, 'backend')]);

    // The landing command refuses: the run ends without landing. No new lead, no failed try, the review still stands.
    t3.finish(thread, 'The landing command needs a test setup this repository doesn’t have yet.');
    await projectsPass(t.services);
    let r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({
      state: 'running',
      stage: 'backend',
      approvedCommit: null,
      fails: {},
      handoffs: { landFails: 1, backendCommit: null, backendReviewed: c1 },
    });
    expect(await leads(projectId)).toHaveLength(1);
    expect(sends(thread)).toHaveLength(2);
    expect(sends(thread)[1]).toContain('needs a test setup');

    // It sets the landing up on the same branch and hands that on: reviewed, checked, then the landing again.
    const c2 = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-8',
      parent: c1,
      files: ['.fast-test.json'],
    });
    await handOn(projectId, thread, c2);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: c2 });
    expect(sends(thread)[2]).toBe(landNow(c2, 'backend'));

    // Blocked again by something outside the branch, it hands on the same commit in that run: what passed on it
    // stands, so it is told to land again at once, as a new order.
    t3.finish(thread, `Nothing in the branch needed changing.\n[whombat: stage backend done ${c2}]`);
    await projectsPass(t.services);
    await projectsPass(t.services);
    r = await row(projectId);
    expect(r.milestones[0]).toMatchObject({
      state: 'landing',
      approvedCommit: c2,
      handoffs: { landFails: 2 },
    });
    const lands = t3.calls.filter(
      (c) => c.name === 't3_thread_send' && c.args.threadId === thread && String(c.args.message).includes(c2),
    );
    expect(lands).toHaveLength(2);
    expect(lands[0]?.args.clientRequestId).not.toBe(lands[1]?.args.clientRequestId);

    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: c2,
      files: [],
    });
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landed', landedCommit: landed });
  });

  it('counts a commit GitHub doesn’t have as a failed try, and tells the same lead to push it', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    t3.finish(thread, `[whombat: stage backend done ${'a'.repeat(40)}]`);
    await projectsPass(t.services);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.milestones[0]).toMatchObject({ state: 'running', fails: { backend: 1 } });
    expect(await leads(projectId)).toHaveLength(1);
    expect(sends(thread)).toHaveLength(1);
    expect(sends(thread)[0]).toContain('push it');
  });
});

describe('outside the prompt', () => {
  it('pauses when the lead put its work on the default branch before Whombat checked it, and goes on on the person’s word', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const early = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: await mainHead(),
      message: 'Pushed straight to main',
      files: ['apps/web/src/export.tsx'],
    });
    const since = t.services.clock();
    t3.finish(thread, `Done.\n[whombat: stage backend done ${early}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_early' });
    expect((await notices(since)).length).toBe(1);
    await expect(reviewThread(projectId)).rejects.toThrow('no review');

    // The person looked and lets it go on: the stage's review starts on that commit.
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    expect((await row(projectId)).state).toBe('running');
    expect(await reviewThread(projectId)).toBeTruthy();
  });

  it('lands work merged onto the default branch early once the person let it go on, without pausing again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-early',
      parent: await mainHead(),
      files: ['apps/web/src/export.tsx'],
    });
    const merged = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merged early',
      parent: await mainHead(),
      merge: commit,
      files: [],
    });
    t3.finish(thread, `Done.\n[whombat: stage backend done ${commit}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_early' });
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    t3.finish(await reviewThread(projectId), 'Fine.\n[whombat: review passed]');
    await fake().simulateCheckRun({ repo: REPO, sha: commit, name: 'ci', conclusion: 'success' });
    await projectsPass(t.services);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    t3.finish(thread, `${LANDED_MARK} ${merged}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    // What it changed can't be read any more, so it must reach Beta.
    expect(r.milestones[0]).toMatchObject({ state: 'landed', runtime: true });
  });

  it('waits for a lead whose run ended while its own tests or helpers still run', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const live = t3.threads.get(thread);
    if (!live) throw new Error('no thread');
    live.delegating = true;
    t3.knobs.holdsWaits = true;
    try {
      t3.finish(thread, 'Waiting for the tests.');
      await projectsPass(t.services);
      expect((await row(projectId)).milestones[0]?.fails).toEqual({});
      expect(await leads(projectId)).toHaveLength(1);
      // That wait counts as work going on, for half an hour with nothing new in its thread; then the stall rule decides.
      const ago = (ms: number) => new Date(t.services.clock().getTime() - ms).toISOString();
      const lastNoted = async (more: Record<string, string> = {}) => {
        const at = ago(10 * 60_000);
        const r = await row(projectId);
        await db()
          .update(projects)
          .set({
            milestones: r.milestones.map((m) => ({
              ...m,
              handoffs: { ...m.handoffs, eventAt: at, ...more },
            })),
          })
          .where(eq(projects.id, projectId));
        await projectsPass(t.services);
        return (await row(projectId)).milestones[0]?.handoffs.eventAt === at ? 'kept' : 'moved';
      };
      expect(await lastNoted()).toBe('moved');
      expect(await lastNoted({ ownWaitSince: ago(OWN_WAIT_MS + 60_000) })).toBe('kept');
    } finally {
      t3.knobs.holdsWaits = false;
      live.delegating = false;
    }
  });

  it('holds off replacing a completed lead with no reply and keeps it when it resumes', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const beforeEventAt = (await row(projectId)).milestones[0]?.handoffs.eventAt;
    t3.finish(thread, null, 'completed');
    await projectsPass(t.services);
    const afterFirst = (await row(projectId)).milestones[0];
    expect(await leads(projectId)).toHaveLength(1);
    expect(afterFirst?.handoffs.backendHard ?? null).toBeNull();
    expect(afterFirst?.handoffs.eventAt).toBe(beforeEventAt);
    expect(typeof afterFirst?.handoffs.silentEnd).toBe('string');
    const firstSince = afterFirst?.handoffs.silentEndSince;
    // A second pass within the grace window keeps waiting without rewriting the start time.
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(1);
    expect((await row(projectId)).milestones[0]?.handoffs.silentEndSince).toBe(firstSince);
    // Waking back up keeps the same builder with no hard failure recorded.
    t3.runAgain(thread);
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(1);
    expect((await row(projectId)).milestones[0]?.handoffs.backendHard ?? null).toBeNull();
  });

  it('interrupts a silent lead after its grace window and stops an earlier lead that wakes up later', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const first = await liveLead(projectId);
    const interruptsOn = (id: string) =>
      t3.calls.filter((c) => c.name === 't3_thread_interrupt' && c.args.threadId === id);

    t3.finish(first, null, 'completed');
    await projectsPass(t.services);
    const r = await row(projectId);
    const expired = new Date(t.services.clock().getTime() - SILENT_END_GRACE_MS - 1000).toISOString();
    await db()
      .update(projects)
      .set({
        milestones: r.milestones.map((m) => ({
          ...m,
          handoffs: { ...m.handoffs, silentEndSince: expired },
        })),
      })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);

    expect(interruptsOn(first).at(-1)?.args).toMatchObject({ threadId: first, stop: true });
    expect(await leads(projectId)).toHaveLength(2);
    const second = await liveLead(projectId);
    expect(second).not.toBe(first);

    // If the replaced lead wakes up after the replacement started, the next pass interrupts it again.
    const beforeWake = interruptsOn(first).length;
    t3.runAgain(first);
    await projectsPass(t.services);
    expect(interruptsOn(first).length).toBeGreaterThan(beforeWake);
    expect(t3.threads.get(first)?.status).toBe('interrupted');
    expect(interruptsOn(second)).toHaveLength(0);
  });

  it('restarts a failed lead with no reply at once and waits when an ended lead is still working', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const first = await liveLead(projectId);
    t3.finish(first, null, 'failed');
    // Explicit failure with no reply restarts immediately without waiting for the grace window.
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(2);
    const second = await liveLead(projectId);

    // End the second lead as a replaced attempt while its thread is still running: no third lead starts until it stops.
    await db()
      .update(projectLaunches)
      .set({ state: 'ended', endedAt: t.services.clock() })
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.threadId, second)));
    const cur = await row(projectId);
    await db()
      .update(projects)
      .set({
        milestones: cur.milestones.map((m) => ({
          ...m,
          handoffs: { ...m.handoffs, attempt: Number(m.handoffs.attempt ?? 1) + 1 },
        })),
      })
      .where(eq(projects.id, projectId));
    t3.runAgain(second);
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(2);
    expect(t3.threads.get(second)?.status).toBe('interrupted');
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(3);
  });

  it('counts a launch T3 Code refuses as a hard try, and sends the next under a new id', async () => {
    const { projectId } = await approvedProject();
    // A first step starts from the default branch GitHub names, fresh from the remote, never `origin/HEAD`.
    t3.knobs.missingBases = ['main'];
    try {
      await projectsPass(t.services);
      expect((await row(projectId)).milestones[0]).toMatchObject({
        state: 'running',
        fails: {},
        handoffs: { backendHard: 1, fixWhy: 'refused' },
      });
      // What T3 Code said is kept for the agent that tells the person.
      expect((await row(projectId)).milestones[0]?.handoffs.fixDetail).toContain('main');
    } finally {
      t3.knobs.missingBases = [];
    }
    await projectsPass(t.services);
    const all = await leads(projectId);
    expect(all.map((l) => l.state).sort()).toEqual(['refused', 'started']);
    expect(new Set(all.map((l) => l.requestId)).size).toBe(2);
    const launch = t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1);
    expect(launch?.args.workspaceStrategy).toMatchObject({ baseRef: 'main', startFromOrigin: true });
  });

  it('stops at once when T3 Code refuses the builder twice for the same reason', async () => {
    const { projectId } = await approvedProject();
    t3.knobs.missingBases = ['main'];
    try {
      await projectsPass(t.services);
      await projectsPass(t.services);
    } finally {
      t3.knobs.missingBases = [];
    }
    const project = await row(projectId);
    expect(project).toMatchObject({ state: 'paused', pausedWhy: 'refused' });
    expect(project.milestones[0]).toMatchObject({ state: 'failed', handoffs: { backendHard: 2 } });
    expect((await leads(projectId)).map((l) => l.state)).toEqual(['refused', 'refused']);
  });
});

describe('sign-in', () => {
  it('pauses the project and tells the person when T3 Code’s sign-in ended', async () => {
    const { projectId, stepIds } = await approvedProject();
    await firstAtWork(projectId);
    const [project] = await db().select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new Error('no project');
    const started = await launchProjectThread(t.services, project, {
      milestoneId: stepIds[0] as string,
      stage: 'backend',
      attempt: 1,
      kind: 'review',
      call: { projectId: 'mcp:project-1', title: 'review', message: 'Review' },
    });
    expect(started.status).toBe('started');
    const token = t3.calls.at(-1)?.token as string;
    t3.end(token);
    const since = t.services.clock();
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'signin' });
    expect((await notices(since)).length).toBe(1);
  });
});
