import { describe, expect, it } from 'vitest';
import type { SecurityFindingRow, SecurityTargetRow } from '../db/schema/index';
import {
  coverOf,
  goesAlong,
  ignoreHolds,
  passChange,
  planPlace,
  planSteps,
  toJudge,
  verdictHolds,
} from './findings';
import type { Match } from './match';

const target = (name: string, over: Partial<SecurityTargetRow> = {}): SecurityTargetRow => ({
  thing: `server:${name}`,
  name,
  how: 'package',
  installed: '3.4.2',
  fixed: '3.4.3',
  packages: ['spiceterm'],
  canUpdate: true,
  ...over,
});

const row = (over: Partial<SecurityFindingRow> = {}): SecurityFindingRow =>
  ({
    id: 'sfd_1',
    key: 'proxmox:spiceterm',
    name: 'spiceterm',
    severity: 'critical',
    exploited: false,
    fixed: '3.4.3',
    advisories: [{ id: 'CVE-2026-1', score: 9.4, exploited: false }],
    targets: [target('pve-01')],
    state: 'open',
    verdict: null,
    urgent: false,
    judged: null,
    ignoredAt: null,
    ignored: null,
    foundAt: new Date('2026-12-22T16:00:00Z'),
    ...over,
  }) as SecurityFindingRow;

const match = (over: Partial<Match> = {}): Match => ({
  key: 'proxmox:spiceterm',
  name: 'spiceterm',
  severity: 'critical',
  exploited: false,
  fixed: '3.4.3',
  advisories: [{ id: 'CVE-2026-1', score: 9.4, exploited: false }],
  targets: [target('pve-01')],
  ...over,
});

const NONE = new Set<string>();

describe('a pass against what is kept', () => {
  it('adds what is new, leaves what is the same, ends what went', () => {
    expect(passChange([], [match()], NONE).add).toHaveLength(1);
    expect(passChange([row()], [match()], NONE)).toEqual({ add: [], update: [], gone: [] });
    expect(passChange([row()], [], NONE).gone).toEqual(['sfd_1']);
  });

  it('keeps a place that couldn’t be read, once', () => {
    const both = row({ targets: [target('pve-01'), target('pve-02')] });
    expect(passChange([both], [], new Set(['server:pve-02'])).update).toMatchObject([
      { facts: { targets: [{ name: 'pve-02' }] } },
    ]);
    expect(passChange([row()], [match()], new Set(['server:pve-01'])).update).toEqual([]);
  });

  it('asks again only for a new place or a new serious problem', () => {
    const judged = row({ state: 'judged', verdict: 'not_affected', judged: coverOf(row()) });
    const minor = { id: 'CVE-2026-2', score: 5, exploited: false };
    const serious = { id: 'CVE-2026-3', score: 8.1, exploited: false };
    const reopened = (m: Match) => passChange([judged], [m], NONE).update.map((u) => u.reopen);
    expect(reopened(match({ advisories: [...match().advisories, minor] }))).toEqual([false]);
    expect(reopened(match({ advisories: [...match().advisories, serious] }))).toEqual([true]);
    expect(reopened(match({ targets: [target('pve-01'), target('pve-02')] }))).toEqual([true]);
  });

  it('an Ignore outlasts a new place, not a new serious problem', () => {
    const cover = coverOf(row());
    expect(ignoreHolds(cover, match({ targets: [target('pve-09')] }))).toBe(true);
    expect(verdictHolds(cover, match({ targets: [target('pve-09')] }))).toBe(false);
    expect(
      ignoreHolds(cover, match({ advisories: [{ id: 'CVE-2026-9', score: null, exploited: true }] })),
    ).toBe(false);
  });

  it.each([
    [7.5, false, 7.5, true],
    [null, false, 8, false],
  ] as const)(
    'rechecks the same id when its risk rises (%s, %s → %s, %s)',
    (score, used, next, exploited) => {
      const id = 'CVE-2026-1234';
      const other = { id: 'CVE-2026-5678', score: 9.5, exploited: true };
      const before = match({ exploited: true, advisories: [other, { id, score, exploited: used }] });
      const after = match({ exploited: true, advisories: [other, { id, score: next, exploited }] });
      const cover = coverOf(before);
      const judged = row({
        ...before,
        state: 'judged',
        judged: cover,
        ignored: cover,
        ignoredAt: new Date(),
      });
      expect(passChange([judged], [after], NONE).update).toMatchObject([{ reopen: true, unignore: true }]);
      expect(passChange([row({ ...before, state: 'checking' })], [after], NONE).update[0]?.reopen).toBe(true);
      const again = coverOf(after);
      expect(
        passChange([{ ...judged, ...after, judged: again, ignored: again }], [after], NONE).update,
      ).toEqual([]);
    },
  );
});

it('judges what attackers use first, then the worst, and leaves out the rest', () => {
  const rows = [
    row({ id: 'high', severity: 'high' }),
    row({ id: 'critical' }),
    row({ id: 'used', severity: 'medium', exploited: true }),
    row({ id: 'medium', severity: 'medium' }),
    row({ id: 'ignored', ignoredAt: new Date() }),
    row({ id: 'judged', state: 'judged' }),
  ];
  expect(toJudge(rows, 8).map((r) => r.id)).toEqual(['used', 'critical', 'high']);
});

describe('the update plan', () => {
  it('takes servers with the same updates together, and each container on its own', () => {
    const vnc = {
      name: 'vncterm',
      targets: [target('pve-01', { packages: ['vncterm'] }), target('pve-02', { packages: ['vncterm'] })],
    };
    const spice = { name: 'spiceterm', targets: [target('pve-01'), target('pve-02')] };
    const grafana = {
      name: 'Grafana',
      targets: [
        target('nas-01', {
          how: 'container',
          name: 'grafana on nas-01',
          container: 'docker:grafana',
          fixed: '12.4.14',
        }),
      ],
    };
    const steps = planSteps([spice, vnc, grafana], 'en');
    expect(steps).toHaveLength(2);
    for (const word of ['spiceterm', 'vncterm', 'pve-01', 'pve-02']) expect(steps[0]?.text).toContain(word);
    expect(steps[0]?.step).toContain('server_update');
    expect(steps[1]?.step).toContain('app_update');
    expect(steps[1]?.step).toContain('docker:grafana');
  });

  it('has no step for what Whombat can’t update, and fits its card however much there is', () => {
    expect(
      planSteps([{ name: 'Plex', targets: [target('x', { how: 'service', canUpdate: false })] }], 'en'),
    ).toEqual([]);
    const many = Array.from({ length: 30 }, (_, i) => ({
      name: `a-package-with-a-long-name-${i}`,
      targets: [target('pve-01'), target(`server-with-a-long-name-${i}`)],
    }));
    const steps = planSteps(many, 'nl');
    expect(steps.length).toBeLessThanOrEqual(6);
    for (const s of steps) {
      expect(s.text.length).toBeLessThanOrEqual(120);
      expect(s.step.length).toBeLessThanOrEqual(300);
    }
  });

  it('takes other holes on the same server along, and leaves other places alone', () => {
    const urgent = [{ targets: [target('pve-01')] }];
    const other = {
      targets: [
        target('pve-01', { packages: ['vncterm'] }),
        target('pve-02'),
        target('pve-01', { how: 'container' }),
      ],
    };
    expect(goesAlong(urgent, [other, { targets: [target('nas-01')] }])).toMatchObject([
      { targets: [{ thing: 'server:pve-01', packages: ['vncterm'] }] },
    ]);
  });

  it('names the one place, or says there are several', () => {
    expect(planPlace([{ targets: [target('pve-01')] }], 'en')).toBe('pve-01');
    expect(planPlace([{ targets: [target('pve-01'), target('pve-02')] }], 'en')).not.toContain('pve');
  });
});

it('reconsiders an uncertain verdict once when the impact becomes known', () => {
  const first = row({ state: 'judged', verdict: 'unsure', judged: coverOf(row()) });
  const next = match({ advisories: first.advisories.map((a) => ({ ...a, detail: true })) });
  expect(passChange([first], [next], NONE).update[0]?.reopen).toBe(true);
  expect(passChange([{ ...first, ...next }], [next], NONE).update).toEqual([]);
});

it('offers a single image update for two libraries and never uses their fixes as a tag', () => {
  const c = target('test', {
    how: 'container',
    container: 'docker:dash',
    packages: ['libssl3'],
    fixed: '3.5.4-r1',
  });
  const steps = planSteps(
    [
      { name: 'openssl', targets: [c] },
      { name: 'curl', targets: [{ ...c, packages: ['curl'], fixed: '8.1-1' }] },
    ],
    'en',
  );
  expect(steps).toHaveLength(1);
  expect(steps[0]?.step).toContain('app_update');
  expect(steps[0]?.step).not.toMatch(/3\.5\.4|8\.1|server_update/);
  const old = row({ targets: [c] });
  expect(passChange([old], [], new Set(['server:test|docker:dash|libraries'])).gone).toEqual([]);
  expect(passChange([old], [], new Set(['server:test|docker:dash|tag'])).gone).toEqual([old.id]);
});
