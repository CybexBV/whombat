/**
 * A hardware check read from Android now: temperatures, the battery, USB, the display, the modem and SIM, sound,
 * sensors and storage wear. It only reads. Anything Android couldn't say stays unknown, never fine.
 */
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { ErrorNote, Facts, Note, type Tone, ToolHead, Working } from './bits';
import type { PixelHardwareCheckResult, PixelHardwareFindingCode } from './maintenance';
import { deciC } from './model';
import styles from './Pixel.module.css';
import type { ToolProps } from './toolProps';
import { useReadOnOpen } from './usePixelSession';

const FINDING: Record<PixelHardwareFindingCode, WebMessageKey> = {
  thermal_warning: 'px.hw.f.warm',
  thermal_critical: 'px.hw.f.hot',
  usb_contaminant: 'px.hw.f.usbWet',
  battery_health_fault: 'px.hw.f.battery',
  low_usb_charging_power: 'px.hw.f.slowCharge',
  storage_wear_high: 'px.hw.f.wear',
  storage_eol_warning: 'px.hw.f.eol',
  modem_missing: 'px.hw.f.modem',
  sim_not_ready: 'px.hw.f.sim',
  audio_hal_unavailable: 'px.hw.f.audio',
  sensors_unavailable: 'px.hw.f.sensors',
  system_service_failed: 'px.hw.f.service',
  bootloader_unlocked: 'px.hw.f.bootloader',
  incomplete_reading: 'px.hw.f.incomplete',
};

const OVERALL: Record<PixelHardwareCheckResult['overall'], ['ok' | 'warn' | 'bad' | 'info', WebMessageKey]> =
  {
    healthy: ['ok', 'px.hw.o.healthy'],
    attention: ['warn', 'px.hw.o.attention'],
    critical: ['bad', 'px.hw.o.critical'],
    partial: ['info', 'px.hw.o.partial'],
  };

const CHARGE: Record<PixelHardwareCheckResult['battery']['charge'], WebMessageKey> = {
  charging: 'px.hw.c.charging',
  full: 'px.hw.c.full',
  paused: 'px.hw.c.paused',
  unplugged: 'px.hw.c.unplugged',
  unknown: 'px.unknown',
};

const HEALTH: Record<PixelHardwareCheckResult['battery']['health'], [Tone | undefined, WebMessageKey]> = {
  good: ['ok', 'px.hw.h.good'],
  overheat: ['bad', 'px.hw.h.hot'],
  dead: ['bad', 'px.hw.h.dead'],
  over_voltage: ['bad', 'px.hw.h.voltage'],
  cold: ['warn', 'px.hw.h.cold'],
  failure: ['bad', 'px.hw.h.failure'],
  unknown: [undefined, 'px.unknown'],
};

const SPEED: Record<PixelHardwareCheckResult['usb']['linkSpeed'], WebMessageKey | null> = {
  super_speed_plus: 'px.hw.s.10g',
  super_speed: 'px.hw.s.5g',
  high_speed: 'px.hw.s.480m',
  full_speed: 'px.hw.s.12m',
  low_speed: 'px.hw.s.low',
  unknown: null,
};

const DISPLAY: Record<PixelHardwareCheckResult['display']['state'], WebMessageKey> = {
  on: 'px.on',
  off: 'px.off',
  doze: 'px.hw.d.doze',
  doze_suspend: 'px.hw.d.doze',
  unknown: 'px.unknown',
};

export function HardwareTool({ ctl }: ToolProps) {
  const { t, locale } = useWebI18n();
  const [r, setR] = useState<PixelHardwareCheckResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const busy = ctl.task?.kind === 'hardware';

  const load = async () => {
    setError(null);
    try {
      setR(await ctl.run('hardware', (s, signal) => s.maintenance.readHardwareCheck({ signal })));
    } catch (e) {
      setError(e);
    }
  };

  const waiting = useReadOnOpen(ctl, 'hardware', () => void load());

  const yesNo = (v: boolean | null) => (v === null ? null : v ? t('px.yes') : t('px.no'));
  const num = (v: number | null, unit = '') => (v === null ? null : `${v.toLocaleString(locale)}${unit}`);
  const temp = (v: number | null) => deciC(v, locale);

  return (
    <section className={styles.tool} aria-labelledby="px-hw-title">
      <ToolHead id="px-hw-title" title={t('px.hw.title')} meta={t('px.hw.meta')}>
        <Button
          size="sm"
          iconStart={<Icon icon={RefreshCw} size={14} />}
          onClick={() => void load()}
          disabled={!!ctl.task}
        >
          {t('px.checkAgain')}
        </Button>
      </ToolHead>
      <ErrorNote error={error} />
      {(busy || waiting) && !r ? <Working>{t('px.hw.reading')}</Working> : null}
      {r ? (
        <>
          <Note tone={OVERALL[r.overall][0]}>
            {t(OVERALL[r.overall][1])}
            {r.findings.length ? (
              <ul className={styles.reasons}>
                {r.findings.map((f) => (
                  <li key={f}>{t(FINDING[f])}</li>
                ))}
              </ul>
            ) : null}
          </Note>
          <HwGroup title={t('px.hw.temps')}>
            <Facts
              items={[
                { key: 'skin', label: t('px.hw.skin'), value: temp(r.thermal.skinDeciC) },
                { key: 'cpu', label: t('px.hw.cpu'), value: temp(r.thermal.cpuDeciC) },
                { key: 'battery', label: t('px.hw.batteryTemp'), value: temp(r.thermal.batteryDeciC) },
                { key: 'usb', label: t('px.hw.usbPort'), value: temp(r.thermal.usbPortDeciC) },
                { key: 'modem', label: t('px.hw.modemTemp'), value: temp(r.thermal.modemDeciC) },
              ]}
            />
          </HwGroup>
          <HwGroup title={t('px.hw.battery')}>
            <Facts
              items={[
                { key: 'pct', label: t('px.hw.charge'), value: num(r.battery.percent, ' %') },
                { key: 'state', label: t('px.hw.charging'), value: t(CHARGE[r.battery.charge]) },
                {
                  key: 'health',
                  label: t('px.hw.health'),
                  value: t(HEALTH[r.battery.health][1]),
                  tone: HEALTH[r.battery.health][0],
                },
                { key: 'capacity', label: t('px.hw.capacity'), value: num(r.battery.capacityPercent, ' %') },
                { key: 'cycles', label: t('px.hw.cycles'), value: num(r.battery.cycles) },
                {
                  key: 'volt',
                  label: t('px.hw.voltage'),
                  value:
                    r.battery.voltageMv === null
                      ? null
                      : `${(r.battery.voltageMv / 1000).toLocaleString(locale, { maximumFractionDigits: 2 })} V`,
                },
              ]}
            />
          </HwGroup>
          <HwGroup title={t('px.hw.usbAndScreen')}>
            <Facts
              items={[
                {
                  key: 'usb',
                  label: t('px.hw.usb'),
                  value: yesNo(r.usb.connected),
                  tone: r.usb.connected === false ? 'bad' : undefined,
                },
                {
                  key: 'speed',
                  label: t('px.hw.speed'),
                  value: SPEED[r.usb.linkSpeed] ? t(SPEED[r.usb.linkSpeed] as WebMessageKey) : null,
                },
                {
                  key: 'wet',
                  label: t('px.hw.wet'),
                  value: yesNo(r.usb.contaminant),
                  tone: r.usb.contaminant ? 'bad' : undefined,
                },
                { key: 'display', label: t('px.hw.display'), value: t(DISPLAY[r.display.state]) },
                { key: 'hz', label: t('px.hw.refresh'), value: num(r.display.refreshRateHz, ' Hz') },
              ]}
            />
          </HwGroup>
          <HwGroup title={t('px.hw.radio')}>
            <Facts
              items={[
                {
                  key: 'modem',
                  label: t('px.hw.modem'),
                  value: yesNo(r.radioAndAudio.modemPresent),
                  tone: r.radioAndAudio.modemPresent === false ? 'bad' : undefined,
                },
                {
                  key: 'sim',
                  label: t('px.hw.sim'),
                  value:
                    r.radioAndAudio.simSlotsReady === null || r.radioAndAudio.simSlotsPresent === null
                      ? null
                      : t('px.hw.simReady', {
                          ready: r.radioAndAudio.simSlotsReady,
                          total: r.radioAndAudio.simSlotsPresent,
                        }),
                  tone: r.radioAndAudio.simSlotsReady === 0 ? 'bad' : undefined,
                },
                { key: 'audio', label: t('px.hw.audio'), value: yesNo(r.radioAndAudio.audioHalOk) },
                { key: 'mic', label: t('px.hw.micMuted'), value: yesNo(r.radioAndAudio.micMuted) },
                { key: 'sensors', label: t('px.hw.sensors'), value: yesNo(r.platform.sensorsOk) },
                { key: 'wear', label: t('px.hw.wear'), value: num(r.platform.storageWearPercent, ' %') },
                {
                  key: 'boot',
                  label: t('px.hw.bootloader'),
                  value:
                    r.platform.bootloaderLocked === null
                      ? null
                      : r.platform.bootloaderLocked
                        ? t('px.hw.locked')
                        : t('px.hw.unlocked'),
                },
              ]}
            />
          </HwGroup>
        </>
      ) : null}
    </section>
  );
}

function HwGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={styles.subBlock}>
      <h4>{title}</h4>
      {children}
    </div>
  );
}
