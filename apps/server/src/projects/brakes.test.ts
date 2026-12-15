import { isValidSensitivePath, type SoftwareModel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { nextMilestone } from './commands';
import { projectSummary } from './context';
import { besideLines, leadBrief } from './drive';
import { sensitiveFor } from './gate';
import { SILENT_END_GRACE_MS, silentEndWait } from './launch';
import { sameBuilder } from './models';
import { checkOrder, milestoneOrder, reordered } from './order';
import {
  afterLanding,
  checkNumber,
  councilWaitsForTomorrow,
  DAY_CAPS,
  FREE_COUNCIL_RECHECKS,
  landingBeside,
  launchLimit,
  leadReportOf,
  MAX_FIX_TRIES,
  mayWorkBeside,
  milestoneRepo,
  milestoneT3ProjectId,
  newMilestone,
  onlyLandingFiles,
  pathsOverlap,
  readyMilestones,
  redraftStoppedMilestone,
  resetFailedMilestone,
  reviewOf,
  sensitiveOf,
  spendDay,
  stageMayStart,
  stageTriesOf,
  stageWaits,
  targetMet,
  testFilesOf,
  triesOf,
  WHOMBAT_SENSITIVE,
} from './record';
import { checkVerdict, reviewBrief } from './stages';
import { priorFindings } from './verification';
import { isLaunchCapped, PROGRESS_WAKE_MS, STALL_MS, wakeEvents, wakeLine } from './wake';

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
  it('keeps the entire current report, and all reports when the builder changes or the base is uncertain', () => {
    const detail = 'First failure\n\nCommit 123abcd:\nSecond failure';
    const handoffs = {
      backendFindings: `Commit ${SHA}:\n${detail}\n\nCommit 234abcd:\nOld failure`,
      backendRegressionTests: 'test/old.ts',
      backendResumeCommit: SHA,
      fixWhy: 'review',
      fixDetail: detail,
    };
    const m = newMilestone({ stepId: 'a', stages: ['backend'], doneCheck: 'x', handoffs });
    const review = priorFindings(m, 'backend', 'review').join('\n');
    expect(review).toContain('Second failure');
    expect(review).not.toContain('Old failure');
    expect(priorFindings(m, 'backend', 'handover').join('\n')).toContain('Old failure');
    const other = { ...m, handoffs: { ...handoffs, backendResumeCommit: 'abc4567' } };
    expect(priorFindings(other, 'backend', 'review').join('\n')).toContain('Old failure');
  });

  it('takes only whole lists of relative test paths immediately before the matching report', () => {
    const report = (files: string) => `[whombat: tests ${files}]\n[whombat: stage backend done ${SHA}]`;
    expect(testFilesOf(report('test/a.ts test/b.spec.js test/a.ts'))).toBe('test/a.ts test/b.spec.js');
    for (const invalid of [
      '../test.ts',
      'test/../file.js',
      '/other/test.js',
      'test.ts && run',
      'a.ts '.repeat(9).trim(),
    ]) {
      expect(testFilesOf(report(`test/a.ts ${invalid}`))).toBeUndefined();
    }
    expect(testFilesOf(report('test/a.ts').replace('tests', 'regressions'))).toBeUndefined();
    expect(testFilesOf(report('test/a.ts').replace(']\n', ']\n\n'))).toBe('test/a.ts');
    expect(testFilesOf(report('test/a.ts').replace(']\n', ']\nMore text\n'))).toBeUndefined();
    const result = reviewOf(
      'Fix [export](/work/review/src/export.ts:7)\n[whombat: regressions test/export.ts]\n[whombat: review failed]',
      '/work/review/',
    );
    expect(result).toEqual({
      passed: false,
      findings: 'Fix [export](src/export.ts:7)',
      regressionTests: 'test/export.ts',
    });
    expect(
      reviewOf('[whombat: regressions test/a.ts]\n[whombat: review failed]').regressionTests,
    ).toBeUndefined();
  });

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

  it('judge the checks on a commit by each check’s newest run', () => {
    let id = 0;
    const run = (name: string, conclusion: string | null) => ({
      id: ++id,
      name,
      headSha: SHA,
      status: conclusion ? 'completed' : 'in_progress',
      conclusion,
      startedAt: null,
      completedAt: null,
      url: null,
      outputTitle: null,
      outputSummary: null,
    });
    // A red one counts at once, whatever still runs beside it.
    const v = checkVerdict(
      [run('unit', 'failure'), run('e2e', null), run('lint', 'success')],
      [{ context: 'legacy', state: 'pending' }],
    );
    expect(v).toMatchObject({ red: ['unit'], pending: ['e2e', 'legacy'], passed: 1 });
    // Cancelled, timed out or never started is GitHub’s side, not red; a run again replaces the run before it.
    const again = checkVerdict(
      [run('unit', 'cancelled'), run('build', 'timed_out'), run('unit', 'success')],
      [{ context: 'guard', state: 'failure' }],
    );
    expect(again.red).toEqual(['guard']);
    expect(again.stopped.map((r) => r.name)).toEqual(['build']);
    expect(again.passed).toBe(1);
    expect([...again.reported].sort()).toEqual(['build', 'guard', 'unit']);
  });
});

describe('what a landing may add', () => {
  it('is What’s new, the translations’ hashes, the lockfile, fixed hashes and the app version bump only', () => {
    expect(
      onlyLandingFiles([
        'docs/changelog.md',
        'docs/changelog.d/x.md',
        'scripts/i18n/source-hashes.json',
        'pnpm-lock.yaml',
        'apps/web/package.json',
        'appliance/nix/fixed-hashes.json',
      ]),
    ).toBe(true);
    // A catalog or other package manifest is code a landing step never writes: it must have been checked.
    expect(onlyLandingFiles(['packages/client/src/i18n/messages/chat.ts'])).toBe(false);
    expect(onlyLandingFiles(['apps/server/package.json'])).toBe(false);
    expect(onlyLandingFiles(['docs/changelog.md', 'apps/server/src/x.ts'])).toBe(false);
  });
});

describe('the day’s caps', () => {
  it('allows ten launches per approved stage within bounds, without resetting the day', () => {
    const at = '2026-12-05T10:00:00.000Z';
    const project = {
      day: { day: at.slice(0, 10), launches: 100, councils: 0, wakes: 0 },
      approval: { fingerprint: 'approved', at, by: 'p' },
      fingerprint: 'approved',
      milestones: Array.from({ length: 14 }, (_, i) =>
        newMilestone({ stepId: String(i), stages: ['contract', 'backend'], doneCheck: 'x' }),
      ),
    };
    expect(launchLimit(project)).toBe(280);
    expect(spendDay(project, at, 'launches')?.launches).toBe(101);
    expect(spendDay({ ...project, fingerprint: 'draft' }, at, 'launches')).toBeNull();
    expect(launchLimit({ ...project, milestones: [...project.milestones, ...project.milestones] })).toBe(300);
    expect(spendDay({ ...project, day: { ...project.day, launches: 280 } }, at, 'launches')).toBeNull();
  });

  it('let a council re-check its fixes after the day’s two councils, up to a limit', () => {
    const at = '2026-12-05T10:00:00.000Z';
    const full = { day: { day: at.slice(0, 10), launches: 0, councils: DAY_CAPS.councils, wakes: 0 } };
    expect(councilWaitsForTomorrow(full, { round: 0 }, at)).toBe(true);
    expect(councilWaitsForTomorrow(full, {}, at)).toBe(true);
    for (let round = 1; round <= FREE_COUNCIL_RECHECKS; round++)
      expect(councilWaitsForTomorrow(full, { round }, at)).toBe(false);
    expect(councilWaitsForTomorrow(full, { round: FREE_COUNCIL_RECHECKS + 1 }, at)).toBe(true);
    expect(councilWaitsForTomorrow(full, { round: 0 }, '2026-12-06T00:00:01.000Z')).toBe(false);
  });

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

  it('runs only an explicit pair and waits for both even when the second lands first', () => {
    const a = { ...m('a', 'queued'), repo: 'o/api' };
    const b = { ...m('b', 'queued'), repo: 'o/web', parallelWithPrevious: true };
    const c = m('c', 'queued', 'b');
    const ready = (...milestones: ReturnType<typeof m>[]) =>
      readyMilestones({ milestones }).map((x) => x.stepId);
    expect(ready(a, b, c)).toEqual(['a', 'b']);
    expect(ready(a, { ...b, repo: 'O/API' }, c)).toEqual(['a']);
    expect(ready(a, { ...b, uses: 'api' }, c)).toEqual(['a']);
    expect(ready(a, { ...b, dependsOn: 'a' }, c)).toEqual(['a']);
    expect(ready({ ...a, state: 'landing' }, b, c)).toEqual(['b']);
    expect(ready({ ...a, state: 'running' }, { ...b, state: 'done' }, c)).toEqual([]);
    expect(ready({ ...a, state: 'done' }, { ...b, state: 'landed' }, c)).toEqual(['c']);
  });

  it('run steps that need nothing of each other side by side, two at most, in folders that don’t overlap', () => {
    const repo = 'o/link';
    const step = (stepId: string, state: string, needs: string[], paths: string[] = []) => ({
      ...m(stepId, state),
      needs,
      paths,
    });
    const ready = (...milestones: ReturnType<typeof step>[]) =>
      readyMilestones({ repo, milestones }).map((x) => x.stepId);
    const one = step('1', 'queued', [], ['gateway/privileged/']);
    const two = step('2', 'queued', [], ['server/']);
    const three = step('3', 'queued', ['2'], ['android/']);
    expect(ready(one, two, three)).toEqual(['1', '2']);
    // Overlapping or missing paths in one repository: one after the other.
    expect(ready({ ...one, paths: ['server/callsvc'] }, two, three)).toEqual(['1', '2']);
    expect(ready({ ...one, state: 'running', paths: ['server/callsvc'] }, two, three)).toEqual([]);
    expect(ready({ ...one, state: 'running', paths: [] }, two, three)).toEqual([]);
    expect(ready({ ...one, state: 'running' }, two, three)).toEqual(['2']);
    // Another repository needs no paths.
    expect(ready({ ...one, state: 'running', paths: [], repo: 'o/gateway' }, { ...two, paths: [] })).toEqual([
      '2',
    ]);
    // What a step needs lands first, and two at work is the most.
    expect(ready({ ...one, state: 'running' }, { ...two, state: 'done' }, three)).toEqual(['3']);
    const four = step('4', 'queued', [], ['docs/']);
    expect(ready({ ...one, state: 'running' }, { ...two, state: 'gate' }, four)).toEqual([]);
    expect(pathsOverlap('server/', 'server/callsvc/main.go')).toBe(true);
    // Only a step waiting at the gate waits for the landing beside it, and its clock starts again after.
    const landingOne = { ...one, state: 'landing' as const };
    expect(
      landingBeside(
        { repo, milestones: [landingOne, { ...two, state: 'gate' as const }] },
        { ...two, state: 'gate' as const },
      ),
    ).toBe(true);
    expect(
      landingBeside({ repo, milestones: [landingOne, two] }, { ...two, state: 'running' as const }),
    ).toBe(false);
    const waiting = { repo, milestones: [landingOne, { ...two, state: 'gate' as const }] };
    const after = afterLanding(
      waiting,
      [
        { ...one, state: 'landed' as const },
        { ...two, state: 'gate' as const },
      ],
      'now',
    );
    expect(after[1]?.handoffs.eventAt).toBe('now');
    // A landing that goes back to work starts the waiting step's clock again too; one that goes on landing doesn't.
    const back = afterLanding(
      waiting,
      [
        { ...one, state: 'running' as const },
        { ...two, state: 'gate' as const },
      ],
      'now',
    );
    expect(back[1]?.handoffs.eventAt).toBe('now');
    const still = afterLanding(waiting, [landingOne, { ...two, state: 'gate' as const }], 'now');
    expect(still[1]?.handoffs.eventAt).toBeUndefined();
    expect(pathsOverlap('App/', 'app/main.ts')).toBe(true);
    expect(pathsOverlap('apps/web', 'apps/web-admin/')).toBe(false);
    expect(mayWorkBeside({ repo, milestones: [one, two] }, one, two)).toBe(true);
  });

  it('refuse an order that would let two steps build over each other', () => {
    const repo = 'o/link';
    const step = (stepId: string, needs: string[], paths: string[] = [], state = 'queued') => ({
      ...m(stepId, state),
      needs,
      paths,
    });
    const order =
      (...milestones: ReturnType<typeof step>[]) =>
      () =>
        checkOrder(
          { repo, milestones },
          milestones.map(() => ({})),
        );
    expect(order(step('1', []), step('2', ['1']))).not.toThrow();
    expect(order(step('1', [], ['gateway/']), step('2', [], ['server/']))).not.toThrow();
    expect(order(step('1', [], ['server/']), step('2', [], ['server/callsvc/']))).toThrow('parallel');
    expect(order(step('1', []), step('2', [], ['server/']))).toThrow('parallel');
    // A landed step works beside nothing any more.
    expect(order(step('1', [], [], 'done'), step('2', []))).not.toThrow();
    expect(() => checkOrder({ repo, milestones: [] }, [{}, { after: [2] }])).toThrow('after');
  });

  it('checks an unexplained queue once and starts both steps only after a safe reorder', () => {
    const repo = 'o/home';
    const wide = ['apps', 'packages'];
    const first = { ...m('1', 'queued'), needs: [], paths: wide };
    const next = { ...m('2', 'queued'), needs: ['1'], paths: wide };
    const milestones = [first, next];
    const project = { repo, milestones };
    const check = (steps: typeof milestones) =>
      wakeEvents({ repo, milestones: steps, state: 'running', ask: null }, new Date()).some(
        (e) => e.key === 'woke:order',
      );
    expect(check(milestones)).toBe(true);
    expect(check([{ ...first, handoffs: { 'woke:order': 'dsp_1' } }, next])).toBe(false);
    expect(check([first, { ...next, uses: 'API from step 1' }])).toBe(false);
    expect(check([first, { ...next, needs: [] }])).toBe(false);
    expect(readyMilestones(project)).toEqual([first]);
    const line = wakeLine(project, '1', 'woke:order');
    for (const fact of ['project_order', 'after [1]', 'apps, packages']) expect(line).toContain(fact);
    const order = [
      { step: 1, after: [], paths: ['apps/server/src/audit'] },
      { step: 2, after: [], paths: ['apps/agent-net', 'packages/digger'] },
    ];
    const updated = reordered(project, order, () => false);
    const result = { repo, milestones: updated.milestones };
    checkOrder(result, updated.input);
    expect(readyMilestones(result).map((x) => x.stepId)).toEqual(['1', '2']);
    const conflict = reordered(project, [{ step: 2, after: [], paths: ['apps/agent-net'] }], () => false);
    expect(() => checkOrder({ repo, milestones: conflict.milestones }, conflict.input)).toThrow(
      expect.objectContaining({
        extra: { details: { first: 1, second: 2, overlap: ['apps', 'apps/agent-net'] } },
      }),
    );
  });

  it('set the order of a roadmap from before and look once whether its steps could run side by side', () => {
    const repo = 'o/home';
    const old = [
      { ...m('1', 'done'), uses: null },
      { ...m('2', 'running'), uses: 'the rooms of step 1' },
      { ...m('3', 'queued'), uses: 'the controls of step 2' },
      { ...m('4', 'queued'), repo: 'o/web', uses: 'the screens of step 2' },
    ];
    // Asked once, while two steps are still to start and no order is named.
    const keys = (milestones: typeof old) =>
      wakeEvents({ state: 'running', ask: null, repo, milestones }, new Date('2026-12-13T12:00:00Z')).map(
        (e) => `${e.stepId}:${e.key}`,
      );
    expect(keys(old)).toContain('1:woke:order');
    expect(
      keys([{ ...old[0], handoffs: { 'woke:order': 'dsp_1' } }, ...old.slice(1)] as typeof old),
    ).not.toContain('1:woke:order');
    expect(keys(old.slice(0, 3))).not.toContain('1:woke:order');
    const line = wakeLine({ repo, milestones: old }, '1', 'woke:order');
    for (const fact of ['project_order', 'Step 3 uses', 'after [1, 2]', 'Step 4 (o/web)', 'Step 2, at work'])
      expect(line).toContain(fact);
    expect(line).not.toContain('Step 1');
    // Step 4 needs only step 1, so it starts beside step 2 in its own repository; step 3 is left out and keeps waiting
    // for every earlier step; the step at work needs nothing more but gets its folders.
    const started = (x: (typeof old)[number]) => x.state !== 'queued';
    const { milestones, input } = reordered(
      { milestones: old },
      [
        { step: 4, after: [1] },
        { step: 2, after: [], paths: ['server/'] },
      ],
      started,
    );
    expect(milestones.map((x) => x.needs)).toEqual([[], [], ['1', '2'], ['1']]);
    expect(milestones[1]?.paths).toEqual(['server/']);
    expect(() => checkOrder({ repo, milestones }, input)).not.toThrow();
    expect(readyMilestones({ repo, milestones }).map((x) => x.stepId)).toEqual(['4']);
    expect(keys(milestones)).not.toContain('1:woke:order');
    expect(() => reordered({ milestones: old }, [{ step: 5, after: [] }], started)).toThrow('after');
    // An order that would put two steps over each other in one repository is refused.
    const clash = reordered({ milestones: old }, [{ step: 3, after: [1] }], started);
    expect(() => checkOrder({ repo, milestones: clash.milestones }, clash.input)).toThrow('parallel');
  });

  it('read `.` as the whole repository', () => {
    expect(pathsOverlap('.', 'server/')).toBe(true);
    expect(pathsOverlap('server/./api', 'server/api/')).toBe(true);
    expect(pathsOverlap('./android', 'android/app')).toBe(true);
  });

  it('keep the old order for a roadmap that names none, and what a started step needs', () => {
    const steps = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
    expect(milestoneOrder([{}, {}, {}], 2, steps).needs).toBeUndefined();
    expect(milestoneOrder([{}, {}, { after: [2, 1, 1] }], 2, steps).needs).toEqual(['s1', 's2']);
    expect(milestoneOrder([{}, { paths: ['server/'] }, {}], 2, steps).needs).toEqual(['s1', 's2']);
    const started = { ...m('s3', 'running'), needs: ['s1'] };
    expect(milestoneOrder([{}, {}, { after: [2] }], 2, steps, started).needs).toEqual(['s1']);
    const old = m('s3', 'running');
    expect(milestoneOrder([{}, {}, { after: [2] }], 2, steps, old).needs).toEqual([]);
    // A redraft that names no order leaves a step from before as it was, and a started step keeps its folders.
    expect(milestoneOrder([{}, {}, {}], 2, steps, old).needs).toBeUndefined();
    const working = { ...started, paths: ['android/'] };
    expect(milestoneOrder([{}, {}, { after: [2] }], 2, steps, working).paths).toEqual(['android/']);
    expect(milestoneOrder([{}, {}, { after: [2], paths: ['ios/'] }], 2, steps, working).paths).toEqual([
      'ios/',
    ]);
    // A roadmap that names no order: each step waits for the ones before it, as always.
    expect(() =>
      checkOrder(
        { repo: 'o/r', milestones: [m('1', 'queued'), m('2', 'queued', '1'), m('3', 'queued', '2')] },
        [{}, {}, {}],
      ),
    ).not.toThrow();
  });

  it('keep two steps at work able to work side by side, and wait for nothing through a landed step', () => {
    const repo = 'o/link';
    const step = (stepId: string, state: string, needs: string[], paths: string[]) => ({
      ...m(stepId, state),
      needs,
      paths,
    });
    const both = [step('1', 'running', [], ['android/']), step('2', 'running', ['1'], ['gateway/'])];
    expect(() => checkOrder({ repo, milestones: both }, [{}, {}])).toThrow('parallel');
    // Step 3 needs only step 2, which landed: it may work beside step 1 when their folders differ.
    const through = [
      step('1', 'running', [], ['server/']),
      step('2', 'done', ['1'], ['server/']),
      step('3', 'queued', ['2'], ['server/api']),
    ];
    expect(() => checkOrder({ repo, milestones: through }, [{}, {}, {}])).toThrow('parallel');
    expect(() =>
      checkOrder(
        { repo, milestones: [through[0], through[1], { ...through[2], paths: ['android/'] }] as never },
        [{}, {}, {}],
      ),
    ).not.toThrow();
  });

  it('tell a builder which folders the step beside it works in', () => {
    const repo = 'o/link';
    const a = { ...m('a', 'running'), needs: [], paths: ['android/'] };
    const b = { ...m('b', 'queued'), needs: [], paths: ['gateway/'] };
    expect(besideLines({ repo, milestones: [a, b] }, a).join('\n')).toContain('gateway/');
    expect(besideLines({ repo, milestones: [a, { ...b, needs: ['a'] }] }, a)).toEqual([]);
    expect(besideLines({ repo, milestones: [a, { ...b, repo: 'o/other' }] }, a)).toEqual([]);
  });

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

  it('recovers idle builders sooner than checks and follows up missing Beta releases once', () => {
    const now = new Date('2026-12-05T19:00:00.000Z');
    const since = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
    const step = { ...m('a', 'running'), stage: 'backend' as const, handoffs: { eventAt: since(31) } };
    const events = (x: ReturnType<typeof m>) =>
      wakeEvents({ state: 'running', milestones: [x], ask: null }, now).map((e) => e.key);
    expect(events(step)).toEqual([`woke:stall:${since(31)}`]);
    const checks = { backendCommit: SHA, backendReviewed: SHA };
    expect(events({ ...step, handoffs: { ...checks, eventAt: since(89) } })).toEqual([]);
    expect(events({ ...step, handoffs: { ...checks, eventAt: since(91) } })).toEqual([
      `woke:stall:${since(91)}`,
    ]);
    const landed = {
      ...m('a', 'landed'),
      runtime: true,
      landedAt: since(61),
      handoffs: { 'woke:landed': 'd' },
    };
    expect(events(landed)).toEqual(['woke:beta']);
    expect(events({ ...landed, handoffs: { ...landed.handoffs, 'woke:beta': 'b' } })).toEqual([]);
    expect(events({ ...landed, state: 'in_beta' })).toEqual([]);
  });

  it('emit check-ins only on news, and rich failed-try wakes without colliding with stalls', () => {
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
        news: JSON.stringify([{ at: recentEvent, what: 'reviewFailed', stage: 'design', round: 2 }]),
      },
    });
    const project = { state: 'running' as const, milestones: [running], ask: null, questions: [] };
    expect(wakeEvents(project, now)).toEqual([{ stepId: 's1', key: `woke:progress:${oldProgress}` }]);
    const line = wakeLine(project, 's1', `woke:progress:${oldProgress}`);
    expect(line).toContain('Check-in');
    expect(line).toContain('Step 1');
    expect(line).toContain('design');
    // Time alone is no news: the card shows the work live.
    const quiet = { ...running, handoffs: { ...running.handoffs, news: null } };
    expect(wakeEvents({ ...project, milestones: [quiet] }, now)).toEqual([]);
    const told = {
      ...running,
      handoffs: {
        ...running.handoffs,
        news: JSON.stringify([{ at: oldProgress, what: 'stagePassed', stage: 'design' }]),
      },
    };
    expect(wakeEvents({ ...project, milestones: [told] }, now)).toEqual([]);

    // It comes half an hour after the last word in the thread: something said since, or a word for another step, puts it off.
    expect(wakeEvents(project, now, recentEvent)).toEqual([]);
    expect(
      wakeEvents(project, now, new Date(now.getTime() - 3 * PROGRESS_WAKE_MS).toISOString()),
    ).toHaveLength(1);
    const other = newMilestone({
      stepId: 's0',
      stages: ['design'],
      doneCheck: 'x',
      state: 'landed',
      handoffs: { progressAt: recentEvent, 'woke:landed': 'dsp_1' },
    });
    expect(wakeEvents({ ...project, milestones: [other, running] }, now)).toEqual([]);

    // Stalled milestones get a stall wake, not a routine periodic check-in.
    const stalledAt = new Date(now.getTime() - STALL_MS - 1000).toISOString();
    const stalled = { ...running, handoffs: { ...running.handoffs, eventAt: stalledAt } };
    expect(wakeEvents({ ...project, milestones: [stalled] }, now)).toEqual([
      { stepId: 's1', key: `woke:stall:${stalledAt}` },
    ]);

    // A review or check round wakes nobody by itself: it is news for a check-in half an hour after the last word.
    const failed = {
      ...running,
      fails: { design: 2 },
      handoffs: {
        ...running.handoffs,
        progressAt: recentEvent,
        fixWhy: 'review',
        fixDetail: 'Phone cell overflows right border',
      },
    };
    expect(wakeEvents({ ...project, milestones: [failed] }, now)).toEqual([]);

    // A hard try wakes once, with why and what the builder said; questions sent to the person don't hold it.
    const hard = {
      ...running,
      handoffs: {
        ...running.handoffs,
        progressAt: recentEvent,
        attempt: 2,
        designHard: 1,
        fixWhy: 'unfinished',
        fixDetail: 'Ran out of context',
      },
    };
    const asked = {
      ...project,
      questions: [
        { id: 'q1', question: 'Which colour?', recommendation: 'Blue', bundle: 'b1', answer: null },
      ],
    };
    expect(wakeEvents({ ...asked, milestones: [hard] }, now)).toEqual([
      { stepId: 's1', key: 'woke:hard:design:2' },
    ]);
    const hardLine = wakeLine({ milestones: [hard] }, 's1', 'woke:hard:design:2');
    expect(hardLine).toContain('1 of 3');
    expect(hardLine).toContain('Ran out of context');

    // The automatic fresh-builder handover after the fix rounds is told once.
    const handedOver = {
      ...failed,
      fails: { design: MAX_FIX_TRIES },
      handoffs: { ...failed.handoffs, attempt: 3, designHandover: 1 },
    };
    expect(wakeEvents({ ...project, milestones: [handedOver] }, now)).toEqual([
      { stepId: 's1', key: 'woke:handover:design:3' },
    ]);
    expect(wakeLine({ milestones: [handedOver] }, 's1', 'woke:handover:design:3')).toContain('fresh builder');
    // A record from before told it under the failed try's key.
    expect(
      wakeEvents(
        {
          ...project,
          milestones: [
            {
              ...handedOver,
              handoffs: { ...handedOver.handoffs, [`woke:failed:design:${MAX_FIX_TRIES}`]: 'dsp_old' },
            },
          ],
        },
        now,
      ),
    ).toEqual([]);

    // Waiting on today's launch limit suppresses periodic check-ins and stalls and shows honestly in the summary.
    const today = now.toISOString().slice(0, 10);
    const capped = {
      ...stalled,
      handoffs: { ...stalled.handoffs, launchCappedDay: today },
    };
    expect(isLaunchCapped(capped, now)).toBe(true);
    expect(wakeEvents({ ...project, milestones: [capped] }, now)).toEqual([]);
    const summary = projectSummary(
      {
        title: 'Home',
        state: 'running',
        pausedWhy: null,
        brief: { goal: 'Build Home' },
        milestones: [capped],
        ask: null,
        approval: { fingerprint: 'fp', at: today, by: 'p1' },
        fingerprint: 'fp',
        questions: [],
        t3ProjectId: 'p',
        repo: 'o/r',
        decisions: [],
        day: { day: today, launches: DAY_CAPS.launches, councils: 0, wakes: 0 },
      },
      new Map([['s1', 'Step 1']]),
    );
    expect(summary).toContain('tomorrow’s launch limit');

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

    // A Go ahead the person owes holds a hard try's wake back.
    expect(
      wakeEvents(
        {
          ...project,
          ask: { kind: 'design', stepId: 's1', commit: 'abc1234', fingerprint: null, at: recentEvent },
          milestones: [hard],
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
    // Live changes through the Whombat's connections are its agent's, after the step lands.
    expect(brief).toContain('Whombat’s connections');
  });

  it('say in the agent’s summary why a stopped step stopped', () => {
    const stopped = {
      ...m('a', 'failed'),
      handoffs: {
        fixWhy: 'refused',
        fixDetail: "invalid_request: Base ref 'origin/HEAD' was not found in the project.",
      },
    };
    const summary = projectSummary(
      {
        title: 'Link',
        state: 'paused',
        pausedWhy: 'refused',
        brief: { goal: 'A phone line' },
        milestones: [stopped],
        ask: null,
        approval: { fingerprint: 'fp', at: '2026-12-10T18:57:52.581Z', by: 'p1' },
        fingerprint: 'fp',
        questions: [],
        t3ProjectId: 'p',
        repo: 'o/r',
        decisions: [],
      },
      new Map([['a', 'Step 1']]),
    );
    expect(summary).toContain('failed (last try: refused');
    expect(summary).toContain('origin/HEAD');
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
    expect(brief).toContain('physical hardware');

    // A fresh-lead handover continues from the last commit with the review findings.
    const handover = {
      ...m('a', 'running'),
      stage: 'backend' as const,
      handoffs: { backendResumeCommit: SHA, fixDetail: 'Fix rollback pruning' },
    };
    const handoverBrief = leadBrief(project, handover, 'Install file', 2);
    expect(handoverBrief).toContain(SHA);
    expect(handoverBrief).toContain('Fix rollback pruning');
    expect(handoverBrief).not.toContain("earlier try didn't finish");

    // Switching builders to the next stage is not described as a failed try.
    const nextStage = {
      ...newMilestone({ stepId: 'a', stages: ['backend', 'frontend'], doneCheck: 'x' }),
      state: 'running' as const,
      stage: 'frontend' as const,
      handoffs: { backendDone: SHA },
    };
    expect(leadBrief(project, nextStage, 'Pairing', 2)).not.toContain("earlier try didn't finish");

    // Round 2+ reviews carry previous findings and narrow focus on later rounds.
    const review2 = reviewBrief(
      project,
      { ...handover, handoffs: { fixWhy: 'review', fixDetail: 'Prune failed generation' } },
      'backend',
      SHA,
      'Install file',
      2,
    );
    expect(review2).toContain('review round 2');
    expect(review2).toContain('Prune failed generation');
    expect(review2).toContain('physical hardware');
    const review4 = reviewBrief(project, handover, 'backend', SHA, 'Install file', 4);
    expect(review4).toContain('several review rounds');
    // Every blocker in one pass, so a step doesn't take a round per finding.
    expect(review2).toContain('every blocking problem');

    // Stage builder comparison distinguishes configured builders cleanly.
    const neon: SoftwareModel = { provider: 'antigravity', model: 'gemini-4-neon', effort: null };
    const opus: SoftwareModel = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' };
    const cfg = (builder: SoftwareModel | null) => ({
      builder,
      reviewers: [],
      mustAgree: false,
      fallback: null,
    });
    expect(sameBuilder({ software: {} }, 'backend', 'frontend')).toBe(true);
    expect(
      sameBuilder({ software: { backend: cfg(neon), frontend: cfg(neon) } }, 'backend', 'frontend'),
    ).toBe(true);
    expect(
      sameBuilder({ software: { backend: cfg(neon), frontend: cfg(opus) } }, 'backend', 'frontend'),
    ).toBe(false);
  });

  it('cleans stale stage state when a failed milestone changes stages, check or repo, keeping launch ids unique', () => {
    const failed = {
      ...newMilestone({
        stepId: 's1',
        stages: ['contract', 'optimisation'],
        doneCheck: 'Faster',
        check: { name: 'mem', target: 1400, better: 'lower' },
      }),
      state: 'failed' as const,
      stage: 'optimisation' as const,
      fails: { contract: 1, optimisation: 2 },
      approvedCommit: SHA,
      handoffs: {
        attempt: 7,
        contractDone: SHA,
        contractRound: 1,
        optimisationCommit: SHA,
        optimisationResumeCommit: SHA,
        optimisationHard: 3,
        optimisationRound: 2,
        optimisationAfter: 146.7,
        optimisationReview: 'passed',
        fixWhy: 'no_check',
        fixDetail: 'no named check',
        tell: 'fix:optimisation:1',
        told: 'fix:optimisation:1',
      },
    };

    // Changing optimisation -> backend keeps the already-done leading contract stage and preserves attempt & rounds.
    const changed = redraftStoppedMilestone(failed, ['contract', 'backend'], null, {
      t3ProjectId: null,
      repo: null,
    });
    expect(changed.stage).toBeNull();
    expect(changed.approvedCommit).toBeNull();
    expect(changed.fails).toEqual({ contract: 1 });
    expect(changed.handoffs).toMatchObject({
      attempt: 7,
      contractDone: SHA,
      contractRound: 1,
      optimisationRound: 2,
    });
    expect(changed.handoffs.optimisationCommit).toBeUndefined();
    expect(changed.handoffs.optimisationResumeCommit).toBeUndefined();
    expect(changed.handoffs.optimisationHard).toBeUndefined();
    expect(changed.handoffs.fixWhy).toBeUndefined();
    expect(changed.handoffs.tell).toBeUndefined();

    // Changing the repository resets all stage history while preserving attempt and rounds.
    const movedRepo = redraftStoppedMilestone(failed, ['contract', 'optimisation'], failed.check, {
      t3ProjectId: 'mcp:other',
      repo: 'CybexBV/other',
    });
    expect(movedRepo).toEqual({
      stage: null,
      fails: {},
      approvedCommit: null,
      handoffs: { attempt: 7, contractRound: 1, optimisationRound: 2 },
    });

    // Resetting a failed milestone puts it back in the queue with fresh tries.
    const reset = resetFailedMilestone(failed);
    expect(reset).toMatchObject({
      state: 'queued',
      fails: {},
      handoffs: { attempt: 7, optimisationHard: null, optimisationHandover: null, tell: null, told: null },
    });
  });

  it('waits once on a silent completed/idle run and lets explicit failures pass immediately', () => {
    const t0 = Date.parse('2026-12-15T08:00:00.000Z');
    const key = 'lead:t1#run:2#42';
    expect(silentEndWait({}, key, 'failed', t0)).toBe('no');
    expect(silentEndWait({}, key, 'interrupted', t0)).toBe('no');
    expect(silentEndWait({}, key, 'completed', t0)).toBe('record');
    expect(silentEndWait({}, key, 'idle', t0)).toBe('record');
    const recorded = { silentEnd: key, silentEndSince: new Date(t0).toISOString() };
    expect(silentEndWait(recorded, key, 'completed', t0 + SILENT_END_GRACE_MS - 1)).toBe('wait');
    expect(silentEndWait(recorded, key, 'completed', t0 + SILENT_END_GRACE_MS)).toBe('no');
    // A new run id or item count gets its own grace window.
    expect(silentEndWait(recorded, 'lead:t1#run:3#48', 'completed', t0 + SILENT_END_GRACE_MS)).toBe('record');
  });
});
