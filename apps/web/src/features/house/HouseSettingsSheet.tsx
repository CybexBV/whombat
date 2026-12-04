import {
  formatHouseError,
  formatHouseOwnName,
  formatHouseTemp,
  formatHouseTime,
  houseAppleHomeAvailable,
  houseRefusal,
  isHouseStaleRefusal,
} from '@whombat/client/house';
import {
  useHouseDevicesSet,
  useHousePeopleSet,
  useHouseRemove,
  useHouseRoomsSet,
  useHouseSettings,
} from '@whombat/client/house/react';
import type { HouseHaAutomationTarget } from '@whombat/client/house-ha-automations/react';
import { houseEnergyPicksAvailable, houseHistoryAvailable } from '@whombat/client/house-history';
import { useHouseHistoryImports } from '@whombat/client/house-history/react';
import {
  formatInventoryRowLine,
  houseInventoryAvailable,
  houseInventoryWords,
} from '@whombat/client/house-inventory';
import { useHouseInventory } from '@whombat/client/house-inventory/react';
import { type HouseTakeoverOffer, houseMovingWords } from '@whombat/client/house-moving';
import {
  type HouseMovePreviewQuery,
  useHouseMoveMatches,
  useHouseMovingSupported,
} from '@whombat/client/house-moving/react';
import { houseNativeWords } from '@whombat/client/house-native';
import {
  type BeginHouseSetup,
  useHouseNativeInstances,
  useHouseNativeRelease,
} from '@whombat/client/house-native/react';
import { houseSwitchOffAvailable, houseSwitchOffWords } from '@whombat/client/house-switch-off';
import { useBootstrap, useSessionProtocol, useTheAgent } from '@whombat/client/react';
import type { HouseSettingsResponse } from '@whombat/core';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './House.module.css';
import { type AppleHomeBack, AppleHomeSettingsRow, HouseAppleHomeSubView } from './HouseAppleHomeScreens';
import {
  HouseAutomationsSettingsRows,
  type HouseAutomationsSub,
  HouseHelpersSubView,
  HouseSequenceDetailSubView,
  HouseSequencesSubView,
  houseAutomationsParent,
  isHouseAutomationsSub,
} from './HouseAutomationsScreens';
import { EnergyPicksSettingsRow, HouseEnergyPicksSubView } from './HouseEnergyPicksScreens';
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
import { HouseRoomScreenPage, HouseRoomScreensSection, type RoomScreenPage } from './HouseRoomScreens';
import { DoorsSubView, TechnicalSubView, useShownCount, useTechnicalName } from './HouseSettingsLists';
import {
  AddSourceSubView,
  DevicesSubView,
  InsideTempSubView,
  LimitsSubView,
  PeopleMappingSubView,
  RoomsGroupsSubView,
} from './HouseSettingsPages';
import { HouseSetupFlow } from './HouseSetupSteps';
import { HouseSourceHistoryRow } from './HouseSourceHistory';
import { HaNeedsSourceRow, HouseHaNeedsSubView, KeptHaSourceRow } from './HouseSwitchOffScreens';
import { HouseTakeoverFlow } from './HouseTakeoverScreens';
import { UnsavedContext } from './settingsGuard';
import { useDialogFocus } from './useDialogFocus';

type SettingsSubView =
  | 'main'
  | 'addSource'
  | 'rooms'
  | 'doors'
  | 'technical'
  | 'toPlace'
  | 'toMark'
  | 'gone'
  | 'insideTemp'
  | 'limits'
  | 'people'
  | 'member'
  | 'inventory'
  | 'haNeeds'
  | 'energyPicks'
  | 'appleHome'
  | 'roomScreen'
  | HouseAutomationsSub
  | HouseLaterSub;

/** A page on top of the sub-view it was opened from: the house's own integrations, and moving from Home Assistant. */
type NativeView =
  | { kind: 'setup'; begin: BeginHouseSetup }
  | { kind: 'instance'; instanceId: string }
  | { kind: 'moveSource'; haSourceId: string }
  | { kind: 'movePreview'; query: HouseMovePreviewQuery }
  | { kind: 'move'; moveId: string }
  | { kind: 'takeover'; offer: HouseTakeoverOffer }
  | { kind: 'haAutomations'; sourceId: string | null }
  | { kind: 'haAutomation'; target: HouseHaAutomationTarget };

/** A page House settings can open on, such as a move the House page asks about. */
export type HouseSettingsPage = Extract<
  NativeView,
  { kind: 'move' | 'moveSource' | 'takeover' | 'haAutomations' | 'haAutomation' }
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
  const [sequenceId, setSequenceId] = useState<string | null>(null);
  // What the open inventory does with Back and Escape first (close its dialog, go back a page).
  const inventoryBack: InventoryBack = useRef(null);
  const protocol = useSessionProtocol();
  const inventory = houseInventoryAvailable({ protocol, owner: true });
  const switchOff = houseSwitchOffAvailable({ protocol, owner: true });
  const appleHome = houseAppleHomeAvailable({ protocol, owner: true });
  const energyPicks = houseEnergyPicksAvailable({ protocol, owner: true });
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
  // A move's preview or take-over gives way to the move once it is ready, so Back doesn't offer getting it ready twice.
  const openMove = useCallback(
    (moveId: string) =>
      setNative((stack) => {
        const lastKind = stack[stack.length - 1]?.kind;
        const rest = lastKind === 'movePreview' || lastKind === 'takeover' ? stack.slice(0, -1) : stack;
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
  const switchOffWords = houseSwitchOffWords(locale);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeTyped, setRemoveTyped] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const removeDialogRef = useRef<HTMLDivElement>(null);
  const discardDialogRef = useRef<HTMLDivElement>(null);
  const toTop = useCallback(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, []);
  // What the open page holds that isn't saved yet: leaving it asks first.
  const unsaved = useRef(false);
  const [askDiscard, setAskDiscard] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => {
    if (!unsaved.current) go();
    else setAskDiscard(() => go);
  };
  useDialogFocus(true, sheetRef);
  useDialogFocus(confirmRemove, removeDialogRef);
  useDialogFocus(askDiscard !== null, discardDialogRef);

  // A page opened from far down the list starts at its top; Back, Save and Add come back to where the person was on
  // the page they came from.
  const pageKey = nativeTop
    ? `native:${native.length}`
    : sub === 'member'
      ? `member:${memberId}`
      : sub === 'sequenceDetail'
        ? `sequenceDetail:${sequenceId}`
        : sub;
  const offsets = useRef(new Map<string, number>());
  const shownKey = useRef(pageKey);
  useLayoutEffect(() => {
    const from = shownKey.current;
    if (from === pageKey) return;
    shownKey.current = pageKey;
    const back = isBackTo(from, pageKey);
    if (!back) offsets.current.delete(pageKey);
    if (bodyRef.current) bodyRef.current.scrollTop = back ? (offsets.current.get(pageKey) ?? 0) : 0;
  }, [pageKey]);

  const goBack = () => {
    setErrorMsg(null);
    if (!nativeTop && sub === 'inventory' && inventoryBack.current?.()) return;
    if (!nativeTop && sub === 'appleHome' && appleHomeBack.current?.()) return;
    leave(() => {
      if (nativeTop) popNative();
      else setSub(isHouseAutomationsSub(sub) ? houseAutomationsParent(sub) : houseLaterParent(sub));
    });
  };
  const close = () => leave(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (askDiscard) setAskDiscard(null);
        else if (confirmRemove) setConfirmRemove(false);
        else if (native.length > 0 && nativeEscape.current?.()) return;
        else if (native.length > 0 || sub !== 'main') goBack();
        else close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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
  const shownName = settings ? formatHouseOwnName(settings.name, locale) : '';
  const roomGroups = (settings?.groups ?? []).filter((g) => g.kind === 'rooms');

  const handleSaveError = (err: unknown) => {
    const ref = houseRefusal(err);
    if (isHouseStaleRefusal(err)) {
      void settingsQuery.refetch();
    }
    setErrorMsg(
      formatHouseError(ref?.code, locale, { reason: ref?.reason, automationName: ref?.automationName }),
    );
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
      min: lim.minTemp != null ? formatHouseTemp(lim.minTemp, lim.unit, { decimals: 0, locale }) : '–',
      max: lim.maxTemp != null ? formatHouseTemp(lim.maxTemp, lim.unit, { decimals: 0, locale }) : '–',
    });
  })();

  const matchedUsers = (settings?.peopleMapping ?? []).filter((p) => p.confirmed && p.principalId).length;
  const peopleLine =
    matchedUsers > 0
      ? t('house.settings.haUsersMatched', { count: matchedUsers })
      : t('house.settings.haUsersNone');

  const shownCount = useShownCount();
  const technicalName = useTechnicalName(settings?.groups);

  const countLabel = (
    n: number,
    noneKey: Parameters<typeof t>[0],
    oneKey: Parameters<typeof t>[0],
    manyKey: Parameters<typeof t>[0],
  ) => (n === 0 ? t(noneKey) : n === 1 ? t(oneKey) : t(manyKey, { count: n }));

  return (
    <>
      <div className={styles.scrim} onClick={close} aria-hidden="true" />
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
              onClick={goBack}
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
            onClick={close}
            aria-label={t('common.close')}
          >
            <CloseGlyph size={18} strokeWidth={1.8} />
          </button>
        </div>

        <div
          ref={bodyRef}
          className={styles.sbd}
          onScroll={(e) => offsets.current.set(pageKey, e.currentTarget.scrollTop)}
        >
          <UnsavedContext.Provider value={unsaved}>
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
                onOpenAutomations={() =>
                  pushNative({ kind: 'haAutomations', sourceId: nativeTop.haSourceId })
                }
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
            ) : nativeTop?.kind === 'takeover' ? (
              <HouseTakeoverFlow
                key={nativeTop.offer.key}
                burrow={burrow}
                offer={nativeTop.offer}
                onPrepared={openMove}
                onOpenMove={openMove}
                onClose={popNative}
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
                {nativeInstances.data?.heldSince ? (
                  <HouseRestoredRow
                    burrow={burrow}
                    words={nw.restored}
                    onStarted={onToast}
                    onFailed={setErrorMsg}
                  />
                ) : null}
                {settings.sources.map((src) => {
                  if (src.retired) {
                    return switchOff ? (
                      <KeptHaSourceRow
                        key={src.id}
                        burrow={burrow}
                        source={src}
                        onToast={onToast}
                        onError={setErrorMsg}
                      />
                    ) : null;
                  }
                  const line = src.paused
                    ? switchOffWords.pausedLine
                    : !src.answering && src.downSince
                      ? t('house.settings.sourceNotAnswering', {
                          when: formatHouseTime(src.downSince, { locale }),
                        })
                      : src.readOnly
                        ? src.engine === 'victron'
                          ? t('house.settings.sourceReadOnly')
                          : t('house.settings.sourceReadOnlyGeneric')
                        : sourceAnsweringLine(t, src.deviceCount, src.roomCount ?? 0);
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
                            {src.engine === 'homeassistant' && moveMatches.isSuccess && !src.paused ? (
                              <button
                                type="button"
                                className={cx(styles.btn, styles.btnSm)}
                                aria-label={`${movingWords.source.title}: ${src.name}`}
                                onClick={() => pushNative({ kind: 'moveSource', haSourceId: src.id })}
                              >
                                {movingWords.source.title}
                              </button>
                            ) : null}
                            <AppLink
                              href={`/things/connection:${encodeURIComponent(src.connectionId)}`}
                              className={cx(styles.btn, styles.btnSm)}
                              aria-label={`${t('house.settings.connection')}: ${src.name}`}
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
                              aria-label={`${nw.addSource.open}: ${src.name}`}
                              onClick={() => openInstance(src.nativeInstanceId as string)}
                            >
                              {nw.addSource.open}
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {switchOff && src.engine === 'homeassistant' ? (
                        <HaNeedsSourceRow
                          burrow={burrow}
                          sourceId={src.id}
                          onOpen={() => {
                            setErrorMsg(null);
                            setInventorySource(src.id);
                            setSub('haNeeds');
                          }}
                        />
                      ) : null}
                      {inventory && src.engine === 'homeassistant' && !src.paused ? (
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
                          aria-label={`${nw.addSource.open}: ${inst.title}`}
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
                      aria-label={t('house.settings.addSource')}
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
                      aria-label={`${t('house.forYouChange')}: ${t('house.settings.roomsAndDevices')}`}
                      onClick={() => setSub('rooms')}
                    >
                      {t('house.forYouChange')}
                    </button>
                  </div>
                </div>
                {/* Only a box that counts them also lists them (`house.devices`' doors and technical lists). */}
                {settings.counts.doors !== undefined ? (
                  <div className={styles.ctl} data-house-settings-list="doors">
                    <div className={styles.ctlTx}>
                      <b>{t('house.doors')}</b>
                      <small>{shownCount(settings.counts.doors)}</small>
                    </div>
                    <div className={styles.ctlEnd}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        aria-label={`${t('house.forYouChange')}: ${t('house.doors')}`}
                        onClick={() => setSub('doors')}
                      >
                        {t('house.forYouChange')}
                      </button>
                    </div>
                  </div>
                ) : null}
                {settings.counts.technical !== undefined ? (
                  <div className={styles.ctl} data-house-settings-list="technical">
                    <div className={styles.ctlTx}>
                      <b>{technicalName}</b>
                      <small>{shownCount(settings.counts.technical)}</small>
                    </div>
                    <div className={styles.ctlEnd}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        aria-label={`${t('house.forYouChange')}: ${technicalName}`}
                        onClick={() => setSub('technical')}
                      >
                        {t('house.forYouChange')}
                      </button>
                    </div>
                  </div>
                ) : null}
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
                {/* Every switch, button and cover starts everyday; this only opens them to fine-tune, so no count. */}
                <div className={styles.ctl}>
                  <div className={styles.ctlTx}>
                    <b>{t('house.settings.whoUses')}</b>
                    <small>{t('house.settings.whoUsesLine')}</small>
                  </div>
                  <div className={styles.ctlEnd}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      aria-label={`${t('house.forYouChange')}: ${t('house.settings.whoUses')}`}
                      onClick={() => setSub('toMark')}
                    >
                      {t('house.forYouChange')}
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
                      aria-label={`${t('house.forYouChange')}: ${t('house.settings.insideTemp')}`}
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
                      aria-label={`${t('house.forYouChange')}: ${t('house.settings.tempLimits')}`}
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

                {energyPicks ? (
                  <EnergyPicksSettingsRow
                    burrow={burrow}
                    onOpen={() => {
                      setErrorMsg(null);
                      setSub('energyPicks');
                    }}
                  />
                ) : null}

                <HouseAutomationsSettingsRows
                  burrow={burrow}
                  onOpen={(next) => {
                    setErrorMsg(null);
                    setSub(next);
                  }}
                />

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
                      aria-label={t('house.settings.removeHouse')}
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
            ) : sub === 'helpers' ? (
              <HouseHelpersSubView burrow={burrow} onToast={onToast} />
            ) : sub === 'sequences' ? (
              <HouseSequencesSubView
                burrow={burrow}
                onSelect={(id) => {
                  setErrorMsg(null);
                  setSequenceId(id);
                  setSub('sequenceDetail');
                }}
              />
            ) : sub === 'sequenceDetail' && sequenceId ? (
              <HouseSequenceDetailSubView burrow={burrow} sequenceId={sequenceId} />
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
            ) : sub === 'doors' || sub === 'technical' ? (
              (() => {
                const List = sub === 'doors' ? DoorsSubView : TechnicalSubView;
                return (
                  <List
                    burrow={burrow}
                    settings={settings}
                    busy={devicesSet.isPending}
                    onUpdate={async (input, options) => {
                      setErrorMsg(null);
                      try {
                        await devicesSet.mutateAsync(input);
                        if (!options?.quiet) onToast(t('house.settings.saved'));
                        return true;
                      } catch (err) {
                        handleSaveError(err);
                        return false;
                      }
                    }}
                    onToast={onToast}
                  />
                );
              })()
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
            ) : sub === 'energyPicks' ? (
              <HouseEnergyPicksSubView burrow={burrow} onToast={onToast} />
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
            ) : sub === 'haNeeds' && inventorySource ? (
              <HouseHaNeedsSubView
                burrow={burrow}
                sourceId={inventorySource}
                onToast={onToast}
                onRemoved={() => {
                  setInventorySource(null);
                  setSub('main');
                }}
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
          </UnsavedContext.Provider>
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
            aria-label={t('house.settings.removeHouseTitle', { name: shownName })}
          >
            <h2>{t('house.settings.removeHouseTitle', { name: shownName })}</h2>
            <p>{t('house.settings.removeHouseBody', { name: shownName })}</p>
            <input
              type="text"
              className={styles.input}
              value={removeTyped}
              onChange={(e) => setRemoveTyped(e.target.value)}
              placeholder={t('house.settings.removeHousePlaceholder', { name: shownName })}
              aria-label={t('house.settings.removeHousePlaceholder', { name: shownName })}
            />
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button type="button" className={styles.btn} onClick={() => setConfirmRemove(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={removeHouse.isPending || removeTyped.trim() !== shownName}
                onClick={async () => {
                  setErrorMsg(null);
                  try {
                    // The person types the name as it shows; the box checks the name it has.
                    await removeHouse.mutateAsync({ name: settings.name });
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

      {askDiscard ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => setAskDiscard(null)}
            aria-hidden="true"
          />
          <div
            ref={discardDialogRef}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={t('house.settings.discardTitle')}
          >
            <h2>{t('house.settings.discardTitle')}</h2>
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button type="button" className={styles.btn} onClick={() => setAskDiscard(null)}>
                {t('house.settings.keepEditing')}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                onClick={() => {
                  const go = askDiscard;
                  unsaved.current = false;
                  setAskDiscard(null);
                  go();
                }}
              >
                {t('house.settings.discard')}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * Whether going from one page to another is going back, which returns to where the person was on it: to the
 * settings themselves, down the stack of pages opened from one another, or from a page to the one it belongs to.
 */
/**
 * A house that came back from a backup file waits for its owner: the old Whombat may still run the same devices, so
 * this one controls none of them until the owner starts it here.
 */
function HouseRestoredRow({
  burrow,
  words,
  onStarted,
  onFailed,
}: {
  burrow: string;
  words: ReturnType<typeof houseNativeWords>['restored'];
  onStarted: (message: string) => void;
  onFailed: (message: string) => void;
}) {
  const release = useHouseNativeRelease(burrow);
  return (
    <div className={styles.ctl}>
      <div className={styles.ctlTx}>
        <b>{words.title}</b>
        <small>{words.line}</small>
      </div>
      <div className={styles.ctlEnd}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
          disabled={release.isPending}
          onClick={() =>
            release.mutate(undefined, {
              // “Started” only when the hold really ended; nothing waiting any more just removes the row.
              onSuccess: (res) => {
                if (res.released) onStarted(words.started);
              },
              onError: () => onFailed(words.failed),
            })
          }
        >
          {words.start}
        </button>
      </div>
    </div>
  );
}

function isBackTo(from: string, to: string): boolean {
  if (to === 'main') return true;
  const depth = (key: string) => (key.startsWith('native:') ? Number(key.slice(7)) : 0);
  if (depth(from) > depth(to)) return true;
  if (from.startsWith('sequenceDetail:') && to === 'sequences') return true;
  return depth(from) === 0 && houseLaterParent(from) === to;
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
          aria-label={`${w.open}: ${w.title}`}
        >
          {w.open}
        </button>
      </div>
    </div>
  );
}

/** “Answering · 4 devices in 2 rooms”: the rooms this source's devices are in, with one and many said right. */
function sourceAnsweringLine(t: ReturnType<typeof useWebI18n>['t'], devices: number, rooms: number): string {
  if (devices === 1) {
    return rooms > 0
      ? t('house.settings.sourceAnsweringOneDeviceRoom')
      : t('house.settings.sourceAnsweringOneDevice');
  }
  if (rooms === 1) return t('house.settings.sourceAnsweringOneRoom', { devices });
  if (rooms > 1) return t('house.settings.sourceAnswering', { devices, rooms });
  return t('house.settings.sourceAnsweringNoRooms', { devices });
}
