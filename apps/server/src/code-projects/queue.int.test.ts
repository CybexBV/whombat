/** Needs Postgres for the shared write lock, durable consent, plan updates and the signatures on competing starts. */
import { type CodeProjectManagement, newId, type ProjectQueue } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, expect, it, vi } from 'vitest';
import { sendMessage } from '../commands/messages';
import { startPlanStep, updatePlanStep } from '../commands/plans';
import { burrows, catalogConnections, codeProjects, events, plans } from '../db/schema/index';
import { draftRoadmap, writeBrief } from '../projects/commands';
import { createProject } from '../projects/create';
import { roadmapFingerprints } from '../projects/queued';
import { openWorkOnT3 } from '../projects/reads';
import { loadProject } from '../projects/record';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { boardOf, manageProject, visibleIdeas } from './board';
import { openProjectChat } from './chat';
import { emptyManagement } from './management';
import { projectQueuesPass, queueApproval } from './queue';
import { codeProjectRow } from './store';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const pass = () => projectQueuesPass(t.services, new Set([t.burrowId]));
const connectionId = newId('connection');
const read = (projectId: string) => loadProject(db(), t.burrowId, projectId);
type Item = CodeProjectManagement['items'][number];

function ok<R>(res: { status: string; result?: R }): R {
  if (res.status !== 'ok' || res.result === undefined) throw new Error(res.status);
  return res.result;
}

beforeAll(async () => {
  await db().update(burrows).set({ software: true }).where(eq(burrows.id, t.burrowId));
  await db()
    .insert(catalogConnections)
    .values({
      id: connectionId,
      catalogId: 't3code',
      burrowId: t.burrowId,
      label: 'T3 Code',
      handle: 'queue',
      transport: 'mcp' as never,
      signIn: 'token' as never,
      baseUrl: 'http://127.0.0.1:1',
    });
});

async function board() {
  const codeProjectId = newId('codeProject');
  const place = { connectionId, t3ProjectId: codeProjectId, repo: 'example/notes' };
  const now = t.services.clock();
  await db()
    .insert(codeProjects)
    .values({
      ...place,
      id: codeProjectId,
      name: 'Notes',
      burrowId: t.burrowId,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
  const { conversationId } = ok(await t.commit(IDS.mara, openProjectChat, { codeProjectId }));
  async function draft(title: string, chat = conversationId) {
    const { id } = ok(await t.commit(IDS.mara, sendMessage, { conversationId: chat, text: title }));
    const { projectId } = ok(
      await t.commit(IDS.dusty, createProject, {
        title,
        conversationId: chat,
        threadRootId: id,
        connectionId,
      }),
    );
    ok(
      await t.commit(IDS.dusty, writeBrief, {
        projectId,
        place,
        brief: { goal: title, success: 'A new note' },
      }),
    );
    const { planId } = ok(
      await t.commit(IDS.dusty, draftRoadmap, {
        projectId,
        milestones: [{ title, stages: ['backend'], doneCheck: 'A new note' }],
      }),
    );
    const project = await read(projectId);
    if (!project?.ask) throw new Error('missing offer');
    return { projectId, planId, stepId: project.ask.stepId, at: project.updatedAt.toISOString() };
  }
  async function approve(idea: Awaited<ReturnType<typeof draft>>, personId: string = IDS.mara) {
    const { projectId, planId, stepId, at } = idea;
    const { result } = await t.services.pipeline.transact(t.burrowId, ({ tx }) =>
      queueApproval(tx, t.burrowId, conversationId, personId, projectId, planId, stepId, at),
    );
    return { projectId, lane: 'next' as const, approval: result };
  }
  const save = (items: Item[], options: Partial<ProjectQueue> = {}) =>
    db()
      .update(codeProjects)
      .set({
        management: {
          ...emptyManagement(),
          revision: 1,
          items,
          queue: { enabled: true, limit: 1, startHour: 0, endHour: 0, stopOnDecision: true, ...options },
        },
      })
      .where(eq(codeProjects.id, codeProjectId));
  return { codeProjectId, conversationId, draft, approve, save };
}

it('keeps work on identically named T3 projects on separate connections apart', async () => {
  const b = await board();
  const idea = await b.draft('Local changes');
  const work = (id: string) =>
    openWorkOnT3(db(), t.burrowId, { connectionId: id, t3ProjectId: b.codeProjectId });
  expect(await work(connectionId)).toMatchObject([{ id: idea.projectId }]);
  expect(await work(newId('connection'))).toEqual([]);
});

it('carries a specific approval from the board to the watcher and drops the running idea', async () => {
  const b = await board();
  const { projectId, planId, stepId, at } = await b.draft('Send a weekly note');
  const current = async () => {
    const row = await codeProjectRow(db(), t.burrowId, b.codeProjectId);
    if (!row) throw new Error('Missing code project');
    const ideas = await visibleIdeas(db(), row);
    return boardOf(db(), row, ideas, t.services.clock());
  };
  const initial = await current();
  expect(initial.items).toEqual([{ projectId, lane: 'next', queued: false, dependencies: [] }]);
  expect(initial.dependencyOptions).toEqual([{ projectId, title: 'Send a weekly note' }]);
  ok(
    await t.commit(IDS.mara, manageProject, {
      codeProjectId: b.codeProjectId,
      body: {
        action: 'enqueue',
        revision: initial.revision,
        projectId,
        planId,
        stepId,
        expectedAt: at,
      },
    }),
  );
  await pass();
  const waiting = await current();
  expect(waiting.items).toEqual([{ projectId, lane: 'next', queued: true, dependencies: [] }]);
  expect((await read(projectId))?.state).toBe('roadmap');
  ok(
    await t.commit(IDS.mara, manageProject, {
      codeProjectId: b.codeProjectId,
      body: {
        action: 'queue',
        revision: waiting.revision,
        queue: { ...waiting.queue, enabled: true },
      },
    }),
  );
  await pass();
  expect((await read(projectId))?.state).toBe('running');
  expect((await current()).items).toEqual([]);
});

it('starts only approved Next items in order, even when two watchers race, and spends the yes once', async () => {
  const b = await board();
  const first = await b.approve(await b.draft('First'));
  const second = await b.approve(await b.draft('Second'));
  const later = await b.approve(await b.draft('Later'));
  const unapproved = await b.draft('Discussion');
  await b.save([
    { ...later, lane: 'later' },
    { projectId: unapproved.projectId, lane: 'next', approval: null },
    second,
    first,
  ]);
  await Promise.all([pass(), pass()]);
  expect(await read(second.projectId)).toMatchObject({
    state: 'running',
    approval: { by: IDS.mara },
    ask: null,
  });
  for (const item of [first, later, unapproved]) expect((await read(item.projectId))?.state).toBe('roadmap');
  const [plan] = await db().select().from(plans).where(eq(plans.id, second.approval.planId));
  expect(plan?.steps[0]?.state).toBe('queued');
  const signed = await db()
    .select()
    .from(events)
    .where(and(eq(events.type, 'code_project.management_changed'), eq(events.actorId, IDS.dusty)));
  expect(signed.filter((e) => e.payload.projectId === second.projectId)).toHaveLength(1);
  const management = (await codeProjectRow(db(), t.burrowId, b.codeProjectId))?.management;
  expect(management).toMatchObject({ revision: 2 });
  expect(management?.items.find((i) => i.projectId === second.projectId)?.approval).toBeNull();
  const { planId, stepId } = second.approval;
  ok(await t.commit(IDS.mara, updatePlanStep, { planId, stepId, state: 'cancelled' }));
  await pass();
  expect((await read(second.projectId))?.state).toBe('roadmap');
  expect((await read(first.projectId))?.state).toBe('running');
});

it('uses the owner’s latest edit after the watcher saw the queue, filling both free slots', async () => {
  const b = await board();
  const revoked = await b.approve(await b.draft('Remove me'));
  const first = await b.approve(await b.draft('First remaining'));
  const second = await b.approve(await b.draft('Second remaining'));
  await b.save([revoked, first, second]);
  const commit = t.services.pipeline.commit.bind(t.services.pipeline);
  const race = vi.spyOn(t.services.pipeline, 'commit').mockImplementation(async (command, input, options) => {
    if (
      typeof input === 'object' &&
      input &&
      'codeProjectId' in input &&
      input.codeProjectId === b.codeProjectId
    )
      await b.save([{ ...revoked, approval: null }, first, second], { limit: 2 });
    return commit(command, input, options);
  });
  try {
    await pass();
  } finally {
    race.mockRestore();
  }
  expect((await read(revoked.projectId))?.state).toBe('roadmap');
  for (const item of [first, second]) expect((await read(item.projectId))?.state).toBe('running');
  const current = (await codeProjectRow(db(), t.burrowId, b.codeProjectId))?.management;
  expect(current?.items.every((item) => !item.approval)).toBe(true);
});

it('refuses stale, foreign and mismatched offers, and rechecks the exact draft when it starts', async () => {
  const b = await board();
  const idea = await b.draft('Invoices');
  const foreign = await b.draft('From Chat', IDS.dmDusty);
  for (const bad of [
    foreign,
    { ...idea, at: new Date(0).toISOString() },
    { ...idea, stepId: foreign.stepId },
    { ...idea, projectId: foreign.projectId },
  ])
    await expect(b.approve(bad)).rejects.toMatchObject({ code: 'conflict' });
  await expect(b.approve(idea, IDS.dusty)).rejects.toMatchObject({ code: 'conflict' });
  const item = await b.approve(idea);
  await b.save([item]);
  const shown = async () =>
    (await roadmapFingerprints(db(), t.burrowId, [idea.projectId])).get(idea.projectId);
  expect(await shown()).toBe(item.approval.fingerprint);
  ok(
    await t.commit(
      IDS.dusty,
      draftRoadmap,
      {
        projectId: idea.projectId,
        milestones: [{ title: 'Invoices', stages: ['backend'], doneCheck: 'Different work' }],
      },
      { now: new Date(idea.at) },
    ),
  );
  expect(await shown()).not.toBe(item.approval.fingerprint);
  await pass();
  expect(await read(idea.projectId)).toMatchObject({
    state: 'roadmap',
    ask: { stepId: idea.stepId },
    approval: null,
  });
});

it('honours Cancel before a queued start and never treats a later manual withdrawal as permission', async () => {
  const b = await board();
  const cancelled = await b.draft('Cancel before starting');
  const manual = await b.draft('Started by hand');
  await b.save([await b.approve(cancelled), await b.approve(manual)]);
  const cancel = (idea: typeof manual) =>
    t.commit(IDS.mara, updatePlanStep, {
      planId: idea.planId,
      stepId: idea.stepId,
      state: 'cancelled',
    });
  ok(await cancel(cancelled));
  ok(await t.commit(IDS.mara, startPlanStep, { planId: manual.planId, stepId: manual.stepId }));
  ok(await cancel(manual));
  await pass();
  for (const item of [cancelled, manual]) expect((await read(item.projectId))?.state).toBe('roadmap');
});

it('counts jobs in Chat, holds on a question and permits only one more job with a limit of two', async () => {
  const b = await board();
  const running = await b.draft('From Chat', IDS.dmDusty);
  ok(await t.commit(IDS.mara, startPlanStep, { planId: running.planId, stepId: running.stepId }));
  const next = await b.approve(await b.draft('First in line'));
  const last = await b.approve(await b.draft('Last in line'));
  await b.save([next, last]);
  await pass();
  expect((await read(next.projectId))?.state).toBe('roadmap');
  ok(
    await t.commit(IDS.dusty, sendMessage, {
      conversationId: b.conversationId,
      text: 'Which colour?',
      suggestions: ['Red', 'Blue'],
    }),
  );
  await b.save([next, last], { limit: 2 });
  await pass();
  expect((await read(next.projectId))?.state).toBe('roadmap');
  await b.save([next, last], { limit: 2, stopOnDecision: false });
  await pass();
  expect((await read(next.projectId))?.state).toBe('running');
  expect((await read(last.projectId))?.state).toBe('roadmap');
});

it('ignores a hidden project, read-only connection, disabled queue or switched-off box', async () => {
  const b = await board();
  const item = await b.approve(await b.draft('Guarded'));
  await b.save([item], { expiresAt: new Date(0).toISOString() });
  await pass();
  expect((await read(item.projectId))?.state).toBe('roadmap');
  await b.save([item], { enabled: false });
  await pass();
  await b.save([item]);
  await db()
    .update(codeProjects)
    .set({ hiddenAt: t.services.clock() })
    .where(eq(codeProjects.id, b.codeProjectId));
  await pass();
  await db().update(codeProjects).set({ hiddenAt: null }).where(eq(codeProjects.id, b.codeProjectId));
  await db()
    .update(catalogConnections)
    .set({ access: 'read' })
    .where(eq(catalogConnections.id, connectionId));
  await pass();
  await db()
    .update(catalogConnections)
    .set({ access: 'manage' })
    .where(eq(catalogConnections.id, connectionId));
  await db().update(burrows).set({ software: false }).where(eq(burrows.id, t.burrowId));
  await pass();
  await db().update(burrows).set({ software: true }).where(eq(burrows.id, t.burrowId));
  expect((await read(item.projectId))?.state).toBe('roadmap');
  await pass();
  expect((await read(item.projectId))?.state).toBe('running');
});
