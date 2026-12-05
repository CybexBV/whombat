import { describe, expect, it } from 'vitest';
import { nextMilestone } from './commands';
import { leadBrief } from './drive';
import {
  DAY_CAPS,
  leadReportOf,
  newMilestone,
  onlyLandingFiles,
  READY_MARK,
  sensitiveOf,
  spendDay,
  triesOf,
  WHOMBAT_SENSITIVE,
} from './record';

const SHA = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';

describe('a lead’s report', () => {
  it('reads the last mark on a line of its own', () => {
    expect(leadReportOf(`Done.\n[whombat: ready to land ${SHA}]`)).toEqual({ kind: 'ready', commit: SHA });
    expect(leadReportOf(`[whombat: ready to land 1234567]\n[whombat: landed ${SHA.toUpperCase()}]`)).toEqual({
      kind: 'landed',
      commit: SHA,
    });
  });

  it('is none without a mark, or with one inside a sentence', () => {
    expect(leadReportOf('I could not finish.')).toEqual({ kind: 'none' });
    expect(leadReportOf(`I will write [whombat: ready to land ${SHA}] later`)).toEqual({ kind: 'none' });
    expect(leadReportOf(null)).toEqual({ kind: 'none' });
  });
});

describe('what a landing may add', () => {
  it('is What’s new and translations only', () => {
    expect(
      onlyLandingFiles(['docs/changelog.md', 'docs/changelog.d/x.md', 'scripts/i18n/source-hashes.json']),
    ).toBe(true);
    expect(onlyLandingFiles(['packages/client/src/i18n/messages/chat.ts'])).toBe(true);
    expect(onlyLandingFiles(['docs/changelog.md', 'apps/server/src/x.ts'])).toBe(false);
  });
});

describe('the day’s caps', () => {
  it('stop at the cap and start again the next day', () => {
    const at = '2026-12-05T10:00:00.000Z';
    let project = { day: null as ReturnType<typeof spendDay> };
    for (let n = 0; n < DAY_CAPS.wakes; n++) project = { day: spendDay(project, at, 'wakes') };
    expect(spendDay(project, at, 'wakes')).toBeNull();
    expect(spendDay(project, at, 'launches')).toMatchObject({ launches: 1, wakes: DAY_CAPS.wakes });
    expect(spendDay(project, '2026-12-06T00:00:01.000Z', 'wakes')).toMatchObject({
      day: '2026-12-06',
      wakes: 1,
    });
  });
});

describe('milestones', () => {
  const m = (stepId: string, state: string, dependsOn: string | null = null) =>
    newMilestone({ stepId, stages: ['backend'], doneCheck: 'x', dependsOn, state: state as 'queued' });

  it('start one at a time, after the one before landed', () => {
    expect(nextMilestone({ milestones: [m('a', 'queued'), m('b', 'queued', 'a')] })?.stepId).toBe('a');
    expect(nextMilestone({ milestones: [m('a', 'running'), m('b', 'queued', 'a')] })).toBeNull();
    expect(nextMilestone({ milestones: [m('a', 'gate'), m('b', 'queued', 'a')] })).toBeNull();
    expect(nextMilestone({ milestones: [m('a', 'stopped'), m('b', 'queued', 'a')] })).toBeNull();
    expect(nextMilestone({ milestones: [m('a', 'landed'), m('b', 'queued', 'a')] })?.stepId).toBe('b');
  });

  it('count their tries over every stage', () => {
    expect(triesOf({ fails: { design: 1, backend: 2 } })).toBe(3);
  });

  it('are sensitive in Whombat’s own repository by default, and the list only grows', () => {
    expect(sensitiveOf({ sensitive: ['a/'] }, { sensitive: ['b.ts'] }, true)).toEqual([
      ...WHOMBAT_SENSITIVE,
      'a/',
      'b.ts',
    ]);
    expect(sensitiveOf({ sensitive: [] }, undefined, false)).toEqual([]);
  });

  it('brief their lead with the step and the mark to end with', () => {
    const brief = leadBrief(
      {
        title: 'Export',
        brief: { goal: 'Export invoices' },
        milestones: [m('a', 'running')],
        sensitive: [],
        repo: 'o/r',
      },
      m('a', 'running'),
      'Build the export',
      2,
    );
    expect(brief).toContain('Build the export');
    expect(brief).toContain('Export invoices');
    expect(brief).toContain(READY_MARK);
    expect(brief).toContain('try 2');
  });
});
