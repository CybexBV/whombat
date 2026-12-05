/**
 * The world of the tests of a tracker fix made in T3 Code (`../review-binding.int.test.ts`, `../review-again.int.test.ts`,
 * `../fix-turns.int.test.ts`): a real database, a FakeTracker and a stand-in T3 Code behind home-network addresses, the
 * in-memory FakeGitHub and FAKE AGENTS, and one published “Assess new reports” automation that answers the customer,
 * fixes bugs in T3 Code on its own and merges once checks pass. Split over several files so they run side by side;
 * each file calls `useReviewWorld()` once at its top and gets a database of its own.
 */
import {
  type AutomationRecipeInput,
  type AutomationRun,
  CreateConnectionBody,
  type ReportAssessmentInput,
  recipeInstructions,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import type { BurrowAccess } from '../../auth/request';
import { FIX_TRIES_MAX } from '../../automations/again';
import { controlAutomationRun, createAutomation } from '../../automations/commands';
import { loadRunRow } from '../../automations/store';
import { settleUntilQuiet } from '../../automations/testing/settle';
import { loadBurrowRow } from '../../commit/pipeline';
import { createConnection, viewerFor } from '../../connections/connect';
import { startT3Code, type T3CodeStub } from '../../connections/testing/t3code-stub';
import {
  automations,
  dispatches,
  notifications,
  pullRequests,
  t3Watches,
  vaultNetworks,
} from '../../db/schema/index';
import type { FakeGitHub } from '../../github/fake';
import { callTool } from '../../mcp/server';
import { loadPrincipalRow } from '../../read/principals';
import { IDS, useAutomationWorld } from '../../test/automations';
import { insertConnection } from '../../test/connections';
import { accountOf } from '../../test/tokens';
import { FakeTracker } from '../../test/tracker';
import { useFakeTrackerDriver } from '../../test/tracker-driver';
import { useVaultNetForTests } from '../../vault/net';

export { IDS };

const TRACKER_HOST = 'dev.tracker.review.test';
const T3_HOST = 't3.review.test';
const TRACKER_ADDRESS = '192.168.96.10';
const T3_ADDRESS = '192.168.96.11';
export const REPO = 'whombat/billing';
/** The fix thread's model and its reviewer's: another provider's, as the fix prompt asks. */
export const FIXER = 'claude-opus-5-5';
export const REVIEWER = 'gpt-6.1-sol';

export const step = (run: AutomationRun, id: string) => {
  const s = run.steps.find((x) => x.stepId === id);
  if (!s) throw new Error(`no step ${id}`);
  return s;
};

export const bug = (over: Partial<ReportAssessmentInput> = {}): ReportAssessmentInput => ({
  kind: 'bug',
  importance: 'high',
  confidence: 'high',
  size: 'small',
  summary: 'Saving a blueprint fails.',
  fixPlan: 'Handle the 500 in the save route.',
  recommends: 'change',
  reply: 'Thanks for telling us. Saving fails because of a problem on our side, and we are looking into it.',
  replyAsks: false,
  language: 'en',
  ...over,
});

export const short = (sha: string) => sha.slice(0, 7);

export function useReviewWorld() {
  const w = useAutomationWorld();
  settleUntilQuiet(w);
  const tracker = new FakeTracker();
  let stub: T3CodeStub | undefined;
  const ids = { externalId: '', t3Id: '', automationId: '', automationPrincipal: '' };
  const t3 = (): T3CodeStub => {
    if (!stub) throw new Error('T3 Code not started');
    return stub;
  };

  const fake = (): FakeGitHub => {
    const f = w.services.github.fake;
    if (!f) throw new Error('no FakeGitHub');
    return f;
  };

  /** “Assess new reports” answering the customer, fixing bugs in T3 Code on its own and merging once checks pass. */
  async function recipe(): Promise<string> {
    const when = { kind: 'tracker' as const, connectionId: ids.externalId, itemKinds: ['bug' as const] };
    const input: AutomationRecipeInput = {
      when,
      job: 'assess',
      instructions: recipeInstructions('assess', when),
      conversationId: IDS.billing,
      replyToCustomer: true,
      repo: REPO,
      t3: 't3',
      fix: { mode: 'auto', minImportance: 'low', maxPerDay: 20, merge: 'checks' },
    };
    const { automationId: id } = await w.ok(IDS.mara, createAutomation, {
      name: 'Fix Acme Desk reports in T3 Code',
      source: { kind: 'recipe', recipe: input },
      publish: true,
    });
    return id;
  }

  beforeAll(async () => {
    await tracker.start();
    useFakeTrackerDriver(w.services, tracker);
    stub = await startT3Code();
    const trackerPort = Number(new URL(tracker.url).port);
    useVaultNetForTests(w.services, {
      resolve: async (host) => {
        if (host === TRACKER_HOST) return [{ address: TRACKER_ADDRESS, family: 4 }];
        if (host === T3_HOST) return [{ address: T3_ADDRESS, family: 4 }];
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      },
      dialAddress: (a) => (a === TRACKER_ADDRESS || a === T3_ADDRESS ? '127.0.0.1' : a),
      deadlineMs: 5000,
    });
    await w.services.db.insert(vaultNetworks).values({
      id: 'vnw_review_binding',
      cidr: '192.168.96.0/24',
      ports: [trackerPort, stub.port],
      note: 'Fake tracker and T3 Code',
      addedAt: w.now(),
    });
    ids.externalId = await insertConnection(w.services, {
      catalogId: 'tracker',
      burrowId: w.burrowId,
      label: 'Acme dev',
      handle: 'tracker-dev',
      fields: { url: `http://${TRACKER_HOST}:${trackerPort}` },
      secret: tracker.token,
    });
    // T3 Code signed in with a pairing code, as the person does: the server reads the review through it.
    const viewer = await viewerFor(w.services, await accountOf(w.services, IDS.mara), w.burrowId);
    if (!viewer) throw new Error('Mara is no member');
    const { row } = await createConnection(
      w.services,
      viewer,
      CreateConnectionBody.parse({
        catalogId: 't3code',
        signIn: 'password',
        fields: { url: `http://${T3_HOST}:${stub.port}` },
        login: { password: stub.pairingCode() },
        access: 'manage',
      }),
    );
    ids.t3Id = row.id;
    expect(row.handle).toBe('t3');
    ids.automationId = await recipe();
    const [a] = await w.services.db.select().from(automations).where(eq(automations.id, ids.automationId));
    ids.automationPrincipal = a?.principalId as string;
    expect(await poll()).toMatchObject({ baseline: true });
  });

  afterAll(async () => {
    await tracker.stop();
    await stub?.close();
  });

  /** The most tries the engine makes at a fix that doesn't get through. */
  const tries = (n: number) => {
    w.services.automations.options.fixTriesMax = n;
  };
  // These tests are about how a run ends: one try, unless a test says otherwise (a fix going round again has its own).
  beforeEach(() => tries(1));

  // A run a test left going holds one of the automation's two places: it is stopped (as a person stops it).
  afterEach(async () => {
    tries(FIX_TRIES_MAX);
    for (const r of await w.runs(ids.automationId))
      if (['queued', 'running', 'waiting', 'paused', 'needs_review'].includes(r.status))
        await w.ok(IDS.mara, controlAutomationRun, { number: r.number, action: 'cancel' });
  });

  async function poll() {
    const result = await w.services.tracker.pollNow(ids.externalId);
    await w.settle();
    await w.services.tracker.settled();
    return result;
  }

  /** One poll of the burrow's repos, then the engine until nothing moves. */
  async function pollGitHub() {
    const report = await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    if (report.errors.length) throw new Error(report.errors.join('; '));
    await w.settle();
  }

  /** A new report polled into a run of the automation. */
  async function newRun(title: string) {
    const at = w.now().toISOString();
    const report = tracker.add({ title, created_at: at, updated_at: at });
    await poll();
    const run = (await w.runs(ids.automationId)).at(-1) as AutomationRun;
    expect((await loadRunRow(w.services.db, run.id)).scope).toMatchObject({ number: report.number });
    return { report, runId: run.id };
  }

  /** The FAKE AGENT's assessment in the run's `ask` turn. */
  async function assess(runId: string, a: ReportAssessmentInput) {
    const dispatchId = step(await w.run(runId), 'ask').dispatchId as string;
    expect(dispatchId).toBeTruthy();
    await w.services.db.update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, dispatchId));
    const res = await callTool(
      w.services,
      { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
      'report_assessment',
      a,
    );
    expect(res.isError).not.toBe(true);
    await w.fakeAgentReply(dispatchId, 'A real bug in saving.');
    await w.settle();
    await w.services.tracker.settled();
    return w.run(runId);
  }

  /**
   * A report assessed as a bug and the customer answered, up to its fix: the fix turn hands the work to a T3 Code thread
   * run by `FIXER` (T3 Code has it, and Whombat watches it from the run's thread, as the turn's launch leaves it).
   */
  async function toFix(title: string) {
    const { report, runId } = await newRun(title);
    const run = await assess(runId, bug());
    expect(step(run, 'reply').output).toMatchObject({ sent: true });
    const fix = step(run, 'fix');
    expect(fix.state).toBe('waiting');
    const [turn] = await w.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, fix.dispatchId as string));
    if (!turn) throw new Error('no fix turn');
    const row = await loadRunRow(w.services.db, runId);
    // The review is found through the run's own place: the fix turn worked in it.
    expect({ conversationId: turn.conversationId, threadRootId: turn.threadRootId }).toEqual({
      conversationId: row.conversationId,
      threadRootId: row.threadRootId,
    });
    const fixThread = `mcp:fix-${report.number}`;
    t3().addThread(fixThread, `Dusty - Fix Acme dev #${report.number}`, FIXER);
    await w.services.db.insert(t3Watches).values({
      burrowId: w.burrowId,
      connectionId: ids.t3Id,
      threadId: fixThread,
      title: `Dusty - Fix Acme dev #${report.number}`,
      conversationId: turn.conversationId,
      threadRootId: turn.threadRootId,
      agentId: IDS.dusty,
      wakes: false,
      armedAt: w.now(),
    });
    const prTitle = (step(run, 'ask').output as { assessment?: { prTitle?: string } }).assessment?.prTitle;
    expect(prTitle).toBeTruthy();
    return {
      report,
      runId,
      fixThread,
      branch: `feat/${row.scope.ref as string}`,
      reviewTitle: `Review Acme dev #${report.number}: ${prTitle}`,
      fixTurn: turn.id,
    };
  }

  async function headOf(branch: string): Promise<string> {
    const read = await fake().branchHead(REPO, branch, null);
    if (!read.modified || !read.data) throw new Error(`no head on ${branch}`);
    return read.data;
  }

  /** The fix thread pushed `branch` and the fix turn said so: the review step's turn is next. Answers the head. */
  async function fixed(runId: string, branch: string, message: string): Promise<string> {
    await w.fakePush(REPO, branch, message);
    const fix = step(await w.run(runId), 'fix').dispatchId as string;
    await w.fakeAgentReply(
      fix,
      `A failing test first, then the fix; its review approved it and ${branch} was pushed.`,
    );
    await w.settle();
    const run = await w.run(runId);
    expect(step(run, 'fix').state).toBe('succeeded');
    expect(step(run, 'review').state).toBe('waiting');
    return headOf(branch);
  }

  /** The review step's FAKE AGENT relays the review (its turn's reply). */
  async function relay(runId: string, text: string) {
    const dispatchId = step(await w.run(runId), 'review').dispatchId as string;
    expect(dispatchId).toBeTruthy();
    await w.fakeAgentReply(dispatchId, text);
    await w.settle();
    await w.services.background.settle();
    return w.run(runId);
  }

  /** The Inbox notifications a run's report that can't go on gives the person. */
  async function unlanded(runId: string) {
    await w.services.background.settle();
    return w.services.db
      .select()
      .from(notifications)
      .where(eq(notifications.dedupKey, `tracker_unlanded:${runId}`));
  }

  /** What the automation itself said in the run's thread, oldest first. */
  async function automationLines(runId: string) {
    return w.runThread(runId, ids.automationPrincipal);
  }

  async function prsOn(branch: string) {
    return w.services.db.select().from(pullRequests).where(eq(pullRequests.branch, branch));
  }

  /** The calls that looked for the review of report #`number` in T3 Code. */
  const reviewLookups = (number: number) =>
    t3().calls.filter(
      (c) => c.name === 't3_thread_list' && c.args.titleContains === `Review Acme dev #${number}:`,
    );

  async function access(principalId: string): Promise<BurrowAccess> {
    const burrow = await loadBurrowRow(w.services.db, w.burrowId);
    const principal = await loadPrincipalRow(w.services.db, principalId);
    if (!burrow || !principal) throw new Error('no access');
    return { burrow, principal };
  }

  return {
    w,
    tracker,
    /** The stand-in T3 Code (started before the first test). */
    get t3() {
      return t3();
    },
    /** The tracker connection. */
    get externalId() {
      return ids.externalId;
    },
    /** The T3 Code connection. */
    get t3Id() {
      return ids.t3Id;
    },
    /** The one automation every test's reports run in. */
    get automationId() {
      return ids.automationId;
    },
    /** The automation's own principal: what it says in a run's thread is by it. */
    get automationPrincipal() {
      return ids.automationPrincipal;
    },
    fake,
    tries,
    poll,
    pollGitHub,
    newRun,
    assess,
    toFix,
    headOf,
    fixed,
    relay,
    unlanded,
    automationLines,
    prsOn,
    reviewLookups,
    access,
  };
}
