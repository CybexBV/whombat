/** The People card: who's home as tiles, everybody else as rows. Words and order come from the shared card. */
import { HUMAN_INITIALS_COLOR } from '@whombat/avatars';
import { formatHomePercent, type HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashPeopleRow,
  fillWords,
  firstName,
  PEOPLE_BATTERY_LOW,
  type PeopleCardStatus,
  type PeopleCardWords,
  peopleStatus,
  peopleTripProgress,
} from '@whombat/client/home-box-app';
import { brandColors, homeDusk, nativeThemes } from '@whombat/tokens';
import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { BatteryLow, House, Settings2 } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { Face, SquareFace, statusIcons, usePhoto } from './PeoplePortrait';

/** From this text size on, everything gets a line of its own. */
const LARGE_TEXT = 1.3;
const TILE = { min: 130, max: 236 } as const;
const WIDE_FACE = 108;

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
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        paddingTop: 13,
        paddingLeft: 15,
        paddingRight: 11,
        paddingBottom: 11,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }}>
        {small ? (
          <Text size={13} weight={500} color={colors.mut} style={{ marginBottom: 3 }}>
            {small}
          </Text>
        ) : null}
        <Text accessibilityRole="header" size={21} weight={700} lh={1.15} tracking={-0.03}>
          {title}
        </Text>
        {sub ? (
          <Text size={15} color={colors.mut} style={{ marginTop: 4 }}>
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
  const { width, fontScale } = useWindowDimensions();
  const pairs: DashPeopleRow[][] = [];
  const columns = fontScale > LARGE_TEXT ? 1 : 2;
  for (let i = 0; i < home.length; i += columns) pairs.push(home.slice(i, i + columns));
  // The page's sides, the card's edge and the space between two tiles.
  const height = Math.min(TILE.max, Math.max(TILE.min, (width - 62) / 2));
  return (
    <View style={{ gap: 8, paddingHorizontal: 10, paddingBottom: 10 }}>
      {pairs.map((pair) =>
        pair.length === 1 ? (
          pair.map((row) => <WideTile key={row.person} row={row} {...rest} />)
        ) : (
          <View key={pair.map((row) => row.person).join()} style={{ flexDirection: 'row', gap: 8 }}>
            {pair.map((row) => (
              <Tile key={row.person} row={row} height={height} {...rest} />
            ))}
          </View>
        ),
      )}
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

type TileProps = ListProps & { row: DashPeopleRow };

function Tile({ row, o, words, open, height }: TileProps & { height: number }) {
  const status = peopleStatus(row, o);
  const photo = usePhoto(row.photo);
  const ink = photo.photo ? homeDusk.ink : HUMAN_INITIALS_COLOR;
  // The words stand on the darkened photo or on the person's own light tone, whatever the theme is.
  const mark = photo.photo ? nativeThemes.dark.colors.okText : nativeThemes.light.colors.okText;
  return (
    <Touchable
      accessibilityLabel={spoken(row, status)}
      onPress={() => open(row.person)}
      ringRadius={14}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: height,
        borderRadius: 14,
        overflow: 'hidden',
        justifyContent: 'flex-end',
        paddingVertical: 12,
        paddingHorizontal: 13,
      }}
    >
      <Face person={row} photo={photo} initial={84} raise="22%" />
      {photo.photo ? (
        <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" pointerEvents="none">
          <Defs>
            <LinearGradient id="tile" x1="0" x2="0" y1="0" y2="1">
              <Stop offset="0.45" stopColor={brandColors.night} stopOpacity={0} />
              <Stop offset="0.75" stopColor={brandColors.night} stopOpacity={0.72} />
              <Stop offset="1" stopColor={brandColors.night} stopOpacity={0.93} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#tile)" />
        </Svg>
      ) : null}
      <Text size={21} weight={600} lh={1.15} tracking={-0.025} color={ink} numberOfLines={1}>
        {firstName(row.name)}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
        <House size={15} color={mark} />
        <Text size={14} weight={500} color={ink} numberOfLines={2} style={{ flexShrink: 1 }}>
          {status.when ? fillWords(words.sinceOnly, { time: status.when.time }) : status.text}
        </Text>
      </View>
    </Touchable>
  );
}

function WideTile({ row, o, open }: TileProps) {
  const { colors } = useTheme();
  const status = peopleStatus(row, o);
  const photo = usePhoto(row.photo);
  return (
    <Touchable
      accessibilityLabel={spoken(row, status)}
      onPress={() => open(row.person)}
      ringRadius={14}
      style={{
        minHeight: WIDE_FACE,
        borderRadius: 14,
        overflow: 'hidden',
        justifyContent: 'center',
        backgroundColor: colors.sf2,
        paddingVertical: 12,
        paddingLeft: WIDE_FACE + 14,
        paddingRight: 14,
      }}
    >
      <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: WIDE_FACE }}>
        <Face person={row} photo={photo} initial={46} />
      </View>
      <Text size={21} weight={600} lh={1.15} tracking={-0.025} numberOfLines={1}>
        {firstName(row.name)}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
        <House size={15} color={colors.okText} />
        <Text size={14} weight={500} color={colors.ink2} style={{ flexShrink: 1 }}>
          {status.line}
        </Text>
      </View>
    </Touchable>
  );
}

/** Someone who is out. The settings show your own the same way, as your household sees it. */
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
        <Text size={13} color={colors.mut}>
          {status.when.before}
        </Text>
        <Text size={19} weight={700} tracking={-0.03} style={{ fontVariant: ['tabular-nums'] }}>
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
    <RowBox outlined={arriving}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <SquareFace person={row} size={52} radius={10} dim={status.kind === 'unknown'} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text size={17} weight={600} lh={1.2} tracking={-0.02} numberOfLines={large ? 2 : 1}>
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
        <View style={{ marginTop: 9, marginHorizontal: 4 }}>
          <Way row={row} progress={progress} on="sf2" />
        </View>
      )}
    </RowBox>
  );
}

export function RowBox({ outlined = false, children }: { outlined?: boolean; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        minHeight: 72,
        justifyContent: 'center',
        borderRadius: 14,
        borderWidth: 1,
        borderColor: outlined ? tint(colors.brand, 0.55) : 'transparent',
        backgroundColor: colors.sf2,
        paddingVertical: 8,
        paddingLeft: 8,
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
