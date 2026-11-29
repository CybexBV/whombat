/**
 * A libvirt VM's Summary (Whombat incus-unraid.md IU-13; AP-1650): why the settings tabs are missing when Manage is off
 * (with the way to Agent settings), the libvirt hint about this VM with its way out (no backup or snapshot in 30 days →
 * Back up now), Autostart (stream WU's card), the Proxmox summary's four figures and history, the facts people look for
 * (system, addresses, disks with where they live, the disc in its drive, firmware, autostart, the last backup,
 * snapshots, changes waiting for its next start) and its notes with Edit.
 */
import {
  DASH,
  firmwareWords,
  formatBytesBinary,
  formatRelativeDay,
  isUnraidServer,
  keyOrder,
  keysOf,
  LV_CDROM_RE,
  libvirtGuestHints,
  lvCdromWords,
  lvSourcePlace,
  pendingKeys,
  readLvDisk,
  tpmWords,
} from '@whombat/client/hosts';
import type { HostGuestDetail, HostServerDetail } from '@whombat/core/domain';
import { Info } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import type { EditCtx } from '../guest/EditDialog';
import { Figures, HintLine, History } from '../guest/GuestSummary';
import { TextKeyDialog } from '../guest/OptionsTab';
import { Card, Dot, Empty } from '../parts';
import { useThingSearch } from '../search';
import styles from '../Things.module.css';
import { UnraidGuestCard } from '../unraid/UnraidGuests';
import wb from '../wb.module.css';

interface Fact {
  id: string;
  k: string;
  v: ReactNode;
  sub?: ReactNode;
  tone?: 'ok' | 'warn' | 'bad';
}

export function LibvirtSummary({
  burrow,
  serverId,
  guest: g,
  detail,
  ctx,
  reason,
  timeZone,
  onBackup,
  onPending,
}: {
  burrow: string;
  serverId: string;
  guest: HostGuestDetail;
  detail: HostServerDetail;
  ctx: EditCtx | null;
  /** Why the settings tabs aren't there (Manage off, an older Whombat). */
  reason: string | null;
  timeZone?: string;
  onBackup: (() => void) | null;
  onPending: () => void;
}) {
  const { t } = useWebI18n();
  const [, set] = useThingSearch();
  const [notes, setNotes] = useState(false);
  const on = g.state === 'running' || g.state === 'unhealthy';
  const now = Date.parse(detail.asOf);
  const cfg = ctx?.config;
  const hints = libvirtGuestHints(detail.hints, g);
  const v = cfg?.values ?? {};

  const facts: Fact[] = [];
  if (g.image) facts.push({ id: 'image', k: liveT('srv.system'), v: g.image });
  facts.push({ id: 'addresses', k: liveT('srv.addresses'), v: g.addresses?.join(', ') || DASH });
  const disks = (cfg?.disks ?? []).filter((d) => d.media !== 'cdrom').sort((a, b) => keyOrder(a.key, b.key));
  if (disks.length)
    facts.push({
      id: 'disks',
      k: disks.length === 1 ? liveT('srv.disk') : liveT('srv.disks'),
      v: disks
        .map((d) => {
          const target = readLvDisk(v[d.key]).target || d.key;
          return `${target} ${d.sizeBytes ? formatBytesBinary(d.sizeBytes) : ''}`.trim();
        })
        .join(' · '),
      sub:
        [
          ...new Set(
            disks.map((d) => lvSourcePlace(readLvDisk(v[d.key]).source) || d.storage).filter(Boolean),
          ),
        ].join(', ') || undefined,
    });
  const discs = keysOf(cfg, LV_CDROM_RE).filter((k) => lvCdromWords(v[k]) !== 'No disc');
  if (discs.length)
    facts.push({
      id: 'cdrom',
      k: liveT('srv.inTheDrive'),
      v: discs.map((k) => lvCdromWords(v[k])).join(', '),
    });
  if (cfg)
    facts.push({
      id: 'firmware',
      k: liveT('srv.firmware'),
      v: firmwareWords(v),
      sub: v.tpm ? tpmWords(v.tpm) : undefined,
    });
  facts.push({ id: 'node', k: liveT('srv.runsOn2'), v: g.node ?? g.serverId });
  if (g.autostart != null || cfg)
    facts.push({
      id: 'autostart',
      k: liveT('srv.startsWithIt'),
      v: (cfg ? v.autostart === '1' : g.autostart) ? liveT('srv.yes') : liveT('srv.no'),
    });
  if (g.lastBackup) {
    const ok = g.lastBackup.result === 'ok';
    facts.push({
      id: 'backup',
      k: liveT('srv.lastBackup'),
      v: `${formatRelativeDay(Date.parse(g.lastBackup.at), now, timeZone, currentLocale())} · ${ok ? liveT('srv.wentFine') : g.lastBackup.result}`,
      tone: ok ? 'ok' : 'bad',
    });
  } else if (cfg) facts.push({ id: 'backup', k: liveT('srv.lastBackup'), v: liveT('srv.noneYet') });
  if (g.snapshots != null)
    facts.push({
      id: 'snapshots',
      k: liveT('srv.snapshots'),
      v: String(g.snapshots),
      sub: g.oldestSnapshot ? oldestText(Date.parse(g.oldestSnapshot), now) : undefined,
    });
  const pending = cfg ? pendingKeys(cfg).length : (g.pendingChanges ?? 0);
  if (pending > 0)
    facts.push({
      id: 'pending',
      k: liveT('srv.waitingForNextStart'),
      v: ctx ? (
        <button type="button" className={styles.cardLink} style={{ marginLeft: 0 }} onClick={onPending}>
          {liveTranslator().tp('srv.countChanges', pending)}
        </button>
      ) : pending === 1 ? (
        '1 change'
      ) : (
        `${pending} changes`
      ),
      sub: liveT('srv.theyApplyAfterShutdown'),
      tone: 'warn',
    });

  return (
    <>
      {reason ? (
        <p className={wb.wbNote}>
          <Icon icon={Info} size={16} />
          <span>
            {liveT('srv.notHereReason', { reason: reason.replace(/\.$/, '') })}{' '}
            <button
              type="button"
              className={styles.cardLink}
              onClick={() => set({ guest: undefined, gtab: undefined, tab: 'system' })}
            >
              {t('guest.agentSettings')}
            </button>
          </span>
        </p>
      ) : null}
      {hints.map((h) => (
        <HintLine
          key={h.kind}
          hint={{
            kind: h.kind,
            tone: h.severity === 'warning' ? 'warn' : 'mut',
            title: liveT('srv.noBackupOrSnapshot30d', { name: g.name }),
            detail: liveT('srv.ifItsDiskBreaksOrAn'),
            action: liveT('srv.backUpNow'),
            fix: 'backup_now',
          }}
          action={onBackup ? liveT('srv.backUpNow') : null}
          onFix={() => onBackup?.()}
        />
      ))}
      <UnraidGuestCard burrow={burrow} detail={detail} guest={g} onUnraid={isUnraidServer(detail)} />
      <Figures guest={g} on={on} />
      <History burrow={burrow} serverId={serverId} guest={g} timeZone={timeZone} />
      <div className={wb.wbSplit}>
        <Card title={liveT('srv.details')}>
          <div className={styles.rows}>
            {facts.map((f) => (
              <div key={f.id} id={`wq-fact-${f.id}`} className={cx(styles.row, wb.wbFact)}>
                <span className={wb.wbFactKey}>{f.k}</span>
                <span className={wb.wbFactValue}>
                  <span className={wb.wbFactLine}>
                    {f.tone ? <Dot tone={f.tone} /> : null}
                    {f.v}
                  </span>
                  {f.sub ? <small>{f.sub}</small> : null}
                </span>
              </div>
            ))}
          </div>
        </Card>
        {cfg ? (
          <Card
            title={liveT('srv.notes')}
            link={
              ctx && !g.self ? (
                <button
                  type="button"
                  className={styles.cardLink}
                  style={{ marginLeft: 'auto' }}
                  onClick={() => setNotes(true)}
                >
                  {v.description ? liveT('srv.edit') : liveT('srv.add')}
                  <span className={styles.srOnly}> {liveT('srv.notes2')}</span>
                </button>
              ) : undefined
            }
          >
            {v.description ? (
              <p className={wb.wbNotes}>{v.description}</p>
            ) : (
              <Empty>{liveT('srv.noNotesYetVirtManagerAnd')}</Empty>
            )}
          </Card>
        ) : null}
      </div>
      {notes && ctx ? (
        <TextKeyDialog
          ctx={ctx}
          k="description"
          label={liveT('srv.notes')}
          multiline
          hint={liveT('srv.plainTextVirtManagerAndUnraid')}
          onClose={() => setNotes(false)}
        />
      ) : null}
    </>
  );
}

/** “The oldest is 45 days old”. */
function oldestText(at: number, now: number): string {
  const days = Math.floor((now - at) / 86_400_000);
  return days < 1
    ? liveT('srv.theOldestIsFromToday')
    : liveT('srv.theOldestIsValueOld', { value: days === 1 ? liveT('srv.aDay') : `${days} days` });
}
