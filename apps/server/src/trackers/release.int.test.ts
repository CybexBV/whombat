/**
 * Straight to production for a chosen reporter (docs/decisions/report-trackers.md TA-135…TA-140) on a real database,
 * with the FakeTracker installations, FakeGitHub, FAKE AGENTS and stand-in T3 Code of `testing/replies-world.ts`: the
 * release thread started once development runs the fix, the customer told once production does, a release that stops,
 * and a fix that waits for another release or for the reporter's other reports. Its sibling
 * `release-watch.int.test.ts` follows a release that goes again, goes quiet or runs long.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { deleteAutomation } from '../automations/commands';
import { notifications } from '../db/schema/index';
import { RELEASE_HOLD_MS } from './release';
import { bug, DEV_HOST, hasLine, IDS, REPO, useReleases, useTrackerReplies } from './testing/replies-world';

const tr = useTrackerReplies();
const rel = useReleases(tr);
const { w, dev, prod, poll, follow, recipe, assess, thread, reportRun, fixIt, merge, deploy, fixRow } = tr;
const { launches, liveOnDevelopment, releasing, releaseNotices } = rel;

describe('straight to production for a chosen reporter (TA-135…TA-140)', () => {
  it('releases the fix of the reporter’s bug in T3 Code once development runs it; the customer hears once it’s live', async () => {
    const before = launches().length;
    const { id, report, run, posts, revision } = await liveOnDevelopment('Invoices list is empty', '0.1.181');
    const fix = await fixRow(report.id);
    expect(fix).toMatchObject({
      state: 'development',
      developmentHost: DEV_HOST,
      developmentVersion: '0.1.181',
    });
    expect(fix?.release).toMatchObject({ revision, threadId: expect.any(String) });
    // Nothing for the customer yet: they hear once production runs it.
    expect(prod.posts.slice(posts)).toEqual([]);
    const texts = async () => (await thread(run.id)).map((m) => m.text);
    expect((await texts()).some((t) => t.includes('straight to production'))).toBe(true);

    // One thread, in the repository's project, with full access, for exactly what development runs.
    expect(launches()).toHaveLength(before + 1);
    const launch = launches().at(-1);
    expect(launch?.args).toMatchObject({ projectId: 'mcp:billing', runtimeMode: 'full-access' });
    const brief = String(launch?.args.message);
    expect(brief).toContain(revision);
    expect(brief).toContain(REPO);
    expect(brief).toContain('Released:');
    // Who filed it never reaches the thread.
    expect(brief.toLowerCase()).not.toContain('rita');

    // The release thread runs; a turn that ends while it waits for the checks is no stop (T3 Code wakes it).
    await follow();
    expect((await fixRow(report.id))?.state).toBe('development');
    rel.t3.finish(
      fix?.release?.threadId as string,
      'The candidate is being prepared. I’ll go on once it is.',
    );
    await follow();
    expect((await fixRow(report.id))?.release?.stoppedAt).toBeUndefined();
    expect(prod.posts.slice(posts)).toEqual([]);
    // Production then runs the fix.
    rel.t3.finish(fix?.release?.threadId as string, 'Released: 0.1.182 is live on production.');
    await deploy(prod, '0.1.182', 'production');
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'live', productionVersion: '0.1.182' });
    const told = prod.posts.slice(posts);
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toMatchObject({ status: 'available', release: { version: '0.1.182' } });
    // Once only.
    await follow();
    expect(launches()).toHaveLength(before + 1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a release that stops tells the customer it’s coming with the next update and the person why', async () => {
    const { id, report, run, posts } = await liveOnDevelopment('Exports time out', '0.1.183');
    const fix = await fixRow(report.id);
    expect(fix?.release?.threadId).toBeTruthy();
    rel.t3.finish(
      fix?.release?.threadId as string,
      'Stopped: beta didn’t become healthy.\n\nThe logs say more.',
    );
    await follow();
    const stopped = await fixRow(report.id);
    expect(stopped).toMatchObject({ state: 'development' });
    expect(stopped?.release).toMatchObject({
      why: 'beta didn’t become healthy',
      stoppedAt: expect.any(String),
    });
    const told = prod.posts.slice(posts);
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toMatchObject({ status: 'awaiting_release' });
    expect(
      hasLine(
        (await thread(run.id)).map((m) => m.text),
        'production release stopped',
        'beta didn’t become healthy',
      ),
    ).toBe(true);
    const inbox = await w.services.db.select().from(notifications).where(eq(notifications.kind, 'needs_you'));
    expect(
      inbox.some(
        (n) => n.text.includes('production release') && n.text.includes('beta didn’t become healthy'),
      ),
    ).toBe(true);
    // Said once; production running it later still tells the customer it's live.
    await follow();
    expect(prod.posts.slice(posts)).toHaveLength(1);
    await deploy(prod, '0.1.184', 'production');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');
    expect(prod.posts.slice(posts)).toHaveLength(2);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('a chosen reporter’s release that stopped or went quiet', () => {
  it('a stopped release whose thread goes on is followed again, not started a second time beside it', async () => {
    const { id, report, run, fix, threadId } = await releasing('Badges print twice', '0.1.200');
    const before = launches().length;
    rel.t3.finish(threadId, 'Stopped: a browser check failed.');
    await follow();
    expect((await fixRow(report.id))?.release).toMatchObject({ stoppedAt: expect.any(String) });
    // The person tells the thread to mend it and go on; development runs a newer revision meanwhile.
    rel.t3.message(threadId, 'Fix the failing check and carry on.');
    await deploy(dev, '0.1.201', 'development');
    await follow();
    await follow();
    const going = await fixRow(report.id);
    expect(going?.release?.stoppedAt).toBeUndefined();
    expect(going?.release).toMatchObject({ threadId, attempt: 1, revivals: 1 });
    expect(launches()).toHaveLength(before);
    expect((await thread(run.id)).some((m) => m.text.includes('follows it again'))).toBe(true);
    // Stopping again reaches the person again.
    rel.t3.finish(threadId, 'Stopped: the check still fails.');
    await follow();
    expect((await fixRow(report.id))?.release).toMatchObject({ stoppedAt: expect.any(String) });
    await w.services.background.settle();
    expect(await releaseNotices(fix?.id)).toHaveLength(2);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a fix due while another release of the repository goes waits for it, and starts once that one stopped', async () => {
    const first = await releasing('Rota shows nobody', '0.1.202');
    const before = launches().length;
    const second = await liveOnDevelopment('Rota shows everybody twice', '0.1.203', first.id);
    expect(second.fix).toMatchObject({ state: 'development', developmentVersion: '0.1.203' });
    expect(second.fix?.release).toMatchObject({ behind: first.fix?.id });
    expect(second.fix?.release?.threadId).toBeUndefined();
    expect(launches()).toHaveLength(before);
    expect((await thread(second.run.id)).some((m) => m.text.includes('under way'))).toBe(true);
    await follow();
    expect(launches()).toHaveLength(before);
    // The first stops: the second's release starts, and the first doesn't go again beside it.
    rel.t3.finish(first.threadId, 'Stopped: beta didn’t become healthy.');
    await follow();
    await follow();
    await follow();
    expect(launches()).toHaveLength(before + 1);
    const started = await fixRow(second.report.id);
    expect(started?.release).toMatchObject({ attempt: 1, threadId: expect.any(String) });
    expect(started?.release?.threadId).not.toBe(first.threadId);
    expect(started?.release?.behind).toBeUndefined();
    expect((await fixRow(first.report.id))?.release).toMatchObject({ stoppedAt: expect.any(String) });
    // Production then runs both fixes: both are live.
    await deploy(prod, '0.1.204', 'production');
    await follow();
    expect((await fixRow(first.report.id))?.state).toBe('live');
    expect((await fixRow(second.report.id))?.state).toBe('live');
    await w.ok(IDS.mara, deleteAutomation, { automationId: first.id });
  });

  it('a fix that waits for another release is live without a release of its own when production then has it', async () => {
    const first = await releasing('Exports skip Mondays', '0.1.205');
    const before = launches().length;
    const second = await liveOnDevelopment('Exports skip Tuesdays', '0.1.206', first.id);
    expect(second.fix?.release).toMatchObject({ behind: first.fix?.id });
    rel.t3.finish(first.threadId, 'Released: 0.1.206 is live on production.');
    await deploy(prod, '0.1.206', 'production');
    await follow();
    await follow();
    expect((await fixRow(first.report.id))?.state).toBe('live');
    expect((await fixRow(second.report.id))?.state).toBe('live');
    expect(launches()).toHaveLength(before);
    expect(prod.posts.slice(second.posts).filter((p) => p.body.status === 'available')).toHaveLength(2);
    await w.ok(IDS.mara, deleteAutomation, { automationId: first.id });
  });

  it('a fix waits for the same reporter’s other reports still being fixed, and one release takes them all', async () => {
    dev.health = { ...dev.health, environment: 'development' };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const before = launches().length;
    // A: fixed and merged. B: its pull request open. C: its run still assessing.
    const a = await reportRun(id, prod, tr.prodId, { title: 'Holidays vanish' });
    await assess(a.run.id, bug());
    const aPr = await fixIt(a.run.id, a.report.number);
    await merge(aPr.pr.number);
    const b = await reportRun(id, prod, tr.prodId, { title: 'Holidays double' });
    await assess(b.run.id, bug());
    const bPr = await fixIt(b.run.id, b.report.number);
    const c = await reportRun(id, prod, tr.prodId, { title: 'Holidays in the wrong month' });
    await follow();
    await deploy(dev, '0.1.207', 'development');
    await follow();
    const held = await fixRow(a.report.id);
    expect(held).toMatchObject({ state: 'development', developmentVersion: '0.1.207' });
    expect(held?.release).toMatchObject({ held: true });
    expect(held?.release?.threadId).toBeUndefined();
    expect(launches()).toHaveLength(before);
    const aSaid = async () => (await thread(a.run.id)).map((m) => m.text).join('\n');
    expect(await aSaid()).toContain(`#${b.report.number} and #${c.report.number}`);
    // C's run now waits for the person's yes: only B is being fixed. Then B is merged and development runs it.
    await assess(c.run.id, bug());
    await follow();
    expect(launches()).toHaveLength(before);
    await merge(bPr.pr.number);
    await follow();
    await deploy(dev, '0.1.208', 'development');
    await follow();
    await follow();
    // One release, B's, for what development runs: it takes A along.
    expect(launches()).toHaveLength(before + 1);
    const releasing = await fixRow(b.report.id);
    expect(releasing?.release).toMatchObject({ threadId: expect.any(String) });
    expect((await fixRow(a.report.id))?.release).toMatchObject({ behind: releasing?.id });
    expect(await aSaid()).toContain(`#${b.report.number}’s fix`);
    rel.t3.finish(releasing?.release?.threadId as string, 'Released: 0.1.208 is live on production.');
    await deploy(prod, '0.1.208', 'production');
    await follow();
    await follow();
    expect((await fixRow(a.report.id))?.state).toBe('live');
    expect((await fixRow(b.report.id))?.state).toBe('live');
    expect(launches()).toHaveLength(before + 1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('a fix waits two hours at most for the reporter’s other reports, then goes alone', async () => {
    dev.health = { ...dev.health, environment: 'development' };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const before = launches().length;
    const a = await reportRun(id, prod, tr.prodId, { title: 'Invoices round down' });
    await assess(a.run.id, bug());
    const aPr = await fixIt(a.run.id, a.report.number);
    await merge(aPr.pr.number);
    await reportRun(id, prod, tr.prodId, { title: 'Invoices round up' });
    await follow();
    await deploy(dev, '0.1.209', 'development');
    await follow();
    expect((await fixRow(a.report.id))?.release).toMatchObject({ held: true });
    w.advance(RELEASE_HOLD_MS - 5 * 60_000);
    await follow();
    expect(launches()).toHaveLength(before);
    w.advance(5 * 60_000);
    await follow();
    expect(launches()).toHaveLength(before + 1);
    expect((await fixRow(a.report.id))?.release).toMatchObject({ threadId: expect.any(String), attempt: 1 });
    expect((await thread(a.run.id)).some((m) => m.text.includes('longer than two hours'))).toBe(true);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});
