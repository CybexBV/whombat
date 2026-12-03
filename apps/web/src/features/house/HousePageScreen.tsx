import { WhombatAvatar } from '@whombat/avatars/react';
import {
  formatHouseDoorAction,
  formatHouseDoorConfirm,
  formatHouseDoorState,
  formatHouseError,
  formatHouseName,
  formatHousePower,
  formatHouseRoomLine,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseSummaryParts,
  formatHouseTemp,
  formatHouseTime,
  HOUSE_SETUP_PATH,
} from '@whombat/client/house';
import {
  useHouseAct,
  useHouseDoor,
  useHouseForYouSet,
  useHouseOverview,
  useHouseTapState,
  useHouseWatchReporter,
} from '@whombat/client/house/react';
import { useBootstrap, useMyRole, useSubscription, useTheAgent } from '@whombat/client/react';
import {
  HOUSE_FOR_YOU_MAX,
  type HouseDoorActionKind,
  type HouseTile,
  type HouseTileRef,
  topics,
} from '@whombat/core';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import styles from './House.module.css';
import { BulbGlyph, CloseGlyph, DoorGlyph, GearGlyph, HouseGlyph, PlusGlyph, TechGlyph } from './HouseIcons';
import { HousePickSheet, tileRefKey, tileRefOf } from './HousePickSheet';
import { HouseRoomSheet } from './HouseRoomSheet';
import { HouseSettingsSheet } from './HouseSettingsSheet';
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
  | { kind: 'settings' }
  | null;

interface DoorConfirmState {
  deviceId: string;
  capabilityId: string;
  name: string;
  command: HouseDoorActionKind;
}

function staleDoorActionKind(door: {
  doorKind: 'lock' | 'cover' | 'pulse' | 'alarm';
  open: boolean | null;
  locked: boolean | null;
  needsCode?: boolean;
}): HouseDoorActionKind | null {
  if (door.needsCode) return null;
  if (door.doorKind === 'pulse') return 'open';
  if (door.doorKind === 'cover') return door.open ? 'close' : 'open';
  if (door.doorKind === 'lock') return door.locked === false ? 'lock' : 'unlock';
  return null;
}

function formatTechnicalTileLines(
  tile: Extract<HouseTile, { kind: 'technical' }>,
  locale: string,
  haDown: boolean,
): string[] {
  const parts: string[] = [];
  for (const s of tile.statuses ?? []) {
    const label = formatHouseName(s.name, s.nameKey, s.nameNumber, null, locale);
    const val =
      s.status.kind === 'power'
        ? formatHousePower(s.status.powerW, { kwOnly: true })
        : formatHouseStatus(s.status, locale);
    parts.push(`${label} ${val}`);
  }
  if (!haDown && tile.gridPowerW != null) {
    parts.push(
      `${formatHouseName('Grid', 'grid', null, null, locale)} ${formatHousePower(tile.gridPowerW, { kwOnly: true })}`,
    );
  }
  if (parts.length <= 1) return parts;
  if (parts.length === 2) return [parts[0] ?? '', parts[1] ?? ''];
  return [parts.slice(0, 2).join(' · '), parts.slice(2).join(' · ')];
}

function formatTechnicalRowNames(names: readonly string[]): string {
  return names
    .map((name, idx) =>
      idx === 0 || name.length === 0 ? name : name.charAt(0).toLowerCase() + name.slice(1),
    )
    .join(', ');
}

export function HousePageScreen({ burrow, initialRoom, initialSheet }: HousePageScreenProps) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const navigate = useNavigateHref();
  const myRole = useMyRole(burrow);
  const isMember = myRole.known && myRole.role !== 'owner';
  const overviewQuery = useHouseOverview(isMember ? null : { params: { burrow } });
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

  if (isMember) {
    return (
      <div className={styles.screen} data-screen="house">
        <div className={styles.emptyState}>
          <h2>{t('house.place')}</h2>
          <p>{t('house.memberNotReady')}</p>
        </div>
      </div>
    );
  }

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
  const downSource = overview.sourcesNotAnswering[0] ?? null;
  const downWords = downSource ? formatHouseSourceNotAnswering(downSource, locale) : null;
  const haDown = overview.sourcesNotAnswering.some((s) => s.engine === 'homeassistant');

  const sendDoorCommand = async (target: DoorConfirmState) => {
    const res = await taps.run(`door:${target.capabilityId}`, target.command, () =>
      doorMut.mutateAsync({
        deviceId: target.deviceId,
        capabilityId: target.capabilityId,
        action: { kind: 'door', command: target.command },
      }),
    );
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
    if (target.command === 'open') showToast(t('house.toast.opened', { name: target.name }));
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
    const dropKey = tileRefKey(tileRefOf(tile));
    const next: HouseTileRef[] = overview.forYou.map(tileRefOf).filter((r) => tileRefKey(r) !== dropKey);
    await forYouSet.mutateAsync({ tiles: next });
  };

  const pinForYouTile = async (ref: HouseTileRef) => {
    const existing = overview.forYou.map(tileRefOf);
    if (existing.length >= HOUSE_FOR_YOU_MAX) return;
    await forYouSet.mutateAsync({ tiles: [...existing, ref] });
    setSheet(null);
  };

  const groupNameOfRoom = (roomId: string): string | undefined =>
    overview.groups.find((g) => g.rooms.some((r) => r.id === roomId))?.name;

  const techNames = formatTechnicalRowNames(
    (overview.technical ?? []).map((d) => formatHouseName(d.name, d.nameKey, d.nameNumber, null, locale)),
  );
  const techSub =
    haDown && downSource
      ? t('house.technicalDownLine', { when: formatHouseTime(downSource.since, { locale }) })
      : t('house.technicalNormal');

  return (
    <div className={styles.screen} data-screen="house">
      <header className={styles.hhead}>
        <div>
          <h1>{t('house.place')}</h1>
          {summaryParts.length > 0 ? (
            <div className={styles.sum}>
              {summaryParts.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </div>
          ) : null}
        </div>
        <div className={styles.hacts}>
          <AppLink href="/chat" className={styles.ask}>
            {agent ? <PrincipalAvatar principal={agent} size={26} /> : <WhombatAvatar size={26} />}
            <span>{t('house.askField', { name: assistantName })}</span>
          </AppLink>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSq)}
            aria-label={t('house.settingsButton')}
            onClick={() => setSheet({ kind: 'settings' })}
          >
            <GearGlyph size={18} strokeWidth={1.8} />
          </button>
        </div>
      </header>

      <main className={styles.hbody} aria-label={overview.name}>
        {downWords ? (
          <div className={styles.alert} role="status">
            <div className={styles.alertBody}>
              <b>{downWords.title}</b>
              <p>{downWords.subtitle}</p>
            </div>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm, styles.alertEnd)}
              onClick={() => setSheet({ kind: 'settings' })}
            >
              {downWords.settingsButton}
            </button>
          </div>
        ) : null}

        <section aria-labelledby="house-foryou-heading">
          <div className={styles.sh}>
            <h2 id="house-foryou-heading">{t('house.forYou')}</h2>
            <span>{t('house.forYouOwnRow')}</span>
            <button type="button" className={styles.shLink} onClick={() => setEditing((v) => !v)}>
              {editing ? t('house.forYouDone') : t('house.forYouChange')}
            </button>
          </div>
          {overview.forYou.length === 0 && !editing ? (
            <p className={styles.hint}>{t('house.forYouEmpty')}</p>
          ) : (
            <>
              <div className={cx(styles.tiles, editing && styles.editing)}>
                {overview.forYou.map((tile) => {
                  const key = tileRefKey(tileRefOf(tile));
                  if (tile.kind === 'room') {
                    const lit = tile.lightsOn > 0;
                    const roomLine = formatHouseRoomLine(tile, locale);
                    const sub = [
                      tile.temperature != null
                        ? formatHouseTemp(tile.temperature, tile.tempUnit, { decimals: 1 })
                        : null,
                      roomLine,
                    ]
                      .filter(Boolean)
                      .join(' · ');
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
                        <span className={styles.tileLn}>{sub}</span>
                      </div>
                    );
                  }
                  if (tile.kind === 'technical') {
                    const lines = formatTechnicalTileLines(tile, locale, haDown);
                    const techTitle = t('house.technicalTileTitle');
                    return (
                      <div key={key} className={cx(styles.tile, tile.stale && styles.stale)}>
                        {!editing ? (
                          <button
                            type="button"
                            className={styles.tileOpen}
                            aria-label={techTitle}
                            onClick={() => setSheet({ kind: 'tech' })}
                          />
                        ) : (
                          <button
                            type="button"
                            className={styles.tileRm}
                            aria-label={t('house.forYouRemoveTile', { name: techTitle })}
                            onClick={() => void removeForYouTile(tile)}
                          >
                            <CloseGlyph size={16} strokeWidth={1.8} />
                          </button>
                        )}
                        <div className={styles.tileTop}>
                          <span className={styles.tileIc}>
                            <TechGlyph size={18} strokeWidth={1.8} />
                          </span>
                          <span className={styles.tileNm}>{techTitle}</span>
                        </div>
                        {lines.map((line) => (
                          <span key={line} className={styles.tileLn}>
                            {line}
                          </span>
                        ))}
                      </div>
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
                    const primaryAction = tile.actions[0];
                    const staleAction = tile.stale && tile.available ? staleDoorActionKind(tile) : null;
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
                        {!editing && primaryAction && tile.canAct && !tile.stale ? (
                          <button
                            type="button"
                            className={cx(styles.btn, styles.btnSm, styles.tileRun)}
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
                        ) : !editing && staleAction ? (
                          <button
                            type="button"
                            className={cx(styles.btn, styles.btnSm, styles.tileRun)}
                            disabled
                          >
                            {formatHouseDoorAction(staleAction, locale)}
                          </button>
                        ) : null}
                      </div>
                    );
                  }
                  if (tile.kind === 'device') {
                    const name = formatHouseName(tile.name, tile.nameKey, tile.nameNumber, null, locale);
                    const tap = taps.entries[tile.capabilityId];
                    const isOn = typeof tap?.optimistic === 'boolean' ? tap.optimistic : Boolean(tile.on);
                    const line = tile.status
                      ? formatHouseStatus(tile.status, locale)
                      : formatHouseStatus({ kind: isOn ? 'on' : 'off' }, locale);
                    return (
                      <div
                        key={key}
                        className={cx(styles.tile, isOn && styles.tileLit, tile.stale && styles.stale)}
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
                            <BulbGlyph size={18} strokeWidth={1.8} />
                          </span>
                          <span className={styles.tileNm}>{name}</span>
                        </div>
                        <span className={styles.tileLn}>
                          {[tile.roomName, line].filter(Boolean).join(' · ')}
                        </span>
                        {!editing && tile.canAct && tile.available && !tile.stale && !tile.doorKind ? (
                          <button
                            type="button"
                            className={styles.tileQa}
                            aria-pressed={isOn}
                            aria-label={name}
                            onClick={() =>
                              void taps.run(tile.capabilityId, !isOn, () =>
                                act.mutateAsync({
                                  deviceId: tile.deviceId,
                                  capabilityId: tile.capabilityId,
                                  action: { kind: isOn ? 'turn_off' : 'turn_on' },
                                }),
                              )
                            }
                          >
                            <BulbGlyph size={18} strokeWidth={1.8} />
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
              <p className={styles.hint}>{editing ? t('house.forYouEditHint') : t('house.forYouHint')}</p>
            </>
          )}
        </section>

        <section aria-labelledby="house-rooms-heading">
          <div className={styles.sh}>
            <h2 id="house-rooms-heading">{t('house.rooms')}</h2>
            <span>
              {t('house.roomsOwnGroups', {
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
                  const sub = [
                    room.temperature != null
                      ? formatHouseTemp(room.temperature, room.tempUnit, { decimals: 1 })
                      : null,
                    roomLine,
                  ]
                    .filter(Boolean)
                    .join(' · ');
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
                      <span className={styles.tileLn}>{sub}</span>
                    </div>
                  );
                })}
              </div>
            </Fragment>
          ))}
        </section>

        {overview.doors && overview.doors.length > 0 ? (
          <section aria-labelledby="house-doors-heading">
            <div className={styles.sh}>
              <h2 id="house-doors-heading">{t('house.doors')}</h2>
            </div>
            <div className={styles.doors}>
              {overview.doors.map((door) => {
                const stateText = formatHouseDoorState(door, locale);
                const isOpen = door.open === true || door.locked === false;
                return (
                  <div key={door.capabilityId} className={cx(styles.door, door.stale && styles.stale)}>
                    <span className={styles.doorIc}>
                      <DoorGlyph doorKind={door.doorKind} size={18} />
                    </span>
                    <div className={styles.doorTx}>
                      <b>{door.name}</b>
                      <small className={cx(isOpen && styles.doorOpen)}>{stateText}</small>
                    </div>
                    {door.canAct && !door.stale && door.actions.length > 0 ? (
                      <div className={styles.doorActions}>
                        {door.actions.map((action) => (
                          <button
                            key={action.kind}
                            type="button"
                            className={cx(styles.btn, styles.btnSm)}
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
                    ) : door.stale && door.available && staleDoorActionKind(door) ? (
                      <div className={styles.doorActions}>
                        <button type="button" className={cx(styles.btn, styles.btnSm)} disabled>
                          {formatHouseDoorAction(staleDoorActionKind(door) as HouseDoorActionKind, locale)}
                        </button>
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
                <small>{techSub}</small>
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
          onClose={() => setSheet(null)}
          onToast={showToast}
        />
      ) : null}

      {sheet?.kind === 'tech' ? (
        <HouseTechnicalSheet
          burrow={burrow}
          devices={overview.technical ?? []}
          assistantName={assistantName}
          agent={agent}
          onClose={() => setSheet(null)}
        />
      ) : null}

      {sheet?.kind === 'pick' ? (
        <HousePickSheet
          burrow={burrow}
          overview={overview}
          onPin={(ref) => void pinForYouTile(ref)}
          onClose={() => setSheet(null)}
        />
      ) : null}

      {sheet?.kind === 'settings' ? (
        <HouseSettingsSheet
          burrow={burrow}
          onClose={() => setSheet(null)}
          onRemoved={() => {
            setSheet(null);
            navigate('/chat');
          }}
          onToast={showToast}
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
