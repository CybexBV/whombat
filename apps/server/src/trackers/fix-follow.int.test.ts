/**
 * A tracker report's fix followed from its pull request to live (docs/decisions/report-trackers.md TA-29…TA-36, TA-55,
 * TA-59, TA-61, TA-155) on a real database, with the FakeTracker installations, FakeGitHub and FAKE AGENTS of
 * `testing/replies-world.ts`: a development report told once development runs it, a production report told twice, a
 * fix to the device agent or its own release, a person's own fix, several fixes of one report, a merge development
 * doesn't run hours later, and a live notice the tracker doesn't take.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { deleteAutomation } from '../automations/commands';
import { connectionViews } from '../connections/views';
import {
  automationRunSteps,
  catalogConnections,
  notifications,
  pullRequests,
  trackerFixes,
} from '../db/schema/index';
import { trackerItemOp } from './people';
import { bug, DEV_HOST, hasLine, IDS, PROD_HOST, REPO, useTrackerReplies } from './testing/replies-world';

const tr = useTrackerReplies();
const {
  w,
  dev,
  prod,
  fake,
  poll,
  follow,
  recipe,
  assess,
  access,
  thread,
  reportRun,
  fixIt,
  merge,
  deploy,
  fixRow,
} = tr;

describe('the fix of a development report (TA-29, TA-30, TA-36)', () => {
  it('says where it is, then that it was merged, and tells the customer once development runs it', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Exports lose the last row' });
    await assess(run.id, bug());
    const { pr, link } = await fixIt(
      run.id,
      report.number,
      'Exports keep their last row now.\n\nFor the customer (fixed): Exports include every row again.',
    );
    const texts = async () => (await thread(run.id)).map((m) => m.text);
    expect(hasLine(await texts(), `Opened ${link}`, DEV_HOST)).toBe(true);
    expect(await fixRow(report.id)).toMatchObject({ state: 'open', prNumber: pr.number, repo: REPO });
    // Its description names the report the way the tracker's own deploy looks for (TA-35, `{{trigger.host}}`).
    expect(fake().repos.get(REPO)?.prs.get(pr.number)?.body).toContain(
      `Tracker report: ${DEV_HOST} #${report.number}`,
    );

    const mergeSha = await merge(pr.number);
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged', mergeSha });
    expect(hasLine(await texts(), `${link} was merged`, DEV_HOST)).toBe(true);
    // The branch cleanup leaves the merged line to the fix (once).
    const { cleanUpMergedBranches } = await import('../automations/cleanup');
    await cleanUpMergedBranches(w.services, w.now(), new Map());
    expect((await texts()).filter((t) => t.includes('was merged'))).toHaveLength(1);

    // Development still runs an older revision: nothing yet.
    const posts = dev.posts.length;
    await follow();
    expect((await fixRow(report.id))?.state).toBe('merged');
    expect(dev.posts.length).toBe(posts);

    // A dirty build doesn't count.
    await deploy(dev, '0.1.175');
    dev.health.source_dirty = true;
    await follow();
    expect((await fixRow(report.id))?.state).toBe('merged');

    // Development runs a clean revision with the fix: the customer is told once, with the release record.
    await deploy(dev, '0.1.176');
    await follow();
    const live = await fixRow(report.id);
    expect(live).toMatchObject({ state: 'live', developmentHost: DEV_HOST, developmentVersion: '0.1.176' });
    const notices = dev.posts.slice(posts).filter((p) => p.body.status === 'available');
    expect(notices).toHaveLength(1);
    // The notice carries what the fix did for the customer, signed.
    expect(notices[0]?.body.message).toContain('Exports include every row again.');
    expect(String(notices[0]?.body.message).endsWith(`\n\n${tr.signature}`)).toBe(true);
    expect(notices[0]?.body).toMatchObject({
      release: {
        component: 'manage',
        version: '0.1.176',
        evidence: expect.stringMatching(/^Live on dev\.tracker\.test since \d+ \w+ 2026\.$/),
      },
    });
    expect(dev.reports.get(report.id)?.status).toBe('available');
    expect(hasLine(await texts(), `live on ${DEV_HOST} (Acme Desk 0.1.176)`, 'try it')).toBe(true);
    await follow();
    expect(dev.posts.slice(posts).filter((p) => p.body.status === 'available')).toHaveLength(1);

    // The run page shows where the fix is.
    const view = await trackerItemOp(w.services, await access(IDS.mara), run.id);
    expect(view.report.fix).toMatchObject({
      state: 'live',
      repo: REPO,
      prNumber: pr.number,
      development: { host: DEV_HOST, version: '0.1.176' },
      production: null,
    });

    // “It works”: the thread says so and the fix is confirmed; no run starts.
    const runs = (await w.runs(id)).length;
    dev.reporterWrites(report.id, 'The fix works. Thank you.', 'confirmed');
    await poll(tr.devId);
    expect((await w.runs(id)).length).toBe(runs);
    expect((await fixRow(report.id))?.state).toBe('confirmed');
    const said = (await thread(run.id)).filter((m) => m.text === 'The customer says the fix works.');
    expect(said).toHaveLength(1);
    expect(said[0]?.author).not.toBe(IDS.dusty);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('tells the customer at the merge of a fix to the device agent, then stops (TA-59)', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'The agent crashes' });
    await assess(run.id, bug());
    const { pr, link } = await fixIt(run.id, report.number);
    const fakePr = fake().repos.get(REPO)?.prs.get(pr.number);
    if (fakePr) fakePr.files = [{ path: 'agent/src/report.rs', add: 4, del: 1 }];
    const before = dev.posts.length;
    await merge(pr.number);
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'stopped' });
    expect(
      hasLine(
        (await thread(run.id)).map((m) => m.text),
        link,
        'release of its own',
        'customer was told',
      ),
    ).toBe(true);
    const told = dev.posts.slice(before).filter((p) => p.body.message !== undefined);
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toMatchObject({ status: 'awaiting_release' });
    expect(told[0]?.body.message).toContain('coming update of the Acme Desk software');
    await deploy(dev, '0.1.177');
    const posts = dev.posts.length;
    await follow();
    expect(dev.posts.length).toBe(posts);

    // The tracker then says what it offers of its devices' software (TA-155): an older one changes nothing.
    const older = await fake().simulateCommitOn({ repo: REPO, branch: 'side' });
    dev.health = { ...dev.health, device_release_version: '2.0.1', device_source_revision: older };
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'stopped' });
    expect(dev.posts.length).toBe(posts);
    // One with the fix: the report is marked released without a message (they heard it at the merge).
    dev.health = {
      ...dev.health,
      device_release_version: '2.0.2',
      device_source_revision: dev.health.source_revision,
    };
    await follow();
    expect(await fixRow(report.id)).toMatchObject({
      state: 'live',
      separate: 'only',
      developmentHost: DEV_HOST,
      note: null,
    });
    const marked = dev.posts.slice(posts);
    expect(marked).toHaveLength(1);
    expect(marked[0]?.body.message).toBeUndefined();
    expect(marked[0]?.body).toMatchObject({ status: 'available', release: { version: '0.1.177' } });
    expect((await thread(run.id)).some((m) => m.text.includes('marked as released'))).toBe(true);
    await follow();
    expect(dev.posts.length).toBe(posts + 1);
    delete dev.health.device_release_version;
    delete dev.health.device_source_revision;
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('follows a fix that changes the device agent and what the tracker runs: it goes live with the tracker', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, {
      title: 'Enrolment refused on a USB adapter',
    });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    const fakePr = fake().repos.get(REPO)?.prs.get(pr.number);
    if (fakePr)
      fakePr.files = [
        { path: 'agent/src/enrol.rs', add: 4, del: 1 },
        { path: 'src/enrollment/submission.rs', add: 9, del: 2 },
        { path: 'docs/api.md', add: 1, del: 0 },
      ];
    const before = dev.posts.length;
    await merge(pr.number);
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged' });
    expect(dev.posts.slice(before).filter((p) => p.body.status === 'awaiting_release')).toHaveLength(0);
    await deploy(dev, '0.1.178');
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'live', developmentVersion: '0.1.178' });
    expect(dev.posts.slice(before).filter((p) => p.body.status === 'available')).toHaveLength(1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('other ways a fix goes (TA-29, TA-33, TA-36)', () => {
  it('follows a person’s merged fix that names the report, and ends a closed or a stale one', async () => {
    const id = await recipe(tr.devId);
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Exports are slow' });
    await assess(run.id, bug({ recommends: 'nothing' }));
    const texts = async () => (await thread(run.id)).map((m) => m.text);

    // A person's own pull request with the report's line: followed once it is merged.
    const number = await fake().simulateOpenPullRequest({
      repo: REPO,
      head: 'anna/faster-exports',
      title: 'Faster exports',
      body: `Speeds up exports.\n\nTracker report: ${DEV_HOST} #${report.number}`,
      login: 'anna-gh',
    });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await fake().simulateClose({ repo: REPO, number, login: 'anna-gh', merged: true });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ prNumber: number, runId: run.id, stepIdx: null });
    await follow();
    const [pr] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.number, number));
    const link = `[PR #${number}](${pr?.url})`;
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged' });
    expect(hasLine(await texts(), `${link} was merged`, DEV_HOST)).toBe(true);

    // Not live within 90 days of its merge: no longer followed, and the thread says who tells the customer.
    await w.services.db
      .update(trackerFixes)
      .set({ mergedAt: new Date(w.now().getTime() - 91 * 86_400_000) })
      .where(eq(trackerFixes.reportId, report.id));
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'stopped' });
    expect(hasLine(await texts(), `Acme dev #${report.number}`, '90 days')).toBe(true);

    // Another of its pull requests is closed without merging.
    const other = await fake().simulateOpenPullRequest({
      repo: REPO,
      head: 'anna/other-try',
      title: 'Another try',
      body: `Tracker report: ${DEV_HOST} #${report.number}`,
      login: 'anna-gh',
    });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await fake().simulateClose({ repo: REPO, number: other, login: 'anna-gh', merged: false });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await follow();
    // Only merged pull requests of people are followed: a closed one never was.
    expect(
      (await w.services.db.select().from(trackerFixes).where(eq(trackerFixes.prNumber, other))).length,
    ).toBe(0);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('follows the run’s own pull request when someone finished it from the run’s branch after the step stopped', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Totals drift' });
    await assess(run.id, bug());
    // Its pull request step stopped before opening it (an update restarted Whombat), and someone opened and merged it
    // from the run's branch, without the line that names the report.
    const branch = `feat/acme-dev-${report.number}`;
    const stopped = await w.services.db
      .update(automationRunSteps)
      .set({ state: 'uncertain', output: { branch, title: 'Fix the drift' } })
      .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.stepId, 'pr')))
      .returning({ idx: automationRunSteps.idx });
    expect(stopped).toHaveLength(1);
    const number = await fake().simulateOpenPullRequest({
      repo: REPO,
      head: branch,
      title: 'Fix the drift',
      body: 'Totals no longer drift.',
      login: 'anna-gh',
    });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await fake().simulateClose({ repo: REPO, number, login: 'anna-gh', merged: true });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ prNumber: number, runId: run.id, stepIdx: null });
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged' });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('follows a fix opened and merged between two reads of GitHub, which the mirror never saw', async () => {
    const id = await recipe(tr.devId, { repo: REPO });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Totals are off by a cent' });
    await assess(run.id, bug({ recommends: 'nothing' }));
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    const number = await fake().simulateOpenPullRequest({
      repo: REPO,
      head: 'anna/cent',
      title: 'Round totals once',
      body: `Rounds once.\n\nTracker report: ${DEV_HOST} #${report.number}`,
      login: 'anna-gh',
    });
    await fake().simulateClose({ repo: REPO, number, login: 'anna-gh', merged: true });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    expect(
      (await w.services.db.select().from(pullRequests).where(eq(pullRequests.number, number))).length,
    ).toBe(0);
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ prNumber: number, runId: run.id, repo: REPO });
    // Then followed like any other: merged, and live once development runs it.
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged', mergeSha: expect.any(String) });
    await deploy(dev, '0.1.200');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('says a fix was closed without merging', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Totals are off' });
    await assess(run.id, bug());
    const { pr, link } = await fixIt(run.id, report.number);
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await fake().simulateClose({ repo: REPO, number: pr.number, login: 'mara-gh', merged: false });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'closed' });
    expect(
      hasLine(
        (await thread(run.id)).map((m) => m.text),
        `${link} was closed without merging`,
      ),
    ).toBe(true);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('the fix of a production report (TA-30, TA-32)', () => {
  it('tells the customer it’s fixed once development runs it, and that it’s live once production does', async () => {
    // Development says which installation it is; production is told apart by its address.
    dev.health = { ...dev.health, environment: 'development' };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const { report, run } = await reportRun(id, prod, tr.prodId, { title: 'Reports page is blank' });
    await assess(run.id, bug({ language: 'nl', reply: 'Bedankt voor je melding. We kijken ernaar.' }));
    // The fix says what it did for the customer (TA-55): part of it is still open.
    const note = 'De pagina toont nu een duidelijke melding in plaats van leeg te blijven.';
    const { pr, link } = await fixIt(
      run.id,
      report.number,
      `The reports page shows a message now.\n\nFor the customer (partly fixed): ${note}`,
    );
    // The line is for the customer's notice, not the team's pull request.
    expect(fake().repos.get(REPO)?.prs.get(pr.number)?.body).not.toContain('For the customer');
    const texts = async () => (await thread(run.id)).map((m) => m.text);
    await merge(pr.number);
    await follow();
    expect(hasLine(await texts(), `${link} was merged`, DEV_HOST)).toBe(true);

    const posts = prod.posts.length;
    await deploy(dev, '0.1.178', 'development');
    await follow();
    expect(await fixRow(report.id)).toMatchObject({
      state: 'development',
      developmentHost: DEV_HOST,
      developmentVersion: '0.1.178',
    });
    const coming = prod.posts.slice(posts);
    expect(coming).toHaveLength(1);
    expect(coming[0]?.body).toMatchObject({ status: 'awaiting_release' });
    // A partial fix never says it's fixed, and says what changed.
    expect(coming[0]?.body.message).toContain(note);
    expect(coming[0]?.body.message).not.toContain('opgelost');
    expect(coming[0]?.body.message).toContain('volgende update van Acme Desk');
    expect(coming[0]?.body.release).toBeUndefined();
    expect(hasLine(await texts(), `live on ${DEV_HOST} (Acme Desk 0.1.178)`, 'next update')).toBe(true);

    // Production deploys it: told again, now with the release record.
    await deploy(prod, '0.1.180', 'production');
    await follow();
    expect(await fixRow(report.id)).toMatchObject({
      state: 'live',
      productionHost: PROD_HOST,
      productionVersion: '0.1.180',
    });
    const live = prod.posts.slice(posts + 1);
    expect(live).toHaveLength(1);
    expect(live[0]?.body.message).toContain('live');
    expect(String(live[0]?.body.message).endsWith(`\n\n${tr.signature}`)).toBe(true);
    expect(live[0]?.body).toMatchObject({
      status: 'available',
      release: {
        component: 'manage',
        version: '0.1.180',
        evidence: expect.stringMatching(/^Live op manage\.tracker\.test sinds /),
      },
    });
    expect(hasLine(await texts(), `live on ${PROD_HOST} (Acme Desk 0.1.180)`, 'try it')).toBe(true);

    // The connection page says which installation each is and what it runs (TA-32).
    const [conn] = await w.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, tr.prodId));
    const [prodView] = await connectionViews(w.services.db, conn ? [conn] : []);
    expect(prodView?.poller).toMatchObject({ environment: 'production', version: '0.1.180' });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('a fix to what reaches customers with a release of its own (TA-155)', () => {
  afterEach(() => {
    delete prod.health.device_release_version;
    delete prod.health.device_source_revision;
  });

  /** A production bug report's fix changing `files`, merged while production says what it offers of the devices' part. */
  async function separateFix(title: string, files: { path: string; add: number; del: number }[]) {
    dev.health = { ...dev.health, environment: 'development' };
    // What production offers now: built before the fix.
    const offered = await deploy(prod, '0.1.192', 'production');
    prod.health = { ...prod.health, device_release_version: '2.1.0', device_source_revision: offered };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const { report, run } = await reportRun(id, prod, tr.prodId, { title });
    await assess(run.id, bug());
    const { pr } = await fixIt(
      run.id,
      report.number,
      'The kiosk draws its code again.\n\nFor the customer (fixed): The pairing code shows on every screen.',
    );
    const fakePr = fake().repos.get(REPO)?.prs.get(pr.number);
    if (fakePr) fakePr.files = files;
    const posts = prod.posts.length;
    await merge(pr.number);
    await follow();
    return { id, report, run, offered, posts };
  }

  it('one that changes only that part is followed until production offers it, then the customer hears how to get it', async () => {
    const { id, report, run, offered, posts } = await separateFix('The pairing code is unreadable', [
      { path: 'agent/kiosk/src/main.rs', add: 9, del: 2 },
      // The repository's own checks reach no customer.
      { path: 'ops/checks/module-sizes.json', add: 1, del: 1 },
    ]);
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged', separate: 'only' });
    expect(prod.posts.slice(posts)).toHaveLength(0);
    // Development runs it: “fixed, it comes with the next update”, as for any fix.
    await deploy(dev, '0.1.193', 'development');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('development');
    expect(prod.posts.slice(posts).map((p) => p.body.status)).toEqual(['awaiting_release']);
    // Production runs a revision with it, but still offers the devices' part built before it: not there yet.
    await deploy(prod, '0.1.194', 'production');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('development');
    expect(prod.posts.slice(posts)).toHaveLength(1);
    // Production offers a release of it with the fix.
    prod.health = {
      ...prod.health,
      device_release_version: '2.1.1',
      device_source_revision: prod.health.source_revision,
    };
    expect(prod.health.device_source_revision).not.toBe(offered);
    await follow();
    expect(await fixRow(report.id)).toMatchObject({ state: 'live', productionVersion: '0.1.194' });
    const live = prod.posts.slice(posts + 1);
    expect(live).toHaveLength(1);
    expect(live[0]?.body).toMatchObject({ status: 'available', release: { version: '0.1.194' } });
    expect(live[0]?.body.message).toContain('ready for your computers');
    expect(live[0]?.body.message).toContain('‘Update now’ on your hub');
    expect((await thread(run.id)).some((m) => m.text.includes('ready for customers’ computers'))).toBe(true);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('one that changes that part and what the tracker runs needs both on production', async () => {
    const { id, report, posts } = await separateFix('Enrolment fails behind a proxy', [
      { path: 'agent/src/enrol.rs', add: 3, del: 1 },
      { path: 'src/enrollment/proxy.rs', add: 12, del: 0 },
    ]);
    expect(await fixRow(report.id)).toMatchObject({ state: 'merged', separate: 'also' });
    await deploy(dev, '0.1.195', 'development');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('development');
    // Production offers the devices' part with it, but runs an older revision itself.
    const before = prod.health.source_revision;
    prod.health = {
      ...prod.health,
      device_source_revision: await fake().simulateCommitOn({ repo: REPO, branch: 'main' }),
    };
    expect(prod.health.source_revision).toBe(before);
    await follow();
    expect((await fixRow(report.id))?.state).toBe('development');
    await deploy(prod, '0.1.196', 'production');
    await follow();
    expect((await fixRow(report.id))?.state).toBe('live');
    const live = prod.posts.slice(posts).filter((p) => p.body.status === 'available');
    expect(live).toHaveLength(1);
    expect(live[0]?.body.message).toContain('ready for your computers');
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('several fixes of one report going live together', () => {
  it('tell the customer once per stage; the other fix is recorded as told by it', async () => {
    dev.health = { ...dev.health, environment: 'development' };
    const id = await recipe(tr.prodId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.prodId);
    const { report, run } = await reportRun(id, prod, tr.prodId, { title: 'Totals are rounded twice' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    // A person's second pull request for the same report.
    const second = await fake().simulateOpenPullRequest({
      repo: REPO,
      head: 'anna/rounding',
      title: 'Round once',
      body: `Rounds once.\n\nTracker report: ${PROD_HOST} #${report.number}`,
      login: 'anna-gh',
    });
    await merge(pr.number);
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await fake().simulateClose({ repo: REPO, number: second, login: 'anna-gh', merged: true });
    await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    await follow();
    await follow();
    const rows = async () =>
      (await w.services.db.select().from(trackerFixes).where(eq(trackerFixes.reportId, report.id))).sort(
        (a, b) => a.prNumber - b.prNumber,
      );
    expect((await rows()).map((r) => [r.prNumber, r.state])).toEqual([
      [pr.number, 'merged'],
      [second, 'merged'],
    ]);

    const posts = prod.posts.length;
    await deploy(dev, '0.1.190', 'development');
    await follow();
    expect((await rows()).map((r) => r.state)).toEqual(['development', 'development']);
    expect(prod.posts.slice(posts)).toHaveLength(1);

    await deploy(prod, '0.1.191', 'production');
    await follow();
    const after = await rows();
    expect(after.map((r) => [r.state, r.productionVersion, r.note])).toEqual([
      ['live', '0.1.191', null],
      ['live', '0.1.191', null],
    ]);
    // Both are told under the one notice's request id: the tracker got one “live” message.
    expect(after[0]?.productionRequestId).toBeTruthy();
    expect(after[1]?.productionRequestId).toBe(after[0]?.productionRequestId);
    const live = prod.posts.slice(posts + 1);
    expect(live).toHaveLength(1);
    expect(live[0]?.body).toMatchObject({ status: 'available' });
    // The thread says which fix told the customer.
    const texts = (await thread(run.id)).map((m) => m.text);
    expect(
      texts.some(
        (t) => t.includes('told once') && (t.includes(`PR #${pr.number}`) || t.includes(`PR #${second}`)),
      ),
    ).toBe(true);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('a merged fix development doesn’t run hours later (TA-61)', () => {
  it('reaches the person once, only after what development runs was looked at', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Filters reset on reload' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    await merge(pr.number);
    await follow();
    const fix = await fixRow(report.id);
    expect(fix?.state).toBe('merged');
    // The fake GitHub dates its merge by the wall clock; the world's clock is the one that moves here.
    await w.services.db
      .update(trackerFixes)
      .set({ mergedAt: w.now() })
      .where(eq(trackerFixes.id, fix?.id as string));
    const notLive = () =>
      w.services.db
        .select()
        .from(notifications)
        .where(eq(notifications.dedupKey, `tracker_not_live:${fix?.id}`));
    // Development still runs an older revision six hours on: the person hears, once.
    w.advance(7 * 60 * 60_000);
    await follow();
    await follow();
    await w.services.background.settle();
    expect(await notLive()).toHaveLength(1);
    expect((await notLive())[0]).toMatchObject({ kind: 'needs_you' });
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('reaches the person too when GitHub keeps erring on whether development runs it', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Icons are blurry on 4K screens' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    await merge(pr.number);
    await follow();
    const fix = await fixRow(report.id);
    await w.services.db
      .update(trackerFixes)
      .set({ mergedAt: w.now() })
      .where(eq(trackerFixes.id, fix?.id as string));
    await deploy(dev, '0.1.185');
    const github = fake();
    const real = github.compareStatus.bind(github);
    github.compareStatus = async () => {
      throw new Error('GitHub answered 503');
    };
    try {
      w.advance(7 * 60 * 60_000);
      await follow();
      await follow();
      await w.services.background.settle();
    } finally {
      github.compareStatus = real;
    }
    expect((await fixRow(report.id))?.state).toBe('merged');
    const rows = await w.services.db
      .select()
      .from(notifications)
      .where(eq(notifications.dedupKey, `tracker_not_live:${fix?.id}`));
    expect(rows).toHaveLength(1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('reaches the person too when GitHub keeps erring about the merged pull request', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Wi-Fi list is empty after login' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    const github = fake();
    const real = github.getPullRequest.bind(github);
    try {
      await merge(pr.number);
      // The fake GitHub dates its merge by the wall clock; the world's clock is the one that moves here.
      await w.services.db.update(pullRequests).set({ mergedAt: w.now() }).where(eq(pullRequests.id, pr.id));
      github.getPullRequest = async () => {
        throw new Error('GitHub answered 502');
      };
      const fix = await fixRow(report.id);
      await follow();
      expect((await fixRow(report.id))?.state).toBe('open');
      w.advance(7 * 60 * 60_000);
      await follow();
      await follow();
      await w.services.background.settle();
      const rows = await w.services.db
        .select()
        .from(notifications)
        .where(eq(notifications.dedupKey, `tracker_not_live:${fix?.id}`));
      expect(rows).toHaveLength(1);
    } finally {
      github.getPullRequest = real;
    }
    // GitHub answers again: the fix moves on.
    await follow();
    expect((await fixRow(report.id))?.state).toBe('merged');
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });

  it('says nothing when development turns out to run it', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const { report, run } = await reportRun(id, dev, tr.devId, { title: 'Totals round wrong' });
    await assess(run.id, bug());
    const { pr } = await fixIt(run.id, report.number);
    await merge(pr.number);
    await follow();
    const fix = await fixRow(report.id);
    await w.services.db
      .update(trackerFixes)
      .set({ mergedAt: w.now() })
      .where(eq(trackerFixes.id, fix?.id as string));
    // Whombat away for hours; development deployed it meanwhile.
    w.advance(7 * 60 * 60_000);
    await deploy(dev, '0.1.182');
    await follow();
    await w.services.background.settle();
    expect((await fixRow(report.id))?.state).toBe('live');
    const rows = await w.services.db
      .select()
      .from(notifications)
      .where(eq(notifications.dedupKey, `tracker_not_live:${fix?.id}`));
    expect(rows).toHaveLength(0);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});

describe('the live notice the tracker doesn’t take', () => {
  it('a report that changed under it twice is told on the next pass; one the tracker refuses reaches the person once', async () => {
    const id = await recipe(tr.devId, { repo: REPO, fix: { mode: 'ask' } });
    await poll(tr.devId);
    const notTold = (fixId: string | undefined) =>
      w.services.db
        .select()
        .from(notifications)
        .where(eq(notifications.dedupKey, `tracker_not_told:${fixId}:development`));

    // Two 409s in a row: not told yet, still followed, nobody bothered; the next pass tells the customer.
    const first = await reportRun(id, dev, tr.devId, { title: 'Columns lose their width' });
    await assess(first.run.id, bug());
    const one = await fixIt(first.run.id, first.report.number);
    await merge(one.pr.number);
    await follow();
    await deploy(dev, '0.1.190');
    dev.conflictsLeft = 2;
    await follow();
    await w.services.background.settle();
    const waiting = await fixRow(first.report.id);
    expect(waiting?.state).toBe('merged');
    expect(await notTold(waiting?.id)).toHaveLength(0);
    await follow();
    expect((await fixRow(first.report.id))?.state).toBe('live');
    expect(dev.reports.get(first.report.id)?.status).toBe('available');

    // The tracker refuses it outright: the thread says so and the person's Inbox has it, once.
    const second = await reportRun(id, dev, tr.devId, { title: 'Search ignores accents' });
    await assess(second.run.id, bug());
    const two = await fixIt(second.run.id, second.report.number);
    await merge(two.pr.number);
    await follow();
    await deploy(dev, '0.1.191');
    dev.refuse = 'This report can’t be changed any more.';
    await follow();
    await w.services.background.settle();
    dev.refuse = null;
    const refused = await fixRow(second.report.id);
    expect(refused?.state).toBe('live');
    const rows = await notTold(refused?.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'needs_you' });
    expect(rows[0]?.text).toContain(`#${second.report.number}`);
    await follow();
    await w.services.background.settle();
    expect(await notTold(refused?.id)).toHaveLength(1);

    // The tracker errs on every notice while it runs the fix: nothing for the person at first, once after an hour of it,
    // and the customer is still told once it answers again.
    const third = await reportRun(id, dev, tr.devId, { title: 'Sorting by date is reversed' });
    await assess(third.run.id, bug());
    const three = await fixIt(third.run.id, third.report.number);
    await merge(three.pr.number);
    await follow();
    await deploy(dev, '0.1.192');
    dev.postsDown = 500;
    await follow();
    await w.services.background.settle();
    const erring = await fixRow(third.report.id);
    expect(erring?.state).toBe('merged');
    expect(await notTold(erring?.id)).toHaveLength(0);
    w.advance(60 * 60_000);
    await follow();
    await follow();
    await w.services.background.settle();
    expect(await notTold(erring?.id)).toHaveLength(1);
    dev.postsDown = null;
    await follow();
    expect((await fixRow(third.report.id))?.state).toBe('live');
    expect(dev.reports.get(third.report.id)?.status).toBe('available');
    expect(await notTold(erring?.id)).toHaveLength(1);
    await w.ok(IDS.mara, deleteAutomation, { automationId: id });
  });
});
