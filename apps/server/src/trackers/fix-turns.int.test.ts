/**
 * How a tracker fix's run ends and how its turns wait (docs/decisions/report-trackers.md TA-61), in the world of
 * `testing/review-world.ts`: a report that can't go on reaches the person's Inbox once per run (never for a test run),
 * the sweep that sends a lost notice again, and a step's turn that hands its T3 Code wait to Whombat while another
 * customer waits or an update does, with the fixes at work holding no place.
 */
import { CONNECTION_CALL_DEADLINE_MS } from '@whombat/core';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { controlAutomationRun, runAutomationNow } from '../automations/commands';
import { sampleReport } from '../automations/routes';
import { FIX_WAITS_WORDS, FIXES_AT_ONCE } from '../automations/steps/dispatch-agent';
import { loadRunRow, runTokens } from '../automations/store';
import { STEP_WAIT_SLICE_MS } from '../automations/turn-waits';
import { automationRuns, dispatches, notifications } from '../db/schema/index';
import { UPDATE_WAITS_MS } from '../lib/maintenance';
import { callTool } from '../mcp/server';
import { bug, IDS, REPO, step, useReviewWorld } from './testing/review-world';

const rv = useReviewWorld();
const { w, tracker, poll, newRun, assess, toFix, unlanded, automationLines, access } = rv;

describe('a report that can’t go on reaches the person, once (TA-61)', () => {
  it('a fix that fails: one Inbox item, and the failed run’s own notice is the one line', async () => {
    const { report, runId, fixTurn } = await toFix('Saving a group fails');
    const before = (await automationLines(runId)).length;
    await w.services.db
      .update(dispatches)
      .set({ state: 'failed', error: 'The thread stopped.', finishedAt: w.now() })
      .where(eq(dispatches.id, fixTurn));
    await w.settle();
    const run = await w.run(runId);
    expect(run.status).toBe('failed');
    expect(step(run, 'fix').state).toBe('failed');
    const lines = await automationLines(runId);
    expect(lines.length - before).toBe(1);
    const notes = await unlanded(runId);
    expect(notes).toHaveLength(1);
    const row = await loadRunRow(w.services.db, runId);
    // It points at the run's thread; the customer heard back, so it says so.
    expect(notes[0]).toMatchObject({ kind: 'needs_you', where: 'Acme dev', messageId: row.threadRootId });
    expect(notes[0]?.text).toContain(`#${report.number}`);
    expect(notes[0]?.text).toContain('customer was told');

    // Lost right after the run ended (a restart, a failed write): the sweep sends it again, once.
    await w.services.db.delete(notifications).where(eq(notifications.dedupKey, `tracker_unlanded:${runId}`));
    w.advance(2 * 60_000);
    const { resendUnlanded } = await import('./unlanded');
    expect(await resendUnlanded(w.services)).toBe(1);
    expect(await unlanded(runId)).toHaveLength(1);
    expect(await resendUnlanded(w.services)).toBe(0);
    expect(await unlanded(runId)).toHaveLength(1);
  });

  it('a run that fails before the customer was answered: one Inbox item, no line beyond its own notice', async () => {
    const { report, runId } = await newRun('Nothing loads');
    const ask = step(await w.run(runId), 'ask').dispatchId as string;
    const before = (await automationLines(runId)).length;
    await w.services.db
      .update(dispatches)
      .set({ state: 'failed', error: 'The agent couldn’t start.', finishedAt: w.now() })
      .where(eq(dispatches.id, ask));
    await w.settle();
    const run = await w.run(runId);
    expect(run.status).toBe('failed');
    expect(step(run, 'reply').output.sent).not.toBe(true);
    expect(tracker.reports.get(report.id)?.messages).toEqual([]);
    expect((await automationLines(runId)).length - before).toBe(1);
    const notes = await unlanded(runId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'needs_you' });
    expect(notes[0]?.text).toContain(`#${report.number}`);
    expect(notes[0]?.text).not.toContain('customer was told');
  });

  it('a turn that reports no assessment: the run ends without a reply, and the person hears once', async () => {
    const { report, runId } = await newRun('Reports page is blank');
    const ask = step(await w.run(runId), 'ask').dispatchId as string;
    await w.fakeAgentReply(ask, 'I had a look.');
    await w.settle();
    await w.services.background.settle();
    const run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'ask').output).toMatchObject({ unassessed: true });
    expect(step(run, 'reply').output.sent).not.toBe(true);
    expect(tracker.reports.get(report.id)?.messages).toEqual([]);
    const notes = await unlanded(runId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'needs_you' });
    expect(notes[0]?.text).toContain(`#${report.number}`);
  });

  it('a test run (Try it) that fails tells nobody', async () => {
    const mara = await access(IDS.mara);
    const at = w.now().toISOString();
    const open = tracker.add({ title: 'Tried on this one', created_at: at, updated_at: at });
    const report = await sampleReport(w.services, mara, rv.automationId, open.id);
    const { runId } = await w.ok(IDS.mara, runAutomationNow, {
      automationId: rv.automationId,
      test: true,
      sample: { reportId: open.id },
      sampleReport: report,
    });
    await w.settle();
    const id = runId as string;
    expect((await w.run(id)).test).toBe(true);
    const ask = step(await w.run(id), 'ask').dispatchId as string;
    await w.services.db
      .update(dispatches)
      .set({ state: 'failed', error: 'The agent couldn’t start.', finishedAt: w.now() })
      .where(eq(dispatches.id, ask));
    await w.settle();
    expect((await w.run(id)).status).toBe('failed');
    expect(await unlanded(id)).toEqual([]);
    // The report it tried is new to the poller too: its run starts now and is stopped after the test, so no later
    // test finds another customer waiting.
    await poll();
  });
});

describe('the sweep behind a run’s end (TA-61)', () => {
  it('pages through every run whose notice was lost, however many finished runs need none', async () => {
    const lost = () =>
      w.services.db
        .select({ key: notifications.dedupKey })
        .from(notifications)
        .where(sql`${notifications.dedupKey} like 'tracker_unlanded:%'`);
    const before = await lost();
    expect(before.length).toBeGreaterThanOrEqual(2);
    await w.services.db.delete(notifications).where(sql`${notifications.dedupKey} like 'tracker_unlanded:%'`);
    w.advance(2 * 60_000);
    const { resendUnlanded } = await import('./unlanded');
    // One run a page: it still reaches them all.
    expect(await resendUnlanded(w.services, 1)).toBe(before.length);
    await w.services.background.settle();
    expect((await lost()).map((n) => n.key).sort()).toEqual(before.map((n) => n.key).sort());
  });
});

async function waitCall(dispatchId: string, threadId: string, timeoutMs = 3_600_000) {
  const res = await callTool(
    w.services,
    { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
    'connection_call',
    {
      connection: 't3',
      tool: 't3_thread_wait',
      arguments: { threadId, untilDelegatedWorkSettled: true, timeoutMs },
    },
  );
  expect(res.isError).not.toBe(true);
  const out = res.structuredContent as { status: string; content?: string; message?: string };
  expect(out.status).toBe('ok');
  return JSON.parse(out.content ?? '{}') as Record<string, unknown>;
}

/** The fix turn at work (claimed by a runner), its T3 Code thread still at work. */
async function fixAtWork(title: string) {
  const fix = await toFix(title);
  await w.services.db
    .update(dispatches)
    .set({ state: 'running', claimedAt: w.now() })
    .where(eq(dispatches.id, fix.fixTurn));
  const thread = rv.t3.threads.get(fix.fixThread);
  if (!thread) throw new Error('no fix thread');
  thread.status = 'running';
  return fix;
}

describe('a step’s turn hands its T3 Code wait to Whombat while another customer waits', () => {
  it('nobody waiting: the wait goes to T3 Code, cut to fit a call', async () => {
    const { fixTurn, fixThread } = await fixAtWork('Export stops at 100 rows');
    const answer = await waitCall(fixTurn, fixThread);
    expect(answer).toMatchObject({ timedOut: true });
    expect(answer.handedToWhombat).toBeUndefined();
    const waits = rv.t3.calls.filter((c) => c.name === 't3_thread_wait' && c.args.threadId === fixThread);
    expect(waits.at(-1)?.args.timeoutMs).toBe(STEP_WAIT_SLICE_MS);
    expect(STEP_WAIT_SLICE_MS).toBeLessThan(CONNECTION_CALL_DEADLINE_MS);
    const [turn] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, fixTurn));
    expect(turn?.waitsOn).toBeNull();
  });

  it('an update waits for running work: the turn hands its wait over, so the update needn’t wait for the fix', async () => {
    const { fixTurn, fixThread } = await fixAtWork('Licence page shows last year');
    w.services.maintenance.noteUpdateWaits(w.now());
    try {
      const answer = await waitCall(fixTurn, fixThread);
      expect(answer).toMatchObject({ timedOut: true, handedToWhombat: true, next: 'end_turn' });
      const [handed] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, fixTurn));
      expect(handed?.waitsOn).toMatchObject({ connectionId: rv.t3Id, threadId: fixThread });
    } finally {
      // The update's question counts for a while only: later turns wait as before.
      w.advance(UPDATE_WAITS_MS + 1_000);
    }
    expect(w.services.maintenance.updateWaits(w.now())).toBe(false);
  });

  it('another report queued: the turn ends, the step waits for the thread, then a new turn finishes it', async () => {
    const { runId, fixTurn, fixThread, branch } = await fixAtWork('Blueprint list is empty');
    // Another customer's report arrives: its assessment turn waits for the one outsiders' profile.
    const other = await newRun('Device page shows the wrong owner');
    expect(step(await w.run(other.runId), 'ask').state).toBe('waiting');
    const answer = await waitCall(fixTurn, fixThread);
    expect(answer).toMatchObject({ timedOut: true, handedToWhombat: true, next: 'end_turn' });
    const [handed] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, fixTurn));
    expect(handed?.waitsOn).toMatchObject({ connectionId: rv.t3Id, threadId: fixThread, settled: true });
    // Nothing more runs in the turn that handed over: another call hears it ended, and T3 Code isn't asked.
    const asked = rv.t3.calls.length;
    const again = await callTool(
      w.services,
      { dispatchId: fixTurn, agentId: IDS.dusty, burrowId: w.burrowId },
      'connection_call',
      { connection: 't3', tool: 't3_thread_wait', arguments: { threadId: fixThread, timeoutMs: 25_000 } },
    );
    expect(again.isError).toBe(true);
    expect(rv.t3.calls.length).toBe(asked);
    // The turn ends with a short line; the step goes on waiting, for the thread now.
    await w.fakeAgentReply(fixTurn, 'T3 Code is still working on the fix.');
    await w.settle();
    let fix = step(await w.run(runId), 'fix');
    expect(fix.state).toBe('waiting');
    expect(fix.dispatchId).toBe(fixTurn);
    // What the handed turn used still counts for the run's limits.
    await w.services.db
      .update(dispatches)
      .set({ usage: { inputTokens: 5000, outputTokens: 100 } })
      .where(eq(dispatches.id, fixTurn));
    // The thread finishes: the step's next turn is queued, in reply to the same request, with a line on the thread.
    rv.t3.finish(
      fixThread,
      `A failing test first, then the fix; its review approved it and ${branch} was pushed.`,
    );
    w.advance(30_000);
    await w.settle();
    fix = step(await w.run(runId), 'fix');
    expect(fix.state).toBe('waiting');
    expect(fix.dispatchId).not.toBe(fixTurn);
    const [next] = await w.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, fix.dispatchId as string));
    expect(next).toMatchObject({ state: 'queued', messageId: handed?.messageId, waitsOn: null });
    expect(next?.onBehalfOfAccountId).toBeNull();
    expect(await runTokens(w.services.db, runId)).toBeGreaterThanOrEqual(5100);
    const { dispatchInstructions } = await import('../automations/workspace');
    const told = await dispatchInstructions(w.services.db, next?.id as string);
    expect(told).toContain(fixThread);
    expect(told).toContain('t3_thread_read');
    // Only what the new turn says is the step's result.
    await w.fakePush(REPO, branch, 'Show the blueprints again');
    await w.fakeAgentReply(next?.id as string, `The fix is in and ${branch} was pushed.`);
    await w.settle();
    fix = step(await w.run(runId), 'fix');
    expect(fix.state).toBe('succeeded');
    expect((fix.output as { reply?: string }).reply).toBe(`The fix is in and ${branch} was pushed.`);
    expect((fix.output as { text?: string }).text).not.toContain('still working');
    expect(step(await w.run(runId), 'review').state).toBe('waiting');
  });

  it('a handed turn that fails winding down, or doesn’t end, still leaves the step waiting for its thread', async () => {
    for (const ending of ['fails', 'lingers'] as const) {
      const { runId, fixTurn, fixThread } = await fixAtWork(`Labels print blank (${ending})`);
      await newRun(`Battery report is empty (${ending})`);
      expect(await waitCall(fixTurn, fixThread)).toMatchObject({ handedToWhombat: true });
      if (ending === 'fails') {
        // Its last line is refused, so the runner reports it failed: not queued again, no failure message (Try
        // again would start the work twice), and the step waits for its thread all the same.
        await w.services.runtime.finalize(fixTurn, {
          outcome: 'failed',
          error: 'The answer could not be posted to the conversation.',
        });
        await w.settle();
        const [failed] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, fixTurn));
        expect(failed).toMatchObject({ state: 'failed', failure: null });
      } else {
        // It keeps going after the hand-over: Whombat stops it, and the wait carries on.
        w.advance(3 * 60_000);
        await w.settle();
        const [stopped] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, fixTurn));
        expect(stopped).toMatchObject({ state: 'cancelled', error: 'handed_over' });
      }
      await w.settle();
      expect(step(await w.run(runId), 'fix')).toMatchObject({ state: 'waiting', dispatchId: fixTurn });
      rv.t3.finish(fixThread, 'A failing test first, then the fix; its review approved it.');
      w.advance(30_000);
      await w.settle();
      const fix = step(await w.run(runId), 'fix');
      expect(fix.state).toBe('waiting');
      expect(fix.dispatchId).not.toBe(fixTurn);
    }
  });

  it('fixes at work hold no place: the next customer’s report starts and its turn waits only for the profile', async () => {
    const titles = ['Exports drop their header', 'Device page stays blank', 'Search finds nothing'];
    expect(titles.length).toBe(FIXES_AT_ONCE);
    for (const title of titles) await fixAtWork(title);
    const next = await newRun('Users can’t sign in after an update');
    const run = await w.run(next.runId);
    expect(run.status).not.toBe('queued');
    expect(step(run, 'ask').state).toBe('waiting');
  });

  it('one more fix waits while the most are at work, and starts once one of them ends', async () => {
    // A new day: the fixes the tests before started today don't count toward the automation's daily limit.
    w.advance(25 * 60 * 60_000);
    const titles = ['Clock drifts on kiosks', 'Wallpaper resets at login', 'Fonts look blurry on the kiosk'];
    expect(titles.length).toBe(FIXES_AT_ONCE);
    const first = await fixAtWork(titles[0] as string);
    for (const title of titles.slice(1)) await fixAtWork(title);
    const waiting = await newRun('Printers vanish from the list');
    let run = await assess(waiting.runId, bug());
    expect(step(run, 'fix')).toMatchObject({ state: 'pending', inputSummary: FIX_WAITS_WORDS });
    expect(run.status).not.toBe('queued');
    // One fix ends: a minute later the waiting one starts.
    const [firstRun] = await w.services.db
      .select({ number: automationRuns.number })
      .from(automationRuns)
      .where(eq(automationRuns.id, first.runId));
    await w.ok(IDS.mara, controlAutomationRun, { number: firstRun?.number as number, action: 'cancel' });
    w.advance(61_000);
    await w.settle();
    run = await w.run(waiting.runId);
    expect(step(run, 'fix').state).toBe('waiting');
  });

  it('the step’s time counts from its first turn: a thread that never finishes fails it in time', async () => {
    const { runId, fixTurn, fixThread } = await fixAtWork('Reports page times out');
    await newRun('Nest settings won’t save');
    expect(await waitCall(fixTurn, fixThread)).toMatchObject({ handedToWhombat: true });
    await w.fakeAgentReply(fixTurn, 'T3 Code is still working on the fix.');
    await w.settle();
    expect(step(await w.run(runId), 'fix').state).toBe('waiting');
    w.advance(24 * 60 * 60_000);
    await w.settle();
    const fix = step(await w.run(runId), 'fix');
    expect(fix.state).not.toBe('waiting');
    expect(fix.error).toContain('in time');
  });
});
