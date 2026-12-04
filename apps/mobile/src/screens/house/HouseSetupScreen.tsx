import { StackActions, useRoute } from '@react-navigation/native';
import {
  formatHouseError,
  houseRefusal,
  houseSetupPreviewAvailable,
  isHouseSourceCatalogId,
} from '@whombat/client/house';
import { useHousePreview, useHouseSetup } from '@whombat/client/house/react';
import { useHomeOverview, useSessionProtocol } from '@whombat/client/react';
import type { HouseDeviceClass } from '@whombat/core';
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
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';

export function HouseSetupScreen() {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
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
  const [picks, setPicks] = useState<Record<string, HouseDeviceClass>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Preview all eligible sources once and filter locally as sources are toggled.
  const previewQuery = useHousePreview(slug, { enabled: hasPreview });
  const preview = previewQuery.data;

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

  const toggleSource = (connectionId: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(connectionId)) next.delete(connectionId);
    else next.add(connectionId);
    setSelectedIds([...next]);
  };

  const groupsWithRooms = useMemo(() => {
    if (!preview || preview.rooms.length === 0) return [];
    const activeRooms = preview.rooms.filter((r) => !r.connectionId || effectiveSelected.has(r.connectionId));
    const activeGroups = preview.groups.filter(
      (g) => !g.connectionId || effectiveSelected.has(g.connectionId),
    );
    const byFloor = new Map<string | null, typeof activeRooms>();
    for (const room of activeRooms) {
      const list = byFloor.get(room.externalFloorId) ?? [];
      list.push(room);
      byFloor.set(room.externalFloorId, list);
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
  }, [preview, effectiveSelected, t]);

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
      return t('house.setup.sourceHaLine', {
        rooms: src.roomCount,
        groups: Math.max(1, preview?.groups.length ?? 1),
        devices: src.deviceCount,
      });
    }
    return src.readOnly ? t('house.settings.sourceReadOnly') : '';
  };

  const whatLabel = (item: NonNullable<typeof preview>['needsWord'][number]): string => {
    const base =
      item.what === 'button'
        ? t('house.setup.whatButton')
        : item.what === 'cover'
          ? t('house.setup.whatCover')
          : t('house.setup.whatSwitch');
    if (item.suggestedClass === 'door') {
      const lower = item.name.toLowerCase();
      const word = lower.includes('garage') ? 'garage' : lower.includes('poort') ? 'gate' : 'door';
      return t('house.setup.whatNamedDoor', { what: base, word });
    }
    return base;
  };

  const onSubmit = async () => {
    setErrorMsg(null);
    const connectionIds = [...effectiveSelected];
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
        ...(deviceClasses.length > 0 ? { deviceClasses } : {}),
      });
      showToast(t('house.setup.readyToast'));
      navigation.dispatch(StackActions.popTo('Tabs', { screen: 'House' }));
    } catch (err) {
      const ref = houseRefusal(err);
      setErrorMsg(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
    }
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
            {t('house.setup.subtitle')}
          </Text>
        </View>

        {errorMsg ? (
          <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
            {errorMsg}
          </Text>
        ) : null}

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
            <View
              style={{
                backgroundColor: theme.colors.sf,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line,
                overflow: 'hidden',
              }}
            >
              {sources.map((src, idx) => {
                const checked = effectiveSelected.has(src.connectionId);
                const sub = sourceLine(src);
                return (
                  <View
                    key={src.connectionId}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text size={15} weight={600}>
                        {src.name}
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
                        accessibilityLabel={src.name}
                        onValueChange={() => toggleSource(src.connectionId)}
                        accessibilityRole="switch"
                        {...switchColors(theme, checked)}
                        // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                        style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                      />
                    </View>
                  </View>
                );
              })}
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
            <View
              style={{
                backgroundColor: theme.colors.sf,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line,
                overflow: 'hidden',
              }}
            >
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
    </Screen>
  );
}
