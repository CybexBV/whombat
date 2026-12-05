import {
  formatHouseError,
  formatHouseOwnName,
  formatHouseTemp,
  formatHouseTime,
  houseAppleHomeAvailable,
  houseAppleHomeWords,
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
import { houseHaAutomationsText } from '@whombat/client/house-ha-automations';
import type { HouseHaAutomationTarget } from '@whombat/client/house-ha-automations/react';
import {
  houseEnergyPicksAvailable,
  houseEnergyPicksWords,
  houseHistoryAvailable,
} from '@whombat/client/house-history';
import { useHouseHistoryImports } from '@whombat/client/house-history/react';
import { houseInventoryAvailable, houseInventoryWords } from '@whombat/client/house-inventory';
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
import { houseRoomScreensWords } from '@whombat/client/house-room-screens';
import { houseSwitchOffAvailable, houseSwitchOffWords } from '@whombat/client/house-switch-off';
import { useBootstrap, useSessionProtocol } from '@whombat/client/react';
import type { HouseSettingsResponse } from '@whombat/core/contracts';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, type ScrollView, TextInput, View } from 'react-native';
import { useTheAgentHere } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronLeft } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { type AppleHomeBack, AppleHomeSettingsRow, HouseAppleHomePage } from './HouseAppleHomeScreens';
import {
  HouseAutomationsSettingsRows,
  type HouseAutomationsSub,
  HouseHelpersPage,
  HouseSequenceDetailPage,
  HouseSequencesPage,
  houseAutomationsParent,
  houseAutomationsTitle,
  isHouseAutomationsSub,
} from './HouseAutomationsScreens';
import { EnergyPicksSettingsRow, HouseEnergyPicksPage } from './HouseEnergyPicksScreens';
import { HouseHaAutomationPage, HouseHaAutomationsPage } from './HouseHaAutomationsScreens';
import { HouseSectionLabel } from './HouseIcons';
import { HouseInventoryPage, type InventoryBack, InventorySourceRow } from './HouseInventoryScreens';
import {
  HouseLaterSettingsRows,
  HouseLaterSettingsView,
  type HouseLaterSub,
  HouseSpotRow,
  houseLaterParent,
  houseLaterTitle,
  isHouseLaterSub,
} from './HouseLaterSettings';
import { HouseMemberPage, HouseMemberRows } from './HouseMembersScreens';
import {
  HouseMoveFromHaSection,
  HouseMovePage,
  HouseMovePreviewPage,
  HouseMoveSourcePage,
  HouseMovingSection,
} from './HouseMovingScreens';
import { HouseNativeAddSource, HouseNativeInstancePage } from './HouseNativeScreens';
import { HouseSetupFlow } from './HouseNativeSetup';
import { HouseRoomScreenPage, HouseRoomScreensSection, type RoomScreenPage } from './HouseRoomScreens';
import {
  MobileDoorsEditor,
  MobileTechnicalEditor,
  useShownCount,
  useTechnicalName,
} from './HouseSettingsLists';
import {
  MobileDeviceDrawer,
  MobileInsideTempEditor,
  MobilePeopleMappingEditor,
  MobileRoomsEditor,
  MobileTempLimitsEditor,
} from './HouseSettingsPages';
import { HouseSourceHistoryRow } from './HouseSourceHistory';
import { HaNeedsSourceRow, HouseHaNeedsPage, KeptHaSourceRow } from './HouseSwitchOffScreens';
import { HouseTakeoverFlow } from './HouseTakeoverScreens';
import { type HeaderSave, SettingsPageContext, type SettingsPageFrame } from './settingsGuard';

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

/** A page House settings can open on, such as a move the House screen asks about. */
export type HouseSettingsPage = Extract<
  NativeView,
  { kind: 'move' | 'moveSource' | 'takeover' | 'haAutomations' | 'haAutomation' }
>;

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
  | 'remove'
  | HouseAutomationsSub
  | HouseLaterSub;

export interface HouseSettingsSheetProps {
  burrow: string;
  visible: boolean;
  /** The page it opens on: the alarm card's gear opens Alarm. */
  initialSub?: 'alarm' | undefined;
  onClose: () => void;
  onRemoved: () => void;
  onToast: (message: string) => void;
  /** Opens on this page; Back goes to the settings themselves. */
  initialPage?: HouseSettingsPage | null;
}

export function HouseSettingsSheet({
  burrow,
  visible,
  initialSub,
  onClose,
  onRemoved,
  onToast,
  initialPage,
}: HouseSettingsSheetProps) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const navigation = useAppNavigation();

  const settingsQuery = useHouseSettings(visible ? { params: { burrow } } : null);
  const roomsSet = useHouseRoomsSet(burrow);
  const devicesSet = useHouseDevicesSet(burrow);
  const peopleSet = useHousePeopleSet(burrow);
  const removeHouse = useHouseRemove(burrow);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });

  const [sub, setSub] = useState<SettingsSubView>('main');
  const [memberId, setMemberId] = useState<string | null>(null);
  const [inventorySource, setInventorySource] = useState<string | null>(null);
  const [sequenceId, setSequenceId] = useState<string | null>(null);
  const inventoryBack: InventoryBack = useRef(null);
  // The page Back goes to inside the inventory or Apple Home, when it doesn't leave them.
  const [innerBackTo, setInnerBackTo] = useState<string | null>(null);
  const protocol = useSessionProtocol();
  const inventory = houseInventoryAvailable({ protocol, owner: true });
  const switchOff = houseSwitchOffAvailable({ protocol, owner: true });
  const appleHome = houseAppleHomeAvailable({ protocol, owner: true });
  const energyPicks = houseEnergyPicksAvailable({ protocol, owner: true });
  const appleHomeBack: AppleHomeBack = useRef(null);
  const assistantName = useTheAgentHere()?.name ?? '';
  const [roomScreenPage, setRoomScreenPage] = useState<RoomScreenPage>({ kind: 'add' });
  const [removeTyped, setRemoveTyped] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [native, setNative] = useState<readonly NativeView[]>([]);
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
  const nativeInstances = useHouseNativeInstances(burrow, { enabled: visible });
  const nw = houseNativeWords(locale);
  const movingWords = houseMovingWords(locale);
  const switchOffWords = houseSwitchOffWords(locale);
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
  const moveMatches = useHouseMoveMatches(visible && movingOk && hasHa ? burrow : null);
  const scrollRef = useRef<ScrollView>(null);
  const toTop = useCallback(() => scrollRef.current?.scrollTo({ y: 0, animated: false }), []);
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
  // At the commit, before the scroll view says where a shorter page left it.
  useLayoutEffect(() => {
    const from = shownKey.current;
    if (from === pageKey) return;
    shownKey.current = pageKey;
    const back = isBackTo(from, pageKey);
    if (!back) offsets.current.delete(pageKey);
    const y = back ? (offsets.current.get(pageKey) ?? 0) : 0;
    // Once the page it goes to is laid out, so its full height is there to scroll in.
    const frame = requestAnimationFrame(() => scrollRef.current?.scrollTo({ y, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [pageKey]);

  // What the open page tells the sheet: changes not saved yet, and its Save for the header.
  const unsaved = useRef(false);
  const [headerSave, setHeaderSave] = useState<HeaderSave | null>(null);
  const pageFrame = useMemo<SettingsPageFrame>(() => ({ unsaved, setHeaderSave }), []);
  /** Leaves the page, asking first when it holds changes not saved yet. */
  const leave = (go: () => void) => {
    if (!unsaved.current) {
      go();
      return;
    }
    Alert.alert(t('house.settings.discardTitle'), undefined, [
      { text: t('house.settings.keepEditing'), style: 'cancel' },
      {
        text: t('house.settings.discard'),
        style: 'destructive',
        onPress: () => {
          unsaved.current = false;
          go();
        },
      },
    ]);
  };

  useEffect(() => {
    if (!visible) {
      // Closing the sheet leaves a setup too: its view unmounts and cancels it.
      offsets.current.clear();
      setNative([]);
      setSub('main');
      setMemberId(null);
      setInventorySource(null);
      setSequenceId(null);
      setRemoveTyped('');
      setErrorMsg(null);
    } else {
      if (initialPage) setNative([initialPage]);
      if (initialSub) setSub(initialSub);
    }
  }, [visible, initialPage, initialSub]);

  const settings = settingsQuery.data;
  const historyOn = houseHistoryAvailable(useSessionProtocol());
  const hasHaSource = settings?.sources.some((src) => src.engine === 'homeassistant') ?? false;
  const historyImports = useHouseHistoryImports(
    visible && historyOn && hasHaSource ? burrow : null,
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
    if (isHouseStaleRefusal(err)) void settingsQuery.refetch();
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

  const addConnection = async (current: HouseSettingsResponse, connectionId: string) => {
    setErrorMsg(null);
    try {
      await roomsSet.mutateAsync({
        ...roomsDraftBase(current),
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

  const inputStyle = {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    color: theme.colors.ink,
    fontSize: 15,
  } as const;

  /** A page's name in the header and in Back's label. */
  const subTitle = (page: SettingsSubView): string => {
    switch (page) {
      case 'main':
        return t('house.settings.title');
      case 'addSource':
        return t('house.settings.addSource');
      case 'rooms':
        return t('house.settings.roomsAndDevices');
      case 'doors':
        return t('house.doors');
      case 'technical':
        return technicalName;
      case 'toPlace':
        return t('house.settings.place');
      case 'toMark':
        return t('house.settings.whoUses');
      case 'gone':
        return t('house.settings.remove');
      case 'insideTemp':
        return t('house.settings.insideTemp');
      case 'limits':
        return t('house.settings.tempLimits');
      case 'people':
        return t('house.settings.haUsers');
      case 'member':
        return t('house.settings.people');
      case 'inventory':
        return houseInventoryWords(locale).title;
      case 'haNeeds':
        return houseSwitchOffWords(locale).title;
      case 'energyPicks':
        return houseEnergyPicksWords(locale).title;
      case 'appleHome':
        return houseAppleHomeWords(locale).title;
      case 'roomScreen':
        return houseRoomScreensWords(locale).title;
      case 'remove':
        return t('house.settings.removeHouse');
      default:
        return isHouseAutomationsSub(page)
          ? houseAutomationsTitle(page, locale)
          : houseLaterTitle(page, locale);
    }
  };
  const nativeTitle = (view: NativeView): string => {
    switch (view.kind) {
      case 'setup':
        return nw.addSource.title;
      case 'instance':
        return (
          nativeInstances.data?.instances.find((i) => i.id === view.instanceId)?.title ??
          t('house.settings.title')
        );
      case 'moveSource':
      case 'movePreview':
      case 'move':
        return movingWords.section.title;
      case 'takeover':
        return movingWords.takeover.title;
      case 'haAutomations':
      case 'haAutomation':
        return houseHaAutomationsText(locale).title;
    }
  };
  const title = nativeTop ? nativeTitle(nativeTop) : subTitle(sub);
  // Back names the page it goes to.
  const backToTitle =
    !nativeTop && (sub === 'inventory' || sub === 'appleHome') && innerBackTo
      ? innerBackTo
      : native.length > 1
        ? nativeTitle(native[native.length - 2] as NativeView)
        : nativeTop
          ? subTitle(sub)
          : subTitle(isHouseAutomationsSub(sub) ? houseAutomationsParent(sub) : houseLaterParent(sub));

  const goBack = () => {
    setErrorMsg(null);
    // The inventory goes back a page of its own first, and Apple Home closes its question.
    if (!nativeTop && sub === 'inventory' && inventoryBack.current?.()) return;
    if (!nativeTop && sub === 'appleHome' && appleHomeBack.current?.()) return;
    leave(() => {
      if (nativeTop) popNative();
      else setSub(isHouseAutomationsSub(sub) ? houseAutomationsParent(sub) : houseLaterParent(sub));
    });
  };

  // Out of the scrolling part, so Back and a long page's Save stay in reach.
  const backHeader = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 18,
        paddingBottom: 12,
      }}
    >
      <Touchable
        onPress={goBack}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={t('house.settings.backTo', { page: backToTitle })}
        style={{
          minWidth: 44,
          minHeight: 44,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ChevronLeft size={20} color={theme.colors.ink} strokeWidth={1.9} />
      </Touchable>
      <Text size={19} weight={700} accessibilityRole="header" style={{ flex: 1 }}>
        {title}
      </Text>
      {headerSave ? (
        <Button
          label={headerSave.label}
          variant="primary"
          busy={headerSave.busy}
          disabled={headerSave.disabled}
          onPress={headerSave.onPress}
        />
      ) : null}
    </View>
  );
  const onMain = !nativeTop && sub === 'main';

  return (
    <Sheet visible={visible} onClose={onClose} label={t('house.settings.title')} maxHeight="90%" fixedHeight>
      <SettingsPageContext.Provider value={pageFrame}>
        {onMain ? null : backHeader}
        <SheetScrollView
          ref={scrollRef}
          contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 28, gap: 16 }}
          scrollEventThrottle={64}
          onScroll={(e) => offsets.current.set(pageKey, e.nativeEvent.contentOffset.y)}
        >
          {onMain ? (
            <View>
              <Text size={22} weight={700}>
                {t('house.settings.title')}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {t('house.settings.subtitle')}
              </Text>
            </View>
          ) : null}

          {errorMsg ? (
            <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
              {errorMsg}
            </Text>
          ) : null}

          {settingsQuery.isLoading && !settings ? (
            <Text size={14} color={theme.colors.mut}>
              {t('house.loading')}
            </Text>
          ) : null}

          {settings && nativeTop?.kind === 'setup' ? (
            <HouseSetupFlow
              key={native.length}
              burrow={burrow}
              begin={nativeTop.begin}
              onBack={popNative}
              onOpenInstance={openInstance}
            />
          ) : null}
          {settings && nativeTop?.kind === 'instance' ? (
            <HouseNativeInstancePage
              key={nativeTop.instanceId}
              burrow={burrow}
              instanceId={nativeTop.instanceId}
              rooms={settings.rooms}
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
          ) : null}
          {settings && nativeTop?.kind === 'moveSource' ? (
            <HouseMoveSourcePage
              key={nativeTop.haSourceId}
              burrow={burrow}
              haSourceId={nativeTop.haSourceId}
              sourceName={settings.sources.find((s) => s.id === nativeTop.haSourceId)?.name ?? null}
              onPreview={(query) => pushNative({ kind: 'movePreview', query })}
              onOpenMove={openMove}
              onOpenAutomations={() => pushNative({ kind: 'haAutomations', sourceId: nativeTop.haSourceId })}
            />
          ) : null}
          {settings && nativeTop?.kind === 'movePreview' ? (
            <HouseMovePreviewPage
              key={native.length}
              burrow={burrow}
              query={nativeTop.query}
              onPrepared={openMove}
              onOpenMove={openMove}
            />
          ) : null}
          {settings && nativeTop?.kind === 'move' ? (
            <HouseMovePage
              key={nativeTop.moveId}
              burrow={burrow}
              moveId={nativeTop.moveId}
              onOpenHaAutomation={(target) => pushNative({ kind: 'haAutomation', target })}
            />
          ) : null}
          {settings && nativeTop?.kind === 'takeover' ? (
            <HouseTakeoverFlow
              key={nativeTop.offer.key}
              burrow={burrow}
              offer={nativeTop.offer}
              onPrepared={openMove}
              onOpenMove={openMove}
              onClose={popNative}
            />
          ) : null}
          {settings && nativeTop?.kind === 'haAutomations' ? (
            <HouseHaAutomationsPage
              burrow={burrow}
              sourceId={nativeTop.sourceId}
              onOpen={(target) => pushNative({ kind: 'haAutomation', target })}
            />
          ) : null}
          {settings && nativeTop?.kind === 'haAutomation' ? (
            <HouseHaAutomationPage
              key={`${nativeTop.target.kind}:${nativeTop.target.haEntityId}`}
              burrow={burrow}
              target={nativeTop.target}
              rooms={settings.rooms}
            />
          ) : null}

          {settings && !nativeTop && sub === 'main' ? (
            <>
              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.settings.sources')}</HouseSectionLabel>
                {nativeInstances.data?.heldSince ? (
                  <HouseRestoredRow
                    burrow={burrow}
                    words={nw.restored}
                    onStarted={onToast}
                    onFailed={setErrorMsg}
                  />
                ) : null}
                <View>
                  {settings.sources.map((src, idx) => {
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
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            // With Move to Whombat beside the connection, the buttons go under the name.
                            flexWrap:
                              src.engine === 'homeassistant' && moveMatches.isSuccess ? 'wrap' : 'nowrap',
                            gap: 12,
                            paddingVertical: 10,
                            borderTopWidth: idx === 0 ? 0 : 1,
                            borderTopColor: theme.colors.line,
                          }}
                        >
                          <View
                            style={{
                              flex: 1,
                              minWidth: src.engine === 'homeassistant' && moveMatches.isSuccess ? 180 : 0,
                            }}
                          >
                            <Text size={15} weight={600}>
                              {src.name}
                            </Text>
                            <Text
                              size={12.5}
                              color={src.answering ? theme.colors.mut : theme.colors.warnText}
                            >
                              {line}
                            </Text>
                          </View>
                          {src.nativeInstanceId && !src.connectionId ? (
                            <Button
                              label={nw.addSource.open}
                              accessibilityLabel={`${nw.addSource.open}: ${src.name}`}
                              variant="secondary"
                              onPress={() => openInstance(src.nativeInstanceId as string)}
                            />
                          ) : null}
                          {src.connectionId || (src.engine === 'homeassistant' && moveMatches.isSuccess) ? (
                            <View style={{ flexDirection: 'row', gap: 8, marginLeft: 'auto' }}>
                              {src.engine === 'homeassistant' && moveMatches.isSuccess && !src.paused ? (
                                <Button
                                  label={movingWords.source.title}
                                  accessibilityLabel={`${movingWords.source.title}: ${src.name}`}
                                  variant="secondary"
                                  onPress={() => pushNative({ kind: 'moveSource', haSourceId: src.id })}
                                />
                              ) : null}
                              {src.connectionId ? (
                                <Button
                                  label={t('house.settings.sourceOpenConnection')}
                                  accessibilityLabel={`${t('house.settings.sourceOpenConnection')}: ${src.name}`}
                                  variant="secondary"
                                  onPress={() => {
                                    const connId = src.connectionId;
                                    onClose();
                                    if (connId) {
                                      navigation.navigate('Thing', {
                                        thingId: `connection:${connId}`,
                                        title: src.name,
                                        back: t('house.place'),
                                      });
                                    }
                                  }}
                                />
                              ) : null}
                            </View>
                          ) : null}
                        </View>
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
                      <SettingsActionRow
                        key={inst.id}
                        title={inst.title}
                        sub={nw.instance.notInHouse}
                        action={nw.addSource.open}
                        actionLabel={`${nw.addSource.open}: ${inst.title}`}
                        onPress={() => openInstance(inst.id)}
                      />
                    ))}
                  <SettingsActionRow
                    title={t('house.settings.addSource')}
                    sub={t('house.settings.addSourceLine')}
                    action={t('house.settings.add')}
                    actionLabel={t('house.settings.addSource')}
                    first={settings.sources.length === 0}
                    onPress={() => setSub('addSource')}
                  />
                </View>
              </View>

              <HouseMovingSection
                burrow={burrow}
                sources={settings.sources}
                onOpenSource={(haSourceId) => pushNative({ kind: 'moveSource', haSourceId })}
                onOpenAutomations={(sourceId) => pushNative({ kind: 'haAutomations', sourceId })}
              />

              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.settings.roomsAndDevices')}</HouseSectionLabel>
                <View>
                  <SettingsActionRow
                    title={t('house.settings.roomsSummary', {
                      rooms: settings.rooms.length,
                      groups: roomGroups.length,
                    })}
                    sub={t('house.settings.roomsSub')}
                    action={t('house.settings.change')}
                    actionLabel={`${t('house.settings.change')}: ${t('house.settings.roomsAndDevices')}`}
                    first
                    onPress={() => setSub('rooms')}
                  />
                  {/* Only a box that counts them also lists them (`house.devices`' doors and technical lists). */}
                  {settings.counts.doors !== undefined ? (
                    <SettingsActionRow
                      title={t('house.doors')}
                      sub={shownCount(settings.counts.doors)}
                      action={t('house.settings.change')}
                      actionLabel={`${t('house.settings.change')}: ${t('house.doors')}`}
                      onPress={() => setSub('doors')}
                    />
                  ) : null}
                  {settings.counts.technical !== undefined ? (
                    <SettingsActionRow
                      title={technicalName}
                      sub={shownCount(settings.counts.technical)}
                      action={t('house.settings.change')}
                      actionLabel={`${t('house.settings.change')}: ${technicalName}`}
                      onPress={() => setSub('technical')}
                    />
                  ) : null}
                  <SettingsActionRow
                    title={
                      settings.counts.toPlace === 0
                        ? t('house.settings.toPlaceNone')
                        : settings.counts.toPlace === 1
                          ? t('house.settings.toPlaceOne')
                          : t('house.settings.toPlace', { count: settings.counts.toPlace })
                    }
                    sub={t('house.settings.toPlaceSub')}
                    action={t('house.settings.place')}
                    onPress={() => setSub('toPlace')}
                  />
                  {/* Every switch, button and cover starts everyday; this only opens them to fine-tune, so no count. */}
                  <SettingsActionRow
                    title={t('house.settings.whoUses')}
                    sub={t('house.settings.whoUsesSub')}
                    action={t('house.forYouChange')}
                    onPress={() => setSub('toMark')}
                  />
                  <SettingsActionRow
                    title={
                      settings.counts.gone === 0
                        ? t('house.settings.goneNone')
                        : settings.counts.gone === 1
                          ? t('house.settings.gone', { count: 1 })
                          : t('house.settings.gonePlural', { count: settings.counts.gone })
                    }
                    sub={t('house.settings.goneSub')}
                    action={t('house.settings.remove')}
                    onPress={() => setSub('gone')}
                  />
                </View>
              </View>

              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.settings.comfort')}</HouseSectionLabel>
                <View>
                  <SettingsActionRow
                    title={t('house.settings.insideTemp')}
                    sub={insideSensorLine}
                    action={t('house.settings.change')}
                    first
                    onPress={() => setSub('insideTemp')}
                  />
                  <SettingsActionRow
                    title={t('house.settings.tempLimits')}
                    sub={limitsLine}
                    action={t('house.settings.change')}
                    onPress={() => setSub('limits')}
                  />
                </View>
              </View>

              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.settings.people')}</HouseSectionLabel>
                <View>
                  <SettingsActionRow
                    title={t('house.settings.haUsers')}
                    sub={peopleLine}
                    action={t('house.settings.check')}
                    first
                    onPress={() => setSub('people')}
                  />
                  <HouseMemberRows
                    members={settings.members ?? []}
                    assistantName={assistantName}
                    onOpen={(principalId) => {
                      setErrorMsg(null);
                      setMemberId(principalId);
                      setSub('member');
                    }}
                  />
                  <HouseSpotRow settings={settings} onOpen={() => setSub('spot')} />
                </View>
              </View>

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

              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.settings.thisHouse')}</HouseSectionLabel>
                <View>
                  <SettingsActionRow
                    title={t('house.settings.removeHouse')}
                    sub={t('house.settings.removeHouseSub')}
                    action={t('house.settings.remove')}
                    actionLabel={t('house.settings.removeHouse')}
                    first
                    onPress={() => {
                      setRemoveTyped('');
                      setErrorMsg(null);
                      setSub('remove');
                    }}
                  />
                </View>
              </View>
            </>
          ) : null}

          {settings && !nativeTop && sub === 'addSource' ? (
            <HouseNativeAddSource
              burrow={burrow}
              settings={settings}
              busy={roomsSet.isPending}
              onAddConnection={(connectionId) => void addConnection(settings, connectionId)}
              onSetUp={(begin) => pushNative({ kind: 'setup', begin })}
              onOpenInstance={openInstance}
              connectionsFallback={
                <View style={{ gap: 10 }}>
                  {settings.availableSources.length === 0 ? (
                    <Text size={14} color={theme.colors.mut}>
                      {t('house.settings.addSourceEmpty')}
                    </Text>
                  ) : (
                    <View>
                      {settings.availableSources.map((src, idx) => (
                        <View
                          key={src.connectionId}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 12,
                            paddingVertical: 10,
                            borderTopWidth: idx === 0 ? 0 : 1,
                            borderTopColor: theme.colors.line,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text size={15} weight={600}>
                              {src.name}
                            </Text>
                            <Text size={12.5} color={theme.colors.mut}>
                              {src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : src.engine}
                            </Text>
                          </View>
                          <Button
                            label={t('house.settings.add')}
                            variant="secondary"
                            disabled={roomsSet.isPending}
                            onPress={() => void addConnection(settings, src.connectionId)}
                          />
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              }
            />
          ) : null}

          {settings && !nativeTop && sub === 'rooms' ? (
            <MobileRoomsEditor
              settings={settings}
              saving={roomsSet.isPending}
              inputStyle={inputStyle}
              onSave={async (payload) => {
                setErrorMsg(null);
                try {
                  await roomsSet.mutateAsync(payload);
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : null}

          {settings && !nativeTop && (sub === 'doors' || sub === 'technical')
            ? (() => {
                const Editor = sub === 'doors' ? MobileDoorsEditor : MobileTechnicalEditor;
                return (
                  <Editor
                    burrow={burrow}
                    settings={settings}
                    busy={devicesSet.isPending}
                    onUpdate={async (body, options) => {
                      setErrorMsg(null);
                      try {
                        await devicesSet.mutateAsync(body);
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
            : null}

          {settings && !nativeTop && (sub === 'toPlace' || sub === 'toMark' || sub === 'gone') ? (
            <MobileDeviceDrawer
              burrow={burrow}
              filter={sub === 'toPlace' ? 'to_place' : sub === 'toMark' ? 'to_mark' : 'gone'}
              rooms={settings.rooms}
              busy={devicesSet.isPending}
              onUpdate={async (body) => {
                setErrorMsg(null);
                try {
                  await devicesSet.mutateAsync(body);
                  onToast(t('house.settings.saved'));
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : null}

          {settings && !nativeTop && sub === 'insideTemp' ? (
            <MobileInsideTempEditor
              settings={settings}
              saving={roomsSet.isPending}
              onSave={async (sensorIds) => {
                setErrorMsg(null);
                try {
                  await roomsSet.mutateAsync({ ...roomsDraftBase(settings), insideSensorIds: sensorIds });
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : null}

          {settings && !nativeTop && sub === 'limits' ? (
            <MobileTempLimitsEditor
              settings={settings}
              saving={roomsSet.isPending}
              inputStyle={inputStyle}
              onSave={async (unit, minTemp, maxTemp) => {
                setErrorMsg(null);
                try {
                  await roomsSet.mutateAsync({
                    ...roomsDraftBase(settings),
                    temperatureUnit: unit,
                    climateLimits: minTemp == null && maxTemp == null ? null : { minTemp, maxTemp, unit },
                  });
                  onToast(t('house.settings.saved'));
                  setSub('main');
                } catch (err) {
                  handleSaveError(err);
                }
              }}
            />
          ) : null}

          {settings && !nativeTop && sub === 'people' ? (
            <MobilePeopleMappingEditor
              settings={settings}
              principals={(bootstrap?.principals ?? []).filter((p) => p.kind === 'person')}
              saving={peopleSet.isPending}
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
          ) : null}

          {settings && !nativeTop && sub === 'member'
            ? (() => {
                const member = (settings.members ?? []).find((m) => m.principalId === memberId);
                return member ? (
                  <HouseMemberPage
                    key={member.principalId}
                    burrow={burrow}
                    member={member}
                    assistantName={assistantName}
                    onSaved={(message) => {
                      onToast(message);
                      setSub('main');
                    }}
                    onError={setErrorMsg}
                    onPeople={() => {
                      onClose();
                      navigation.navigate('SettingsPeople');
                    }}
                  />
                ) : null;
              })()
            : null}

          {settings && !nativeTop && sub === 'energyPicks' ? (
            <HouseEnergyPicksPage burrow={burrow} onToast={onToast} />
          ) : null}

          {settings && !nativeTop && sub === 'appleHome' ? (
            <HouseAppleHomePage
              burrow={burrow}
              rooms={settings.rooms}
              backRef={appleHomeBack}
              onBackTo={setInnerBackTo}
              onToast={onToast}
            />
          ) : null}

          {settings && !nativeTop && sub === 'roomScreen' ? (
            <HouseRoomScreenPage
              burrow={burrow}
              locale={locale}
              page={roomScreenPage}
              rooms={settings.rooms}
              onDone={() => setSub('main')}
              onToast={onToast}
            />
          ) : null}

          {settings && !nativeTop && sub === 'haNeeds' && inventorySource ? (
            <HouseHaNeedsPage
              key={inventorySource}
              burrow={burrow}
              sourceId={inventorySource}
              onToast={onToast}
              onRemoved={() => {
                setInventorySource(null);
                setSub('main');
              }}
            />
          ) : null}

          {settings && !nativeTop && sub === 'inventory' && inventorySource ? (
            <HouseInventoryPage
              key={inventorySource}
              burrow={burrow}
              sourceId={inventorySource}
              backRef={inventoryBack}
              onBackTo={setInnerBackTo}
              onToast={onToast}
              onPage={toTop}
            />
          ) : null}

          {settings && !nativeTop && isHouseLaterSub(sub) ? (
            <HouseLaterSettingsView
              burrow={burrow}
              sub={sub}
              settings={settings}
              roomsDraftBase={roomsDraftBase}
              inputStyle={inputStyle}
              setSub={(next) => {
                setErrorMsg(null);
                setSub(next);
              }}
              onToast={onToast}
              onError={setErrorMsg}
            />
          ) : null}

          {settings && !nativeTop && sub === 'helpers' ? (
            <HouseHelpersPage burrow={burrow} onToast={onToast} />
          ) : null}

          {settings && !nativeTop && sub === 'sequences' ? (
            <HouseSequencesPage
              burrow={burrow}
              onSelect={(id) => {
                setErrorMsg(null);
                setSequenceId(id);
                setSub('sequenceDetail');
              }}
            />
          ) : null}

          {settings && !nativeTop && sub === 'sequenceDetail' && sequenceId ? (
            <HouseSequenceDetailPage burrow={burrow} sequenceId={sequenceId} />
          ) : null}

          {settings && !nativeTop && sub === 'remove' ? (
            // The person types the name as it shows; the box checks the name it has.
            <View style={{ gap: 12 }}>
              <Text size={16} weight={700}>
                {t('house.settings.removeConfirmTitle', { name: shownName })}
              </Text>
              <Text size={14} color={theme.colors.mut}>
                {t('house.settings.removeConfirmBody', { name: shownName })}
              </Text>
              <TextInput
                style={inputStyle}
                value={removeTyped}
                onChangeText={setRemoveTyped}
                placeholder={t('house.settings.removeConfirmPlaceholder', { name: shownName })}
                placeholderTextColor={theme.colors.mut}
                accessibilityLabel={t('house.settings.houseName')}
                autoCapitalize="none"
              />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button
                  label={t('screens.run.cancel')}
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={() => setSub('main')}
                />
                <Button
                  label={t('house.settings.removeConfirmButton')}
                  variant="danger"
                  style={{ flex: 1 }}
                  disabled={removeTyped.trim() !== shownName || removeHouse.isPending}
                  busy={removeHouse.isPending}
                  onPress={async () => {
                    try {
                      await removeHouse.mutateAsync({ name: settings.name });
                      onToast(t('house.toast.removedHouse'));
                      onRemoved();
                    } catch (err) {
                      handleSaveError(err);
                    }
                  }}
                />
              </View>
            </View>
          ) : null}
        </SheetScrollView>
      </SettingsPageContext.Provider>
    </Sheet>
  );
}

/**
 * Whether going from one page to another is going back, which returns to where the person was on it: to the
 * settings themselves, down the stack of pages opened from one another, or from a page to the one it belongs to.
 */
function isBackTo(from: string, to: string): boolean {
  if (to === 'main') return true;
  const depth = (key: string) => (key.startsWith('native:') ? Number(key.slice(7)) : 0);
  if (depth(from) > depth(to)) return true;
  if (from.startsWith('sequenceDetail:') && to === 'sequences') return true;
  return depth(from) === 0 && houseLaterParent(from) === to;
}

function SettingsActionRow({
  title,
  sub,
  action,
  actionLabel,
  first = false,
  onPress,
}: {
  title: string;
  sub: string;
  action: string;
  /** What a screen reader says for the button; the action and the row's title when not given. */
  actionLabel?: string;
  first?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        <Text size={12.5} color={theme.colors.mut}>
          {sub}
        </Text>
      </View>
      <Button
        label={action}
        accessibilityLabel={actionLabel ?? `${action}: ${title}`}
        variant="secondary"
        onPress={onPress}
      />
    </View>
  );
}

/**
 * A house taken back from a backup file waits for its owner: the old Whombat may still run the same devices, so nothing
 * here controls them until this is pressed.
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
  const theme = useTheme();
  const release = useHouseNativeRelease(burrow);
  return (
    <View
      style={{
        gap: 10,
        padding: 14,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text size={15} weight={600}>
          {words.title}
        </Text>
        <Text size={12.5} color={theme.colors.mut}>
          {words.line}
        </Text>
      </View>
      <Button
        label={words.start}
        busy={release.isPending}
        onPress={() =>
          release.mutate(undefined, {
            // “Started” only when the hold really ended; nothing waiting any more just removes the row.
            onSuccess: (res) => {
              if (res.released) onStarted(words.started);
            },
            onError: () => onFailed(words.failed),
          })
        }
      />
    </View>
  );
}

/** “Answering · 4 devices in 2 rooms”: the rooms this source's devices are in, with one and many said right. */
function sourceAnsweringLine(t: ReturnType<typeof useMobileT>['t'], devices: number, rooms: number): string {
  if (devices === 1) {
    return rooms > 0
      ? t('house.settings.sourceAnsweringOneDeviceRoom')
      : t('house.settings.sourceAnsweringOneDevice');
  }
  if (rooms === 1) return t('house.settings.sourceAnsweringOneRoom', { devices });
  if (rooms > 1) return t('house.settings.sourceAnswering', { devices, rooms });
  return t('house.settings.sourceAnsweringNoRooms', { devices });
}
