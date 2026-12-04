import { StackActions, useRoute } from '@react-navigation/native';
import type { BrandMarkName } from '@whombat/brand';
import {
  formatHouseError,
  houseRefusal,
  houseSetupPreviewAvailable,
  isHouseSourceCatalogId,
} from '@whombat/client/house';
import { useHousePreview, useHouseSetup } from '@whombat/client/house/react';
import {
  addSourceFailureText,
  foundInOrder,
  houseEngineMark,
  houseNativeWords,
  integrationMark,
  integrationName,
  integrationsByName,
} from '@whombat/client/house-native';
import { type BeginHouseSetup, useHouseNativeFound } from '@whombat/client/house-native/react';
import { useHomeOverview, useSessionProtocol } from '@whombat/client/react';
import { type HouseDeviceClass, type HousePreviewNativeSource, houseDoorWord } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useMemo, useState } from 'react';
import { Platform, ScrollView, Switch, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { showToast } from '../../data/toast';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Button } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { HouseSetupFlow, MarkTile } from './HouseNativeSetup';

function SetupSwitchRow({
  mark,
  title,
  sub,
  checked,
  first,
  onToggle,
}: {
  mark?: BrandMarkName | null | undefined;
  title: string;
  sub?: string | undefined;
  checked: boolean;
  first: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {mark ? <MarkTile mark={mark} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        {sub ? (
          <Text size={13} color={theme.colors.mut}>
            {sub}
          </Text>
        ) : null}
      </View>
      <View style={{ minHeight: 44, justifyContent: 'center' }}>
        <Switch
          value={checked}
          accessibilityLabel={title}
          onValueChange={onToggle}
          accessibilityRole="switch"
          {...switchColors(theme, checked)}
          // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
          style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
        />
      </View>
    </View>
  );
}

export function HouseSetupScreen() {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const nw = houseNativeWords(locale);
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const navigation = useAppNavigation();
  const route = useRoute();
  const backLabel = (route.params as { back?: string } | undefined)?.back ?? t('managed.back');

  const protocol = useSessionProtocol();
  const hasPreview = !protocol || houseSetupPreviewAvailable(protocol);
  const setup = useHouseSetup(slug);
  const { data: home } = useHomeOverview({ params: { burrow: slug } }, { enabled: !hasPreview });

  const [selectedIds, setSelectedIds] = useState<string[] | undefined>(undefined);
  const [selectedNativeIds, setSelectedNativeIds] = useState<string[] | undefined>(undefined);
  const [picks, setPicks] = useState<Record<string, HouseDeviceClass>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showMoreIntegrations, setShowMoreIntegrations] = useState(false);
  const [activeSetup, setActiveSetup] = useState<BeginHouseSetup | null>(null);

  // Preview all eligible sources once and filter locally as sources are toggled.
  const previewQuery = useHousePreview(slug, { enabled: hasPreview });
  const preview = previewQuery.data;
  const nativeFirst = Boolean(preview && preview.nativeSources !== undefined);
  const foundQuery = useHouseNativeFound(slug, { enabled: nativeFirst });

  const nativeSources = useMemo(() => preview?.nativeSources ?? [], [preview]);

  const sources = useMemo(() => {
    if (preview) return preview.sources;
    if (!hasPreview && home?.things) {
      return home.things
        .filter((th) => th.kind === 'connection' && isHouseSourceCatalogId(th.catalogId))
        .map((th) => ({
          connectionId: th.id.replace(/^connection:/, ''),
          engine:
            th.catalogId === 'victron'
              ? ('victron' as const)
              : th.catalogId === 'unifi_protect'
                ? ('protect' as const)
                : ('homeassistant' as const),
          name: th.name,
          readOnly: th.catalogId !== 'homeassistant',
          selected: selectedIds ? selectedIds.includes(th.id.replace(/^connection:/, '')) : true,
          answering: true,
          roomCount: 0,
          deviceCount: 0,
        }));
    }
    return [];
  }, [preview, hasPreview, home?.things, selectedIds]);

  const effectiveSelected = useMemo(
    () => new Set(selectedIds ?? sources.filter((s) => s.selected).map((s) => s.connectionId)),
    [selectedIds, sources],
  );

  const effectiveNativeSelected = useMemo(
    () => new Set(selectedNativeIds ?? nativeSources.filter((s) => s.selected).map((s) => s.instanceId)),
    [selectedNativeIds, nativeSources],
  );

  const toggleSource = (connectionId: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(connectionId)) next.delete(connectionId);
    else next.add(connectionId);
    setSelectedIds([...next]);
  };

  const toggleNativeSource = (instanceId: string) => {
    const next = new Set(effectiveNativeSelected);
    if (next.has(instanceId)) next.delete(instanceId);
    else next.add(instanceId);
    setSelectedNativeIds([...next]);
  };

  const foundThings = useMemo(
    () => foundInOrder(foundQuery.data?.found ?? []).filter((f) => !f.alreadySetUp),
    [foundQuery.data?.found],
  );

  const allIntegrations = useMemo(
    () => integrationsByName(foundQuery.data?.integrations),
    [foundQuery.data?.integrations],
  );

  const groupsWithRooms = useMemo(() => {
    if (!preview || preview.rooms.length === 0) return [];
    const activeRooms = preview.rooms.filter((r) => {
      if (r.nativeInstanceId) return effectiveNativeSelected.has(r.nativeInstanceId);
      return !r.connectionId || effectiveSelected.has(r.connectionId);
    });
    const activeGroups = preview.groups.filter((g) => {
      if (g.nativeInstanceId) return effectiveNativeSelected.has(g.nativeInstanceId);
      return !g.connectionId || effectiveSelected.has(g.connectionId);
    });
    const byFloor = new Map<string | null, typeof activeRooms>();
    const seenByFloor = new Map<string | null, Set<string>>();
    for (const room of activeRooms) {
      const floorKey = room.externalFloorId;
      const seen = seenByFloor.get(floorKey) ?? new Set<string>();
      const norm = room.name.trim().replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      seenByFloor.set(floorKey, seen);
      const list = byFloor.get(floorKey) ?? [];
      list.push(room);
      byFloor.set(floorKey, list);
    }
    const out: { key: string; name: string; rooms: typeof activeRooms }[] = [];
    for (const g of activeGroups) {
      const rooms = byFloor.get(g.externalFloorId) ?? [];
      if (rooms.length > 0) out.push({ key: g.externalFloorId ?? g.name, name: g.name, rooms });
    }
    const orphan = byFloor.get(null) ?? [];
    if (orphan.length > 0) {
      out.push({ key: '__other__', name: t('house.rooms'), rooms: orphan });
    }
    return out;
  }, [preview, effectiveSelected, effectiveNativeSelected, t]);

  const activeNeedsWord = useMemo(
    () => (preview?.needsWord ?? []).filter((item) => effectiveSelected.has(item.connectionId)),
    [preview, effectiveSelected],
  );

  const kinds: readonly [HouseDeviceClass, string][] = [
    ['everyday', t('house.setup.classEveryday')],
    ['door', t('house.setup.classDoor')],
    ['owner', t('house.setup.classOwner')],
  ];

  const sourceLine = (src: (typeof sources)[number]): string => {
    if (src.engine === 'victron') return t('house.setup.sourceVictronLine');
    if (src.engine === 'protect') return t('house.setup.sourceProtectLine');
    if (src.roomCount > 0) {
      const srcGroups = preview?.groups.filter((g) => g.connectionId === src.connectionId).length ?? 0;
      return t('house.setup.sourceHaLine', {
        rooms: src.roomCount,
        groups: Math.max(1, srcGroups || (preview?.groups.length ?? 1)),
        devices: src.deviceCount,
      });
    }
    return src.readOnly ? t('house.settings.sourceReadOnly') : '';
  };

  const nativeSourceLine = (src: HousePreviewNativeSource): string => {
    if (!src.answering) return t('house.setup.nativeSourceNotAnswering');
    if (src.roomCount === 1 && src.deviceCount === 1) return t('house.setup.nativeSourceOneRoomOneDevice');
    if (src.roomCount === 1) return t('house.setup.nativeSourceOneRoom', { devices: src.deviceCount });
    if (src.roomCount > 1) {
      return t('house.setup.nativeSourceLine', { rooms: src.roomCount, devices: src.deviceCount });
    }
    if (src.deviceCount === 1) return t('house.setup.nativeSourceOneDevice');
    if (src.deviceCount > 1) return t('house.setup.nativeSourceNoRooms', { devices: src.deviceCount });
    return integrationName(src.integration);
  };

  const whatLabel = (item: NonNullable<typeof preview>['needsWord'][number]): string => {
    const base =
      item.what === 'button'
        ? t('house.setup.whatButton')
        : item.what === 'cover'
          ? t('house.setup.whatCover')
          : t('house.setup.whatSwitch');
    if (item.suggestedClass === 'door') {
      const word = t(`house.setup.doorWord.${houseDoorWord(item.name)}`);
      return t('house.setup.whatNamedDoor', { what: base, word });
    }
    return base;
  };

  const onSubmit = async () => {
    setErrorMsg(null);
    const connectionIds = [...effectiveSelected];
    const nativeInstanceIds = nativeFirst ? [...effectiveNativeSelected] : [];
    const deviceClasses = activeNeedsWord.flatMap((item) => {
      const picked = picks[`${item.connectionId}:${item.externalId}`];
      return picked
        ? [{ connectionId: item.connectionId, externalId: item.externalId, deviceClass: picked }]
        : [];
    });
    try {
      await setup.mutateAsync({
        name: t('house.place'),
        connectionIds,
        ...(nativeInstanceIds.length > 0 ? { nativeInstanceIds } : {}),
        ...(deviceClasses.length > 0 ? { deviceClasses } : {}),
      });
      showToast(t('house.setup.readyToast'));
      navigation.dispatch(StackActions.popTo('Tabs', { screen: 'House' }));
    } catch (err) {
      const ref = houseRefusal(err);
      setErrorMsg(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
    }
  };

  const cardStyle = {
    backgroundColor: theme.colors.sf,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.line,
    overflow: 'hidden' as const,
  };

  return (
    <Screen>
      <BackBar
        label={backLabel}
        onPress={() =>
          navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'Settings' })
        }
      />
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: 32 + bottomRoom,
          gap: 20,
        }}
      >
        <View style={{ gap: 4 }}>
          <Text size={25} weight={700} accessibilityRole="header">
            {t('house.setup.title')}
          </Text>
          <Text size={14.5} color={theme.colors.mut}>
            {nativeFirst ? t('house.setup.nativeSubtitle') : t('house.setup.subtitle')}
          </Text>
        </View>

        {errorMsg ? (
          <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
            {errorMsg}
          </Text>
        ) : null}

        {nativeFirst ? (
          <>
            <View style={{ gap: 12 }}>
              <View style={{ gap: 2 }}>
                <Text size={17} weight={700} accessibilityRole="header">
                  {t('house.setup.directTitle')}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {t('house.setup.directHint')}
                </Text>
              </View>

              {nativeSources.length > 0 ? (
                <View style={cardStyle}>
                  {nativeSources.map((src, idx) => (
                    <SetupSwitchRow
                      key={src.instanceId}
                      mark={integrationMark(src.integration)}
                      title={src.title}
                      sub={nativeSourceLine(src)}
                      checked={effectiveNativeSelected.has(src.instanceId)}
                      first={idx === 0}
                      onToggle={() => toggleNativeSource(src.instanceId)}
                    />
                  ))}
                </View>
              ) : null}

              {foundQuery.supported ? (
                <View style={{ gap: 8 }}>
                  <HouseSectionLabel>{t('house.setup.foundTitle')}</HouseSectionLabel>
                  {foundQuery.starting ? (
                    <View
                      style={{
                        backgroundColor: theme.colors.sf,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: theme.colors.line,
                        padding: 14,
                        gap: 4,
                      }}
                    >
                      <Text size={15} weight={600}>
                        {t('house.setup.foundStarting')}
                      </Text>
                      <Text size={13} color={theme.colors.mut}>
                        {nw.addSource.startingLine}
                      </Text>
                    </View>
                  ) : foundQuery.isPending ? (
                    <Text size={14} color={theme.colors.mut}>
                      {t('house.setup.foundLooking')}
                    </Text>
                  ) : foundQuery.isError ? (
                    <View style={{ gap: 8 }}>
                      <Text size={14} color={theme.colors.bad}>
                        {addSourceFailureText(foundQuery.error, locale)}
                      </Text>
                      <Button
                        label={nw.setup.tryAgain}
                        variant="secondary"
                        onPress={() => void foundQuery.refetch()}
                      />
                    </View>
                  ) : foundThings.length > 0 ? (
                    <View style={cardStyle}>
                      {foundThings.map((thing, idx) => (
                        <View
                          key={`${thing.integration}:${thing.key}`}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 12,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            borderTopWidth: idx === 0 ? 0 : 1,
                            borderTopColor: theme.colors.line,
                          }}
                        >
                          <MarkTile mark={integrationMark(thing.integration)} />
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text size={15} weight={600}>
                              {thing.name}
                            </Text>
                            <Text size={13} color={theme.colors.mut}>
                              {interpolate(nw.addSource.foundAt, {
                                integration: integrationName(thing.integration),
                                host: thing.host ?? thing.model ?? '',
                              })}
                            </Text>
                          </View>
                          <Button
                            label={t('house.setup.setUpButton')}
                            accessibilityLabel={`${t('house.setup.setUpButton')}: ${thing.name}`}
                            variant="secondary"
                            onPress={() =>
                              setActiveSetup({
                                integration: thing.integration,
                                purpose: 'new',
                                found: thing,
                              })
                            }
                          />
                        </View>
                      ))}
                    </View>
                  ) : nativeSources.length === 0 ? (
                    <Text size={14} color={theme.colors.mut}>
                      {t('house.setup.foundNone')}
                    </Text>
                  ) : null}

                  {allIntegrations.length > 0 ? (
                    <View style={{ gap: 10 }}>
                      <Button
                        label={
                          showMoreIntegrations
                            ? t('house.setup.hideIntegrations')
                            : t('house.setup.moreIntegrations')
                        }
                        variant="secondary"
                        onPress={() => setShowMoreIntegrations((v) => !v)}
                      />
                      {showMoreIntegrations ? (
                        <View style={cardStyle}>
                          {allIntegrations.map((integ, idx) => {
                            const label = integrationName(integ.id);
                            return (
                              <View
                                key={integ.id}
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 12,
                                  paddingHorizontal: 14,
                                  paddingVertical: 12,
                                  borderTopWidth: idx === 0 ? 0 : 1,
                                  borderTopColor: theme.colors.line,
                                }}
                              >
                                <MarkTile mark={integrationMark(integ.id)} />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                  <Text size={15} weight={600}>
                                    {label}
                                  </Text>
                                </View>
                                <Button
                                  label={t('house.setup.setUpButton')}
                                  accessibilityLabel={`${t('house.setup.setUpButton')}: ${label}`}
                                  variant="secondary"
                                  onPress={() => setActiveSetup({ integration: integ.id, purpose: 'new' })}
                                />
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>

            {groupsWithRooms.length > 0 ? (
              <View style={{ gap: 10 }}>
                <View style={{ gap: 2 }}>
                  <Text size={17} weight={700} accessibilityRole="header">
                    {t('house.setup.roomsTitle')}
                  </Text>
                  <Text size={13} color={theme.colors.mut}>
                    {t('house.setup.nativeRoomsHint')}
                  </Text>
                </View>
                {groupsWithRooms.map((g) => (
                  <View key={g.key} style={{ gap: 6 }}>
                    <HouseSectionLabel>{g.name}</HouseSectionLabel>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {g.rooms.map((r) => (
                        <View
                          key={`${r.nativeInstanceId ?? r.connectionId ?? ''}:${r.externalAreaId}`}
                          style={{
                            paddingHorizontal: 11,
                            paddingVertical: 5,
                            borderRadius: 999,
                            backgroundColor: theme.colors.sf,
                            borderWidth: 1,
                            borderColor: theme.colors.line,
                          }}
                        >
                          <Text size={13.5}>{r.name}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {sources.length > 0 ? (
              <View style={{ gap: 10 }}>
                <View style={{ gap: 2 }}>
                  <Text size={17} weight={700} accessibilityRole="header">
                    {t('house.setup.importTitle')}
                  </Text>
                  <Text size={13} color={theme.colors.mut}>
                    {t('house.setup.importHint')}
                  </Text>
                </View>
                <View style={cardStyle}>
                  {sources.map((src, idx) => (
                    <SetupSwitchRow
                      key={src.connectionId}
                      mark={houseEngineMark(src.engine)}
                      title={t('house.setup.importFrom', { name: src.name })}
                      sub={sourceLine(src)}
                      checked={effectiveSelected.has(src.connectionId)}
                      first={idx === 0}
                      onToggle={() => toggleSource(src.connectionId)}
                    />
                  ))}
                </View>
              </View>
            ) : nativeSources.length === 0 && foundThings.length === 0 && !foundQuery.isPending ? (
              <Text size={14} color={theme.colors.mut}>
                {t('house.setup.nativeEmpty')}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <View style={{ gap: 10 }}>
              <Text size={17} weight={700}>
                {t('house.setup.sources')}
              </Text>
              {previewQuery.isLoading && sources.length === 0 ? (
                <Text size={14} color={theme.colors.mut}>
                  {t('house.setup.loadingPreview')}
                </Text>
              ) : sources.length === 0 ? (
                <Text size={14} color={theme.colors.mut}>
                  {t('house.setup.sourceEmpty')}
                </Text>
              ) : (
                <View style={cardStyle}>
                  {sources.map((src, idx) => (
                    <SetupSwitchRow
                      key={src.connectionId}
                      title={src.name}
                      sub={sourceLine(src)}
                      checked={effectiveSelected.has(src.connectionId)}
                      first={idx === 0}
                      onToggle={() => toggleSource(src.connectionId)}
                    />
                  ))}
                </View>
              )}
            </View>

            {groupsWithRooms.length > 0 ? (
              <View style={{ gap: 10 }}>
                <View style={{ gap: 2 }}>
                  <Text size={17} weight={700}>
                    {t('house.setup.roomsTitle')}
                  </Text>
                  <Text size={13} color={theme.colors.mut}>
                    {t('house.setup.roomsHint')}
                  </Text>
                </View>
                {groupsWithRooms.map((g) => (
                  <View key={g.key} style={{ gap: 6 }}>
                    <HouseSectionLabel>{g.name}</HouseSectionLabel>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {g.rooms.map((r) => (
                        <View
                          key={r.externalAreaId}
                          style={{
                            paddingHorizontal: 11,
                            paddingVertical: 5,
                            borderRadius: 999,
                            backgroundColor: theme.colors.sf,
                            borderWidth: 1,
                            borderColor: theme.colors.line,
                          }}
                        >
                          <Text size={13.5}>{r.name}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}

        {activeNeedsWord.length > 0 ? (
          <View style={{ gap: 10 }}>
            <View style={{ gap: 2 }}>
              <Text size={17} weight={700}>
                {t('house.setup.needsWordTitle')}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {t('house.setup.needsWordHint')}
              </Text>
            </View>
            <View style={cardStyle}>
              {activeNeedsWord.map((item, idx) => {
                const key = `${item.connectionId}:${item.externalId}`;
                const chosen = picks[key] ?? (item.suggestedClass === 'door' ? 'door' : null);
                const detail = [item.roomName, whatLabel(item)].filter(Boolean).join(' · ');
                return (
                  <View
                    key={key}
                    style={{
                      gap: 10,
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <View>
                      <Text size={15} weight={600}>
                        {item.name}
                      </Text>
                      <Text size={13} color={theme.colors.mut}>
                        {detail}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {kinds.map(([val, label]) => (
                        <Button
                          key={val}
                          label={label}
                          variant={chosen === val ? 'primary' : 'secondary'}
                          onPress={() => setPicks((prev) => ({ ...prev, [key]: val }))}
                        />
                      ))}
                    </View>
                  </View>
                );
              })}
            </View>
            <Text size={13} color={theme.colors.mut}>
              {t('house.setup.needsWordFooter')}
            </Text>
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            label={t('house.setup.notNow')}
            variant="secondary"
            style={{ flex: 1 }}
            onPress={() => {
              showToast(t('house.setup.laterToast'));
              if (navigation.canGoBack()) navigation.goBack();
              else navigation.navigate('Tabs', { screen: 'Settings' });
            }}
          />
          <Button
            label={setup.isPending ? t('house.setup.settingUp') : t('house.setup.submit')}
            variant="primary"
            busy={setup.isPending}
            style={{ flex: 1 }}
            onPress={() => void onSubmit()}
          />
        </View>
      </ScrollView>

      <Sheet
        visible={activeSetup !== null}
        onClose={() => setActiveSetup(null)}
        label={
          activeSetup
            ? t('house.setup.sheetTitle', {
                name: activeSetup.found?.name ?? integrationName(activeSetup.integration),
              })
            : t('house.setup.title')
        }
        maxHeight="88%"
        fixedHeight
      >
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 28, gap: 14 }}>
          {activeSetup ? (
            <HouseSetupFlow
              burrow={slug}
              begin={activeSetup}
              addToHouse={false}
              onBack={() => setActiveSetup(null)}
              onDone={(res) => {
                setSelectedNativeIds((prev) => {
                  const base = prev ?? nativeSources.filter((s) => s.selected).map((s) => s.instanceId);
                  return base.includes(res.instanceId) ? base : [...base, res.instanceId];
                });
                void previewQuery.refetch();
                void foundQuery.refetch();
                setActiveSetup(null);
              }}
            />
          ) : null}
        </SheetScrollView>
      </Sheet>
    </Screen>
  );
}
