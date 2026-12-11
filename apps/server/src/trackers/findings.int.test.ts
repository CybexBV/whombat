/**
 * Proactive monitoring findings end to end on a real Postgres database:
 * - findings poll & cursor (never polled without a live finding-listening automation)
 * - first-read cap of 10 open findings newest first, rest kept as seen
 * - new open finding and reopened finding firing once, deduplicated by (finding, reopened)
 * - resolved while waiting on "Fix it" card posts one line and keeps the card pending
 * - withdrawn finding erases mirrored row/scope and ends waiting card with "The organization turned this off."
 * - grants (`tracker_grants` + `tracker_read`) and `tracker_item` for org & platform findings
 * - server refuses write/send for findings (`tracker.update`, `trackerWritePlan`, `trackerReplyPlan`)
 * - live fix tells the person in one line in the run's thread, never the customer, and `releaseFor` never applies
 * - recurrence after a live fix tells the new run's look which fix went live and when
 * - root socket `GET /trackers/findings` and `POST /automations/plans`
 * - a finding with nothing to do settles its run's thread in a channel; a setup problem or a fix keeps it open
 */
import { type AutomationRecipeInput, type AutomationRun, recipeInstructions } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAutomation, deleteAutomation, setAutomationEnabled } from '../automations/commands';
import { acceptAutomationPlan } from '../automations/plans';
import { loadRunRow } from '../automations/store';
import { createChannel } from '../channels/commands';
import { decideApproval } from '../commands/approvals';
import {
  approvals,
  automationPlans,
  automations,
  catalogConnections,
  dispatches,
  events,
  messages,
  trackerCursors,
  trackerFixes,
  trackerGrants,
  trackerItems,
} from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { rootAnswer } from '../managed/root-socket';
import { callTool } from '../mcp/server';
import { insertConnection } from '../test/connections';
import { trackerDispatchContext, trackerToolsInTurn } from './access';
import { FINDING_WITHDRAWN, keepingConnections, keepsFindings } from './erase';
import { FINDING_FIRST_READ_CAP, FINDING_RESOLVED_LINE } from './findings';
import { trackerItemOp, trackerUpdateOp } from './people';
import { trackerReplyPlan } from './reply';
import { trackerFindingsForRoot } from './root-reads';
import { bug, hasLine, IDS, PROD_HOST, REPO, step, useTrackerReplies } from './testing/replies-world';
import { trackerWritePlan } from './write';

const tr = useTrackerReplies();
const { w, dev, prod, poll, follow, assess, access, thread, card, fixIt, merge, deploy, fixRow } = tr;

const createdAutomations: string[] = [];

async function watchRecipe(connectionId: string, over: Partial<AutomationRecipeInput> = {}): Promise<string> {
  const when = {
    kind: 'tracker' as const,
    connectionId,
    itemKinds: ['finding' as const],
  };
  const { automationId } = await w.ok(IDS.mara, createAutomation, {
    name: 'Watch Acme Desk findings',
    source: {
      kind: 'recipe',
      recipe: {
        when,
        job: 'assess',
        instructions: recipeInstructions('assess', when),
        conversationId: IDS.billing,
        repo: REPO,
        fix: { mode: 'ask' },
        ...over,
      },
    },
    publish: true,
  });
  createdAutomations.push(automationId);
  return automationId;
}

afterEach(async () => {
  for (const id of createdAutomations.splice(0)) {
    await w.ok(IDS.mara, deleteAutomation, { automationId: id }).catch(() => {});
  }
  prod.findings.clear();
  prod.findingPolls.length = 0;
  dev.findings.clear();
  dev.findingPolls.length = 0;
  await w.services.db.delete(trackerFixes);
  await w.services.db.delete(trackerGrants);
  await w.services.db.delete(trackerItems);
  await w.services.db.delete(trackerCursors);
});

async function runScope(runId: string) {
  return (await loadRunRow(w.services.db, runId)).scope as Record<string, unknown>;
}

async function runForFinding(autoId: string, findingId: string): Promise<AutomationRun> {
  const runs = await w.runs(autoId);
  for (const r of runs) {
    if ((await runScope(r.id)).reportId === findingId) return r;
  }
  throw new Error(`no run for finding ${findingId}`);
}

describe('proactive tracker findings', () => {
  it('never polls findings without a live finding-listening automation, even when a report automation listens', async () => {
    prod.addFinding({ title: 'Should not be read yet' });
    await poll(tr.prodId);
    expect(prod.findingPolls).toHaveLength(0);

    // A report-only automation on the same connection still never asks for findings
    const reportAuto = await tr.recipe(tr.prodId);
    createdAutomations.push(reportAuto);
    await poll(tr.prodId);
    expect(prod.findingPolls).toHaveLength(0);
  });

  it('caps first read at 10 newest open findings, keeps the rest as seen, and fires new and reopened findings once', async () => {
    // 13 open findings (oldest first) plus 1 already-resolved finding
    const opened = Array.from({ length: 13 }, (_, i) =>
      prod.addFinding(
        {
          title: `Finding ${i + 1}`,
          lastSeenAt: new Date(w.now().getTime() - (20 - i) * 60_000).toISOString(),
          firstSeenAt: new Date(w.now().getTime() - (30 - i) * 60_000).toISOString(),
        },
        20 - i,
      ),
    );
    const alreadyResolved = prod.addFinding({ title: 'Already over', state: 'resolved' }, 25);

    const autoId = await watchRecipe(tr.prodId);
    const first = await poll(tr.prodId);
    expect(first.findings).toBe(FINDING_FIRST_READ_CAP);
    expect(prod.findingPolls).toEqual([null]);

    // Cursor saved on tracker_cursors
    const [cursor] = await w.services.db
      .select()
      .from(trackerCursors)
      .where(eq(trackerCursors.connectionId, tr.prodId));
    expect(cursor?.findingsSince).toBeInstanceOf(Date);
    expect(cursor?.findingsAfter).toBeTruthy();

    // Only the 10 newest open findings (4..13) fired runs; all 14 rows are kept as seen
    const runsAfterFirst = await w.runs(autoId);
    expect(runsAfterFirst).toHaveLength(FINDING_FIRST_READ_CAP);
    const startedNumbers = (
      await Promise.all(runsAfterFirst.map(async (r) => Number((await runScope(r.id)).number)))
    ).sort((a, b) => a - b);
    expect(startedNumbers).toEqual(opened.slice(3).map((f) => f.number));

    const kept = await w.services.db
      .select()
      .from(trackerItems)
      .where(and(eq(trackerItems.connectionId, tr.prodId), eq(trackerItems.kind, 'finding')));
    expect(kept).toHaveLength(14);
    expect(kept.find((r) => r.externalId === alreadyResolved.id)?.findingState).toBe('resolved');

    // Re-polling with no changes starts nothing
    const quiet = await poll(tr.prodId);
    expect(quiet.findings ?? 0).toBe(0);
    expect(await w.runs(autoId)).toHaveLength(FINDING_FIRST_READ_CAP);

    // Updating occurrences on an open finding without reopening does not refire
    const oldest = opened[0];
    if (!oldest) throw new Error('expected oldest finding');
    prod.updateFinding(oldest.id, (f) => {
      f.occurrences += 5;
    });
    expect((await poll(tr.prodId)).findings ?? 0).toBe(0);
    expect(await w.runs(autoId)).toHaveLength(FINDING_FIRST_READ_CAP);

    // Reopening a seen finding (`reopened` grew) fires once and deduplicates on repeat
    prod.resolveFinding(oldest.id);
    await poll(tr.prodId);
    prod.reopenFinding(oldest.id);
    expect((await poll(tr.prodId)).findings).toBe(1);
    expect(await w.runs(autoId)).toHaveLength(FINDING_FIRST_READ_CAP + 1);

    // Touching the reopened finding again with the same `reopened` count does not fire again
    prod.updateFinding(oldest.id, (f) => {
      f.occurrences += 1;
    });
    expect((await poll(tr.prodId)).findings ?? 0).toBe(0);
    expect(await w.runs(autoId)).toHaveLength(FINDING_FIRST_READ_CAP + 1);
  });

  it('posts a single line when resolved while waiting on a Fix it card (leaving the card pending) and erases withdrawn findings', async () => {
    const autoId = await watchRecipe(tr.prodId);
    await poll(tr.prodId); // establish cursor with 0 findings

    const f1 = prod.addFinding({ title: 'Sync timeout on lab PCs' });
    const f2 = prod.addFinding({ title: 'Disk alert in withdrawn org' });
    await poll(tr.prodId);
    const run1 = await runForFinding(autoId, f1.id);
    const run2 = await runForFinding(autoId, f2.id);

    // Assess both as software problems so both wait on a Fix it approval card (`yes: 'fix'`)
    await assess(run1.id, bug({ summary: 'Timeout bug in sync loop.' }));
    await assess(run2.id, bug({ summary: 'Alert handler leaks sockets.' }));
    const waiting1 = await w.run(run1.id);
    const waiting2 = await w.run(run2.id);
    const card1 = await card(step(waiting1, 'approve').approvalId as string);
    const card2 = await card(step(waiting2, 'approve').approvalId as string);
    expect(card1.approval.yes).toBe('fix');
    expect(card1.approval.state).toBe('pending');
    expect(card2.approval.state).toBe('pending');

    // Resolve f1: posts "This has stopped for now." once, card stays pending
    prod.resolveFinding(f1.id);
    const resolvedPoll = await poll(tr.prodId);
    expect(resolvedPoll.findingsResolved).toBe(1);
    const texts1 = (await thread(run1.id)).map((m) => m.text);
    expect(texts1.filter((t) => t === FINDING_RESOLVED_LINE)).toHaveLength(1);
    expect((await card(card1.approval.id)).approval.state).toBe('pending');

    // Touching resolved f1 again does not duplicate the resolved line
    prod.updateFinding(f1.id, (f) => {
      f.summary = 'Still resolved.';
    });
    await poll(tr.prodId);
    expect((await thread(run1.id)).filter((m) => m.text === FINDING_RESOLVED_LINE)).toHaveLength(1);

    // Withdraw f2: erases mirrored item, cancels run, declines waiting card with "The organization turned this off."
    prod.withdrawFinding(f2.id);
    const withdrawnPoll = await poll(tr.prodId);
    expect(withdrawnPoll.findingsWithdrawn).toBe(1);
    const [goneItem] = await w.services.db
      .select()
      .from(trackerItems)
      .where(and(eq(trackerItems.connectionId, tr.prodId), eq(trackerItems.externalId, f2.id)));
    expect(goneItem).toBeUndefined();
    const cancelled2 = await loadRunRow(w.services.db, run2.id);
    expect(cancelled2.status).toBe('cancelled');
    expect(cancelled2.error).toBe(FINDING_WITHDRAWN);
    expect((cancelled2.scope as { title?: string; text?: string }).title).toBe('');
    expect((cancelled2.scope as { text?: string }).text).toBe(FINDING_WITHDRAWN);
    expect((await card(card2.approval.id)).approval.state).toBe('declined');
    const [declineEvent] = await w.services.db
      .select()
      .from(events)
      .where(and(eq(events.type, 'approval.declined'), eq(events.approvalId, card2.approval.id)));
    expect(declineEvent?.payload).toMatchObject({ withdrawn: true, note: FINDING_WITHDRAWN });
    expect(
      hasLine(
        (await thread(run2.id)).map((m) => m.text),
        FINDING_WITHDRAWN,
      ),
    ).toBe(true);
  });

  it('posts one short line and starts no second run or card when a finding reopens while its run waits or runs', async () => {
    const autoId = await watchRecipe(tr.prodId);
    await poll(tr.prodId);

    const waitingFinding = prod.addFinding({ title: 'Worker pool exhausts connections' });
    const runningFinding = prod.addFinding({ title: 'Cache refresh hangs' });
    await poll(tr.prodId);
    const waitingRun = await runForFinding(autoId, waitingFinding.id);
    const runningRun = await runForFinding(autoId, runningFinding.id);

    // Assess waitingFinding as a bug so it waits on a Fix it card; leave runningFinding waiting on its ask turn
    await assess(waitingRun.id, bug({ summary: 'Connection leak in worker pool.' }));
    const waitingApprovalId = step(await w.run(waitingRun.id), 'approve').approvalId as string;
    expect((await card(waitingApprovalId)).approval.state).toBe('pending');
    expect((await w.run(runningRun.id)).status).toBe('waiting');

    const cameBack = tServer('en-GB', 'automations.finding.cameBack');
    const [autoRow] = await w.services.db
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(eq(automations.id, autoId));
    const pendingForAuto = () =>
      w.services.db
        .select()
        .from(approvals)
        .where(
          and(
            eq(approvals.burrowId, w.burrowId),
            eq(approvals.requesterId, autoRow?.principalId as string),
            eq(approvals.state, 'pending'),
          ),
        );

    // Resolve and reopen waitingFinding while its Fix it card waits -> one line, no second run or card
    prod.resolveFinding(waitingFinding.id);
    await poll(tr.prodId);
    prod.reopenFinding(waitingFinding.id);
    await poll(tr.prodId);
    expect(await w.runs(autoId)).toHaveLength(2);
    const waitingCards = await pendingForAuto();
    expect(waitingCards).toHaveLength(1);
    expect(waitingCards[0]?.id).toBe(waitingApprovalId);
    expect((await thread(waitingRun.id)).filter((m) => m.text === cameBack)).toHaveLength(1);

    // Repeating with the same reopened count posts nothing more
    prod.updateFinding(waitingFinding.id, (f) => {
      f.occurrences += 3;
    });
    await poll(tr.prodId);
    expect(await w.runs(autoId)).toHaveLength(2);
    expect((await thread(waitingRun.id)).filter((m) => m.text === cameBack)).toHaveLength(1);

    // Resolving and reopening a second time posts once more and still starts no second run or card
    prod.resolveFinding(waitingFinding.id);
    await poll(tr.prodId);
    prod.reopenFinding(waitingFinding.id);
    await poll(tr.prodId);
    expect(await w.runs(autoId)).toHaveLength(2);
    expect((await thread(waitingRun.id)).filter((m) => m.text === cameBack)).toHaveLength(2);
    expect(await pendingForAuto()).toHaveLength(1);

    // Reopening runningFinding while its initial look turn is still in flight -> one line, no second run
    prod.resolveFinding(runningFinding.id);
    await poll(tr.prodId);
    prod.reopenFinding(runningFinding.id);
    await poll(tr.prodId);
    expect(await w.runs(autoId)).toHaveLength(2);
    expect((await thread(runningRun.id)).filter((m) => m.text === cameBack)).toHaveLength(1);
  });

  it('forgets withdrawn findings while paused without losing open findings that arrive before resume', async () => {
    const autoId = await watchRecipe(tr.devId);
    await poll(tr.devId);

    const fWithdrawn = dev.addFinding({
      title: 'Private school server disk full',
      organization: { id: 'org-private', name: 'Private Academy' },
    });
    const fStaying = dev.addFinding({ title: 'Steady open alert' });
    const fWithReport = dev.addFinding({
      title: 'Second withdrawn alert',
      organization: { id: 'org-second', name: 'Second Academy' },
    });
    await poll(tr.devId);
    const runWithdrawn = await runForFinding(autoId, fWithdrawn.id);
    const runStaying = await runForFinding(autoId, fStaying.id);
    const runWithReport = await runForFinding(autoId, fWithReport.id);
    await assess(runWithdrawn.id, bug({ summary: 'Disk alert leaks temp files.' }));

    // Pause the watch automation
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: autoId, enabled: false });
    expect(await keepingConnections(w.services.db, [])).toContain(tr.devId);
    expect(await keepsFindings(w.services.db, tr.devId)).toBe(true);

    // While paused: withdraw fWithdrawn, open a brand-new finding, and add one that already resolved
    dev.withdrawFinding(fWithdrawn.id);
    const fWhilePaused = dev.addFinding({ title: 'New open finding while paused' });
    const fResolvedWhilePaused = dev.addFinding({
      title: 'Resolved before resume',
      state: 'resolved',
    });

    const pausedPoll = await poll(tr.devId);
    expect(pausedPoll).toMatchObject({ skipped: 'not_listened', findingsWithdrawn: 1 });

    // Mirror and run words of fWithdrawn are erased, its active run is cancelled
    const [goneRow] = await w.services.db
      .select()
      .from(trackerItems)
      .where(and(eq(trackerItems.connectionId, tr.devId), eq(trackerItems.externalId, fWithdrawn.id)));
    expect(goneRow).toBeUndefined();
    const erasedRun = await loadRunRow(w.services.db, runWithdrawn.id);
    expect(erasedRun.status).toBe('cancelled');
    expect(erasedRun.scope).toMatchObject({ title: '', organization: null, text: FINDING_WITHDRAWN });
    expect(JSON.stringify([erasedRun.scope, erasedRun.trigger])).not.toMatch(
      /Private school|Private Academy/,
    );
    expect(JSON.stringify(await thread(runWithdrawn.id))).not.toMatch(/Private school/);

    // No new runs started while paused and fWhilePaused was not mirrored yet
    expect(await w.runs(autoId)).toHaveLength(3);
    const [notYetMirrored] = await w.services.db
      .select()
      .from(trackerItems)
      .where(and(eq(trackerItems.connectionId, tr.devId), eq(trackerItems.externalId, fWhilePaused.id)));
    expect(notYetMirrored).toBeUndefined();

    // Even when a report automation listens on the same connection while findings stay paused,
    // withdrawals are still read and erased
    const reportAuto = await tr.recipe(tr.devId);
    createdAutomations.push(reportAuto);
    dev.withdrawFinding(fWithReport.id);
    const reportOnlyPoll = await poll(tr.devId);
    expect(reportOnlyPoll.findingsWithdrawn).toBe(1);
    const erasedWithReport = await loadRunRow(w.services.db, runWithReport.id);
    expect(erasedWithReport.scope).toMatchObject({ title: '', text: FINDING_WITHDRAWN });
    expect(await w.runs(autoId)).toHaveLength(3);

    // Resume the watch automation: fWhilePaused fires, fStaying does NOT re-fire, fResolvedWhilePaused does NOT fire
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: autoId, enabled: true });
    const resumedPoll = await poll(tr.devId);
    expect(resumedPoll.findings).toBe(1);
    const allRuns = await w.runs(autoId);
    expect(allRuns).toHaveLength(4);
    const runPaused = await runForFinding(autoId, fWhilePaused.id);
    expect(runPaused.id).not.toBe(runStaying.id);
    const [resolvedRow] = await w.services.db
      .select()
      .from(trackerItems)
      .where(
        and(eq(trackerItems.connectionId, tr.devId), eq(trackerItems.externalId, fResolvedWhilePaused.id)),
      );
    expect(resolvedRow?.findingState).toBe('resolved');

    // Once paused again and every remaining finding is withdrawn, keepsFindings becomes false and polling stops
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: autoId, enabled: false });
    await w.ok(IDS.mara, deleteAutomation, { automationId: reportAuto });
    dev.withdrawFinding(fStaying.id);
    dev.withdrawFinding(fWhilePaused.id);
    dev.withdrawFinding(fResolvedWhilePaused.id);
    const cleanupPoll = await poll(tr.devId);
    expect(cleanupPoll.findingsWithdrawn).toBe(3);
    expect(await keepsFindings(w.services.db, tr.devId)).toBe(false);
    const pollsBefore = dev.findingPolls.length;
    await poll(tr.devId);
    expect(dev.findingPolls).toHaveLength(pollsBefore);
  });

  it('settles the thread of a finding with nothing to do, and keeps a setup problem’s and a fix’s open', async () => {
    const { conversationId } = await w.ok(IDS.mara, createChannel, { name: 'acme-watch' });
    const autoId = await watchRecipe(tr.prodId, { conversationId });
    await poll(tr.prodId);
    const noise = prod.addFinding({ title: 'Two installs needed a second try' });
    const setup = prod.addFinding({ title: 'The Nest’s disk is almost full' });
    const fault = prod.addFinding({ title: 'Sync loop times out' });
    await poll(tr.prodId);
    const nothing = { kind: 'not_a_bug', recommends: 'nothing', fixPlan: '', title: '' } as const;
    const runs = {
      noise: await runForFinding(autoId, noise.id),
      setup: await runForFinding(autoId, setup.id),
      fault: await runForFinding(autoId, fault.id),
    };
    await assess(runs.noise.id, bug({ ...nothing, closes: true }), 'Nothing to fix: both ended up fine.');
    await assess(
      runs.setup.id,
      bug({ ...nothing, closes: false }),
      'The Nest’s disk is full: clear old images.',
    );
    await assess(runs.fault.id, bug(), 'The sync loop gives up too soon.');

    const root = async (runId: string) => {
      const run = await loadRunRow(w.services.db, runId);
      expect(run.conversationId).toBe(conversationId);
      const [m] = await w.services.db
        .select({ settledHow: messages.settledHow })
        .from(messages)
        .where(eq(messages.id, run.threadRootId as string));
      return { status: run.status, settledHow: m?.settledHow ?? null };
    };
    expect(await root(runs.noise.id)).toEqual({ status: 'succeeded', settledHow: 'resolved' });
    expect(await root(runs.setup.id)).toEqual({ status: 'succeeded', settledHow: null });
    expect(await root(runs.fault.id)).toEqual({ status: 'waiting', settledHow: null });
  });

  it('posts “It’s sorted now.” and settles a setup thread on resolve, but never settles check-ups, bug verdicts, cards, fixes or pinned threads', async () => {
    const { conversationId } = await w.ok(IDS.mara, createChannel, { name: 'acme-setup-settle' });
    const autoId = await watchRecipe(tr.prodId, { conversationId });
    await poll(tr.prodId);

    const setup = prod.addFinding({ title: 'Integration token expires soon', source: 'alert' });
    const checkup = prod.addFinding({ title: 'Weekly health check-up', source: 'checkup' });
    const bugNoCard = prod.addFinding({ title: 'Race condition in sync worker', source: 'failure' });
    const bugDeclined = prod.addFinding({ title: 'Null pointer on empty blueprint', source: 'log' });
    const pinnedSetup = prod.addFinding({ title: 'Pinned disk warning', source: 'alert' });
    await poll(tr.prodId);

    const nothing = { kind: 'not_a_bug', recommends: 'nothing', fixPlan: '', title: '' } as const;
    const runs = {
      setup: await runForFinding(autoId, setup.id),
      checkup: await runForFinding(autoId, checkup.id),
      bugNoCard: await runForFinding(autoId, bugNoCard.id),
      bugDeclined: await runForFinding(autoId, bugDeclined.id),
      pinnedSetup: await runForFinding(autoId, pinnedSetup.id),
    };

    await assess(runs.setup.id, bug({ ...nothing, closes: false }), 'Make a new token before Monday.');
    await assess(runs.checkup.id, bug({ ...nothing, closes: false }), 'Three laptops have been off.');
    await assess(
      runs.bugNoCard.id,
      bug({ kind: 'bug', recommends: 'nothing', closes: false, fixPlan: '', title: '' }),
      'Real bug in the worker, needs a design decision.',
    );
    await assess(runs.bugDeclined.id, bug({ summary: 'Null pointer bug.' }), 'Missing null check.');
    const declinedApproval = (
      await card(step(await w.run(runs.bugDeclined.id), 'approve').approvalId as string)
    ).approval;
    await w.ok(IDS.mara, decideApproval, { number: declinedApproval.number, decision: 'decline' });
    await w.settle();
    await assess(runs.pinnedSetup.id, bug({ ...nothing, closes: false }), 'Clear old disk snapshots.');

    // Pin the root message of pinnedSetup
    const pinnedRow = await loadRunRow(w.services.db, runs.pinnedSetup.id);
    await w.services.db
      .update(messages)
      .set({ pinnedAt: w.now() })
      .where(eq(messages.id, pinnedRow.threadRootId as string));

    // Resolve all five findings
    prod.resolveFinding(setup.id);
    prod.resolveFinding(checkup.id);
    prod.resolveFinding(bugNoCard.id);
    prod.resolveFinding(bugDeclined.id);
    prod.resolveFinding(pinnedSetup.id);

    const res = await poll(tr.prodId);
    expect(res.findingsSettled).toBe(1);

    const sortedLine = tServer('en-GB', 'automations.finding.sortedNow');
    const threadState = async (runId: string) => {
      const run = await loadRunRow(w.services.db, runId);
      const [m] = await w.services.db
        .select({ settledHow: messages.settledHow })
        .from(messages)
        .where(eq(messages.id, run.threadRootId as string));
      const lines = (await thread(runId)).map((x) => x.text);
      return {
        settledHow: m?.settledHow ?? null,
        sortedCount: lines.filter((t) => t === sortedLine).length,
      };
    };

    expect(await threadState(runs.setup.id)).toEqual({ settledHow: 'resolved', sortedCount: 1 });
    expect(await threadState(runs.checkup.id)).toEqual({ settledHow: null, sortedCount: 0 });
    expect(await threadState(runs.bugNoCard.id)).toEqual({ settledHow: null, sortedCount: 0 });
    expect(await threadState(runs.bugDeclined.id)).toEqual({ settledHow: null, sortedCount: 0 });
    expect(await threadState(runs.pinnedSetup.id)).toEqual({ settledHow: null, sortedCount: 0 });

    // Re-polling the already-resolved setup finding does not post again or re-open the settled thread
    prod.updateFinding(setup.id, (f) => {
      f.summary = 'Still resolved.';
    });
    const repeat = await poll(tr.prodId);
    expect(repeat.findingsSettled ?? 0).toBe(0);
    expect(await threadState(runs.setup.id)).toEqual({ settledHow: 'resolved', sortedCount: 1 });
  });

  it('supports grants, tracker_item, tracker_read, and refuses tracker write/send for findings', async () => {
    const autoId = await watchRecipe(tr.prodId);
    await poll(tr.prodId);

    const orgFinding = prod.addFinding({
      title: 'Agent crash on Acme Fleet',
      severity: 'critical',
      source: 'log',
      occurrences: 7,
    });
    const platformFinding = prod.addFinding({
      title: 'Queue lag on platform',
      organization: { id: null, name: null },
      severity: 'warning',
      source: 'alert',
    });
    await poll(tr.prodId);
    const orgRun = await runForFinding(autoId, orgFinding.id);
    const platRun = await runForFinding(autoId, platformFinding.id);

    // Org finding: grant minted for finding id, tracker_item and tracker_read work
    const orgDispatchId = step(orgRun, 'ask').dispatchId as string;
    await w.services.db.update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, orgDispatchId));
    const orgTracker = await trackerDispatchContext(w.services, orgDispatchId);
    expect(orgTracker?.kind).toBe('finding');
    expect(orgTracker?.access?.state).toBe('granted');
    const itemRes = await callTool(
      w.services,
      { dispatchId: orgDispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
      'tracker_item',
      {},
    );
    expect(itemRes.isError).not.toBe(true);
    expect(JSON.stringify(itemRes.structuredContent)).toContain('Agent crash on Acme Fleet');
    expect(JSON.stringify(itemRes.structuredContent)).toContain('critical');

    const readRes = await callTool(
      w.services,
      { dispatchId: orgDispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
      'tracker_read',
      { path: '/v1/devices' },
    );
    expect(readRes.isError).not.toBe(true);
    expect(JSON.stringify(readRes.structuredContent)).toContain('Lab PC 1');

    // Platform finding: skips access request (no driver.grant call, no grant row, no warning);
    // marks platform: true so the agent uses evidence and code; tracker_item renders "<product> itself"
    const platDispatchId = step(platRun, 'ask').dispatchId as string;
    await w.services.db.update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, platDispatchId));
    const grantCalls: string[] = [];
    const origDriverFor = w.services.tracker.driverFor;
    const warnSpy = vi.spyOn(w.services.log, 'warn');
    w.services.tracker.driverFor = (row) => {
      const bound = origDriverFor(row);
      const grant = bound.grant;
      if (!grant) return bound;
      return {
        ...bound,
        grant: async (id) => {
          grantCalls.push(id);
          return grant(id);
        },
      };
    };
    let platTracker: Awaited<ReturnType<typeof trackerDispatchContext>>;
    try {
      platTracker = await trackerDispatchContext(w.services, platDispatchId);
    } finally {
      w.services.tracker.driverFor = origDriverFor;
    }
    expect(grantCalls).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    expect(platTracker?.kind).toBe('finding');
    expect(platTracker?.platform).toBe(true);
    expect(platTracker?.access).toBeNull();
    expect(
      await w.services.db.select().from(trackerGrants).where(eq(trackerGrants.runId, platRun.id)),
    ).toHaveLength(0);
    expect(await trackerToolsInTurn(w.services.db, IDS.dusty, platDispatchId)).toEqual({
      report: true,
      read: false,
    });
    const platItem = await callTool(
      w.services,
      { dispatchId: platDispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
      'tracker_item',
      {},
    );
    expect(platItem.isError).not.toBe(true);
    expect(JSON.stringify(platItem.structuredContent)).toContain('Acme Desk itself');

    // People's tracker.item view has finding metadata and can.update === false
    const maraAccess = await access(IDS.mara);
    const view = await trackerItemOp(w.services, maraAccess, orgRun.id);
    expect(view.can.update).toBe(false);
    expect(view.report.type).toBe('finding');
    expect(view.report.finding).toMatchObject({
      severity: 'critical',
      source: 'log',
      state: 'open',
      occurrences: 7,
    });

    // Server refuses write/send for findings everywhere
    await expect(
      trackerUpdateOp(w.services, maraAccess, orgRun.id, {
        requestId: 'req_refuse_finding',
        message: 'Hello?',
      }),
    ).rejects.toThrow(/finding|customer/i);
    expect(prod.posts).toHaveLength(0);

    const orgRow = await loadRunRow(w.services.db, orgRun.id);
    const writePlan = await trackerWritePlan(
      w.services.db,
      orgRow,
      [{ stepId: 'ask', output: { assessment: bug() } }],
      {
        id: 'write',
        kind: 'tracker_update',
        connectionId: tr.prodId,
        report: '{{trigger.reportId}}',
        from: 'ask',
        otherwise: 'skip',
        retries: 0,
      },
      { trigger: orgRow.scope },
    );
    expect(writePlan).toMatchObject({ ok: false, fatal: true });

    const replyPlan = await trackerReplyPlan(
      w.services.db,
      orgRow,
      [{ stepId: 'ask', output: { assessment: bug() } }],
      {
        id: 'reply',
        kind: 'tracker_reply',
        connectionId: tr.prodId,
        report: '{{trigger.reportId}}',
        from: 'ask',
        otherwise: 'skip',
        retries: 0,
      },
      { trigger: orgRow.scope },
    );
    expect(replyPlan).toMatchObject({ ok: false, fatal: true });
  });

  it('tells the person in one line when a finding fix goes live, never the customer or releaseFor, and tells recurrence runs about the prior fix', async () => {
    // Enable releaseFor: '*' on prod to verify findings never trigger automatic releases
    const [prodConn] = await w.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, tr.prodId));
    await w.services.db
      .update(catalogConnections)
      .set({ fields: { ...(prodConn?.fields ?? {}), releaseFor: '*' } })
      .where(eq(catalogConnections.id, tr.prodId));

    const autoId = await watchRecipe(tr.prodId);
    await poll(tr.prodId);

    const finding = prod.addFinding({ title: 'Webhook worker stalls', environment: 'production' });
    await poll(tr.prodId);
    const run1 = (await w.runs(autoId))[0];
    if (!run1) throw new Error('expected initial run');
    await assess(run1.id, bug({ summary: 'Worker deadlocks under retries.' }));
    const { pr } = await fixIt(run1.id, finding.number, 'Removed deadlock in webhook worker.');

    // PR carries the finding marker, not the report marker
    const prBody = tr.fake().repos.get(REPO)?.prs.get(pr.number)?.body ?? '';
    expect(prBody).toContain(`whombat-tracker-finding:${tr.prodId}:${finding.number}`);

    await merge(pr.number);
    await follow();
    const afterMerge = await fixRow(finding.id);
    expect(afterMerge).toMatchObject({ kind: 'finding', release: null });

    // Deploy production with the fix and follow
    await deploy(prod, '2.5.0', 'production');
    // If dev connection shares the repo, advance dev too or deploy both
    await deploy(dev, '2.5.0-dev', 'development');
    await follow();
    await follow();

    const liveFix = await fixRow(finding.id);
    expect(liveFix).toMatchObject({
      kind: 'finding',
      state: 'live',
      productionHost: PROD_HOST,
      productionVersion: '2.5.0',
      release: null,
    });
    // Never sends anything to the customer
    expect(prod.posts).toHaveLength(0);
    // Person is told in one line in the run's thread
    const lines = (await thread(run1.id)).map((m) => m.text);
    expect(hasLine(lines, 'live on', PROD_HOST, '2.5.0')).toBe(true);

    // Recurrence: finding comes back after its fix went live -> resolving a fixed finding never triggers setup settle,
    // and reopening tells the new run's look which fix went live and when
    prod.resolveFinding(finding.id);
    const fixedResolve = await poll(tr.prodId);
    expect(fixedResolve.findingsSettled ?? 0).toBe(0);
    const fixedRunRow = await loadRunRow(w.services.db, run1.id);
    const [fixedRoot] = await w.services.db
      .select({ settledHow: messages.settledHow })
      .from(messages)
      .where(eq(messages.id, fixedRunRow.threadRootId as string));
    expect(fixedRoot?.settledHow).toBeNull();
    expect(
      (await thread(run1.id)).some((m) => m.text === tServer('en-GB', 'automations.finding.sortedNow')),
    ).toBe(false);
    prod.reopenFinding(finding.id);
    await poll(tr.prodId);
    const runs = await w.runs(autoId);
    const run2 = runs[runs.length - 1];
    if (!run2) throw new Error('expected reopened run');
    expect(run2.id).not.toBe(run1.id);
    const scopeText = String((await runScope(run2.id)).text ?? '');
    expect(scopeText).toContain(`${REPO} #${pr.number}`);
    expect(scopeText).toContain(PROD_HOST);
    expect(scopeText).toContain('2.5.0');
  });

  it('exposes GET /trackers/findings and POST /automations/plans on the root socket', async () => {
    const autoId = await watchRecipe(tr.prodId);
    const f = prod.addFinding({
      title: 'Root socket visible finding',
      severity: 'critical',
      source: 'alert',
    });
    await poll(tr.prodId);

    const read = await rootAnswer(
      w.services,
      'GET',
      `/trackers/findings?connectionId=${tr.prodId}`,
      undefined,
    );
    expect(read.status).toBe(200);
    const body = read.body as {
      connectionId: string;
      cursor: { since: string | null; after: string | null };
      findings: { externalId: string; title: string; severity: string; source: string }[];
    };
    expect(body.connectionId).toBe(tr.prodId);
    expect(body.cursor.since).toBeTruthy();
    expect(body.cursor.after).toBeTruthy();
    expect(body.findings).toHaveLength(1);
    expect(body.findings[0]).toMatchObject({
      externalId: f.id,
      title: 'Root socket visible finding',
      severity: 'critical',
      source: 'alert',
    });

    // POST /automations/plans drafts the recipe as the box owner and posts its plan card in the channel
    const drafted = await rootAnswer(w.services, 'POST', '/automations/plans', {
      recipe: {
        when: { kind: 'tracker', connectionId: tr.devId, itemKinds: ['finding'] },
        job: 'assess',
        repo: REPO,
        fix: { mode: 'ask' },
      },
      conversationId: IDS.billing,
    });
    expect(drafted.status).toBe(200);
    const { automationId, planId } = drafted.body as { automationId: string; planId: string };
    expect(automationId).toBeTruthy();
    expect(planId).toBeTruthy();
    createdAutomations.push(automationId);

    // Still a draft until the owner turns it on with the card
    const [auto] = await w.services.db.select().from(automations).where(eq(automations.id, automationId));
    expect(auto?.status).toBe('draft');
    expect(auto?.createdById).toBe(IDS.mara);

    const [plan] = await w.services.db.select().from(automationPlans).where(eq(automationPlans.id, planId));
    expect(plan?.status).toBe('waiting');
    expect(plan?.conversationId).toBe(IDS.billing);
    const [cardMsg] = plan?.messageId
      ? await w.services.db.select().from(messages).where(eq(messages.id, plan.messageId))
      : [];
    expect(cardMsg?.card).toEqual({ kind: 'automation_plan', planId });

    // Owner accepts the plan card -> automation publishes and runs
    const accepted = await w.ok(IDS.mara, acceptAutomationPlan, { planId });
    expect(accepted.automationId).toBe(automationId);
    const [published] = await w.services.db
      .select()
      .from(automations)
      .where(eq(automations.id, automationId));
    expect(published?.status).toBe('published');
    // Clean up autoId from earlier too
    expect(autoId).toBeTruthy();
  });

  it('trackerFindingsForRoot enforces tracker catalog type, filters to findings, and orders newest-number first', async () => {
    // Unknown connection returns null (and 404 via root socket).
    expect(await trackerFindingsForRoot(w.services.db, 'con_missing0001')).toBeNull();
    expect(
      (await rootAnswer(w.services, 'GET', '/trackers/findings?connectionId=con_missing0001', undefined))
        .status,
    ).toBe(404);

    // A non-tracker catalog connection is rejected too.
    const nonTrackerId = await insertConnection(w.services, {
      catalogId: 'custom_api',
      burrowId: w.burrowId,
      label: 'Not a tracker',
      handle: 'not-a-tracker',
      fields: { url: 'https://example.com' },
      secret: 'token-not-a-tracker',
    });
    try {
      expect(await trackerFindingsForRoot(w.services.db, nonTrackerId)).toBeNull();
      expect(
        (await rootAnswer(w.services, 'GET', `/trackers/findings?connectionId=${nonTrackerId}`, undefined))
          .status,
      ).toBe(404);
    } finally {
      await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, nonTrackerId));
    }

    // A tracker connection with no cursor row yet returns null cursor fields and no findings.
    const empty = await trackerFindingsForRoot(w.services.db, tr.prodId);
    expect(empty).toEqual({
      connectionId: tr.prodId,
      cursor: {
        since: null,
        after: null,
        checkedAt: null,
        succeededAt: null,
        problemCode: null,
        problem: null,
      },
      findings: [],
    });

    // Findings are ordered by number DESC and exclude customer bug reports on the same connection.
    const now = w.now();
    await w.services.db.insert(trackerItems).values([
      {
        id: 'trp_root_bug_1',
        burrowId: w.burrowId,
        connectionId: tr.prodId,
        externalId: 'bug-1',
        number: 50,
        kind: 'bug',
        title: 'Customer bug should be excluded',
        status: 'open',
        mirroredAt: now,
      },
      {
        id: 'trp_root_find_1',
        burrowId: w.burrowId,
        connectionId: tr.prodId,
        externalId: 'finding-low',
        number: 10,
        kind: 'finding',
        title: 'Older finding',
        status: 'open',
        findingSeverity: 'warning',
        findingSource: 'monitor',
        findingState: 'open',
        findingOccurrences: 2,
        findingReopened: 1,
        reportedAt: now,
        seenUpdatedAt: now,
        mirroredAt: now,
      },
      {
        id: 'trp_root_find_2',
        burrowId: w.burrowId,
        connectionId: tr.prodId,
        externalId: 'finding-high',
        number: 25,
        kind: 'finding',
        title: 'Newer finding',
        status: 'open',
        seenStatus: 'resolved',
        findingSeverity: 'critical',
        findingSource: 'alert',
        mirroredAt: now,
      },
    ]);

    const ordered = await trackerFindingsForRoot(w.services.db, tr.prodId);
    expect(
      ordered?.findings.map((f) => ({ number: f.number, externalId: f.externalId, state: f.state })),
    ).toEqual([
      { number: 25, externalId: 'finding-high', state: 'resolved' },
      { number: 10, externalId: 'finding-low', state: 'open' },
    ]);
    expect(ordered?.findings[0]?.reopened).toBe(0);
    expect(ordered?.findings[1]?.reopened).toBe(1);
    expect(ordered?.findings[1]?.firstSeenAt).toBe(now.toISOString());
    expect(ordered?.findings[1]?.lastSeenAt).toBe(now.toISOString());
  });
});
