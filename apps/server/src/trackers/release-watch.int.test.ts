/**
 * A chosen reporter's production release followed after it started (docs/decisions/report-trackers.md TA-135…TA-140) on
 * a real database, with the FakeTracker installations, FakeGitHub, FAKE AGENTS and stand-in T3 Code of
 * `testing/replies-world.ts`: a stopped release that goes again (three tries at most), a release thread settled once
 * replaced or live, a fix to what has a release of its own, a release that couldn't start, a quiet or slow thread, a
 * merge development doesn't run, and `releaseFor "*"`.
 */
import { eq, like } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { deleteAutomation } from '../automations/commands';
import { catalogConnections, notifications, trackerFixes } from '../db/schema/index';
import { T3_SETTLE_QUIET_MS } from '../t3code/settle';
import {
  RELEASE_DEV_GRACE_MS,
  RELEASE_LAST_RETRY_MS,
  RELEASE_NUDGE_ANSWER_MS,
  RELEASE_QUIET_MS,
  RELEASE_SAME_RETRY_MS,
  RELEASE_SLOW_MS,
  RELEASE_START_RETRY_MS,
} from './release';
import { bug, IDS, REPO, useReleases, useTrackerReplies } from './testing/replies-world';

const tr = useTrackerReplies();
const rel = useReleases(tr);
const { w, dev, prod, fake, poll, follow, recipe, assess, thread, reportRun, fixIt, merge, deploy, fixRow } =
  tr;
const { launches, releasing } = rel;

describe('a chosen reporter’s release that stopped or went quiet', () => {
  it('a stopped release goes again for a newer development revision, or for the same one hours later; three at most', async () => {
    const { id, report, run, posts, fix, threadId } = await releasing('Reports lose their filter', '0.1.185');
    const before = launches().length;
    rel.t3.finish(threadId, 'Stopped: the runtime version wasn’t raised.');
    await follow();
    const first = await fixRow(report.id);
    expect(first?.release).toMatchObject({ stoppedAt: expect.any(String) });
    // Development still runs the same revision: nothing starts for now.
    await follow();
    expect(launches()).toHaveLength(before);
    // Someone mended it and development runs a newer revision with the fix: the release goes again, for that one.
    const revision = await deploy(dev, '0.1.186', 'development');
    await follow();
    expect(launches()).toHaveLength(before + 1);
    expect(String(launches().at(-1)?.args.message)).toContain(revision);
    const second = await fixRow(report.id);
    expect(second).toMatchObject({ state: 'development', developmentVersion: '0.1.186' });
    expect(second?.release).toMatchObject({ revision, attempt: 2 });
    expect(second?.release?.stoppedAt).toBeUndefined();
    expect((await thread(run.id)).some((m) => m.text.includes('trying the production release again'))).toBe(
      true,
    );
    // Stopped for something mended outside the code (the person decided). Unrelated merges reaching development don't
    // use up the last try at once: it goes half a day after the stop, for what development runs then.
    rel.t3.finish(second?.release?.threadId as string, 'Stopped: a check needs John to decide.');
    await follow();
    const later = await deploy(dev, '0.1.187', 'development');
    await follow();
    await follow();
    w.advance(RELEASE_SAME_RETRY_MS);
    await follow();
    expect(launches()).toHaveLength(before + 1);
    w.advance(RELEASE_LAST_RETRY_MS - RELEASE_SAME_RETRY_MS);
    await follow();
    expect(launches()).toHaveLength(before + 2);
    const third = await fixRow(report.id);
    expect(third?.release).toMatchObject({ revision: later, attempt: 3 });
    // A third stop starts nothing more, however development moves.
    rel.t3.finish(third?.release?.threadId as string, 'Stopped: beta didn’t become healthy.');
    await follow();
    await deploy(dev, '0.1.188', 'development');
    await follow();
    w.advance(RELEASE_SAME_RETRY_MS);
    await follow();
    expect(launches()).toHaveLength(before + 2);
    await w.services.background.settle();
    const inbox = await w.services.db
      .select()
      .from(notifications)
      .where(like(notifications.dedupKey, `tracker_release:${fix?.id}:%`));
    expect(inbox).toHaveLength(3);
    // The customer heard once that it comes with the next update; production running it still tells them it's live.
    expect(prod.posts.slice(posts).filter((p) => p.body.status === 'awaiting_release')).toHaveLength(1);
    await deploy(prod, '0.1.188', 'production');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a release thread is settled in T3 Code once a newer try replaced it, or its fix is live, and it was quiet two hours', async () => {
    rel.t3.clock = () => w.now();
    const { id, report, threadId } = await releasing('Totals round down', '0.1.210');
    rel.t3.finish(threadId, 'Stopped: beta didn’t become healthy.');
    await follow();
    // Someone mended it: development runs a newer revision with the fix, and the release goes again in a new thread.
    await deploy(dev, '0.1.211', 'development');
    await follow();
    const second = await fixRow(report.id);
    const next = second?.release?.threadId as string;
    expect(next).toBeTruthy();
    expect(next).not.toBe(threadId);
    expect(second?.release?.earlier).toEqual([expect.objectContaining({ threadId })]);
    // The replaced thread is settled only once it has been quiet two hours: settling stops what it left running.
    await follow();
    expect(rel.t3.threads.get(threadId)?.settled).toBe(false);
    w.advance(T3_SETTLE_QUIET_MS);
    await follow();
    expect(rel.t3.threads.get(threadId)?.settled).toBe(true);
    expect((await fixRow(report.id))?.release?.earlier).toBeUndefined();
    expect(rel.t3.threads.get(next)?.settled).toBe(false);
    // The new try releases it and production runs it: its thread is settled two quiet hours later, and once only.
    rel.t3.finish(next, 'Released: 0.1.211 is live on production.');
    await deploy(prod, '0.1.211', 'production');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');
    expect(rel.t3.threads.get(next)?.settled).toBe(false);
    w.advance(T3_SETTLE_QUIET_MS);
    await follow();
    expect(rel.t3.threads.get(next)?.settled).toBe(true);
    expect((await fixRow(report.id))?.release?.settledAt).toEqual(expect.any(String));
    const settles = () =>
      rel.t3.calls.filter((c) => c.name === 't3_thread_organize' && c.args.threadId === next).length;
    const once = settles();
    w.advance(T3_SETTLE_QUIET_MS);
    await follow();
    expect(settles()).toBe(once);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a reporter’s fix that changes only what has a release of its own tells the person no release starts', async () => {
    dev.health = { ...dev.health, environment: 'development' };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const { report, run } = await reportRun(id, prod, tr.prodId, { title: 'The installer hangs' });
    await assess(run.id, bug({ language: 'nl', reply: 'Bedankt voor je melding. We kijken ernaar.' }));
    const { pr } = await fixIt(run.id, report.number);
    const fakePr = fake().repos.get(REPO)?.prs.get(pr.number);
    if (fakePr) fakePr.files = [{ path: 'agent/src/installer.rs', add: 4, del: 1 }];
    const before = launches().length;
    await merge(pr.number);
    await follow();
    const fix = await fixRow(report.id);
    expect(fix?.state).toBe('stopped');
    await w.services.background.settle();
    const told = await w.services.db
      .select()
      .from(notifications)
      .where(eq(notifications.dedupKey, `tracker_release_apart:${fix?.id}`));
    expect(told).toHaveLength(1);
    expect(launches()).toHaveLength(before);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a reporter’s fix to that part alone is released like any other once production says what it offers of it', async () => {
    dev.health = { ...dev.health, environment: 'development' };
    prod.health = {
      ...prod.health,
      device_release_version: '2.2.0',
      device_source_revision: await deploy(prod, '0.1.197', 'production'),
    };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const { report, run } = await reportRun(id, prod, tr.prodId, { title: 'The installer screen is blank' });
    await assess(run.id, bug({ language: 'nl', reply: 'Bedankt voor je melding. We kijken ernaar.' }));
    const { pr } = await fixIt(run.id, report.number);
    const fakePr = fake().repos.get(REPO)?.prs.get(pr.number);
    if (fakePr) fakePr.files = [{ path: 'agent/src/installer.rs', add: 4, del: 1 }];
    const before = launches().length;
    await merge(pr.number);
    await follow();
    const posts = prod.posts.length;
    await deploy(dev, '0.1.198', 'development');
    await follow();
    const fix = await fixRow(report.id);
    expect(fix).toMatchObject({ state: 'development', separate: 'only' });
    await w.services.background.settle();
    expect(
      await w.services.db
        .select()
        .from(notifications)
        .where(eq(notifications.dedupKey, `tracker_release_apart:${fix?.id}`)),
    ).toHaveLength(0);
    // Its release starts, and is told to bring out that part too.
    expect(launches()).toHaveLength(before + 1);
    expect(String(launches().at(-1)?.args.message)).toContain('`agent/`');
    // Production runs the release, and offers the part with the fix: the customer hears it is ready for them.
    rel.t3.finish(fix?.release?.threadId as string, 'Released: 0.1.199 is live on production.');
    const revision = await deploy(prod, '0.1.199', 'production');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('development');
    prod.health = { ...prod.health, device_release_version: '2.2.1', device_source_revision: revision };
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'live', productionVersion: '0.1.199' });
    const told = prod.posts.slice(posts);
    expect(told).toHaveLength(1);
    expect(told[0]?.body.message).toContain('klaar voor je computers');
    expect(told[0]?.body.message).toContain('‘Nu bijwerken’');
    delete prod.health.device_release_version;
    delete prod.health.device_source_revision;
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a release that couldn’t start is tried again without using up a try', async () => {
    const projects = rel.t3.knobs.projects;
    rel.t3.knobs.projects = [];
    try {
      dev.health = { ...dev.health, environment: 'development' };
      const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
      await poll(tr.prodId);
      const { report, run } = await reportRun(id, prod, tr.prodId, { title: 'Timetable prints blank' });
      await assess(run.id, bug({ language: 'nl', reply: 'Bedankt voor je melding. We kijken ernaar.' }));
      const { pr } = await fixIt(run.id, report.number);
      await merge(pr.number);
      await follow();
      const before = launches().length;
      await deploy(dev, '0.1.190', 'development');
      await follow();
      const fix = await fixRow(report.id);
      expect(fix?.release).toMatchObject({ attempt: 1, stoppedAt: expect.any(String) });
      expect(fix?.release?.threadId).toBeUndefined();
      // T3 Code is still without the project half an hour on: tried again, still the first try, the person told once.
      w.advance(RELEASE_START_RETRY_MS);
      await follow();
      expect((await fixRow(report.id))?.release?.attempt).toBe(1);
      // T3 Code has it again: the first real release starts.
      rel.t3.knobs.projects = projects;
      w.advance(RELEASE_START_RETRY_MS);
      await follow();
      expect(launches().length).toBeGreaterThan(before);
      expect((await fixRow(report.id))?.release).toMatchObject({ attempt: 1, threadId: expect.any(String) });
      await w.services.background.settle();
      const told = await w.services.db
        .select()
        .from(notifications)
        .where(like(notifications.dedupKey, `tracker_release_start:${fix?.id}:%`));
      expect(told).toHaveLength(1);
      await w.ok(IDS.mara, deleteAutomation, { automationId: id });
    } finally {
      rel.t3.knobs.projects = projects;
    }
  });

  it('a release thread that went quiet is asked where it stands; one that then doesn’t move has stopped', async () => {
    const { id, report, fix, threadId } = await releasing('Calendar shows the wrong week', '0.1.189');
    const sends = () =>
      rel.t3.calls.filter((c) => c.name === 't3_thread_send' && c.args.threadId === threadId);
    // Its turn ends while it waits for the checks.
    rel.t3.finish(threadId, 'Waiting for the checks.');
    await follow();
    await follow();
    expect(sends()).toHaveLength(0);
    w.advance(RELEASE_QUIET_MS);
    await follow();
    expect(sends()).toHaveLength(1);
    expect(String(sends()[0]?.args.message)).toContain('Stopped:');
    // It answers and waits again: still going, and asked again only after another quiet spell.
    rel.t3.finish(threadId, 'Still waiting for the checks; they are halfway.');
    await follow();
    await follow();
    expect(sends()).toHaveLength(1);
    expect((await fixRow(report.id))?.release?.stoppedAt).toBeUndefined();
    w.advance(RELEASE_QUIET_MS);
    await follow();
    expect(sends()).toHaveLength(2);
    // This time T3 Code took the question (it says the thread is at work) but nothing more came: it has stopped.
    await follow();
    expect((await fixRow(report.id))?.release?.stoppedAt).toBeUndefined();
    w.advance(RELEASE_NUDGE_ANSWER_MS);
    await follow();
    expect(sends()).toHaveLength(2);
    expect((await fixRow(report.id))?.release).toMatchObject({
      stoppedAt: expect.any(String),
      why: expect.stringContaining('didn’t answer'),
    });
    await w.services.background.settle();
    const inbox = await w.services.db
      .select()
      .from(notifications)
      .where(eq(notifications.dedupKey, `tracker_release:${fix?.id}:1`));
    expect(inbox).toHaveLength(1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a release thread at work that doesn’t move for 90 minutes tells the person once; once its thread is gone it has stopped', async () => {
    const { id, report, fix, threadId } = await releasing('Seating plan is empty', '0.1.191');
    const stub = rel.t3.threads.get(threadId);
    expect(stub?.status).toBe('running');
    await follow();
    w.advance(RELEASE_SLOW_MS);
    await follow();
    await follow();
    await w.services.background.settle();
    const slow = await w.services.db
      .select()
      .from(notifications)
      .where(like(notifications.dedupKey, `tracker_release_slow:${fix?.id}:%`));
    expect(slow).toHaveLength(1);
    expect((await fixRow(report.id))?.release?.stoppedAt).toBeUndefined();
    // Not asked: it is at work, not between turns.
    expect(
      rel.t3.calls.filter((c) => c.name === 't3_thread_send' && c.args.threadId === threadId),
    ).toHaveLength(0);
    // Its thread is then gone from T3 Code: the release has stopped.
    rel.t3.threads.delete(threadId);
    await follow();
    expect((await fixRow(report.id))?.release).toMatchObject({
      stoppedAt: expect.any(String),
      why: expect.stringContaining('gone'),
    });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a release thread that keeps moving but runs three hours tells the person once, and is followed on', async () => {
    const { id, report, fix, threadId } = await releasing('Printers list is empty', '0.1.193');
    for (let i = 0; i < 4; i++) {
      rel.t3.step(threadId, { type: 'command_execution', text: '$ release status' });
      w.advance(50 * 60_000);
      await follow();
    }
    await w.services.background.settle();
    const slow = await w.services.db
      .select()
      .from(notifications)
      .where(like(notifications.dedupKey, `tracker_release_slow:${fix?.id}:%`));
    expect(slow).toHaveLength(1);
    expect((await fixRow(report.id))?.release?.stoppedAt).toBeUndefined();
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a reporter’s fix development doesn’t run 90 minutes after its merge reaches the person', async () => {
    dev.health = { ...dev.health, environment: 'development' };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const { report, run } = await reportRun(id, prod, tr.prodId, { title: 'Holidays are missing' });
    await assess(run.id, bug({ language: 'nl', reply: 'Bedankt voor je melding. We kijken ernaar.' }));
    const { pr } = await fixIt(run.id, report.number);
    await merge(pr.number);
    await follow();
    const fix = await fixRow(report.id);
    expect(fix?.state).toBe('merged');
    await w.services.db
      .update(trackerFixes)
      .set({ mergedAt: w.now() })
      .where(eq(trackerFixes.id, fix?.id as string));
    const notLive = () =>
      w.services.db
        .select()
        .from(notifications)
        .where(eq(notifications.dedupKey, `tracker_not_live:${fix?.id}`));
    w.advance(60 * 60_000);
    await follow();
    await w.services.background.settle();
    expect(await notLive()).toHaveLength(0);
    w.advance(31 * 60_000);
    await follow();
    await follow();
    await w.services.background.settle();
    expect(await notLive()).toHaveLength(1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('releaseFor "*" releases a merged bug fix straight from merge when development does not auto-deploy', async () => {
    const [origConn] = await w.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, tr.prodId));
    await w.services.db
      .update(catalogConnections)
      .set({ fields: { ...origConn?.fields, releaseFor: '*' } })
      .where(eq(catalogConnections.id, tr.prodId));
    try {
      dev.health = { ...dev.health, environment: 'development' };
      const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
      await poll(tr.prodId);
      const { report, run } = await reportRun(id, prod, tr.prodId, {
        title: 'Tailscale installer uses home address',
        reporter: { name: 'Anonymous', email: null },
      });
      await assess(run.id, bug({ language: 'en', reply: 'Thanks for reporting this.' }));
      const { pr } = await fixIt(run.id, report.number);
      const before = launches().length;
      const posts = prod.posts.length;
      await merge(pr.number);
      await follow();
      const merged = await fixRow(report.id);
      expect(merged?.state).toBe('merged');
      // Within the grace window, development gets a chance to deploy on its own first.
      expect(launches()).toHaveLength(before);
      await w.services.db
        .update(trackerFixes)
        .set({ mergedAt: w.now() })
        .where(eq(trackerFixes.id, merged?.id as string));
      w.advance(RELEASE_DEV_GRACE_MS);
      await follow();
      // Still not on development after the grace period: Whombat starts the release from the merged commit.
      expect(launches()).toHaveLength(before + 1);
      const releasingFix = await fixRow(report.id);
      expect(releasingFix?.state).toBe('merged');
      expect(releasingFix?.release?.threadId).toBeTruthy();
      expect(prod.posts.slice(posts)).toEqual([]);
      const launchBrief = String(launches().at(-1)?.args.message);
      expect(launchBrief).toContain('does not run this fix yet');
      expect(launchBrief).toContain('Released:');
      // Once the release deploys Beta/development, the fix advances to `development` keeping the running release
      // without launching a second one or prematurely telling the customer it comes with the next update.
      await deploy(dev, '0.1.220', 'development');
      await follow();
      const onDev = await fixRow(report.id);
      expect(onDev?.state).toBe('development');
      expect(onDev?.release?.threadId).toBe(releasingFix?.release?.threadId);
      expect(launches()).toHaveLength(before + 1);
      expect(prod.posts.slice(posts)).toEqual([]);
      // Once Production runs the fix, the customer hears it is live.
      rel.t3.finish(releasingFix?.release?.threadId as string, 'Released: 0.1.220 is live on production.');
      await deploy(prod, '0.1.220', 'production');
      await follow();
      expect((await fixRow(report.id))?.state).toBe('live');
      expect(prod.posts.slice(posts)).toHaveLength(1);
      expect(prod.posts.slice(posts)[0]?.body).toMatchObject({ status: 'available' });
      await w.ok(IDS.mara, deleteAutomation, { automationId: id });
    } finally {
      await w.services.db
        .update(catalogConnections)
        .set({ fields: origConn?.fields ?? {} })
        .where(eq(catalogConnections.id, tr.prodId));
    }
  });
});
