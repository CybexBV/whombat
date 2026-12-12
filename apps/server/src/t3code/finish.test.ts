import type { UpdateFacts } from '@whombat/control-contracts/local';
import { describe, expect, it } from 'vitest';
import type { T3WatchFinish } from '../db/schema/index';
import type { GhCommit } from '../github/adapter';
import {
  affectsRuntime,
  BETA_STOP_MS,
  decideFinish,
  type FinishDecisionInput,
  findBranchMerge,
  isRuntimePath,
  NOT_LANDED_STOP_MS,
  OWN_REPOSITORY,
  RELEASE_LATE_MS,
} from './finish';

const MERGE = 'a'.repeat(40);
const BUILD = 'b'.repeat(40);
const T0 = new Date('2026-12-03T12:00:00.000Z');
const after = (ms: number) => new Date(T0.getTime() + ms);

function baseInput(over: Partial<FinishDecisionInput> = {}): FinishDecisionInput {
  return {
    line: 'beta',
    repo: OWN_REPOSITORY,
    github: { pr: 'none', mergeCommit: null },
    buildSha: BUILD,
    channel: 'development',
    updateFacts: null,
    prev: null,
    runEndedAt: T0,
    now: T0,
    ...over,
  };
}

function windowFacts(until?: string): UpdateFacts {
  return {
    state: 'Staged',
    current: 'whombat-20261202.1',
    candidate: 'whombat-20261203.1',
    lastCheckedAt: T0.toISOString(),
    deferredReason: null,
    failure: null,
    waiting: {
      reason: 'window',
      since: T0.toISOString(),
      blockers: [],
      ...(until ? { until } : {}),
    },
  };
}

describe('runtime path rule (affectsRuntime / isRuntimePath)', () => {
  it('treats runtime and box web app code, shared packages, patches and workspace manifests as runtime', () => {
    for (const path of [
      'apps/server/src/t3code/finish.ts',
      'apps/runner/src/turn/reply.ts',
      'apps/agent-net/src/index.ts',
      'apps/cli/src/bin.ts',
      'apps/web/src/App.tsx',
      'packages/core/src/contracts/runner.ts',
      'packages/agent-runtime/whombat-skills/expert/SKILL.md',
      'packages/agent-runtime/whombat-skills/expert/references/assistant.md',
      'scripts/package/src/build.ts',
      'scripts/guards.sh',
      'scripts/scan-artifacts.sh',
      'patches/some-dep.patch',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.base.json',
      'docs/changelog.md',
      'apps/mobile/package.json',
      'contracts/conformance/package.json',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
    ]) {
      expect(isRuntimePath(path), path).toBe(true);
    }
  });

  it('treats appliance, hosts, docs (except changelog), mobile, widget, visual baselines and tests as non-runtime', () => {
    for (const path of [
      'appliance/nix/modules/manager.nix',
      'appliance/manager/internal/update/journal.go',
      'hosts/cmd/whombat-agent/main.go',
      'hosts/internal/hub/server.go',
      'docs/decisions/factory.md',
      'docs/architecture/software-work.md',
      'docs/changelog.d/t3-feature.md',
      'apps/mobile/src/App.tsx',
      'apps/widget/src/index.ts',
      'apps/web/visual/home.png',
      'apps/server/src/t3code/finish.test.ts',
      'apps/server/src/t3code/finish.int.test.ts',
      'apps/server/src/test/harness.ts',
      'apps/web/src/Button.stories.tsx',
      'packages/core/src/__tests__/foo.ts',
      'apps/web/e2e-managed/flow.ts',
      'contracts/go/local/types.go',
      'scripts/file-size/sizes.ts',
      'tools/digger-yardstick/src/dev-box.ts',
      'ci/platform/jobs.json',
      '.github/workflows/ci.yml',
      'README.md',
      'DECISIONS.md',
      'CLAUDE.md',
    ]) {
      expect(isRuntimePath(path), path).toBe(false);
    }
  });

  it('is conservative when unsure: unknown paths, missing or truncated file lists count as runtime', () => {
    expect(isRuntimePath('new-runtime-dir/module.ts')).toBe(true);
    expect(isRuntimePath('unknown-root-file.txt')).toBe(true);
    expect(affectsRuntime(null)).toBe(true);
    expect(affectsRuntime(['appliance/flake.nix'], true)).toBe(true);
    expect(affectsRuntime([])).toBe(false);
    expect(affectsRuntime(['appliance/flake.nix', 'hosts/go.mod'])).toBe(false);
    expect(affectsRuntime(['appliance/flake.nix', 'apps/server/src/t3code/finish.ts'])).toBe(true);
  });
});

describe('findBranchMerge', () => {
  const commit = (sha: string, message: string, at: string, committedAt?: string): GhCommit => ({
    sha,
    message,
    authorName: 'John',
    authorEmail: null,
    authorLogin: 'john',
    at,
    ...(committedAt ? { committedAt } : {}),
  });

  it('finds the newest Merge branch commit at or after armedAt with exact branch name', () => {
    const armedAt = T0;
    const commits: GhCommit[] = [
      commit('1'.repeat(40), "Merge branch 't3/my-branch-2': other", after(60_000).toISOString()),
      commit('2'.repeat(40), 'Merge origin/main into t3/my-branch', after(50_000).toISOString()),
      commit('3'.repeat(40), "Merge branch 't3/my-branch': the fix", after(30_000).toISOString()),
      commit(
        '4'.repeat(40),
        "Merge branch 't3/my-branch': earlier",
        new Date(T0.getTime() - 60_000).toISOString(),
      ),
    ];
    expect(findBranchMerge(commits, 't3/my-branch', armedAt)?.sha).toBe('3'.repeat(40));
  });

  it('ignores merge commits made before armedAt and empty branch names', () => {
    const commits: GhCommit[] = [
      commit('4'.repeat(40), "Merge branch 't3/old'", new Date(T0.getTime() - 1000).toISOString()),
    ];
    expect(findBranchMerge(commits, 't3/old', T0)).toBeNull();
    expect(findBranchMerge(commits, '  ', T0)).toBeNull();
  });

  it('prefers committer timestamp when checking armedAt', () => {
    const commits: GhCommit[] = [
      commit(
        '5'.repeat(40),
        "Merge branch 't3/rebased'",
        new Date(T0.getTime() - 600_000).toISOString(),
        after(10_000).toISOString(),
      ),
    ];
    expect(findBranchMerge(commits, 't3/rebased', T0)?.sha).toBe('5'.repeat(40));
  });
});

describe('decideFinish', () => {
  it.each([
    'pr_open',
    'pr_failed',
    'pr_waiting',
    'pr_draft',
    'pr_closed',
    'wrong_target',
    'changed',
    'unverified',
  ] as const)('follows a %s pull request until its state changes or the watch expires', (pr) => {
    const github = { pr, mergeCommit: null };
    expect(decideFinish(baseInput({ line: 'pr', github }))).toMatchObject({
      state: pr,
      tell: true,
      terminal: false,
    });
    expect(
      decideFinish(
        baseInput({
          line: 'pr',
          github,
          prev: { state: pr, told: pr, checkedAt: T0.toISOString() },
          now: after(NOT_LANDED_STOP_MS),
        }),
      ),
    ).toMatchObject({ state: pr, tell: false, terminal: true });
  });

  it('keeps waiting for a ready pull request to land and requires a verified merge and Beta channel', () => {
    expect(
      decideFinish(baseInput({ line: 'landed', github: { pr: 'pr_ready', mergeCommit: null } })),
    ).toMatchObject({ state: 'pr_ready', terminal: false });
    expect(decideFinish(baseInput({ github: { pr: 'landed', mergeCommit: null } }))).toMatchObject({
      state: 'unverified',
    });
    expect(
      decideFinish(
        baseInput({ github: { pr: 'landed', mergeCommit: MERGE }, buildSha: MERGE, channel: null }),
      ),
    ).toMatchObject({ state: 'landed', terminal: false });
  });

  it('handles the pr finish line: checked -> pr_ready, merged -> landed, none -> not_landed until 24h stop', () => {
    expect(
      decideFinish(baseInput({ line: 'pr', github: { pr: 'pr_ready', mergeCommit: null } })),
    ).toMatchObject({
      state: 'pr_ready',
      commit: null,
      tell: true,
      terminal: true,
    });

    expect(
      decideFinish(baseInput({ line: 'pr', github: { pr: 'landed', mergeCommit: MERGE } })),
    ).toMatchObject({
      state: 'landed',
      commit: MERGE,
      tell: true,
      terminal: true,
    });

    // Before 24 hours: not_landed does not wake again and keeps watching.
    expect(
      decideFinish(
        baseInput({
          line: 'pr',
          github: { pr: 'none', mergeCommit: null },
          now: after(NOT_LANDED_STOP_MS - 1_000),
        }),
      ),
    ).toMatchObject({ state: 'not_landed', tell: false, terminal: false });

    // At 24 hours: wakes once and stops.
    expect(
      decideFinish(
        baseInput({
          line: 'pr',
          github: { pr: 'none', mergeCommit: null },
          now: after(NOT_LANDED_STOP_MS),
        }),
      ),
    ).toMatchObject({ state: 'not_landed', tell: true, terminal: true });

    // Already told at 24h: does not wake a second time.
    expect(
      decideFinish(
        baseInput({
          line: 'pr',
          github: { pr: 'none', mergeCommit: null },
          prev: { state: 'not_landed', checkedAt: T0.toISOString(), told: 'not_landed' },
          now: after(NOT_LANDED_STOP_MS + 60_000),
        }),
      ),
    ).toMatchObject({ state: 'not_landed', tell: false, terminal: true });
  });

  it('handles the landed finish line: ends at landed once merged, stops at 24h if never landed', () => {
    expect(
      decideFinish(baseInput({ line: 'landed', github: { pr: 'none', mergeCommit: null } })),
    ).toMatchObject({ state: 'not_landed', tell: false, terminal: false });

    expect(
      decideFinish(baseInput({ line: 'landed', github: { pr: 'none', mergeCommit: MERGE } })),
    ).toMatchObject({ state: 'landed', commit: MERGE, tell: true, terminal: true });

    expect(
      decideFinish(
        baseInput({
          line: 'landed',
          github: { pr: 'none', mergeCommit: null },
          now: after(NOT_LANDED_STOP_MS),
        }),
      ),
    ).toMatchObject({ state: 'not_landed', tell: true, terminal: true });
  });

  it('beta line returns landed_only for other repos, non-runtime changes, or Production channel', () => {
    expect(
      decideFinish(
        baseInput({
          line: 'beta',
          repo: 'acme/other-repo',
          github: { pr: 'none', mergeCommit: MERGE },
        }),
      ),
    ).toMatchObject({ state: 'landed_only', commit: MERGE, tell: true, terminal: true });

    expect(
      decideFinish(
        baseInput({
          line: 'beta',
          github: {
            pr: 'none',
            mergeCommit: MERGE,
            changedFiles: ['appliance/nix/modules/manager.nix', 'hosts/cmd/whombat-agent/main.go'],
            changedFilesTruncated: false,
          },
        }),
      ),
    ).toMatchObject({ state: 'landed_only', commit: MERGE, tell: true, terminal: true });

    expect(
      decideFinish(
        baseInput({
          line: 'beta',
          channel: 'production',
          github: {
            pr: 'none',
            mergeCommit: MERGE,
            changedFiles: ['apps/server/src/t3code/finish.ts'],
          },
        }),
      ),
    ).toMatchObject({ state: 'landed_only', commit: MERGE, tell: true, terminal: true });

    // Unknown channel does not trigger landed_only (release_late covers it).
    expect(
      decideFinish(
        baseInput({
          line: 'beta',
          channel: null,
          github: {
            pr: 'none',
            mergeCommit: MERGE,
            changedFiles: ['apps/server/src/t3code/finish.ts'],
            buildCompare: 'behind',
          },
        }),
      ),
    ).toMatchObject({ state: 'landed', commit: MERGE, tell: true, terminal: false });
  });

  it('beta line transitions landed -> release_waits -> in_beta and release_late -> 7d quiet stop', () => {
    // 1. Just landed, build behind: landed (non-terminal).
    const step1 = decideFinish(
      baseInput({
        repo: 'cybexbv/WHOMBAT', // case-insensitive match to OWN_REPOSITORY
        github: {
          pr: 'none',
          mergeCommit: MERGE,
          changedFiles: ['apps/server/src/t3code/finish.ts'],
          buildCompare: 'behind',
        },
      }),
    );
    expect(step1).toMatchObject({ state: 'landed', commit: MERGE, tell: true, terminal: false });

    const prevLanded: T3WatchFinish = {
      state: 'landed',
      commit: MERGE,
      landedAt: T0.toISOString(),
      checkedAt: T0.toISOString(),
      told: 'landed',
    };

    // 2. Staged update waits for update window (even past 3h, window takes precedence over late).
    const until = '2026-12-04T02:00:00.000Z';
    const step2 = decideFinish(
      baseInput({
        github: { pr: 'none', mergeCommit: MERGE, buildCompare: 'behind' },
        updateFacts: windowFacts(until),
        prev: prevLanded,
        now: after(RELEASE_LATE_MS + 60_000),
      }),
    );
    expect(step2).toMatchObject({
      state: 'release_waits',
      commit: MERGE,
      until,
      tell: true,
      terminal: false,
    });

    const prevWaits: T3WatchFinish = {
      ...prevLanded,
      state: 'release_waits',
      until,
      told: 'release_waits',
    };

    // Brief clearing of `waiting` before 3h keeps release_waits instead of regressing to landed.
    expect(
      decideFinish(
        baseInput({
          github: { pr: 'none', mergeCommit: MERGE, buildCompare: 'behind' },
          updateFacts: null,
          prev: prevWaits,
          now: after(60 * 60_000),
        }),
      ),
    ).toMatchObject({ state: 'release_waits', tell: false, terminal: false });

    // 3. No update waiting past 3 hours: release_late.
    const step3 = decideFinish(
      baseInput({
        github: { pr: 'none', mergeCommit: MERGE, buildCompare: 'behind' },
        updateFacts: null,
        prev: prevLanded,
        now: after(RELEASE_LATE_MS),
      }),
    );
    expect(step3).toMatchObject({ state: 'release_late', commit: MERGE, tell: true, terminal: false });

    // 4. Build commit contains the merge (`ahead` or `identical`): in_beta, terminal.
    expect(
      decideFinish(
        baseInput({
          github: { pr: 'none', mergeCommit: MERGE, buildCompare: 'ahead' },
          prev: { ...prevLanded, state: 'release_late', told: 'release_late' },
          now: after(RELEASE_LATE_MS + 30 * 60_000),
        }),
      ),
    ).toMatchObject({ state: 'in_beta', commit: MERGE, tell: true, terminal: true });

    expect(
      decideFinish(
        baseInput({
          github: { pr: 'none', mergeCommit: MERGE, buildCompare: 'behind' },
          buildSha: MERGE, // exact same SHA counts as identical
          prev: prevLanded,
        }),
      ),
    ).toMatchObject({ state: 'in_beta', commit: MERGE, tell: true, terminal: true });

    // 5. Seven days after landing without in_beta: stops quietly without waking.
    expect(
      decideFinish(
        baseInput({
          github: { pr: 'none', mergeCommit: MERGE, buildCompare: 'behind' },
          prev: { ...prevLanded, state: 'release_late', told: 'release_late' },
          now: after(BETA_STOP_MS),
        }),
      ),
    ).toMatchObject({ tell: false, terminal: true, quietStop: true });
  });
});
