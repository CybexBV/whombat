import { isValidSensitivePath } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { nextMilestone } from './commands';
import { leadBrief } from './drive';
import { sensitiveFor } from './gate';
import {
  checkNumber,
  DAY_CAPS,
  leadReportOf,
  milestoneRepo,
  milestoneT3ProjectId,
  newMilestone,
  onlyLandingFiles,
  reviewOf,
  sensitiveOf,
  spendDay,
  stageMayStart,
  stageTriesOf,
  stageWaits,
  targetMet,
  triesOf,
  WHOMBAT_SENSITIVE,
} from './record';
import { PROGRESS_WAKE_MS, STALL_MS, wakeEvents, wakeLine } from './wake';

const SHA = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';

describe('a lead’s report', () => {
  it('reads the last mark on a line of its own', () => {
    expect(leadReportOf(`Done.\n[whombat: stage contract done ${SHA}]`)).toEqual({
      kind: 'stage',
      stage: 'contract',
      commit: SHA,
    });
    expect(
      leadReportOf(`[whombat: stage backend done 1234567]\n[whombat: landed ${SHA.toUpperCase()}]`),
    ).toEqual({
      kind: 'landed',
      commit: SHA,
    });
  });

  it('is none without a mark, with one inside a sentence, or for a stage there isn’t', () => {
    expect(leadReportOf('I could not finish.')).toEqual({ kind: 'none' });
    expect(leadReportOf(`I will write [whombat: stage backend done ${SHA}] later`)).toEqual({ kind: 'none' });
    expect(leadReportOf(`[whombat: stage testing done ${SHA}]`)).toEqual({ kind: 'none' });
    expect(leadReportOf(null)).toEqual({ kind: 'none' });
  });
});

describe('a review’s verdict', () => {
  it('passes only with its line, and keeps what it found', () => {
    expect(reviewOf('All good.\n[whombat: review passed]')).toEqual({ passed: true, findings: 'All good.' });
    expect(reviewOf('- No tests.\n[whombat: review failed]')).toEqual({
      passed: false,
      findings: '- No tests.',
    });
    expect(reviewOf('Looks fine to me.').passed).toBe(false);
    // Markdown around the line still counts.
    expect(reviewOf('Looks right.\n**`[whombat: review passed]`**').passed).toBe(true);
    expect(reviewOf('Missing tests.\n`[whombat: review failed]`.').passed).toBe(false);
  });
});

describe('stages', () => {
  const at = (stages: ('design' | 'contract' | 'backend' | 'frontend' | 'optimisation')[], handoffs = {}) =>
    newMilestone({ stepId: 'a', stages, doneCheck: 'x', handoffs });

  it('start in order, each once the one before it passed, without the person’s approval', () => {
    expect(stageMayStart(at(['contract', 'backend']), 'contract')).toBe(true);
    expect(stageMayStart(at(['contract', 'backend']), 'backend')).toBe(false);
    expect(stageMayStart(at(['contract', 'backend'], { contractDone: SHA }), 'backend')).toBe(true);
    expect(stageMayStart(at(['design', 'frontend'], { designDone: SHA }), 'frontend')).toBe(true);
    expect(stageMayStart(at(['backend', 'frontend']), 'frontend')).toBe(false);
    expect(stageMayStart(at(['backend']), 'frontend')).toBe(false);
  });

  it('wait for the review, then the checks, on the commit handed on', () => {
    const m = (handoffs: Record<string, string>, stage: 'contract' | 'backend') => ({
      ...at([stage], handoffs),
      stage,
    });
    expect(stageWaits(m({}, 'backend'))).toBe('work');
    expect(stageWaits(m({ backendCommit: SHA }, 'backend'))).toBe('review');
    expect(stageWaits(m({ backendCommit: SHA, backendReviewed: SHA }, 'backend'))).toBe('checks');
    expect(stageWaits(m({ backendCommit: SHA, backendReviewed: SHA, backendChecked: SHA }, 'backend'))).toBe(
      'passed',
    );
    // A contract has no checks of its own: its review is enough.
    expect(stageWaits(m({ contractCommit: SHA, contractReviewed: SHA }, 'contract'))).toBe('passed');
    // A review of an earlier commit doesn't count for this one.
    expect(stageWaits(m({ backendCommit: SHA, backendReviewed: '1234567' }, 'backend'))).toBe('review');
  });

  it('read the named check’s number and judge the target', () => {
    expect(checkNumber('Bundle: 412,5 kB (target 400)')).toBe(412.5);
    expect(checkNumber('p95 412ms')).toBe(412);
    expect(checkNumber('no number')).toBeNull();
    expect(targetMet({ target: 100, better: 'lower' }, 95)).toBe(true);
    expect(targetMet({ target: 100, better: 'lower' }, 120)).toBe(false);
    expect(targetMet({ target: 90, better: 'higher' }, 92)).toBe(true);
  });
});

describe('what a landing may add', () => {
  it('is What’s new, the translations’ hashes and the lockfile only', () => {
    expect(
      onlyLandingFiles([
        'docs/changelog.md',
        'docs/changelog.d/x.md',
        'scripts/i18n/source-hashes.json',
        'pnpm-lock.yaml',
      ]),
    ).toBe(true);
    // A catalog is code a landing step never writes: it must have been checked.
    expect(onlyLandingFiles(['packages/client/src/i18n/messages/chat.ts'])).toBe(false);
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

  it('count their tries per stage and over every stage', () => {
    expect(triesOf({ fails: { design: 1, backend: 2 } })).toBe(3);
    expect(stageTriesOf({ fails: { design: 2, contract: 1 } }, 'design')).toBe(2);
    expect(stageTriesOf({ fails: { design: 2, contract: 1 } }, 'contract')).toBe(1);
    expect(stageTriesOf({ fails: { design: 2 } }, 'backend')).toBe(0);
  });

  it('resolve per-milestone repo and T3 project overrides with fallback to the project default', () => {
    const base = { repo: 'acme/home', t3ProjectId: 'mcp:p-home' };
    expect(milestoneRepo(base, { repo: null })).toBe('acme/home');
    expect(milestoneRepo(base, { repo: 'acme/whombat' })).toBe('acme/whombat');
    expect(milestoneT3ProjectId(base, { t3ProjectId: null })).toBe('mcp:p-home');
    expect(milestoneT3ProjectId(base, { t3ProjectId: 'mcp:p-wb' })).toBe('mcp:p-wb');
  });

  it('validate sensitive entries as repo-relative paths, rejecting prose sentences', () => {
    for (const ok of [
      'apps/server/src/db/',
      'package.json',
      'packages/core/src/contracts/mcp.ts',
      '.github/workflows/',
    ])
      expect(isValidSensitivePath(ok), ok).toBe(true);
    for (const bad of [
      '',
      'Shadow mode is read-only: never write to devices',
      '/etc/passwd',
      './src/index.ts',
      '../secret',
      'src//double',
    ])
      expect(isValidSensitivePath(bad), bad).toBe(false);
  });

  it('emit periodic check-in and rich failed-try wakes without colliding with stalls', () => {
    const now = new Date('2026-12-05T19:00:00.000Z');
    const recentEvent = new Date(now.getTime() - 5 * 60_000).toISOString();
    const oldProgress = new Date(now.getTime() - PROGRESS_WAKE_MS - 1000).toISOString();
    const running = newMilestone({
      stepId: 's1',
      stages: ['design', 'contract'],
      doneCheck: 'x',
      state: 'running',
      stage: 'design',
      handoffs: {
        eventAt: recentEvent,
        progressAt: oldProgress,
        activity: 'Changing index.html · Running the tests',
      },
    });
    const project = { state: 'running' as const, milestones: [running], ask: null, questions: [] };
    expect(wakeEvents(project, now)).toEqual([{ stepId: 's1', key: `woke:progress:${oldProgress}` }]);
    const line = wakeLine(project, 's1', `woke:progress:${oldProgress}`);
    expect(line).toContain('Periodic check-in');
    expect(line).toContain('Changing index.html');

    // Stalled milestones get a stall wake, not a routine periodic check-in.
    const stalledAt = new Date(now.getTime() - STALL_MS - 1000).toISOString();
    const stalled = { ...running, handoffs: { ...running.handoffs, eventAt: stalledAt } };
    expect(wakeEvents({ ...project, milestones: [stalled] }, now)).toEqual([
      { stepId: 's1', key: `woke:stall:${stalledAt}` },
    ]);

    // Failed tries include the stage, why and a snippet of fixDetail.
    const failed = {
      ...running,
      fails: { design: 2 },
      handoffs: { ...running.handoffs, fixWhy: 'review', fixDetail: 'Phone cell overflows right border' },
    };
    const evs = wakeEvents({ ...project, milestones: [failed] }, now);
    expect(evs).toEqual([{ stepId: 's1', key: 'woke:failed:design:2' }]);
    const failLine = wakeLine({ milestones: [failed] }, 's1', 'woke:failed:design:2');
    expect(failLine).toContain('Try 2 of 3');
    expect(failLine).toContain('design stage');
    expect(failLine).toContain('Phone cell overflows');

    // A landing that didn't go through wakes once, with what the lead said; it isn't a failed try of the stage.
    const blocked = {
      ...running,
      handoffs: {
        ...running.handoffs,
        progressAt: recentEvent,
        landFails: 1,
        fixWhy: 'landing',
        fixDetail: 'No landing setup',
      },
    };
    expect(wakeEvents({ ...project, milestones: [blocked] }, now)).toEqual([
      { stepId: 's1', key: 'woke:landing:1' },
    ]);
    expect(wakeLine({ milestones: [blocked] }, 's1', 'woke:landing:1')).toContain('No landing setup');

    // Old failed tries don't re-wake while waiting on the person, after the stage moved on, or on legacy wake keys.
    expect(
      wakeEvents(
        {
          ...project,
          ask: { kind: 'design', stepId: 's1', commit: 'abc1234', fingerprint: null, at: recentEvent },
          milestones: [failed],
        },
        now,
      ),
    ).toEqual([]);
    expect(
      wakeEvents(
        {
          ...project,
          milestones: [
            { ...failed, stage: 'contract', handoffs: { ...failed.handoffs, progressAt: recentEvent } },
          ],
        },
        now,
      ),
    ).toEqual([]);
    expect(
      wakeEvents(
        {
          ...project,
          milestones: [
            {
              ...failed,
              handoffs: { ...failed.handoffs, progressAt: recentEvent, 'woke:failed:2': 'dsp_old' },
            },
          ],
        },
        now,
      ),
    ).toEqual([]);
  });

  it('are sensitive in Whombat’s own repository by default, and the list only grows', () => {
    expect(sensitiveOf({ sensitive: ['a/'] }, { sensitive: ['b.ts'] }, true)).toEqual([
      ...WHOMBAT_SENSITIVE,
      'a/',
      'b.ts',
    ]);
    expect(sensitiveOf({ sensitive: [] }, undefined, false)).toEqual([]);
  });

  it('brief their lead with the step, its first stage and the line to end it with', () => {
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
    expect(brief).toContain('[whombat: stage backend done');
    expect(brief).toContain('try 2');
  });

  it('name the sensitive files to their lead, and read sentences there from an older roadmap as rules', () => {
    const project = {
      title: 'Export',
      brief: {},
      milestones: [m('a', 'running')],
      sensitive: ['src/keys/', 'Never write to the devices'],
      repo: 'o/r',
    };
    expect(sensitiveFor(project, m('a', 'running'))).toEqual({
      files: ['src/keys/'],
      rules: ['Never write to the devices'],
    });
    const brief = leadBrief(project, m('a', 'running'), 'Build the export', 1);
    expect(brief).toContain('src/keys/');
    expect(brief).toContain('Never write to the devices');
  });
});
