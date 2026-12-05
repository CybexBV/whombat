/**
 * Replying to a tracker report's customer and hearing them back (docs/decisions/report-trackers.md TA-25…TA-28, TA-31,
 * TA-70) on a real database, with the FakeTracker installations, FakeGitHub and FAKE AGENTS of
 * `testing/replies-world.ts`: the `tracker_reply` step (Can sends it signed with the status, Asks waits on a card with
 * exactly what is sent, a reply with something to check and a test run's always ask, No and an empty reply skip), the
 * customer's answers (a reply starts a run in the report's thread, also one deeper than a cycle reads) and an answer on
 * a report whose fix is under way or live.
 */
import type { AutomationRun } from '@whombat/core';
import { asc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { deleteAutomation, runAutomationNow, setAutomationKeys } from '../automations/commands';
import { sampleReport } from '../automations/routes';
import { loadRunRow } from '../automations/store';
import { decideApproval } from '../commands/approvals';
import { pullRequests, trackerItems } from '../db/schema/index';
import {
  bug,
  DEV_HOST,
  hasLine,
  IDS,
  quotedLines,
  REPO,
  step,
  useTrackerReplies,
} from './testing/replies-world';

const tr = useTrackerReplies();
const {
  w,
  dev,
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
} = tr;

describe('the reply step (TA-25…TA-28)', () => {
  it('sends the reply signed with the status at Can, and says so in the thread', async () => {
    const id = await recipe(tr.devId);
    expect(await poll(tr.devId)).toMatchObject({ baseline: true });
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Saving a blueprint fails' });
    const posts = dev.posts.length;
    const done = await assess(run.id, bug());
    expect(done.status).toBe('succeeded');
    const message = `${bug().reply}\n\n${tr.signature}`;
    expect(step(done, 'reply')).toMatchObject({
      state: 'succeeded',
      output: {
        sent: true,
        connectionId: tr.devId,
        connection: 'Acme dev',
        reportId: report.id,
        number: report.number,
        message,
        status: 'investigating',
      },
    });
    const sent = dev.posts.slice(posts).filter((p) => p.body.message !== undefined);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ message, status: 'investigating' });
    expect(dev.reports.get(report.id)?.status).toBe('investigating');
    const lines = (await thread(run.id)).map((m) => m.text);
    expect(hasLine(lines, 'Replied to the customer', `#${report.number}`, quotedLines(message))).toBe(true);

    // Whombat's own reply and status aren't the customer's: polling again starts nothing.
    const runs = (await w.runs(id)).length;
    await poll(tr.devId);
    expect((await w.runs(id)).length).toBe(runs);

    // A reply that asks something: “Needs information”.
    const asked = await reportRun(id, dev, tr.devId, { title: 'Which blueprint?' });
    const after = await assess(
      asked.run.id,
      bug({ kind: 'question', reply: 'Which blueprint were you saving when it failed?', replyAsks: true }),
    );
    expect(step(after, 'reply').output).toMatchObject({ sent: true, status: 'needs_information' });
    expect(dev.reports.get(asked.report.id)?.status).toBe('needs_information');

    // A question the reply answers fully: nothing written back as “Needs information”, and the report closes (TA-54).
    const answered = await reportRun(id, dev, tr.devId, { title: 'Where do Authentik users come from?' });
    const closed = await assess(
      answered.run.id,
      bug({
        kind: 'question',
        recommends: 'nothing',
        reply: 'They get an account when they first sign in through a mapped group.',
        closes: true,
      }),
    );
    expect(step(closed, 'reply').output).toMatchObject({ sent: true, status: 'closed' });
    expect(dev.reports.get(answered.report.id)?.status).toBe('closed');
    expect(step(closed, 'write_back')).toMatchObject({ state: 'skipped' });
    expect(dev.reports.get(answered.report.id)?.assessment ?? null).toBeNull();
    // The same without the agent's flag: an answered question asking nothing back is finished all the same.
    const plain = await reportRun(id, dev, tr.devId, { title: 'Can I rename a blueprint?' });
    const renamed = await assess(
      plain.run.id,
      bug({ kind: 'question', recommends: 'nothing', reply: 'Yes: open it and change its name at the top.' }),
    );
    expect(step(renamed, 'reply').output).toMatchObject({ sent: true, status: 'closed' });
    // A report waiting for its fix's release closes only when the customer calls it solved (TA-157).
    const waiting = await reportRun(id, dev, tr.devId, {
      title: 'Pairing code unreadable',
      status: 'awaiting_release',
    });
    const asked2 = await assess(
      waiting.run.id,
      bug({
        kind: 'question',
        recommends: 'nothing',
        reply: 'It comes with the next update of the software.',
      }),
    );
    expect(step(asked2, 'reply').output).toMatchObject({ sent: true, status: null });
    expect(dev.reports.get(waiting.report.id)?.status).toBe('awaiting_release');
    const solved = await reportRun(id, dev, tr.devId, {
      title: 'Kiosk text cut off',
      status: 'awaiting_release',
    });
    const thanked = await assess(
      solved.run.id,
      bug({
        recommends: 'nothing',
        reply: 'Good to hear it works now. We’re closing this report.',
        closes: true,
      }),
    );
    expect(step(thanked, 'reply').output).toMatchObject({ sent: true, status: 'closed' });
    expect(dev.reports.get(solved.report.id)?.status).toBe('closed');

    // A repeat of the same organization's open report is linked to it, the tracker way (TA-54).
    const original = await reportRun(id, dev, tr.devId, { title: 'Exports drop the last row' });
    await assess(original.run.id, bug());
    const repeat = await reportRun(id, dev, tr.devId, { title: 'Last row missing from my export' });
    const linked = await assess(
      repeat.run.id,
      bug({
        kind: 'duplicate',
        recommends: 'nothing',
        duplicateOf: original.report.number,
        reply: 'Thanks! Someone else reported this too; we tell you here as soon as it is fixed.',
        closes: true,
      }),
    );
    expect(step(linked, 'reply').output).toMatchObject({ sent: true, status: 'duplicate' });
    expect(dev.reports.get(repeat.report.id)).toMatchObject({
      status: 'duplicate',
      duplicate_of: original.report.id,
    });

    // Nothing to say: skipped with why.
    const quiet = await reportRun(id, dev, tr.devId, { title: 'Thank you!' });
    const skipped = step(await assess(quiet.run.id, bug({ kind: 'not_a_bug', reply: '' })), 'reply');
    expect(skipped).toMatchObject({
      state: 'skipped',
      output: { sent: false, reason: expect.stringContaining('Nothing to send') },
    });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('asks a person with exactly what is sent when its key asks, when the reply needs a look, and in a test run', async () => {
    const id = await recipe(tr.devId);
    await poll(tr.devId);
    // The recipe got “Reply to customers” at Can for its connection (TA-27).
    await w.ok(IDS.mara, setAutomationKeys, {
      automationId: id,
      grants: [
        { keyId: 'report.update', tier: 'can', connections: [tr.devId] },
        { keyId: 'report.reply', tier: 'ask', connections: [tr.devId] },
      ],
    });
    const asks = await reportRun(id, dev, tr.devId, { title: 'Asks first' });
    let now = await assess(asks.run.id, bug());
    const message = `${bug().reply}\n\n${tr.signature}`;
    const waiting = step(now, 'reply');
    expect(waiting.state).toBe('waiting');
    const first = await card(waiting.approvalId as string);
    expect(first.approval.title).toBe(`Reply to the customer of Acme dev #${asks.report.number}`);
    expect(first.approval.whatHappens[0]).toContain(`#${asks.report.number} to “Investigating”`);
    expect(first.approval.whatHappens.slice(1)).toEqual([bug().reply, tr.signature]);
    // The card's message quotes exactly what the customer would get.
    expect(first.text).toContain(quotedLines(message));
    const posts = dev.posts.length;
    await w.ok(IDS.mara, decideApproval, { number: first.approval.number, decision: 'approve' });
    await w.settle();
    now = await w.run(asks.run.id);
    expect(step(now, 'reply')).toMatchObject({ state: 'succeeded', output: { sent: true, message } });
    expect(dev.posts.length).toBe(posts + 1);

    // A reply with something a customer mustn't read waits for a yes even at Can, and the card says why.
    await w.ok(IDS.mara, setAutomationKeys, {
      automationId: id,
      grants: [
        { keyId: 'report.update', tier: 'can', connections: [tr.devId] },
        { keyId: 'report.reply', tier: 'can', connections: [tr.devId] },
      ],
    });
    const risky = await reportRun(id, dev, tr.devId, { title: 'Needs a look' });
    now = await assess(risky.run.id, bug({ reply: 'We fixed it in PR #52 and it ships soon.' }));
    const look = await card(step(now, 'reply').approvalId as string);
    expect(look.approval.whatHappens[0]).toContain('pull request');
    await w.ok(IDS.mara, decideApproval, { number: look.approval.number, decision: 'decline' });
    await w.settle();
    expect(step(await w.run(risky.run.id), 'reply')).toMatchObject({
      state: 'skipped',
      output: {
        sent: false,
        reason: expect.stringContaining(
          `Mara declined replying to the customer of Acme dev #${risky.report.number}`,
        ),
      },
    });
    expect(dev.reports.get(risky.report.id)?.messages ?? []).toEqual([]);

    // No: skipped with why, nothing sent.
    await w.ok(IDS.mara, setAutomationKeys, {
      automationId: id,
      grants: [
        { keyId: 'report.update', tier: 'can', connections: [tr.devId] },
        { keyId: 'report.reply', tier: 'cannot', connections: [tr.devId] },
      ],
    });
    const no = await reportRun(id, dev, tr.devId, { title: 'Not allowed' });
    const refused = step(await assess(no.run.id, bug()), 'reply');
    expect(refused.state).toBe('skipped');
    expect(String(refused.output.reason)).toContain('Reply to customers');
    expect(dev.reports.get(no.report.id)?.messages ?? []).toEqual([]);

    // A test run's reply always asks (TA-28).
    await w.ok(IDS.mara, setAutomationKeys, {
      automationId: id,
      grants: [
        { keyId: 'report.update', tier: 'can', connections: [tr.devId] },
        { keyId: 'report.reply', tier: 'can', connections: [tr.devId] },
      ],
    });
    const sample = file(dev, { title: 'Try me' });
    const { runId } = await w.ok(IDS.mara, runAutomationNow, {
      automationId: id,
      test: true,
      sample: { reportId: sample.id },
      sampleReport: await sampleReport(w.services, await access(IDS.mara), id, sample.id),
    });
    await w.settle();
    const tried = await assess(runId as string, bug());
    const test = await card(step(tried, 'reply').approvalId as string);
    expect(test.approval.whatHappens[0]).toContain('test run');
    expect(dev.reports.get(sample.id)?.messages ?? []).toEqual([]);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('the customer writes back (TA-31)', () => {
  it('starts a run in the report’s thread with what they wrote; history starts nothing', async () => {
    const id = await recipe(tr.devId);
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Rollout never finishes' });
    await assess(
      run.id,
      bug({ kind: 'question', reply: 'Which devices does it happen on?', replyAsks: true }),
    );
    // Newer reports push it down the list: the poller reads as far as the lowest report it watches (TA-31).
    file(dev, { title: 'Newer one' });
    file(dev, { title: 'Newest one' });
    await poll(tr.devId);
    for (const r of (await w.runs(id)).slice(-2)) await assess(r.id, bug({ reply: '' }));
    const runs = (await w.runs(id)).length;
    dev.pageSize = 1;

    dev.reporterWrites(report.id, 'It stops at 40% on Lab PC 1 and Lab PC 2.');
    await poll(tr.devId);
    dev.pageSize = 50;
    const all = await w.runs(id);
    expect(all.length).toBe(runs + 1);
    const answer = all.at(-1) as AutomationRun;
    expect(answer.trigger.summary).toContain(`Acme dev #${report.number}`);
    expect(answer.trigger.summary).toContain('It stops at 40% on Lab PC 1 and Lab PC 2.');
    const row = await loadRunRow(w.services.db, answer.id);
    expect(row.threadRootId).toBe((await loadRunRow(w.services.db, run.id)).threadRootId);
    expect(row.scope).toMatchObject({
      kind: 'tracker',
      event: 'reporter_replied',
      reportId: report.id,
      number: report.number,
      host: DEV_HOST,
    });
    // The signed event names no customer words.
    const { events } = await import('../db/schema/index');
    const [signed] = await w.services.db
      .select()
      .from(events)
      .where(eq(events.type, 'tracker.reporter_replied'))
      .orderBy(asc(events.seq));
    expect(JSON.stringify(signed?.payload)).not.toContain('Lab PC');

    // Still happening: another run, in the same thread.
    await assess(answer.id, bug({ reply: 'Thanks, that helps. We are looking into it.' }));
    dev.reporterWrites(report.id, 'This still happens. Please investigate again.', 'new');
    await poll(tr.devId);
    const again = (await w.runs(id)).at(-1) as AutomationRun;
    expect(again.trigger.summary).toMatch(/^The customer says it still happens on Acme dev #\d+ /);
    expect((await loadRunRow(w.services.db, again.id)).threadRootId).toBe(row.threadRootId);
    await assess(again.id, bug({ reply: '' }));

    // A report first seen now (from before this version): its baseline, nothing fires.
    await w.services.db
      .update(trackerItems)
      .set({ seenStatus: null, seenUpdatedAt: null, seenReporterMessages: null, seenReporterAt: null })
      .where(eq(trackerItems.externalId, report.id));
    dev.reporterWrites(report.id, 'Any news?');
    const before = (await w.runs(id)).length;
    await poll(tr.devId);
    expect((await w.runs(id)).length).toBe(before);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('a customer’s answer on a report being fixed (TA-70)', () => {
  const latest = async (id: string) => (await w.runs(id)).at(-1) as AutomationRun;

  it('doesn’t start a second fix while one is under way, nor ask again after it went live; “Still happening” does', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Battery level shows 0%' });
    await assess(run.id, bug());
    // The fix is approved and at work.
    const { approval } = await card(step(await w.run(run.id), 'approve').approvalId as string);
    await w.ok(IDS.mara, decideApproval, { number: approval.number, decision: 'approve' });
    await w.settle();
    expect(step(await w.run(run.id), 'fix').state).toBe('waiting');

    // “Any news?” meanwhile: answered, and no second fix or card.
    dev.reporterWrites(report.id, 'Any news on this?');
    await poll(tr.devId);
    let answer = await latest(id);
    expect(answer.id).not.toBe(run.id);
    answer = await assess(answer.id, bug({ reply: 'We are working on it and will let you know.' }));
    expect(step(answer, 'worth_fixing').output).toMatchObject({ result: false });
    expect(step(answer, 'approve').approvalId ?? null).toBeNull();
    expect(step(answer, 'fix').state).toBe('skipped');

    // The first fix lands and goes live.
    const branch = `feat/${(await loadRunRow(w.services.db, run.id)).scope.ref as string}`;
    await w.fakePush(REPO, branch, 'Show the battery level again');
    await w.fakeAgentReply(step(await w.run(run.id), 'fix').dispatchId as string, 'Fixed.');
    await w.settle();
    await w.fakeAgentReply(
      step(await w.run(run.id), 'review').dispatchId as string,
      'Approve: a test covers it.',
    );
    await w.settle();
    const [pr] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.branch, branch));
    await merge(pr?.number as number);
    await follow();
    await deploy(dev, '0.1.193');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');

    // “Works, thanks”, typed: no card for a bug that needs nothing new.
    dev.reporterWrites(report.id, 'Works now, thanks!');
    await poll(tr.devId);
    answer = await assess((await latest(id)).id, bug({ recommends: 'nothing', reply: 'Glad it works.' }));
    expect(step(answer, 'worth_fixing').output).toMatchObject({ result: false });
    expect(step(answer, 'approve').approvalId ?? null).toBeNull();

    // “Still happening” reopens it: the fix chain goes on (here, its card).
    dev.reporterWrites(report.id, 'It is back after the update.', 'new');
    await poll(tr.devId);
    answer = await assess((await latest(id)).id, bug());
    expect(step(answer, 'worth_fixing').output).toMatchObject({ result: true });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('doesn’t try again by itself after an earlier fix didn’t land: that one waits for the person', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Sound stops after sleep' });
    await assess(run.id, bug());
    const { approval } = await card(step(await w.run(run.id), 'approve').approvalId as string);
    await w.ok(IDS.mara, decideApproval, { number: approval.number, decision: 'approve' });
    await w.settle();
    const branch = `feat/${(await loadRunRow(w.services.db, run.id)).scope.ref as string}`;
    await w.fakePush(REPO, branch, 'Keep sound after sleep');
    await w.fakeAgentReply(
      step(await w.run(run.id), 'fix').dispatchId as string,
      'Pushed, but see the review.',
    );
    await w.settle();
    await w.fakeAgentReply(
      step(await w.run(run.id), 'review').dispatchId as string,
      'Changes needed: the test passes on main too.',
    );
    await w.settle();
    expect(step(await w.run(run.id), 'pr').state).not.toBe('succeeded');

    dev.reporterWrites(report.id, 'Any news on the sound?');
    await poll(tr.devId);
    const answer = await assess(
      ((await w.runs(id)).at(-1) as AutomationRun).id,
      bug({ reply: 'We are still looking into it.' }),
    );
    expect(step(answer, 'worth_fixing').output).toMatchObject({ result: false });
    expect(step(answer, 'approve').approvalId ?? null).toBeNull();
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('holds a second fix decision while the first one waits on its card', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Clock shows the wrong time zone' });
    await assess(run.id, bug());
    // The first run decided to fix it and waits for the person's yes.
    expect(step(await w.run(run.id), 'approve').state).toBe('waiting');
    dev.reporterWrites(report.id, 'Is there any news?');
    await poll(tr.devId);
    const answer = await assess(
      ((await w.runs(id)).at(-1) as AutomationRun).id,
      bug({ reply: 'We are working on it.' }),
    );
    expect(step(answer, 'worth_fixing').output).toMatchObject({ result: false });
    expect(step(answer, 'approve').approvalId ?? null).toBeNull();
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a newer fix that didn’t land counts, not an older one that went live', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Volume resets at login' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    await merge(pr.number);
    await follow();
    await deploy(dev, '0.1.194');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');

    // A further problem, typed: a second fix is made, and no review approves it.
    dev.reporterWrites(report.id, 'Now the volume resets after sleep too.');
    await poll(tr.devId);
    const second = await assess(((await w.runs(id)).at(-1) as AutomationRun).id, bug());
    expect(step(second, 'worth_fixing').output).toMatchObject({ result: true });
    const { approval } = await card(step(second, 'approve').approvalId as string);
    await w.ok(IDS.mara, decideApproval, { number: approval.number, decision: 'approve' });
    await w.settle();
    const branch = `feat/${(await loadRunRow(w.services.db, second.id)).scope.ref as string}`;
    await w.fakePush(REPO, branch, 'Keep the volume after sleep');
    await w.fakeAgentReply(step(await w.run(second.id), 'fix').dispatchId as string, 'Pushed.');
    await w.settle();
    await w.fakeAgentReply(
      step(await w.run(second.id), 'review').dispatchId as string,
      'Changes needed: it breaks the login volume.',
    );
    await w.settle();

    // Another answer: the newer attempt didn't land, so it waits for the person — no third fix by itself.
    dev.reporterWrites(report.id, 'Any news about the sleep problem?');
    await poll(tr.devId);
    const third = await assess(((await w.runs(id)).at(-1) as AutomationRun).id, bug());
    expect(step(third, 'worth_fixing').output).toMatchObject({ result: false });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('after “Still happening” that brought no fix, a typed answer is judged by the landed fix, not held as unlanded', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Bluetooth mouse lags' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    await merge(pr.number);
    await follow();
    await deploy(dev, '0.1.195');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');
    // “Still happening”, but what still happens isn't clear yet: no fix, a question back.
    dev.reporterWrites(report.id, 'Still happening.', 'new');
    await poll(tr.devId);
    await assess(
      ((await w.runs(id)).at(-1) as AutomationRun).id,
      bug({ kind: 'unclear', recommends: 'nothing', reply: 'Which mouse is it?', replyAsks: true }),
    );
    // A typed answer that calls for no change: held, as its fix landed — not “waits for you”.
    dev.reporterWrites(report.id, 'A Logitech one.');
    await poll(tr.devId);
    const answer = await assess(
      ((await w.runs(id)).at(-1) as AutomationRun).id,
      bug({ recommends: 'nothing', reply: 'Thanks, we are looking at it.' }),
    );
    expect(step(answer, 'worth_fixing').output).toMatchObject({ result: false });
    expect(JSON.stringify(step(answer, 'worth_fixing').output)).not.toContain('waits for you');
    // One that calls for a change goes on.
    dev.reporterWrites(report.id, 'It lags only on battery.');
    await poll(tr.devId);
    const next = await assess(((await w.runs(id)).at(-1) as AutomationRun).id, bug());
    expect(step(next, 'worth_fixing').output).toMatchObject({ result: true });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('a watched report deeper than a cycle reads (TA-31)', () => {
  it('is read on its own, so the customer’s answer there starts a run', async () => {
    const id = await recipe(tr.devId);
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Printers vanish after a reboot' });
    await assess(
      run.id,
      bug({ kind: 'question', reply: 'Which printers does it happen with?', replyAsks: true }),
    );
    // Seven newer reports, one to a page: the watched one sits past the pages a cycle reads.
    for (let i = 0; i < 7; i++) file(dev, { title: `A newer report ${i + 1}` });
    await poll(tr.devId);
    dev.pageSize = 1;
    const replied = async () =>
      (await w.runs(id)).filter((r) =>
        (r as AutomationRun & { trigger: { event?: string } }).trigger.summary?.includes('wrote back'),
      );
    try {
      dev.reporterWrites(report.id, 'The HP printers in room 12.');
      // The deeper ones are read ten a cycle in turn (more watched reports, more cycles until its turn).
      for (let i = 0; i < 8 && !(await replied()).length; i++) await poll(tr.devId);
    } finally {
      dev.pageSize = 50;
    }
    expect((await replied()).length).toBeGreaterThanOrEqual(1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});
