import { WhombatAvatar } from '@whombat/avatars/react';
import {
  formatHouseDeviceTileStatus,
  formatHouseDoorAction,
  formatHouseDoorConfirm,
  formatHouseDoorState,
  formatHouseError,
  formatHouseName,
  formatHouseRoomLine,
  formatHouseSourceNotAnswering,
  formatHouseSummaryParts,
  formatHouseTechnicalName,
  formatHouseTechnicalNames,
  formatHouseTechnicalTileLines,
  formatHouseTemp,
  HOUSE_SETUP_PATH,
  houseAlarmArmNotice,
  houseAlarmSummaryLine,
  houseAlarmUrgent,
  houseAlarmWords,
  houseDeviceTileLit,
  houseDeviceTileQuick,
  houseDoorButtons,
  houseMemberForYouHint,
  houseMemberNotShared,
  houseMembersWords,
  houseNeedsLookLine,
  houseOwnerName,
  houseRefusal,
  houseRoomAlertNote,
  houseRoomLineWithAlert,
  houseTechnicalLineParts,
  houseTileRefKey,
  houseTileRefOf,
} from '@whombat/client/house';
import {
  useHouseAct,
  useHouseDoor,
  useHouseForYouSet,
  useHouseOverview,
  useHouseSceneRunner,
  useHouseTapState,
  useHouseWatchReporter,
} from '@whombat/client/house/react';
import {
  useBootstrap,
  useChannelPeople,
  useMyRole,
  useSubscription,
  useTheAgent,
} from '@whombat/client/react';
import {
  HOUSE_FOR_YOU_MAX,
  type HouseDoorActionKind,
  type HouseDoorSummary,
  type HouseTile,
  type HouseTileRef,
  shortNameOf,
  topics,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import styles from './House.module.css';
import {
  CloseGlyph,
  DeviceGlyph,
  DoorGlyph,
  GearGlyph,
  HouseGlyph,
  PlusGlyph,
  TechGlyph,
} from './HouseIcons';
import {
  HouseAlarmCard,
  HouseAlarmTile,
  HouseAlertList,
  HouseMySharingSheet,
  HousePeopleSection,
  HouseSceneTile,
} from './HouseLater';
import later from './HouseLater.module.css';
import { HouseMovingNeedsWord } from './HouseMovingScreens';
import { HousePickSheet } from './HousePickSheet';
import { HouseRoomSheet } from './HouseRoomSheet';
import { type HouseSettingsPage, HouseSettingsSheet } from './HouseSettingsSheet';
import { HouseTakeoverCard } from './HouseTakeoverScreens';
import { HouseTechnicalSheet } from './HouseTechnicalSheet';
import { useDialogFocus } from './useDialogFocus';

export interface HousePageScreenProps {
  burrow: string;
  /** Optional initial sheet opened via URL query (`?sheet=settings` or `?room=hrm_keuken`). */
  initialRoom?: string | undefined;
  initialSheet?: 'settings' | 'tech' | 'pick' | undefined;
}

type OpenSheet =
  | { kind: 'room'; roomId: string; groupName?: string }
  | { kind: 'tech' }
  | { kind: 'pick' }
  | { kind: 'settings'; page?: HouseSettingsPage; sub?: 'alarm' }
  | { kind: 'mine' }
  | null;

interface DoorConfirmState {
  deviceId: string;
  capabilityId: string;
  name: string;
  command: HouseDoorActionKind;
}

export function HousePageScreen({ burrow, initialRoom, initialSheet }: HousePageScreenProps) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const navigate = useNavigateHref();
  const myRole = useMyRole(burrow);
  const isMember = myRole.known && myRole.role !== 'owner';
  // A member's page is the owner's as the box projects it for them (what Sam lets them do), without House settings.
  const overviewQuery = useHouseOverview({ params: { burrow } });
  const people = useChannelPeople(isMember ? burrow : null).data?.people;
  const ownerName = isMember ? houseOwnerName(people) : null;
  const mw = houseMembersWords(locale);
  const isOwner = myRole.known && myRole.role === 'owner';
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  // Subscribe to the burrow's live House frames only while a House screen is open.
  useSubscription(bootstrap?.burrow.id && overviewQuery.data ? topics.house(bootstrap.burrow.id) : null);
  const { agent, words: agentWords } = useTheAgent(burrow);
  const assistantName = agentWords.name;
  const reporter = useHouseWatchReporter();
  const act = useHouseAct(burrow);
  const doorMut = useHouseDoor(burrow);
  const forYouSet = useHouseForYouSet(burrow);
  const taps = useHouseTapState();

  const [editing, setEditing] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>(() =>
    initialRoom ? { kind: 'room', roomId: initialRoom } : initialSheet ? { kind: initialSheet } : null,
  );
  const [confirmDoor, setConfirmDoor] = useState<DoorConfirmState | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);
  const scenes = useHouseSceneRunner(burrow, locale, showToast);

  useEffect(() => {
    if (!toastMsg) return;
    const id = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(id);
  }, [toastMsg]);

  useEffect(() => {
    if (!confirmDoor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmDoor(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDoor]);

  if (overviewQuery.isLoading && !overviewQuery.data) {
    return (
      <div className={styles.screen} data-screen="house">
        <div className={styles.emptyState}>
          <p>{t('house.loading')}</p>
        </div>
      </div>
    );
  }

  if (overviewQuery.error || !overviewQuery.data) {
    const status = (overviewQuery.error as { status?: number } | null)?.status;
    if (isMember && (status === 404 || status === 403)) {
      return (
        <div className={styles.screen} data-screen="house">
          <div className={styles.emptyState}>
            <h2>{t('house.place')}</h2>
            <p>{houseMemberNotShared(ownerName, locale)}</p>
          </div>
        </div>
      );
    }
    const forbidden = status === 403;
    return (
      <div className={styles.screen} data-screen="house">
        <div className={styles.emptyState}>
          <h2>{status === 404 || forbidden ? t('house.place') : t('house.loadFailed')}</h2>
          <p>
            {forbidden
              ? t('house.memberNotReady')
              : status === 404
                ? t('house.notFound')
                : t('house.loadFailedLine')}
          </p>
          {status === 404 && !isMember ? (
            <AppLink href={HOUSE_SETUP_PATH} className={cx(styles.btn, styles.btnPrimary)}>
              {t('house.setUpNow')}
            </AppLink>
          ) : !forbidden ? (
            <button type="button" className={styles.btn} onClick={() => void overviewQuery.refetch()}>
              {t('common.tryAgain')}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const overview = overviewQuery.data;
  const summaryParts = formatHouseSummaryParts(overview.summary, { locale });
  const needsLook = houseNeedsLookLine(overview.summary.needsLookCount, locale);
  // Alerts say their times in the house's own time zone.
  const timeZone = bootstrap?.burrow.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const downSource = overview.sourcesNotAnswering[0] ?? null;
  const downWords = downSource ? formatHouseSourceNotAnswering(downSource, locale) : null;
  const haDown = overview.sourcesNotAnswering.some((s) => s.engine === 'homeassistant');

  const doors = overview.doors ?? [];
  const urgentAlarms = doors.filter(houseAlarmUrgent);
  // A sounding alarm is named before anything else.
  const alarmLine = houseAlarmSummaryLine(doors, locale);
  const calmDoors = doors.filter((door) => !houseAlarmUrgent(door));
  const alarmCard = (door: HouseDoorSummary) => (
    <HouseAlarmCard
      key={door.capabilityId}
      burrow={burrow}
      door={door}
      locale={locale}
      busy={taps.busy(`door:${door.capabilityId}`)}
      canChangeSettings={isOwner && door.isWhombatAlarm === true}
      onCommand={(command, asksFirst) =>
        onDoorPress(door.deviceId, door.capabilityId, door.name, command, asksFirst)
      }
      onSettings={() => setSheet({ kind: 'settings', sub: 'alarm' })}
    />
  );

  const sendDoorCommand = async (target: DoorConfirmState) => {
    // Once per door until the box answers: a quick second press never sends the command twice.
    const res = await taps.runOnce(`door:${target.capabilityId}`, target.command, async () => {
      try {
        return await doorMut.mutateAsync({
          deviceId: target.deviceId,
          capabilityId: target.capabilityId,
          action: { kind: 'door', command: target.command },
        });
      } catch (err) {
        const refusal = houseRefusal(err);
        showToast(formatHouseError(refusal?.code, locale, { reason: refusal?.reason }));
        throw err;
      }
    });
    if (!res) return;
    if (res.outcome !== 'done') {
      showToast(
        formatHouseError(
          res.errorCode ?? (res.outcome === 'not_confirmed' ? 'not_confirmed' : 'failed'),
          locale,
        ),
      );
      return;
    }
    // Arming names what it left out and what isn't reporting; the alarm card shows the rest.
    const armNotice = houseAlarmArmNotice(res.bypassedSensors, locale);
    if (armNotice) showToast(armNotice);
    else if (target.command === 'open') showToast(t('house.toast.opened', { name: target.name }));
    else if (target.command === 'close') showToast(t('house.toast.closed', { name: target.name }));
    else if (target.command === 'unlock') showToast(t('house.toast.unlocked', { name: target.name }));
    else if (target.command === 'lock') showToast(t('house.toast.locked', { name: target.name }));
  };

  const onDoorPress = (
    deviceId: string,
    capabilityId: string,
    name: string,
    command: HouseDoorActionKind,
    asksFirst: boolean,
  ) => {
    const target = { deviceId, capabilityId, name, command };
    if (asksFirst) setConfirmDoor(target);
    else void sendDoorCommand(target);
  };

  const removeForYouTile = async (tile: HouseTile) => {
    const dropKey = houseTileRefKey(houseTileRefOf(tile));
    const next: HouseTileRef[] = overview.forYou
      .map(houseTileRefOf)
      .filter((r) => houseTileRefKey(r) !== dropKey);
    await forYouSet.mutateAsync({ tiles: next });
  };

  const pinForYouTile = async (ref: HouseTileRef) => {
    const existing = overview.forYou.map(houseTileRefOf);
    if (existing.length >= HOUSE_FOR_YOU_MAX) return;
    await forYouSet.mutateAsync({ tiles: [...existing, ref] });
    setSheet(null);
  };

  const groupNameOfRoom = (roomId: string): string | undefined =>
    overview.groups.find((g) => g.rooms.some((r) => r.id === roomId))?.name;

  const techNames = formatHouseTechnicalNames(
    (overview.technical ?? []).map((d) => formatHouseName(d.name, d.nameKey, d.nameNumber, null, locale)),
  );
  const techParts = houseTechnicalLineParts(overview.technical ?? [], overview.sourcesNotAnswering, locale);
  const techLine = techParts.join(' · ');
  const techOwnName = formatHouseTechnicalName(overview, locale);
  const techName = techOwnName ?? t('house.technical');

  return (
    <div className={styles.screen} data-screen="house">
      <header className={styles.hhead}>
        <div>
          <h1>{t('house.place')}</h1>
          {summaryParts.length > 0 || needsLook || alarmLine ? (
            <div className={styles.sum}>
              {alarmLine ? <span className={later.sumBad}>{alarmLine}</span> : null}
              {needsLook ? <span className={later.sumWarn}>{needsLook}</span> : null}
              {summaryParts.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </div>
          ) : null}
        </div>
        <div className={styles.hacts}>
          {/* Asking the assistant about the house is the owner's, as the reference shows it. */}
          {isMember ? null : (
            <AppLink href="/chat" className={styles.ask}>
              {agent ? <PrincipalAvatar principal={agent} size={26} /> : <WhombatAvatar size={26} />}
              <span>{t('house.askField', { name: assistantName })}</span>
            </AppLink>
          )}
          {isMember ? null : (
            <button
              type="button"
              className={cx(styles.btn, styles.btnSq)}
              aria-label={t('house.settingsButton')}
              onClick={() => setSheet({ kind: 'settings' })}
            >
              <GearGlyph size={18} strokeWidth={1.8} />
            </button>
          )}
        </div>
      </header>

      <main className={styles.hbody} aria-label={overview.name}>
        {urgentAlarms.length > 0 ? (
          // While it sounds or waits to be disarmed, the alarm comes first where nobody can miss it.
          <section aria-label={houseAlarmWords(locale).title}>
            <div className={styles.doors}>{urgentAlarms.map(alarmCard)}</div>
          </section>
        ) : null}

        {downWords ? (
          <div className={styles.alert} role="status">
            <div className={styles.alertBody}>
              <b>{downWords.title}</b>
              <p>{downWords.subtitle}</p>
            </div>
            {isMember ? null : (
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm, styles.alertEnd)}
                onClick={() => setSheet({ kind: 'settings' })}
              >
                {downWords.settingsButton}
              </button>
            )}
          </div>
        ) : null}

        <HouseMovingNeedsWord
          burrow={isMember ? null : burrow}
          onOpenMove={(moveId) => setSheet({ kind: 'settings', page: { kind: 'move', moveId } })}
          onOpenAutomations={() =>
            setSheet({ kind: 'settings', page: { kind: 'haAutomations', sourceId: null } })
          }
        />

        <section aria-labelledby="house-foryou-heading">
          <div className={styles.sh}>
            <h2 id="house-foryou-heading">{t('house.forYou')}</h2>
            <span>
              {isMember && bootstrap?.me.name
                ? interpolate(mw.page.ownRow, {
                    name: shortNameOf({ name: bootstrap.me.name, kind: 'person' }),
                  })
                : t('house.forYouOwnRow')}
            </span>
            <button
              type="button"
              className={styles.shLink}
              aria-label={`${editing ? t('house.forYouDone') : t('house.forYouChange')}: ${t('house.forYou')}`}
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? t('house.forYouDone') : t('house.forYouChange')}
            </button>
          </div>
          {overview.forYou.length === 0 && !editing ? (
            <p className={styles.hint}>{t('house.forYouEmpty')}</p>
          ) : (
            <>
              <div className={cx(styles.tiles, editing && styles.editing)}>
                {overview.forYou.map((tile) => {
                  const key = houseTileRefKey(houseTileRefOf(tile));
                  if (tile.kind === 'room') {
                    const lit = tile.lightsOn > 0;
                    const roomLine = formatHouseRoomLine(tile, locale);
                    const alertNote = houseRoomAlertNote(tile.alert ? [tile.alert] : null, locale);
                    const sub = houseRoomLineWithAlert(
                      {
                        temperature:
                          tile.temperature != null
                            ? formatHouseTemp(tile.temperature, tile.tempUnit, { decimals: 1, locale })
                            : null,
                        roomLine,
                        lightsOn: tile.lightsOn,
                      },
                      alertNote,
                    );
                    return (
                      <div
                        key={key}
                        className={cx(styles.tile, lit && styles.tileLit, tile.stale && styles.stale)}
                      >
                        {!editing ? (
                          <button
                            type="button"
                            className={styles.tileOpen}
                            aria-label={tile.name}
                            onClick={() =>
                              setSheet({
                                kind: 'room',
                                roomId: tile.roomId,
                                groupName: groupNameOfRoom(tile.roomId),
                              })
                            }
                          />
                        ) : (
                          <button
                            type="button"
                            className={styles.tileRm}
                            aria-label={t('house.forYouRemoveTile', { name: tile.name })}
                            onClick={() => void removeForYouTile(tile)}
                          >
                            <CloseGlyph size={16} strokeWidth={1.8} />
                          </button>
                        )}
                        <div className={styles.tileTop}>
                          <span className={styles.tileIc}>
                            <HouseGlyph name={tile.icon} size={18} />
                          </span>
                          <span className={styles.tileNm}>{tile.name}</span>
                        </div>
                        <span className={cx(styles.tileLn, alertNote && later.tileLnWarn)}>{sub}</span>
                      </div>
                    );
                  }
                  if (tile.kind === 'scene') {
                    return (
                      <HouseSceneTile
                        key={key}
                        tile={tile}
                        locale={locale}
                        editing={editing}
                        stale={haDown || !scenes.available}
                        busy={scenes.busy(tile.sceneId)}
                        onRun={() => void scenes.run(tile.sceneId, tile.name)}
                        onRemove={() => void removeForYouTile(tile)}
                      />
                    );
                  }
                  if (tile.kind === 'technical') {
                    const lines = formatHouseTechnicalTileLines(tile, locale, { gridAnswering: !haDown });
                    return (
                      <div key={key} className={cx(styles.tile, tile.stale && styles.stale)}>
                        {!editing ? (
                          <button
                            type="button"
                            className={styles.tileOpen}
                            aria-label={techName}
                            onClick={() => setSheet({ kind: 'tech' })}
                          />
                        ) : (
                          <button
                            type="button"
                            className={styles.tileRm}
                            aria-label={t('house.forYouRemoveTile', { name: techName })}
                            onClick={() => void removeForYouTile(tile)}
                          >
                            <CloseGlyph size={16} strokeWidth={1.8} />
                          </button>
                        )}
                        <div className={styles.tileTop}>
                          <span className={styles.tileIc}>
                            <TechGlyph size={18} strokeWidth={1.8} />
                          </span>
                          <span className={styles.tileNm}>{techName}</span>
                        </div>
                        {lines.map((line) => (
                          // Live readings where the reference has fixed words (marked for the visual check); no
                          // button sits in this corner, so the line may use the tile's full width.
                          <span
                            key={line}
                            className={cx(styles.tileLn, styles.tileLnWide)}
                            data-house-live=""
                          >
                            {line}
                          </span>
                        ))}
                      </div>
                    );
                  }
                  if (tile.kind === 'door' && tile.doorKind === 'alarm') {
                    return (
                      <HouseAlarmTile
                        key={key}
                        burrow={burrow}
                        tile={tile}
                        doors={doors}
                        locale={locale}
                        editing={editing}
                        busy={taps.busy(`door:${tile.capabilityId}`)}
                        onCommand={(command, asksFirst) =>
                          onDoorPress(tile.deviceId, tile.capabilityId, tile.name, command, asksFirst)
                        }
                        onRemove={() => void removeForYouTile(tile)}
                      />
                    );
                  }
                  if (tile.kind === 'door') {
                    const stateText = formatHouseDoorState(
                      {
                        doorKind: tile.doorKind,
                        open: tile.open,
                        locked: tile.locked,
                        alarmState: null,
                        needsCode: false,
                        available: tile.available,
                      },
                      locale,
                    );
                    const buttons = houseDoorButtons(tile);
                    const primaryAction = buttons.actions[0];
                    const doorBusy = taps.busy(`door:${tile.capabilityId}`);
                    return (
                      <div key={key} className={cx(styles.tile, tile.stale && styles.stale)}>
                        {editing ? (
                          <button
                            type="button"
                            className={styles.tileRm}
                            aria-label={t('house.forYouRemoveTile', { name: tile.name })}
                            onClick={() => void removeForYouTile(tile)}
                          >
                            <CloseGlyph size={16} strokeWidth={1.8} />
                          </button>
                        ) : null}
                        <div className={styles.tileTop}>
                          <span className={styles.tileIc}>
                            <DoorGlyph doorKind={tile.doorKind} size={18} />
                          </span>
                          <span className={styles.tileNm}>{tile.name}</span>
                        </div>
                        <span className={styles.tileLn}>{stateText}</span>
                        {!editing && primaryAction ? (
                          <button
                            type="button"
                            className={cx(styles.btn, styles.btnSm, styles.tileRun)}
                            disabled={buttons.disabled || doorBusy}
                            aria-label={`${formatHouseDoorAction(primaryAction.kind, locale)}: ${tile.name}`}
                            onClick={() =>
                              onDoorPress(
                                tile.deviceId,
                                tile.capabilityId,
                                tile.name,
                                primaryAction.kind,
                                primaryAction.asksFirst,
                              )
                            }
                          >
                            {formatHouseDoorAction(primaryAction.kind, locale)}
                          </button>
                        ) : null}
                      </div>
                    );
                  }
                  if (tile.kind === 'device') {
                    const name = formatHouseName(tile.name, tile.nameKey, tile.nameNumber, null, locale);
                    const tap = taps.entries[tile.capabilityId];
                    const optimisticOn = typeof tap?.optimistic === 'boolean' ? tap.optimistic : undefined;
                    const lit = houseDeviceTileLit(tile, optimisticOn);
                    const quick = houseDeviceTileQuick(tile, optimisticOn);
                    const line = formatHouseDeviceTileStatus(tile, locale, optimisticOn);
                    return (
                      <div
                        key={key}
                        className={cx(styles.tile, lit && styles.tileLit, tile.stale && styles.stale)}
                      >
                        {editing ? (
                          <button
                            type="button"
                            className={styles.tileRm}
                            aria-label={t('house.forYouRemoveTile', { name })}
                            onClick={() => void removeForYouTile(tile)}
                          >
                            <CloseGlyph size={16} strokeWidth={1.8} />
                          </button>
                        ) : tile.roomId ? (
                          (() => {
                            const targetRoomId = tile.roomId;
                            return (
                              <button
                                type="button"
                                className={styles.tileOpen}
                                aria-label={name}
                                onClick={() =>
                                  setSheet({
                                    kind: 'room',
                                    roomId: targetRoomId,
                                    groupName: groupNameOfRoom(targetRoomId),
                                  })
                                }
                              />
                            );
                          })()
                        ) : null}
                        <div className={styles.tileTop}>
                          <span className={styles.tileIc}>
                            <DeviceGlyph kind={tile.capabilityKind} size={18} />
                          </span>
                          <span className={styles.tileNm}>{name}</span>
                        </div>
                        <span className={cx(styles.tileLn, !quick && styles.tileLnWide)}>
                          {[tile.roomName, line].filter(Boolean).join(' · ')}
                        </span>
                        {!editing && quick?.kind === 'toggle' ? (
                          <button
                            type="button"
                            className={styles.tileQa}
                            aria-pressed={quick.on}
                            aria-label={name}
                            onClick={() =>
                              void taps.run(tile.capabilityId, !quick.on, () =>
                                act.mutateAsync({
                                  deviceId: tile.deviceId,
                                  capabilityId: tile.capabilityId,
                                  action: { kind: quick.on ? 'turn_off' : 'turn_on' },
                                }),
                              )
                            }
                          >
                            <DeviceGlyph kind={tile.capabilityKind} size={18} />
                          </button>
                        ) : !editing && quick?.kind === 'cover' ? (
                          <button
                            type="button"
                            className={cx(styles.btn, styles.btnSm, styles.tileRun)}
                            disabled={taps.busy(tile.capabilityId)}
                            aria-label={`${formatHouseDoorAction(quick.command, locale)}: ${tile.name}`}
                            onClick={() =>
                              void taps.runOnce(tile.capabilityId, quick.command, () =>
                                act.mutateAsync({
                                  deviceId: tile.deviceId,
                                  capabilityId: tile.capabilityId,
                                  action: { kind: 'set_cover', command: quick.command },
                                }),
                              )
                            }
                          >
                            {formatHouseDoorAction(quick.command, locale)}
                          </button>
                        ) : null}
                      </div>
                    );
                  }
                  return null;
                })}
                {editing && overview.forYou.length < HOUSE_FOR_YOU_MAX ? (
                  <button
                    type="button"
                    className={cx(styles.tile, styles.tileAdd)}
                    onClick={() => setSheet({ kind: 'pick' })}
                  >
                    <PlusGlyph size={20} strokeWidth={1.8} />
                    <span>{t('house.forYouAdd')}</span>
                  </button>
                ) : null}
              </div>
              <p className={styles.hint}>
                {editing
                  ? isMember
                    ? mw.page.editHint
                    : t('house.forYouEditHint')
                  : isMember
                    ? houseMemberForYouHint(ownerName, locale)
                    : t('house.forYouHint')}
              </p>
            </>
          )}
        </section>

        <HouseAlertList
          overview={overview}
          locale={locale}
          timeZone={timeZone}
          onShow={(line) => {
            if (line.roomId) {
              setSheet({ kind: 'room', roomId: line.roomId, groupName: groupNameOfRoom(line.roomId) });
            }
          }}
        />

        <HouseTakeoverCard
          burrow={isMember ? null : burrow}
          onTakeOver={(offer) => setSheet({ kind: 'settings', page: { kind: 'takeover', offer } })}
        />

        <HousePeopleSection
          people={overview.people}
          meId={bootstrap?.me.id}
          locale={locale}
          onOpenMine={() => setSheet({ kind: 'mine' })}
        />

        <section aria-labelledby="house-rooms-heading">
          <div className={styles.sh}>
            <h2 id="house-rooms-heading">{t('house.rooms')}</h2>
            <span>
              {isMember
                ? mw.page.rooms(overview.groups.reduce((sum, g) => sum + g.rooms.length, 0))
                : t('house.roomsOwnGroups', {
                    count: overview.groups.reduce((sum, g) => sum + g.rooms.length, 0),
                  })}
            </span>
          </div>
          {overview.groups.map((group) => (
            <Fragment key={group.id}>
              <div className={styles.grp}>{group.name}</div>
              <div className={styles.tiles}>
                {group.rooms.map((room) => {
                  const lit = room.lightsOn > 0;
                  const roomLine = formatHouseRoomLine(room, locale);
                  const alertNote = houseRoomAlertNote(room.alerts, locale);
                  const sub = houseRoomLineWithAlert(
                    {
                      temperature:
                        room.temperature != null
                          ? formatHouseTemp(room.temperature, room.tempUnit, { decimals: 1, locale })
                          : null,
                      roomLine,
                      lightsOn: room.lightsOn,
                    },
                    alertNote,
                  );
                  return (
                    <div
                      key={room.id}
                      className={cx(styles.tile, lit && styles.tileLit, room.stale && styles.stale)}
                    >
                      <button
                        type="button"
                        className={styles.tileOpen}
                        aria-label={room.name}
                        onClick={() => setSheet({ kind: 'room', roomId: room.id, groupName: group.name })}
                      />
                      <div className={styles.tileTop}>
                        <span className={styles.tileIc}>
                          <HouseGlyph name={room.icon} size={18} />
                        </span>
                        <span className={styles.tileNm}>{room.name}</span>
                      </div>
                      <span className={cx(styles.tileLn, alertNote && later.tileLnWarn)}>{sub}</span>
                    </div>
                  );
                })}
              </div>
            </Fragment>
          ))}
        </section>

        {calmDoors.length > 0 ? (
          <section aria-labelledby="house-doors-heading">
            <div className={styles.sh}>
              <h2 id="house-doors-heading">{t('house.doors')}</h2>
            </div>
            <div className={styles.doors}>
              {calmDoors.map((door) => {
                if (door.doorKind === 'alarm') return alarmCard(door);
                const stateText = formatHouseDoorState(door, locale);
                const isOpen = door.open === true || door.locked === false;
                const buttons = houseDoorButtons(door);
                const doorBusy = taps.busy(`door:${door.capabilityId}`);
                return (
                  <div key={door.capabilityId} className={cx(styles.door, door.stale && styles.stale)}>
                    <span className={styles.doorIc}>
                      <DoorGlyph doorKind={door.doorKind} size={18} />
                    </span>
                    <div className={styles.doorTx}>
                      <b>{door.name}</b>
                      <small className={cx(isOpen && styles.doorOpen)}>{stateText}</small>
                    </div>
                    {buttons.actions.length > 0 ? (
                      <div className={styles.doorActions}>
                        {buttons.actions.map((action) => (
                          <button
                            key={action.kind}
                            type="button"
                            className={cx(styles.btn, styles.btnSm)}
                            disabled={buttons.disabled || doorBusy}
                            aria-label={`${formatHouseDoorAction(action.kind, locale)}: ${door.name}`}
                            onClick={() =>
                              onDoorPress(
                                door.deviceId,
                                door.capabilityId,
                                door.name,
                                action.kind,
                                action.asksFirst,
                              )
                            }
                          >
                            {formatHouseDoorAction(action.kind, locale)}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {overview.technical && overview.technical.length > 0 ? (
          <section aria-labelledby="house-tech-heading">
            <div className={styles.sh}>
              <h2 id="house-tech-heading">{t('house.technical')}</h2>
            </div>
            <div className={styles.techrow}>
              <span className={styles.doorIc}>
                <TechGlyph size={18} strokeWidth={1.8} />
              </span>
              <div className={styles.doorTx}>
                <b>{techNames}</b>
                {/* Built from the house's own devices, where the reference has fixed words. */}
                <small data-house-live="">{techLine}</small>
              </div>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm, styles.techrowEnd)}
                onClick={() => setSheet({ kind: 'tech' })}
              >
                {t('house.moreDetail')}
              </button>
            </div>
          </section>
        ) : null}
      </main>

      {sheet?.kind === 'room' ? (
        <HouseRoomSheet
          burrow={burrow}
          roomId={sheet.roomId}
          groupName={sheet.groupName ?? groupNameOfRoom(sheet.roomId)}
          assistantName={assistantName}
          agent={agent}
          meName={bootstrap?.me.name}
          reporter={reporter}
          member={isMember}
          onClose={() => setSheet(null)}
          onToast={showToast}
        />
      ) : null}

      {sheet?.kind === 'tech' ? (
        <HouseTechnicalSheet
          burrow={burrow}
          devices={overview.technical ?? []}
          name={techOwnName}
          line={techParts[0] ?? ''}
          assistantName={assistantName}
          agent={agent}
          member={isMember}
          onClose={() => setSheet(null)}
        />
      ) : null}

      {sheet?.kind === 'pick' ? (
        <HousePickSheet
          burrow={burrow}
          member={isMember}
          overview={overview}
          onPin={(ref) => void pinForYouTile(ref)}
          onClose={() => setSheet(null)}
        />
      ) : null}

      {sheet?.kind === 'mine' ? <HouseMySharingSheet burrow={burrow} onClose={() => setSheet(null)} /> : null}

      {sheet?.kind === 'settings' && !isMember ? (
        <HouseSettingsSheet
          burrow={burrow}
          initialSub={sheet.sub}
          onClose={() => setSheet(null)}
          onRemoved={() => {
            setSheet(null);
            navigate('/chat');
          }}
          onToast={showToast}
          initialPage={sheet.page}
        />
      ) : null}

      {confirmDoor ? (
        <DoorConfirmDialog
          confirm={confirmDoor}
          locale={locale}
          onCancel={() => setConfirmDoor(null)}
          onConfirm={() => {
            const target = confirmDoor;
            setConfirmDoor(null);
            void sendDoorCommand(target);
          }}
        />
      ) : null}

      {toastMsg ? (
        <div className={styles.toast} role="status">
          {toastMsg}
        </div>
      ) : null}
    </div>
  );
}

function DoorConfirmDialog({
  confirm,
  locale,
  onCancel,
  onConfirm,
}: {
  confirm: DoorConfirmState;
  locale: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, dialogRef);
  const copy = formatHouseDoorConfirm(confirm.name, confirm.command, locale);
  return (
    <>
      <div className={cx(styles.scrim, styles.scrimTop)} onClick={onCancel} aria-hidden="true" />
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={`${copy.confirm} ${confirm.name}`}
      >
        <h2>{copy.title}</h2>
        <p>{copy.body}</p>
        <div className={styles.rowEnd}>
          <button type="button" className={styles.btn} onClick={onCancel}>
            {copy.cancel}
          </button>
          <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={onConfirm}>
            {copy.confirm}
          </button>
        </div>
      </div>
    </>
  );
}
