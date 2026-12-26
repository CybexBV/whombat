import type { InfrastructureGraph, InfrastructureNode } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { equipmentId } from './graph-model';
import { impactTarget, impactWords, stepImpactTarget } from './impact';

const at = '2026-09-10T18:35:12.000Z';
const now = new Date(at);
const settings = { window: { start: '23:30', end: '01:00' }, timeZone: 'Europe/Amsterdam' };
const node = (id: string, name: string, extra: Partial<InfrastructureNode> = {}): InfrastructureNode => ({
  id,
  name,
  kind: 'service',
  status: 'up',
  activities: [],
  ...extra,
});

function graph(): InfrastructureGraph {
  return {
    at,
    partial: false,
    nodes: [
      node('nas', 'Archive', { kind: 'server', serverId: 'nas' }),
      node('media', 'Media', { kind: 'container', serverId: 'nas', guestId: 'docker:media' }),
      node('plex', 'Plex', { activities: [{ kind: 'streaming', count: 3, at }] }),
      node('camera', 'Protect', { activities: [{ kind: 'recording', count: 2, at }] }),
      node('client', 'Laptop', {
        kind: 'server',
        serverId: 'laptop',
        activities: [
          { kind: 'backup', count: 1, at },
          { kind: 'streaming', count: 12, at },
        ],
      }),
      node('other', 'Unrelated', {
        kind: 'vm',
        serverId: 'laptop',
        guestId: 'docker:media',
        activities: [{ kind: 'task', count: 9, at }],
      }),
    ],
    edges: [
      { from: 'media', to: 'nas', kind: 'runs_on', evidence: 'host' },
      { from: 'plex', to: 'media', kind: 'runs_on', evidence: 'host' },
      { from: 'camera', to: 'nas', kind: 'stores_on', evidence: 'mount' },
      { from: 'client', to: 'nas', kind: 'backs_up_to', evidence: 'backup' },
      { from: 'other', to: 'client', kind: 'runs_on', evidence: 'host' },
    ],
  };
}

describe('the extra facts on a maintenance approval', () => {
  it('finds direct and indirect users, including active backups but not their clients', () => {
    const g = graph();
    const lines = impactWords(g, { server: 'ARCHIVE' }, settings, now);
    expect(lines[0]).toContain('backup was running');
    expect(lines[0]).toContain('I’d wait');
    expect(lines[1]).toContain('Laptop (1 backup)');
    expect(lines[2]).toContain('Media');
    expect(lines[2]).toContain('Plex');
    expect(lines[2]).toContain('Protect');
    expect(lines[2]).not.toContain('Laptop');
    const words = lines.join(' ');
    for (const fact of ['3 streams', '2 cameras', '1 backup', '20:35', '23:30–01:00', 'Europe/Amsterdam'])
      expect(words).toContain(fact);
    expect(words).not.toMatch(/Unrelated|12 streams|9 tasks|03:00/);
    const nl = impactWords(g, { server: 'nas' }, settings, now, 'nl-NL');
    expect(nl[0]).toContain('een back-up');
    expect(nl[0]).toContain('Ik zou wachten');
    expect(nl[1]).toContain('camera’s');
    expect(nl[1]).toContain('1 back-up');
    expect(nl.at(-1)).toContain('rustige uren');
  });

  it('limits a guest action to that server and guest, even when an id or name is reused', () => {
    const g = graph();
    const lines = impactWords(g, { server: 'nas', guests: ['MEDIA'] }, settings, now);
    expect(lines[0]).toContain('streaming');
    expect(lines.join(' ')).toContain('3 streams');
    expect(lines.join(' ')).not.toMatch(/Laptop|Protect|Unrelated/);
    g.nodes.push(node('otherMedia', 'Media', { kind: 'vm', serverId: 'nas', guestId: 'pve:200' }));
    expect(impactWords(g, { server: 'nas', guests: ['media'] }, settings, now)).toEqual(
      impactWords(null, { server: 'nas' }, settings, now),
    );
    expect(impactWords(g, { server: 'nas', guests: ['docker:media'] }, settings, now)).toEqual(lines);
  });

  it('bases the advice and reading time on the same last minute of activity', () => {
    const g = graph();
    const source = g.nodes.find((n) => n.id === 'client');
    if (!source) throw new Error('missing backup source');
    source.activities = [
      { kind: 'backup', count: 1, at: new Date(now.getTime() - 60_001).toISOString() },
      { kind: 'backup', count: 1, at: new Date(now.getTime() + 1).toISOString() },
      { kind: 'transfer', count: 1, at: new Date(now.getTime() - 60_000).toISOString() },
    ];
    const lines = impactWords(g, { server: 'nas' }, settings, now);
    expect(lines[0]).toContain('transfer');
    expect(lines[1]).toContain('20:34');
    expect(lines[1]).toContain('Laptop (1 transfer)');
    expect(lines.at(-2)).toContain('Refresh');
    expect(lines.join(' ')).not.toContain('backup');

    const expired = impactWords(g, { server: 'nas' }, settings, new Date(now.getTime() + 60_002));
    expect(expired.join(' ')).not.toMatch(/I’d wait|recording|streaming|transfer|backup/);
    expect(expired.at(-2)).toContain('Refresh');
    expect(expired.at(-1)).toContain('23:30–01:00');
  });

  it('only warns about missing readings on the affected branch, even on a partial map', () => {
    const g = graph();
    const target = { server: 'nas', guests: ['docker:media'] };
    const complete = impactWords(g, target, settings, now);
    g.partial = true;
    g.gaps = [{ nodeId: 'camera', area: 'activity', reason: 'stale' }];
    expect(impactWords(g, target, settings, now)).toEqual(complete);
    g.gaps.push({ nodeId: 'plex', area: 'activity', reason: 'permission' });
    const en = impactWords(g, target, settings, now).at(-2);
    expect(en).toContain('Plex');
    expect(en).toContain('activity');
    expect(en).toContain('read permissions');
    expect(en).not.toMatch(/Protect|2 missing/);
    expect(impactWords(g, target, settings, now, 'nl-NL').at(-2)).toContain('leesrechten');
  });

  it('distinguishes a missing backup reading from other gaps on the source', () => {
    const g = graph();
    const target = { server: 'nas' };
    const complete = impactWords(g, target, settings, now);
    g.partial = true;
    g.gaps = [{ nodeId: 'client', area: 'host', reason: 'stale' }];
    expect(impactWords(g, target, settings, now)).toEqual(complete);
    g.gaps.push({ nodeId: 'client', area: 'backup', reason: 'timeout' });
    const warning = impactWords(g, target, settings, now).at(-2);
    expect(warning).toContain('Laptop');
    expect(warning).toContain('Backups');
    expect(warning).toContain('Try again');
  });

  it('still explains a global failure for a missing target without exposing its id', () => {
    const g = graph();
    g.partial = true;
    g.gaps = [
      { nodeId: 'camera', area: 'activity', reason: 'stale' },
      { area: 'inventory', reason: 'timeout' },
    ];
    const words = impactWords(g, { server: 'unknown-server-id', pinned: true }, settings, now).join(' ');
    expect(words).toContain('couldn’t check');
    expect(words).toContain('Try again');
    expect(words).not.toMatch(/unknown-server-id|Protect|streams/);
  });

  it('shows only fresh activity, marks a partial view and keeps the configured window when the map cannot answer', () => {
    const g = graph();
    const stale = new Date(now.getTime() - 180_000).toISOString();
    const plex = g.nodes.find((n) => n.id === 'plex');
    if (!plex) throw new Error('missing Plex');
    plex.activities = [{ kind: 'streaming', count: 6, at: stale }];
    const words = impactWords(g, { server: 'nas' }, settings, now).join(' ');
    expect(words).toContain('couldn’t');
    expect(words).toContain('Refresh');
    expect(words).toContain('2 cameras');
    expect(words).not.toContain('6 streams');
    expect(impactWords({ ...g, partial: true }, { node: 'camera' }, settings, now).join(' ')).toContain(
      'couldn’t',
    );
    expect(impactWords(null, { server: 'nas' }, settings, now).join(' ')).toContain('23:30–01:00');
  });

  it('resolves every bound app once and says when one is missing', () => {
    const g = graph();
    g.partial = true;
    g.gaps = [{ nodeId: 'other', area: 'guest', reason: 'stale' }];
    g.nodes.push(node('more', 'Worker', { kind: 'container', serverId: 'nas', guestId: 'docker:worker' }));
    g.edges.push({ from: 'plex', to: 'more', kind: 'depends_on', evidence: 'settings' });
    g.edges.push({ from: 'camera', to: 'more', kind: 'depends_on', evidence: 'settings' });
    const target = impactTarget('whombat_servers', 'con_a', 'app_update', {
      server: 'renamed',
      apps: ['docker:worker', 'docker:media', 'docker:missing'],
      expect: [{ server: 'nas' }],
    });
    if (!target) throw new Error('missing target');
    const words = impactWords(g, target, settings, now).join(' ');
    expect(words.match(/3 streams/g)).toHaveLength(1);
    expect(words).toContain('2 cameras');
    expect(words).toContain('couldn’t');
    expect(words).not.toMatch(/backup|missing|Unrelated|recent reading/);
  });

  it('bounds the words on large maps', () => {
    const g = graph();
    g.partial = true;
    g.gaps = [{ area: 'inventory', reason: 'limit' }];
    for (let i = 0; i < 100; i++) {
      const id = `worker${i}`;
      g.gaps.push({ nodeId: id, area: 'guest', reason: 'unsupported' });
      g.nodes.push(
        node(id, `Worker ${i}${'a'.repeat(150)}`, { activities: [{ kind: 'transfer', count: 32, at }] }),
      );
      g.edges.push({ from: id, to: 'nas', kind: 'runs_on', evidence: 'host' });
    }
    const lines = impactWords(g, { server: 'nas' }, settings, now);
    expect(lines[1]).toContain('Laptop (1 backup)');
    expect(lines.join(' ')).toContain('more');
    expect(lines.at(-2)).toContain('101 missing');
    expect(lines.at(-2)).toContain('Worker');
    expect(lines.every((s) => s.length <= 280)).toBe(true);
  });
});

describe('what a maintenance request actually affects', () => {
  it.each([
    ['server_power', 'reboot'],
    ['server_power', 'shutdown'],
    ['guest_power', 'reboot'],
    ['guest_power', 'pause'],
    ['guest_power', 'stop'],
    ['guest_power', 'shutdown'],
    ['container_update', 'update'],
    ['server_update', 'install'],
    ['unraid_array', 'stop'],
  ])('recognises %s %s', (tool, action) => {
    const guest = tool === 'guest_power' || tool === 'container_update';
    expect(impactTarget('whombat_servers', 'con_a', tool, { server: 'nas', guest: 'media', action })).toEqual(
      guest ? { server: 'nas', guests: ['media'] } : { server: 'nas' },
    );
  });

  it('uses the pinned targets in direct automation steps', () => {
    const base = {
      id: 'step',
      name: 'Restart',
      kind: 'run_action' as const,
      action: 'restart' as const,
      otherwise: 'fail' as const,
    };
    expect(stepImpactTarget({ ...base, thing: 'server:nas', target: 'pve:101' })).toEqual({
      server: 'nas',
      guests: ['pve:101'],
      pinned: true,
    });
    expect(stepImpactTarget({ ...base, thing: 'connection:con_home' })).toEqual({
      node: 'connection:con_home',
    });
    expect(stepImpactTarget({ ...base, thing: 'server:nas', target: 'pve:101', action: 'start' })).toBeNull();
  });

  it('recognises real NAS and service calls and targets a restarted switch, not its controller', () => {
    const nas = { node: 'connection:con_a' };
    expect(impactTarget('truenas', 'con_a', 'call', { method: 'system.shutdown' })).toEqual(nas);
    expect(impactTarget('synology', 'con_a', 'request', { query: { method: 'reboot' } })).toEqual(nas);
    expect(impactTarget('plex', 'con_a', 'request', { method: 'PUT', path: '/updater/apply' })).toEqual(nas);
    expect(
      impactTarget('unifi_network', 'con_a', 'request', {
        method: 'POST',
        path: '/v1/sites/home/devices/switch1/actions',
        body: { action: 'RESTART' },
      }),
    ).toEqual({ node: equipmentId('con_a', 'switch1') });
  });

  it('ignores checks, starting a machine, free text and unrelated calls', () => {
    for (const tool of ['server_update', 'container_update', 'server_command', 'guest_power']) {
      expect(
        impactTarget('whombat_servers', 'con_a', tool, {
          server: 'nas',
          action: tool === 'guest_power' ? 'start' : 'check',
          reason: 'restart',
          command: 'shutdown',
        }),
      ).toBeNull();
    }
    expect(impactTarget('custom', 'con_a', 'server_power', { server: 'nas', action: 'shutdown' })).toBeNull();
    expect(impactTarget('frigate', 'con_a', 'request', { method: 'GET', path: '/api/restart' })).toBeNull();
  });
});
