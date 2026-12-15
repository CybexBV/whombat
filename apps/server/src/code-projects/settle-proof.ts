/**
 * The proof that a thread of the person's is finished (docs/decisions/projects-place.md), before Dusty settles it (or,
 * while it only lists them, says it would): its branch is merged into the default branch after its latest run started
 * (a merged pull request, or `land`'s `Merge branch '<branch>'` commit), the branch on GitHub has nothing more, the
 * thread did no work after the merge (no edit, commit, push, helper or command that may change the code) nor after its
 * last push or land, which completed, it has been quiet for two hours, it waits for nothing, and it didn't fail or get
 * stopped. Whatever can't be read in full proves nothing. Everything else leaves the thread to the person, with why.
 */
import type { CodeQuietReason } from '@whombat/core';
import {
  commandKind,
  commandLines,
  commandParts,
  itemKind,
  linesPastCommand,
  toolName,
} from '../desk/widgets/software-doing';
import type { GhPullRequest, GitHubAdapter } from '../github/adapter';
import { findBranchMerge } from '../t3code/finish';
import { runEndedOf } from '../t3code/handoff';
import { commandOf, shellWriteOf } from '../t3code/progress';
import type { SettleCheck } from '../t3code/settle';
import { threadStateOf } from '../t3code/threads';
import { AT_WORK, FINISHED } from '../things/kinds/business/t3code';
import { list, rec, str } from '../things/words';

/** A thread's items are read back from its end this many at a time, at most this many pages. */
export const PROOF_PAGE = 50;
export const PROOF_PAGES = 4;
/** How much of each item is read: enough for a command's lines before its output. */
const ITEM_CHARS = 1000;
/**
 * A command after the merge that was cut off is read again whole, this much at a time (T3 Code's most), at most this many
 * pages, and at most this many commands a proof: one longer than that, or more of them, can't be read and proves nothing.
 */
const REST_CHARS = 20_000;
const REST_PAGES = 5;
const WHOLE_READS = 6;

/** What the proof reads: the thread in T3 Code, the live settle check, and GitHub. */
export interface ProofReads {
  /** `t3_thread_read` with these arguments. */
  read(args: Record<string, unknown>): Promise<unknown>;
  /** The live settle check on the thread (`settleCheck`), with the read of its newest items. */
  check(tail: unknown): Promise<SettleCheck>;
  /** Null without a GitHub sign-in. */
  github: Pick<
    GitHubAdapter,
    'getRepo' | 'pullRequestsForBranch' | 'listCommits' | 'branchExists' | 'compareStatus'
  > | null;
}

export type Proof =
  /** The thread couldn't be read now. */
  | { kind: 'unknown' }
  /** Settled or archived in T3 Code (by the person, or T3 Code's own auto-settle). */
  | { kind: 'settled'; at: Date }
  /** At work, or not quiet for long enough: looked at again then. */
  | { kind: 'busy'; lookAt: Date }
  /** Quiet, but not proven finished: left for the person, with why. */
  | { kind: 'quiet'; reason: CodeQuietReason; quietSince: Date }
  /** Proven finished: the check that passed goes with it, so the settle doesn't ask again. */
  | { kind: 'holds'; quietSince: Date; check: Extract<SettleCheck, { ok: true }> };

/** What a thread's items after the merge say. */
export type ItemsVerdict = 'clean' | 'after_merge' | 'unpushed' | 'unreadable';

/** Kinds of item that are work on the code: an edit or a commit, shipping it, a helper. */
const WORK = new Set(['editing', 'shipping', 'helpers']);
/** Kinds of item that change the code without shipping it: after the last push or land, they are left unpushed. */
const UNSHIPPED = new Set(['editing', 'helpers']);
const STOPPED: readonly string[] = FINISHED.filter((s) => s !== 'completed');

interface Seen {
  position: number;
  at: number;
  run: string | null;
  doing: string | null;
  what: string | null;
  status: string;
  /** Its words were read far enough to say what it does. */
  whole: boolean;
  /** It merges the branch: `land`, or a merge of its pull request. */
  merges: boolean;
  /** A command that only reads or does nothing: any other command (`bash -c …`, `python3 -c …`) may change the code. */
  reads: boolean;
}

/**
 * One item as the proof reads it: null when it has no place in the thread, or does something but has no time; `skip`
 * for an item without a time that does nothing (a message), which can't be work after the merge.
 */
function seenOf(item: Record<string, unknown>): Seen | 'skip' | null {
  const position = item.position;
  if (typeof position !== 'number' || !Number.isInteger(position)) return null;
  const kind = itemKind(item);
  const at = Date.parse(str(item.updatedAt) ?? '');
  if (!Number.isFinite(at)) return kind ? null : 'skip';
  const type = str(item.type) ?? '';
  const text = str(item.text) ?? '';
  // A command cut off can't be read: its lines after the cut may run something else, and where its output starts
  // decides which lines are the command. Nor can one with a line past what is read as its command (`commandLines`) that
  // would be work if it were a line of the command: its output can't be told from more of the command. A tool call is
  // read by its name, so one cut off before it can't be read.
  const cut = item.textTruncated === true;
  const command = type === 'command_execution' ? commandLines(text) : null;
  const tool = type === 'dynamic_tool' || type === 'mcp_tool_call';
  const whole =
    command !== null
      ? !cut && !linesPastCommand(text).some(readsAsWork)
      : !cut || !tool || /"toolName"\s*:\s*"[^"]+"/.test(text);
  const roles = command !== null ? partRoles(command) : [];
  const merges =
    kind?.doing === 'shipping' &&
    (command !== null
      ? roles.includes('merge') && !roles.includes('other')
      : tool && toolName(text) === 'pull_request_merge');
  return {
    position,
    at,
    run: str(item.runId),
    doing: kind?.doing ?? null,
    what: kind?.what ?? null,
    status: str(item.status) ?? '',
    whole,
    merges,
    reads: command !== null && roles.every((r) => r === 'quiet'),
  };
}

/** Whether a line would be work (an edit, a commit, shipping) were it a line of a command. */
function readsAsWork(line: string): boolean {
  const command = commandOf(line);
  return command !== '' && WORK.has(commandKind(command).doing);
}

/**
 * What each part of a command does for the proof: nothing or only reads (`quiet`), merges the branch (`land`,
 * `gh pr merge`), or anything else. A command is the merge only when it has a merge and nothing else beside quiet parts:
 * `gh pr merge 12 && git commit -am wip` is work after the merge too.
 */
function partRoles(command: string): ('quiet' | 'merge' | 'other')[] {
  return commandParts(command).map(({ words, kind }) => {
    const part = words.join(' ');
    // A part that writes a file (`echo x > a.ts`, `sed -i`) is an edit whatever its program.
    if (shellWriteOf(part) !== null) return 'other';
    if (!kind || kind.doing === 'reading') return 'quiet';
    if (kind.what === 'join' || (kind.what === 'pullRequest' && /\bgh pr merge\b/.test(part))) return 'merge';
    return 'other';
  });
}

/** Work after the merge: an edit, a commit, shipping, a helper, or a command that doesn't plainly only read. */
const workAfterMerge = (i: Seen) =>
  (i.doing !== null && WORK.has(i.doing)) || (i.doing === 'command' && !i.reads);
/** Work a push or land would have to carry: an edit, a commit, a helper, or a command that doesn't plainly only read. */
const workToShip = (i: Seen) =>
  (i.doing !== null && UNSHIPPED.has(i.doing)) || (i.doing === 'command' && !i.reads);

const pushOrLand = (s: Seen) => s.doing === 'shipping' && (s.what === 'push' || s.what === 'join');

/**
 * What a thread's items (read back from its end, `fromStart` once its first item is among them) say about the work after
 * its merge at `mergeAt`: nothing after it (`clean`), work after it (an edit, a commit, shipping, a helper, a command
 * that may change the code), work its last push or land didn't carry (`unpushed`: it didn't complete, or an edit, a
 * commit, a helper or such a command came after it, before the merge too; without a push or land read, any in the latest
 * run), or what came after the merge couldn't be read whole. `more`: the items read don't reach back far enough yet (to
 * before the merge, and to its last push or land or the start of its latest run). The item that made the merge (`land`,
 * a merge of its pull request) ends after it: the first shipping after the merge isn't work after it when it is such a
 * merge, completed and read whole. Pure.
 */
export function itemsVerdict(
  raw: readonly unknown[],
  mergeAt: number,
  latestRun: string | null,
  fromStart: boolean,
): ItemsVerdict | 'more' {
  const items: Seen[] = [];
  for (const r of raw) {
    const seen = seenOf(rec(r));
    if (!seen) return 'unreadable';
    if (seen !== 'skip') items.push(seen);
  }
  items.sort((a, b) => a.position - b.position);
  const reachedMerge = fromStart || items.some((i) => i.at <= mergeAt);
  const lastPush = items.filter(pushOrLand).at(-1);
  const reachedRun =
    fromStart || items.some((i) => i.run !== null && latestRun !== null && i.run !== latestRun);
  if (!reachedMerge || (!lastPush && !reachedRun)) return 'more';
  const after = items.filter((i) => i.at > mergeAt);
  // Only a merge that completed and was read whole: any other shipping after the merge is work after it.
  const first = after.find((i) => i.doing === 'shipping');
  const merging = first?.merges && first.whole && first.status === 'completed' ? first : null;
  for (const i of after) {
    if (i === merging) continue;
    if (!i.whole) return 'unreadable';
    if (workAfterMerge(i)) return 'after_merge';
  }
  if (lastPush && lastPush.status !== 'completed') return 'unpushed';
  // Work after the last push or land was never shipped, also when the pull request was merged after it. Without a push
  // or land in the thread, nothing in it shipped the work of its latest run (all of it when there are no runs).
  const shipped = lastPush?.position ?? null;
  for (const i of items) {
    if (shipped !== null ? i.position <= shipped : latestRun !== null && i.run !== latestRun) continue;
    if (!i.whole) return 'unreadable';
    if (workToShip(i)) return 'unpushed';
  }
  return 'clean';
}

/**
 * A command item read again whole by its id, from where its text was cut off; as it was when it can't be (no id, the
 * rest missing, or longer than `REST_PAGES` reads).
 */
async function wholeItem(
  reads: ProofReads,
  threadId: string,
  item: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const itemId = str(item.itemId);
  if (!itemId || typeof item.nextTextOffset !== 'number') return item;
  let offset = item.nextTextOffset;
  let text = typeof item.text === 'string' ? item.text : '';
  for (let page = 0; page < REST_PAGES; page++) {
    const body = await reads.read({
      threadId,
      view: 'activity',
      itemId,
      textOffset: offset,
      limit: 1,
      maxCharsPerItem: REST_CHARS,
    });
    const rest = list(rec(body).items)
      .map(rec)
      .find((i) => str(i.itemId) === itemId);
    if (!rest) return item;
    text += typeof rest.text === 'string' ? rest.text : '';
    if (rest.textTruncated !== true) return { ...item, text, textTruncated: false, nextTextOffset: null };
    const next = rest.nextTextOffset;
    if (typeof next !== 'number' || next <= offset) return item;
    offset = next;
  }
  return item;
}

const byNewest = (a: unknown, b: unknown) => Number(rec(b).position) - Number(rec(a).position);

/** Reads a thread's items back from its end, a page at a time, until they say what came after the merge. */
async function itemsAfter(
  reads: ProofReads,
  threadId: string,
  itemCount: number,
  mergeAt: number,
  latestRun: string | null,
): Promise<ItemsVerdict> {
  const items: unknown[] = [];
  let before = itemCount;
  let wholeReads = 0;
  // Read back from the end: once a push or land is read, the work before it shipped.
  let pushed = false;
  // Only a command after the merge or after the last push or land decides anything when cut off: it is read again whole.
  const readWhole = async (raw: unknown) => {
    const item = rec(raw);
    const cutCommand = str(item.type) === 'command_execution' && item.textTruncated === true;
    const decides = !pushed || Date.parse(str(item.updatedAt) ?? '') > mergeAt;
    let whole: unknown = raw;
    if (cutCommand && decides && wholeReads < WHOLE_READS) {
      wholeReads++;
      whole = await wholeItem(reads, threadId, item);
    }
    const seen = seenOf(rec(whole));
    if (seen && seen !== 'skip' && pushOrLand(seen)) pushed = true;
    return whole;
  };
  for (let page = 0; page < PROOF_PAGES; page++) {
    const after = Math.max(-1, before - PROOF_PAGE - 1);
    const body = await reads.read({
      threadId,
      view: 'activity',
      limit: PROOF_PAGE,
      runLimit: 1,
      maxCharsPerItem: ITEM_CHARS,
      afterPosition: after,
    });
    const read = list(rec(body).items).filter((i) => {
      const at = rec(i).position;
      return typeof at === 'number' && at > after && at < before;
    });
    const whole: unknown[] = [];
    for (const item of [...read].sort(byNewest)) whole.unshift(await readWhole(item));
    items.unshift(...whole);
    const verdict = itemsVerdict(items, mergeAt, latestRun, after < 0);
    if (verdict !== 'more') return verdict;
    if (after < 0) return 'unreadable';
    before = after + 1;
  }
  return 'unreadable';
}

const dateOf = (v: unknown): Date | null => {
  const t = Date.parse(str(v) ?? '');
  return Number.isFinite(t) ? new Date(t) : null;
};

type Merge = { at: number; pr: GhPullRequest | null };

/**
 * The branch's merge into the default branch since `since`: its newest merged pull request into it, else `land`'s merge
 * commit on it. Null when neither is there.
 */
async function mergeOf(
  github: NonNullable<ProofReads['github']>,
  repo: string,
  branch: string,
  base: string,
  since: number,
): Promise<Merge | null> {
  const merged = (await github.pullRequestsForBranch(repo, branch))
    .filter((p) => p.merged && !p.fork && p.baseRef === base && p.mergedAt && Date.parse(p.mergedAt) >= since)
    .sort((a, b) => Date.parse(b.mergedAt as string) - Date.parse(a.mergedAt as string))[0];
  if (merged) return { at: Date.parse(merged.mergedAt as string), pr: merged };
  const commits = await github.listCommits(repo, {
    sha: base,
    since: new Date(since).toISOString(),
    limit: 100,
  });
  const commit = findBranchMerge(commits, branch, new Date(since));
  if (!commit) return null;
  const at = Date.parse(commit.committedAt ?? commit.at);
  return Number.isFinite(at) ? { at, pr: null } : null;
}

/**
 * Whether the branch, while it is still on GitHub, has nothing the default branch lacks: it is in it (a merge), or it
 * is still where its merged pull request left it (a squash or a rebase leaves the branch's own commits outside).
 */
async function nothingAhead(
  github: NonNullable<ProofReads['github']>,
  repo: string,
  base: string,
  branch: string,
  pr: GhPullRequest | null,
): Promise<'none' | 'ahead' | 'unreadable'> {
  if (!(await github.branchExists(repo, branch))) return 'none';
  const inBase = await github.compareStatus(repo, base, branch);
  if (inBase === 'identical' || inBase === 'behind') return 'none';
  if (inBase === 'unknown') return 'unreadable';
  if (!pr) return 'ahead';
  const sincePr = await github.compareStatus(repo, pr.headSha, branch);
  if (sincePr === 'identical' || sincePr === 'behind') return 'none';
  return sincePr === 'unknown' ? 'unreadable' : 'ahead';
}

/**
 * The proof for one thread of the person's, from a read of its newest items (`tail`). Cheap first: a thread at work or
 * not quiet for `quietMs` is looked at again later without asking GitHub; the live settle check comes last.
 */
export async function proveFinished(
  reads: ProofReads,
  input: { threadId: string; repo: string | null; tail: unknown; now: Date; quietMs: number },
): Promise<Proof> {
  const state = threadStateOf(input.tail);
  if (!state) return { kind: 'unknown' };
  const thread = rec(rec(input.tail).thread);
  if (thread.settled === true || thread.archived === true)
    return { kind: 'settled', at: dateOf(thread.settledAt) ?? input.now };
  const now = input.now.getTime();
  const later = (at: number) => ({ kind: 'busy' as const, lookAt: new Date(Math.max(at, now + 60_000)) });
  if (state.activeRunId !== null || AT_WORK.includes(state.status)) return later(now + input.quietMs / 4);
  const quiet = runEndedOf(input.tail) ?? dateOf(thread.updatedAt);
  if (!quiet) return { kind: 'unknown' };
  if (now - quiet.getTime() < input.quietMs) return later(quiet.getTime() + input.quietMs);
  const left = (reason: CodeQuietReason): Proof => ({ kind: 'quiet', reason, quietSince: quiet });
  if (STOPPED.includes(state.status)) return left('stopped');
  if (state.activity.pending > 0 || state.activity.asks || state.activity.approval) return left('waiting');
  const branch = str(thread.branch);
  if (!branch) return left('no_branch');
  const runStart = state.activity.startedAt?.getTime() ?? null;
  if (!input.repo || !reads.github || runStart === null) return left('unreadable');
  const github = reads.github;
  let merge: Merge | null;
  let ahead: 'none' | 'ahead' | 'unreadable';
  try {
    const base = (await github.getRepo(input.repo)).defaultBranch;
    if (!base) return left('unreadable');
    if (base === branch) return left('on_main');
    merge = await mergeOf(github, input.repo, branch, base, runStart);
    if (!merge) return left('not_merged');
    ahead = await nothingAhead(github, input.repo, base, branch, merge.pr);
  } catch {
    return left('unreadable');
  }
  if (ahead !== 'none') return left(ahead === 'ahead' ? 'after_merge' : 'unreadable');
  let items: ItemsVerdict;
  try {
    items = await itemsAfter(reads, input.threadId, state.items, merge.at, state.latestRunId);
  } catch {
    return left('unreadable');
  }
  if (items !== 'clean') return left(items);
  const check = await reads.check(input.tail);
  if (!check.ok) return left(check.wait === 'unreadable' || check.wait === 'gone' ? 'unreadable' : 'waiting');
  return { kind: 'holds', quietSince: quiet, check };
}
