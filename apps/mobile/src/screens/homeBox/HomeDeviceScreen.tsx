/**
 * A device of Whombat Home on the phone (Whombat Home's design reference, device at phone width): its name with its
 * room and kind, its maker and the Home box's state; its values as tiles (or, for the ventilation, in groups); today's
 * chart (Home's line solid, Home Assistant's dashed under it while Compare runs); where Home reads it (the KNX group
 * addresses, or the Modbus or Shelly address and how often); and how it compares with Home Assistant. While the Home
 * box switches (1.2), a card Set it here under the tiles carries what can be set, with its range and who set it last,
 * and while an owner paused control the page starts with the pause card.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  type HomeDevicePageView,
  homeBoxWords,
  homeDay,
  homeDevicePageView,
  homeHeaderView,
  homeList,
} from '@whombat/client/home-box';
import { useHomeDevice, useHomeHistory, useHomeOverview } from '@whombat/client/home-box/react';
import {
  everydayDeviceHeader,
  type HistoryRange,
  homeAccessSpoken,
  homeDiscoverySpoken,
  isAccessKind,
} from '@whombat/client/home-box-app';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { homeChartPlan, homeDeviceLines, homeFill } from '../../data/homeSection';
import { HomeAsk } from '../../homeBoxApp/HomeQuestion';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { DeviceVoicePart, homeVoiceShown } from '../../homeBoxApp/VoicePart';
import { useI18n, useMobileT } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Cable, GitCompare, SlidersHorizontal } from '../../ui/icons';
import { ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { AccessDevice, AccessPartOf } from './access/AccessDevice';
import { HomePauseCard, HomeValueControlRow, useHomeControls } from './controls';
import { DeviceGuide } from './DeviceGuide';
import { HistoryRangeSwitch, RangeHistoryChart, useHomeEnergyScope } from './EnergyPeriod';
import { EverydayNowPart, EverydayRepairPart } from './Everyday';
import { HomeBrandMark } from './HomeBrandMark';
import { HomeButtonCard } from './HomeButtonCard';
import { HomeDayChart, HomeLegend, homeDayOf } from './HomeChart';
import { HealthLine } from './HomeHealth';
import { DeviceManageCard } from './HomeManageModals';
import {
  HOME_SIDE,
  HOME_VALUE_GROUP_ICONS,
  HomeCard,
  HomeCardHead,
  HomeDot,
  HomeNotPaired,
  HomeReading,
  HomeRow,
  HomeSubLine,
  HomeTiles,
  HomeTitle,
  HomeUnreachableLine,
  useHomeOptions,
} from './parts';

type Props = NativeStackScreenProps<RootStackParamList, 'HomeDevice'>;

export function HomeDeviceScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale);
  const { t } = useMobileT();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const o = useHomeOptions();
  const here = useHomeHere();
  const inBox = useHomeBoxScope();
  useHomeLive(here);
  const box = here.box;
  const device = useHomeDevice(here.api, route.params.device, box !== null);
  const overview = useHomeOverview(here.api, box !== null && inBox !== null);
  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name })),
  );
  const { ctx, controls, card } = useHomeControls(here, o);
  const view = box && device.data ? homeDevicePageView(device.data, o, ctx) : null;
  // A gate, garage door or lock has a page of its own: its bare values stay out of the way.
  const door = isAccessKind(device.data?.device.kind) && homeAccessSpoken(inBox?.version);
  const history = useHomeHistory(
    here.api,
    view?.chart.length ? { values: view.chart.slice(0, 4).map((c) => c.id), day: homeDay(o) } : null,
    box !== null,
  );
  // From 2.8 a value's chart also reaches back a week, a month or a year.
  const ranged = useHomeEnergyScope();
  const [range, setRange] = useState<HistoryRange>('day');
  const canDiscover =
    inBox?.powers.setUp === true && inBox.state.phase === 'open' && homeDiscoverySpoken(inBox.state.api);
  const lines =
    view && history.data
      ? homeDeviceLines(history.data.series, view.chart, {
          home: w.device.chartHome,
          homeAssistant: w.device.chartHa,
        })
      : null;
  const chartTitle = view
    ? homeFill(w.device.todayChart, {
        name: homeList(
          view.chart.map((c) => c.name),
          o.locale,
        ),
      })
    : '';
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'));

  return (
    <Screen>
      <BackBar label={route.params.back ?? w.section.backToHome} onPress={goBack} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
        refreshControl={
          box ? (
            <ThemedRefreshControl
              refreshing={device.isRefetching}
              onRefresh={() => {
                void device.refetch();
                void history.refetch();
              }}
            />
          ) : undefined
        }
      >
        {!box ? (
          here.status.isLoading ? (
            <HomeReading failed={false} onRetry={() => void here.status.refetch()} />
          ) : here.status.isError ? (
            <HomeReading failed onRetry={() => void here.status.refetch()} />
          ) : (
            <HomeNotPaired />
          )
        ) : !view ? (
          <HomeReading failed={device.isError} onRetry={() => void device.refetch()} />
        ) : (
          <>
            <View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <HomeBrandMark
                  brand={view.brand}
                  maker={device.data?.device.maker ?? null}
                  kind={device.data?.device.kind ?? null}
                  called={`${device.data?.device.where ?? ''} ${view.name}`}
                  size={20}
                  tile
                />
                <View style={{ flex: 1 }}>
                  <HomeTitle title={view.name} small />
                </View>
              </View>
              <HomeSubLine
                parts={[{ text: view.place }, { text: view.maker, mono: true }]}
                header={everydayDeviceHeader(
                  homeHeaderView(box, null, o, inBox?.state.phase === 'connecting'),
                  device.data?.health ?? device.data?.device.health,
                  o,
                )}
              />
            </View>
            <HomeAsk start={{ kind: 'device', device: route.params.device }} />
            <HomePauseCard
              card={card}
              {...(inBox && {
                onSettings: () =>
                  navigation.push('HomeBoxSettings', {
                    section: 'control',
                    box: inBox.box,
                    back: inBox.name,
                  }),
              })}
            />
            <HomeUnreachableLine box={box} o={o} />
            {inBox && !door && !device.data?.device.partOf ? (
              <DeviceGuide here={inBox} device={route.params.device} locale={o.locale} />
            ) : null}
            <HealthLine health={device.data?.health ?? device.data?.device.health} o={o} />
            {device.data ? (
              <EverydayRepairPart
                page={device.data}
                o={o}
                checking={device.isFetching}
                onCheckAgain={() => void device.refetch()}
                onAgain={
                  canDiscover && inBox
                    ? () =>
                        navigation.push('HomeBoxSettings', {
                          box: inBox.box,
                          section: 'connectors',
                          back: w.tabs.devices,
                        })
                    : null
                }
                onHelp={() =>
                  inBox &&
                  navigation.push('HomeBoxSettings', { box: inBox.box, back: view.name, section: 'help' })
                }
              />
            ) : null}
            {door ? <AccessDevice device={route.params.device} onGone={goBack} /> : null}
            {device.data ? (
              <AccessPartOf
                device={device.data.device}
                onOpen={(of) =>
                  navigation.push('HomeDevice', {
                    device: of,
                    back: view.name,
                    ...(inBox && { homeBox: inBox.box }),
                  })
                }
              />
            ) : null}
            {view.tiles.length && !door ? <HomeTiles tiles={view.tiles} /> : null}
            <HomeButtonCard device={route.params.device} back={view.name} navigation={navigation} o={o} />
            {view.setItHere ? (
              <HomeCard>
                <HomeCardHead
                  icon={SlidersHorizontal}
                  title={view.setItHere.title}
                  sub={view.setItHere.sub}
                />
                {view.setItHere.rows.map((row, i) => (
                  <HomeValueControlRow key={row.id} first={i === 0} row={row} controls={controls} />
                ))}
              </HomeCard>
            ) : null}
            {view.columns.flat().map((group) => (
              <HomeCard key={group.group}>
                <HomeCardHead
                  icon={HOME_VALUE_GROUP_ICONS[group.group]}
                  title={group.title}
                  sub={group.count}
                />
                {group.rows.map((row, i) => (
                  <HomeRow
                    key={row.id}
                    first={i === 0}
                    plainName
                    name={row.name}
                    note={row.differs}
                    noteWarn
                    value={row.value}
                    warn={!!row.differs}
                  />
                ))}
              </HomeCard>
            ))}
            {device.data && !door ? (
              <EverydayNowPart
                page={device.data}
                history={history.data}
                savedAt={device.dataUpdatedAt > 1 ? device.dataUpdatedAt : null}
                o={o}
              />
            ) : null}
            {view.chart.length ? (
              <HomeCard>
                <View style={{ padding: 16, gap: 10 }}>
                  <View style={{ gap: 2 }}>
                    <Text size={16.5} weight={700} accessibilityRole="header">
                      {chartTitle}
                    </Text>
                    {lines?.beside ? (
                      <Text size={13} lh={1.45} color={theme.colors.mut}>
                        {w.device.chartNote}
                      </Text>
                    ) : null}
                  </View>
                  {ranged ? <HistoryRangeSwitch value={range} onChange={setRange} o={o} /> : null}
                  {ranged && range !== 'day' && view ? (
                    <RangeHistoryChart
                      app={ranged.app}
                      values={view.chart.slice(0, 4)}
                      range={range}
                      nowWord={w.device.now}
                      bothWord={t('home.chartBoth')}
                      o={o}
                    />
                  ) : null}
                  {range !== 'day' ? null : lines ? (
                    <HomeLegend
                      items={
                        lines.beside
                          ? [
                              { key: 'home', label: w.device.chartHome, swatch: 'chart1' },
                              { key: 'ha', label: w.device.chartHa, swatch: 'mut', dash: true },
                            ]
                          : lines.lines.map((l) => ({ key: l.key, label: l.name, swatch: l.swatch }))
                      }
                    />
                  ) : null}
                  {range !== 'day' ? null : lines && history.data ? (
                    <HomeDayChart
                      plan={homeChartPlan(lines.lines, lines.unit, o.locale)}
                      {...homeDayOf(history.data)}
                      nowWord={w.device.now}
                      bothWord={t('home.chartBoth')}
                      label={chartTitle}
                    />
                  ) : (
                    <View style={{ height: 200 }} />
                  )}
                </View>
              </HomeCard>
            ) : null}
            <SourceCard view={view} />
            {inBox && device.data ? (
              <DeviceManageCard
                here={inBox}
                deviceId={device.data.device.id}
                initialName={device.data.device.name}
                initialKind={device.data.device.kind}
                initialRoom={device.data.device.room}
                rooms={rooms}
                onDeleted={goBack}
              />
            ) : null}
            {/* No assistant ever opens, closes or locks one. */}
            {homeVoiceShown(inBox) && device.data && !door && !device.data.device.partOf ? (
              <DeviceVoicePart here={inBox} device={device.data.device} />
            ) : null}
            {view.comparison ? <ComparisonCard comparison={view.comparison} /> : null}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/** Where Home reads it: the KNX group addresses as a table, or the Modbus or Shelly address and how often. */
function SourceCard({ view }: { view: HomeDevicePageView }) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale).device;
  const theme = useTheme();
  const source = view.source;
  return (
    <HomeCard>
      <HomeCardHead icon={Cable} title={w.whereTitle} sub={source.subtitle} />
      {source.groups.length ? (
        <>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingVertical: 8 }}
          >
            <Text
              size={12}
              weight={500}
              mono
              uppercase
              tracking={0.06}
              color={theme.colors.mut}
              style={{ flex: 1.2 }}
            >
              {w.colValue}
            </Text>
            <Text
              size={12}
              weight={500}
              mono
              uppercase
              tracking={0.06}
              color={theme.colors.mut}
              style={{ flex: 1.2 }}
            >
              {w.colGroupAddress}
            </Text>
            <Text
              size={12}
              weight={500}
              mono
              uppercase
              tracking={0.06}
              color={theme.colors.mut}
              style={{ flex: 1, textAlign: 'right' }}
            >
              {w.colNow}
            </Text>
          </View>
          {source.groups.map((g) => (
            <View
              key={`${g.address}-${g.value}`}
              accessible
              accessibilityLabel={[
                g.value,
                `${w.colGroupAddress} ${g.address}`,
                g.sends ? source.sendsWord : null,
                g.now,
              ]
                .filter(Boolean)
                .join(', ')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minHeight: 44,
                paddingHorizontal: 20,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={14} style={{ flex: 1.2 }}>
                {g.value}
              </Text>
              <Text size={13} mono color={theme.colors.mut} style={{ flex: 1.2 }}>
                {g.address}
                {g.sends ? (
                  <Text size={12} weight={500} mono color={theme.colors.ink2}>
                    {` ${source.sendsWord}`}
                  </Text>
                ) : null}
              </Text>
              <Text size={13} mono style={{ flex: 1, textAlign: 'right' }}>
                {g.now}
              </Text>
            </View>
          ))}
        </>
      ) : null}
      <View
        style={{
          paddingHorizontal: 20,
          paddingVertical: 12,
          borderTopWidth: source.groups.length ? 1 : 0,
          borderTopColor: theme.colors.line,
        }}
      >
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {source.note}
        </Text>
      </View>
    </HomeCard>
  );
}

/** “Its climate.kitchen, read only”, the entities in mono as the design writes them. */
function ComparedSub({ entities }: { entities: string }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const [before = '', after = ''] = homeBoxWords(rawLocale).device.comparedSubtitle.split('{entities}');
  return (
    <>
      {before}
      <Text size={13} mono color={theme.colors.mut}>
        {entities}
      </Text>
      {after}
    </>
  );
}

/** Compared with Home Assistant: whether its values match now (the green dot, or amber), and this week's count. */
function ComparisonCard({ comparison }: { comparison: NonNullable<HomeDevicePageView['comparison']> }) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale).device;
  const theme = useTheme();
  return (
    <HomeCard>
      <HomeCardHead
        icon={GitCompare}
        title={w.comparedTitle}
        sub={<ComparedSub entities={comparison.entities} />}
      />
      <View
        accessible
        accessibilityLabel={comparison.now.text}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 16 }}
      >
        <Text size={14.5} weight={600} style={{ flex: 1 }}>
          {comparison.now.text}
        </Text>
        <HomeDot tone={comparison.now.ok ? 'ok' : 'warn'} />
      </View>
      <View
        accessible
        accessibilityLabel={`${comparison.week.text}, ${comparison.week.since}`}
        style={{
          gap: 2,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        <Text size={14.5} weight={600}>
          {comparison.week.text}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {comparison.week.since}
        </Text>
      </View>
    </HomeCard>
  );
}
