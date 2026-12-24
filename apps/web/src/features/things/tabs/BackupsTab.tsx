/**
 * A server's Backups (ported from Rackoon's `Proxmox.tsx` BackupsSection and `BackupsTab`; PX-01, PX-03): its backup
 * jobs (create, edit, pause, run, delete), how the last job run went and when
 * the next is, then the backups on its storages, newest first, each restorable, protectable, with notes and Delete.
 * Servers without Proxmox backups say so.
 */
import { DASH, detailGuests, formatGb, formatNum, formatRelativeDay } from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostBackupVolume } from '@whombat/core/domain';
import { useEffect, useState } from 'react';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { pressWhenSeen } from '../../../lib/pressWhenSeen';
import { BackupJobsCard } from '../manage/BackupJobs';
import { BackupTable } from '../manage/BackupTable';
import { Card, Empty, ErrorLine, StateCell } from '../parts';
import styles from '../Things.module.css';
import type { TabProps } from './tabProps';

const BACKUPS_PAGE = 60;

export function BackupsTab({ burrow, serverId, detail, timeZone }: TabProps) {
  const { t, tp, tag: uiLocale } = useWebI18n();
  const [visibleCount, setVisibleCount] = useState(BACKUPS_PAGE);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset expanded page when switching servers
  useEffect(() => setVisibleCount(BACKUPS_PAGE), [serverId]);
  const backups = detail.proxmox?.backups ?? null;
  const pve = detail.server.platform === 'proxmox';
  const manage = detail.server.remoteControl.manage === true;
  const list = useHostManageRead(
    pve && manage ? { params: { burrow, serverId }, query: { op: 'backup.list', platform: 'pve' } } : null,
  );
  const now = Date.parse(detail.asOf);
  if (!pve)
    return (
      <Card title={liveT('srv.backups')}>
        <Empty>{liveT('srv.whombatBacksUpProxmoxGuestsThis')}</Empty>
      </Card>
    );
  const job = backups?.lastJob ?? null;
  const guests = detailGuests(detail);
  const guestOf = (b: HostBackupVolume) => guests.find((x) => String(x.vmid) === b.guest);
  const items =
    list.data?.op === 'backup.list'
      ? [...list.data.items].sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''))
      : [];
  return (
    <>
      {manage ? (
        <BackupJobsCard burrow={burrow} serverId={serverId} detail={detail} timeZone={timeZone} />
      ) : null}
      <Card
        title={manage ? liveT('srv.lastJobRun') : liveT('srv.backupJob')}
        meta={job ? job.schedule : undefined}
      >
        {job ? (
          <div className={styles.facts2}>
            <Fact
              label={t('backups.lastRun')}
              value={formatRelativeDay(Date.parse(job.at), now, timeZone, uiLocale)}
            >
              <StateCell
                tone={job.result === 'ok' ? 'ok' : job.result === 'warning' ? 'warn' : 'bad'}
                text={job.result === 'ok' ? liveT('srv.wentFine') : job.result}
              />
            </Fact>
            <Fact
              label={liveT('srv.guests')}
              value={liveT('srv.nOfTotal', { n: job.guestsOk, total: job.guestsTotal })}
              note={job.warnings ? tp('srv.countWarnings', job.warnings) : liveT('srv.backedUp')}
            />
            <Fact
              label={liveT('srv.written')}
              value={formatGb(job.writtenGb)}
              note={
                job.dedupRatio != null
                  ? liveT('srv.nSmaller', { n: formatNum(job.dedupRatio, currentLocale()) })
                  : undefined
              }
            />
            <Fact
              label={liveT('srv.took')}
              value={`${job.durationMin} min`}
              note={
                job.avgDurationMinWeek != null
                  ? liveT('srv.usuallyMin', { min: job.avgDurationMinWeek })
                  : undefined
              }
            />
            <Fact
              label={t('jobs.nextRun')}
              value={
                backups?.nextRun
                  ? formatRelativeDay(Date.parse(backups.nextRun), now, timeZone, uiLocale)
                  : DASH
              }
            />
            <Fact label={t('backups.savedOn')} value={backups?.target ?? DASH} />
          </div>
        ) : (
          <Empty>{t('things.noBackupPlan')}</Empty>
        )}
      </Card>
      <Card
        title={liveT('srv.backups')}
        meta={items.length ? liveT('srv.countOnItsStorages', { n: items.length }) : undefined}
      >
        {!manage ? (
          <Empty>{liveT('srv.changingGuestsIsSwitchedOffFor2')}</Empty>
        ) : list.error ? (
          <ErrorLine error={list.error} onRetry={() => void list.refetch()} />
        ) : items.length ? (
          <>
            <BackupTable
              burrow={burrow}
              serverId={serverId}
              items={items.slice(0, visibleCount)}
              guestOf={guestOf}
              showGuest
              timeZone={timeZone}
            />
            {items.length > visibleCount ? (
              <div className={styles.tempRow}>
                <button
                  ref={pressWhenSeen}
                  type="button"
                  className={styles.cardLink}
                  onClick={() => setVisibleCount((n) => n + BACKUPS_PAGE)}
                >
                  {t('common.showMore')}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <Empty>{list.isLoading ? liveT('srv.looking') : liveT('srv.noBackupsOnThisServersStorages')}</Empty>
        )}
      </Card>
    </>
  );
}

function Fact({
  label,
  value,
  note,
  children,
}: {
  label: string;
  value: string;
  note?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={styles.fact}>
      <span className={styles.lbl}>{label}</span>
      <b>{value}</b>
      {children ?? (note ? <span>{note}</span> : null)}
    </div>
  );
}
