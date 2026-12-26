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

/** An unavailable watch list can't establish permission to surface a server problem. */
export function serverWatched(
  p: Pick<RecurringProblem, 'thingId' | 'check' | 'subject'>,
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
  options: { backups?: boolean } = {},
) {
  const wanted = new Set(things.filter((t) => t.startsWith('server:')));
  const rules = new Map<string, HostWatchOff[]>();
  const maintenance = new Set<string>();
  const hosts = wanted.size ? await hostsServing(services, burrowId) : null;
  const fleet = hosts ? await within(hosts.fleetRaw(), 600, null) : null;
  const held = arr(fleet?.alerts)
    .map(toHostAlert)
    .filter((a) => a.state === 'open' && !a.attention);
  const jobs: Promise<Backup[]>[] = [];
  if (hosts && fleet) {
    const switches: Promise<void>[] = [];
    for (const item of arr(fleet.servers)) {
      const card = obj(item);
      const id = str(card.id);
      if (!id) continue;
      const server = thingId('server', id);
      if (!wanted.delete(server)) continue;
      if (card.maintenance) maintenance.add(server);
      switches.push(
        within(hosts.watchRaw(id), 600, null).then((offs) => {
          if (offs) rules.set(server, offs);
        }),
      );
      const platform = card.detail_view === 'proxmox' ? 'pve' : card.detail_view;
      if (
        !card.maintenance &&
        options.backups !== false &&
        jobs.length < 4 &&
        card.agent_connected === true &&
        (platform === 'pve' || platform === 'incus' || platform === 'libvirt')
      )
        jobs.push(pastBackups(hosts, id, platform, now).catch(() => []));
    }
    await Promise.all(switches);
  }
  return {
    backups: (await Promise.all(jobs)).flat(),
    watched: (p: RecurringProblem) =>
      !maintenance.has(p.thingId) && serverWatched(p, rules.get(p.thingId), held),
    /** A missing answer or a quiet alert can wait. Only an explicit switch ends a follow-up. */
    disabled(p: RecurringProblem) {
      const offs = rules.get(p.thingId);
      return !!offs && !serverWatched(p, offs, []);
    },
  };
}
