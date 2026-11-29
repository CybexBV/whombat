/**
 * A server's System (ported from Rackoon's `SystemTab`, `Health` SystemCard and ProxmoxActivity, `Virtualization` and
 * `Proxmox` ClusterSection): updates, restarts and failed services; Proxmox's failed tasks of the last 48 hours and
 * replication; a look inside asked from the agent now (processes, ports, services, updates); its network (on the
 * Network tab instead where the server has one, less-is-more.md AP-1765); how much of it guests were given; its
 * cluster, each added node a link; its agent: whether Whombat asks before its risky actions there (Whombat
 * server-asks.md SA-08; AP-1717), then the switches that decide what Whombat may do there folded behind one line
 * (open by themselves when the server itself blocks one, which shows the one command that allows it, PX-04; AP-1767)
 * with Remove at their end; and how its agent keeps up to date (agent-updates-app.md AP-2981).
 */
import {
  AGENT_UPDATE_POLL_MS,
  type AgentUpdatesView,
  agentSwitchesLine,
  agentUpdateNeed,
  agentUpdatesView,
  agentUpdating,
  allowCommand,
  DASH,
  detailGuests,
  formatAgo,
  formatAgoIso,
  formatBytesBinary,
  formatNetRate,
  formatNum,
  formatPct,
  formatPct1,
  hostsThisWhombat,
  hostTone,
  incusWarnings,
  isIncusServer,
  isRebootHint,
  isUpdatesHint,
  memoryAssignedLevel,
  overcommitLevel,
  pveActivity,
  serverHasNetworkTab,
  serverHref,
  serverNoticeOptions,
  serverWatch,
  taskWord,
  updateCommand,
} from '@whombat/client/hosts';
import {
  useHostAgentSettings,
  useHostInspect,
  useHostServerSettings,
  useHostsChange,
  useHostsStatus,
  useRefreshHosts,
} from '@whombat/client/hosts/react';
import { thingId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  HOST_ASKS_FIRST,
  HOST_ASKS_FIRST_DEFAULT,
  type HostAsksFirst,
  type HostInspectResult,
  type HostRemoteToggles,
  type HostServerDetail,
  hostAsksFirstWords,
} from '@whombat/core/domain';
import { ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useNavigateHref } from '../../../app/routing/navigation';
import { PLACE_HREFS } from '../../../app/shell/assistantSidebarModel';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { Toggle } from '../../../components/Toggle';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n, type WebMessageKey } from '../../../i18n/provider';
import { useAgentUpdateWords, useLocaleWords } from '../../../i18n/words';
import { TechnicalDetails } from '../dashboard/Verdict';
import wc from '../HostFleet.module.css';
import { IncusSystem } from '../incus/IncusSystem';
import { LibvirtActivity } from '../libvirt/LibvirtSystem';
import { AppLink, Card, ConfirmDialog, Empty, ErrorLine, StateCell, useChangeRunner } from '../parts';
import { useServerEndQuiet } from '../quiet/KeepQuiet';
import { useServerQuiet } from '../quiet/useQuiet';
import { WatchSettings } from '../quiet/WatchSettings';
import styles from '../Things.module.css';
import { ServerNetwork } from './ServerNetwork';
import {
  InstallUpdatesButton,
  RestartRow,
  type ServerUpdates,
  UpdatesDialogs,
  UpdatesRow,
  useServerUpdates,
} from './ServerUpdates';
import type { TabProps } from './tabProps';
import { WatchNotices } from './WatchNotices';

type Look = 'processes' | 'ports' | 'services' | 'updates';

export function SystemTab({ burrow, serverId, detail, timeZone }: TabProps) {
  const { t } = useWebI18n();
  const sys = detail.health?.system ?? null;
  const now = Date.parse(detail.asOf);
  // Incus's own warnings are listed in their card below: the hint that says so isn't repeated above (AP-1752).
  const warningsCard = isIncusServer(detail) && incusWarnings(detail).length > 0;
  // Its lines with the ⋯ menu, quiet ones greyed (quiet-notices.md AP-4828). Waiting updates and a needed restart are
  // the Health card's own lines (with Install and Restart), so they aren't said twice, once as “available” beside
  // “Installing…”.
  const sq = useServerQuiet(burrow, serverId);
  // A line held because the server is kept quiet ends with it: End now, as under the page's head.
  const end = useServerEndQuiet(burrow, serverId, detail.server.name ?? serverId);
  const hints = serverWatch(
    [],
    detail.hints.filter(
      (h) =>
        h.section === 'system' &&
        !isUpdatesHint(h) &&
        !isRebootHint(h) &&
        !(warningsCard && h.kind === 'incus.warning'),
    ),
    serverId,
    serverNoticeOptions(detail, detailGuests(detail), {
      quiet: sq.mayQuiet,
      ...(timeZone ? { timeZone } : {}),
    }),
  );
  // Installing updates, checking for them, restarting after them (SWU-10; AP-2860).
  const updates = useServerUpdates(burrow, serverId, detail);
  return (
    <>
      <WatchNotices burrow={burrow} rows={hints} quiet={sq.actions} onEnd={end.onEnd} ending={end.ending} />
      <Card title={liveT('srv.health')}>
        {sys ? (
          <div className={styles.rows}>
            <UpdatesRow u={updates} />
            <RestartRow u={updates} />
            <Line
              title={t('things.backgroundServices')}
              text={
                sys.failedCount
                  ? liveTranslator().tp('srv.servicesStopped', sys.failedCount, {
                      names: sys.failedUnits.map((u) => u.replace(/\.service$/, '')).join(', '),
                    })
                  : liveT('srv.allRunning')
              }
              tone={sys.failedCount ? 'bad' : 'ok'}
            />
          </div>
        ) : (
          <Empty>{t('things.noWordYet')}</Empty>
        )}
      </Card>
      {/* What Whombat watches on it (quiet-notices.md QN-15; AP-4827): a server's settings are here. */}
      <WatchSettings burrow={burrow} thing={thingId('server', serverId)} />
      <AgentCard burrow={burrow} serverId={serverId} detail={detail} />
      {/* The internals only someone who runs the server reads: one fold (Whombat server-pages.md). */}
      <TechnicalDetails
        extra={
          <>
            {sys ? (
              <Card title={t('things.clockAndLoad')}>
                <div className={styles.rows}>
                  <Line
                    title={liveT('srv.clock')}
                    text={
                      sys.timeSynced === false
                        ? liveT('srv.notInSync')
                        : liveT('srv.inSyncValue', {
                            value:
                              sys.timeOffsetMs != null
                                ? liveT('srv.msOff', {
                                    n: formatNum(Math.abs(sys.timeOffsetMs), currentLocale()),
                                  })
                                : '',
                          })
                    }
                    end={sys.timeSource ?? undefined}
                    tone={sys.timeSynced === false ? 'warn' : 'ok'}
                  />
                  <Line
                    title={liveT('srv.load2')}
                    text={`${formatNum(sys.processes, currentLocale())} processes${sys.pressure ? liveT('srv.waitingOnCPUCpuMemoryMemory', { cpu: formatPct1(sys.pressure.cpu), memory: formatPct1(sys.pressure.memory), disks: formatPct1(sys.pressure.io) }) : ''}`}
                    end={sys.oomKills ? liveT('srv.oomStops', { n: sys.oomKills }) : undefined}
                    tone={sys.oomKills ? 'warn' : 'ok'}
                  />
                </div>
              </Card>
            ) : null}
            {detail.server.platform === 'proxmox' ? <ProxmoxActivity detail={detail} now={now} /> : null}
            {isIncusServer(detail) ? (
              <IncusSystem burrow={burrow} serverId={serverId} detail={detail} />
            ) : null}
            {detail.libvirt &&
            (detail.server.platform === 'libvirt' || (detail.workloads?.libvirt?.guests.length ?? 0) > 0) ? (
              <LibvirtActivity burrow={burrow} detail={detail} />
            ) : null}
            <LookInside
              burrow={burrow}
              serverId={serverId}
              allowed={detail.server.remoteControl.diagnose !== false}
              reason={detail.server.remoteControl.diagnoseReason}
              updates={updates}
            />
            {serverHasNetworkTab(detail) ? null : <ServerNetwork detail={detail} />}
            <Capacity detail={detail} />
            <Cluster detail={detail} />
          </>
        }
      />
      <UpdatesDialogs
        u={updates}
        burrow={burrow}
        serverId={serverId}
        thisWhombat={hostsThisWhombat(detail.server)}
      />
    </>
  );
}

function Line({
  title,
  text,
  end,
  tone,
}: {
  title: string;
  text: ReactNode;
  end?: string;
  tone: 'ok' | 'warn' | 'bad' | 'mut';
}) {
  return (
    <div className={styles.row}>
      <div className={styles.rowMain}>
        <b>{title}</b>
        <small>
          <StateCell tone={tone} text={typeof text === 'string' ? text : ''} />
        </small>
      </div>
      {end ? <span className={styles.rowEnd}>{end}</span> : null}
    </div>
  );
}

const LOOK_WORDS: Record<Look, string> = {
  get processes() {
    return liveT('srv.processes');
  },
  get ports() {
    return liveT('srv.ports');
  },
  get services() {
    return liveT('srv.services');
  },
  get updates() {
    return liveT('srv.updates');
  },
};

function LookInside({
  burrow,
  serverId,
  allowed,
  reason,
  updates,
}: {
  burrow: string;
  serverId: string;
  allowed: boolean;
  reason?: string | null;
  updates: ServerUpdates;
}) {
  const { t } = useWebI18n();
  const [look, setLook] = useState<Look | null>(null);
  const q = useHostInspect(look && allowed ? { params: { burrow, serverId, kind: look } } : null, {
    staleTime: 15_000,
  });
  return (
    <Card
      title={t('things.lookInside')}
      meta={allowed ? undefined : (reason ?? t('things.readOnlyOff'))}
      link={
        allowed ? (
          <span style={{ marginLeft: 'auto', maxWidth: '100%' }}>
            <SegmentedControl
              options={(Object.keys(LOOK_WORDS) as Look[]).map((k) => ({ value: k, label: LOOK_WORDS[k] }))}
              value={look ?? ('' as Look)}
              onChange={setLook}
              label={t('things.lookAt')}
              size="sm"
              variant="soft"
              className={styles.segWrap}
            />
          </span>
        ) : undefined
      }
    >
      {!look || !allowed ? null : q.error ? (
        <ErrorLine error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data ? (
        <>
          <InspectTable result={q.data} />
          {/* The same Install updates as the Updates line's (SWU-10). */}
          {q.data.kind === 'updates' && q.data.items.length && updates.view.install ? (
            <div className={styles.row}>
              <div className={styles.rowMain} />
              <InstallUpdatesButton u={updates} />
            </div>
          ) : null}
        </>
      ) : (
        <Empty>{liveT('srv.askingServer', { server: serverId })}</Empty>
      )}
    </Card>
  );
}

function InspectTable({ result }: { result: HostInspectResult }) {
  const { t } = useWebI18n();
  // Each column with the class it drops by (the first is the main one, AP-1754).
  const head = (cols: [string, string?][]) => (
    <thead>
      <tr>
        {cols.map(([c, cls]) => (
          <th key={c} scope="col" className={cls}>
            {c}
          </th>
        ))}
      </tr>
    </thead>
  );
  const note = result.truncated ? <p className={styles.cardNote}>{t('things.onlyFirstPart')}</p> : null;
  switch (result.kind) {
    case 'processes':
      return (
        <>
          <table className={styles.table}>
            {head([
              [liveT('srv.process'), styles.cellMain],
              [liveT('srv.user'), styles.dropM],
              ['CPU'],
              [liveT('srv.memory'), styles.dropXs],
            ])}
            <tbody>
              {result.items.map((p) => (
                <tr key={p.pid}>
                  <td title={p.command} className={styles.cellMain}>
                    <span className={styles.mono}>{p.name}</span>{' '}
                    <span className={styles.kind}>{p.container ?? p.pid}</span>
                  </td>
                  <td className={cx(styles.kind, styles.dropM)}>{p.user}</td>
                  <td className={styles.num}>{formatPct1(p.cpuPct)}</td>
                  <td className={cx(styles.num, styles.dropXs)}>{formatBytesBinary(p.rssBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {note}
        </>
      );
    case 'ports':
      return (
        <table className={styles.table}>
          {head([
            [liveT('srv.port')],
            [liveT('srv.listensOn'), styles.dropS],
            [liveT('srv.program'), styles.cellMain],
          ])}
          <tbody>
            {result.items.map((p) => (
              <tr key={`${p.proto}${p.address}${p.port}`}>
                <td className={styles.num}>
                  {p.port}/{p.proto}
                </td>
                <td className={cx(styles.kind, styles.dropS)}>{p.address}</td>
                <td className={cx(styles.mono, styles.cellMain)}>{p.process ?? DASH}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case 'services':
      return (
        <table className={styles.table}>
          {head([
            [liveT('srv.service'), styles.cellMain],
            [liveT('srv.state')],
            [liveT('srv.atBoot'), styles.dropS],
          ])}
          <tbody>
            {result.items.map((s) => (
              <tr key={s.name}>
                <td title={s.description} className={styles.cellMain}>
                  <span className={styles.mono}>{s.name}</span>
                </td>
                <td>
                  <StateCell
                    tone={s.active === 'active' ? 'ok' : s.active === 'failed' ? 'bad' : 'mut'}
                    text={s.sub ?? s.active}
                  />
                </td>
                <td className={cx(styles.kind, styles.dropS)}>{s.enabled ?? DASH}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    default:
      return result.items.length ? (
        <table className={styles.table}>
          {head([
            [liveT('srv.package'), styles.cellMain],
            [liveT('srv.now'), styles.dropM],
            [liveT('srv.new')],
          ])}
          <tbody>
            {result.items.map((u) => (
              <tr key={u.name}>
                <td className={styles.cellMain}>
                  <span className={styles.mono}>{u.name}</span>{' '}
                  {u.security ? <span className={styles.gtag}>{liveT('srv.security')}</span> : null}
                </td>
                <td className={cx(styles.kind, styles.dropM)}>{u.current ?? DASH}</td>
                <td className={styles.mono} style={{ fontSize: 12.5 }}>
                  {u.new}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty>{t('things.nothingToUpdate')}</Empty>
      );
  }
}

function Capacity({ detail }: { detail: HostServerDetail }) {
  const { t } = useWebI18n();
  const v = detail.virtualization;
  if (!v) return null;
  const a = v.allocation;
  const ratio = a.hostThreads ? a.vcpuAllocated / a.hostThreads : a.vcpuOvercommitRatio;
  const memPct = a.hostMemoryGb ? (a.guestMemoryAssignedGb / a.hostMemoryGb) * 100 : null;
  const c = v.capabilities;
  return (
    <Card
      title={t('things.givenToMachines')}
      meta={
        c
          ? [
              c.cpuVirtualization.type,
              c.iommu.enabled ? liveT('srv.iommuOn') : null,
              c.nested.enabled ? liveT('srv.nestedOn') : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined
      }
    >
      <div className={styles.facts2}>
        <div className={styles.fact}>
          <span className={styles.lbl}>{liveT('srv.cpu')}</span>
          <b style={{ color: hostTone(overcommitLevel(ratio)) === 'warn' ? 'var(--warn)' : undefined }}>
            {liveT('srv.nOfTotal', { n: a.vcpuAllocated, total: a.hostThreads })}
          </b>
          <span>
            {ratio > 1
              ? liveT('srv.nItsThreads', { n: formatNum(ratio, currentLocale()) })
              : liveT('srv.threads')}
          </span>
        </div>
        <div className={styles.fact}>
          <span className={styles.lbl}>{liveT('srv.memory')}</span>
          <b style={{ color: hostTone(memoryAssignedLevel(memPct)) === 'warn' ? 'var(--warn)' : undefined }}>
            {liveT('srv.nOfTotalGb', {
              n: formatNum(a.guestMemoryAssignedGb, currentLocale()),
              total: formatNum(a.hostMemoryGb, currentLocale()),
            })}
          </b>
          <span>
            {a.guestMemoryInUseGb != null
              ? liveT('srv.nGBInUse', { n: formatNum(a.guestMemoryInUseGb, currentLocale()) })
              : formatPct(memPct)}
          </span>
        </div>
        {a.diskIoMbs ? (
          <div className={styles.fact}>
            <span className={styles.lbl}>{liveT('srv.disks')}</span>
            <b>
              {formatNum(a.diskIoMbs.total, currentLocale())}
              {' '}MB/s
            </b>
            <span>{liveT('srv.byGuestsNow')}</span>
          </div>
        ) : null}
        {a.networkMbps ? (
          <div className={styles.fact}>
            <span className={styles.lbl}>{liveT('srv.network')}</span>
            <b>{formatNetRate(a.networkMbps.total)}</b>
            <span>{liveT('srv.byGuestsNow')}</span>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function Cluster({ detail }: { detail: HostServerDetail }) {
  const c = detail.proxmox?.cluster;
  if (!c) return null;
  return (
    <Card
      title={liveT('srv.clusterName', { name: c.name })}
      meta={c.quorate ? `${c.votes.have} of ${c.votes.expected} votes` : liveT('srv.noQuorum')}
    >
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col" className={styles.cellMain}>
              {liveT('srv.node')}
            </th>
            <th scope="col">
              <span className={styles.narrowSr}>{liveT('srv.state')}</span>
            </th>
            <th scope="col" className={styles.dropS}>
              {liveT('srv.cpu')}
            </th>
            <th scope="col" className={styles.dropS}>
              {liveT('srv.memory')}
            </th>
            <th scope="col" className={styles.dropM}>
              {liveT('srv.guests')}
            </th>
          </tr>
        </thead>
        <tbody>
          {c.nodes.map((n) => (
            <tr key={n.name}>
              <td className={styles.cellMain}>
                {n.serverId && !n.thisNode && n.agent !== 'not_enrolled' ? (
                  <AppLink href={serverHref(n.serverId)} className={styles.name}>
                    {n.name}
                  </AppLink>
                ) : (
                  <span className={styles.mono}>{n.name}</span>
                )}{' '}
                {n.thisNode ? (
                  <span className={styles.kind}>{liveT('srv.thisOne')}</span>
                ) : n.agent === 'not_enrolled' ? (
                  <span className={styles.kind}>{liveT('srv.notAddedToWhombat')}</span>
                ) : null}
              </td>
              <td>
                <StateCell tone={n.status === 'online' ? 'ok' : 'bad'} text={n.status} compact />
              </td>
              <td className={cx(styles.num, styles.dropS)}>{formatPct(n.cpuPct)}</td>
              <td className={cx(styles.num, styles.dropS)}>{formatPct(n.memPct)}</td>
              <td className={cx(styles.num, styles.dropM)}>
                {liveT('srv.vmsAndCts', { vms: n.vms, cts: n.containers })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {c.note ? <p className={styles.cardNote}>{c.note}</p> : null}
    </Card>
  );
}

/** Proxmox's failed and running tasks of the last 48 hours, replication and Ceph (Rackoon's ProxmoxActivity). */
function ProxmoxActivity({ detail, now }: { detail: HostServerDetail; now: number }) {
  const { tag: uiLocale } = useWebI18n();
  const tasks = pveActivity(detail, now);
  const replication = detail.health?.pveReplication ?? [];
  const ceph = detail.health?.ceph ?? null;
  const failed = tasks.filter((t) => t.status === 'error').length;
  const guests = new Map(
    [...(detail.proxmox?.guests.vm?.guests ?? []), ...(detail.proxmox?.guests.container?.guests ?? [])].map(
      (g) => [g.id, g.name],
    ),
  );
  const nameOf = (id: string | null | undefined) => (id ? (guests.get(id) ?? id.replace(/^pve:/, '')) : null);
  const ago = (iso: string | null | undefined) => (iso ? formatAgoIso(iso, now, uiLocale) : '');
  // Nothing failed, ran or copies: no card (less-is-more.md AP-1752).
  if (!tasks.length && !replication.length && !ceph) return null;
  return (
    <Card
      title={replication.length || ceph ? liveT('srv.tasksAndReplication') : liveT('srv.tasks')}
      meta={failed ? liveTranslator().tp('srv.failedTasksIn48h', failed) : liveT('srv.noFailedTasksIn48H')}
    >
      <div className={styles.rows}>
        {ceph ? (
          <div className={styles.row}>
            <div className={styles.rowMain}>
              <b>Ceph</b>
              <small>
                <StateCell
                  tone={ceph.status === 'HEALTH_OK' ? 'ok' : ceph.status === 'HEALTH_ERR' ? 'bad' : 'warn'}
                  text={ceph.status.replace('HEALTH_', '').toLowerCase()}
                />
              </small>
              {ceph.summary.length ? <small>{ceph.summary.join(' · ')}</small> : null}
            </div>
          </div>
        ) : null}
        {tasks.map((t) => {
          const guest = nameOf(t.guestId);
          return (
            <div key={t.id} className={styles.row}>
              <div className={styles.rowMain}>
                <b>
                  {taskWord(t.type, currentLocale())}
                  {guest ? ` of ${guest}` : ''}
                </b>
                <small>
                  <StateCell
                    tone={t.status === 'running' ? 'mut' : t.status === 'warning' ? 'warn' : 'bad'}
                    text={
                      t.status === 'running'
                        ? liveT('srv.runningSinceAgo', { ago: ago(t.started) })
                        : t.status === 'warning'
                          ? liveT('srv.finishedWithWarningsAgo', { ago: ago(t.ended) })
                          : liveT('srv.failedAgo', { ago: ago(t.ended) })
                    }
                  />
                </small>
                {t.message ? (
                  <small className={wc.wcTaskMsg} title={t.message}>
                    {t.message}
                  </small>
                ) : null}
              </div>
              <span className={styles.rowEnd}>{[t.node, t.user].filter(Boolean).join(' · ')}</span>
            </div>
          );
        })}
        {replication.map((r) => {
          const bad = !!r.error || r.fails > 0;
          return (
            <div key={r.id} className={styles.row}>
              <div className={styles.rowMain}>
                <b>{liveT('srv.copyOfNameTo', { name: nameOf(r.guest) ?? r.guest, target: r.target })}</b>
                <small>
                  <StateCell
                    tone={bad ? 'warn' : 'ok'}
                    text={
                      bad
                        ? liveT('srv.failingValueValue2', {
                            value: r.fails > 1 ? liveT('srv.timesInARow', { n: r.fails }) : '',
                            value2: r.lastSync ? liveT('srv.lastCopiedAgo', { ago: ago(r.lastSync) }) : '',
                          })
                        : r.lastSync
                          ? liveT('srv.copiedAgo', { ago: ago(r.lastSync) })
                          : liveT('srv.waitingForItsFirstCopy')
                    }
                  />
                </small>
                {r.error ? (
                  <small className={wc.wcTaskMsg} title={r.error}>
                    {r.error}
                  </small>
                ) : null}
              </div>
              <span className={styles.rowEnd}>{liveT('srv.replicationId', { id: r.id })}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

const SWITCH_WORDS: { key: keyof HostRemoteToggles; label: WebMessageKey; hint: WebMessageKey }[] = [
  { key: 'console', label: 'servers.switch.console', hint: 'servers.switch.consoleHint' },
  { key: 'power', label: 'servers.switch.power', hint: 'servers.switch.powerHint' },
  { key: 'manage', label: 'servers.switch.manage', hint: 'servers.switch.manageHint' },
  { key: 'hostShell', label: 'servers.switch.hostShell', hint: 'servers.switch.hostShellHint' },
  { key: 'hostPower', label: 'servers.switch.hostPower', hint: 'servers.switch.hostPowerHint' },
  { key: 'diagnose', label: 'servers.switch.diagnose', hint: 'servers.switch.diagnoseHint' },
];

function AgentCard({
  burrow,
  serverId,
  detail,
}: { burrow: string; serverId: string } & Pick<TabProps, 'detail'>) {
  const status = useHostsStatus({ params: { burrow } });
  // Read again every few seconds while its agent updates (agent-updates-app.md AP-2985).
  const settings = useHostServerSettings(
    { params: { burrow, serverId } },
    {
      refetchInterval: (q) => (agentUpdating(q.state.data?.agent?.update) ? AGENT_UPDATE_POLL_MS : false),
    },
  );
  // The agent's Updates row (Whombat agent-updates.md AU-08, AU-09).
  const agentSettings = useHostAgentSettings(
    { params: { burrow } },
    {
      retry: false,
    },
  );
  const update = useHostsChange(api.hosts.updateServer);
  const remove = useHostsChange(api.hosts.removeServer);
  const { run, busy } = useChangeRunner();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Folded or open by hand; `null` follows the line (open when something needs the person).
  const [shut, setShut] = useState<boolean | null>(null);
  const navigate = useNavigateHref();
  const { t } = useWebI18n();
  const switches = SWITCH_WORDS.map((sw) => ({ key: sw.key, label: t(sw.label), hint: t(sw.hint) }));
  const a = detail.server.agent;
  const s = settings.data;
  const host = detail.server.id;
  const install = s?.agent?.install;
  const blocked = s ? switches.filter((sw) => s.agentPolicy[sw.key] === false) : [];
  const need = agentUpdateNeed({
    agentVersion: s?.agent?.version ?? a.version,
    serviceVersion: status.data?.version,
    updateAvailable: s?.agent?.update?.available,
  });
  // When its update ends, the page (the agent's version in the card's head) is read again.
  const refresh = useRefreshHosts();
  const nowUpdating = agentUpdating(s?.agent?.update);
  const wasUpdating = useRef(false);
  useEffect(() => {
    if (wasUpdating.current && !nowUpdating) refresh(['hosts.getServer', 'hosts.fleet']);
    wasUpdating.current = nowUpdating;
  }, [nowUpdating, refresh]);
  const updates = agentUpdatesView({
    server: detail.server.id,
    update: s?.agent?.update,
    autoUpdate: agentSettings.data?.autoUpdate ?? null,
    connected: a.connected !== false && detail.server.status !== 'offline',
    now: Date.parse(detail.asOf),
  });
  // The switches fold behind one line; they open by themselves when the server blocks one (AP-1767).
  const line = s
    ? agentSwitchesLine(
        switches.map((sw) => ({
          label: sw.label,
          on: s.remoteControl[sw.key] === true && s.agentPolicy[sw.key] !== false,
          blocked: s.agentPolicy[sw.key] === false,
        })),
        host,
      )
    : null;
  // Every switch on and none blocked on the server: the line's calm green, read from the switches, not their words.
  const allAllowed =
    !!s && switches.every((sw) => s.remoteControl[sw.key] === true && s.agentPolicy[sw.key] !== false);
  const open = shut === null ? line?.attention === true : !shut;
  const removeRow = (
    <div className={styles.row}>
      <div className={styles.rowMain}>
        <small>{t('servers.agent.removeHint')}</small>
      </div>
      <Button size="sm" onClick={() => setRemoving(true)}>
        {t('servers.agent.remove', { name: serverId })}
      </Button>
    </div>
  );
  return (
    <Card title={t('servers.agent.title')}>
      <div className={styles.rows}>
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <b>{t('servers.agent.connection')}</b>
            <small>
              <StateCell
                tone={a.connected === false ? 'bad' : 'ok'}
                text={
                  a.connected === false
                    ? t('servers.agent.notCheckingIn')
                    : a.lastSyncSAgo != null
                      ? t('servers.agent.checkingInLast', { ago: formatAgo(a.lastSyncSAgo, currentLocale()) })
                      : t('servers.agent.checkingIn')
                }
              />
            </small>
          </div>
        </div>
        {updates ? (
          // The Updates row says how to get a newer agent, so “Update the agent first” isn't said again (AP-2984).
          <AgentUpdatesRow burrow={burrow} serverId={serverId} host={host} install={install} view={updates} />
        ) : blocked.length && need !== 'no' ? (
          <UpdateFirst burrow={burrow} host={host} install={install} need={need} version={a.version} />
        ) : null}
        {/* “Asks you first” (Whombat server-asks.md SA-01, SA-05; AP-1717). */}
        {s ? (
          <AsksFirstRow
            burrow={burrow}
            serverId={serverId}
            name={host}
            value={s.asksFirst ?? detail.server.asksFirst ?? HOST_ASKS_FIRST_DEFAULT}
            self={detail.server.hostsThisWhombat === true}
          />
        ) : null}
        {s && line ? (
          <details className={styles.fold} open={open} onToggle={(e) => setShut(!e.currentTarget.open)}>
            <summary>
              <span className={styles.rowMain}>
                <b>{t('servers.agent.mayDo')}</b>
                <small>
                  <StateCell tone={line.attention ? 'warn' : allAllowed ? 'ok' : 'mut'} text={line.text} />
                </small>
              </span>
              <span className={styles.foldMore}>
                {open ? t('servers.agent.hide') : t('servers.agent.details')}
                <Icon icon={ChevronRight} size={14} />
              </span>
            </summary>
            {switches.map((sw) => {
              const agentOff = s.agentPolicy[sw.key] === false;
              const on = s.remoteControl[sw.key] === true;
              return (
                <div key={sw.key} className={styles.row}>
                  <div className={styles.rowMain}>
                    <b id={`sw-${sw.key}`}>{sw.label}</b>
                    <small>{agentOff ? t('servers.agent.offOnServer', { host }) : sw.hint}</small>
                    {agentOff ? <AllowCommand host={host} command={allowCommand(sw.key, install)} /> : null}
                  </div>
                  <Toggle
                    aria-labelledby={`sw-${sw.key}`}
                    checked={on && !agentOff}
                    disabled={agentOff || busy}
                    onCheckedChange={(v) =>
                      void run(
                        () =>
                          update.mutateAsync({
                            params: { burrow, serverId },
                            body: { remoteControl: { [sw.key]: v } },
                          }),
                        t(v ? 'servers.agent.switchOn' : 'servers.agent.switchOff', { label: sw.label }),
                      )
                    }
                  />
                </div>
              );
            })}
            {removeRow}
          </details>
        ) : (
          removeRow
        )}
      </div>
      <ConfirmDialog
        open={removing}
        title={t('servers.agent.removeAsk', { name: serverId })}
        body={t('servers.agent.removeBody')}
        confirm={t('servers.agent.removeConfirm')}
        serious
        busy={busy}
        error={error}
        onClose={() => {
          setRemoving(false);
          setError(null);
        }}
        onConfirm={() =>
          void (async () => {
            const out = await run(
              () => remove.mutateAsync({ params: { burrow, serverId } }),
              t('servers.agent.removed', { name: serverId }),
              {
                inline: true,
              },
            );
            // Back to the Servers list.
            if (out.ok) navigate(PLACE_HREFS.servers, { replace: true });
            else if (out.error) setError(out.message);
            else setRemoving(false);
          })()
        }
      />
    </Card>
  );
}

/**
 * “Asks you first” (Whombat server-asks.md SA-01, SA-08; AP-1717, AP-1718): Before risky actions · Never, the hint for
 * the choice (and, on the server this Whombat runs on, that it still asks before restarting or shutting it down).
 * Never widens what Whombat does, so it asks first (“Stop asking”); back to Before risky actions saves at once.
 */
function AsksFirstRow({
  burrow,
  serverId,
  name,
  value,
  self,
}: {
  burrow: string;
  serverId: string;
  name: string;
  value: HostAsksFirst;
  self: boolean;
}) {
  const HOST_ASKS_FIRST_WORDS = useLocaleWords(hostAsksFirstWords);
  const W = HOST_ASKS_FIRST_WORDS;
  const update = useHostsChange(api.hosts.updateServer);
  const { run, busy } = useChangeRunner();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (asksFirst: HostAsksFirst, inline = false) =>
    run(
      () => update.mutateAsync({ params: { burrow, serverId }, body: { asksFirst } }),
      W.changed(name, asksFirst),
      { inline },
    );
  return (
    <div className={styles.row} data-row="asks-first">
      <div className={styles.rowMain}>
        <b id="asks-first">{W.label}</b>
        <small id="asks-first-hint">
          {W.hint[value]}
          {self ? ` ${W.selfNote(name)}` : ''}
        </small>
      </div>
      <SegmentedControl
        options={HOST_ASKS_FIRST.map((v) => ({ value: v, label: W.choices[v] }))}
        value={value}
        onChange={(v) => {
          if (v === value) return;
          if (v === 'never') setConfirming(true);
          else void save(v);
        }}
        label={W.label}
        role="radiogroup"
        describedBy="asks-first-hint"
        size="sm"
        disabled={busy}
      />
      <ConfirmDialog
        open={confirming}
        title={W.confirmTitle(name)}
        body={W.confirmBody(name)}
        confirm={W.confirm}
        busy={busy}
        error={error}
        onClose={() => {
          setConfirming(false);
          setError(null);
        }}
        onConfirm={() =>
          void (async () => {
            const out = await save('never', true);
            if (out.ok) setConfirming(false);
            else if (out.error) setError(out.message);
            else setConfirming(false);
          })()
        }
      />
    </div>
  );
}

/** The command that allows a switch the server blocks (PX-04), to copy and run there. */
function AllowCommand({ host, command }: { host: string; command: string }) {
  const { t } = useWebI18n();
  return (
    <div className={wc.wcCmd}>
      <div className={wc.wcCmdLine}>
        <code className={styles.code}>{command}</code>
        <CopyButton
          text={command}
          copied={t('things.commandCopied')}
          className={`${styles.cardLink} ${wc.wcCopy}`}
        >
          {liveT('srv.copy')}
        </CopyButton>
      </div>
      <p className={wc.wcCmdNote}>{liveT('srv.runThisOnHost', { host })}</p>
    </div>
  );
}

/**
 * The install command as an update (PX-04): the same line without its one-time enrollment, which the installer reads
 * as “update the agent in place”. Asked for on demand: making it starts an enrollment.
 */
function useUpdateCommand(burrow: string, install?: string | null) {
  const create = useHostsChange(api.hosts.createEnrollment);
  const { run, busy } = useChangeRunner();
  const [command, setCommand] = useState<string | null>(null);
  const get = async () => {
    const out = await run(() => create.mutateAsync({ params: { burrow } }), null);
    if (out.ok) setCommand(updateCommand(out.data.installCommand, install));
  };
  return { command, busy, get: () => void get() };
}

/** The command to copy and run on the server, with what it does. */
function UpdateCommandBlock({ command, note }: { command: string; note: string }) {
  const { t } = useWebI18n();
  return (
    <div className={wc.wcCmd}>
      <div className={wc.wcCmdLine}>
        <code className={styles.code}>{command}</code>
        <CopyButton
          text={command}
          copied={t('things.commandCopied')}
          className={`${styles.cardLink} ${wc.wcCopy}`}
        >
          {liveT('srv.copy')}
        </CopyButton>
      </div>
      <p className={wc.wcCmdNote}>{note}</p>
    </div>
  );
}

/**
 * Agents older than the `allow` command update first: the install command again (on a Whombat without
 * `hosts.agent_updates`; with it, the Updates row says what to do).
 */
function UpdateFirst({
  burrow,
  host,
  install,
  need,
  version,
}: {
  burrow: string;
  host: string;
  install?: string | null;
  need: 'yes' | 'maybe';
  version: string | null;
}) {
  const { t } = useWebI18n();
  const { command, busy, get } = useUpdateCommand(burrow, install);
  return (
    <div className={styles.row}>
      <div className={styles.rowMain}>
        <b>{t('things.updateHelperFirst')}</b>
        <small>
          {need === 'yes'
            ? liveT('srv.whombatsHelperOnHostValueIs', { host, value: version ? ` (${version})` : '' })
            : liveT('srv.ifHostSaysItDoesntKnow', { host })}
        </small>
        {command ? <UpdateCommandBlock command={command} note={t('things.updatesInPlace')} /> : null}
      </div>
      {command ? null : (
        <Button size="sm" disabled={busy} onClick={get}>
          {busy ? liveT('srv.makingIt') : liveT('srv.showTheInstallCommand')}
        </Button>
      )}
    </div>
  );
}

/**
 * The agent's Updates row (Whombat agent-updates.md AU-07, AU-08; agent-updates-app.md AP-2981…AP-2985): kept up to
 * date, updating, waiting, couldn't, needs one more install, turned off on the server, automatic updates off — with
 * Try again, Update the agent or Update now (`hosts.updateAgent`), or the install command where Whombat may not run the
 * last install itself. `agentUpdatesView` decides.
 */
function AgentUpdatesRow({
  burrow,
  serverId,
  host,
  install,
  view,
}: {
  burrow: string;
  serverId: string;
  host: string;
  install?: string | null;
  view: AgentUpdatesView;
}) {
  const AGENT_UPDATE_WORDS = useAgentUpdateWords();
  const W = AGENT_UPDATE_WORDS;
  const update = useHostsChange(api.hosts.updateAgent);
  const { run, busy } = useChangeRunner();
  const cmd = useUpdateCommand(burrow, install);
  const press = () =>
    void run(
      () => update.mutateAsync({ params: { burrow, serverId } }),
      (data) => W.started(data.state, host),
    );
  return (
    <div className={styles.row} data-row="agent-updates">
      <div className={styles.rowMain}>
        <b>{W.title}</b>
        <small>
          <StateCell tone={view.tone} text={view.text} />
        </small>
        {view.command && cmd.command ? (
          <UpdateCommandBlock command={cmd.command} note={W.commandNote} />
        ) : null}
      </div>
      {view.updated ? <span className={styles.rowEnd}>{view.updated}</span> : null}
      {view.action ? (
        <Button
          size="sm"
          variant={view.action.kind === 'install' ? 'primary' : undefined}
          disabled={busy}
          onClick={press}
        >
          {view.action.label}
        </Button>
      ) : null}
      {view.command && !cmd.command ? (
        <Button size="sm" disabled={cmd.busy} onClick={cmd.get}>
          {cmd.busy ? W.making : W.showCommand}
        </Button>
      ) : null}
    </div>
  );
}
