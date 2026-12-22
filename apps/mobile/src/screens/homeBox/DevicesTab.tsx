/**
 * Home → Devices on the phone (Whombat Home's design reference, devices at phone width): the makers as chips (All,
 * KNX, Shelly, …, Differs with its count in amber), Find, then every device as a row (its name and room, where it comes
 * from in small mono and whether it matches Home Assistant, its value now), the count shown and the values in all
 * under them, and Show more while the Home box has more. Each row opens the device, the Victron GX and the car charger
 * Energy.
 */
import { keepPreviousData, useQueries } from '@tanstack/react-query';
import {
  type HomeBoxApi,
  HomeBoxError,
  type HomeDevicesFilter,
  type HomeTarget,
  type HomeViewOptions,
  homeBoxWords,
} from '@whombat/client/home-box';
import { homeBoxQueryKey, type useHomeDevices } from '@whombat/client/home-box/react';
import { homeChannelsWords, homeDevicesListView, homeDiscoveryWords } from '@whombat/client/home-box-app';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { homeDevicesInput, homeDevicesPages } from '../../data/homeSection';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { Search, X } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { hitSlopFor } from '../../ui/touchTarget';
import { HomeBrandMark } from './HomeBrandMark';
import { HomeCard, HomeReading, HomeRow, HomeSmallButton } from './parts';

type DevicesInput = NonNullable<Parameters<typeof useHomeDevices>[1]>;

/** How long Find waits after the last letter before it asks the Home box. */
const FIND_PAUSE_MS = 250;

export function DevicesTab({
  api,
  valuesInAll,
  open,
  onDiscover,
  onSetup,
  o,
}: {
  api: HomeBoxApi | null;
  valuesInAll: number | null;
  open: (to: HomeTarget) => void;
  onDiscover?: () => void;
  /** The owner's channels and local devices, on a Home box that speaks them. */
  onSetup?: () => void;
  o: HomeViewOptions;
}) {
  const w = homeBoxWords(o.locale).devices;
  const dw = homeDiscoveryWords(o.locale);
  const cw = homeChannelsWords(o.locale).entry;
  const { t } = useMobileT();
  const theme = useTheme();
  const [filter, setFilter] = useState<HomeDevicesFilter>({ kind: 'all' });
  const [typed, setTyped] = useState('');
  const [find, setFind] = useState('');
  useEffect(() => {
    if (typed === find) return;
    const id = setTimeout(() => setFind(typed), FIND_PAUSE_MS);
    return () => clearTimeout(id);
  }, [typed, find]);
  // The pages read so far, for this filter and Find; another filter or another word starts at the first page again.
  const asked = JSON.stringify(homeDevicesInput(filter, find));
  const [paging, setPaging] = useState<{ asked: string; after: string[] }>({ asked, after: [] });
  const after = paging.asked === asked ? paging.after : [];
  const pages = useQueries({
    queries: [null, ...after].map((cursor) => {
      const input = homeDevicesInput(filter, find, cursor) as DevicesInput;
      return {
        queryKey: homeBoxQueryKey('devices', input as Record<string, unknown>),
        queryFn: () => (api as HomeBoxApi).call('devices', input),
        enabled: api !== null,
        placeholderData: keepPreviousData,
        retry: (count: number, error: unknown) => !(error instanceof HomeBoxError) && count < 1,
        staleTime: 60_000,
      };
    }),
  });
  const list = homeDevicesPages(pages.map((p) => p.data));
  const view = list ? homeDevicesListView(list, filter, valuesInAll, o) : null;
  const first = pages[0];
  const more = list?.next ?? null;
  const loadingMore = pages.some((p) => p.isFetching && !p.data);

  return (
    <>
      <View accessibilityLabel={w.filters} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(view?.chips ?? []).map((chip) => (
          <Touchable
            key={chip.id}
            accessibilityRole="button"
            accessibilityState={{ selected: chip.pressed }}
            accessibilityLabel={`${chip.label}, ${chip.count}`}
            feedback={chip.pressed ? 'fade' : 'wash'}
            ringRadius={22}
            onPress={() => setFilter(chip.filter)}
            style={{
              minHeight: 44,
              paddingHorizontal: 14,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: chip.pressed ? theme.colors.btn : theme.colors.line2,
              backgroundColor: chip.pressed ? theme.colors.btn : theme.colors.sf,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {chip.filter.kind === 'maker' ? (
              <HomeBrandMark
                maker={chip.filter.maker}
                size={15}
                color={chip.pressed ? theme.colors.btnfg : theme.colors.ink2}
              />
            ) : null}
            <Text size={14} weight={600} color={chip.pressed ? theme.colors.btnfg : theme.colors.ink}>
              {chip.label}
            </Text>
            <Text
              size={12}
              mono
              color={chip.pressed ? theme.colors.btnfg : chip.warn ? theme.colors.warnText : theme.colors.mut}
            >
              {chip.count}
            </Text>
          </Touchable>
        ))}
        {onDiscover ? <HomeSmallButton label={dw.addDevices} onPress={onDiscover} /> : null}
        {onSetup ? <HomeSmallButton label={cw.open} accessibilityLabel={cw.line} onPress={onSetup} /> : null}
      </View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingLeft: 12,
          paddingRight: 4,
          minHeight: 44,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Search size={16} color={theme.colors.mut} strokeWidth={1.75} />
        <TextInput
          value={typed}
          onChangeText={setTyped}
          placeholder={w.findPlaceholder}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.findPlaceholder}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          maxLength={80}
          cursorColor={theme.colors.ink}
          selectionColor={theme.colors.brand}
          style={{
            flex: 1,
            minHeight: 44,
            color: theme.colors.ink,
            ...textMetrics({ size: 15 }),
            includeFontPadding: false,
          }}
        />
        {typed ? (
          <Touchable
            onPress={() => setTyped('')}
            accessibilityLabel={t('screens.clear-search')}
            ringRadius={16}
            hitSlop={hitSlopFor(34)}
            style={{ width: 34, height: 34, alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={16} color={theme.colors.mut} strokeWidth={2} />
          </Touchable>
        ) : null}
      </View>
      {!view ? (
        <HomeReading failed={!!first?.isError} onRetry={() => void first?.refetch()} />
      ) : (
        <HomeCard>
          {view.rows.length ? (
            view.rows.map((row, i) => (
              <HomeRow
                key={row.id}
                first={i === 0}
                name={row.name}
                nameAfter={row.room}
                where={row.where}
                // Only while Home compares anything: else every row would say the same nothing.
                whereAfter={view.compared ? row.compare.label : null}
                // Not responding or a low battery (Home API 2.8), small under the name.
                note={row.health?.label ?? null}
                noteWarn
                value={row.now}
                // A difference says so small under the value too, in amber, as the web's rows do.
                valueSub={row.compare.tone === 'warn' ? row.compare.label : null}
                valueSubWarn
                off={row.off}
                onPress={() => open(row.to)}
              />
            ))
          ) : (
            <View style={{ paddingVertical: 18, paddingHorizontal: 16 }}>
              <Text size={14} color={theme.colors.mut}>
                {w.empty}
              </Text>
            </View>
          )}
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              columnGap: 12,
              rowGap: 4,
              paddingVertical: 14,
              paddingHorizontal: 20,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={13} color={theme.colors.mut}>
              {view.showing}
            </Text>
            {view.values ? (
              <Text size={13} color={theme.colors.mut}>
                {view.values}
              </Text>
            ) : null}
          </View>
        </HomeCard>
      )}
      {more ? (
        <HomeSmallButton
          label={w.loadMore}
          disabled={loadingMore}
          onPress={() => setPaging({ asked, after: [...after, more] })}
        />
      ) : null}
    </>
  );
}
