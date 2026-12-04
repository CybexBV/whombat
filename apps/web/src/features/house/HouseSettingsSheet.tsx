import {
  formatHouseError,
  formatHouseName,
  formatHouseTemp,
  formatHouseTime,
  houseAppleHomeAvailable,
  houseRefusal,
  isHouseStaleRefusal,
} from '@whombat/client/house';
import {
  useHouseDevicesPages,
  useHouseDevicesSet,
  useHousePeopleSet,
  useHouseRemove,
  useHouseRoomsSet,
  useHouseSettings,
} from '@whombat/client/house/react';
import type { HouseHaAutomationTarget } from '@whombat/client/house-ha-automations/react';
import { houseHistoryAvailable } from '@whombat/client/house-history';
import { useHouseHistoryImports } from '@whombat/client/house-history/react';
import {
  formatInventoryRowLine,
  houseInventoryAvailable,
  houseInventoryWords,
} from '@whombat/client/house-inventory';
import { useHouseInventory } from '@whombat/client/house-inventory/react';
import { houseMovingWords } from '@whombat/client/house-moving';
import {
  type HouseMovePreviewQuery,
  useHouseMoveMatches,
  useHouseMovingSupported,
} from '@whombat/client/house-moving/react';
import { houseNativeWords } from '@whombat/client/house-native';
import { type BeginHouseSetup, useHouseNativeInstances } from '@whombat/client/house-native/react';
import { useBootstrap, useSessionProtocol, useTheAgent } from '@whombat/client/react';
import type { HouseSettingsResponse, HouseTempUnit } from '@whombat/core';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './House.module.css';
import { type AppleHomeBack, AppleHomeSettingsRow, HouseAppleHomeSubView } from './HouseAppleHomeScreens';
import { HouseHaAutomationPage, HouseHaAutomationsPage } from './HouseHaAutomationsScreens';
import { BackGlyph, CloseGlyph } from './HouseIcons';
import { HouseInventorySubView, type InventoryBack } from './HouseInventoryScreens';
import {
  HouseLaterSettingsRows,
  HouseLaterSettingsView,
  type HouseLaterSub,
  HouseSpotRow,
  houseLaterParent,
  isHouseLaterSub,
} from './HouseLaterSettings';
import { HouseMemberRows, HouseMemberSubView } from './HouseMembersScreens';
import {
  HouseMoveFromHaSection,
  HouseMovePage,
  HouseMovePreviewPage,
  HouseMoveSourcePage,
  HouseMovingSection,
} from './HouseMovingScreens';
import { HouseNativeAddSource, HouseNativeInstancePage, type NativeEscape } from './HouseNativeScreens';
import { HouseMarkPick, HousePlaceSelect } from './HousePlaceMark';
import { HouseRoomScreenPage, HouseRoomScreensSection, type RoomScreenPage } from './HouseRoomScreens';
import { HouseSetupFlow } from './HouseSetupSteps';
import { HouseSourceHistoryRow } from './HouseSourceHistory';
import { useDialogFocus } from './useDialogFocus';

type SettingsSubView =
  | 'main'
  | 'addSource'
  | 'rooms'
  | 'toPlace'
  | 'toMark'
  | 'gone'
  | 'insideTemp'
  | 'limits'
  | 'people'
  | 'member'
  | 'inventory'
  | 'appleHome'
  | 'roomScreen'
  | HouseLaterSub;

/** A page on top of the sub-view it was opened from: the house's own integrations, and moving from Home Assistant. */
type NativeView =
  | { kind: 'setup'; begin: BeginHouseSetup }
  | { kind: 'instance'; instanceId: string }
  | { kind: 'moveSource'; haSourceId: string }
  | { kind: 'movePreview'; query: HouseMovePreviewQuery }
  | { kind: 'move'; moveId: string }
  | { kind: 'haAutomations'; sourceId: string | null }
  | { kind: 'haAutomation'; target: HouseHaAutomationTarget };

/** A page House settings can open on, such as a move the House page asks about. */
export type HouseSettingsPage = Extract<
  NativeView,
  { kind: 'move' | 'moveSource' | 'haAutomations' | 'haAutomation' }
>;

export interface HouseSettingsSheetProps {
  burrow: string;
  /** A page to open at once, like the alarm's settings from its card. */
  initialSub?: 'alarm' | undefined;
  onClose: () => void;
  onRemoved: () => void;
  onToast: (message: string) => void;
  /** Opens on this page; Back goes to the settings themselves. */
  initialPage?: HouseSettingsPage;
}

export function HouseSettingsSheet({
  burrow,
  initialSub,
  onClose,
  onRemoved,
  onToast,
  initialPage,
}: HouseSettingsSheetProps) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const settingsQuery = useHouseSettings({ params: { burrow } });
  const roomsSet = useHouseRoomsSet(burrow);
  const devicesSet = useHouseDevicesSet(burrow);
  const peopleSet = useHousePeopleSet(burrow);
  const removeHouse = useHouseRemove(burrow);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });

  const [sub, setSub] = useState<SettingsSubView>(initialSub ?? 'main');
  // The member whose House permissions are open, and the Home Assistant source whose inventory is open.
  const [memberId, setMemberId] = useState<string | null>(null);
  const [inventorySource, setInventorySource] = useState<string | null>(null);
  // What the open inventory does with Back and Escape first (close its dialog, go back a page).
  const inventoryBack: InventoryBack = useRef(null);
  const protocol = useSessionProtocol();
  const inventory = houseInventoryAvailable({ protocol, owner: true });
  const appleHome = houseAppleHomeAvailable({ protocol, owner: true });
  // What the open Apple Home page does with Back and Escape first (close its question).
  const appleHomeBack: AppleHomeBack = useRef(null);
  const assistantName = useTheAgent(burrow).words.name;
  const [roomScreenPage, setRoomScreenPage] = useState<RoomScreenPage>({ kind: 'add' });
  const [native, setNative] = useState<readonly NativeView[]>(initialPage ? [initialPage] : []);
  const nativeTop = native[native.length - 1] ?? null;
  const pushNative = (view: NativeView) => setNative((stack) => [...stack, view]);
  const popNative = useCallback(() => setNative((stack) => stack.slice(0, -1)), []);
  const openInstance = useCallback(
    (instanceId: string) =>
      setNative((stack) => {
        // From a finished setup, its integration's page takes the setup's place.
        const rest = stack[stack.length - 1]?.kind === 'setup' ? stack.slice(0, -1) : stack;
        return [...rest, { kind: 'instance', instanceId }];
      }),
    [],
  );
  const nativeInstances = useHouseNativeInstances(burrow);
  // A move's preview gives way to the move once it is ready, so Back doesn't offer getting it ready twice.
  const openMove = useCallback(
    (moveId: string) =>
      setNative((stack) => {
        const rest = stack[stack.length - 1]?.kind === 'movePreview' ? stack.slice(0, -1) : stack;
        return [...rest, { kind: 'move', moveId }];
      }),
    [],
  );
  const movingOk = useHouseMovingSupported();
  const hasHa = Boolean(settingsQuery.data?.sources.some((s) => s.engine === 'homeassistant'));
  // Moving shows only where the box answers it, so a box without it looks as it did.
  const moveMatches = useHouseMoveMatches(movingOk && hasHa ? burrow : null);
  // What the open integration page does with Escape first (close its question, keep a removal that runs).
  const nativeEscape: NativeEscape = useRef(null);
  const nw = houseNativeWords(locale);
  const movingWords = houseMovingWords(locale);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeTyped, setRemoveTyped] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const removeDialogRef = useRef<HTMLDivElement>(null);
  const toTop = useCallback(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, []);
  useDialogFocus(true, sheetRef);
  useDialogFocus(confirmRemove, removeDialogRef);

  // A page opened from far down the list starts at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the page changes
  useEffect(toTop, [sub, native.length, memberId, toTop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmRemove) setConfirmRemove(false);
        else if (native.length > 0 && nativeEscape.current?.()) return;
        else if (native.length > 0) popNative();
        else if (sub === 'inventory' && inventoryBack.current?.()) return;
        else if (sub === 'appleHome' && appleHomeBack.current?.()) return;
        else if (sub !== 'main') setSub(houseLaterParent(sub));
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmRemove, sub, onClose, native.length, popNative]);

  const settings = settingsQuery.data;
  const historyOn = houseHistoryAvailable(useSessionProtocol());
  const hasHaSource = settings?.sources.some((src) => src.engine === 'homeassistant') ?? false;
  const historyImports = useHouseHistoryImports(
    historyOn && hasHaSource ? burrow : null,
    { limit: 20 },
    {
      // Follow a running import so the row counts up.
      refetchInterval: (q) =>
        q.state.data?.imports.some((job) => job.state === 'pending' || job.state === 'running')
          ? 3_000
          : false,
    },
  );
  const roomGroups = (settings?.groups ?? []).filter((g) => g.kind === 'rooms');

  const handleSaveError = (err: unknown) => {
    const ref = houseRefusal(err);
    if (isHouseStaleRefusal(err)) {
      void settingsQuery.refetch();
    }
    setErrorMsg(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
  };

  const roomsDraftBase = (s: HouseSettingsResponse) => ({
    revision: s.revision,
    groups: s.groups
      .filter((g) => g.kind === 'rooms')
      .map((g, i) => ({
        id: g.id,
        name: g.name,
        position: i,
        externalFloorId: g.externalFloorId,
      })),
    rooms: s.rooms.map((r, i) => ({
      id: r.id,
      groupId: r.groupId,
      name: r.name,
      icon: r.icon,
      position: i,
      externalAreaId: r.externalAreaId,
    })),
  });

  const addConnection = async (s: HouseSettingsResponse, connectionId: string) => {
    setErrorMsg(null);
    try {
      await roomsSet.mutateAsync({
        ...roomsDraftBase(s),
        addConnectionIds: [connectionId],
      });
      onToast(t('house.settings.saved'));
      setSub('main');
    } catch (err) {
      handleSaveError(err);
    }
  };

  const insideSensorLine = (() => {
    if (!settings || settings.insideSensorIds.length === 0) return t('house.settings.insideTempNone');
    const names = settings.insideSensorIds
      .map((id) => {
        const opt = settings.insideSensorOptions.find((o) => o.capabilityId === id);
        return opt?.roomName ?? opt?.name ?? null;
      })
      .filter((x): x is string => Boolean(x));
    const first = names[0];
    if (!first) return t('house.settings.insideTempNone');
    if (names.length === 1) return t('house.settings.insideTempFrom', { sensors: first });
    const joined =
      names.length === 2
        ? `${names[0]} ${locale.startsWith('nl') ? 'en' : 'and'} ${names[1]}`
        : names.join(', ');
    return t('house.settings.insideTempFrom', { sensors: joined });
  })();

  const limitsLine = (() => {
    const lim = settings?.climateLimits;
    if (!lim || (lim.minTemp == null && lim.maxTemp == null)) return t('house.settings.tempLimitsNone');
    return t('house.settings.tempLimitsRange', {
      min: lim.minTemp != null ? formatHouseTemp(lim.minTemp, lim.unit, { decimals: 0 }) : '–',
      max: lim.maxTemp != null ? formatHouseTemp(lim.maxTemp, lim.unit, { decimals: 0 }) : '–',
    });
  })();

  const matchedUsers = (settings?.peopleMapping ?? []).filter((p) => p.confirmed && p.principalId).length;
  const peopleLine =
    matchedUsers > 0
      ? t('house.settings.haUsersMatched', { count: matchedUsers })
      : t('house.settings.haUsersNone');

  const countLabel = (
    n: number,
    noneKey: Parameters<typeof t>[0],
    oneKey: Parameters<typeof t>[0],
    manyKey: Parameters<typeof t>[0],
  ) => (n === 0 ? t(noneKey) : n === 1 ? t(oneKey) : t(manyKey, { count: n }));

  return (
    <>
      <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
      <div
        ref={sheetRef}
        tabIndex={-1}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={t('house.settings.title')}
      >
        <div className={styles.shd}>
          {sub !== 'main' || nativeTop ? (
            <button
              type="button"
              className={cx(styles.btn, styles.btnSq)}
              onClick={() => {
                setErrorMsg(null);
                if (nativeTop) popNative();
                else if (sub === 'inventory' && inventoryBack.current?.()) return;
                else if (sub === 'appleHome' && appleHomeBack.current?.()) return;
                else setSub(houseLaterParent(sub));
              }}
              aria-label={t('common.back')}
            >
              <BackGlyph size={18} strokeWidth={1.8} />
            </button>
          ) : null}
          <div>
            <h2>{t('house.settings.title')}</h2>
            <small>{t('house.settings.onlyYou')}</small>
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

        <div ref={bodyRef} className={styles.sbd}>
          {errorMsg ? (
            <p className={styles.errorNote} role="alert">
              {errorMsg}
            </p>
          ) : null}

          {!settings ? (
            <p className={styles.hint}>{t('common.loading')}</p>
          ) : nativeTop?.kind === 'setup' ? (
            <HouseSetupFlow
              key={native.length}
              burrow={burrow}
              begin={nativeTop.begin}
              onBack={popNative}
              onOpenInstance={openInstance}
            />
          ) : nativeTop?.kind === 'instance' ? (
            <HouseNativeInstancePage
              key={nativeTop.instanceId}
              burrow={burrow}
              instanceId={nativeTop.instanceId}
              rooms={settings.rooms}
              escapeRef={nativeEscape}
              onSetUp={(begin) => pushNative({ kind: 'setup', begin })}
              onRemoved={(message) => {
                onToast(message);
                popNative();
              }}
              fromHa={({ sourceId, integration }) =>
                hasHa ? (
                  <HouseMoveFromHaSection
                    burrow={burrow}
                    nativeSourceId={sourceId}
                    integration={integration}
                    onPreview={(query) => pushNative({ kind: 'movePreview', query })}
                    onOpenMove={openMove}
                  />
                ) : null
              }
            />
          ) : nativeTop?.kind === 'moveSource' ? (
            <HouseMoveSourcePage
              key={nativeTop.haSourceId}
              burrow={burrow}
              haSourceId={nativeTop.haSourceId}
              sourceName={settings.sources.find((s) => s.id === nativeTop.haSourceId)?.name ?? null}
              onPreview={(query) => pushNative({ kind: 'movePreview', query })}
              onOpenMove={openMove}
              onOpenAutomations={() => pushNative({ kind: 'haAutomations', sourceId: nativeTop.haSourceId })}
            />
          ) : nativeTop?.kind === 'movePreview' ? (
            <HouseMovePreviewPage
              key={native.length}
              burrow={burrow}
              query={nativeTop.query}
              onPrepared={openMove}
              onOpenMove={openMove}
            />
          ) : nativeTop?.kind === 'move' ? (
            <HouseMovePage
              key={nativeTop.moveId}
              burrow={burrow}
              moveId={nativeTop.moveId}
              escapeRef={nativeEscape}
              onOpenHaAutomation={(target) => pushNative({ kind: 'haAutomation', target })}
            />
          ) : nativeTop?.kind === 'haAutomations' ? (
            <HouseHaAutomationsPage
              burrow={burrow}
              sourceId={nativeTop.sourceId}
              onOpen={(target) => pushNative({ kind: 'haAutomation', target })}
            />
          ) : nativeTop?.kind === 'haAutomation' ? (
            <HouseHaAutomationPage
              key={`${nativeTop.target.kind}:${nativeTop.target.haEntityId}`}
              burrow={burrow}
              target={nativeTop.target}
              rooms={settings.rooms}
              escapeRef={nativeEscape}
            />
          ) : sub === 'main' ? (
            <>
              <h3>{t('house.settings.sources')}</h3>
              {settings.sources.map((src) => {
                const line =
                  !src.answering && src.downSince
                    ? t('house.settings.sourceNotAnswering', {
                        when: formatHouseTime(src.downSince, { locale }),
                      })
                    : src.readOnly
                      ? src.engine === 'victron'
                        ? t('house.settings.sourceReadOnly')
                        : t('house.settings.sourceReadOnlyGeneric')
                      : settings.rooms.length > 0
                        ? t('house.settings.sourceAnswering', {
                            devices: src.deviceCount,
                            rooms: settings.rooms.length,
                          })
                        : t('house.settings.sourceAnsweringNoRooms', { devices: src.deviceCount });
                return (
                  <Fragment key={src.id}>
                    <div
                      className={cx(
                        styles.ctl,
                        src.engine === 'homeassistant' && moveMatches.isSuccess && styles.moveSourceRow,
                      )}
                    >
                      <div className={styles.ctlTx}>
                        <b>{src.name}</b>
                        <small>{line}</small>
                      </div>
                      {src.connectionId ? (
                        <div className={styles.ctlEnd}>
                          {src.engine === 'homeassistant' && moveMatches.isSuccess ? (
                            <button
                              type="button"
                              className={cx(styles.btn, styles.btnSm)}
                              onClick={() => pushNative({ kind: 'moveSource', haSourceId: src.id })}
                            >
                              {movingWords.source.title}
                            </button>
                          ) : null}
                          <AppLink
                            href={`/things/connection:${encodeURIComponent(src.connectionId)}`}
                            className={cx(styles.btn, styles.btnSm)}
                            onClick={onClose}
                          >
                            {t('house.settings.connection')}
                          </AppLink>
                        </div>
                      ) : src.nativeInstanceId ? (
                        <div className={styles.ctlEnd}>
                          <button
                            type="button"
                            className={cx(styles.btn, styles.btnSm)}
                            onClick={() => openInstance(src.nativeInstanceId as string)}
                          >
                            {nw.addSource.open}
                          </button>
                        </div>
                      ) : null}
                    </div>
                    {inventory && src.engine === 'homeassistant' ? (
                      <InventorySourceRow
                        burrow={burrow}
                        sourceId={src.id}
                        onOpen={() => {
                          setErrorMsg(null);
                          setInventorySource(src.id);
                          setSub('inventory');
                        }}
                      />
                    ) : null}
                    {src.engine === 'homeassistant' && historyImports.data ? (
                      <HouseSourceHistoryRow sourceId={src.id} jobs={historyImports.data.imports} />
                    ) : null}
                  </Fragment>
                );
              })}
              {(nativeInstances.data?.instances ?? [])
                .filter((inst) => !inst.sourceId)
                .map((inst) => (
                  <div key={inst.id} className={styles.ctl}>
                    <div className={styles.ctlTx}>
                      <b>{inst.title}</b>
                      <small>{nw.instance.notInHouse}</small>
                    </div>
                    <div className={styles.ctlEnd}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        onClick={() => openInstance(inst.id)}
                      >
                        {nw.addSource.open}
                      </button>
                    </div>
                  </div>
                ))}
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{t('house.settings.addSource')}</b>
                  <small>{t('house.settings.addSourceLine')}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => setSub('addSource')}
                  >
                    {t('house.settings.add')}
                  </button>
                </div>
              </div>

              <HouseMovingSection
                burrow={burrow}
                sources={settings.sources}
                onOpenSource={(haSourceId) => pushNative({ kind: 'moveSource', haSourceId })}
                onOpenAutomations={(sourceId) => pushNative({ kind: 'haAutomations', sourceId })}
              />

              <h3>{t('house.settings.roomsAndDevices')}</h3>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>
                    {t('house.settings.roomsSummary', {
                      rooms: settings.rooms.length,
                      groups: roomGroups.length,
                    })}
                  </b>
                  <small>{t('house.settings.roomsLine')}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => setSub('rooms')}
                  >
                    {t('house.forYouChange')}
                  </button>
                </div>
              </div>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>
                    {countLabel(
                      settings.counts.toPlace,
                      'house.settings.toPlaceNone',
                      'house.settings.toPlaceOne',
                      'house.settings.toPlace',
                    )}
                  </b>
                  <small>{t('house.settings.toPlaceLine')}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={settings.counts.toPlace === 0}
                    onClick={() => setSub('toPlace')}
                  >
                    {t('house.settings.place')}
                  </button>
                </div>
              </div>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>
                    {countLabel(
                      settings.counts.toMark,
                      'house.settings.toMarkNone',
                      'house.settings.toMarkOne',
                      'house.settings.toMark',
                    )}
                  </b>
                  <small>{t('house.settings.toMarkLine')}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={settings.counts.toMark === 0}
                    onClick={() => setSub('toMark')}
                  >
                    {t('house.settings.mark')}
                  </button>
                </div>
              </div>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>
                    {countLabel(
                      settings.counts.gone,
                      'house.settings.goneNone',
                      'house.settings.goneOne',
                      'house.settings.gone',
                    )}
                  </b>
                  <small>{t('house.settings.goneLine')}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={settings.counts.gone === 0}
                    onClick={() => setSub('gone')}
                  >
                    {t('house.settings.remove')}
                  </button>
                </div>
              </div>
              {settings.excludedEntities.length > 0 ? (
                <div className={styles.ctl}>
                  <div className={styles.ctlTx}>
                    <b>{t('house.settings.excluded', { count: settings.excludedEntities.length })}</b>
                    <small>{t('house.settings.excludedLine')}</small>
                  </div>
                </div>
              ) : null}

              <h3>{t('house.settings.comfort')}</h3>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{t('house.settings.insideTemp')}</b>
                  <small>{insideSensorLine}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => setSub('insideTemp')}
                  >
                    {t('house.forYouChange')}
                  </button>
                </div>
              </div>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{t('house.settings.tempLimits')}</b>
                  <small>{limitsLine}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => setSub('limits')}
                  >
                    {t('house.forYouChange')}
                  </button>
                </div>
              </div>

              <h3>{t('house.settings.people')}</h3>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{t('house.settings.haUsers')}</b>
                  <small>{peopleLine}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => setSub('people')}
                  >
                    {t('house.settings.check')}
                  </button>
                </div>
              </div>
              <HouseMemberRows
                members={settings.members}
                assistantName={assistantName}
                onOpen={(principalId) => {
                  setErrorMsg(null);
                  setMemberId(principalId);
                  setSub('member');
                }}
              />

              <HouseSpotRow settings={settings} onOpen={() => setSub('spot')} />

              <HouseLaterSettingsRows burrow={burrow} settings={settings} onOpen={setSub} />

              {appleHome ? (
                <AppleHomeSettingsRow
                  burrow={burrow}
                  onOpen={() => {
                    setErrorMsg(null);
                    setSub('appleHome');
                  }}
                />
              ) : null}

              <HouseRoomScreensSection
                burrow={burrow}
                locale={locale}
                onOpen={(page) => {
                  setErrorMsg(null);
                  setRoomScreenPage(page);
                  setSub('roomScreen');
                }}
              />

              <h3>{t('house.settings.thisHouse')}</h3>
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{t('house.settings.removeHouse')}</b>
                  <small>{t('house.settings.removeHouseLine')}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
                    onClick={() => {
                      setRemoveTyped('');
                      setConfirmRemove(true);
                    }}
                  >
                    {t('house.settings.remove')}
                  </button>
                </div>
              </div>
            </>
          ) : isHouseLaterSub(sub) ? (
            <HouseLaterSettingsView
              burrow={burrow}
              sub={sub}
              settings={settings}
              roomsDraftBase={roomsDraftBase}
              setSub={setSub}
              onToast={onToast}
              onError={setErrorMsg}
            />
          ) : sub === 'addSource' ? (
            <HouseNativeAddSource
              burrow={burrow}
              settings={settings}
              busy={roomsSet.isPending}
              onAddConnection={(connectionId) => void addConnection(settings, connectionId)}
              onSetUp={(begin) => pushNative({ kind: 'setup', begin })}
              onOpenInstance={openInstance}
              connectionsFallback={
                <AddSourceSubView
                  settings={settings}
                  busy={roomsSet.isPending}
                  onAdd={(connectionId) => addConnection(settings, connectionId)}
                />
              }
            />
          ) : sub === 'rooms' ? (
            <RoomsGroupsSubView
              settings={settings}
              busy={roomsSet.isPending}
              onSave={async (draft) => {
                setErrorMsg(null);
                try {
                  await roomsSet.mutateAsync(draft);
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : sub === 'toPlace' || sub === 'toMark' || sub === 'gone' ? (
            <DevicesSubView
              burrow={burrow}
              filter={sub === 'toPlace' ? 'to_place' : sub === 'toMark' ? 'to_mark' : 'gone'}
              rooms={settings.rooms}
              busy={devicesSet.isPending}
              onUpdate={async (input) => {
                setErrorMsg(null);
                try {
                  await devicesSet.mutateAsync(input);
                  onToast(t('house.settings.saved'));
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : sub === 'insideTemp' ? (
            <InsideTempSubView
              settings={settings}
              busy={roomsSet.isPending}
              onSave={async (ids) => {
                setErrorMsg(null);
                try {
                  await roomsSet.mutateAsync({ ...roomsDraftBase(settings), insideSensorIds: ids });
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : sub === 'limits' ? (
            <LimitsSubView
              settings={settings}
              busy={roomsSet.isPending}
              onSave={async (limits, unit) => {
                setErrorMsg(null);
                try {
                  await roomsSet.mutateAsync({
                    ...roomsDraftBase(settings),
                    climateLimits: limits,
                    temperatureUnit: unit,
                  });
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : sub === 'member' ? (
            (() => {
              const member = settings.members.find((m) => m.principalId === memberId);
              return member ? (
                <HouseMemberSubView
                  key={member.principalId}
                  burrow={burrow}
                  member={member}
                  assistantName={assistantName}
                  onSaved={(message) => {
                    onToast(message);
                    setSub('main');
                  }}
                  onError={setErrorMsg}
                  onLeave={onClose}
                />
              ) : null;
            })()
          ) : sub === 'appleHome' ? (
            <HouseAppleHomeSubView
              burrow={burrow}
              rooms={settings.rooms}
              backRef={appleHomeBack}
              onToast={onToast}
            />
          ) : sub === 'inventory' && inventorySource ? (
            <HouseInventorySubView
              burrow={burrow}
              sourceId={inventorySource}
              backRef={inventoryBack}
              onToast={onToast}
              onPage={toTop}
            />
          ) : sub === 'roomScreen' ? (
            <HouseRoomScreenPage
              burrow={burrow}
              locale={locale}
              page={roomScreenPage}
              rooms={settings.rooms}
              onDone={() => setSub('main')}
              onToast={onToast}
            />
          ) : (
            <PeopleMappingSubView
              settings={settings}
              principals={(bootstrap?.principals ?? []).filter((p) => p.kind === 'person')}
              busy={peopleSet.isPending}
              onSave={async (mappings) => {
                setErrorMsg(null);
                try {
                  await peopleSet.mutateAsync({ mappings });
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          )}
        </div>
      </div>

      {confirmRemove && settings ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => setConfirmRemove(false)}
            aria-hidden="true"
          />
          <div
            ref={removeDialogRef}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={t('house.settings.removeHouseTitle', { name: settings.name })}
          >
            <h2>{t('house.settings.removeHouseTitle', { name: settings.name })}</h2>
            <p>{t('house.settings.removeHouseBody', { name: settings.name })}</p>
            <input
              type="text"
              className={styles.input}
              value={removeTyped}
              onChange={(e) => setRemoveTyped(e.target.value)}
              placeholder={t('house.settings.removeHousePlaceholder', { name: settings.name })}
              aria-label={t('house.settings.removeHousePlaceholder', { name: settings.name })}
            />
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button type="button" className={styles.btn} onClick={() => setConfirmRemove(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={removeHouse.isPending || removeTyped.trim() !== settings.name.trim()}
                onClick={async () => {
                  setErrorMsg(null);
                  try {
                    await removeHouse.mutateAsync({ name: removeTyped.trim() });
                    setConfirmRemove(false);
                    onToast(t('house.toast.removedHouse'));
                    onRemoved();
                  } catch (err) {
                    setConfirmRemove(false);
                    handleSaveError(err);
                  }
                }}
              >
                {t('house.settings.removeHouseConfirm')}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

function AddSourceSubView({
  settings,
  busy,
  onAdd,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onAdd: (connectionId: string) => Promise<void>;
}) {
  const { t } = useWebI18n();
  return (
    <>
      <h3>{t('house.settings.addSource')}</h3>
      {settings.availableSources.length === 0 ? (
        <p className={styles.hint}>{t('house.settings.addSourceEmpty')}</p>
      ) : (
        settings.availableSources.map((src) => (
          <div key={src.connectionId} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{src.name}</b>
              <small>{src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : src.engine}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                onClick={() => void onAdd(src.connectionId)}
              >
                {t('house.settings.add')}
              </button>
            </div>
          </div>
        ))
      )}
    </>
  );
}

function RoomsGroupsSubView({
  settings,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onSave: (body: Parameters<ReturnType<typeof useHouseRoomsSet>['mutateAsync']>[0]) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [name, setName] = useState(settings.name);
  const [groups, setGroups] = useState(() =>
    settings.groups
      .filter((g) => g.kind === 'rooms')
      .map((g) => ({ id: g.id as string | undefined, name: g.name, externalFloorId: g.externalFloorId })),
  );
  const [rooms, setRooms] = useState(() =>
    settings.rooms.map((r) => ({
      id: r.id as string | undefined,
      groupId: r.groupId as string | undefined,
      groupIndex: undefined as number | undefined,
      name: r.name,
      icon: r.icon,
      externalAreaId: r.externalAreaId,
    })),
  );
  const [newGroup, setNewGroup] = useState('');
  const [newRoom, setNewRoom] = useState('');

  return (
    <>
      <h3>{t('house.settings.houseName')}</h3>
      <input
        type="text"
        className={styles.input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label={t('house.settings.houseName')}
      />

      <h3>{t('house.settings.roomsAndDevices')}</h3>
      {groups.map((g, gi) => (
        <div key={g.id ?? `g-${gi}`} className={styles.ctl}>
          <input
            type="text"
            className={styles.input}
            value={g.name}
            aria-label={t('house.settings.groupLabel')}
            onChange={(e) =>
              setGroups((prev) => prev.map((x, idx) => (idx === gi ? { ...x, name: e.target.value } : x)))
            }
          />
        </div>
      ))}
      <div className={styles.fieldRow}>
        <input
          type="text"
          className={styles.input}
          value={newGroup}
          onChange={(e) => setNewGroup(e.target.value)}
          placeholder={t('house.settings.newGroupPlaceholder')}
        />
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          onClick={() => {
            if (!newGroup.trim()) return;
            setGroups((prev) => [...prev, { id: undefined, name: newGroup.trim(), externalFloorId: null }]);
            setNewGroup('');
          }}
        >
          {t('house.settings.addGroup')}
        </button>
      </div>

      <h3>{t('house.rooms')}</h3>
      {rooms.map((r, ri) => (
        <div key={r.id ?? `r-${ri}`} className={styles.ctl}>
          <input
            type="text"
            className={styles.input}
            value={r.name}
            aria-label={t('house.settings.roomLabel')}
            onChange={(e) =>
              setRooms((prev) => prev.map((x, idx) => (idx === ri ? { ...x, name: e.target.value } : x)))
            }
          />
        </div>
      ))}
      <div className={styles.fieldRow}>
        <input
          type="text"
          className={styles.input}
          value={newRoom}
          onChange={(e) => setNewRoom(e.target.value)}
          placeholder={t('house.settings.newRoomPlaceholder')}
        />
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          onClick={() => {
            const first = groups[0];
            if (!newRoom.trim() || !first) return;
            setRooms((prev) => [
              ...prev,
              {
                id: undefined,
                groupId: first.id,
                groupIndex: first.id ? undefined : 0,
                name: newRoom.trim(),
                icon: 'home',
                externalAreaId: null,
              },
            ]);
            setNewRoom('');
          }}
        >
          {t('house.settings.addRoom')}
        </button>
      </div>

      {settings.newAreas.length > 0 ? (
        <>
          <h3>{t('house.settings.newAreas')}</h3>
          {settings.newAreas.map((area) => (
            <div key={area.externalAreaId} className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{area.name}</b>
                {area.floorName ? <small>{area.floorName}</small> : null}
              </div>
              <div className={styles.ctlEnd}>
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  onClick={() => {
                    const first = groups[0];
                    setRooms((prev) => [
                      ...prev,
                      {
                        id: undefined,
                        groupId: first?.id,
                        groupIndex: first?.id ? undefined : 0,
                        name: area.name,
                        icon: 'home',
                        externalAreaId: area.externalAreaId,
                      },
                    ]);
                  }}
                >
                  {t('house.settings.acceptArea')}
                </button>
              </div>
            </div>
          ))}
        </>
      ) : null}

      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy || !name.trim()}
          onClick={() =>
            void onSave({
              revision: settings.revision,
              name: name.trim(),
              groups: groups.map((g, i) => ({
                ...(g.id ? { id: g.id } : {}),
                name: g.name.trim() || 'Rooms',
                position: i,
                externalFloorId: g.externalFloorId,
              })),
              rooms: rooms.map((r, i) => ({
                ...(r.id ? { id: r.id } : {}),
                ...(r.groupId ? { groupId: r.groupId } : { groupIndex: r.groupIndex ?? 0 }),
                name: r.name.trim() || 'Room',
                icon: r.icon,
                position: i,
                externalAreaId: r.externalAreaId,
              })),
            })
          }
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

function DevicesSubView({
  burrow,
  filter,
  rooms,
  busy,
  onUpdate,
}: {
  burrow: string;
  filter: 'to_place' | 'to_mark' | 'gone';
  rooms: HouseSettingsResponse['rooms'];
  busy: boolean;
  onUpdate: (input: Parameters<ReturnType<typeof useHouseDevicesSet>['mutateAsync']>[0]) => Promise<void>;
}) {
  const { t, tag: locale } = useWebI18n();
  const [q, setQ] = useState('');
  const query = useHouseDevicesPages(burrow, filter, q);

  return (
    <>
      <input
        type="search"
        className={styles.input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('house.settings.searchDevices')}
        aria-label={t('house.settings.searchDevices')}
      />
      {query.isLoading ? (
        <p className={styles.hint}>{t('common.loading')}</p>
      ) : (
        query.devices.map((dev) => {
          const displayName = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
          return (
            <div key={dev.id} className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{displayName}</b>
                <small>{dev.primaryKinds.join(' · ')}</small>
              </div>
              <div className={styles.ctlEnd}>
                {filter === 'to_place' ? (
                  <HousePlaceSelect
                    label={displayName}
                    rooms={rooms}
                    busy={busy}
                    value={dev.placement === 'technical' ? 'technical' : (dev.roomId ?? '')}
                    onPlace={(place) => void onUpdate({ deviceId: dev.id, ...place })}
                  />
                ) : filter === 'to_mark' ? (
                  <HouseMarkPick
                    label={displayName}
                    busy={busy}
                    current={dev.ownerSetClass ? dev.deviceClass : null}
                    onMark={(cls) => void onUpdate({ deviceId: dev.id, deviceClass: cls })}
                  />
                ) : (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
                    disabled={busy}
                    onClick={() => void onUpdate({ deviceId: dev.id, remove: true })}
                  >
                    {t('house.settings.remove')}
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
      {query.hasMore ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            onClick={query.more}
            disabled={query.isFetching}
          >
            {t('house.showMore')}
          </button>
        </div>
      ) : null}
    </>
  );
}

function InsideTempSubView({
  settings,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [selected, setSelected] = useState<Set<string>>(() => new Set(settings.insideSensorIds));

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <>
      <h3>{t('house.settings.insideTemp')}</h3>
      {settings.insideSensorOptions.map((opt) => (
        <div key={opt.capabilityId} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{opt.roomName ?? opt.name}</b>
            {opt.roomName && opt.roomName !== opt.name ? <small>{opt.name}</small> : null}
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              role="switch"
              aria-checked={selected.has(opt.capabilityId)}
              aria-label={opt.roomName ?? opt.name}
              className={styles.sw}
              onClick={() => toggle(opt.capabilityId)}
            />
          </div>
        </div>
      ))}
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy}
          onClick={() => void onSave([...selected])}
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

function LimitsSubView({
  settings,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onSave: (limits: HouseSettingsResponse['climateLimits'], unit: HouseTempUnit) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [unit, setUnit] = useState<HouseTempUnit>(
    settings.temperatureUnit ?? settings.climateLimits?.unit ?? 'C',
  );
  const [minText, setMinText] = useState(
    settings.climateLimits?.minTemp != null ? String(settings.climateLimits.minTemp) : '',
  );
  const [maxText, setMaxText] = useState(
    settings.climateLimits?.maxTemp != null ? String(settings.climateLimits.maxTemp) : '',
  );

  const parseNum = (v: string) => {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  };

  return (
    <>
      <h3>{t('house.settings.tempUnit')}</h3>
      <div className={styles.fieldRow}>
        <fieldset
          className={styles.pick}
          aria-label={t('house.settings.tempUnit')}
          style={{ border: 0, margin: 0 }}
        >
          {(['C', 'F'] as const).map((u) => (
            <button key={u} type="button" aria-pressed={unit === u} onClick={() => setUnit(u)}>
              °{u}
            </button>
          ))}
        </fieldset>
      </div>

      <h3>{t('house.settings.tempLimits')}</h3>
      <div className={styles.fieldCol}>
        <label className={styles.fieldLabel}>
          {t('house.settings.minTemp')} (°{unit})
          <input
            type="number"
            className={styles.input}
            value={minText}
            onChange={(e) => setMinText(e.target.value)}
          />
        </label>
        <label className={styles.fieldLabel}>
          {t('house.settings.maxTemp')} (°{unit})
          <input
            type="number"
            className={styles.input}
            value={maxText}
            onChange={(e) => setMaxText(e.target.value)}
          />
        </label>
      </div>
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button type="button" className={styles.btn} disabled={busy} onClick={() => void onSave(null, unit)}>
          {t('house.settings.clearLimits')}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy}
          onClick={() => {
            const minTemp = parseNum(minText);
            const maxTemp = parseNum(maxText);
            const limits = minTemp === null && maxTemp === null ? null : { minTemp, maxTemp, unit };
            void onSave(limits, unit);
          }}
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

function PeopleMappingSubView({
  settings,
  principals,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  principals: readonly { id: string; name: string }[];
  busy: boolean;
  onSave: (mappings: { id: string; principalId: string | null; confirmed: boolean }[]) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [draft, setDraft] = useState(() =>
    settings.peopleMapping.map((m) => ({
      id: m.id,
      haName: m.haName,
      principalId: m.principalId,
      confirmed: m.confirmed,
    })),
  );

  return (
    <>
      <h3>{t('house.settings.haUsers')}</h3>
      {draft.length === 0 ? (
        <p className={styles.hint}>{t('house.settings.haUsersNone')}</p>
      ) : (
        draft.map((row, idx) => (
          <div key={row.id} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{row.haName}</b>
            </div>
            <div className={styles.ctlEnd}>
              <select
                className={styles.select}
                aria-label={row.haName}
                value={row.principalId ?? ''}
                onChange={(e) => {
                  const val = e.target.value || null;
                  setDraft((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, principalId: val, confirmed: Boolean(val) } : x)),
                  );
                }}
              >
                <option value="">{t('house.settings.unmatched')}</option>
                {principals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))
      )}
      {draft.length > 0 ? (
        <div className={cx(styles.rowEnd, styles.fieldRow)}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnPrimary)}
            disabled={busy}
            onClick={() =>
              void onSave(
                draft.map((d) => ({
                  id: d.id,
                  principalId: d.principalId,
                  confirmed: Boolean(d.principalId && d.confirmed),
                })),
              )
            }
          >
            {t('common.save')}
          </button>
        </div>
      ) : null}
    </>
  );
}

/** The Home Assistant source's inventory row: what it has, read last time, and the way in. */
function InventorySourceRow({
  burrow,
  sourceId,
  onOpen,
}: {
  burrow: string;
  sourceId: string;
  onOpen: () => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const read = useHouseInventory(burrow, { sourceId, section: 'integrations', limit: 1 });
  return (
    <div className={styles.ctl}>
      <div className={styles.ctlTx}>
        <b>{w.title}</b>
        <small>{formatInventoryRowLine(read.data?.summary, locale)}</small>
      </div>
      <div className={styles.ctlEnd}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          onClick={onOpen}
          aria-label={`${w.open} ${w.title}`}
        >
          {w.open}
        </button>
      </div>
    </div>
  );
}
