import {
  formatHouseCause,
  formatHouseError,
  formatHouseHvacMode,
  formatHouseName,
  formatHousePower,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseTemp,
} from '@whombat/client/house';
import {
  useHouseAct,
  useHouseDevicePages,
  useHouseRoomWatch,
  useHouseTapState,
} from '@whombat/client/house/react';
import type { HouseWatchReporter } from '@whombat/client/session';
import type { ProjectedHouseCapability, ProjectedHouseDevice } from '@whombat/core';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './House.module.css';
import { BackGlyph, CloseGlyph, HouseGlyph } from './HouseIcons';

export interface HouseRoomSheetProps {
  burrow: string;
  roomId: string;
  groupName?: string | undefined;
  assistantName: string;
  meName?: string | null;
  reporter: HouseWatchReporter | null;
  onClose: () => void;
  onToast: (message: string) => void;
}

function formatReadingValue(cap: ProjectedHouseCapability, locale: string): string {
  const s = cap.state;
  if (!cap.available) return formatHouseStatus({ kind: 'unavailable' }, locale);
  if (s.temperature != null) {
    return formatHouseTemp(s.temperature, cap.meta.unit === '°F' ? 'F' : 'C');
  }
  if (s.powerW != null) return formatHousePower(s.powerW);
  if (typeof s.value === 'number') {
    return formatHouseStatus(
      { kind: 'reading', value: s.value, ...(s.unit ? { unit: s.unit } : {}) },
      locale,
    );
  }
  if (typeof s.value === 'string' && s.value.trim()) return s.value;
  if (typeof s.value === 'boolean') {
    return formatHouseStatus({ kind: s.value ? 'on' : 'off' }, locale);
  }
  if (s.on != null) return formatHouseStatus({ kind: s.on ? 'on' : 'off' }, locale);
  return formatHouseStatus({ kind: 'unavailable' }, locale);
}

export function HouseDeviceDetailView({
  burrow,
  deviceId,
  onBack,
  onClose,
}: {
  burrow: string;
  deviceId: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const detail = useHouseDevicePages(burrow, deviceId);
  const name = detail.device
    ? formatHouseName(detail.device.name, detail.device.nameKey, detail.device.nameNumber, null, locale)
    : t('house.moreDetail');

  return (
    <>
      <div className={styles.shd}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSq)}
          onClick={onBack}
          aria-label={t('house.device.backToRoom')}
        >
          <BackGlyph size={18} strokeWidth={1.8} />
        </button>
        <div>
          <h2>{name}</h2>
          <small>{t('house.device.count', { count: detail.totalReadings })}</small>
        </div>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSq, styles.shdEnd)}
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <CloseGlyph size={18} strokeWidth={1.8} />
        </button>
      </div>
      <div className={styles.sbd}>
        <h3>{t('house.device.allReadings')}</h3>
        {detail.isLoading ? (
          <p className={styles.hint}>{t('common.loading')}</p>
        ) : (
          detail.allReadings.map((cap) => (
            <div key={cap.id} className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale)}</b>
                {cap.meta.deviceClass ? <small>{cap.meta.deviceClass}</small> : null}
              </div>
              <div className={styles.ctlEnd}>
                <span className={styles.val}>{formatReadingValue(cap, locale)}</span>
              </div>
            </div>
          ))
        )}
        {detail.hasMore ? (
          <div className={styles.fieldRow}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              onClick={detail.more}
              disabled={detail.isFetching}
            >
              {t('house.showMore')}
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

export function HouseRoomSheet({
  burrow,
  roomId,
  groupName,
  assistantName,
  meName,
  reporter,
  onClose,
  onToast,
}: HouseRoomSheetProps) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const roomQuery = useHouseRoomWatch(burrow, roomId, reporter);
  const act = useHouseAct(burrow);
  const taps = useHouseTapState();
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (detailDeviceId) setDetailDeviceId(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailDeviceId, onClose]);

  const room = roomQuery.room;
  const downSource = roomQuery.sourcesNotAnswering[0] ?? null;
  const downWords = downSource ? formatHouseSourceNotAnswering(downSource, locale) : null;
  const stale = Boolean(room?.stale || downSource);

  type CapEntry = { device: ProjectedHouseDevice; cap: ProjectedHouseCapability };
  const lights: CapEntry[] = [];
  const covers: CapEntry[] = [];
  const climates: CapEntry[] = [];
  const controls: CapEntry[] = [];
  const readings: CapEntry[] = [];

  for (const device of roomQuery.devices) {
    for (const cap of device.capabilities) {
      if (cap.kind === 'light') lights.push({ device, cap });
      else if (cap.kind === 'cover' && !cap.meta.doorKind) covers.push({ device, cap });
      else if (cap.kind === 'climate') climates.push({ device, cap });
      else if (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'button') {
        controls.push({ device, cap });
      } else if (
        cap.kind === 'sensor' ||
        cap.kind === 'energy' ||
        cap.kind === 'valve' ||
        cap.kind === 'binary'
      ) {
        readings.push({ device, cap });
      }
    }
  }

  const runAction = async (
    key: string,
    optimistic: unknown,
    payload: Parameters<typeof act.mutateAsync>[0],
  ) => {
    const res = await taps.run(key, optimistic, () => act.mutateAsync(payload));
    if (res && res.outcome !== 'done') {
      onToast(
        formatHouseError(
          res.errorCode ?? (res.outcome === 'not_confirmed' ? 'not_confirmed' : 'failed'),
          locale,
        ),
      );
    }
  };

  const subtitleParts = [
    groupName,
    room?.temperature != null ? formatHouseTemp(room.temperature, room.tempUnit, { decimals: 1 }) : null,
    downWords?.lastHeard,
  ].filter(Boolean);

  const devicesWithExtra = roomQuery.devices.filter((d) => d.extraReadingCount > 0);

  return (
    <>
      <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
      <div
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={room?.name ?? t('house.rooms')}
      >
        {detailDeviceId ? (
          <HouseDeviceDetailView
            burrow={burrow}
            deviceId={detailDeviceId}
            onBack={() => setDetailDeviceId(null)}
            onClose={onClose}
          />
        ) : (
          <>
            <div className={styles.shd}>
              <span className={styles.shdIc}>
                <HouseGlyph name={room?.icon} size={20} />
              </span>
              <div>
                <h2>{room?.name ?? '…'}</h2>
                {subtitleParts.length > 0 ? <small>{subtitleParts.join(' · ')}</small> : null}
              </div>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSq, styles.shdEnd)}
                onClick={onClose}
                aria-label={t('common.close')}
              >
                <CloseGlyph size={18} strokeWidth={1.8} />
              </button>
            </div>
            <div className={cx(styles.sbd, stale && styles.stale)}>
              {roomQuery.isLoading && !room ? <p className={styles.hint}>{t('common.loading')}</p> : null}

              {lights.length > 0 ? (
                <>
                  <h3>{t('house.room.lights')}</h3>
                  {lights.map(({ device, cap }) => {
                    const tap = taps.entries[cap.id];
                    const isOn =
                      typeof tap?.optimistic === 'boolean' ? tap.optimistic : Boolean(cap.state.on);
                    const whyText = formatHouseCause(cap.state.cause, cap.state.lastChanged, isOn, locale, {
                      meName,
                    });
                    const label = formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale);
                    const canToggle = cap.canAct && cap.available && !cap.state.stale && !stale;
                    return (
                      <div key={cap.id} className={styles.ctl}>
                        <div className={styles.ctlTx}>
                          <b>{label}</b>
                          <small className={cx(isOn && styles.why)}>
                            {tap?.pending ? t('common.loading') : whyText}
                          </small>
                        </div>
                        {canToggle ? (
                          <div className={styles.ctlEnd}>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isOn}
                              aria-label={label}
                              className={styles.sw}
                              onClick={() =>
                                void runAction(cap.id, !isOn, {
                                  deviceId: device.id,
                                  capabilityId: cap.id,
                                  action: { kind: isOn ? 'turn_off' : 'turn_on' },
                                })
                              }
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              ) : null}

              {covers.length > 0 ? (
                <>
                  <h3>{t('house.room.blinds')}</h3>
                  {covers.map(({ device, cap }) => {
                    const label = formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale);
                    const stateText = formatHouseStatus(
                      {
                        kind: 'cover',
                        state: cap.state.coverState ?? 'open',
                        ...(cap.state.position != null ? { position: cap.state.position } : {}),
                      },
                      locale,
                    );
                    const canMove = cap.canAct && cap.available && !cap.state.stale && !stale;
                    const tap = taps.entries[cap.id];
                    return (
                      <div key={cap.id} className={styles.ctl}>
                        <div className={styles.ctlTx}>
                          <b>{label}</b>
                          <small>{tap?.pending ? t('common.loading') : stateText}</small>
                        </div>
                        {canMove ? (
                          <div className={styles.ctlEnd}>
                            <button
                              type="button"
                              className={cx(styles.btn, styles.btnSm)}
                              onClick={() =>
                                void runAction(cap.id, 'closed', {
                                  deviceId: device.id,
                                  capabilityId: cap.id,
                                  action: { kind: 'set_cover', command: 'close' },
                                })
                              }
                            >
                              {t('house.room.closeBlind')}
                            </button>
                            {cap.meta.supportsStop !== false ? (
                              <button
                                type="button"
                                className={cx(styles.btn, styles.btnSm)}
                                onClick={() =>
                                  void runAction(cap.id, 'stopped', {
                                    deviceId: device.id,
                                    capabilityId: cap.id,
                                    action: { kind: 'set_cover', command: 'stop' },
                                  })
                                }
                              >
                                {t('house.room.stopBlind')}
                              </button>
                            ) : null}
                            {cap.state.coverState === 'closed' ? (
                              <button
                                type="button"
                                className={cx(styles.btn, styles.btnSm)}
                                onClick={() =>
                                  void runAction(cap.id, 'open', {
                                    deviceId: device.id,
                                    capabilityId: cap.id,
                                    action: { kind: 'set_cover', command: 'open' },
                                  })
                                }
                              >
                                {t('house.room.openBlind')}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              ) : null}

              {climates.length > 0 ? (
                <>
                  <h3>{t('house.room.temperature')}</h3>
                  {climates.map(({ device, cap }) => {
                    const tap = taps.entries[cap.id];
                    const unit = cap.meta.unit === '°F' ? 'F' : 'C';
                    const step = cap.meta.step ?? (unit === 'F' ? 1 : 0.5);
                    const min = cap.climateLimits?.minTemp ?? cap.meta.min ?? 5;
                    const max = cap.climateLimits?.maxTemp ?? cap.meta.max ?? 30;
                    const current = cap.state.temperature ?? room?.temperature ?? null;
                    const target =
                      typeof tap?.optimistic === 'number'
                        ? tap.optimistic
                        : (cap.state.targetTemp ?? current ?? 20);
                    const canStep = cap.canAct && cap.available && !cap.state.stale && !stale;
                    const canMode = cap.canActMode && cap.available && !cap.state.stale && !stale;
                    const modes = cap.meta.hvacModes ?? [];
                    const line = formatHouseStatus(
                      {
                        kind: 'climate',
                        ...(cap.state.hvacAction ? { action: cap.state.hvacAction } : {}),
                        ...(current != null ? { temperature: current } : {}),
                        targetTemp: target,
                        unit,
                      },
                      locale,
                    );
                    const stepTemp = (delta: number) => {
                      const next = Math.round((target + delta) * 10) / 10;
                      if (next < min || next > max) return;
                      void runAction(cap.id, next, {
                        deviceId: device.id,
                        capabilityId: cap.id,
                        action: { kind: 'set_temperature', temperature: next },
                      });
                    };
                    return (
                      <div key={cap.id}>
                        <div className={styles.ctl}>
                          <div className={styles.ctlTx}>
                            <b>{line}</b>
                            {cap.state.hvacMode ? (
                              <small>{formatHouseHvacMode(cap.state.hvacMode, locale)}</small>
                            ) : null}
                          </div>
                          {canStep ? (
                            <div className={styles.ctlEnd}>
                              <span className={styles.stepper}>
                                <button
                                  type="button"
                                  aria-label={t('house.room.lowerTemp')}
                                  disabled={target <= min}
                                  onClick={() => stepTemp(-step)}
                                >
                                  −
                                </button>
                                <b>{formatHouseTemp(target, unit, { decimals: 1 })}</b>
                                <button
                                  type="button"
                                  aria-label={t('house.room.raiseTemp')}
                                  disabled={target >= max}
                                  onClick={() => stepTemp(step)}
                                >
                                  +
                                </button>
                              </span>
                            </div>
                          ) : null}
                        </div>
                        {canMode && modes.length > 1 ? (
                          <div className={styles.ctl}>
                            <div className={styles.ctlTx}>
                              <b>{t('house.room.mode')}</b>
                            </div>
                            <div className={styles.ctlEnd}>
                              <select
                                className={styles.select}
                                aria-label={t('house.room.mode')}
                                value={cap.state.hvacMode ?? modes[0]}
                                onChange={(e) =>
                                  void runAction(`${cap.id}:mode`, e.target.value, {
                                    deviceId: device.id,
                                    capabilityId: cap.id,
                                    action: { kind: 'set_climate_mode', mode: e.target.value },
                                  })
                                }
                              >
                                {modes.map((mode) => (
                                  <option key={mode} value={mode}>
                                    {formatHouseHvacMode(mode, locale)}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              ) : null}

              {controls.length > 0 ? (
                <>
                  <h3>{t('house.room.controls')}</h3>
                  {controls.map(({ device, cap }) => {
                    const tap = taps.entries[cap.id];
                    const label = formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale);
                    const isOn =
                      typeof tap?.optimistic === 'boolean' ? tap.optimistic : Boolean(cap.state.on);
                    const canDo = cap.canAct && cap.available && !cap.state.stale && !stale;
                    return (
                      <div key={cap.id} className={styles.ctl}>
                        <div className={styles.ctlTx}>
                          <b>{label}</b>
                          <small>
                            {tap?.pending ? t('common.loading') : formatReadingValue(cap, locale)}
                          </small>
                        </div>
                        {canDo ? (
                          <div className={styles.ctlEnd}>
                            {cap.kind === 'button' ? (
                              <button
                                type="button"
                                className={cx(styles.btn, styles.btnSm)}
                                onClick={() =>
                                  void runAction(cap.id, true, {
                                    deviceId: device.id,
                                    capabilityId: cap.id,
                                    action: { kind: 'press' },
                                  })
                                }
                              >
                                {t('house.setup.whatButton')}
                              </button>
                            ) : (
                              <button
                                type="button"
                                role="switch"
                                aria-checked={isOn}
                                aria-label={label}
                                className={styles.sw}
                                onClick={() =>
                                  void runAction(cap.id, !isOn, {
                                    deviceId: device.id,
                                    capabilityId: cap.id,
                                    action: { kind: isOn ? 'turn_off' : 'turn_on' },
                                  })
                                }
                              />
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              ) : null}

              {readings.length > 0 ? (
                <>
                  <h3>{t('house.room.readings')}</h3>
                  {readings.map(({ device, cap }) => {
                    const label = formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale);
                    return (
                      <div key={cap.id} className={styles.ctl}>
                        <div className={styles.ctlTx}>
                          <b>{formatReadingValue(cap, locale)}</b>
                          <small>{label}</small>
                        </div>
                        {device.extraReadingCount > 0 ? (
                          <div className={styles.ctlEnd}>
                            <button
                              type="button"
                              className={cx(styles.btn, styles.btnSm)}
                              onClick={() => setDetailDeviceId(device.id)}
                            >
                              {t('house.moreDetail')}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              ) : null}

              {devicesWithExtra.length > 0 && readings.length === 0 ? (
                <div className={styles.fieldRow}>
                  {devicesWithExtra.map((dev) => (
                    <button
                      key={dev.id}
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      onClick={() => setDetailDeviceId(dev.id)}
                    >
                      {formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale)} ·{' '}
                      {t('house.moreDetail')}
                    </button>
                  ))}
                </div>
              ) : null}

              {roomQuery.hasMore ? (
                <div className={styles.fieldRow}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={roomQuery.more}
                    disabled={roomQuery.isFetching}
                  >
                    {t('house.showMore')}
                  </button>
                </div>
              ) : null}

              {!roomQuery.isLoading &&
              lights.length === 0 &&
              covers.length === 0 &&
              climates.length === 0 &&
              controls.length === 0 &&
              readings.length === 0 ? (
                <p className={styles.hint}>{t('house.room.empty')}</p>
              ) : null}

              {room && !stale ? (
                <AppLink href="/chat" className={styles.asknote}>
                  <span className={styles.dusty} data-avatar="" aria-hidden="true">
                    {assistantName.charAt(0).toUpperCase()}
                  </span>
                  <span>{t('house.room.askNote', { name: assistantName, room: room.name })}</span>
                </AppLink>
              ) : null}
            </div>
          </>
        )}
      </div>
    </>
  );
}
