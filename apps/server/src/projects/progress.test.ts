import { describe, expect, it } from 'vitest';
import type { ProjectMilestone } from '../db/schema/index';
import type { StoredStep } from '../domain/plans';
import { projectSummary } from './context';
import { decidedLines, leadBrief, leadSummaryOf, pictureLines } from './drive';
import { landNow } from './gate';
import { newMilestone, phaseOf } from './record';
import { keepsApproval, roadmapFingerprint, stepsFromRecord, workGoesOn } from './roadmap';
import { type LostCheck, stoppedDetail, tellMessage } from './stages';
import { phaseWords, wakeEvents, wakeLine } from './wake';

const step = (id: string): StoredStep =>
  ({ id, title: `Step ${id}`, state: 'queued', stateLabel: null, note: null }) as unknown as StoredStep;

const ms = (stepId: string, more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId, stages: ['backend', 'frontend'], doneCheck: 'works', ...more });

describe('a project’s progress', () => {
  it('shows the step at work live on the plan card: its stage and phase', () => {
    const building = ms('a', { state: 'running', stage: 'backend' });
    const review = ms('b', {
      state: 'running',
      stage: 'frontend',
      fails: { frontend: 1 },
      handoffs: { frontendCommit: 'abc1234', frontendRound: 2 },
    });
    const fixing = ms('c', { state: 'running', stage: 'backend', fails: { backend: 2 } });
    const landed = ms('d', { state: 'landed' });
    expect(phaseOf(building)).toBe('building');
    expect(phaseOf(review)).toBe('review');
    expect(phaseOf(fixing)).toBe('fixing');
    expect(phaseOf(landed)).toBe('beta');
    const steps = stepsFromRecord(
      { milestones: [building, review, fixing, landed], ask: null },
      ['a', 'b', 'c', 'd'].map(step),
    );
    expect(steps.map((s) => s.stateLabel)).toEqual([
      'Backend · Building',
      'Frontend · Reviewing the fixes',
      'Backend · Fix round 2',
      'Landed · waiting for Beta',
    ]);
  });

  it('distinguishes a first review from a billing hold on that revision', () => {
    const review = ms('a', { state: 'running', stage: 'frontend', handoffs: { frontendCommit: 'abc1234' } });
    const shown = () => stepsFromRecord({ milestones: [review], ask: null }, [step('a')])[0];
    expect(shown()?.stateLabel).toBe('Frontend · Being reviewed');
    review.handoffs.billingCommit = 'abc1234';
    expect(shown()).toMatchObject({
      state: 'blocked',
      stateLabel: 'Waiting for GitHub billing',
      note: expect.stringContaining('rerun'),
    });
    review.handoffs.frontendCommit = 'abc1235';
    expect(shown()?.stateLabel).toBe('Frontend · Being reviewed');
  });

  it('puts the step at work first in the agent’s summary, past a long brief and many steps', () => {
    const long = 'x'.repeat(400);
    const milestones = [
      ...Array.from({ length: 8 }, (_, i) => ms(`d${i}`, { state: 'in_beta' })),
      ms('now', {
        state: 'running',
        stage: 'frontend',
        handoffs: { activity: 'Writing the rooms page', backendDone: 'abcdef1234' },
      }),
      ms('q1'),
      ms('q2'),
    ];
    const summary = projectSummary(
      {
        title: 'Home',
        state: 'running',
        pausedWhy: null,
        brief: { goal: long, audience: long, constraints: long, success: long },
        milestones,
        ask: null,
        approval: { fingerprint: 'fp', at: '2026-12-06', by: 'p1' },
        fingerprint: 'fp',
        questions: [],
        t3ProjectId: 'p',
        repo: 'o/r',
        decisions: [],
      },
      new Map(milestones.map((m) => [m.stepId, `Title ${m.stepId}`])),
    );
    expect(summary).toContain('Now: step 9. Title now');
    expect(summary).toContain('Writing the rooms page');
    // Finished steps fold into one line.
    expect(summary).toContain('1–8. done');
    expect(summary.indexOf('Now:')).toBeLessThan(summary.indexOf('Goal:'));
  });

  it('lets the step at work go on while a redraft waits, and starts nothing new', () => {
    const project = { approval: { fingerprint: 'old', at: '', by: 'p' }, fingerprint: 'new' };
    expect(workGoesOn(project, ms('a', { state: 'running' }))).toBe(true);
    expect(workGoesOn(project, ms('a', { state: 'landing' }))).toBe(true);
    expect(workGoesOn(project, ms('b'))).toBe(false);
    expect(workGoesOn({ ...project, approval: null }, ms('a', { state: 'running' }))).toBe(false);
  });

  it('keeps the approval for a change inside the approved brief and repositories', () => {
    const review = { title: 'Security', question: 'Is pairing safe?', required: true, councilId: null };
    const approved = {
      approval: { fingerprint: 'fp', at: '', by: 'p' },
      fingerprint: 'fp',
      brief: { goal: 'Pair in two minutes', outOfScope: 'iPhone' },
      repo: 'o/r',
      connectionId: 'con_1',
      t3ProjectId: 't3_1',
      milestones: [ms('a', { state: 'done' }), ms('b', { councils: [review] }), ms('c', { repo: 'o/web' })],
    };
    const [done, , web] = approved.milestones as [ProjectMilestone, ProjectMilestone, ProjectMilestone];
    const change = (more: Partial<typeof approved>) => keepsApproval(approved, { ...approved, ...more });
    // Steps added, reordered or revised, in a repository the roadmap already works in: the approval holds.
    expect(change({ milestones: [...approved.milestones, ms('d', { repo: 'O/Web', needs: ['a'] })] })).toBe(
      true,
    );
    expect(change({ milestones: [done, ms('b', { councils: [review], stages: ['backend'] })] })).toBe(true);
    // The goal, scope, repository or T3 Code project changed, a step in a new repository, or a required council
    // dropped: Go ahead again.
    expect(change({ brief: { ...approved.brief, outOfScope: '' } })).toBe(false);
    expect(change({ repo: 'o/other' })).toBe(false);
    expect(change({ t3ProjectId: 't3_2' })).toBe(false);
    expect(change({ milestones: [...approved.milestones, ms('d', { repo: 'o/new' })] })).toBe(false);
    expect(change({ milestones: [done, ms('b'), web] })).toBe(false);
    // Nothing carries when the roadmap wasn't approved as it stands.
    expect(keepsApproval({ ...approved, fingerprint: 'other' }, approved)).toBe(false);
    expect(keepsApproval({ ...approved, approval: null }, approved)).toBe(false);
  });

  it('keeps a roadmap’s fingerprint unless a step names what is left by hand', () => {
    const titles = new Map([['a', 'A']]);
    const place = { brief: {}, repo: 'o/r' };
    const before = roadmapFingerprint([ms('a')], titles, [], place);
    expect(roadmapFingerprint([ms('a', { parallelWithPrevious: false })], titles, [], place)).toBe(before);
    expect(roadmapFingerprint([ms('a', { parallelWithPrevious: true })], titles, [], place)).not.toBe(before);
    expect(roadmapFingerprint([ms('a', { byHand: null })], titles, [], place)).toBe(before);
    // What a step needs counts only when the roadmap names it, in any order.
    expect(roadmapFingerprint([ms('a', { paths: [] })], titles, [], place)).toBe(before);
    const two = new Map([...titles, ['b', 'B'], ['c', 'C']]);
    const order = (needs: string[]) =>
      roadmapFingerprint([ms('a'), ms('b'), ms('c', { needs })], two, [], place);
    expect(order(['a', 'b'])).toBe(order(['b', 'a', 'a']));
    expect(order(['a'])).not.toBe(order(['a', 'b']));
    expect(roadmapFingerprint([ms('a', { byHand: 'Install it on the panel' })], titles, [], place)).not.toBe(
      before,
    );
  });

  it('wakes the agent once for a step that started again by itself, with what the last round found', () => {
    const at = '2026-12-13T00:00:00.000Z';
    const m = ms('a', {
      state: 'queued',
      handoffs: {
        restarts: 1,
        restartWhy: 'stage_tries',
        restartAt: at,
        fixDetail: 'Both paths need one hold.',
      },
    });
    const project = { state: 'running' as const, milestones: [m], ask: null };
    const [event] = wakeEvents(project, new Date(at));
    expect(event).toEqual({ stepId: 'a', key: `woke:restart:${at}` });
    const line = wakeLine(project, 'a', event?.key ?? '');
    expect(line).toContain('restart 1 of 2');
    expect(line).toContain('project_decide');
    expect(line).toContain('Both paths need one hold.');
    m.handoffs[`woke:restart:${at}`] = 'dsp_1';
    expect(wakeEvents(project, new Date(at)).filter((e) => e.key.startsWith('woke:restart:'))).toEqual([]);
  });

  it('tells the agent what a landed step took and leaves by hand, and what the end leaves', () => {
    const done = ms('a', {
      state: 'landed',
      byHand: 'Plug the stick in',
      fails: { backend: 2 },
      handoffs: { backendLastFix: 'review: a missing test', leadSaid: 'The rooms list works.' },
    });
    const line = wakeLine({ milestones: [done, ms('b')] }, 'a', 'woke:landed');
    expect(line).toContain('2 extra rounds');
    expect(line).toContain('a missing test');
    expect(line).toContain('The rooms list works.');
    expect(line).toContain('Plug the stick in');
    expect(line).toContain('Step 2 starts next');
    const end = wakeLine({ milestones: [{ ...done, state: 'in_beta' }] }, 'a', 'woke:finished');
    expect(end).toContain('finished');
    expect(end).toContain('step 1: Plug the stick in');
  });

  it('briefs the builder with what was decided and how to send pictures', () => {
    const lines = decidedLines({
      questions: [
        {
          id: 'q1',
          question: 'Which colour?',
          recommendation: 'Blue',
          bundle: 'b1',
          answer: 'Green',
          askedAt: '2026-12-05T10:00:00Z',
          answeredAt: '2026-12-05T11:00:00Z',
        },
      ],
      decisions: [
        {
          id: 'd1',
          level: 'small',
          title: 'Use SQLite',
          choice: 'SQLite',
          why: 'small',
          at: '2026-12-05T12:00:00Z',
        },
        {
          id: 'd2',
          level: 'person',
          title: 'Which colour?',
          choice: 'Green',
          why: null,
          at: '2026-12-05T11:00:00Z',
        },
      ],
    });
    expect(lines.join('\n')).toContain('Green');
    expect(lines.join('\n')).toContain('Use SQLite');
    // The person's own decision repeats their answer: shown once.
    expect(lines.filter((l) => l.includes('Which colour?'))).toHaveLength(1);
    expect(pictureLines(null)).toEqual([]);
    const link = { bases: ['http://203.0.113.5:4480'], path: '/project-shots/wbp-1/key' };
    const brief = leadBrief(
      { title: 'Home', brief: {}, milestones: [ms('a')], sensitive: [], repo: 'o/r' },
      ms('a', { byHand: 'Plug the stick in' }),
      'Rooms',
      1,
      link,
    );
    expect(brief).toContain('http://203.0.113.5:4480/project-shots/wbp-1/key');
    expect(brief).toContain('Plug the stick in');
  });

  it('keeps what a builder said it built, without its finish line', () => {
    expect(
      leadSummaryOf('Built the rooms list.\nYou can try it under Rooms.\n[whombat: stage backend abc1234]'),
    ).toBe('Built the rooms list. You can try it under Rooms.');
    expect(leadSummaryOf('')).toBeNull();
  });

  it('says review already passed while waiting on checks', () => {
    const waiting = ms('c', {
      state: 'running',
      stage: 'backend',
      handoffs: { backendCommit: 'abc1234', backendReviewed: 'abc1234' },
    });
    const words = phaseWords(waiting);
    expect(words).toContain('review passed');
    expect(words).toContain('checks');
  });

  it('shows paused projects without an active step on the plan card', () => {
    const running = ms('a', {
      state: 'running',
      stage: 'frontend',
      handoffs: { frontendCommit: 'abc1234', frontendReviewed: 'abc1234' },
    });
    const done = ms('b', { state: 'done' });
    const brake = stepsFromRecord(
      { state: 'paused', pausedWhy: 'missing_check', milestones: [running, done], ask: null },
      ['a', 'b'].map(step),
    );
    expect(brake[0]).toMatchObject({ state: 'blocked', stateLabel: 'Frontend · Paused' });
    expect(brake[1]).toMatchObject({ state: 'done' });
    const brakeNl = stepsFromRecord(
      { state: 'paused', pausedWhy: 'missing_check', milestones: [running], ask: null },
      [step('a')],
      'nl',
    );
    expect(brakeNl[0]).toMatchObject({ state: 'blocked', stateLabel: 'Frontend · Gepauzeerd' });
    const byPerson = stepsFromRecord(
      { state: 'paused', pausedWhy: 'person', milestones: [running], ask: null },
      [step('a')],
    );
    expect(byPerson[0]).toMatchObject({ state: 'queued', stateLabel: 'Frontend · Paused' });
  });

  it('tells the builder to land with its shipping on, never production', () => {
    const msg = landNow('abc1234', 'backend');
    expect(msg).toContain('abc1234');
    expect(msg).toContain('never production');
  });

  it('tells the builder to merge the base branch when a pull request has conflicts', () => {
    const m = ms('a', {
      state: 'running',
      stage: 'frontend',
      handoffs: { fixWhy: 'conflict', fixDetail: 'PR #28 has merge conflicts with main' },
    });
    const msg = tellMessage(m, 'fix:frontend:1');
    expect(msg).toContain('merge conflicts');
    expect(msg).toContain('PR #28 has merge conflicts with main');
    expect(msg).toContain('[whombat: stage frontend done');
    // The builder fixes every finding and the same kind of problem nearby.
    expect(tellMessage({ ...m, handoffs: { fixWhy: 'review', fixDetail: 'x' } }, 'fix:frontend:1')).toContain(
      'related paths',
    );
  });

  it('says the review is starting until one was sent, and that it carries on tomorrow when capped', () => {
    const handed = (handoffs: Record<string, string | number | null>) =>
      ms('a', { state: 'running', stage: 'frontend', handoffs: { frontendCommit: 'abc1234', ...handoffs } });
    const label = (m: ProjectMilestone, locale: string | null = null) =>
      stepsFromRecord({ state: 'running', milestones: [m], ask: null }, [step('a')], locale)[0]?.stateLabel;
    expect(phaseOf(handed({ frontendReviewSent: null }))).toBe('reviewStart');
    expect(label(handed({ frontendReviewSent: null }))).toBe('Frontend · Starting the review');
    expect(label(handed({ frontendReviewSent: null }), 'nl')).toContain('Beoordeling start');
    expect(phaseOf(handed({ frontendReviewSent: 1 }))).toBe('review');
    // A review sent for an earlier round isn’t this round’s.
    expect(phaseOf(handed({ frontendReviewSent: 1, frontendRound: 2 }))).toBe('reviewStart');
    expect(label(handed({ frontendReviewSent: null, launchCappedDay: '2026-12-08' }))).toBe(
      'Frontend · Carries on tomorrow',
    );
  });

  it('shows a step whose half-hour pass is read again as waiting on its checks, not as building', () => {
    const c = 'abc1234';
    const passed = { backendCommit: c, backendReviewed: c, backendChecked: c };
    const again = ms('a', {
      state: 'running',
      stage: 'backend',
      handoffs: { ...passed, backendProvisional: c },
    });
    expect(phaseOf(again)).toBe('checks');
    const [shown] = stepsFromRecord({ state: 'running', milestones: [again], ask: null }, [step('a')]);
    expect(shown?.stateLabel).toBe('Backend · Checks running');
    // A pass that stands is the moment before it moves on.
    expect(phaseOf(ms('b', { state: 'running', stage: 'backend', handoffs: passed }))).toBe('building');
    // Read again before its order to land, a check that started since holds it as its checks, not the gate or landing.
    const gate = ms('c', {
      state: 'gate',
      stage: 'backend',
      handoffs: { ...passed, backendProvisional: c, ready: c, landingChecks: c },
    });
    expect(phaseOf(gate)).toBe('checks');
    const landing = { ...gate, state: 'landing' as const, approvedCommit: c };
    expect(phaseOf(landing)).toBe('checks');
    expect(phaseOf({ ...landing, handoffs: { ...landing.handoffs, landTold: c } })).toBe('landing');
  });

  it('shows a step at work that waits its turn on its repository', () => {
    const waiting = ms('a', {
      state: 'running',
      stage: 'backend',
      handoffs: { waitingForRepo: 'CybexBV/whombat', waitingForProject: 'Home stage two' },
    });
    expect(phaseOf(waiting)).toBe('repo');
    expect(phaseWords(waiting)).toContain('Home stage two');
    const [shown] = stepsFromRecord({ state: 'running', milestones: [waiting], ask: null }, [step('a')]);
    expect(shown).toMatchObject({ state: 'queued', stateLabel: 'Waiting for repo' });
    expect(shown?.note).not.toContain('paused');
  });

  it('names a project holding the repository while paused as paused, for the person and the agent', () => {
    const waiting = ms('a', {
      state: 'running',
      stage: 'backend',
      handoffs: {
        waitingForRepo: 'CybexBV/whombat',
        waitingForProject: 'Home stage two',
        waitingForPaused: true,
      },
    });
    expect(phaseWords(waiting)).toContain('paused');
    const shown = (locale: string | null) =>
      stepsFromRecord({ state: 'running', milestones: [waiting], ask: null }, [step('a')], locale)[0]?.note;
    expect(shown(null)).toContain('Home stage two');
    expect(shown(null)).toContain('paused');
    expect(shown('nl')).toContain('gepauzeerd');
  });

  it('tells the builder what became of each stopped check, saying Whombat ran it again only when it did', () => {
    const said = (c: Partial<LostCheck>) =>
      stoppedDetail([{ name: 'public-ci', conclusion: 'cancelled', why: 'again', ...c }]);
    expect(said({})).toContain('ran it again');
    expect(said({})).toContain('gh run rerun');
    expect(said({ conclusion: 'timed_out' })).toContain('hangs');
    expect(said({ conclusion: 'timed_out', why: 'refused' })).not.toContain('ran it again');
    expect(said({ conclusion: 'startup_failure', why: 'no_run' })).toContain('workflow');
    const elsewhere = said({ name: 'buildkite', why: 'elsewhere' });
    expect(elsewhere).toContain('Actions');
    expect(elsewhere).not.toContain('ran it again');
    expect(elsewhere).not.toContain('gh run rerun');
  });

  it('says a stopped check’s commit goes straight to the checks only when its review passed', () => {
    const told = (handoffs: Record<string, string | null>) =>
      tellMessage(
        ms('a', {
          state: 'running',
          stage: 'backend',
          handoffs: { fixWhy: 'stopped', fixDetail: '“public-ci” was cancelled.', ...handoffs },
        }),
        'fix:backend:1',
      ) ?? '';
    const reviewed = told({ backendReviewed: 'abc1234', backendResumeCommit: 'abc1234' });
    expect(reviewed).toContain('public-ci');
    expect(reviewed).toContain('straight to the checks');
    expect(reviewed).toContain('[whombat: stage backend done');
    expect(told({ backendReviewed: null, backendResumeCommit: 'abc1234' })).not.toContain(
      'straight to the checks',
    );
  });

  it('shows a queued milestone waiting on another project in the same repo on the plan card and summary', () => {
    const waiting = ms('a', {
      handoffs: {
        waitingForRepo: 'CybexBV/whombat',
        waitingForProject: 'Home stage two',
        waitingForSince: '2026-12-08T01:00:00Z',
      },
    });
    const en = stepsFromRecord({ state: 'running', milestones: [waiting], ask: null }, [step('a')]);
    expect(en[0]).toMatchObject({
      state: 'queued',
      stateLabel: 'Waiting for repo',
      note: 'Waiting for “Home stage two” to finish its step in this repository.',
    });
    const nl = stepsFromRecord({ state: 'running', milestones: [waiting], ask: null }, [step('a')], 'nl');
    expect(nl[0]).toMatchObject({
      state: 'queued',
      stateLabel: 'Wacht op repository',
    });
    const paused = stepsFromRecord(
      { state: 'paused', pausedWhy: 'person', milestones: [waiting], ask: null },
      [step('a')],
    );
    expect(paused[0]).toMatchObject({ state: 'queued', stateLabel: 'Queued', note: null });
    const summary = projectSummary(
      {
        title: 'Multi-box',
        state: 'running',
        pausedWhy: null,
        brief: { goal: 'Share boxes' },
        milestones: [waiting],
        ask: null,
        approval: { fingerprint: 'fp', at: '2026-12-08', by: 'p1' },
        fingerprint: 'fp',
        questions: [],
        t3ProjectId: 'p',
        repo: 'CybexBV/whombat',
        decisions: [],
      },
      new Map([['a', 'Extract relay']]),
    );
    expect(summary).toContain('Waiting: step 1. Extract relay');
    expect(summary).toContain('Home stage two');
    expect(summary).toContain('CybexBV/whombat');
  });
});
