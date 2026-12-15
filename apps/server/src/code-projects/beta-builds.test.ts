import { describe, expect, it } from 'vitest';
import { type BuildRun, type ChangeLanded, firstBuilds } from './beta-builds';

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12));
/** The default branch, oldest first: a build made from one has it and every one before it. */
const main = ['a', 'b', 'c', 'd'];
const changes: ChangeLanded[] = main.map((sha, i) => ({ sha, landedAt: day(2 + 2 * i) })).reverse();
const build = (start: number, commit: string | null): BuildRun => ({
  start: day(start),
  commit,
  version: `v${start}`,
});
const has = async (sha: string, commit: string) => main.indexOf(sha) <= main.indexOf(commit);
const running = build(12, 'd');

async function first(builds: BuildRun[], ask: Parameters<typeof firstBuilds>[2] = has, budget = 20) {
  return Object.fromEntries(await firstBuilds(changes, builds, ask, budget));
}

describe('the build that first brought a change', () => {
  it('asks a kept build, so a change that landed while it was on its way comes with the next', async () => {
    // a 2nd, b 4th, c 6th, d 8th: the 5th's build was made from a alone.
    expect(await first([build(1, null), build(5, 'a'), running])).toEqual({ a: 1, b: 2, c: 2, d: 2 });
  });

  it('takes the first build after it landed when that build’s commit wasn’t kept', async () => {
    expect(await first([build(1, null), build(5, null), running])).toEqual({ a: 1, b: 1, c: 2, d: 2 });
  });

  it('leaves out what landed before every build kept here', async () => {
    expect(await first([build(3, null), running])).toEqual({ b: 1, c: 1, d: 1 });
    expect(await first([running])).toEqual({});
  });

  it('leaves out what an unanswered question or the budget leaves open', async () => {
    const builds = [build(1, null), build(5, 'a'), running];
    expect(await first(builds, async () => null)).toEqual({ c: 2, d: 2 });
    expect(await first(builds, has, 0)).toEqual({ c: 2, d: 2 });
  });
});
