/**
 * Why Link Gateway might not be working, read from Android: whether it is installed, on and running, the permissions it
 * needs, battery limits on it, and USB. Each next step leads where it can be done: the signed repair, or Link
 * Gateway's own Android screen opened on the Pixel at the owner's word (the owner changes things there). While the
 * Gateway is stopped this only reads; the repair is the one thing the offline approval allows.
 */
import { ExternalLink, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { ConfirmDialog } from '../parts';
import { Badge, ErrorNote, Facts, Note, type Tone, ToolHead, Working } from './bits';
import type {
  PixelDebugRecoveryStatus,
  PixelGatewayPermissionName,
  PixelGatewayPermissionState,
  PixelGatewayScreen,
  PixelRecoveryStepCode,
} from './maintenance';
import styles from './Pixel.module.css';
import type { ToolProps } from './toolProps';
import { useReadOnOpen } from './usePixelSession';
import { errorKey } from './words';

const PERMISSION: Record<PixelGatewayPermissionName, WebMessageKey> = {
  read_phone_state: 'px.perm.n.phoneState',
  read_phone_numbers: 'px.perm.n.numbers',
  call_phone: 'px.perm.n.call',
  answer_phone_calls: 'px.perm.n.answer',
  read_call_log: 'px.perm.n.callLog',
  send_sms: 'px.perm.n.sendSms',
  receive_sms: 'px.perm.n.receiveSms',
  read_sms: 'px.perm.n.readSms',
  record_audio: 'px.perm.n.mic',
  post_notifications: 'px.perm.n.notifications',
  receive_mms: 'px.perm.n.mms',
  read_contacts: 'px.perm.n.contacts',
  access_fine_location: 'px.perm.n.precise',
  access_coarse_location: 'px.perm.n.location',
  bluetooth_connect: 'px.perm.n.nearby',
};

const STATE: Record<PixelGatewayPermissionState, WebMessageKey> = {
  granted: 'px.perm.s.granted',
  denied: 'px.perm.s.denied',
  not_requested: 'px.perm.s.notAsked',
  unknown: 'px.unknown',
};

const SCREEN: Record<PixelGatewayScreen, WebMessageKey> = {
  app_permissions: 'px.perm.screen.permissions',
  battery_optimization: 'px.perm.screen.battery',
  app_notifications: 'px.perm.screen.notifications',
  app_details: 'px.perm.screen.details',
};

type StepAct = { kind: 'screen'; screen: PixelGatewayScreen } | { kind: 'repair' } | null;

const STEPS: Record<Exclude<PixelRecoveryStepCode, 'none'>, [WebMessageKey, StepAct]> = {
  wait_for_boot: ['px.perm.step.boot', null],
  unlock_phone: ['px.perm.step.unlock', null],
  reinstall_gateway: ['px.perm.step.reinstall', { kind: 'repair' }],
  enable_gateway: ['px.perm.step.enable', { kind: 'screen', screen: 'app_details' }],
  wait_for_call: ['px.perm.step.call', null],
  grant_gateway_permissions: ['px.perm.step.grant', { kind: 'screen', screen: 'app_permissions' }],
  disable_battery_restrictions: ['px.perm.step.battery', { kind: 'screen', screen: 'battery_optimization' }],
  start_gateway: ['px.perm.step.start', { kind: 'screen', screen: 'app_details' }],
  check_usb_tether: ['px.perm.step.usb', null],
  investigate_crashes: ['px.perm.step.crashes', { kind: 'repair' }],
};

const BATTERY_MODE: Record<
  PixelDebugRecoveryStatus['batteryRestrictions']['mode'],
  [Tone | undefined, WebMessageKey]
> = {
  unrestricted: ['ok', 'px.perm.b.unrestricted'],
  optimized: ['warn', 'px.perm.b.optimized'],
  restricted: ['bad', 'px.perm.b.restricted'],
  unknown: [undefined, 'px.unknown'],
};

function gatewayState(g: PixelDebugRecoveryStatus['gateway']): [Tone | undefined, WebMessageKey] {
  if (g.identity === 'missing' || g.installed === false) return ['bad', 'px.perm.g.missing'];
  if (g.identity === 'mismatch') return ['bad', 'px.perm.g.mismatch'];
  if (g.enabledState.startsWith('disabled')) return ['bad', 'px.perm.g.off'];
  if (g.suspended) return ['bad', 'px.perm.g.suspended'];
  if (g.stopped) return ['warn', 'px.perm.g.stopped'];
  if (g.recoveryServiceRunning) return ['ok', 'px.perm.g.running'];
  if (g.recoveryServiceRunning === false) return ['warn', 'px.perm.g.notRunning'];
  return [undefined, 'px.unknown'];
}

export function PermissionsTool({ ctl, mode, go, showScreen }: ToolProps) {
  const { t } = useWebI18n();
  const [status, setStatus] = useState<PixelDebugRecoveryStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asking, setAsking] = useState<PixelGatewayScreen | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ screen: PixelGatewayScreen; sure: boolean } | null>(null);
  const busy = ctl.task?.kind === 'recovery';
  const canOpen = mode === 'normal';

  const load = async () => {
    setError(null);
    try {
      setStatus(await ctl.run('recovery', (s, signal) => s.maintenance.readDebugRecoveryStatus({ signal })));
    } catch (e) {
      setError(e);
    }
  };

  const waiting = useReadOnOpen(ctl, 'recovery', () => void load());

  const openScreen = async (screen: PixelGatewayScreen) => {
    setOpening(true);
    setOpenError(null);
    try {
      const r = await ctl.run('gateway_screen', (s, signal) =>
        s.maintenance.openGatewayScreen({ screen, confirmed: true, signal }),
      );
      setOpened({ screen, sure: r.verified === 'confirmed' });
      setAsking(null);
    } catch (e) {
      setOpenError(t(errorKey(e)));
    } finally {
      setOpening(false);
    }
  };

  const ask = (screen: PixelGatewayScreen) => {
    setOpenError(null);
    setAsking(screen);
  };

  const g = status?.gateway;
  const [gTone, gWord] = g ? gatewayState(g) : [undefined, 'px.unknown' as WebMessageKey];
  const b = status?.batteryRestrictions;
  const usb = status?.usb;
  const steps = (status?.recommendedSteps ?? []).filter(
    (s): s is Exclude<PixelRecoveryStepCode, 'none'> => s !== 'none',
  );
  const yesNo = (v: boolean | null | undefined) =>
    v === null || v === undefined ? null : v ? t('px.yes') : t('px.no');
  // The ones Link Gateway needs; the others are its own business.
  const perms = (status?.permissions.details ?? []).filter((p) => p.required);

  return (
    <section className={styles.tool} aria-labelledby="px-perm-title">
      <ToolHead id="px-perm-title" title={t('px.perm.title')} meta={t('px.perm.meta')}>
        <Button
          size="sm"
          iconStart={<Icon icon={RefreshCw} size={14} />}
          onClick={() => void load()}
          disabled={!!ctl.task}
        >
          {t('px.checkAgain')}
        </Button>
      </ToolHead>
      {mode === 'offline' ? <Note tone="info">{t('px.perm.offline')}</Note> : null}
      <ErrorNote error={error} />
      {(busy || waiting) && !status ? <Working>{t('px.perm.reading')}</Working> : null}
      {opened ? (
        <Note
          tone={opened.sure ? 'ok' : 'warn'}
          action={
            <Button size="sm" iconStart={<Icon icon={MonitorSmartphone} size={14} />} onClick={showScreen}>
              {t('px.showScreen')}
            </Button>
          }
        >
          {t(opened.sure ? 'px.perm.opened' : 'px.perm.openedUnsure', { screen: t(SCREEN[opened.screen]) })}
        </Note>
      ) : null}
      {status && g ? (
        <>
          {steps.length ? (
            <div className={styles.subBlock}>
              <h4>{t('px.perm.next')}</h4>
              <ol className={styles.steps}>
                {steps.map((code) => {
                  const [word, act] = STEPS[code];
                  return (
                    <li key={code} className={styles.step}>
                      <span>{t(word)}</span>
                      {act?.kind === 'repair' ? (
                        <Button size="sm" onClick={() => go('packages')}>
                          {t('px.perm.toRepair')}
                        </Button>
                      ) : act?.kind === 'screen' && canOpen ? (
                        <Button
                          size="sm"
                          iconStart={<Icon icon={ExternalLink} size={14} />}
                          onClick={() => ask(act.screen)}
                          disabled={!!ctl.task}
                        >
                          {t('px.perm.openOnPixel')}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : (
            <Note tone="ok">{t('px.perm.allGood')}</Note>
          )}
          <Facts
            label={t('px.perm.gateway')}
            items={[
              { key: 'state', label: t('px.perm.gateway'), value: t(gWord), tone: gTone },
              {
                key: 'version',
                label: t('px.perm.version'),
                value: g.versionName
                  ? `${g.versionName}${g.versionCode !== null ? ` (${g.versionCode})` : ''}`
                  : null,
              },
              {
                key: 'crashes',
                label: t('px.perm.crashes'),
                value: g.recentCrashCount === null ? null : String(g.recentCrashCount),
                tone: g.recentCrashCount ? 'warn' : undefined,
              },
              {
                key: 'battery',
                label: t('px.perm.batteryUse'),
                value: b ? t(BATTERY_MODE[b.mode][1]) : null,
                tone: b ? BATTERY_MODE[b.mode][0] : undefined,
              },
              {
                key: 'saver',
                label: t('px.perm.powerSave'),
                value: yesNo(b?.powerSaveMode),
                tone: b?.powerSaveMode ? 'warn' : undefined,
              },
              {
                key: 'data',
                label: t('px.perm.dataSaver'),
                value: yesNo(b?.dataSaverEnabled),
                tone: b?.dataSaverEnabled ? 'warn' : undefined,
              },
              {
                key: 'usb',
                label: t('px.perm.usb'),
                value: yesNo(usb?.connected),
                tone: usb?.connected === false ? 'bad' : undefined,
              },
              {
                key: 'tether',
                label: t('px.perm.tether'),
                value: yesNo(usb?.tetherActive),
              },
            ]}
          />
          <div className={styles.subBlock}>
            <h4>{t('px.perm.permissions')}</h4>
            <ul className={styles.checks} aria-label={t('px.perm.permissions')}>
              {perms.map((p) => {
                const tone: Tone = p.state === 'granted' ? 'ok' : p.state === 'unknown' ? 'mut' : 'bad';
                return (
                  <li key={p.name} className={styles.checkRow}>
                    <span className={styles.checkName}>{t(PERMISSION[p.name])}</span>
                    <Badge tone={tone}>{t(STATE[p.state])}</Badge>
                  </li>
                );
              })}
            </ul>
          </div>
          {canOpen ? (
            <div className={styles.subBlock}>
              <h4>{t('px.perm.screens')}</h4>
              <div className={styles.screenBtns}>
                {(Object.keys(SCREEN) as PixelGatewayScreen[]).map((s) => (
                  <Button
                    key={s}
                    size="sm"
                    iconStart={<Icon icon={ExternalLink} size={14} />}
                    onClick={() => ask(s)}
                    disabled={!!ctl.task}
                  >
                    {t(SCREEN[s])}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title={t('px.perm.confirmTitle', { screen: asking ? t(SCREEN[asking]) : '' })}
        body={t('px.perm.confirmBody')}
        confirm={t('px.perm.confirm')}
        busy={opening}
        error={openError}
        onConfirm={() => asking && void openScreen(asking)}
        onClose={() => setAsking(null)}
      />
    </section>
  );
}
