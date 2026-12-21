/** Electricity prices on Home's clock. The current and next quarters stay separate from the day being explored. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeEnergyPriceQuarter,
  type HomeEnergyPricesView,
  homeHouseholdWords,
} from '@whombat/client/home-box-app';
import { type HomeEnergyPricesState, useHomeEnergyPrices } from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Linking, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';
import { fitTicks } from '../../data/chartTicks';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { FormField } from '../../ui/formField';
import { ExternalLink, RefreshCw } from '../../ui/icons';
import { Segmented } from '../../ui/Segmented';
import { swatchColor } from '../../ui/swatchColor';
import { Touchable } from '../../ui/Touchable';
import { EnergySettings, StepButton } from './EnergyPeriod';
import { EnergyPlot } from './EnergyPlot';
import { HomeLegend } from './HomeChart';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';

export function EnergyPricesPart({ scope, o }: { scope: HomeBoxHere; o: HomeViewOptions }) {
  const theme = useTheme();
  const prices = useHomeEnergyPrices(scope.app, {
    box: scope.box,
    connecting: scope.state.phase === 'connecting',
    connected: scope.state.phase === 'open',
    version: scope.state.phase === 'open' ? scope.state.api : scope.version,
    locale: o.locale,
  });
  const { words: w, view } = prices;
  if (!prices.supported) return null;
  const disabled = view?.status === 'disabled';
  return (
    <>
      <HomeCard>
        <HomeCardHead
          title={w.title}
          sub={w.zone}
          right={
            <Touchable
              accessibilityLabel={w.refresh}
              feedback="wash"
              ringRadius={theme.radii.button}
              accessibilityState={{ busy: prices.refreshing }}
              disabled={prices.refreshing || scope.state.phase !== 'open'}
              onPress={prices.refresh}
              style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <RefreshCw size={18} color={prices.refreshing ? theme.colors.mut : theme.colors.brand} />
            </Touchable>
          }
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 12 }}>
          {prices.error ? (
            <Text size={13.5} lh={1.45} accessibilityLiveRegion="polite" color={theme.colors.warnText}>
              {prices.error}
            </Text>
          ) : null}
          {prices.loading && !view ? <Note text={w.loading} /> : null}
          {disabled ? (
            <>
              <Text weight={600}>{w.disabled}</Text>
              <Note text={w.enableHint} />
              {prices.tab !== 'today' ? (
                <HomeSmallButton ghost label={w.follow} onPress={() => prices.setTab('today')} />
              ) : null}
            </>
          ) : view ? (
            <>
              <Quarter title={w.now} point={view.current} remaining={view.remaining} unknown={w.unknown} />
              <Quarter title={w.next} point={view.next} unknown={w.unknown} />
            </>
          ) : null}
          {prices.fixed ? (
            <View style={{ gap: 4 }}>
              <Text weight={600}>{prices.fixed.headline}</Text>
              <Note text={prices.fixed.detail} />
            </View>
          ) : null}
          {scope.state.phase === 'open' &&
          scope.powers.setUp &&
          (scope.role === 'owner' || scope.role === 'admin') ? (
            <EnergySettings app={scope.app} o={o} prices={{ scope, today: prices.today }} />
          ) : null}
        </View>
      </HomeCard>
      {!disabled && view ? (
        <>
          <DeliveryDay prices={prices} view={view} o={o} />
          <Cheapest view={view} w={w} />
        </>
      ) : null}
    </>
  );
}

function DeliveryDay({
  prices,
  view,
  o,
}: {
  prices: HomeEnergyPricesState;
  view: HomeEnergyPricesView;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = prices.words;
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 10 }}>
        <Segmented
          label={w.day}
          value={prices.tab}
          onChange={prices.setTab}
          lines={2}
          options={(['today', 'tomorrow', 'history'] as const).map((value) => ({
            value,
            label: w[value],
          }))}
        />
        {prices.tab === 'history' ? (
          <HistoryDate key={prices.day} prices={prices} done={homeHouseholdWords(o.locale).act.done} />
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <StepButton icon="left" label={w.previousDay} onPress={() => prices.step(-1)} />
          <Text accessibilityRole="header" size={16.5} weight={700} style={{ flex: 1, textAlign: 'center' }}>
            {view.date}
          </Text>
          <StepButton
            icon="right"
            label={w.nextDay}
            disabled={!prices.hasNextDay}
            onPress={() => prices.step(1)}
          />
        </View>
        <Text size={13.5} lh={1.45} color={theme.colors.ink2} accessibilityLiveRegion="polite">
          {prices.loading ? w.loading : view.statusText}
        </Text>
        {view.settlementText ? <Note text={view.settlementText} /> : null}
        {view.selected ? (
          <>
            <PriceChart view={view} select={prices.select} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <StepButton
                icon="left"
                label={w.previousQuarter}
                disabled={view.selectedIndex <= 0}
                onPress={() => prices.select(view.selectedIndex - 1)}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={13} color={theme.colors.mut} style={{ textAlign: 'center' }}>
                  {w.quarter}
                </Text>
                <Text
                  size={14}
                  weight={500}
                  mono
                  style={{ textAlign: 'center' }}
                  accessibilityLiveRegion="polite"
                >
                  {view.selected.range}
                </Text>
              </View>
              <StepButton
                icon="right"
                label={w.nextQuarter}
                disabled={view.selectedIndex >= view.quarters.length - 1}
                onPress={() => prices.select(view.selectedIndex + 1)}
              />
            </View>
            <Rates point={view.selected} />
          </>
        ) : null}
        {prices.tab !== 'today' || view.selectedIndex !== view.currentIndex ? (
          <HomeSmallButton ghost label={w.follow} onPress={() => prices.setTab('today')} />
        ) : null}
        {view.fetched ? <Note text={view.fetched} /> : null}
        {view.asOf ? <Note text={view.asOf} /> : null}
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 10 }}>
          <Note text={w.source} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
            <SourceLink title={view.source.attribution} url={view.source.url} />
            <SourceLink title={view.source.license} url={view.source.licenseUrl} />
          </View>
          <Note text={w.derived} />
        </View>
      </View>
    </HomeCard>
  );
}

function Cheapest({ view, w }: { view: HomeEnergyPricesView; w: HomeEnergyPricesState['words'] }) {
  const theme = useTheme();
  return (
    <HomeCard>
      <HomeCardHead title={w.cheapest} sub={w.windowNote} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
        {view.windows.length ? (
          view.windows.map((window) => (
            <View
              key={window.hours}
              accessible
              accessibilityLabel={`${fillWords(w.rate, { name: window.duration, value: window.price })} · ${window.range}`}
              style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 10, gap: 4 }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <Text weight={600}>{window.duration}</Text>
                <Text mono weight={500}>
                  {window.price}
                </Text>
              </View>
              <Note text={window.range} />
            </View>
          ))
        ) : (
          <Note text={w.noWindow} />
        )}
      </View>
    </HomeCard>
  );
}

function Note({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut}>
      {text}
    </Text>
  );
}

function SourceLink({ title, url }: { title: string; url: string }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={title}
      accessibilityRole="link"
      feedback="wash"
      style={{ minHeight: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6 }}
      onPress={() => void Linking.openURL(url).catch(() => {})}
    >
      <Text size={13.5} weight={600} color={theme.colors.brand} style={{ flexShrink: 1 }}>
        {title}
      </Text>
      <ExternalLink size={14} color={theme.colors.brand} />
    </Touchable>
  );
}

function HistoryDate({ prices, done }: { prices: HomeEnergyPricesState; done: string }) {
  const [day, setDay] = useState(prices.day);
  const [invalid, setInvalid] = useState(false);
  const apply = () => setInvalid(!prices.showDay(day.trim()));
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10 }}>
      <View style={{ flexGrow: 1, flexBasis: 154 }}>
        <FormField
          label={prices.words.day}
          value={day}
          mono
          keyboardType="numbers-and-punctuation"
          returnKeyType="go"
          autoCorrect={false}
          selectTextOnFocus
          onSubmitEditing={apply}
          error={invalid ? prices.words.invalidDay : null}
          onChangeText={(text) => {
            setDay(text);
            setInvalid(false);
          }}
        />
      </View>
      <HomeSmallButton label={done} onPress={apply} />
    </View>
  );
}

function Quarter({
  title,
  point,
  remaining,
  unknown,
}: {
  title: string;
  point: HomeEnergyPriceQuarter | null;
  remaining?: string | null;
  unknown: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6, borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <Text size={16.5} weight={700} accessibilityRole="header">
          {title}
        </Text>
        {remaining ? (
          <Text weight={600} size={14} color={theme.colors.brand}>
            {remaining}
          </Text>
        ) : null}
      </View>
      {point ? (
        <>
          <Text size={13} mono color={theme.colors.mut}>
            {point.range}
          </Text>
          <Rates point={point} />
        </>
      ) : (
        <Note text={unknown} />
      )}
    </View>
  );
}

function Rates({ point }: { point: HomeEnergyPriceQuarter }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={point.label} style={{ gap: 6 }}>
      {point.available
        ? point.rates.map((r) => (
            <View
              key={r.key}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 6,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 }}>
                <View style={{ width: 14, height: 2, backgroundColor: swatchColor(theme, r.swatch) }} />
                <Text size={14} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
                  {r.name}
                </Text>
              </View>
              <Text mono weight={500} size={r.key === 'import' ? 17 : 14}>
                {r.text}
              </Text>
            </View>
          ))
        : null}
      {point.notes.map((note) => (
        <Note key={note} text={note} />
      ))}
    </View>
  );
}

const HEIGHT = 186;
const MONO = textMetrics({ size: 11, family: 'mono' }).fontFamily;

function PriceChart({
  view,
  select,
}: {
  view: HomeEnergyPricesView;
  select: HomeEnergyPricesState['select'];
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const { chart, quarters, selectedIndex, currentIndex } = view;
  const left = Math.max(...chart.ticks.map((v) => chart.formatValue(v).length)) * 6.6 + 8;
  const band = (width - left - 4) / quarters.length;
  const x = (i: number) => left + i * band;
  const y = (v: number) => 10 + ((chart.max - v) / (chart.max - chart.min || 1)) * (HEIGHT - 34);
  // One flat step per delivery interval. A missing quarter breaks the stroke, even between identical rates.
  const path = (values: (number | null)[]) =>
    values
      .map((v, i) => (v === null ? '' : `${values[i - 1] == null ? `M${x(i)} ` : 'V'}${y(v)}H${x(i + 1)}`))
      .join('');
  return (
    <>
      {chart.coverage ? <Note text={chart.coverage} /> : null}
      <HomeLegend items={chart.series.map((s) => ({ ...s, label: s.name }))} />
      <EnergyPlot
        label={chart.label}
        value={view.selected?.label ?? ''}
        index={selectedIndex}
        count={quarters.length}
        onSelect={select}
        height={HEIGHT}
        width={width}
        left={left}
        onWidth={setWidth}
      >
        {band > 0 ? (
          <Svg width={width} height={HEIGHT} pointerEvents="none">
            {chart.ticks.map((v) => (
              <G key={v}>
                <Line
                  x1={left}
                  x2={width - 4}
                  y1={y(v)}
                  y2={y(v)}
                  stroke={v === 0 ? theme.colors.line2 : theme.colors.line}
                  strokeWidth={v === 0 ? 1.5 : 1}
                />
                <SvgText
                  x={left - 8}
                  y={y(v) + 4}
                  fontFamily={MONO}
                  fontSize={11}
                  textAnchor="end"
                  fill={theme.colors.mut}
                >
                  {chart.formatValue(v)}
                </SvgText>
              </G>
            ))}
            {fitTicks(chart.timeTicks, x).map((tick) => (
              <SvgText
                key={tick.index}
                x={x(tick.index)}
                y={HEIGHT - 6}
                textAnchor={tick.index === 0 ? 'start' : 'middle'}
                fontFamily={MONO}
                fontSize={11}
                fill={theme.colors.mut}
              >
                {tick.label}
              </SvgText>
            ))}
            {currentIndex >= 0 ? (
              <Line
                x1={x(currentIndex + 0.5)}
                x2={x(currentIndex + 0.5)}
                y1={8}
                y2={HEIGHT - 24}
                strokeDasharray="3 3"
                stroke={theme.colors.mut}
              />
            ) : null}
            {chart.series.map((s) => (
              <Path
                key={s.key}
                d={path(s.values)}
                fill="none"
                stroke={swatchColor(theme, s.swatch)}
                strokeWidth={1.8}
              />
            ))}
            <Line
              x1={x(selectedIndex + 0.5)}
              x2={x(selectedIndex + 0.5)}
              y1={8}
              y2={HEIGHT - 24}
              stroke={theme.colors.ink}
            />
            {chart.series.map((s) => {
              const v = s.values[selectedIndex];
              return v == null ? null : (
                <Circle
                  key={s.key}
                  cx={x(selectedIndex + 0.5)}
                  cy={y(v)}
                  r={3.5}
                  stroke={theme.colors.sf}
                  fill={swatchColor(theme, s.swatch)}
                />
              );
            })}
          </Svg>
        ) : null}
      </EnergyPlot>
    </>
  );
}
