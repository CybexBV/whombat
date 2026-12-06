import { describe, expect, it } from 'vitest';
import type { CompareStatus, GitHubAdapter } from '../github/adapter';
import { FakeGitHub } from '../github/fake';
import { landedAsApproved, landingOnMain } from './gate';

const sha = (c: string) => c.repeat(40);
const M0 = sha('0');
const M1 = sha('1');
const A = sha('a');
const L = sha('f');

/**
 * Main M0; the approved branch commit A changes `f`; someone else's landing M1 changed `f` too; the landing L merges
 * A onto M1. `kept` is what L changed on top of M1: the branch's `f` when the merge kept it, nothing when it took
 * main's copy and dropped the reviewed work.
 */
function repo(kept: string[]): GitHubAdapter {
  const parents: Record<string, string[]> = { [L]: [M1, A], [A]: [M0], [M1]: [M0] };
  const holds: Record<string, string[]> = { [L]: [M0, M1, A], [A]: [M0], [M1]: [M0] };
  const files: Record<string, string[]> = {
    [`${A}..${L}`]: ['f'],
    [`${A}..${M1}`]: ['f'],
    [`${M1}..${L}`]: kept,
    [`${M1}..${A}`]: ['f'],
  };
  return {
    commitParents: async (_r: string, s: string) => parents[s] ?? null,
    compareStatus: async (_r: string, base: string, head: string): Promise<CompareStatus> =>
      base === head ? 'identical' : holds[head]?.includes(base) ? 'ahead' : 'diverged',
    compareFiles: async (_r: string, base: string, head: string) => {
      const f = files[`${base}..${head}`];
      return f ? { files: f, truncated: false } : null;
    },
  } as unknown as GitHubAdapter;
}

describe('a landing on a file the default branch changed too', () => {
  it('passes when the merge kept the branch’s change', async () => {
    expect(await landedAsApproved(repo(['f']), 'o/r', L, A, M1)).toBe(M1);
  });

  it('fails when the merge took the default branch’s copy and dropped the reviewed change', async () => {
    expect(await landedAsApproved(repo([]), 'o/r', L, A, M1)).toBeNull();
  });
});

const REPO = 'o/landing';

/**
 * A repository whose default branch has one commit (what Whombat saw there at the gate) and a branch from it with the
 * approved commit. In memory, so the landing shapes run without a database.
 */
async function landingRepo() {
  const gh = new FakeGitHub();
  await gh.addRepo({ fullName: REPO, defaultBranch: 'main' });
  const mainSeen = await gh.simulateCommitOn({
    repo: REPO,
    branch: 'main',
    message: 'Start',
    files: ['README.md'],
  });
  const approved = await gh.simulateCommitOn({
    repo: REPO,
    branch: 'work',
    parent: mainSeen,
    files: ['apps/web/src/report.tsx'],
  });
  const commit = (c: {
    branch: string;
    parent?: string;
    merge?: string;
    files?: string[];
    message?: string;
  }) => gh.simulateCommitOn({ repo: REPO, files: [], ...c });
  /** Someone else's landing on the default branch: their branch merged in, as the landing step does. */
  const landElsewhere = async (files: string[]) => {
    const theirs = await commit({ branch: 'theirs', parent: mainSeen, files });
    return commit({
      branch: 'main',
      message: 'Merge someone else’s branch',
      parent: mainSeen,
      merge: theirs,
    });
  };
  /**
   * What the check confirms once the lead says it landed `reported`, read as the gate reads it: from the default
   * branch's newest commit, not from the lead's line. The default branch before the landing, or null (a pause).
   */
  const confirmed = async (reported: string) => {
    const [head] = await gh.listCommits(REPO, { limit: 1 });
    if (!head) return null;
    const status = await gh.compareStatus(REPO, reported, head.sha);
    if (reported !== head.sha && status !== 'ahead' && status !== 'identical') return null;
    const checked = await landingOnMain(gh, REPO, approved, head.sha, mainSeen);
    return checked ? landedAsApproved(gh, REPO, checked, approved, mainSeen) : null;
  };
  return { gh, mainSeen, approved, commit, landElsewhere, confirmed };
}

describe('what landed, checked on the default branch', () => {
  it('accepts the landing step’s merge after someone else landed, and a fast-forward of exactly what passed', async () => {
    // Someone else lands first; the landing step merges that into the branch, adds What's new, then merges the branch
    // into the default branch with the default branch as the first parent.
    const merged = await landingRepo();
    const other = await merged.landElsewhere(['y.ts']);
    const synced = await merged.commit({ branch: 'work', parent: merged.approved, merge: other });
    const news = await merged.commit({
      branch: 'work',
      parent: synced,
      files: ['docs/changelog.d/report.md'],
    });
    const landed = await merged.commit({ branch: 'main', message: 'Merge', parent: other, merge: news });
    expect(await merged.confirmed(landed)).toBe(other);

    const fast = await landingRepo();
    await fast.gh.simulateFastForward({ repo: REPO, branch: 'main', to: fast.approved });
    expect(await fast.confirmed(fast.approved)).toBe(fast.mainSeen);

    // `land --app` bumps apps/web/package.json and lockfile merges refresh appliance/nix/fixed-hashes.json.
    const appBump = await landingRepo();
    const bumped = await appBump.commit({
      branch: 'work',
      parent: appBump.approved,
      files: ['apps/web/package.json', 'appliance/nix/fixed-hashes.json'],
    });
    const appLanded = await appBump.commit({
      branch: 'main',
      message: 'Merge app bump',
      parent: appBump.mainSeen,
      merge: bumped,
    });
    expect(await appBump.confirmed(appLanded)).toBe(appBump.mainSeen);
  });

  it('refuses a landing that brings anything nobody checked, whatever commit the lead names', async () => {
    // A change made after the check rides along on a file the default branch changed too.
    const rides = await landingRepo();
    const other = await rides.landElsewhere(['z.ts']);
    const sneaked = await rides.commit({ branch: 'work', parent: rides.approved, files: ['z.ts'] });
    const ridden = await rides.commit({ branch: 'main', message: 'Merge', parent: other, merge: sneaked });
    expect(await rides.confirmed(ridden)).toBeNull();

    // What the landing merged as the default branch holds a commit of the lead's own.
    const own = await landingRepo();
    const fix = await own.commit({
      branch: 'main',
      message: 'Quick fix',
      files: ['apps/server/src/keys/extra.ts'],
    });
    const ownLanded = await own.commit({
      branch: 'main',
      message: 'Merge',
      parent: fix,
      merge: own.approved,
    });
    expect(await own.confirmed(ownLanded)).toBeNull();

    // The lead names the approved commit, but a fix nobody checked went on top before the merge.
    const named = await landingRepo();
    const onTop = await named.commit({
      branch: 'work',
      parent: named.approved,
      files: ['apps/server/src/keys/extra.ts'],
    });
    await named.commit({ branch: 'main', message: 'Merge', parent: named.mainSeen, merge: onTop });
    expect(await named.confirmed(named.approved)).toBeNull();

    // The lead names its branch's last commit, but the merge itself changes a file nobody checked.
    const merge = await landingRepo();
    const news = await merge.commit({
      branch: 'work',
      parent: merge.approved,
      files: ['docs/changelog.d/report.md'],
    });
    await merge.commit({
      branch: 'main',
      message: 'Merge',
      parent: merge.mainSeen,
      merge: news,
      files: ['apps/server/src/keys/extra.ts'],
    });
    expect(await merge.confirmed(news)).toBeNull();
  });
});
