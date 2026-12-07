/**
 * Home → Compare on the phone (Whombat Home's design reference, compare at phone width): which day of the week's
 * check it is with its seven days (a tick for a clean day, what is left to explain today, the days to come dashed), how
 * many values match now, today's differences with Home's and Home Assistant's readings (an owner says “Home is right”;
 * Open goes to the device), what counts as the same, and the quiet line that Home only reads Home Assistant. A day gone
 * by opens its own report in place of today's (Back to today returns). From Home API 1.1: the shadow week, and for an
 * owner the check before it starts and Set up Compare; a Home box without them shows neither.
 */
import {
  type HomeBoxApi,
  type HomeCompareDayView,
  type HomeDifferenceView,
  type HomeTarget,
  type HomeViewOptions,
  homeBoxWords,
  homeCompareDayLabel,
  homeCompareDayOpens,
  homeCompareReportView,
  homeCompareView,
  homeSetupWords,
} from '@whombat/client/home-box';
import { useHomeCompare, useHomeCompareMarkRight } from '@whombat/client/home-box/react';
import { useState } from 'react';
import { View } from 'react-native';
import { useMobileT } from '../../i18n';
import { useHomeMaySetUp } from '../../managed/useHomeBox';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Check, Eye, SlidersHorizontal, X } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HomeCard, HomeDot, HomeLinkRow, HomeQuietLine, HomeReading, HomeSmallButton } from './parts';
import { ShadowCheckCard, ShadowWeekCard } from './ShadowWeek';

export function CompareTab({
  api,
  open,
  onSetUp,
  o,
}: {
  api: HomeBoxApi | null;
  open: (to: HomeTarget) => void;
  /** Set up Compare, for an owner. */
  onSetUp: () => void;
  o: HomeViewOptions;
}) {
  const w = homeBoxWords(o.locale);
  const setup = homeSetupWords(o.locale).compare;
  const theme = useTheme();
  const owner = useHomeMaySetUp();
  const compare = useHomeCompare(api);
  const markRight = useHomeCompareMarkRight(api);
  // An earlier day of the week, opened for its report; null is today.
  const [day, setDay] = useState<string | null>(null);
  const earlier = useHomeCompare(api, { day: day ?? undefined }, day !== null);
  const data = compare.data;
  if (!data) return <HomeReading failed={compare.isError} onRetry={() => void compare.refetch()} />;
  const view = homeCompareView(data, o);
  const pick = (picked: HomeCompareDayView) => setDay(picked.state === 'today' ? null : picked.day);

  return (
    <>
      <HomeCard>
        <View style={{ padding: 16, gap: 12 }}>
          <View style={{ gap: 4 }}>
            <Text size={16.5} weight={700} accessibilityRole="header">
              {view.title}
            </Text>
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {view.note}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 5 }}>
            {view.days.map((d, i) => (
              <DayCell
                key={d.day}
                day={d}
                toExplain={data.week[i]?.toExplain ?? 0}
                selected={day === null ? d.state === 'today' : d.day === day}
                onPress={homeCompareDayOpens(d) ? () => pick(d) : undefined}
                o={o}
              />
            ))}
          </View>
        </View>
      </HomeCard>
      {day !== null ? (
        <DayReport compare={earlier} day={day} open={open} onBack={() => setDay(null)} o={o} />
      ) : (
        <>
          <View
            accessible
            accessibilityLabel={[`${view.match} ${view.matchOf}`, view.differ].filter(Boolean).join(', ')}
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'baseline',
              columnGap: 10,
              rowGap: 4,
              marginTop: 6,
            }}
          >
            <Text size={34} weight={500} mono tracking={-0.03}>
              {view.match}
            </Text>
            <Text size={15} color={theme.colors.ink2}>
              {view.matchOf}
            </Text>
            {view.differ ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <HomeDot tone="warn" />
                <Text size={13.5} weight={600} color={theme.colors.warnText}>
                  {view.differ}
                </Text>
              </View>
            ) : null}
          </View>
          <Text size={15} color={theme.colors.ink2} style={{ marginTop: -4 }}>
            {view.toExplain ?? w.compare.allClean}
          </Text>
          {view.differences.length ? (
            <HomeCard>
              {view.differences.map((d, i) => (
                <DifferenceBlock
                  key={d.id}
                  first={i === 0}
                  difference={d}
                  owner={owner}
                  busy={markRight.isPending && markRight.variables === d.id}
                  onRight={() => markRight.mutate(d.id)}
                  onOpen={() => open({ kind: 'device', device: d.device })}
                  o={o}
                />
              ))}
            </HomeCard>
          ) : null}
        </>
      )}
      <ShadowWeekCard api={api} o={o} />
      {owner ? <ShadowCheckCard api={api} o={o} /> : null}
      {owner ? <HomeLinkRow icon={SlidersHorizontal} title={setup.setUp} onPress={onSetUp} /> : null}
      <HomeCard>
        <View style={{ padding: 16, gap: 10 }}>
          <Text size={16.5} weight={700} accessibilityRole="header">
            {w.compare.sameWhenTitle}
          </Text>
          {view.rules.map((rule) => (
            <View
              key={rule.what}
              accessible
              accessibilityLabel={`${rule.what}, ${rule.within}`}
              style={{ gap: 1 }}
            >
              <Text size={13.5} color={theme.colors.mut}>
                {rule.what}
              </Text>
              <Text size={14.5}>{rule.within}</Text>
            </View>
          ))}
        </View>
      </HomeCard>
      <HomeQuietLine icon={Eye} text={w.section.compareNote} />
    </>
  );
}

/**
 * A day of the week's check: its weekday and date, then a tick, what is left today, a cross, or nothing yet. Today and
 * the days gone open their report; the open one is outlined in ink.
 */
function DayCell({
  day,
  toExplain,
  selected,
  onPress,
  o,
}: {
  day: HomeCompareDayView;
  toExplain: number;
  selected: boolean;
  onPress?: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const cut = day.label.lastIndexOf(' ');
  const [weekday, date] = cut > 0 ? [day.label.slice(0, cut), day.label.slice(cut + 1)] : [day.label, ''];
  const today = day.state === 'today';
  const later = day.state === 'later';
  const style = {
    flex: 1,
    minWidth: 0,
    minHeight: 72,
    paddingVertical: 8,
    paddingHorizontal: 6,
    gap: 2,
    borderRadius: 10,
    borderWidth: today || selected ? 1.5 : 1,
    borderStyle: later ? ('dashed' as const) : ('solid' as const),
    borderColor:
      selected && !today
        ? theme.colors.ink
        : today
          ? theme.colors.warn
          : later
            ? theme.colors.line2
            : 'transparent',
    backgroundColor: later || today ? 'transparent' : theme.colors.sf2,
  };
  const inner = (
    <>
      <Text size={12} weight={600} numberOfLines={1}>
        {weekday}
      </Text>
      <Text size={12} weight={500} color={theme.colors.ink2} numberOfLines={1}>
        {date}
      </Text>
      {today && toExplain > 0 ? (
        <Text size={11} color={theme.colors.warnText} numberOfLines={1} style={{ marginTop: 2 }}>
          {t('home.dayLeft', { count: toExplain })}
        </Text>
      ) : day.state === 'clean' || today ? (
        <Check size={13} color={theme.colors.mut} strokeWidth={2} style={{ marginTop: 3 }} />
      ) : day.state === 'not_clean' ? (
        <X size={13} color={theme.colors.warnText} strokeWidth={2} style={{ marginTop: 3 }} />
      ) : null}
    </>
  );
  const spoken = [day.label, day.text].filter(Boolean).join(', ');
  return onPress ? (
    <Touchable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${spoken}. ${homeCompareDayLabel(day.day, o)}`}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={style}
    >
      {inner}
    </Touchable>
  ) : (
    <View accessible accessibilityLabel={spoken} style={style}>
      {inner}
    </View>
  );
}

/** An earlier day's report: its title, how many differences it had, each one as today's are, and Back to today. */
function DayReport({
  compare,
  day,
  open,
  onBack,
  o,
}: {
  compare: ReturnType<typeof useHomeCompare>;
  day: string;
  open: (to: HomeTarget) => void;
  onBack: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = homeSetupWords(o.locale).compare;
  const back = (
    <View style={{ alignSelf: 'flex-start' }}>
      <HomeSmallButton label={w.backToToday} onPress={onBack} />
    </View>
  );
  if (!compare.data)
    return (
      <>
        <HomeReading failed={compare.isError} onRetry={() => void compare.refetch()} />
        {back}
      </>
    );
  const report = homeCompareReportView(compare.data, day, o);
  return (
    <>
      <View accessibilityLiveRegion="polite" style={{ gap: 4, marginTop: 6 }}>
        <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
          {report.title}
        </Text>
        <Text size={15} color={theme.colors.ink2}>
          {report.summary}
        </Text>
      </View>
      {report.differences.length ? (
        <HomeCard>
          {report.differences.map((d, i) => (
            <DifferenceBlock
              key={d.id}
              first={i === 0}
              difference={d}
              owner={false}
              busy={false}
              onRight={() => undefined}
              onOpen={() => open({ kind: 'device', device: d.device })}
              o={o}
            />
          ))}
        </HomeCard>
      ) : null}
      {back}
    </>
  );
}

/** One of today's differences: what and where, Home's reading beside Home Assistant's, then its buttons. */
function DifferenceBlock({
  difference: d,
  first,
  owner,
  busy,
  onRight,
  onOpen,
  o,
}: {
  difference: HomeDifferenceView;
  first: boolean;
  owner: boolean;
  busy: boolean;
  onRight: () => void;
  onOpen: () => void;
  o: HomeViewOptions;
}) {
  const w = homeBoxWords(o.locale).compare;
  const theme = useTheme();
  return (
    <View
      style={{
        paddingVertical: 14,
        paddingHorizontal: 16,
        gap: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text size={15} weight={700}>
          {d.name}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {d.sub}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Reading label={w.home} value={d.home} />
        <Reading label={w.homeAssistant} value={d.homeAssistant} />
      </View>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}>
          {d.settled ? (
            <HomeSmallButton label={w.homeWasRight} disabled />
          ) : owner ? (
            <HomeSmallButton
              label={w.homeIsRight}
              accessibilityLabel={`${w.homeIsRight}, ${d.name}`}
              disabled={busy}
              onPress={onRight}
            />
          ) : null}
        </View>
        <View style={{ flex: 1 }}>
          <HomeSmallButton
            ghost
            label={w.open}
            accessibilityLabel={`${w.open}, ${d.name}`}
            onPress={onOpen}
          />
        </View>
      </View>
    </View>
  );
}

function Reading({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={`${label}, ${value}`} style={{ flex: 1, gap: 2 }}>
      <Text size={13} color={theme.colors.mut}>
        {label}
      </Text>
      <Text size={14} weight={500} mono>
        {value}
      </Text>
    </View>
  );
}
