import type { InfrastructureNode, InfrastructureView } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { infrastructureText } from '../home/infrastructure';
import { powerImpact } from './powerImpact';

const at = '2026-03-17T22:30:00Z';
const host = { serverId: 'nas' };
const player = { ...host, guestId: 'docker:player' };
const photos = { ...host, guestId: 'vm:12' };
const node = (
  id: string,
  name: string,
  kind: InfrastructureNode['kind'],
  activities: InfrastructureNode['activities'] = [],
): InfrastructureNode => ({ id, name, kind, status: 'up', activities });
const view: InfrastructureView = {
  nodes: [
    node('server:nas', 'Storage', 'server'),
    node('server:nas/guest/docker%3Aplayer', 'Player', 'container'),
    node('server:nas/guest/vm%3A12', 'Photos', 'vm', [{ kind: 'recording', count: 3, at }]),
    node('connection:films', 'Films', 'service', [{ kind: 'streaming', count: 2, at }]),
    node('server:office', 'Office', 'server', [
      { kind: 'backup', count: 1, at },
      { kind: 'task', count: 8, at },
    ]),
  ],
  edges: [
    { from: 'server:nas/guest/docker%3Aplayer', to: 'server:nas', kind: 'runs_on', evidence: 'host' },
    { from: 'server:nas/guest/vm%3A12', to: 'server:nas', kind: 'runs_on', evidence: 'host' },
    {
      from: 'connection:films',
      to: 'server:nas/guest/docker%3Aplayer',
      kind: 'runs_on',
      evidence: 'connection',
    },
    { from: 'connection:films', to: 'server:nas/guest/vm%3A12', kind: 'depends_on', evidence: 'settings' },
    { from: 'server:office', to: 'server:nas', kind: 'backs_up_to', evidence: 'backup' },
  ],
  at,
  partial: false,
  problems: [],
  changeWindow: { start: '23:15', end: '01:45' },
  timeZone: 'Europe/Amsterdam',
};

describe('power confirmation', () => {
  it('includes indirect users and only backup activity from a machine that backs up here', () => {
    const impact = powerImpact(view, [host]);
    expect(impact.advice).toBe(infrastructureText().advice.backup);
    const [active, affected, window] = impact.details;
    expect(active?.text).toContain('Films (2 streams)');
    expect(active?.text).toContain('Office (1 backup)');
    expect(active?.text).not.toContain('tasks');
    expect(affected?.text).toContain('Photos');
    expect(affected?.text).not.toContain('Office');
    expect(window?.label).toBe('23:15–01:45 · Europe/Amsterdam');
  });
  it('limits a guest question to its own scope and counts shared services once for a group', () => {
    const one = powerImpact(view, [player]);
    expect(one.advice).toBe(infrastructureText().advice.streaming);
    expect(one.details[0]?.text).toBe('Films (2 streams)');
    const group = powerImpact(view, [player, photos], 'nl-NL');
    expect(group.advice).toBe(infrastructureText('nl-NL').advice.recording);
    const [active, affected] = group.details;
    expect(active?.text).toContain('3 camera’s');
    expect(active?.text).not.toContain('Office');
    expect(affected?.text).toBe('Films');
    expect(active?.label).toBe('In gebruik');
    expect(group.details.at(-1)?.text).toContain('23:30');
  });
  it('chooses a running backup and names it before truncating a long list', () => {
    const more = Array.from({ length: 5 }, (_, i) =>
      node(`connection:stream${i}`, `Stream ${i}`, 'service', [{ kind: 'streaming', count: 1, at }]),
    );
    const busy: InfrastructureView = {
      ...view,
      nodes: [...view.nodes, ...more],
      edges: [
        ...view.edges,
        ...more.map(({ id }) => ({ from: id, to: 'server:nas', kind: 'runs_on', evidence: 'host' }) as const),
      ],
    };
    const { advice, details } = powerImpact(busy, [host]);
    expect(advice).toBe(infrastructureText().advice.backup);
    expect(details[0]?.text).toMatch(/^Office \(1 backup\).*…$/);
  });
  it('surfaces an active backup even when the destination has no running guests', () => {
    const backupOnly = { ...view, edges: view.edges.filter((edge) => edge.kind === 'backs_up_to') };
    const { details: lines } = powerImpact(backupOnly, [host]);
    expect(lines[0]?.text).toContain('Office (1 backup)');
    expect(lines).not.toContainEqual({ text: infrastructureText().noAffected });
  });
  it('keeps stale data on another guest out of the question but explains a missing service reading', () => {
    const stale = { nodeId: 'server:nas/guest/vm%3A12', area: 'guest', reason: 'stale' } as const;
    const map = { ...view, partial: true, gaps: [stale] };
    expect(powerImpact(map, [player])).toEqual(powerImpact(view, [player]));
    const denied = { nodeId: 'connection:films', area: 'connection', reason: 'permission' } as const;
    const {
      advice,
      notice,
      details: lines,
    } = powerImpact({ ...map, gaps: [stale, denied] }, [player], 'nl-NL');
    const t = infrastructureText('nl-NL');
    expect(advice).toBe(t.advice.streaming);
    expect(notice).toBe(t.partial);
    expect(lines).toContainEqual({ label: 'Films', text: `${t.gapReason(denied)} ${t.gapAction(denied)}` });
    expect(lines.map((line) => line.text).join(' ')).not.toContain('Photos');
  });
  it('warns about a missing machine even alongside known targets on an otherwise complete map', () => {
    const t = infrastructureText();
    const unknown = { ...host, guestId: 'unknown' };
    const missing = powerImpact(view, [unknown]);
    expect(missing.notice).toBe(t.missing);
    expect(missing.details.map((l) => l.text)).toEqual([
      t.gapAction({ area: 'inventory', reason: 'incomplete' }),
      t.windowHint,
      t.observed(at, view.timeZone),
    ]);
    const mixed = powerImpact(view, [player, unknown]);
    expect(mixed.advice).toBe(t.advice.streaming);
    expect(mixed.details[0]?.text).toContain('Films');
    expect(mixed.notice).toBe(t.missing);
  });
  it('never reports a quiet machine on an old partial map or with an unscoped gap', () => {
    const t = infrastructureText();
    const isolated = { ...view, partial: true, edges: [] };
    const legacy = { area: 'inventory', reason: 'incomplete' } as const;
    const timeout = { area: 'network', reason: 'timeout' } as const;
    const timedOut = { ...isolated, gaps: [timeout] };
    for (const [map, gap] of [
      [isolated, legacy],
      [timedOut, timeout],
    ] as const) {
      const impact = powerImpact(map, [host]);
      expect(impact.notice).toBe(t.partial);
      const lines = impact.details.map((l) => l.text);
      expect(lines).toContain(`${t.gapReason(gap)} ${t.gapAction(gap)}`);
      expect(lines).not.toContain(t.noActivity);
      expect(lines).not.toContain(t.noAffected);
    }
    expect(powerImpact(isolated, [photos]).details[0]?.text).toContain('3 cameras');
  });
  it('uses the box clock and ages each observation independently, even on the same machine', () => {
    const t = infrastructureText();
    const earlier = '2026-03-17T22:29:01Z';
    const later = '2026-03-17T22:30:03Z';
    const map = {
      ...view,
      nodes: [
        node('server:nas', 'Storage', 'server', [
          { kind: 'transfer', count: 1, at: later },
          { kind: 'backup', count: 1, at: earlier },
        ]),
      ],
    };
    const reading = powerImpact(map, [host]);
    expect(reading.advice).toBe(t.advice.backup);
    expect(reading.details.at(-1)?.text).toBe(t.observed(earlier, view.timeZone));
    expect(reading.validForMs).toBe(1000);
    const next = powerImpact(map, [host], null, 1001);
    expect(next.advice).toBe(t.advice.transfer);
    expect(next.notice).toBe(t.partial);
    expect(next.details[0]?.text).toContain('Storage (1 transfer)');
    expect(next.details[0]?.text).not.toContain('backup');
    expect(next.details[1]?.label).toBe('Storage');
    expect(next.details[1]?.text).toContain(t.observed(earlier, view.timeZone));
    expect(powerImpact(map, [host], null, 60_001)).toEqual({ notice: t.stale, details: [] });
  });
  it('does not imply safety for an unknown machine or when the only activity is out of date', () => {
    const t = infrastructureText();
    const idle = node('server:nas', 'Storage', 'server');
    const map = { ...view, edges: [], nodes: [idle] };
    expect(powerImpact(map, [host]).notice).toBe(t.noActivity);
    const old = '2026-03-17T22:28:59Z';
    const stale = node(idle.id, idle.name, idle.kind, [{ kind: 'backup', count: 1, at: old }]);
    const future = node(idle.id, idle.name, idle.kind, [
      { kind: 'backup', count: 1, at: '2026-03-17T22:31:00Z' },
    ]);
    for (const n of [stale, future, { ...idle, status: 'unknown' as const }]) {
      const impact = powerImpact({ ...map, nodes: [n] }, [host]);
      expect(impact.advice).toBeUndefined();
      expect(impact.notice).toBe(t.partial);
      expect(impact.details).not.toContainEqual({ text: t.noAffected });
      expect(impact.details.map((l) => l.label)).not.toContain(t.inUse);
    }
  });
});
