/**
 * Android updates, supervised: the Pixel's checks first (power, battery, storage, the line, root), then Android's own
 * update screen opened on the phone at the owner's word. Nothing installs from here and nothing restarts by itself;
 * the owner follows it on the screen. A reminder file plans it for a quiet moment instead.
 */
import { CalendarPlus, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { saveBlob } from '../../../lib/saveBlob';
import { ConfirmDialog } from '../parts';
import { Badge, ErrorNote, Facts, Note, type Tone, ToolHead, Working } from './bits';
import type {
  PixelAndroidUpdateStatusCode,
  PixelPreflightCheckStatus,
  PixelUpdateBlockerCode,
  PixelUpdatePreflight,
  PixelUpdateWarningCode,
} from './maintenance';
import { nextQuarterHour, sizeOf } from './model';
import styles from './Pixel.module.css';
import type { ToolProps } from './toolProps';
import { useReadOnOpen } from './usePixelSession';
import { BLOCK, errorKey } from './words';

const STATUS: Record<PixelAndroidUpdateStatusCode, WebMessageKey> = {
  idle: 'px.update.st.idle',
  checking: 'px.update.st.checking',
  available: 'px.update.st.available',
  downloading: 'px.update.st.downloading',
  verifying: 'px.update.st.verifying',
  finalizing: 'px.update.st.finalizing',
  needs_reboot: 'px.update.st.reboot',
  error: 'px.update.st.error',
  rolling_back: 'px.update.st.rollingBack',
  disabled: 'px.update.st.disabled',
  needs_permission: 'px.update.st.permission',
  unknown: 'px.unknown',
};

const BLOCKER: Record<string, WebMessageKey> = {
  ...BLOCK,
  usb_contaminant: 'px.update.b.usbWet',
  usb_not_connected: 'px.update.b.usb',
  not_plugged_in: 'px.update.b.power',
  power_state_unknown: 'px.update.b.powerUnknown',
  battery_unknown: 'px.update.b.batteryUnknown',
  battery_too_low: 'px.update.b.batteryLow',
  battery_health_fault: 'px.update.b.batteryFault',
  thermal_throttling: 'px.update.b.hot',
  storage_unknown: 'px.update.b.storageUnknown',
  storage_too_low: 'px.update.b.storageLow',
} satisfies Partial<Record<PixelUpdateBlockerCode, WebMessageKey>>;

const WARNING: Record<PixelUpdateWarningCode, WebMessageKey> = {
  rooted_update_risk: 'px.update.w.root',
  root_state_unknown: 'px.update.w.rootUnknown',
  charging_paused: 'px.update.w.chargingPaused',
  usb_tether_off: 'px.update.w.tether',
  device_warm: 'px.update.w.warm',
  update_in_progress: 'px.update.w.inProgress',
  reboot_required_by_owner: 'px.update.w.reboot',
  auto_update_enabled: 'px.update.w.auto',
};

const CHECK_TONE: Record<PixelPreflightCheckStatus, Tone> = {
  pass: 'ok',
  warn: 'warn',
  block: 'bad',
  unknown: 'mut',
};
const CHECK_WORD: Record<PixelPreflightCheckStatus, WebMessageKey> = {
  pass: 'px.check.pass',
  warn: 'px.check.warn',
  block: 'px.check.block',
  unknown: 'px.unknown',
};

type Opened = { verified: 'confirmed' | 'unconfirmed' } | null;

export function UpdateTool({ ctl, engine, showScreen }: ToolProps) {
  const { t, tag } = useWebI18n();
  const [pre, setPre] = useState<PixelUpdatePreflight | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asking, setAsking] = useState(false);
  const [ack, setAck] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened>(null);
  const [when, setWhen] = useState(() => nextQuarterHour(new Date()));
  const [reminder, setReminder] = useState<'saved' | WebMessageKey | null>(null);
  const busy = ctl.task?.kind === 'update_preflight';

  const check = async () => {
    setError(null);
    try {
      setPre(
        await ctl.run('update_preflight', (s, signal) => s.maintenance.preflightAndroidUpdate({ signal })),
      );
    } catch (e) {
      setError(e);
    }
  };

  const waiting = useReadOnOpen(ctl, 'update_preflight', () => void check());

  const root = pre?.checks.rootRisk.status ?? 'unknown';
  const needsAck = root !== 'not_detected';

  const openScreen = async () => {
    setOpening(true);
    setOpenError(null);
    try {
      const r = await ctl.run('update_open', (s, signal) =>
        s.maintenance.openAndroidUpdateScreen({
          confirmed: true,
          acknowledgedRootRisk: needsAck ? ack : false,
          signal,
        }),
      );
      setPre(r.preflight);
      setOpened(r.opened ? { verified: r.verified } : null);
      setAsking(false);
      if (!r.opened) setOpenError(t('px.update.notOpened'));
    } catch (e) {
      setOpenError(t(errorKey(e)));
    } finally {
      setOpening(false);
    }
  };

  const saveReminder = () => {
    setReminder(null);
    const u = pre?.update;
    try {
      const file = engine.buildReminder({
        startAt: new Date(when),
        summary: t('px.update.reminderTitle'),
        description: t('px.update.reminderBody'),
        osFacts: {
          androidRelease: u?.androidRelease ?? null,
          securityPatch: u?.securityPatch ?? null,
          activeSlot: u?.activeSlot ?? null,
          rootedRisk: root !== 'not_detected',
        },
      });
      saveBlob(new Blob([file.content], { type: file.mimeType }), file.fileName);
      setReminder('saved');
    } catch (e) {
      setReminder(errorKey(e));
    }
  };

  const c = pre?.checks;
  const u = pre?.update;
  const rows: { key: string; label: string; status: PixelPreflightCheckStatus; detail: string | null }[] = c
    ? [
        {
          key: 'power',
          label: t('px.update.power'),
          status: c.powerAndUsb.status,
          detail: c.powerAndUsb.usbConnected ? t('px.update.usbIn') : null,
        },
        {
          key: 'battery',
          label: t('px.update.battery'),
          status: c.battery.status,
          detail:
            c.battery.percent === null
              ? null
              : t('px.update.batteryNeeds', { now: c.battery.percent, min: c.battery.minRequiredPercent }),
        },
        {
          key: 'storage',
          label: t('px.update.storage'),
          status: c.storage.status,
          detail:
            c.storage.freeMb === null
              ? null
              : t('px.update.storageFree', {
                  free: sizeOf(c.storage.freeMb * 1024 * 1024, tag) ?? '',
                  min: sizeOf(c.storage.minRequiredFreeMb * 1024 * 1024, tag) ?? '',
                }),
        },
        {
          key: 'line',
          label: t('px.update.line'),
          status: c.lineAndBackup.status,
          detail: c.lineAndBackup.status === 'pass' ? t('px.update.lineFree') : null,
        },
        {
          key: 'root',
          label: t('px.update.root'),
          status: root === 'elevated' ? 'warn' : root === 'not_detected' ? 'pass' : 'unknown',
          detail: root === 'elevated' ? t('px.update.rootUsed') : null,
        },
      ]
    : [];

  return (
    <section className={styles.tool} aria-labelledby="px-update-title">
      <ToolHead id="px-update-title" title={t('px.update.title')} meta={t('px.update.meta')}>
        <Button
          size="sm"
          iconStart={<Icon icon={RefreshCw} size={14} />}
          onClick={() => void check()}
          disabled={!!ctl.task}
        >
          {t('px.checkAgain')}
        </Button>
      </ToolHead>
      <ErrorNote error={error} />
      {(busy || waiting) && !pre ? <Working>{t('px.update.checking')}</Working> : null}
      {u ? (
        <Facts
          label={t('px.update.title')}
          items={[
            { key: 'android', label: t('px.update.android'), value: u.androidRelease },
            { key: 'patch', label: t('px.update.patch'), value: u.securityPatch },
            {
              key: 'status',
              label: t('px.update.status'),
              value:
                u.status === 'downloading' && u.progressPercent !== null
                  ? `${t(STATUS[u.status])} · ${u.progressPercent} %`
                  : t(STATUS[u.status]),
              tone: u.status === 'error' || u.status === 'rolling_back' ? 'bad' : undefined,
            },
            {
              key: 'auto',
              label: t('px.update.auto'),
              value: u.autoUpdateDisabled === null ? null : u.autoUpdateDisabled ? t('px.off') : t('px.on'),
            },
          ]}
        />
      ) : null}
      {rows.length ? (
        <ul className={styles.checks} aria-label={t('px.update.checks')}>
          {rows.map((r) => (
            <li key={r.key} className={styles.checkRow}>
              <span className={styles.checkName}>{r.label}</span>
              {r.detail ? <span className={styles.checkDetail}>{r.detail}</span> : null}
              <Badge tone={CHECK_TONE[r.status]}>{t(CHECK_WORD[r.status])}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {pre?.blockers.length ? (
        <Note tone="bad">
          <b>{t('px.update.blockedLead')}</b>
          <ul className={styles.reasons}>
            {pre.blockers.map((b) => (
              <li key={b}>{t(BLOCKER[b] ?? 'px.err.generic')}</li>
            ))}
          </ul>
        </Note>
      ) : null}
      {pre?.warnings.length ? (
        <Note tone="warn">
          <ul className={styles.reasons}>
            {pre.warnings.map((w) => (
              <li key={w}>{t(WARNING[w])}</li>
            ))}
          </ul>
        </Note>
      ) : null}
      {opened ? (
        <Note
          tone={opened.verified === 'confirmed' ? 'ok' : 'warn'}
          action={
            <Button size="sm" iconStart={<Icon icon={MonitorSmartphone} size={14} />} onClick={showScreen}>
              {t('px.showScreen')}
            </Button>
          }
        >
          {opened.verified === 'confirmed' ? t('px.update.opened') : t('px.update.openedUnsure')}
        </Note>
      ) : null}
      <div className={styles.actRow}>
        <Button
          variant="primary"
          disabled={!pre?.canOpenUpdateScreen || !!ctl.task}
          onClick={() => {
            setAck(false);
            setOpenError(null);
            setAsking(true);
          }}
        >
          {t('px.update.open')}
        </Button>
        {pre && !pre.canOpenUpdateScreen ? (
          <span className={styles.quietInline}>{t('px.update.notNow')}</span>
        ) : null}
      </div>

      <div className={styles.subBlock}>
        <h4>{t('px.update.planTitle')}</h4>
        <p className={styles.quiet}>{t('px.update.planLead')}</p>
        <div className={styles.inlineForm}>
          <label className={styles.fieldLabel}>
            <span>{t('px.update.when')}</span>
            <input
              type="datetime-local"
              className={styles.input}
              value={when}
              onChange={(e) => setWhen(e.target.value)}
            />
          </label>
          <Button iconStart={<Icon icon={CalendarPlus} size={14} />} onClick={saveReminder} disabled={!when}>
            {t('px.update.saveReminder')}
          </Button>
        </div>
        {reminder === 'saved' ? <p className={styles.okLine}>{t('px.update.reminderSaved')}</p> : null}
        {reminder && reminder !== 'saved' ? (
          <p className={styles.badLine} role="alert">
            {t(reminder)}
          </p>
        ) : null}
      </div>

      <ConfirmDialog
        open={asking}
        title={t('px.update.confirmTitle')}
        body={t('px.update.confirmBody')}
        confirm={t('px.update.confirm')}
        busy={opening}
        error={openError}
        onConfirm={() => {
          if (needsAck && !ack) setOpenError(t('px.update.ackNeeded'));
          else void openScreen();
        }}
        onClose={() => setAsking(false)}
      >
        {needsAck ? (
          <label className={styles.ack}>
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <span>{root === 'elevated' ? t('px.update.ackRoot') : t('px.update.ackUnknown')}</span>
          </label>
        ) : null}
      </ConfirmDialog>
    </section>
  );
}
