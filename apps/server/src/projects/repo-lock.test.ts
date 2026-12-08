import { describe, expect, it } from 'vitest';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { newMilestone } from './record';
import { clearRepoWait, repoBlocker, repoKey } from './repo-lock';

type SlimProject = Pick<
  ProjectRow,
  'id' | 'title' | 'state' | 'repo' | 'approval' | 'fingerprint' | 'milestones'
>;

const ms = (stepId: string, more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId, stages: ['backend'], doneCheck: 'works', ...more });

const proj = (
  id: string,
  title: string,
  milestones: ProjectMilestone[],
  more: Partial<SlimProject> = {},
): SlimProject => ({
  id,
  title,
  state: 'running',
  repo: 'CybexBV/whombat',
  fingerprint: 'fp',
  approval: { fingerprint: 'fp', at: '2026-12-08T00:00:00Z', by: 'usr_1' },
  milestones,
  ...more,
});

describe('per-repository coordination across projects', () => {
  it('blocks a queued milestone when another running project has active work on the same repo (case-insensitive)', () => {
    const a = proj('prj_a', 'Project A', [ms('s1', { state: 'running', stage: 'backend' })], {
      repo: 'cybexbv/Whombat',
    });
    const m = ms('s2');
    const b = proj('prj_b', 'Project B', [m]);
    expect(repoBlocker(b, m, [a])).toEqual({
      kind: 'active',
      projectId: 'prj_a',
      title: 'Project A',
      repo: 'CybexBV/whombat',
    });
  });

  it('allows milestones on different repositories to run in parallel', () => {
    const a = proj('prj_a', 'Project A', [ms('s1', { state: 'running', stage: 'backend' })], {
      repo: 'CybexBV/whombat',
    });
    const m = ms('s2', { repo: 'CybexBV/whombat-home' });
    const b = proj('prj_b', 'Project B', [m], { repo: 'CybexBV/whombat' });
    expect(repoBlocker(b, m, [a])).toBeNull();
  });

  it('ignores paused projects and already-landed milestones', () => {
    const paused = proj('prj_p', 'Paused', [ms('s1', { state: 'running', stage: 'backend' })], {
      state: 'paused',
    });
    const landed = proj('prj_l', 'Landed', [ms('s1', { state: 'landed' })]);
    const m = ms('s2');
    const b = proj('prj_b', 'Project B', [m]);
    expect(repoBlocker(b, m, [paused, landed])).toBeNull();
  });

  it('yields to an earlier waiting project on the same repo (FIFO fairness)', () => {
    const waiting = ms('b1', { handoffs: { waitingForSince: '2026-12-08T01:00:00Z' } });
    const projB = proj('prj_b', 'Project B', [waiting]);
    const freshNext = ms('a2');
    const projA = proj('prj_a', 'Project A', [ms('a1', { state: 'landed' }), freshNext]);
    // Project A just finished a1 and has no waitingForSince on a2: it yields to Project B.
    expect(repoBlocker(projA, freshNext, [projB])).toEqual({
      kind: 'queued',
      projectId: 'prj_b',
      title: 'Project B',
      repo: 'CybexBV/whombat',
    });
    // Project B beats Project A once A is also queued with a later timestamp.
    const laterNext = ms('a2', { handoffs: { waitingForSince: '2026-12-08T02:00:00Z' } });
    const projALater = proj('prj_a', 'Project A', [ms('a1', { state: 'landed' }), laterNext]);
    expect(repoBlocker(projB, waiting, [projALater])).toBeNull();
    expect(repoBlocker(projALater, laterNext, [projB])).toEqual({
      kind: 'queued',
      projectId: 'prj_b',
      title: 'Project B',
      repo: 'CybexBV/whombat',
    });
  });

  it('breaks equal waiting timestamps deterministically by project id and ignores unapproved waiters', () => {
    const sameTime = '2026-12-08T01:00:00Z';
    const ma = ms('a1', { handoffs: { waitingForSince: sameTime } });
    const mb = ms('b1', { handoffs: { waitingForSince: sameTime } });
    const projA = proj('prj_a', 'Project A', [ma]);
    const projB = proj('prj_b', 'Project B', [mb]);
    expect(repoBlocker(projA, ma, [projB])).toBeNull();
    expect(repoBlocker(projB, mb, [projA])?.projectId).toBe('prj_a');

    const unapproved = proj(
      'prj_0',
      'Redrafted',
      [ms('z1', { handoffs: { waitingForSince: '2026-12-08T00:30:00Z' } })],
      {
        fingerprint: 'fp-new',
      },
    );
    expect(repoBlocker(projA, ma, [unapproved])).toBeNull();
  });

  it('normalizes repo keys and clears wait fields cleanly', () => {
    expect(repoKey('  CybexBV/Whombat ')).toBe('cybexbv/whombat');
    expect(repoKey(null)).toBeNull();
    expect(
      clearRepoWait({ waitingForRepo: 'o/r', waitingForProject: 'A', waitingForSince: 't', other: 1 }),
    ).toEqual({ waitingForRepo: null, waitingForProject: null, waitingForSince: null, other: 1 });
  });
});
