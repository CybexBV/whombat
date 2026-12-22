/** The People card: who's home as small portraits, everybody else as rows. Words and order come from the shared card. */
import { formatHomePercent, type HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashPeopleRow,
  fillWords,
  firstName,
  PEOPLE_BATTERY_LOW,
  type PeopleCardStatus,
  type PeopleCardWords,
  peopleCardName,
  peopleStatus,
  peopleTripProgress,
} from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { BatteryLow, House, Settings2 } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { SquareFace, statusIcons } from './PeoplePortrait';

/** From this text size on, everything gets a line of its own. */
const LARGE_TEXT = 1.3;
const HOME_FACE = 44;

export function PeopleHead({
  small,
  title,
  sub,
  settings,
}: {
  /** The name the dashboard gives the card. */
  small: string | null;
  title: string;
  sub: string | null;
  settings: { label: string; open: () => void } | null;
}) {
  const { colors } = useTheme();
  const name = peopleCardName(small);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        paddingTop: 8,
        paddingLeft: 14,
        paddingRight: 10,
        paddingBottom: 4,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }}>
        {name ? (
          <Text size={13} lh={1.3} weight={500} color={colors.mut} style={{ marginBottom: 1 }}>
            {name}
          </Text>
        ) : null}
        <Text accessibilityRole="header" size={20} weight={700} lh={1.15} tracking={-0.03}>
          {title}
        </Text>
        {sub ? (
          <Text size={14} lh={1.3} color={colors.mut} style={{ marginTop: 1 }}>
            {sub}
          </Text>
        ) : null}
      </View>
      {settings ? (
        <Touchable
          accessibilityLabel={settings.label}
          feedback="wash"
          ringRadius={11}
          onPress={settings.open}
          style={{
            width: 44,
            height: 44,
            borderRadius: 11,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.sf2,
          }}
        >
          <Settings2 size={18} color={colors.ink2} />
        </Touchable>
      ) : null}
    </View>
  );
}

interface ListProps {
  o: HomeViewOptions;
  words: PeopleCardWords;
  /** The Home box's time, for the way home. */
  now: number;
  batteryWord: string;
  open: (person: string) => void;
}

export function PeopleList({
  home,
  out,
  ...rest
}: ListProps & { home: DashPeopleRow[]; out: DashPeopleRow[] }) {
  return (
    <View style={{ gap: 6, paddingHorizontal: 10, paddingBottom: 10 }}>
      {home.length ? (
        <View
          style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 8, paddingHorizontal: 4 }}
        >
          {home.map((row) => (
            <AtHome key={row.person} row={row} {...rest} />
          ))}
        </View>
      ) : null}
      {out.map((row) => {
        const status = peopleStatus(row, rest.o);
        const low = lowBattery(row);
        return (
          <Touchable
            key={row.person}
            accessibilityLabel={spoken(row, status)}
            accessibilityHint={low === null ? undefined : fillWords(rest.batteryWord, { n: String(low) })}
            ringRadius={14}
            onPress={() => rest.open(row.person)}
          >
            <PersonRow row={row} status={status} {...rest} />
          </Touchable>
        );
      })}
    </View>
  );
}

function spoken(row: DashPeopleRow, status: PeopleCardStatus) {
  return `${row.name}, ${status.line}`;
}

function lowBattery(row: DashPeopleRow) {
  return row.battery !== null && row.battery < PEOPLE_BATTERY_LOW && !row.charging ? row.battery : null;
}

/** Someone at home. Since when is in the label and in their details. */
function AtHome({ row, o, words, open }: ListProps & { row: DashPeopleRow }) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  return (
    <Touchable
      accessibilityLabel={spoken(row, peopleStatus(row, o))}
      onPress={() => open(row.person)}
      ringRadius={10}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minHeight: HOME_FACE,
        minWidth: HOME_FACE,
        maxWidth: '100%',
      }}
    >
      <View>
        <SquareFace person={row} size={HOME_FACE} radius={10} />
        {/* The house says they're home without leaning on the title or a colour. */}
        <View
          style={{
            position: 'absolute',
            right: -4,
            bottom: -4,
            width: 19,
            height: 19,
            borderRadius: 10,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.sf,
          }}
        >
          <House size={12} color={colors.okText} />
        </View>
      </View>
      <Text
        size={15}
        weight={600}
        lh={1.2}
        tracking={-0.015}
        numberOfLines={fontScale > LARGE_TEXT ? 2 : 1}
        style={{ flexShrink: 1 }}
      >
        {firstName(row.name)}
        {row.you ? (
          <Text size={13} weight={500} color={colors.mut}>
            {` · ${words.you}`}
          </Text>
        ) : null}
      </Text>
    </Touchable>
  );
}

/** Someone who is out. The settings show your own the same way, with more room. */
export function PersonRow({
  row,
  status,
  words,
  o,
  now,
  asOthers = false,
}: {
  row: DashPeopleRow;
  status: PeopleCardStatus;
  words: PeopleCardWords;
  o: HomeViewOptions;
  now: number;
  asOthers?: boolean;
}) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const large = fontScale > LARGE_TEXT;
  const low = lowBattery(row);
  const arriving = status.kind === 'arriving';
  const Glyph = statusIcons[status.icon];
  const progress = peopleTripProgress(row, now);
  const when = status.when ? (
    arriving && !large ? (
      <View style={{ alignItems: 'flex-end' }}>
        <Text size={13} lh={1.2} color={colors.mut}>
          {status.when.before}
        </Text>
        <Text
          size={asOthers ? 19 : 18}
          lh={1.15}
          weight={700}
          tracking={-0.03}
          style={{ fontVariant: ['tabular-nums'] }}
        >
          {status.when.time}
        </Text>
      </View>
    ) : (
      <Text size={14} color={arriving ? colors.ink : colors.mut} weight={arriving ? 600 : 400}>
        {status.when.before} {status.when.time}
      </Text>
    )
  ) : null;
  return (
    <RowBox outlined={arriving} compact={!asOthers}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: asOthers ? 12 : 10 }}>
        <SquareFace person={row} size={asOthers ? 52 : 40} radius={10} dim={status.kind === 'unknown'} />
        <View style={{ flex: 1, minWidth: 0, gap: asOthers ? 3 : 1 }}>
          <Text
            size={asOthers ? 17 : 16}
            weight={600}
            lh={1.2}
            tracking={-0.02}
            numberOfLines={large ? 2 : 1}
          >
            {firstName(row.name)}
            {row.you && !asOthers ? (
              <Text size={13} weight={500} color={colors.mut}>
                {` · ${words.you}`}
              </Text>
            ) : null}
          </Text>
          <View
            style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 3 }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
              {arriving ? null : <Glyph size={15} color={colors.mut} />}
              <Text
                size={14}
                lh={1.3}
                weight={arriving ? 500 : 400}
                color={arriving ? colors.ink2 : colors.mut}
                numberOfLines={2}
                style={{ flexShrink: 1 }}
              >
                {status.text}
              </Text>
            </View>
            {low === null ? null : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <BatteryLow size={16} color={colors.bad} />
                <Text size={13} weight={500} color={colors.bad}>
                  {formatHomePercent(low, o.locale)}
                </Text>
              </View>
            )}
          </View>
          {large ? when : null}
        </View>
        {large ? null : when}
      </View>
      {progress === null ? null : (
        <View style={{ marginTop: asOthers ? 9 : 0, marginHorizontal: asOthers ? 4 : 2 }}>
          <Way row={row} progress={progress} on="sf2" />
        </View>
      )}
    </RowBox>
  );
}

export function RowBox({
  outlined = false,
  compact = false,
  children,
}: {
  outlined?: boolean;
  /** The card's own rows; the sheets have more room. */
  compact?: boolean;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        minHeight: compact ? 56 : 72,
        justifyContent: 'center',
        borderRadius: 14,
        borderWidth: 1,
        borderColor: outlined ? tint(colors.brand, 0.55) : 'transparent',
        backgroundColor: colors.sf2,
        paddingVertical: compact ? 7 : 8,
        paddingLeft: compact ? 7 : 8,
        paddingRight: 12,
      }}
    >
      {children}
    </View>
  );
}

/** The way home: from the place they left to the house. The dot says how far in time, never where they are. */
export function Way({ row, progress, on }: { row: DashPeopleRow; progress: number; on: 'sf' | 'sf2' }) {
  const { colors } = useTheme();
  const From = statusIcons[row.left?.icon ?? 'away'];
  const at = `${Math.round(progress * 100)}%`;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}
    >
      <From size={15} color={colors.mut} />
      <View style={{ flex: 1, height: 16 }}>
        <Svg width="100%" height="16">
          <Line x1="0" y1="8" x2="100%" y2="8" stroke={colors.line2} strokeWidth={3} strokeDasharray="5 5" />
          <Line x1="0" y1="8" x2={at} y2="8" stroke={colors.brand} strokeWidth={3} strokeLinecap="round" />
          <Circle cx={at} cy="8" r={8} fill={colors.brand} />
          <Circle cx={at} cy="8" r={6.5} fill={colors[on]} />
          <Circle cx={at} cy="8" r={3.5} fill={colors.brand} />
        </Svg>
      </View>
      <House size={15} color={colors.okText} />
    </View>
  );
}
