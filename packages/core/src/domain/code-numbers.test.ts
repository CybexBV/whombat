/**
 * Today's numbers, the pure part (Whombat docs/decisions/archive/projects-place.md): a merge's words come off a title, labels and
 * conventional titles say fix or feature in that order after the Whombat work, the What's new line comes from the
 * changelog's patch, the walk follows first parents and stops where it should, and the sums count today and the week.
 */
import { describe, expect, it } from 'vitest';
import { dayWindowOf } from './code-days.js';
import {
  changeTitle,
  isChangelogPath,
  kindOfLabels,
  kindOfSignals,
  kindOfTitle,
  mergedBranchOf,
  stripMergeWords,
  tileCount,
  walkFirstParents,
  whatsNewOf,
} from './code-numbers.js';

describe('a change’s title', () => {
  it('loses the words a merge adds and keeps what it says', () => {
    expect(stripMergeWords("Merge branch 't3/home-api': home api 2.17: rule history")).toBe(
      'home api 2.17: rule history',
    );
    expect(stripMergeWords('Merge pull request #12 from octo/t3/fix-it')).toBe('');
    expect(stripMergeWords("Merge branch 'feature/x' into main")).toBe('');
    expect(stripMergeWords('fix: the login button')).toBe('fix: the login button');
    expect(changeTitle(null, "Merge branch 't3/a': the arrow folds again")).toBe('The arrow folds again');
    expect(changeTitle('Make chat open faster', 'Merge pull request #3 from o/b')).toBe(
      'Make chat open faster',
    );
    expect(changeTitle('feat(web): dark mode', 'Merge pull request #4 from o/c')).toBe('Dark mode');
  });

  it('names the branch a merge brought in', () => {
    expect(mergedBranchOf("Merge branch 't3/home-api': words")).toBe('t3/home-api');
    expect(mergedBranchOf('Merge pull request #12 from octo/t3/fix-it')).toBe('t3/fix-it');
    expect(mergedBranchOf('fix: nothing merged')).toBeNull();
  });
});

describe('a change’s kind', () => {
  it('reads labels: bugs are fixes, enhancements are features', () => {
    expect(kindOfLabels(['bug'])).toBe('fix');
    expect(kindOfLabels(['type: bug', 'enhancement'])).toBe('fix');
    expect(kindOfLabels(['kind/feature'])).toBe('feature');
    expect(kindOfLabels(['enhancement'])).toBe('feature');
    expect(kindOfLabels(['documentation', 'debug-tools'])).toBeNull();
  });

  it('reads conventional titles after the merge’s words', () => {
    expect(kindOfTitle('fix: the arrow')).toBe('fix');
    expect(kindOfTitle('fix(web)!: the arrow')).toBe('fix');
    expect(kindOfTitle("Merge branch 't3/x': feat: a new page")).toBe('feature');
    expect(kindOfTitle('Merge pull request #4 from o/fix-thing')).toBeNull();
    expect(kindOfTitle('fixes the arrow')).toBeNull();
  });

  it('takes the first signal that says: the work, then labels, then titles', () => {
    expect(kindOfSignals({ bugfixWork: true, labels: ['enhancement'], titles: ['feat: x'] })).toEqual({
      kind: 'fix',
      from: 'work',
    });
    expect(kindOfSignals({ bugfixWork: false, labels: ['enhancement'], titles: ['fix: x'] })).toEqual({
      kind: 'feature',
      from: 'labels',
    });
    expect(kindOfSignals({ bugfixWork: false, labels: [], titles: [null, 'feat: x'] })).toEqual({
      kind: 'feature',
      from: 'title',
    });
    expect(kindOfSignals({ bugfixWork: false, labels: [], titles: ['Tidy the docs'] })).toBeNull();
  });
});

describe('the What’s new line', () => {
  it('is the first item a changelog patch adds, with the lines that carry it on', () => {
    const patch = [
      '@@ -3,6 +3,9 @@',
      ' ## 14 December 2026',
      ' ',
      '+- The arrow at the end of a project’s strip folds it again,',
      '+  not only opens it.',
      '+- Another line.',
      ' - An older line.',
    ].join('\n');
    expect(whatsNewOf([{ path: 'docs/changelog.md', patch }])).toBe(
      'The arrow at the end of a project’s strip folds it again, not only opens it.',
    );
    expect(whatsNewOf([{ path: 'apps/web/src/x.ts', patch }])).toBeNull();
    expect(whatsNewOf([{ path: 'docs/changelog.md', patch: ' - unchanged\n-- removed' }])).toBeNull();
  });

  it('comes from the changelog files a repository keeps', () => {
    expect(isChangelogPath('docs/changelog.md')).toBe(true);
    expect(isChangelogPath('docs/changelog.d/t3-x.md')).toBe(true);
    expect(isChangelogPath('CHANGELOG.md')).toBe(true);
    expect(isChangelogPath('docs/changelog.d/README.md')).toBe(false);
    expect(isChangelogPath('docs/architecture/changelog-notes.md')).toBe(false);
  });
});

describe('the walk down the default branch', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 15, h)).toISOString();
  // m4 merges b1 into m3; m3 … m1 are the first parents; b1 a branch commit.
  const commits = new Map([
    ['m4', { parents: ['m3', 'b1'], at: at(12) }],
    ['b1', { parents: ['m2'], at: at(11) }],
    ['m3', { parents: ['m2'], at: at(10) }],
    ['m2', { parents: ['m1'], at: at(8) }],
  ]);

  it('follows first parents only, newest first, and says where to read on', () => {
    expect(walkFirstParents('m4', commits, { known: () => false, since: 0 })).toEqual({
      chain: ['m4', 'm3', 'm2'],
      next: 'm1',
    });
  });

  it('stops at a change already kept or one older than the week', () => {
    expect(walkFirstParents('m4', commits, { known: (s) => s === 'm3', since: 0 })).toEqual({
      chain: ['m4'],
      next: null,
    });
    expect(walkFirstParents('m4', commits, { known: () => false, since: Date.parse(at(9)) })).toEqual({
      chain: ['m4', 'm3'],
      next: null,
    });
  });
});

describe('the sums', () => {
  it('count today and the six days before in the person’s time zone', () => {
    const w = dayWindowOf(new Date('2026-12-15T10:00:00Z'), 'Europe/Amsterdam');
    expect(
      tileCount(
        [
          '2026-12-15T09:00:00Z', // today
          '2026-12-14T23:30:00Z', // today in Amsterdam (00:30)
          '2026-12-14T22:30:00Z', // yesterday in Amsterdam
          '2026-12-09T00:00:00Z', // the week's first day
          '2026-12-08T22:59:00Z', // before the week
          null,
        ],
        w,
      ),
    ).toEqual({ today: 2, week: 4 });
  });
});
