/**
 * The proof that a thread of the person's is finished (docs/decisions/projects-place.md): merged after its latest run
 * started, nothing on its branch or in its items after the merge, its last push done, quiet two hours and waiting for
 * nothing; anything else leaves it to the person with why. T3 Code's reads and GitHub are stand-ins.
 */
import { describe, expect, it } from 'vitest';
import type { CompareStatus, GhCommit, GhPullRequest } from '../github/adapter';
import type { SettleCheck } from '../t3code/settle';
import { threadStateOf } from '../t3code/threads';
import { PROOF_PAGE, PROOF_PAGES, type ProofReads, proveFinished } from './settle-proof';

const NOW = new Date('2026-12-15T12:00:00Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const QUIET_MS = 2 * 3_600_000;
const REPO = 'acme/site';
const BRANCH = 't3/fix-login';

type Item = Record<string, unknown>;

interface World {
  status?: string;
  branch?: string | null;
  startedMin?: number;
  endedMin?: number;
  pending?: number;
  settled?: boolean;
  items?: Item[];
  prs?: Partial<GhPullRequest>[];
  commits?: GhCommit[];
  branchOnGitHub?: boolean;
  compare?: Record<string, CompareStatus>;
  check?: SettleCheck['ok'] | 'unreadable';
  github?: 'none' | 'fails';
}

const command = (position: number, minutesAgo: number, text: string, status = 'completed'): Item => ({
  position,
  type: 'command_execution',
  status,
  text,
  updatedAt: ago(minutesAgo),
  runId: 'run-2',
});

/** A thread that pushed, opened and merged its pull request through `gh`, then reported. */
const SHIPPED: Item[] = [
  { position: 0, type: 'user_message', status: 'completed', text: 'Fix the login', runId: 'run-2' },
  {
    position: 1,
    type: 'file_change',
    status: 'completed',
    text: 'src/login.ts',
    updatedAt: ago(230),
    runId: 'run-2',
  },
  command(2, 200, '$ git commit -m "fix login"'),
  command(3, 190, '$ git push origin t3/fix-login'),
  command(4, 179, '$ gh pr merge 12 --squash'),
  {
    position: 5,
    type: 'assistant_message',
    status: 'completed',
    text: 'Merged.',
    updatedAt: ago(178),
    runId: 'run-2',
  },
];

/** The item one place further on (or back). */
const moved = (by: number) => (item: Item) => ({ ...item, position: Number(item.position) + by });

const MERGED_PR: Partial<GhPullRequest> = {
  number: 12,
  headRef: BRANCH,
  baseRef: 'main',
  fork: null,
  merged: true,
  state: 'closed',
  mergedAt: ago(180),
  headSha: 'a'.repeat(40),
};

/** `land`'s merge commit on the default branch. */
const landMerge: GhCommit = {
  sha: 'b'.repeat(40),
  message: `Merge branch '${BRANCH}'`,
  authorName: null,
  authorEmail: null,
  authorLogin: null,
  at: ago(178),
  committedAt: ago(178),
};

function tailOf(w: World, items: Item[]) {
  const status = w.status ?? 'completed';
  return {
    thread: {
      threadId: 't1',
      projectId: 'p1',
      status,
      latestRunId: 'run-2',
      activeRunId: null,
      runCount: 2,
      itemCount: items.length,
      pendingRequestCount: w.pending ?? 0,
      branch: w.branch === undefined ? BRANCH : w.branch,
      settled: w.settled ?? false,
    },
    recentRuns: [
      {
        runId: 'run-2',
        status,
        startedAt: ago(w.startedMin ?? 240),
        completedAt: ago(w.endedMin ?? 170),
      },
    ],
    items: items.slice(-4),
  };
}

/**
 * An item as a read gives it: one with its `full` text is cut off at the read's length, from its `textOffset`, as T3
 * Code cuts it.
 */
function asRead(item: Item, args: Record<string, unknown>): Item {
  if (typeof item.full !== 'string') return item;
  const { full, ...rest } = item;
  const from = typeof args.textOffset === 'number' ? args.textOffset : 0;
  const max = typeof args.maxCharsPerItem === 'number' ? args.maxCharsPerItem : 20_000;
  const cut = from + max < full.length;
  return {
    ...rest,
    text: full.slice(from, from + max),
    textTruncated: cut,
    nextTextOffset: cut ? from + max : null,
  };
}

function readsOf(w: World): { reads: ProofReads; tail: unknown } {
  const items = w.items ?? SHIPPED;
  const tail = tailOf(w, items);
  const passed = threadStateOf(tail);
  const check: SettleCheck =
    w.check === false
      ? { ok: false, wait: 'helpers' }
      : w.check === 'unreadable'
        ? { ok: false, wait: 'unreadable' }
        : { ok: true, state: passed as NonNullable<typeof passed>, body: tail };
  const pr = (p: Partial<GhPullRequest>) => ({ ...MERGED_PR, ...p }) as GhPullRequest;
  const fails = async (): Promise<never> => {
    throw new Error('GitHub is down');
  };
  const github: ProofReads['github'] =
    w.github === 'none'
      ? null
      : w.github === 'fails'
        ? {
            getRepo: fails,
            pullRequestsForBranch: fails,
            listCommits: fails,
            branchExists: fails,
            compareStatus: fails,
          }
        : {
            getRepo: async () => ({
              id: 1,
              fullName: REPO,
              description: null,
              language: null,
              defaultBranch: 'main',
              pushedAt: null,
              private: false,
            }),
            pullRequestsForBranch: async () => (w.prs ?? [MERGED_PR]).map(pr),
            listCommits: async () => w.commits ?? [],
            branchExists: async () => w.branchOnGitHub ?? false,
            compareStatus: async (_repo, base, head) => w.compare?.[`${base}...${head}`] ?? 'unknown',
          };
  return {
    tail,
    reads: {
      read: async (args) => {
        if (typeof args.itemId === 'string')
          return {
            ...tail,
            items: items.filter((i) => i.itemId === args.itemId).map((i) => asRead(i, args)),
          };
        const after = typeof args.afterPosition === 'number' ? args.afterPosition : -1;
        const limit = typeof args.limit === 'number' ? args.limit : 100;
        return {
          ...tail,
          items: items
            .filter((i) => (i.position as number) > after)
            .slice(0, limit)
            .map((i) => asRead(i, args)),
        };
      },
      check: async () => check,
      github,
    },
  };
}

async function prove(w: World = {}) {
  const { reads, tail } = readsOf(w);
  return proveFinished(reads, { threadId: 't1', repo: REPO, tail, now: NOW, quietMs: QUIET_MS });
}

const reasonOf = async (w: World) => {
  const proof = await prove(w);
  return proof.kind === 'quiet' ? proof.reason : proof.kind;
};

describe('the proof that a thread of the person’s is finished', () => {
  it('holds for a branch merged by its pull request, nothing after it, quiet and waiting for nothing', async () => {
    const proof = await prove();
    expect(proof.kind).toBe('holds');
  });

  it('holds for a branch `land` merged, the land itself ending after its merge commit', async () => {
    const items = [
      ...SHIPPED.slice(0, 3),
      command(3, 176, '$ "$(git config whombat.ops)"/bin/land --what "fix login" --why "it broke"'),
      { position: 4, type: 'assistant_message', status: 'completed', text: 'Landed.', updatedAt: ago(175) },
    ];
    expect(await reasonOf({ items, prs: [], commits: [landMerge] })).toBe('holds');
  });

  it('leaves a thread whose branch isn’t merged since its latest run started', async () => {
    expect(await reasonOf({ prs: [] })).toBe('not_merged');
    expect(await reasonOf({ prs: [{ mergedAt: ago(300) }] })).toBe('not_merged');
    expect(await reasonOf({ prs: [{ merged: false, state: 'open', mergedAt: null }] })).toBe('not_merged');
  });

  it('leaves a thread that worked after the merge', async () => {
    const edited = [
      ...SHIPPED,
      { position: 6, type: 'file_change', status: 'completed', text: 'src/more.ts', updatedAt: ago(172) },
    ];
    expect(await reasonOf({ items: edited })).toBe('after_merge');
    const helped = [...SHIPPED, { position: 6, type: 'subagent', status: 'completed', updatedAt: ago(172) }];
    expect(await reasonOf({ items: helped })).toBe('after_merge');
    const committed = [...SHIPPED, command(6, 172, '$ git commit -am "one more"')];
    expect(await reasonOf({ items: committed })).toBe('after_merge');
  });

  it('leaves a branch that has more on GitHub than its merge, and passes a squash that left the branch as merged', async () => {
    const compare = { [`main...${BRANCH}`]: 'diverged' as const };
    expect(
      await reasonOf({
        branchOnGitHub: true,
        compare: { ...compare, [`${'a'.repeat(40)}...${BRANCH}`]: 'ahead' },
      }),
    ).toBe('after_merge');
    expect(
      await reasonOf({
        branchOnGitHub: true,
        compare: { ...compare, [`${'a'.repeat(40)}...${BRANCH}`]: 'identical' },
      }),
    ).toBe('holds');
    expect(await reasonOf({ branchOnGitHub: true, compare: { [`main...${BRANCH}`]: 'behind' } })).toBe(
      'holds',
    );
  });

  it('excuses only a merge after the merge, completed and read whole', async () => {
    // Merged on GitHub; what the thread shipped after that is work after the merge.
    const pushed = [...SHIPPED.slice(0, 4), command(4, 172, '$ git push origin t3/fix-login')];
    expect(await reasonOf({ items: pushed })).toBe('after_merge');
    const opened = [...SHIPPED.slice(0, 4), command(4, 172, '$ gh pr create --fill')];
    expect(await reasonOf({ items: opened })).toBe('after_merge');
    const failed = [...SHIPPED.slice(0, 4), command(4, 179, '$ gh pr merge 12 --squash', 'failed')];
    expect(await reasonOf({ items: failed })).toBe('after_merge');
    const cut = [
      ...SHIPPED.slice(0, 4),
      { ...command(4, 179, ''), text: '$ gh pr merge 12', textTruncated: true },
    ];
    expect(await reasonOf({ items: cut })).toBe('unreadable');
  });

  it('counts a command as the merge only when the rest of it only reads', async () => {
    const merged = (text: string) => [...SHIPPED.slice(0, 4), command(4, 179, text)];
    expect(
      await reasonOf({ items: merged('$ gh pr merge 12 --squash && echo x > a.ts && git commit -am wip') }),
    ).toBe('after_merge');
    expect(await reasonOf({ items: merged('$ gh pr merge 12 --squash; sed -i s/a/b/ a.ts') })).toBe(
      'after_merge',
    );
    expect(await reasonOf({ items: merged('$ gh pr merge 12 --squash && git log -1') })).toBe('holds');
    const land = (tail: string) => [
      ...SHIPPED.slice(0, 3),
      command(
        3,
        176,
        `$ cd /srv/site && "$(git config whombat.ops)"/bin/land --what "fix" --why "it broke"${tail}`,
      ),
    ];
    expect(await reasonOf({ items: land(' 2>&1 | tail -50'), prs: [], commits: [landMerge] })).toBe('holds');
    expect(await reasonOf({ items: land(' && git push origin main'), prs: [], commits: [landMerge] })).toBe(
      'after_merge',
    );
  });

  it('counts a command after the merge as work unless it plainly only reads', async () => {
    const after = (text: string) => [...SHIPPED, command(6, 172, text)];
    for (const text of [
      '$ bash -c "git commit -am wip"',
      '$ python3 -c "print(1)"',
      "$ node -e \"require('fs').rmSync('a.ts')\"",
      '$ git -c user.name=x push origin HEAD',
      '$ git --git-dir=/srv/site/.git --work-tree=/srv/site commit -am wip',
    ])
      expect(await reasonOf({ items: after(text) }), text).toBe('after_merge');
    for (const text of ['$ echo done', '$ git --no-pager log -1', '$ grep -i login src/login.ts'])
      expect(await reasonOf({ items: after(text) }), text).toBe('holds');
  });

  it('proves nothing from a command whose lines past what is read could be work', async () => {
    const after = (text: string) => [...SHIPPED, command(6, 172, text)];
    expect(await reasonOf({ items: after('$ echo ok\ngit commit -am wip') })).toBe('unreadable');
    // Thirteen lines before T3 Code's mark: the last isn't read as the command.
    const long = `$ ${'cd src\n'.repeat(12)}git commit -am wip\nCommand exited with code 0`;
    expect(await reasonOf({ items: after(long) })).toBe('unreadable');
    // Output that couldn't be work is only output.
    expect(
      await reasonOf({ items: after('$ git status\nOn branch main\nnothing to commit, working tree clean') }),
    ).toBe('holds');
  });

  it('reads a long command after the merge again whole, and proves nothing when it can’t', async () => {
    const land = '$ "$(git config whombat.ops)"/bin/land --what "fix login" --why "it broke"\n';
    const landed = (output: number) => [
      ...SHIPPED.slice(0, 4),
      { ...command(4, 176, ''), itemId: 'land', full: `${land}${'Testing… ok\n'.repeat(output)}` },
    ];
    expect(await reasonOf({ items: landed(400), prs: [], commits: [landMerge] })).toBe('holds');
    expect(await reasonOf({ items: landed(20_000), prs: [], commits: [landMerge] })).toBe('unreadable');
    // A command cut off after its first line isn't read by that line alone.
    const listed = [...SHIPPED, { ...command(6, 172, ''), text: '$ ls\nsrc', textTruncated: true }];
    expect(await reasonOf({ items: listed })).toBe('unreadable');
    const whole = [
      ...SHIPPED,
      { ...command(6, 172, ''), itemId: 'ls', full: `$ ls\n${'src\n'.repeat(600)}` },
    ];
    expect(await reasonOf({ items: whole })).toBe('holds');
  });

  it('leaves a thread whose last push didn’t go through', async () => {
    const items = [...SHIPPED.slice(0, 3), command(3, 190, '$ git push origin t3/fix-login', 'failed')];
    expect(await reasonOf({ items })).toBe('unpushed');
  });

  it('leaves a thread that worked after its last push, before the merge too', async () => {
    // Pushed 190 minutes ago, merged on GitHub 180 minutes ago: what came between never reached the branch.
    const between = (item: Item) => [...SHIPPED.slice(0, 4), item, ...SHIPPED.slice(4).map(moved(1))];
    const edit = { position: 4, type: 'file_change', status: 'completed', text: 'a.ts', updatedAt: ago(185) };
    expect(await reasonOf({ items: between(edit) })).toBe('unpushed');
    expect(await reasonOf({ items: between(command(4, 185, '$ git -C /srv/site commit -am wip')) })).toBe(
      'unpushed',
    );
    expect(await reasonOf({ items: between(command(4, 185, "$ python3 -c \"open('a', 'w')\"")) })).toBe(
      'unpushed',
    );
    expect(await reasonOf({ items: between({ ...edit, type: 'subagent', text: '' }) })).toBe('unpushed');
    expect(await reasonOf({ items: between(command(4, 185, '$ git status')) })).toBe('holds');
    expect(await reasonOf({ items: between(command(4, 185, '$ gh pr create --fill')) })).toBe('holds');
    // A long command there is read again whole.
    const long = { ...command(4, 185, ''), itemId: 'ls', full: `$ ls\n${'src\n'.repeat(600)}` };
    expect(await reasonOf({ items: between(long) })).toBe('holds');
    expect(await reasonOf({ items: between({ ...long, itemId: undefined }) })).toBe('unreadable');
    // Without a push or land in the thread, nothing in it shipped its latest run's work.
    const unpushed = [...SHIPPED.slice(0, 3), ...SHIPPED.slice(4).map(moved(-1))];
    expect(await reasonOf({ items: unpushed })).toBe('unpushed');
  });

  it('counts a push only as far as its own command goes, and only read whole', async () => {
    const pushed = (item: Item) => [...SHIPPED.slice(0, 3), item, ...SHIPPED.slice(4)];
    const then = command(3, 190, '$ git push origin t3/fix-login && git commit -am wip');
    expect(await reasonOf({ items: pushed(then) })).toBe('unpushed');
    const before = command(3, 190, '$ git add -A && git commit -m "fix" && git push origin t3/fix-login');
    expect(await reasonOf({ items: pushed(before) })).toBe('holds');
    const long = {
      ...command(3, 190, ''),
      itemId: 'push',
      full: `$ git push origin t3/fix-login\n${'Writing objects ok\n'.repeat(200)}`,
    };
    expect(await reasonOf({ items: pushed(long) })).toBe('holds');
    expect(await reasonOf({ items: pushed({ ...long, itemId: undefined }) })).toBe('unreadable');
  });

  it('counts a tool it doesn’t know as work, and a file a tool writes as an edit', async () => {
    const tool = (position: number, minutesAgo: number, name: string): Item => ({
      position,
      type: 'dynamic_tool',
      status: 'completed',
      text: JSON.stringify({ toolName: name }),
      updatedAt: ago(minutesAgo),
      runId: 'run-2',
    });
    expect(await reasonOf({ items: [...SHIPPED, tool(6, 172, 'mystery_tool')] })).toBe('after_merge');
    expect(await reasonOf({ items: [...SHIPPED, tool(6, 172, 'read_file')] })).toBe('holds');
    const between = (item: Item) => [...SHIPPED.slice(0, 4), item, ...SHIPPED.slice(4).map(moved(1))];
    expect(await reasonOf({ items: between(tool(4, 185, 'write_file')) })).toBe('unpushed');
    expect(await reasonOf({ items: between(tool(4, 185, 'mystery_tool')) })).toBe('unpushed');
    expect(await reasonOf({ items: between(tool(4, 185, 'read_file')) })).toBe('holds');
  });

  it('counts a redirect into a file, a substitution that does more than read, and any change beside a test', async () => {
    const after = (text: string) => [...SHIPPED, command(6, 172, text)];
    for (const text of [
      "$ jq '.a=1' a.json > b.json",
      '$ echo $(git commit -am wip)',
      '$ pnpm test && git commit -am wip',
    ])
      expect(await reasonOf({ items: after(text) }), text).toBe('after_merge');
    expect(await reasonOf({ items: after('$ git log -1 > /tmp/last.txt') })).toBe('holds');
    const between = (text: string) => [
      ...SHIPPED.slice(0, 4),
      command(4, 185, text),
      ...SHIPPED.slice(4).map(moved(1)),
    ];
    expect(await reasonOf({ items: between("$ sed 's/a/b/' src/a.ts > src/b.ts") })).toBe('unpushed');
    expect(await reasonOf({ items: between('$ pnpm test && git commit -am wip') })).toBe('unpushed');
    expect(await reasonOf({ items: between('$ pnpm test 2>&1 | tail -5') })).toBe('holds');
  });

  it('proves nothing from what it can’t read', async () => {
    const cut = [
      ...SHIPPED,
      { ...command(6, 172, '$ python3 - <<EOF'), text: 'x'.repeat(1000), textTruncated: true },
    ];
    expect(await reasonOf({ items: cut })).toBe('unreadable');
    const untimed = [...SHIPPED, { position: 6, type: 'file_change', status: 'completed', text: 'a.ts' }];
    expect(await reasonOf({ items: untimed })).toBe('unreadable');
    expect(await reasonOf({ branchOnGitHub: true })).toBe('unreadable');
    expect(await reasonOf({ github: 'fails' })).toBe('unreadable');
    expect(await reasonOf({ github: 'none' })).toBe('unreadable');
    expect(await reasonOf({ check: 'unreadable' })).toBe('unreadable');
  });

  it('proves nothing when more came after the merge than it reads', async () => {
    const many = PROOF_PAGE * PROOF_PAGES + 10;
    const items: Item[] = [
      ...SHIPPED.slice(0, 5),
      ...Array.from({ length: many }, (_, i) => ({
        position: 5 + i,
        type: 'reasoning',
        status: 'completed',
        text: 'Thinking',
        updatedAt: ago(175),
        runId: 'run-2',
      })),
    ];
    expect(await reasonOf({ items })).toBe('unreadable');
  });

  it('names why for a thread without a branch, on main, stopped or waiting', async () => {
    expect(await reasonOf({ branch: null })).toBe('no_branch');
    expect(await reasonOf({ branch: 'main' })).toBe('on_main');
    expect(await reasonOf({ status: 'failed' })).toBe('stopped');
    expect(await reasonOf({ status: 'interrupted' })).toBe('stopped');
    expect(await reasonOf({ pending: 1 })).toBe('waiting');
    expect(await reasonOf({ check: false })).toBe('waiting');
  });

  it('looks again later at a thread at work or quiet less than two hours, and drops one settled in T3 Code', async () => {
    const soon = await prove({ endedMin: 30 });
    expect(soon.kind).toBe('busy');
    if (soon.kind === 'busy') expect(soon.lookAt.toISOString()).toBe(ago(30 - 120));
    expect((await prove({ status: 'running' })).kind).toBe('busy');
    expect((await prove({ settled: true })).kind).toBe('settled');
  });
});
