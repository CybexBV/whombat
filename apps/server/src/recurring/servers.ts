/** The hosts service owns a server's alert switches and the actual start and end times of backup jobs. */
import {
  type HostAlert,
  hostAlertCheck,
  hostNoticeSubjectId,
  type RecurringProblem,
  thingId,
} from '@whombat/core';
import { HOSTS_API, seg } from '../hosts/client';
import { arr, obj, str, toHostAlert } from '../hosts/map';
import { HEARTBEAT_RULE } from '../hosts/quiet-lines';
import { type HostsService, type HostWatchOff, WHOMBAT_ACTOR } from '../hosts/service';
import type { Services } from '../services';
import { within } from '../things/part-of';
import { hostsServing } from '../things/runs-on';
import { type Backup, backupIntervals } from './evidence';

type Line = Pick<RecurringProblem, 'thingId' | 'check' | 'subject'>;

/** An unavailable watch list can't establish permission to surface a server problem. */
export function serverWatched(
  p: Line,
  offs: readonly Pick<HostWatchOff, 'rule' | 'entity'>[] | undefined,
  held: readonly Pick<HostAlert, 'rule' | 'entity' | 'serverId'>[],
): boolean {
  if (!p.thingId.startsWith('server:')) return true;
  if (!offs) return false;
  const check = p.check ?? hostAlertCheck(HEARTBEAT_RULE).check;
  const matches = (rule: string, entity?: string) => {
    const c = hostAlertCheck(rule);
    return c.check === check && (!entity || (hostNoticeSubjectId(c, entity) ?? '') === p.subject);
  };
  return (
    !offs.some((o) => matches(o.rule, o.entity)) &&
    !held.some((a) => a.serverId && thingId('server', a.serverId) === p.thingId && matches(a.rule, a.entity))
  );
}

/** A read-only task listing requires the operator role. The hub and the agent both enforce Manage. */
async function pastBackups(hosts: HostsService, id: string, platform: string, now: Date) {
  const path = `${HOSTS_API}/servers/${seg(id)}`;
  const actor = { ...WHOMBAT_ACTOR, role: 'operator' as const };
  const detail = await hosts.call<unknown>({ path, actor, timeoutMs: 400 });
  if (obj(obj(obj(detail).server).remote_control).manage !== true) return [];
  const tasks = await hosts.call<unknown>({
    path: `${path}/tasks`,
    query: { platform },
    actor,
    timeoutMs: 800,
  });
  return backupIntervals(thingId('server', id), tasks, now);
}

export async function serverEvidence(
  services: Services,
  burrowId: string,
  things: readonly string[],
  now: Date,
  options: { backups?: boolean; backupThings?: readonly string[] } = {},
) {
  const wanted = new Set(things.filter((t) => t.startsWith('server:')));
  const backupThings = options.backups === false ? [] : (options.backupThings ?? things);
  const targets = new Set(backupThings.filter((t) => t.startsWith('server:')));
  const rules = new Map<string, HostWatchOff[]>();
  const active = new Set<string>();
  const hosts = wanted.size || targets.size ? await hostsServing(services, burrowId) : null;
  const fleet = hosts ? await within(hosts.fleetRaw(), 600, null) : null;
  const held = arr(fleet?.alerts)
    .map(toHostAlert)
    .filter((a) => a.state === 'open' && !a.attention);
  const jobs: Promise<Backup[]>[] = [];
  if (hosts && fleet) {
    const switches: Promise<void>[] = [];
    const platforms = new Map<string, { id: string; platform: string }>();
    for (const item of arr(fleet.servers)) {
      const card = obj(item);
      const id = str(card.id);
      if (!id) continue;
      const server = thingId('server', id);
      if (!wanted.has(server) && !targets.has(server)) continue;
      if (!card.maintenance) active.add(server);
      if (wanted.delete(server)) {
        switches.push(
          within(hosts.watchRaw(id), 600, null).then((offs) => {
            if (offs) rules.set(server, offs);
          }),
        );
      }
      const platform = card.detail_view === 'proxmox' ? 'pve' : card.detail_view;
      if (
        !card.maintenance &&
        targets.has(server) &&
        card.agent_connected === true &&
        (platform === 'pve' || platform === 'incus' || platform === 'libvirt')
      )
        platforms.set(server, { id, platform });
    }
    // The subject and its own host get the first slots. A peer's unrelated jobs are never requested.
    for (const server of targets) {
      const target = platforms.get(server);
      if (target) jobs.push(pastBackups(hosts, target.id, target.platform, now).catch(() => []));
      if (jobs.length >= 4) break;
    }
    await Promise.all(switches);
  }
  const available = (thing: string) => !thing.startsWith('server:') || active.has(thing);
  return {
    backups: (await Promise.all(jobs)).flat(),
    available,
    watched: (p: Line) => available(p.thingId) && serverWatched(p, rules.get(p.thingId), held),
    /** A missing answer or a quiet alert can wait. Only an explicit switch ends a follow-up. */
    disabled(p: RecurringProblem) {
      const offs = rules.get(p.thingId);
      return !!offs && !serverWatched(p, offs, []);
    },
  };
}
