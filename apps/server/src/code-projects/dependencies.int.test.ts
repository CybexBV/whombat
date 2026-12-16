/** Needs Postgres for locked dependency edits, cross-chat isolation, truncated reads, manual Go ahead and queue skipping. */
import { type CodeProjectManagement, newId, type ProjectQueue } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
import { sendMessage } from '../commands/messages';
import { startPlanStep } from '../commands/plans';
import { defineCommand } from '../commit/types';
import { burrows, catalogConnections, codeProjects, events, principals, projects } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { startQueuedRoadmap } from '../projects/approvals';
import { draftRoadmap, writeBrief } from '../projects/commands';
import { createProject } from '../projects/create';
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
type Approval = NonNullable<Item['approval']>;

function ok<R>(res: { status: string; result?: R }): R {
  if (res.status !== 'ok' || res.result === undefined) throw new Error(res.status);
  return res.result;
}

const tryStartQueued = defineCommand({
  name: 'test.try_start_queued',
  schema: z.object({
    codeProjectId: z.string(),
    conversationId: z.string(),
    repo: z.string(),
    projectId: z.string(),
    planId: z.string(),
    stepId: z.string(),
    fingerprint: z.string(),
    personId: z.string(),
  }),
  async apply(_tx, ctx, input) {
    const scope = {
      burrowId: ctx.burrow.id,
      conversationId: input.conversationId,
      agentId: ctx.actor.id,
      personId: input.personId,
      connectionId,
      t3ProjectId: input.codeProjectId,
      repo: input.repo,
    };
    const approval: Approval = {
      planId: input.planId,
      stepId: input.stepId,
      fingerprint: input.fingerprint,
      personId: input.personId,
    };
    const queue: ProjectQueue = {
      enabled: true,
      limit: 1,
      startHour: 0,
      endHour: 0,
      stopOnDecision: false,
    };
    return startQueuedRoadmap(ctx, scope, input.projectId, approval, queue);
  },
});

beforeAll(async () => {
  await db().update(burrows).set({ software: true }).where(eq(burrows.id, t.burrowId));
  await db()
    .insert(catalogConnections)
    .values({
      id: connectionId,
      catalogId: 't3code',
      burrowId: t.burrowId,
      label: 'T3 Code',
      handle: 'deps',
      transport: 'mcp' as never,
      signIn: 'token' as never,
      baseUrl: 'http://127.0.0.1:1',
    });
});

async function makeBoard(name = 'Notes', openChat = true) {
  const codeProjectId = newId('codeProject');
  const place = { connectionId, t3ProjectId: codeProjectId, repo: 'example/notes' };
  const now = t.services.clock();
  await db()
    .insert(codeProjects)
    .values({
      ...place,
      id: codeProjectId,
      name,
      burrowId: t.burrowId,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
  const conversationId = openChat
    ? ok(await t.commit(IDS.mara, openProjectChat, { codeProjectId })).conversationId
    : '';

  async function idea(title: string, chat = conversationId) {
    const { id } = ok(await t.commit(IDS.mara, sendMessage, { conversationId: chat, text: title }));
    const { projectId } = ok(
      await t.commit(IDS.dusty, createProject, {
        title,
        conversationId: chat,
        threadRootId: id,
        connectionId,
      }),
    );
    return { projectId, rootId: id };
  }

  async function draft(title: string, chat = conversationId) {
    const { projectId } = await idea(title, chat);
    ok(
      await t.commit(IDS.dusty, writeBrief, {
        projectId,
        place,
        brief: { goal: title, success: 'Done' },
      }),
    );
    const { planId } = ok(
      await t.commit(IDS.dusty, draftRoadmap, {
        projectId,
        milestones: [{ title, stages: ['backend'], doneCheck: 'Done' }],
      }),
    );
    const project = await read(projectId);
    if (!project?.ask) throw new Error('missing offer');
    return { projectId, planId, stepId: project.ask.stepId, at: project.updatedAt.toISOString() };
  }

  async function current() {
    const row = await codeProjectRow(db(), t.burrowId, codeProjectId);
    if (!row) throw new Error('Missing code project');
    const ideas = await visibleIdeas(db(), row);
    return boardOf(db(), row, ideas, t.services.clock());
  }

  async function setDeps(projectId: string, dependsOn: string[]) {
    const board = await current();
    return t.commit(IDS.mara, manageProject, {
      codeProjectId,
      body: { revision: board.revision, action: 'dependencies', projectId, dependsOn },
    });
  }

  async function enqueue(d: Awaited<ReturnType<typeof draft>>) {
    const board = await current();
    return t.commit(IDS.mara, manageProject, {
      codeProjectId,
      body: {
        revision: board.revision,
        action: 'enqueue',
        projectId: d.projectId,
        planId: d.planId,
        stepId: d.stepId,
        expectedAt: d.at,
      },
    });
  }

  async function enableQueue(options: Partial<ProjectQueue> = {}) {
    const board = await current();
    return t.commit(IDS.mara, manageProject, {
      codeProjectId,
      body: {
        revision: board.revision,
        action: 'queue',
        queue: { ...board.queue, enabled: true, ...options },
      },
    });
  }

  const setState = (
    projectId: string,
    state: 'interview' | 'roadmap' | 'running' | 'paused' | 'finished' | 'withdrawn',
  ) =>
    db()
      .update(projects)
      .set({
        state,
        endedAt: state === 'finished' || state === 'withdrawn' ? t.services.clock() : null,
      })
      .where(eq(projects.id, projectId));

  const saveItems = (items: Item[], options: Partial<ProjectQueue> = {}) =>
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

  return {
    codeProjectId,
    conversationId,
    place,
    idea,
    draft,
    current,
    setDeps,
    enqueue,
    enableQueue,
    setState,
    saveItems,
  };
}

it('always returns dependencyOptions and goal, including without a project chat, without cross-chat or cross-owner leaks', async () => {
  const noChat = await makeBoard('NoChat', false);
  const noChatBoard = await noChat.current();
  expect(noChatBoard.dependencyOptions).toEqual([]);
  expect(noChatBoard.goal).toBeNull();

  const b = await makeBoard('Primary');
  const other = await makeBoard('Other');

  const empty = await b.current();
  expect(empty.dependencyOptions).toEqual([]);
  expect(empty.goal).toBeNull();

  // Wire goal through boardOf and manageProject action 'goal'.
  const goal = {
    outcome: 'Ship dependencies',
    success: 'Zero blocked starts',
    due: '2026-12-31',
    achieved: false,
  };
  ok(
    await t.commit(IDS.mara, manageProject, {
      codeProjectId: b.codeProjectId,
      body: { revision: empty.revision, action: 'goal', goal },
    }),
  );
  expect((await b.current()).goal).toEqual(goal);

  const interviewIdea = await b.idea('Interview idea');
  const roadmapIdea = await b.draft('Roadmap idea');
  const runningWork = await b.draft('Running work');
  const pausedWork = await b.draft('Paused work');
  const finishedWork = await b.draft('Finished work');
  const withdrawnWork = await b.draft('Withdrawn work');
  const mainChatWork = await b.draft('Main chat secret', IDS.dmDusty);
  const otherProjectWork = await other.draft('Other board secret');

  await b.setState(runningWork.projectId, 'running');
  await b.setState(pausedWork.projectId, 'paused');
  await b.setState(finishedWork.projectId, 'finished');
  await b.setState(withdrawnWork.projectId, 'withdrawn');

  // Another principal's row in the same conversation must never appear or leak.
  const memberId = newId('principal');
  const now = t.services.clock();
  await db()
    .insert(principals)
    .values({
      id: memberId,
      burrowId: t.burrowId,
      kind: 'person',
      name: 'Guest',
      handle: `guest-${memberId.slice(-6)}`,
      publicKey: '00',
      fingerprint: '0000 0000',
      secretKeyEnc: 'v1:test',
      memberAccess: 'talk',
      createdAt: now,
    });
  const memberProjectId = newId('project');
  await db().insert(projects).values({
    id: memberProjectId,
    burrowId: t.burrowId,
    title: 'Guest secret',
    conversationId: b.conversationId,
    agentId: IDS.dusty,
    personId: memberId,
    state: 'running',
    createdAt: now,
    updatedAt: now,
  });

  const board = await b.current();
  const optionIds = board.dependencyOptions?.map((o) => o.projectId) ?? [];
  expect(optionIds).toContain(interviewIdea.projectId);
  expect(optionIds).toContain(roadmapIdea.projectId);
  expect(optionIds).toContain(runningWork.projectId);
  expect(optionIds).toContain(pausedWork.projectId);
  expect(optionIds).not.toContain(finishedWork.projectId);
  expect(optionIds).not.toContain(withdrawnWork.projectId);
  expect(optionIds).not.toContain(mainChatWork.projectId);
  expect(optionIds).not.toContain(otherProjectWork.projectId);
  expect(optionIds).not.toContain(memberProjectId);

  // Tampered foreign-chat / wrong-owner / unknown deps resolve as unavailable with null title (no leaks).
  await b.saveItems([
    {
      projectId: roadmapIdea.projectId,
      lane: 'next',
      approval: null,
      dependsOn: [
        runningWork.projectId,
        finishedWork.projectId,
        withdrawnWork.projectId,
        mainChatWork.projectId,
        otherProjectWork.projectId,
        memberProjectId,
        newId('project'),
      ],
    },
  ]);
  const resolved = (await b.current()).items.find((i) => i.projectId === roadmapIdea.projectId)?.dependencies;
  expect(resolved).toEqual([
    { projectId: runningWork.projectId, title: 'Running work', state: 'waiting' },
    { projectId: finishedWork.projectId, title: 'Finished work', state: 'done' },
    { projectId: withdrawnWork.projectId, title: 'Withdrawn work', state: 'unavailable' },
    { projectId: mainChatWork.projectId, title: null, state: 'unavailable' },
    { projectId: otherProjectWork.projectId, title: null, state: 'unavailable' },
    { projectId: memberProjectId, title: null, state: 'unavailable' },
    { projectId: expect.any(String), title: null, state: 'unavailable' },
  ]);
});

it('validates ownership, visibility, duplicates, self and cycles under lock, and revokes approval on change', async () => {
  const b = await makeBoard('Validation');
  const other = await makeBoard('Foreign');

  const a = await b.draft('Alpha');
  const beta = await b.draft('Beta');
  const gamma = await b.draft('Gamma');
  const delta = await b.draft('Delta');
  const active = await b.draft('Active work');
  const finished = await b.draft('Finished work');
  const withdrawn = await b.draft('Withdrawn work');
  const foreignChat = await b.draft('Chat work', IDS.dmDusty);
  const otherBoard = await other.draft('Other board work');

  await b.setState(active.projectId, 'running');
  await b.setState(finished.projectId, 'finished');
  await b.setState(withdrawn.projectId, 'withdrawn');

  // Non-owner forbidden.
  const rev0 = (await b.current()).revision;
  await expect(
    t.commit(IDS.dusty, manageProject, {
      codeProjectId: b.codeProjectId,
      body: { revision: rev0, action: 'dependencies', projectId: a.projectId, dependsOn: [beta.projectId] },
    }),
  ).rejects.toMatchObject({ code: 'forbidden' });

  // Duplicates and self rejected with bad_request.
  await expect(b.setDeps(a.projectId, [beta.projectId, beta.projectId])).rejects.toMatchObject({
    code: 'bad_request',
  });
  await expect(b.setDeps(a.projectId, [a.projectId])).rejects.toMatchObject({ code: 'bad_request' });

  // Foreign chat, other board, unknown, newly added finished/withdrawn, and non-idea targets rejected.
  for (const badDep of [
    foreignChat.projectId,
    otherBoard.projectId,
    newId('project'),
    finished.projectId,
    withdrawn.projectId,
  ]) {
    await expect(b.setDeps(a.projectId, [badDep])).rejects.toMatchObject({ code: 'conflict' });
  }
  for (const badTarget of [
    active.projectId,
    finished.projectId,
    withdrawn.projectId,
    foreignChat.projectId,
  ]) {
    await expect(b.setDeps(badTarget, [beta.projectId])).rejects.toMatchObject({ code: 'conflict' });
  }

  // Enqueue Alpha, then add a dependency -> approval is revoked.
  ok(await b.enqueue(a));
  expect((await b.current()).items.find((i) => i.projectId === a.projectId)?.queued).toBe(true);
  ok(await b.setDeps(a.projectId, [beta.projectId, active.projectId]));
  expect((await b.current()).items.find((i) => i.projectId === a.projectId)).toMatchObject({
    queued: false,
    dependencies: [
      { projectId: beta.projectId, title: 'Beta', state: 'waiting' },
      { projectId: active.projectId, title: 'Active work', state: 'waiting' },
    ],
  });

  // Re-enqueue Alpha while blocked, then no-op save keeps approval; removing a dep revokes approval.
  ok(await b.enqueue(a));
  expect((await b.current()).items.find((i) => i.projectId === a.projectId)?.queued).toBe(true);
  ok(await b.setDeps(a.projectId, [beta.projectId, active.projectId]));
  expect((await b.current()).items.find((i) => i.projectId === a.projectId)?.queued).toBe(true);

  // If active finishes, keeping already-present finished dep while removing beta succeeds and revokes approval.
  await b.setState(active.projectId, 'finished');
  ok(await b.setDeps(a.projectId, [active.projectId]));
  expect((await b.current()).items.find((i) => i.projectId === a.projectId)).toMatchObject({
    queued: false,
    dependencies: [{ projectId: active.projectId, title: 'Active work', state: 'done' }],
  });

  // Direct and transitive cycles rejected; diamond graph allowed.
  ok(await b.setDeps(a.projectId, [beta.projectId]));
  await expect(b.setDeps(beta.projectId, [a.projectId])).rejects.toMatchObject({ code: 'conflict' });
  ok(await b.setDeps(beta.projectId, [gamma.projectId]));
  await expect(b.setDeps(gamma.projectId, [a.projectId])).rejects.toMatchObject({ code: 'conflict' });

  // Diamond: Alpha -> [Beta, Delta], Beta -> [Gamma], Delta -> [Gamma].
  ok(await b.setDeps(delta.projectId, [gamma.projectId]));
  ok(await b.setDeps(a.projectId, [beta.projectId, delta.projectId]));

  // Clearing dependsOn omits the property cleanly and emits audit event without text leaks.
  ok(await b.setDeps(a.projectId, []));
  const stored = (await codeProjectRow(db(), t.burrowId, b.codeProjectId))?.management?.items.find(
    (i) => i.projectId === a.projectId,
  );
  expect(stored?.dependsOn).toBeUndefined();
  const audit = await db()
    .select()
    .from(events)
    .where(and(eq(events.type, 'code_project.management_changed'), eq(events.actorId, IDS.mara)));
  expect(audit.some((e) => e.payload.action === 'dependencies' && e.payload.projectId === a.projectId)).toBe(
    true,
  );
});

it('blocks manual Go ahead and queue starts until all prerequisites finish, skipping blocked items in the queue', async () => {
  const b = await makeBoard('Blocking');
  const other = await makeBoard('OtherBlocking');

  const prereq = await b.draft('Prerequisite');
  const secondPrereq = await b.draft('Second prerequisite');
  const dependent = await b.draft('Dependent');
  const eligibleFirst = await b.draft('Eligible first');
  const eligibleSecond = await b.draft('Eligible second');
  const otherFinished = await other.draft('Finished elsewhere');
  await other.setState(otherFinished.projectId, 'finished');

  ok(await b.setDeps(dependent.projectId, [prereq.projectId, secondPrereq.projectId]));
  // Blocked item can still be queued ahead of eligible items.
  ok(await b.enqueue(dependent));
  ok(await b.enqueue(eligibleFirst));
  ok(await b.enqueue(eligibleSecond));
  ok(await b.enableQueue({ limit: 2 }));

  // Manual Go ahead (plan.start_step, used by both board Go and chat plan card) is blocked for every non-finished state.
  for (const state of ['roadmap', 'running', 'paused', 'withdrawn'] as const) {
    await b.setState(prereq.projectId, state);
    await expect(
      t.commit(IDS.mara, startPlanStep, { planId: dependent.planId, stepId: dependent.stepId }),
    ).rejects.toMatchObject({
      code: 'conflict',
      message: tServer('en', 'codeProjects.dependencies.blocked'),
    });
  }
  expect((await read(dependent.projectId))?.state).toBe('roadmap');

  // Queue with limit 2 skips blocked Dependent (keeping its approval) and fills both slots with eligible items.
  await b.setState(prereq.projectId, 'roadmap');
  await pass();
  expect((await read(dependent.projectId))?.state).toBe('roadmap');
  expect((await read(eligibleFirst.projectId))?.state).toBe('running');
  expect((await read(eligibleSecond.projectId))?.state).toBe('running');
  const afterSkip = (await codeProjectRow(db(), t.burrowId, b.codeProjectId))?.management?.items.find(
    (i) => i.projectId === dependent.projectId,
  );
  const approval = afterSkip?.approval;
  if (!approval) throw new Error('Expected dependent queue approval to stay intact');

  // Direct startQueuedRoadmap also refuses under lock while blocked.
  const directBlocked = ok(
    await t.commit(IDS.dusty, tryStartQueued, {
      codeProjectId: b.codeProjectId,
      conversationId: b.conversationId,
      repo: b.place.repo,
      projectId: dependent.projectId,
      planId: approval.planId,
      stepId: approval.stepId,
      fingerprint: approval.fingerprint,
      personId: approval.personId,
    }),
  );
  expect(directBlocked).toBe(false);

  // Free both slots; finishing only one of two prerequisites still keeps Dependent blocked.
  await b.setState(eligibleFirst.projectId, 'finished');
  await b.setState(eligibleSecond.projectId, 'finished');
  await b.setState(prereq.projectId, 'finished');
  await pass();
  expect((await read(dependent.projectId))?.state).toBe('roadmap');
  await expect(
    t.commit(IDS.mara, startPlanStep, { planId: dependent.planId, stepId: dependent.stepId }),
  ).rejects.toMatchObject({ code: 'conflict', message: tServer('en', 'codeProjects.dependencies.blocked') });

  // Finishing the second prerequisite releases Dependent so the queue starts it automatically.
  await b.setState(secondPrereq.projectId, 'finished');
  await pass();
  expect((await read(dependent.projectId))?.state).toBe('running');

  // Withdrawn prerequisite blocks the queue until cleared; clearing it revokes approval so it won't auto-start.
  await b.setState(dependent.projectId, 'finished');
  const cancelledPrereq = await b.draft('Cancelled prerequisite');
  const blockedByCancelled = await b.draft('Blocked by cancelled');
  ok(await b.setDeps(blockedByCancelled.projectId, [cancelledPrereq.projectId]));
  ok(await b.enqueue(blockedByCancelled));
  await b.setState(cancelledPrereq.projectId, 'withdrawn');
  await pass();
  expect((await read(blockedByCancelled.projectId))?.state).toBe('roadmap');
  ok(await b.setDeps(blockedByCancelled.projectId, []));
  await pass();
  expect((await read(blockedByCancelled.projectId))?.state).toBe('roadmap');

  // A cross-chat finished prerequisite never satisfies a dependency (manual or queued).
  const blockedByCrossChat = await b.draft('Cross chat blocked');
  const crossApproval = (
    await t.services.pipeline.transact(t.burrowId, ({ tx }) =>
      queueApproval(
        tx,
        t.burrowId,
        b.conversationId,
        IDS.mara,
        blockedByCrossChat.projectId,
        blockedByCrossChat.planId,
        blockedByCrossChat.stepId,
        blockedByCrossChat.at,
      ),
    )
  ).result;
  await b.saveItems([
    {
      projectId: blockedByCrossChat.projectId,
      lane: 'next',
      approval: crossApproval,
      dependsOn: [otherFinished.projectId],
    },
  ]);
  await pass();
  expect((await read(blockedByCrossChat.projectId))?.state).toBe('roadmap');
  await expect(
    t.commit(IDS.mara, startPlanStep, {
      planId: blockedByCrossChat.planId,
      stepId: blockedByCrossChat.stepId,
    }),
  ).rejects.toMatchObject({ code: 'conflict', message: tServer('en', 'codeProjects.dependencies.blocked') });
});

it('never prunes live dependencies or misses cycles across truncated reads or paused items', async () => {
  const b = await makeBoard('Truncated');
  const oldest = await b.draft('Oldest idea');
  const pausedDependent = await b.draft('Paused dependent');
  const prereq = await b.draft('Prerequisite idea');
  ok(await b.setDeps(oldest.projectId, [prereq.projectId]));
  ok(await b.setDeps(pausedDependent.projectId, [prereq.projectId]));
  await b.setState(pausedDependent.projectId, 'paused');

  // Push oldest past the 40-item visibleIdeas page with 41 newer ideas.
  const baseMs = t.services.clock().getTime();
  await db()
    .update(projects)
    .set({ updatedAt: new Date(baseMs - 100_000) })
    .where(eq(projects.id, oldest.projectId));
  const extraRows = Array.from({ length: 41 }, (_, i) => {
    const id = newId('project');
    const ts = new Date(baseMs + (i + 1) * 1000);
    return {
      id,
      burrowId: t.burrowId,
      title: `Newer idea ${i + 1}`,
      conversationId: b.conversationId,
      agentId: IDS.dusty,
      personId: IDS.mara,
      state: 'interview' as const,
      createdAt: ts,
      updatedAt: ts,
    };
  });
  await db().insert(projects).values(extraRows);
  const newest = extraRows[extraRows.length - 1];
  if (!newest) throw new Error('Expected inserted rows');

  // Confirm oldest was truncated from the 40-item visibleIdeas read.
  const rowBefore = await codeProjectRow(db(), t.burrowId, b.codeProjectId);
  if (!rowBefore) throw new Error('Missing code project');
  const visible = await visibleIdeas(db(), rowBefore);
  expect(visible).toHaveLength(40);
  expect(visible.some((i) => i.projectId === oldest.projectId)).toBe(false);

  // Moving a visible idea must NOT prune off-page oldest or pausedDependent!
  const beforeMove = await b.current();
  ok(
    await t.commit(IDS.mara, manageProject, {
      codeProjectId: b.codeProjectId,
      body: { revision: beforeMove.revision, action: 'move', projectId: newest.id, lane: 'aside', index: 0 },
    }),
  );
  const storedItems = (await codeProjectRow(db(), t.burrowId, b.codeProjectId))?.management?.items ?? [];
  expect(storedItems.find((i) => i.projectId === oldest.projectId)?.dependsOn).toEqual([prereq.projectId]);
  expect(storedItems.find((i) => i.projectId === pausedDependent.projectId)?.dependsOn).toEqual([
    prereq.projectId,
  ]);

  // Setting prereq -> oldest or prereq -> pausedDependent MUST still detect the cycles!
  await expect(b.setDeps(prereq.projectId, [oldest.projectId])).rejects.toMatchObject({ code: 'conflict' });
  await expect(b.setDeps(prereq.projectId, [pausedDependent.projectId])).rejects.toMatchObject({
    code: 'conflict',
  });

  // Manual Go ahead on off-page oldest and pausedDependent stays blocked until prereq finishes!
  await expect(
    t.commit(IDS.mara, startPlanStep, { planId: oldest.planId, stepId: oldest.stepId }),
  ).rejects.toMatchObject({ code: 'conflict', message: tServer('en', 'codeProjects.dependencies.blocked') });
  await expect(
    t.commit(IDS.mara, startPlanStep, { planId: pausedDependent.planId, stepId: pausedDependent.stepId }),
  ).rejects.toMatchObject({ code: 'conflict', message: tServer('en', 'codeProjects.dependencies.blocked') });

  await b.setState(prereq.projectId, 'finished');
  ok(await t.commit(IDS.mara, startPlanStep, { planId: oldest.planId, stepId: oldest.stepId }));
  expect((await read(oldest.projectId))?.state).toBe('running');
});

it('caps dependencyOptions at 100 across visible ideas and active roadmaps', async () => {
  const b = await makeBoard('ManyOptions');
  const firstIdea = await b.draft('First idea');
  const now = t.services.clock();
  const activeRows = Array.from({ length: 105 }, (_, i) => {
    const ts = new Date(now.getTime() + (i + 1) * 1000);
    return {
      id: newId('project'),
      burrowId: t.burrowId,
      title: `Active roadmap ${i + 1}`,
      conversationId: b.conversationId,
      agentId: IDS.dusty,
      personId: IDS.mara,
      state: 'running' as const,
      createdAt: ts,
      updatedAt: ts,
    };
  });
  await db().insert(projects).values(activeRows);

  const board = await b.current();
  expect(board.dependencyOptions).toHaveLength(100);
  expect(board.dependencyOptions?.[0]?.projectId).toBe(firstIdea.projectId);
});
