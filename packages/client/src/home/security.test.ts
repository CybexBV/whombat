import type { SecurityFinding, SecurityGroup } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { securityAskSubject, securityGroups, securityText, severityTone } from './security';

const finding = (id: string, group: SecurityGroup): SecurityFinding => ({
  id,
  title: id,
  words: 'What it means',
  severity: 'high',
  severityWords: 'High',
  exploited: false,
  group,
  checking: false,
  targets: [{ thing: 'server:pve-02', name: 'pve-02' }],
  advisories: [],
  more: 0,
  foundAt: '2026-12-23T10:00:00.000Z',
  ask: 'Is it serious?',
});

describe('securityGroups', () => {
  it('keeps the page’s order, leaves empty groups out and folds what asks nothing', () => {
    const groups = securityGroups({
      findings: [finding('d', 'ignored'), finding('a', 'now'), finding('c', 'fine'), finding('b', 'now')],
    });
    expect(groups.map((g) => [g.group, g.folded, g.findings.map((f) => f.id)])).toEqual([
      ['now', false, ['a', 'b']],
      ['fine', true, ['c']],
      ['ignored', true, ['d']],
    ]);
    expect(securityGroups({ findings: [] })).toEqual([]);
  });
});

describe('severityTone', () => {
  it('lets only critical and high stand out', () => {
    expect(['critical', 'high', 'medium', 'low', 'unknown'].map((s) => severityTone(s as never))).toEqual([
      'bad',
      'warn',
      'mut',
      'mut',
      'mut',
    ]);
  });
});

describe('securityAskSubject', () => {
  it('asks about the first place it runs, when that is a server or a connection', () => {
    expect(securityAskSubject(finding('a', 'now'))).toEqual({ kind: 'server', id: 'pve-02', name: 'pve-02' });
    expect(
      securityAskSubject({ targets: [{ thing: 'connection:con_immich', name: 'Immich on nas-01' }] }),
    ).toEqual({ kind: 'connection', id: 'con_immich', name: 'Immich on nas-01' });
    expect(securityAskSubject({ targets: [{ thing: 'service:immich', name: 'Immich' }] })).toBeNull();
    expect(securityAskSubject({ targets: [] })).toBeNull();
  });
});

describe('securityText', () => {
  it('says when the lists were last read, in the person’s language', () => {
    const at = '2026-12-23T10:00:00.000Z';
    const now = Date.parse('2026-12-23T10:12:00.000Z');
    expect(securityText('en').checked(at, now, 'Europe/Amsterdam')).toBe('Checked 12 minutes ago');
    expect(securityText('nl').checked(at, now, 'Europe/Amsterdam')).toBe('Gecontroleerd 12 minuten geleden');
  });
});
