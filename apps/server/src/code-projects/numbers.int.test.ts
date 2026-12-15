/**
 * Today's numbers (docs/decisions/projects-place.md) against the stand-in GitHub: each change on the default branch kept
 * once per repository, its kind from its pull request's labels or its title or Dusty's reading, issues closed as
 * completed, changes that reached Beta, and the counts of today and the week. Needs Postgres: the changes and days are
 * kept there, and the reading goes through the commit pipeline into a queued turn.
 */
import { addDays, type DayWindow, dayWindowOf, startOfDay } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dispatches, repoChanges, runtimeReleases } from '../db/schema/index';
import type { FakeGitHub } from '../github/fake';
import { IDS } from '../seed/test-world';
import { useFinishOverridesForTests } from '../t3code/finish';
import { fakeOf } from '../test/github';
import { useTestServer } from '../test/harness';
import { CODE_KINDS_RETRY_MS, codeKindsContextOf, startCodeKinds, writeCodeKinds } from './kinds';
import { type RepoRef, tileOf, todayOf } from './numbers';
import { refreshRepoNumbers } from './numbers-read';

const t = useTestServer({ seed: true });
const TZ = 'Europe/Amsterdam';
const settled = { today: 0, week: 0 };

let fake: FakeGitHub;
let window: DayWindow;
let widgets: RepoRef;
/** Today, safely inside the day whatever the hour. */
let today: Date;
const daysAgo = (n: number) =>
  new Date(startOfDay(addDays(window.day, -n), TZ).getTime() + 3600_000).toISOString();

function ok<R>(res: { status: string; result?: R }): R {
  if (res.status !== 'ok' || res.result === undefined) throw new Error(res.status);
  return res.result;
}

const asAgent = () => ({ burrowId: t.burrowId, actorId: IDS.dusty });
const numbers = (repos: RepoRef[], betaBox = false) =>
  todayOf(t.services, t.burrowId, repos, { now: new Date(), timeZone: TZ, betaBox, settled });
const refresh = (ref: RepoRef, betaBox = false) =>
  refreshRepoNumbers(t.services, t.burrowId, ref, {
    window: dayWindowOf(new Date(), TZ),
    betaBox,
    force: true,
  });

beforeAll(async () => {
  fake = fakeOf(t);
  const now = new Date();
  window = dayWindowOf(now, TZ);
  today = new Date((window.todayStart.getTime() + now.getTime()) / 2);
  const repo = await fake.addRepo({ fullName: 'acme/widgets' });
  widgets = { githubRepoId: repo.id, repo: 'acme/widgets', whombat: false };
  // Before the week: never kept.
  await fake.simulateCommitOn({
    repo: widgets.repo,
    branch: 'main',
    message: 'Start the project',
    at: daysAgo(9),
  });
  // A new feature by its title, three days ago.
  const dark = await fake.simulateOpenPullRequest({
    repo: widgets.repo,
    head: 'dark-mode',
    title: 'feat: dark mode',
    login: 'mara',
  });
  await fake.simulateClose({
    repo: widgets.repo,
    number: dark,
    login: 'mara',
    merged: true,
    at: daysAgo(3),
    message: 'Merge pull request #1 from acme/dark-mode',
  });
  // A fix by its label, today.
  const save = await fake.simulateOpenPullRequest({
    repo: widgets.repo,
    head: 'save',
    title: 'Saving works again',
    login: 'mara',
    labels: ['bug'],
  });
  await fake.simulateClose({
    repo: widgets.repo,
    number: save,
    login: 'mara',
    merged: true,
    at: today.toISOString(),
    message: 'Saving works again (#2)',
  });
  // Pushed straight to main today; nothing says what it is but its What's new line.
  await fake.simulateCommitOn({
    repo: widgets.repo,
    branch: 'main',
    message: 'Tidy the settings page',
    at: new Date(today.getTime() + 1000).toISOString(),
    files: ['docs/changelog.md', 'apps/web/src/settings.tsx'],
    patches: {
      'docs/changelog.md': '@@ -1,2 +1,3 @@\n # What’s new\n+- Settings remember the tab you opened last.',
    },
  });
  // Issues: one done today, one done two days ago, one closed as not planned.
  for (const [title, reason, at] of [
    ['Crash on save', 'completed', today.toISOString()],
    ['Slow start', 'completed', daysAgo(2)],
    ['Add a fax export', 'not_planned', today.toISOString()],
  ] as const) {
    const number = await fake.simulateOpenIssue({ repo: widgets.repo, title, login: 'mara' });
    await fake.simulateIssueState({ repo: widgets.repo, number, state: 'closed', reason, at });
  }
});

afterAll(() => useFinishOverridesForTests(t.services, null));

describe('today’s numbers', () => {
  it('keeps each change once and counts today and the week', async () => {
    await refresh(widgets);
    await refresh(widgets);
    const kept = await t.services.db
      .select({ title: repoChanges.title, kind: repoChanges.kind, kindFrom: repoChanges.kindFrom })
      .from(repoChanges)
      .where(and(eq(repoChanges.burrowId, t.burrowId), eq(repoChanges.githubRepoId, widgets.githubRepoId)));
    expect(kept).toHaveLength(3);
    expect(kept.map((k) => [k.kind, k.kindFrom]).sort()).toEqual([
      [null, null],
      ['feature', 'title'],
      ['fix', 'labels'],
    ]);

    // Two code projects on one repository count it once.
    const n = await numbers([widgets, { ...widgets }]);
    expect(n).toMatchObject({
      day: window.day,
      landed: { today: 2, week: 3, byPr: 1 },
      fixes: { today: 1, week: 1 },
      features: { today: 0, week: 1 },
      pending: 1,
      issues: { today: 1, week: 2 },
      beta: null,
      github: true,
    });
    expect(n.asOf).not.toBeNull();

    // Read a moment ago: a view reads Postgres, not GitHub.
    const reads = fake.reads.length;
    await numbers([widgets]);
    expect(fake.reads.length).toBe(reads);

    const landed = await tileOf(t.services, t.burrowId, 'landed', [widgets], {
      now: new Date(),
      timeZone: TZ,
      range: 'week',
      betaBox: false,
    });
    expect(landed.changes?.map((c) => [c.title, c.pullRequest?.number ?? null])).toEqual([
      ['Tidy the settings page', null],
      ['Saving works again', 2],
      ['Dark mode', 1],
    ]);
    const issues = await tileOf(t.services, t.burrowId, 'issues', [widgets], {
      now: new Date(),
      timeZone: TZ,
      range: 'today',
      betaBox: false,
    });
    expect(issues.issues?.map((i) => i.title)).toEqual(['Crash on save']);

    // Without a repository on GitHub only the settled threads count.
    expect((await numbers([])).github).toBe(false);
  });

  it('has Dusty read what no signal names, and counts it once read', async () => {
    const started = ok(
      await t.services.pipeline.commit(
        startCodeKinds,
        { runtime: { provider: 'claude' }, personId: IDS.mara, ready: true },
        asAgent(),
      ),
    );
    expect(started).toMatchObject({ state: 'reading', changes: 1 });
    const [turn] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, started.dispatchId as string));
    expect(turn?.trigger).toBe('code_kinds');
    if (!turn) throw new Error('no turn');
    const context = await codeKindsContextOf(t.services.db, turn);
    const [change] = context?.changes ?? [];
    expect(change).toMatchObject({
      repo: 'acme/widgets',
      title: 'Tidy the settings page',
      whatsNew: 'Settings remember the tab you opened last.',
      paths: ['docs/changelog.md', 'apps/web/src/settings.tsx'],
    });
    // One reading at a time.
    expect(
      ok(
        await t.services.pipeline.commit(
          startCodeKinds,
          { runtime: { provider: 'claude' }, personId: IDS.mara, ready: true },
          asAgent(),
        ),
      ).state,
    ).toBe('busy');

    const written = ok(
      await t.services.pipeline.commit(
        writeCodeKinds,
        { dispatchId: turn.id, kinds: [{ sha: (change?.sha ?? '').slice(0, 7), kind: 'feature' }] },
        asAgent(),
      ),
    );
    expect(written.kept).toBe(1);
    const n = await numbers([widgets]);
    expect(n).toMatchObject({ pending: 0, features: { today: 1, week: 2 } });
    const features = await tileOf(t.services, t.burrowId, 'features', [widgets], {
      now: new Date(),
      timeZone: TZ,
      range: 'week',
      betaBox: false,
    });
    expect(features.changes?.map((c) => c.kindFrom)).toEqual(['reading', 'title']);
  });

  it('counts a change as neither after a few tries without an AI', async () => {
    const sha = await fake.simulateCommitOn({
      repo: widgets.repo,
      branch: 'main',
      message: 'Bump the version',
      at: new Date().toISOString(),
    });
    await refresh(widgets);
    const row = () =>
      t.services.db
        .select({ kind: repoChanges.kind, kindFrom: repoChanges.kindFrom, kindTries: repoChanges.kindTries })
        .from(repoChanges)
        .where(and(eq(repoChanges.burrowId, t.burrowId), eq(repoChanges.sha, sha)))
        .then((r) => r[0]);
    for (let i = 0; i < 3; i++) {
      // The next try waits a little: as if that time passed.
      await t.services.db
        .update(repoChanges)
        .set({ kindTriedAt: new Date(Date.now() - CODE_KINDS_RETRY_MS - 1000) })
        .where(eq(repoChanges.sha, sha));
      const started = ok(
        await t.services.pipeline.commit(
          startCodeKinds,
          { runtime: { provider: 'claude' }, personId: IDS.mara, ready: false },
          asAgent(),
        ),
      );
      expect(started.state).toBe('later');
    }
    expect(await row()).toEqual({ kind: 'other', kindFrom: null, kindTries: 3 });
    expect((await numbers([widgets])).pending).toBe(0);
  });

  it('dates each change that reached Beta by the first build that had it, on a first read of the week', async () => {
    const repo = await fake.addRepo({ fullName: 'acme/whombat' });
    const own: RepoRef = { githubRepoId: repo.id, repo: 'acme/whombat', whombat: true };
    const commit = (message: string, files: string[], at: string) =>
      fake.simulateCommitOn({ repo: own.repo, branch: 'main', message, files, at });
    const hours = (at: string, n: number) => new Date(new Date(at).getTime() + n * 3600_000);
    const first = await commit('Faster start', ['apps/server/src/start.ts'], daysAgo(5));
    const docs = await commit('Explain the start', ['docs/start.md'], daysAgo(4));
    // Landed while the earlier build was on its way: that build was made without it.
    const late = await commit('Quicker lists', ['apps/web/src/lists.ts'], daysAgo(3));
    const recent = await commit('Sharper icons', ['apps/web/src/icons.ts'], daysAgo(1));
    await commit(
      'Calmer colours',
      ['apps/web/src/colours.ts'],
      new Date(today.getTime() + 2000).toISOString(),
    );
    // Three releases ran here: one before the week, one made from `docs` three days ago, and the running one today.
    const earlier = { releaseId: 'whombat-test.2', version: '0.2.1', firstStartedAt: hours(daysAgo(3), 1) };
    await t.services.db.insert(runtimeReleases).values([
      { releaseId: 'whombat-test.1', version: '0.2.0', firstStartedAt: new Date(daysAgo(8)) },
      { ...earlier, runs: { commit: docs } },
      { releaseId: 'whombat-test.3', version: '0.2.2', firstStartedAt: today },
    ]);
    const config = t.services.config as { WHOMBAT_RELEASE_ID?: string };
    const was = config.WHOMBAT_RELEASE_ID;
    config.WHOMBAT_RELEASE_ID = 'whombat-test.3';
    try {
      useFinishOverridesForTests(t.services, { buildSha: () => recent });
      await refresh(own, true);
      const stamped = await t.services.db
        .select({ sha: repoChanges.sha, betaAt: repoChanges.betaAt, betaVersion: repoChanges.betaVersion })
        .from(repoChanges)
        .where(and(eq(repoChanges.burrowId, t.burrowId), eq(repoChanges.githubRepoId, own.githubRepoId)));
      const of = (sha: string) => stamped.find((r) => r.sha === sha);
      expect(of(first)).toMatchObject({ betaAt: earlier.firstStartedAt, betaVersion: '0.2.1' });
      expect(of(late)?.betaAt).toEqual(today);
      expect(of(recent)?.betaAt).toEqual(today);
      // Docs change nothing a Whombat runs; the newest isn't in the running build yet.
      expect(stamped.filter((r) => r.betaAt)).toHaveLength(3);
      expect((await numbers([own], true)).beta).toEqual({ today: 2, week: 3 });
      const beta = await tileOf(t.services, t.burrowId, 'beta', [own], {
        now: new Date(),
        timeZone: TZ,
        range: 'today',
        betaBox: true,
      });
      expect(beta.beta?.map((b) => b.sha).sort()).toEqual([recent, late].sort());
      // Not a Beta Whombat: no Reached Beta.
      expect((await numbers([own], false)).beta).toBeNull();
    } finally {
      config.WHOMBAT_RELEASE_ID = was;
      await t.services.db
        .delete(runtimeReleases)
        .where(inArray(runtimeReleases.releaseId, ['whombat-test.1', 'whombat-test.2', 'whombat-test.3']));
    }
  });
});
