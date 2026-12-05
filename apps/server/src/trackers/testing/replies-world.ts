/**
 * The world of the tracker reply and fix-following tests (`../replies.int.test.ts`, `../fix-follow.int.test.ts`,
 * `../release.int.test.ts`, `../release-watch.int.test.ts`): a real database with two FakeTracker installations —
 * development (`dev.tracker.test`) and production (`manage.tracker.test`) — behind home-network addresses, the
 * in-memory FakeGitHub and FAKE AGENTS, with the steps those tests take: a report polled into a run, its assessment,
 * the fix chain to a pull request, the merge, a deploy, a pass over the fixes. Split over several files so they run
 * side by side; each file calls `useTrackerReplies()` once at its top and gets a database of its own.
 */
import {
  type AutomationRecipeInput,
  type AutomationRun,
  CreateConnectionBody,
  customerSignature,
  type ReportAssessmentInput,
  recipeInstructions,
} from '@whombat/core';
import { eq, inArray, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import type { BurrowAccess } from '../../auth/request';
import { createAutomation } from '../../automations/commands';
import { loadRunRow } from '../../automations/store';
import { settleUntilQuiet } from '../../automations/testing/settle';
import { decideApproval } from '../../commands/approvals';
import { loadBurrowRow } from '../../commit/pipeline';
import { createConnection, viewerFor } from '../../connections/connect';
import { startT3Code, type T3CodeStub } from '../../connections/testing/t3code-stub';
import {
  approvals,
  catalogConnections,
  dispatches,
  messages,
  notifications,
  pullRequests,
  trackerFixes,
  vaultNetworks,
} from '../../db/schema/index';
import type { FakeGitHub } from '../../github/fake';
import { callTool } from '../../mcp/server';
import { loadPrincipalRow } from '../../read/principals';
import { IDS, useAutomationWorld } from '../../test/automations';
import { insertConnection } from '../../test/connections';
import { accountOf } from '../../test/tokens';
import { FakeTracker, type FakeTrackerItem } from '../../test/tracker';
import { useFakeTrackerDriver } from '../../test/tracker-driver';
import { useVaultNetForTests } from '../../vault/net';

export { IDS };
export const DEV_HOST = 'dev.tracker.test';
export const PROD_HOST = 'manage.tracker.test';
const DEV_ADDRESS = '192.168.93.10';
const PROD_ADDRESS = '192.168.93.11';
const T3_HOST = 't3.tracker.test';
const T3_ADDRESS = '192.168.93.12';
export const REPO = 'whombat/billing';

/** Whether a line of the thread names every one of `parts` (the facts, not the sentence around them). */
export const hasLine = (texts: string[], ...parts: string[]) =>
  texts.some((t) => parts.every((p) => t.includes(p)));

export const quotedLines = (text: string) =>
  text
    .split('\n')
    .map((l) => (l.trim() ? `> ${l}` : '>'))
    .join('\n');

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
  reply:
    'Thanks for telling us. Saving a blueprint fails because of a problem on our side, and we are looking into it.',
  replyAsks: false,
  language: 'en',
  ...over,
});

export function useTrackerReplies() {
  const w = useAutomationWorld();
  settleUntilQuiet(w);
  const dev = new FakeTracker();
  const prod = new FakeTracker();
  const ids = { devId: '', prodId: '', signature: '' };

  beforeAll(async () => {
    await dev.start();
    useFakeTrackerDriver(w.services, dev, prod);
    await prod.start();
    const devPort = Number(new URL(dev.url).port);
    const prodPort = Number(new URL(prod.url).port);
    useVaultNetForTests(w.services, {
      resolve: async (host) => {
        if (host === DEV_HOST) return [{ address: DEV_ADDRESS, family: 4 }];
        if (host === PROD_HOST) return [{ address: PROD_ADDRESS, family: 4 }];
        if (host === T3_HOST) return [{ address: T3_ADDRESS, family: 4 }];
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      },
      dialAddress: (a) => (a === DEV_ADDRESS || a === PROD_ADDRESS || a === T3_ADDRESS ? '127.0.0.1' : a),
      deadlineMs: 3000,
    });
    await w.services.db.insert(vaultNetworks).values({
      id: 'vnw_tracker_replies',
      cidr: '192.168.93.0/24',
      ports: [devPort, prodPort],
      note: 'Fake tracker installations',
      addedAt: w.now(),
    });
    ids.devId = await insertConnection(w.services, {
      catalogId: 'tracker',
      burrowId: w.burrowId,
      label: 'Acme dev',
      handle: 'tracker-dev',
      fields: { url: `http://${DEV_HOST}:${devPort}` },
      secret: dev.token,
    });
    ids.prodId = await insertConnection(w.services, {
      catalogId: 'tracker',
      burrowId: w.burrowId,
      label: 'Acme Desk',
      fields: { url: `http://${PROD_HOST}:${prodPort}` },
      secret: prod.token,
    });
    const agent = await loadPrincipalRow(w.services.db, IDS.dusty);
    ids.signature = customerSignature(agent?.name ?? 'Dusty');
  });

  afterAll(async () => {
    await dev.stop();
    await prod.stop();
  });

  const fake = (): FakeGitHub => {
    const f = w.services.github.fake;
    if (!f) throw new Error('no FakeGitHub');
    return f;
  };

  function file(tracker: FakeTracker, over: Partial<FakeTrackerItem> = {}): FakeTrackerItem {
    const at = w.now().toISOString();
    return tracker.add({ created_at: at, updated_at: at, ...over });
  }

  async function poll(id: string) {
    const result = await w.services.tracker.pollNow(id);
    await w.settle();
    await w.services.tracker.settled();
    return result;
  }

  /** One pass over the fixes, a minute later (an installation's health is read at most once a minute). */
  async function follow() {
    w.advance(61_000);
    await w.services.tracker.followFixesNow();
    await w.settle();
  }

  /** “Assess new reports in …” from billing-v2, writing back and replying to the customer. */
  async function recipe(connectionId: string, over: Partial<AutomationRecipeInput> = {}): Promise<string> {
    const when = {
      kind: 'tracker' as const,
      connectionId,
      itemKinds: ['bug', 'feature'] as ('bug' | 'feature')[],
    };
    const { automationId } = await w.ok(IDS.mara, createAutomation, {
      name: 'Assess and answer Acme Desk reports',
      source: {
        kind: 'recipe',
        recipe: {
          when,
          job: 'assess',
          instructions: recipeInstructions('assess', when),
          conversationId: IDS.billing,
          replyToCustomer: true,
          ...over,
        },
      },
      publish: true,
    });
    return automationId;
  }

  async function assess(runId: string, a: ReportAssessmentInput, answer = 'A real bug in saving.') {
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
    await w.fakeAgentReply(dispatchId, answer);
    await w.settle();
    await w.services.tracker.settled();
    return w.run(runId);
  }

  async function access(principalId: string): Promise<BurrowAccess> {
    const burrow = await loadBurrowRow(w.services.db, w.burrowId);
    const principal = await loadPrincipalRow(w.services.db, principalId);
    if (!burrow || !principal) throw new Error('no access');
    return { burrow, principal };
  }

  /** The run's own thread, in Mara's Feedback room (an assessing recipe's runs post there, automations/rooms.ts). */
  async function thread(runId: string) {
    return (await w.runThread(runId)).map((m) => ({
      id: m.id,
      text: m.text,
      root: m.threadRootId,
      author: m.authorId,
    }));
  }

  async function card(approvalId: string) {
    const [a] = await w.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
    if (!a) throw new Error('no approval');
    const [m] = a.messageId
      ? await w.services.db.select().from(messages).where(eq(messages.id, a.messageId))
      : [];
    return { approval: a, text: m?.text ?? '' };
  }

  /** A new report polled into a run. */
  async function reportRun(automationId: string, tracker: FakeTracker, connectionId: string, over = {}) {
    const report = file(tracker, over);
    await poll(connectionId);
    const run = (await w.runs(automationId)).at(-1) as AutomationRun;
    expect(run.trigger.kind).toBe('tracker');
    return { report, run };
  }

  /** The recipe's fix chain after the assessment: yes, the developer's push and answer, the review; the pull request. */
  async function fixIt(runId: string, number: number, reply = 'Saving works again.') {
    let now = await w.run(runId);
    const { approval } = await card(step(now, 'approve').approvalId as string);
    await w.ok(IDS.mara, decideApproval, { number: approval.number, decision: 'approve' });
    await w.settle();
    now = await w.run(runId);
    const branch = `feat/${(await loadRunRow(w.services.db, runId)).scope.ref as string}`;
    await w.fakePush(REPO, branch, `Fix report ${number}`);
    await w.fakeAgentReply(step(now, 'fix').dispatchId as string, reply);
    await w.settle();
    now = await w.run(runId);
    await w.fakeAgentReply(step(now, 'review').dispatchId as string, 'Approve: a test covers it.');
    await w.settle();
    now = await w.run(runId);
    expect(now.status).toBe('succeeded');
    const [pr] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.branch, branch));
    if (!pr) throw new Error('no pull request');
    return { pr, link: `[PR #${pr.number}](${pr.url})` };
  }

  /** Merges the pull request on GitHub and mirrors it; answers the merge commit. */
  async function merge(prNumber: number): Promise<string> {
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await fake().simulateClose({ repo: REPO, number: prNumber, login: 'mara-gh', merged: true });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    return (await fake().getPullRequest(REPO, prNumber)).mergeCommitSha as string;
  }

  /** An installation deploys a revision after the merge (a clean build). */
  async function deploy(tracker: FakeTracker, version: string, environment?: 'development' | 'production') {
    const revision = await fake().simulateCommitOn({ repo: REPO, branch: 'main' });
    tracker.health = {
      ...tracker.health,
      version,
      release: version,
      source_revision: revision,
      source_dirty: false,
      ...(environment ? { environment } : {}),
    };
    return revision;
  }

  async function fixRow(reportId: string) {
    const [row] = await w.services.db.select().from(trackerFixes).where(eq(trackerFixes.reportId, reportId));
    return row;
  }

  return {
    w,
    dev,
    prod,
    /** The development installation's connection (set before the first test). */
    get devId() {
      return ids.devId;
    },
    /** The production installation's connection. */
    get prodId() {
      return ids.prodId;
    },
    /** The agent's signature under what the customer gets. */
    get signature() {
      return ids.signature;
    },
    fake,
    file,
    poll,
    follow,
    recipe,
    assess,
    access,
    thread,
    card,
    reportRun,
    fixIt,
    merge,
    deploy,
    fixRow,
  };
}

export type TrackerReplies = ReturnType<typeof useTrackerReplies>;

/**
 * Production releases for a chosen reporter: a stand-in T3 Code signed in that runs them, and the production tracker's
 * `releaseFor` naming the fake reports' reporter (in any case and among others). Call once at a file's top, after
 * `useTrackerReplies()`.
 */
export function useReleases(tr: TrackerReplies) {
  const { w, dev, prod } = tr;
  let stub: T3CodeStub | undefined;
  const t3 = (): T3CodeStub => {
    if (!stub) throw new Error('T3 Code not started');
    return stub;
  };

  beforeAll(async () => {
    stub = await startT3Code();
    stub.knobs.projects = [
      { id: 'mcp:demo', title: 'Demo site', workspaceRoot: '/srv/demo' },
      {
        id: 'mcp:billing',
        title: 'Invoices',
        workspaceRoot: '/srv/invoices',
        repositoryIdentity: { displayName: REPO },
      },
    ];
    await w.services.db.insert(vaultNetworks).values({
      id: 'vnw_tracker_replies_t3',
      cidr: `${T3_ADDRESS}/32`,
      ports: [stub.port],
      note: 'Fake T3 Code',
      addedAt: w.now(),
    });
    const viewer = await viewerFor(w.services, await accountOf(w.services, IDS.mara), w.burrowId);
    if (!viewer) throw new Error('Mara is no member');
    await createConnection(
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
    const [conn] = await w.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, tr.prodId));
    await w.services.db
      .update(catalogConnections)
      .set({ fields: { ...conn?.fields, releaseFor: 'someone@example.com, Rita@Acme.example' } })
      .where(eq(catalogConnections.id, tr.prodId));
  });

  afterAll(async () => {
    await stub?.close();
  });

  // One release of a repository at a time: a release a test leaves under way would hold the next test's back.
  afterEach(async () => {
    await w.services.db
      .update(trackerFixes)
      .set({ state: 'stopped' })
      .where(inArray(trackerFixes.state, ['merged', 'development']));
  });

  const launches = () => t3().calls.filter((c) => c.name === 't3_thread_launch');

  /**
   * A production bug report of the chosen reporter, fixed, merged and live on development (the report's automation:
   * `automationId`, else a new one).
   */
  async function liveOnDevelopment(title: string, version: string, automationId?: string) {
    dev.health = { ...dev.health, environment: 'development' };
    const id = automationId ?? (await tr.recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } }));
    await tr.poll(tr.prodId);
    const { report, run } = await tr.reportRun(id, prod, tr.prodId, { title });
    await tr.assess(run.id, bug({ language: 'nl', reply: 'Bedankt voor je melding. We kijken ernaar.' }));
    const { pr } = await tr.fixIt(run.id, report.number);
    await tr.merge(pr.number);
    await tr.follow();
    const posts = prod.posts.length;
    const revision = await tr.deploy(dev, version, 'development');
    await tr.follow();
    return { id, report, run, posts, revision, fix: await tr.fixRow(report.id) };
  }

  /** As `liveOnDevelopment`: its release started. */
  async function releasing(title: string, version: string) {
    const live = await liveOnDevelopment(title, version);
    expect(live.fix?.release?.threadId).toBeTruthy();
    return { ...live, threadId: live.fix?.release?.threadId as string };
  }

  const releaseNotices = (fixId: string | undefined) =>
    w.services.db
      .select()
      .from(notifications)
      .where(like(notifications.dedupKey, `tracker_release:${fixId}:%`));

  return {
    /** The stand-in T3 Code (started before the first test). */
    get t3() {
      return t3();
    },
    launches,
    liveOnDevelopment,
    releasing,
    releaseNotices,
  };
}
