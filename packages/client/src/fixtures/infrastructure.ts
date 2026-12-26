/** i18n-ignore-file: made-up reports in the two apps' demo house. */
import { type InfrastructureNode, type InfrastructureView, infrastructureRisks } from '@whombat/core';
import { zonedParts } from '@whombat/core/text';

const DAY = 86_400_000;
const timeZone = 'Europe/Amsterdam';

export function infrastructureFixture(
  now: Date,
  startedAt: Date,
  memoryThread = 'msg_chat-pve-memory',
): InfrastructureView {
  const at = now.toISOString();
  const ago = (days: number, minutes = 0) =>
    new Date(startedAt.getTime() - days * DAY - minutes * 60_000).toISOString();
  const node = (
    id: string,
    kind: InfrastructureNode['kind'],
    name: string,
    details: Partial<InfrastructureNode> = {},
  ): InfrastructureNode => ({ id, kind, name, status: 'up', observedAt: at, activities: [], ...details });
  const media = 'server:blackbox';
  const host = 'server:pve-02';
  const library = 'storage:blackbox/media';
  const backups = 'storage:blackbox/backups';
  const gateway = 'connection:con_unifi';
  const plex = 'connection:con_plex';
  const jellyfin = 'connection:con_jellyfin';
  const player = 'server:blackbox/guest/docker%3Aplex';
  const recorder = 'server:pve-02/guest/pve%3A141';
  const vm = 'server:pve-02/guest/pve%3A120';
  const view: InfrastructureView = {
    at,
    timeZone,
    changeWindow: { start: '02:00', end: '04:00' },
    partial: true,
    gaps: [
      { nodeId: backups, area: 'storage', reason: 'stale', lastAt: ago(0, 40) },
      { nodeId: vm, area: 'activity', reason: 'timeout' },
    ],
    nodes: [
      node(media, 'server', 'blackbox', { thingId: media, serverId: 'blackbox' }),
      node(host, 'server', 'pve-02', {
        thingId: host,
        serverId: 'pve-02',
        activities: [{ kind: 'backup', count: 1, at }],
      }),
      node(vm, 'vm', 'k3s-master', { serverId: 'pve-02', guestId: 'pve:120' }),
      node(player, 'container', 'plex', { serverId: 'blackbox', guestId: 'docker:plex' }),
      node(recorder, 'container', 'AgentDVR', {
        serverId: 'pve-02',
        guestId: 'pve:141',
        activities: [{ kind: 'recording', count: 4, at }],
      }),
      node(library, 'storage', 'Media', { serverId: 'blackbox' }),
      node(backups, 'storage', 'Backups', {
        serverId: 'blackbox',
        status: 'unknown',
        observedAt: ago(0, 40),
      }),
      node(gateway, 'network', 'UniFi', { thingId: gateway, catalogId: 'unifi_network' }),
      node(plex, 'service', 'Plex', {
        thingId: plex,
        catalogId: 'plex',
        activities: [{ kind: 'streaming', count: 2, at }],
      }),
      node(jellyfin, 'service', 'Jellyfin', { thingId: jellyfin, catalogId: 'jellyfin' }),
    ],
    edges: [
      { from: media, to: gateway, kind: 'uses_network', evidence: 'network' },
      { from: host, to: gateway, kind: 'uses_network', evidence: 'network' },
      { from: vm, to: host, kind: 'runs_on', evidence: 'host' },
      { from: recorder, to: host, kind: 'runs_on', evidence: 'host' },
      { from: player, to: media, kind: 'runs_on', evidence: 'host' },
      { from: plex, to: player, kind: 'runs_on', evidence: 'connection' },
      { from: jellyfin, to: vm, kind: 'runs_on', evidence: 'connection' },
      { from: vm, to: library, kind: 'stores_on', evidence: 'mount' },
      { from: player, to: library, kind: 'stores_on', evidence: 'mount' },
      { from: recorder, to: library, kind: 'stores_on', evidence: 'mount' },
      { from: library, to: media, kind: 'runs_on', evidence: 'host' },
      { from: backups, to: media, kind: 'runs_on', evidence: 'host' },
      { from: host, to: backups, kind: 'backs_up_to', evidence: 'backup' },
    ],
    problems: [
      {
        thingId: host,
        name: 'pve-02',
        check: 'host.memory.high',
        subject: '',
        nature: 'problem',
        words: 'Memory use stayed above 90%.',
        count: 4,
        firstAt: ago(23),
        lastAt: ago(2),
        occurrences: [ago(2), ago(9), ago(16), ago(23)],
        hour: zonedParts(ago(2), timeZone).hour,
        active: false,
        changes: [{ words: 'A guest backup started.', count: 3, lastAt: ago(2, 8) }],
        fixes: [{ words: 'Staggered the guest backups.', at: ago(1) }],
        followUp: { state: 'watching', startedAt: ago(1), until: ago(-6), checkedAt: at },
        threadRootId: memoryThread,
      },
      {
        thingId: plex,
        name: 'Plex',
        check: null,
        subject: '',
        nature: 'down',
        words: 'Plex stopped responding.',
        count: 3,
        firstAt: ago(18),
        lastAt: ago(0, 40),
        occurrences: [ago(0, 40), ago(6, 90), ago(18)],
        active: false,
        changes: [{ words: 'The media library was scanned.', count: 2, lastAt: ago(0, 48) }],
        shared: [
          {
            nodeId: library,
            name: 'Media',
            kind: 'storage',
            episodes: 2,
            lastAt: ago(0, 40),
            peers: [{ thingId: jellyfin, name: 'Jellyfin', count: 2 }],
            changes: [],
            incidents: 0,
          },
        ],
        fixes: [{ words: 'Restarted Plex.', at: ago(6, 85) }],
      },
    ],
  };
  return { ...view, risks: infrastructureRisks(view) };
}
