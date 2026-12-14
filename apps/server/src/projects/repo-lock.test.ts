import { describe, expect, it } from 'vitest';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { forgetLandingWait, landingBeside, newMilestone, pathsWiden } from './record';
import {
  clearRepoWait,
  landingHolder,
  PAUSE_HOLDS_MS,
  PAUSED_LANDING_HOLDS_MS,
  repoBlocker,
  repoHolder,
  repoKey,
  repoWait,
} from './repo-lock';

type SlimProject = Pick<
  ProjectRow,
  'id' | 'title' | 'state' | 'repo' | 'approval' | 'fingerprint' | 'milestones' | 'pausedAt' | 'updatedAt'
>;

const NOW = new Date('2026-12-08T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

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
  pausedAt: null,
  updatedAt: ago(60_000),
  ...more,
});

const blocker = (o: SlimProject, m: ProjectMilestone, others: SlimProject[]) =>
  repoBlocker(o, m, others, NOW);
const holder = (o: SlimProject, m: ProjectMilestone, others: SlimProject[]) => repoHolder(o, m, others, NOW);

describe('per-repository coordination across projects', () => {
  it('blocks a queued milestone when another running project has active work on the same repo (case-insensitive)', () => {
    const a = proj('prj_a', 'Project A', [ms('s1', { state: 'running', stage: 'backend' })], {
      repo: 'cybexbv/Whombat',
    });
    const m = ms('s2');
    const b = proj('prj_b', 'Project B', [m]);
    expect(blocker(b, m, [a])).toEqual({
      kind: 'active',
      projectId: 'prj_a',
      title: 'Project A',
      repo: 'CybexBV/whombat',
      paused: false,
    });
  });

  it('allows milestones on different repositories to run in parallel', () => {
    const a = proj('prj_a', 'Project A', [ms('s1', { state: 'running', stage: 'backend' })], {
      repo: 'CybexBV/whombat',
    });
    const m = ms('s2', { repo: 'CybexBV/whombat-home' });
    const b = proj('prj_b', 'Project B', [m], { repo: 'CybexBV/whombat' });
    expect(blocker(b, m, [a])).toBeNull();
  });

  it('counts a paused project’s step at work as holding the repository, not a landed or ended one', () => {
    const paused = proj('prj_p', 'Paused', [ms('s1', { state: 'running', stage: 'backend' })], {
      state: 'paused',
    });
    const landed = proj('prj_l', 'Landed', [ms('s1', { state: 'landed' })]);
    const ended = proj('prj_e', 'Ended', [ms('s1', { state: 'running', stage: 'backend' })], {
      state: 'withdrawn',
    });
    const m = ms('s2');
    const b = proj('prj_b', 'Project B', [m]);
    expect(blocker(b, m, [landed, ended])).toBeNull();
    expect(blocker(b, m, [paused, landed])).toMatchObject({ kind: 'active', projectId: 'prj_p' });
  });

  it('makes a step that went on again wait for the step holding its repository, never for another waiting one', () => {
    const atWork = (stepId: string, handoffs = {}) =>
      ms(stepId, { state: 'running', stage: 'backend', handoffs });
    const mine = atWork('b1');
    const b = proj('prj_b', 'Project B', [mine]);
    const holding = proj('prj_a', 'Project A', [atWork('a1')], { state: 'paused' });
    expect(holder(b, mine, [holding])).toMatchObject({ projectId: 'prj_a' });
    // Two that went on again at once: neither holds it for the other, so they never wait for each other.
    const alsoWaiting = proj('prj_c', 'Project C', [atWork('c1', { waitingForProject: 'Project B' })]);
    expect(holder(b, mine, [alsoWaiting])).toBeNull();
    // A new start still waits behind it.
    const next = ms('d1');
    expect(blocker(proj('prj_d', 'Project D', [next]), next, [alsoWaiting])?.projectId).toBe('prj_c');
  });

  it('yields to an earlier waiting project on the same repo (FIFO fairness)', () => {
    const waiting = ms('b1', { handoffs: { waitingForSince: '2026-12-08T01:00:00Z' } });
    const projB = proj('prj_b', 'Project B', [waiting]);
    const freshNext = ms('a2');
    const projA = proj('prj_a', 'Project A', [ms('a1', { state: 'landed' }), freshNext]);
    // Project A just finished a1 and has no waitingForSince on a2: it yields to Project B.
    expect(blocker(projA, freshNext, [projB])).toEqual({
      kind: 'queued',
      projectId: 'prj_b',
      title: 'Project B',
      repo: 'CybexBV/whombat',
      paused: false,
    });
    // Project B beats Project A once A is also queued with a later timestamp.
    const laterNext = ms('a2', { handoffs: { waitingForSince: '2026-12-08T02:00:00Z' } });
    const projALater = proj('prj_a', 'Project A', [ms('a1', { state: 'landed' }), laterNext]);
    expect(blocker(projB, waiting, [projALater])).toBeNull();
    expect(blocker(projALater, laterNext, [projB])).toEqual({
      kind: 'queued',
      projectId: 'prj_b',
      title: 'Project B',
      repo: 'CybexBV/whombat',
      paused: false,
    });
  });

  it('breaks equal waiting timestamps deterministically by project id and ignores unapproved waiters', () => {
    const sameTime = '2026-12-08T01:00:00Z';
    const ma = ms('a1', { handoffs: { waitingForSince: sameTime } });
    const mb = ms('b1', { handoffs: { waitingForSince: sameTime } });
    const projA = proj('prj_a', 'Project A', [ma]);
    const projB = proj('prj_b', 'Project B', [mb]);
    expect(blocker(projA, ma, [projB])).toBeNull();
    expect(blocker(projB, mb, [projA])?.projectId).toBe('prj_a');

    const unapproved = proj(
      'prj_0',
      'Redrafted',
      [ms('z1', { handoffs: { waitingForSince: '2026-12-08T00:30:00Z' } })],
      {
        fingerprint: 'fp-new',
      },
    );
    expect(blocker(projA, ma, [unapproved])).toBeNull();
  });

  it('normalizes repo keys and clears wait fields cleanly', () => {
    expect(repoKey('  CybexBV/Whombat ')).toBe('cybexbv/whombat');
    expect(repoKey(null)).toBeNull();
    expect(
      clearRepoWait({ waitingForRepo: 'o/r', waitingForProject: 'A', waitingForSince: 't', other: 1 }),
    ).toEqual({
      waitingForRepo: null,
      waitingForProject: null,
      waitingForSince: null,
      waitingForPaused: null,
      other: 1,
    });
  });

  it('frees the repository of a paused project whose step only waited for its turn', () => {
    const onlyWaited = ms('p1', {
      state: 'running',
      stage: 'backend',
      handoffs: { waitingForProject: 'Other' },
    });
    const paused = proj('prj_p', 'Paused', [onlyWaited], { state: 'paused', pausedAt: ago(60_000) });
    const next = ms('b1');
    expect(blocker(proj('prj_b', 'Project B', [next]), next, [paused])).toBeNull();
    const mine = ms('b1', { state: 'running', stage: 'backend' });
    expect(holder(proj('prj_b', 'Project B', [mine]), mine, [paused])).toBeNull();
  });

  it('lets a paused project hold its repository for a day of pause, then others may start there', () => {
    const atWork = () => [ms('p1', { state: 'running', stage: 'backend' })];
    const next = ms('b1');
    const b = proj('prj_b', 'Project B', [next]);
    const pausedFor = (span: number) =>
      proj('prj_p', 'Paused', atWork(), { state: 'paused', pausedAt: ago(span) });
    expect(blocker(b, next, [pausedFor(PAUSE_HOLDS_MS - 60_000)])).toMatchObject({
      projectId: 'prj_p',
      paused: true,
    });
    expect(blocker(b, next, [pausedFor(PAUSE_HOLDS_MS + 60_000)])).toBeNull();
    // Paused before the time was kept: counted from its last change.
    const old = proj('prj_p', 'Paused', atWork(), {
      state: 'paused',
      updatedAt: ago(PAUSE_HOLDS_MS + 60_000),
    });
    expect(blocker(b, next, [old])).toBeNull();
    const mine = ms('b1', { state: 'running', stage: 'backend' });
    expect(holder(proj('prj_b', 'Project B', [mine]), mine, [pausedFor(PAUSE_HOLDS_MS + 60_000)])).toBeNull();
  });

  it('keeps that the project it waits for is paused, and since when it waits', () => {
    const held = { kind: 'active', projectId: 'prj_p', title: 'Paused', repo: 'o/r', paused: true } as const;
    expect(repoWait(ms('b1'), held, '2026-12-08T12:00:00Z')).toEqual({
      waitingForRepo: 'o/r',
      waitingForProject: 'Paused',
      waitingForSince: '2026-12-08T12:00:00Z',
      waitingForPaused: true,
    });
    const since = ms('b1', { handoffs: { waitingForSince: '2026-12-08T09:00:00Z' } });
    expect(repoWait(since, { ...held, paused: false }, '2026-12-08T12:00:00Z')).toMatchObject({
      waitingForSince: '2026-12-08T09:00:00Z',
      waitingForPaused: null,
    });
  });

  it('lets steps of two projects work in one repository when both name folders that don’t overlap', () => {
    const atWork = (paths?: string[]) => ms('a1', { state: 'running', stage: 'backend', paths });
    const web = proj('prj_a', 'Web', [atWork(['apps/web/'])]);
    const server = ms('b1', { paths: ['apps/server'] });
    expect(blocker(proj('prj_b', 'Server', [server]), server, [web])).toBeNull();
    // Inside the other's folder, or naming none, it waits; and a step that names none holds the whole repository.
    const inside = ms('b1', { paths: ['./Apps/Web/src'] });
    expect(blocker(proj('prj_b', 'Inside', [inside]), inside, [web])).toMatchObject({ projectId: 'prj_a' });
    const whole = ms('b1');
    expect(blocker(proj('prj_b', 'Whole', [whole]), whole, [web])).toMatchObject({ projectId: 'prj_a' });
    expect(
      blocker(proj('prj_b', 'Server', [server]), server, [proj('prj_a', 'All', [atWork()])]),
    ).toMatchObject({ projectId: 'prj_a' });
    // A step that went on again waits only for one whose folders overlap its own.
    const mine = ms('b1', { state: 'running', stage: 'backend', paths: ['apps/server'] });
    expect(holder(proj('prj_b', 'Server', [mine]), mine, [web])).toBeNull();
    const mineWide = ms('b1', { state: 'running', stage: 'backend', paths: ['apps'] });
    expect(holder(proj('prj_b', 'Apps', [mineWide]), mineWide, [web])).toMatchObject({ projectId: 'prj_a' });
  });

  it('lets a paused project hold only its paused step’s folders, and keeps FIFO only where folders overlap', () => {
    const paused = proj(
      'prj_p',
      'Paused',
      [ms('p1', { state: 'running', stage: 'backend', paths: ['web'] })],
      {
        state: 'paused',
        pausedAt: ago(60_000),
      },
    );
    const apart = ms('b1', { paths: ['server'] });
    expect(blocker(proj('prj_b', 'B', [apart]), apart, [paused])).toBeNull();
    const over = ms('b1', { paths: ['web/a'] });
    expect(blocker(proj('prj_b', 'B', [over]), over, [paused])).toMatchObject({
      projectId: 'prj_p',
      paused: true,
    });
    // An earlier waiter in other folders doesn't hold this one back; one in the same folders does.
    const waiting = (paths: string[]) =>
      proj('prj_w', 'Waiting', [ms('w1', { paths, handoffs: { waitingForSince: '2026-12-08T01:00:00Z' } })]);
    expect(blocker(proj('prj_b', 'B', [apart]), apart, [waiting(['web'])])).toBeNull();
    expect(blocker(proj('prj_b', 'B', [apart]), apart, [waiting(['server/x'])])).toMatchObject({
      kind: 'queued',
      projectId: 'prj_w',
    });
  });

  it('lets one step land at a time in a repository, whatever project it is of', () => {
    const gate = ms('b1', { state: 'gate', paths: ['server'] });
    const b = proj('prj_b', 'B', [gate]);
    const landing = proj('prj_a', 'A', [ms('a1', { state: 'landing', paths: ['web'] })]);
    expect(landingHolder(b, gate, [landing], NOW)).toMatchObject({ projectId: 'prj_a', title: 'A' });
    const elsewhere = proj('prj_a', 'A', [ms('a1', { state: 'landing', repo: 'CybexBV/other' })]);
    expect(landingHolder(b, gate, [elsewhere], NOW)).toBeNull();
    const working = proj('prj_a', 'A', [ms('a1', { state: 'running', stage: 'backend', paths: ['web'] })]);
    expect(landingHolder(b, gate, [working], NOW)).toBeNull();
    const longPaused = proj('prj_a', 'A', [ms('a1', { state: 'landing' })], {
      state: 'paused',
      pausedAt: ago(PAUSE_HOLDS_MS + 60_000),
    });
    expect(landingHolder(b, gate, [longPaused], NOW)).toBeNull();
    // A landing that stopped holds the others only as long as a landing may run.
    const stopped = (pausedFor: number) =>
      proj('prj_a', 'A', [ms('a1', { state: 'landing' })], { state: 'paused', pausedAt: ago(pausedFor) });
    expect(landingHolder(b, gate, [stopped(60_000)], NOW)).toMatchObject({ projectId: 'prj_a' });
    expect(landingHolder(b, gate, [stopped(PAUSED_LANDING_HOLDS_MS + 60_000)], NOW)).toBeNull();
  });

  it('never makes a landing wait for another project’s step that waits at its gate for it', () => {
    // A paused for a day while landing; B took the folders meanwhile and reached its gate. A goes on again.
    const landing = ms('a1', { state: 'landing', paths: ['server'] });
    const a = proj('prj_a', 'A', [landing]);
    const bGate = ms('b1', { state: 'gate', paths: ['server'] });
    const bWorking = ms('b1', { state: 'running', stage: 'backend', paths: ['server'] });
    expect(holder(a, landing, [proj('prj_b', 'B', [bGate])])).toBeNull();
    expect(holder(a, landing, [proj('prj_b', 'B', [bWorking])])).toBeNull();
    expect(
      holder(a, ms('a1', { state: 'gate', paths: ['server'] }), [proj('prj_b', 'B', [bWorking])]),
    ).toBeNull();
    // B's gate waits for A's landing, never the other way round.
    expect(landingHolder(proj('prj_b', 'B', [bGate]), bGate, [a], NOW)).toMatchObject({ projectId: 'prj_a' });
    // A landing step still marked as waiting its turn (saved before this rule) holds nobody's landing.
    const waiting = ms('a1', { state: 'landing', handoffs: { waitingForProject: 'B' } });
    expect(
      landingHolder(proj('prj_b', 'B', [bGate]), bGate, [proj('prj_a', 'A', [waiting])], NOW),
    ).toBeNull();
  });
  it('holds back an order to land while another project’s step lands, and never two such orders for each other', () => {
    // A was let through its gate and paused before its order to land; B landed meanwhile. A goes on again.
    const aWaits = ms('a1', { state: 'landing', approvedCommit: 'aaaaaaa', handoffs: { landTold: null } });
    const a = proj('prj_a', 'A', [aWaits]);
    const bLands = ms('b1', {
      state: 'landing',
      approvedCommit: 'bbbbbbb',
      handoffs: { landTold: 'bbbbbbb' },
    });
    expect(landingHolder(a, aWaits, [proj('prj_b', 'B', [bLands])], NOW)).toMatchObject({
      projectId: 'prj_b',
    });
    // Both wait for their order: the one a pass saw waiting first lets the other go.
    const bWaits = ms('b1', { state: 'landing', approvedCommit: 'bbbbbbb' });
    const aHeld = ms('a1', {
      state: 'landing',
      approvedCommit: 'aaaaaaa',
      handoffs: { landingHeldBy: 'B' },
    });
    expect(landingHolder(a, aWaits, [proj('prj_b', 'B', [bWaits])], NOW)).toMatchObject({
      projectId: 'prj_b',
    });
    expect(
      landingHolder(proj('prj_b', 'B', [bWaits]), bWaits, [proj('prj_a', 'A', [aHeld])], NOW),
    ).toBeNull();
    // A step at its gate waits for that held landing too: it passed its gate first.
    const cGate = ms('c1', { state: 'gate' });
    expect(
      landingHolder(proj('prj_c', 'C', [cGate]), cGate, [proj('prj_a', 'A', [aHeld])], NOW),
    ).toMatchObject({
      projectId: 'prj_a',
    });
    // Waiting for it is no stall, and the name goes once the order to land went out.
    expect(landingBeside(a, aHeld)).toBe(true);
    const told = { ...aHeld, handoffs: { ...aHeld.handoffs, landTold: 'aaaaaaa' } };
    expect(landingBeside(a, told)).toBe(false);
    expect(forgetLandingWait(told).handoffs.landingHeldBy).toBeNull();
  });

  it('forgets whose landing a step waited for once it leaves the gate or starts over', () => {
    const held = { landingHeldBy: 'B' };
    expect(forgetLandingWait(ms('a1', { state: 'gate', handoffs: held })).handoffs.landingHeldBy).toBe('B');
    for (const state of ['running', 'queued', 'failed', 'stopped', 'landed'] as const)
      expect(forgetLandingWait(ms('a1', { state, handoffs: held })).handoffs.landingHeldBy).toBeNull();
  });

  it('knows when a step’s new folders cover files its old ones didn’t', () => {
    expect(pathsWiden(['apps/web'], ['apps/web/src'])).toBe(false);
    expect(pathsWiden(['apps/web'], ['apps/web', 'apps/server'])).toBe(true);
    expect(pathsWiden(['apps/web'], ['apps'])).toBe(true);
    expect(pathsWiden(['apps/web'], [])).toBe(true);
    expect(pathsWiden([], ['apps/web'])).toBe(false);
    expect(pathsWiden(undefined, undefined)).toBe(false);
  });
});
