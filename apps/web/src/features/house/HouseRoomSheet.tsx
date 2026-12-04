import { WhombatAvatar } from '@whombat/avatars/react';
import {
  formatHouseCause,
  formatHouseError,
  formatHouseHvacMode,
  formatHouseName,
  formatHousePower,
  formatHouseReadingRow,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseTemp,
  houseAlertLines,
  houseRoomSheetEmpty,
  houseRoomSheetSections,
  isHouseSetting,
} from '@whombat/client/house';
import {
  useHouseAct,
  useHouseDevicePages,
  useHouseRoomWatch,
  useHouseSceneRunner,
  useHouseTapState,
  useHouseTimeZone,
} from '@whombat/client/house/react';
import {
  houseDeviceFromHomeAssistant,
  houseHistoryAvailable,
  houseReadingHasHistory,
} from '@whombat/client/house-history';
import { useBootstrap, useMyRole, useSessionProtocol } from '@whombat/client/react';
import type { HouseWatchReporter } from '@whombat/client/session';
import type { Principal, ProjectedHouseCapability } from '@whombat/core';
import { Fragment, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import styles from './House.module.css';
import { HouseCapabilityHistoryChart } from './HouseCapabilityHistoryChart';
import { BackGlyph, CloseGlyph, HouseGlyph, RowArrowGlyph } from './HouseIcons';
import { HouseRoomScenes, HouseRoomStills } from './HouseLater';
import later from './HouseLater.module.css';
import { HouseSettingRow } from './HouseSettingRow';
import { MonoFigures } from './MonoFigures';
import { useDialogFocus } from './useDialogFocus';

export interface HouseRoomSheetProps {
  burrow: string;
  roomId: string;
  groupName?: string | undefined;
  assistantName: string;
  agent?: Principal | undefined;
  meName?: string | null;
  reporter: HouseWatchReporter | null;
  /** A member's sheet: no “ask the assistant” note, which is the owner's (members reach the assistant in channels). */
  member?: boolean;
  onClose: () => void;
  onToast: (message: string) => void;
}

function formatReadingValue(cap: ProjectedHouseCapability, locale: string): string {
  const s = cap.state;
  if (!cap.available) return formatHouseStatus({ kind: 'unavailable' }, locale);
  if (s.temperature != null) {
    return formatHouseTemp(s.temperature, cap.meta.unit === '°F' ? 'F' : 'C', { locale });
  }
  if (s.powerW != null) return formatHousePower(s.powerW, { locale });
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
  const historyOn = houseHistoryAvailable(useSessionProtocol());
  const owner = useMyRole(burrow).role === 'owner';
  const houseZone = useHouseTimeZone(burrow);
  const [readingId, setReadingId] = useState<string | null>(null);
  const name = detail.device
    ? formatHouseName(detail.device.name, detail.device.nameKey, detail.device.nameNumber, null, locale)
    : t('house.moreDetail');
  const reading = readingId ? (detail.allReadings.find((c) => c.id === readingId) ?? null) : null;

  // Escape on a reading's page goes back to the device first, before the sheet goes back a page.
  useEffect(() => {
    if (!readingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setReadingId(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [readingId]);

  if (reading && detail.device) {
    const label = formatHouseName(reading.name, reading.nameKey, reading.nameNumber, reading.phase, locale);
    return (
      <>
        <div className={styles.shd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSq)}
            onClick={() => setReadingId(null)}
            aria-label={t('house.device.backToRoom')}
          >
            <BackGlyph size={18} strokeWidth={1.8} />
          </button>
          <div>
            <h2>{label}</h2>
            <small>{name}</small>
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
          <div className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{t('house.technicalNow')}</b>
            </div>
            <div className={styles.ctlEnd}>
              <span className={styles.val}>
                <MonoFigures>{formatReadingValue(reading, locale)}</MonoFigures>
              </span>
            </div>
          </div>
          <HouseCapabilityHistoryChart
            burrow={burrow}
            deviceId={detail.device.id}
            capabilityId={reading.id}
            name={label}
            timeZone={houseZone}
            canImportFromHa={owner && houseDeviceFromHomeAssistant(detail.allReadings)}
          />
        </div>
      </>
    );
  }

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
          detail.allReadings.map((cap) => {
            const label = formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale);
            // A setting (a choice or a number) changes here; everything else is a reading.
            return detail.device && isHouseSetting(cap) ? (
              <HouseSettingRow
                key={cap.id}
                burrow={burrow}
                deviceId={detail.device.id}
                cap={cap}
                label={label}
                locale={locale}
                disabled={detail.sourcesNotAnswering.length > 0}
              />
            ) : historyOn && houseReadingHasHistory(cap) ? (
              // A reading with a history opens its page: the value now, then how it went.
              <button
                key={cap.id}
                type="button"
                className={cx(styles.ctl, styles.ctlRowBtn)}
                data-house-history-row=""
                onClick={() => setReadingId(cap.id)}
              >
                <span className={styles.ctlTx}>
                  <b>{label}</b>
                </span>
                <span className={styles.ctlEnd}>
                  <span className={styles.val}>
                    <MonoFigures>{formatReadingValue(cap, locale)}</MonoFigures>
                  </span>
                  <RowArrowGlyph className={styles.rowArrow} size={16} strokeWidth={1.8} aria-hidden="true" />
                </span>
              </button>
            ) : (
              <div key={cap.id} className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{label}</b>
                </div>
                <div className={styles.ctlEnd}>
                  <span className={styles.val}>
                    <MonoFigures>{formatReadingValue(cap, locale)}</MonoFigures>
                  </span>
                </div>
              </div>
            );
          })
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
  agent,
  meName,
  reporter,
  member = false,
  onClose,
  onToast,
}: HouseRoomSheetProps) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const roomQuery = useHouseRoomWatch(burrow, roomId, reporter);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  // Alerts say their times in the house's own time zone.
  const timeZone = bootstrap?.burrow.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const act = useHouseAct(burrow);
  const taps = useHouseTapState();
  const sceneRunner = useHouseSceneRunner(burrow, locale, onToast);
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);
  const [pickingModeCapId, setPickingModeCapId] = useState<string | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, sheetRef);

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

  const sections = houseRoomSheetSections(roomQuery.devices);
  const roomAlerts = houseAlertLines(roomQuery.pages[0]?.alerts, locale, { timeZone });
  const { lights, covers, climates, controls, readings } = sections;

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
    room?.temperature != null
      ? formatHouseTemp(room.temperature, room.tempUnit, { decimals: 1, locale })
      : null,
    downWords?.lastHeard,
  ].filter(Boolean);

  // Devices whose own section has no More detail of its own (a light, a thermostat) get one after the sections.
  const readingDeviceIds = new Set(readings.map((r) => r.device.id));
  const devicesWithExtra = roomQuery.devices.filter(
    (d) => d.extraReadingCount > 0 && !readingDeviceIds.has(d.id),
  );

  return (
    <>
      <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
      <div
        ref={sheetRef}
        tabIndex={-1}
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
                    const modeTap = taps.entries[`${cap.id}:mode`];
                    const unit = cap.meta.unit === '°F' ? 'F' : 'C';
                    const step = cap.meta.step ?? (unit === 'F' ? 1 : 0.5);
                    const min = cap.climateLimits?.minTemp ?? cap.meta.min ?? 5;
                    const max = cap.climateLimits?.maxTemp ?? cap.meta.max ?? 30;
                    const current = cap.state.temperature ?? room?.temperature ?? null;
                    const target =
                      typeof tap?.optimistic === 'number'
                        ? tap.optimistic
                        : (cap.state.targetTemp ?? current ?? 20);
                    const currentMode =
                      typeof modeTap?.optimistic === 'string'
                        ? modeTap.optimistic
                        : (cap.state.hvacMode ?? 'heat');
                    const canStep = cap.canAct && cap.available && !cap.state.stale && !stale;
                    const canMode = cap.canActMode && cap.available && !cap.state.stale && !stale;
                    const modes = cap.meta.hvacModes ?? [];
                    const nowLine =
                      current != null
                        ? t('house.room.tempNow', {
                            temp: formatHouseTemp(current, unit, { decimals: 1, locale }),
                          })
                        : formatHouseTemp(target, unit, { decimals: 1, locale });
                    // What heats the room, as the source names it (“Floor heating”).
                    const climateSub = formatHouseName(
                      device.name,
                      device.nameKey,
                      device.nameNumber,
                      null,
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
                    const pickingMode = pickingModeCapId === cap.id;
                    return (
                      <Fragment key={cap.id}>
                        <div className={styles.ctl}>
                          <div className={styles.ctlTx}>
                            <b>{nowLine}</b>
                            <small>{climateSub}</small>
                          </div>
                          <div className={styles.ctlEnd}>
                            {canStep ? (
                              <span className={styles.stepper}>
                                <button
                                  type="button"
                                  aria-label={t('house.room.lowerTemp')}
                                  disabled={target <= min}
                                  onClick={() => stepTemp(-step)}
                                >
                                  −
                                </button>
                                <b>{formatHouseTemp(target, unit, { decimals: 1, locale })}</b>
                                <button
                                  type="button"
                                  aria-label={t('house.room.raiseTemp')}
                                  disabled={target >= max}
                                  onClick={() => stepTemp(step)}
                                >
                                  +
                                </button>
                              </span>
                            ) : (
                              <span className={styles.val}>
                                {t('house.room.setTo', {
                                  temp: formatHouseTemp(target, unit, { decimals: 1, locale }),
                                })}
                              </span>
                            )}
                          </div>
                        </div>
                        {modes.length > 0 ? (
                          <div className={styles.ctl}>
                            <div className={styles.ctlTx}>
                              <b>{t('house.room.mode')}</b>
                              <small>{formatHouseHvacMode(currentMode, locale)}</small>
                            </div>
                            <div className={styles.ctlEnd}>
                              {pickingMode && canMode ? (
                                <select
                                  className={styles.select}
                                  aria-label={t('house.room.mode')}
                                  value={currentMode}
                                  onBlur={() => setPickingModeCapId(null)}
                                  onChange={(e) => {
                                    setPickingModeCapId(null);
                                    void runAction(`${cap.id}:mode`, e.target.value, {
                                      deviceId: device.id,
                                      capabilityId: cap.id,
                                      action: { kind: 'set_climate_mode', mode: e.target.value },
                                    });
                                  }}
                                >
                                  {modes.map((mode) => (
                                    <option key={mode} value={mode}>
                                      {formatHouseHvacMode(mode, locale)}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <button
                                  type="button"
                                  className={cx(styles.btn, styles.btnSm)}
                                  disabled={!canMode}
                                  onClick={() => setPickingModeCapId(cap.id)}
                                >
                                  {t('house.forYouChange')}
                                </button>
                              )}
                            </div>
                          </div>
                        ) : null}
                      </Fragment>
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
                    if (isHouseSetting(cap)) {
                      return (
                        <HouseSettingRow
                          key={cap.id}
                          burrow={burrow}
                          deviceId={device.id}
                          cap={cap}
                          label={label}
                          locale={locale}
                          disabled={stale}
                        />
                      );
                    }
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
                                {t('house.room.press')}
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

              {readings.map(({ device, caps }) => (
                <Fragment key={device.id}>
                  <h3>{formatHouseName(device.name, device.nameKey, device.nameNumber, null, locale)}</h3>
                  {caps.map((cap, idx) => {
                    const row = formatHouseReadingRow(cap, locale);
                    const alertNote = roomAlerts.find((a) => a.capabilityId === cap.id)?.detail ?? null;
                    return (
                      <div key={cap.id} className={styles.ctl}>
                        <div className={styles.ctlTx}>
                          <b>{row.value}</b>
                          {row.line ? <small>{row.line}</small> : null}
                          {alertNote ? <small className={later.warnLine}>{alertNote}</small> : null}
                        </div>
                        {idx === 0 && device.extraReadingCount > 0 ? (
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
                </Fragment>
              ))}

              {devicesWithExtra.length > 0 ? (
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

              <HouseRoomScenes
                scenes={roomQuery.pages[0]?.scenes}
                locale={locale}
                disabled={stale}
                runner={sceneRunner}
              />
              <HouseRoomStills burrow={burrow} devices={roomQuery.devices} locale={locale} />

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

              {!roomQuery.isLoading && houseRoomSheetEmpty(sections) ? (
                <p className={styles.hint}>{t('house.room.empty')}</p>
              ) : null}

              {room && !stale && !member ? (
                <AppLink href="/chat" className={styles.asknote}>
                  {agent ? <PrincipalAvatar principal={agent} size={26} /> : <WhombatAvatar size={26} />}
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
