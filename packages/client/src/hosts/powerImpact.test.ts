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
    const [active, affected, window] = powerImpact(view, [host]);
    expect(active?.text).toContain('Films (2 streams)');
    expect(active?.text).toContain('Office (1 backup)');
    expect(active?.text).not.toContain('tasks');
    expect(affected?.text).toContain('Photos');
    expect(affected?.text).not.toContain('Office');
    expect(window?.label).toBe('23:15–01:45 · Europe/Amsterdam');
  });
  it('limits a guest question to its own scope and counts shared services once for a group', () => {
    const [one] = powerImpact(view, [player]);
    expect(one?.text).toBe('Films (2 streams)');
    const [active, affected] = powerImpact(view, [player, photos], 'nl-NL');
    expect(active?.text).toContain('3 camera’s');
    expect(active?.text).not.toContain('Office');
    expect(affected?.text).toBe('Films');
    expect(active?.label).toBe('In gebruik');
    expect(powerImpact(view, [player], 'nl-NL').at(-1)?.text).toContain('23:30');
  });
  it('surfaces an active backup even when the destination has no running guests', () => {
    const backupOnly = { ...view, edges: view.edges.filter((edge) => edge.kind === 'backs_up_to') };
    const lines = powerImpact(backupOnly, [host]);
    expect(lines[0]?.text).toContain('Office (1 backup)');
    expect(lines).not.toContainEqual({ text: infrastructureText().noAffected });
  });
  it('does not imply a missing machine or a partial read is quiet', () => {
    const t = infrastructureText();
    expect(powerImpact(view, [{ ...host, guestId: 'unknown' }]).map((l) => l.text)).toEqual([
      t.partial,
      t.windowHint,
      t.observed(at, view.timeZone),
    ]);
    const partial = powerImpact({ ...view, partial: true }, [player]);
    expect(partial[0]?.text).toContain('Films');
    expect(partial).toContainEqual({ text: t.partial });
  });
});
