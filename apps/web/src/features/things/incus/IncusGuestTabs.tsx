/**
 * An Incus instance's own tabs besides Configuration and Devices (Whombat incus-unraid.md IU-04; AP-1566…AP-1568): the
 * snapshot schedule above the snapshots (with the hint's way out, “Set a schedule”), its backups (Back up now, restore
 * as a new instance, delete; each expires as Incus was told) and its log (`lxc.log` or `qemu.log`, the last lines,
 * refreshed on demand).
 */
import {
  backupExpiresAt,
  DASH,
  expiryText,
  expiryWords,
  formatBytesBinary,
  formatRelativeDay,
  hasSnapshotSchedule,
  isSelfGuest,
  scheduleWords,
} from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import { HOST_LOG_LINES_DEFAULT, type HostBackupVolume, type HostGuestDetail } from '@whombat/core/domain';
import { CalendarClock, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import type { EditCtx } from '../guest/EditDialog';
import { Row } from '../guest/editParts';
import { Card, Empty, ErrorLine } from '../parts';
import styles from '../Things.module.css';
import wi from './Incus.module.css';
import { ScheduleDialog } from './IncusConfigTab';
import {
  IncusBackupDialog,
  IncusDeleteBackupDialog,
  IncusRestoreDialog,
  type IncusStarted,
} from './IncusDialogs';

/* Snapshot schedule -------------------------------------------------------------------------------------- */

export function IncusScheduleCard({ ctx, guest }: { ctx: EditCtx | null; guest: HostGuestDetail }) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState(false);
  if (!ctx) return null;
  const v = ctx.config.values;
  const self = isSelfGuest(guest);
  const on = hasSnapshotSchedule(v);
  return (
    <Card
      title={liveT('srv.schedule')}
      meta={on ? liveT('srv.incusTakesThemOnItsOwn') : undefined}
      link={
        self ? undefined : (
          <Button
            size="sm"
            variant={on ? 'secondary' : 'primary'}
            style={{ marginLeft: 'auto' }}
            iconStart={<Icon icon={CalendarClock} size={14} />}
            onClick={() => setOpen(true)}
          >
            {on ? liveT('srv.change') : liveT('srv.setASchedule')}
          </Button>
        )
      }
    >
      {on ? (
        <div className={styles.rows}>
          <Row title={t('incus.takesOne')} value={scheduleWords(v['snapshots.schedule'], currentLocale())} />
          <Row
            title={t('incus.keepsEach')}
            value={
              v['snapshots.expiry']
                ? expiryWords(v['snapshots.expiry'], currentLocale())
                : t('incus.untilRemoved')
            }
            muted={!v['snapshots.expiry']}
          />
          <Row
            title={liveT('srv.names')}
            value={v['snapshots.pattern'] || 'snap0, snap1, …'}
            mono={!!v['snapshots.pattern']}
            muted={!v['snapshots.pattern']}
          />
        </div>
      ) : (
        <p className={styles.cardNote} style={{ marginTop: 0 }}>
          {liveT('srv.noScheduledSnapshots', { name: guest.name })}
          {v['snapshots.expiry']
            ? liveT('srv.eachIsKeptExpiry', { expiry: expiryWords(v['snapshots.expiry'], currentLocale()) })
            : ''}
        </p>
      )}
      {open ? <ScheduleDialog ctx={ctx} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}

/* Backups ---------------------------------------------------------------------------------------------- */

export function IncusGuestBackups({
  burrow,
  serverId,
  guest,
  timeZone,
  onStarted,
}: {
  burrow: string;
  serverId: string;
  guest: HostGuestDetail;
  timeZone?: string;
  onStarted?: IncusStarted;
}) {
  const { t } = useWebI18n();
  const list = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'backup.list', guestId: guest.id, platform: 'incus' },
  });
  const [backingUp, setBackingUp] = useState(false);
  const items =
    list.data?.op === 'backup.list'
      ? [...list.data.items].sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''))
      : [];
  const newest = items[0]?.created;
  return (
    <Card
      title={liveT('srv.backups')}
      meta={
        newest
          ? liveTranslator().tp('srv.backupsNewest', items.length, {
              when: formatRelativeDay(Date.parse(newest), Date.now(), timeZone, currentLocale()),
            })
          : undefined
      }
      link={
        <Button size="sm" style={{ marginLeft: 'auto' }} onClick={() => setBackingUp(true)}>
          {t('libvirt.backups.backUpNow')}
        </Button>
      }
    >
      {list.error ? (
        <ErrorLine error={list.error} onRetry={() => void list.refetch()} />
      ) : items.length ? (
        <IncusBackupTable
          burrow={burrow}
          serverId={serverId}
          items={items}
          guestOf={() => guest}
          timeZone={timeZone}
          onStarted={onStarted}
        />
      ) : (
        <Empty>
          {list.isLoading ? liveT('srv.looking') : liveT('srv.noBackupsOfNameYet', { name: guest.name })}
        </Empty>
      )}
      {backingUp ? (
        <IncusBackupDialog
          burrow={burrow}
          serverId={serverId}
          guest={guest}
          onClose={() => setBackingUp(false)}
        />
      ) : null}
    </Card>
  );
}

/** Incus backups as a table (an instance's, or a server's with the instance first): Restore as new and Delete. */
export function IncusBackupTable({
  burrow,
  serverId,
  items,
  guestOf,
  showGuest,
  timeZone,
  onStarted,
}: {
  burrow: string;
  serverId: string;
  items: readonly HostBackupVolume[];
  guestOf: (
    b: HostBackupVolume,
  ) => HostGuestDetail | Pick<HostGuestDetail, 'id' | 'name' | 'kind' | 'state' | 'self'> | undefined;
  showGuest?: boolean;
  timeZone?: string;
  onStarted?: IncusStarted;
}) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState<{ b: HostBackupVolume; action: 'restore' | 'delete' } | null>(null);
  const now = Date.now();
  const g = open ? guestOf(open.b) : undefined;
  return (
    <>
      <table className={styles.table}>
        <thead>
          <tr>
            {showGuest ? (
              <th scope="col" className={styles.cellMain}>
                {liveT('srv.instance')}
              </th>
            ) : null}
            <th scope="col" className={showGuest ? styles.dropS : styles.cellMain}>
              {liveT('srv.backup')}
            </th>
            <th scope="col" className={styles.dropXs}>
              {liveT('srv.made')}
            </th>
            <th scope="col" className={styles.dropL}>
              {liveT('srv.kept')}
            </th>
            <th scope="col" className={styles.dropXl}>
              {liveT('srv.size')}
            </th>
            <th scope="col">
              <span className={styles.srOnly}>{liveT('srv.actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((b) => {
            const who = guestOf(b);
            return (
              <tr key={`${b.guest}/${b.volume}`}>
                {showGuest ? (
                  <td className={styles.cellMain}>
                    <span className={styles.mono}>{who?.name ?? b.guest ?? DASH}</span>
                  </td>
                ) : null}
                <td className={showGuest ? styles.dropS : styles.cellMain}>
                  <span className={styles.mono}>{b.volume}</span>
                  {b.format ? (
                    <span className={wi.wiSub}>
                      {b.format === 'optimized' ? liveT('srv.optimizedForItsPool') : liveT('srv.portable')}
                    </span>
                  ) : null}
                </td>
                <td className={cx(styles.num, styles.dropXs)}>
                  {b.created
                    ? formatRelativeDay(Date.parse(b.created), now, timeZone, currentLocale())
                    : DASH}
                </td>
                <td className={cx(styles.muted, styles.dropL)}>
                  {expiryText(backupExpiresAt(b), now, currentLocale())}
                </td>
                <td className={cx(styles.num, styles.dropXl)}>
                  {b.sizeBytes != null ? formatBytesBinary(b.sizeBytes) : DASH}
                </td>
                <td>
                  {who ? (
                    <span className={wi.wiActs}>
                      <button
                        type="button"
                        className={styles.cardLink}
                        style={{ marginLeft: 0 }}
                        onClick={() => setOpen({ b, action: 'restore' })}
                      >
                        {t('incus.restoreAsNew')} <span className={styles.srOnly}>{b.volume}</span>
                      </button>
                      <button
                        type="button"
                        className={`${styles.cardLink} ${wi.wiSerious}`}
                        style={{ marginLeft: 0 }}
                        onClick={() => setOpen({ b, action: 'delete' })}
                      >
                        {liveT('srv.delete')} <span className={styles.srOnly}>{b.volume}</span>
                      </button>
                    </span>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {open && g && open.action === 'restore' ? (
        <IncusRestoreDialog
          burrow={burrow}
          serverId={serverId}
          guest={g}
          backup={open.b}
          timeZone={timeZone}
          onStarted={onStarted}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open && g && open.action === 'delete' ? (
        <IncusDeleteBackupDialog
          burrow={burrow}
          serverId={serverId}
          guest={g}
          backup={open.b}
          timeZone={timeZone}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

/* Log ---------------------------------------------------------------------------------------------------- */

const LINES = [
  {
    value: '100',
    get label() {
      return liveT('srv.100Lines');
    },
  },
  {
    value: String(HOST_LOG_LINES_DEFAULT),
    get label() {
      return liveT('srv.500Lines');
    },
  },
  {
    value: '2000',
    get label() {
      return liveT('srv.2000Lines');
    },
  },
];

export function IncusLogTab({
  burrow,
  serverId,
  guest,
}: {
  burrow: string;
  serverId: string;
  guest: HostGuestDetail;
}) {
  const { t } = useWebI18n();
  const [lines, setLines] = useState(String(HOST_LOG_LINES_DEFAULT));
  const q = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'log.get', guestId: guest.id, platform: 'incus', lines: Number(lines) },
  });
  const data = q.data?.op === 'log.get' ? q.data : null;
  const pre = useRef<HTMLPreElement>(null);
  // The newest lines are at the end: start there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when new lines arrive
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [data]);
  return (
    <Card
      title={liveT('srv.log2')}
      meta={
        data ? liveTranslator().tp('srv.logLastLines', data.lines.length, { file: data.file }) : undefined
      }
      link={
        <span className={wi.wiToolbar}>
          <SegmentedControl
            options={LINES}
            value={lines}
            onChange={setLines}
            label={t('incus.howMuch')}
            size="sm"
            variant="soft"
          />
          <Button
            size="sm"
            iconStart={<Icon icon={RefreshCw} size={14} />}
            onClick={() => void q.refetch()}
            disabled={q.isFetching}
            aria-busy={q.isFetching || undefined}
          >
            {liveT('srv.refresh')}
          </Button>
        </span>
      }
    >
      {q.error && !data ? (
        <ErrorLine error={q.error} onRetry={() => void q.refetch()} />
      ) : data ? (
        data.lines.length ? (
          <pre
            ref={pre}
            className={`${styles.code} ${wi.wiLog}`}
            role="log"
            aria-live="off"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the log scrolls; keyboard users need to reach it
            tabIndex={0}
            aria-label={liveT('srv.nameSLog', { name: guest.name })}
          >
            {data.lines.join('\n')}
          </pre>
        ) : (
          <Empty>{liveT('srv.logEmptyEachStart', { name: guest.name })}</Empty>
        )
      ) : (
        <Empty>{t('incus.readingLog')}</Empty>
      )}
    </Card>
  );
}
