import { describe, expect, it } from 'vitest';
import type { CompareStatus, GitHubAdapter } from '../github/adapter';
import { landedAsApproved } from './gate';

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
