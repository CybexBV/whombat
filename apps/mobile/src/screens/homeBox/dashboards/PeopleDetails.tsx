/** One person's sheet: where they are now, the way home when they're on it, one map, and what their phone shares. */
import { formatHomePercent, type HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashPeopleRow,
  fillWords,
  firstName,
  homeAlarmClock,
  PEOPLE_BATTERY_LOW,
  type PeopleCardWords,
  peopleElsewhere,
  peopleLeft,
  peopleMapPins,
  peopleStatus,
  peopleTripProgress,
} from '@whombat/client/home-box-app';
import type { useDashPeople } from '@whombat/client/home-box-app/react';
import BatteryCharging from 'lucide-react-native/icons/battery-charging';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import {
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  Camera,
  Clock3,
  type LucideIcon,
  MapPin,
  Settings2,
  Smartphone,
} from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Way } from './PeopleCard';
import { type Fix, LivePoint, liveStatus } from './PeopleLive';
import { PeopleMap } from './PeopleMap';
import { type MobileWords, placeIcons, SquareFace, statusIcons } from './PeoplePortrait';
import type { DashCtx } from './sections';

export function PersonDetails({
  row,
  data,
  fix,
  box,
  o,
  m,
  w,
  words,
  portrait,
  settings,
  close,
}: {
  row: DashPeopleRow;
  data: ReturnType<typeof useDashPeople>;
  fix: Fix | undefined;
  /** Only a real phone loads maps. */
  box: string | undefined;
  o: HomeViewOptions;
  m: MobileWords;
  w: DashCtx['w']['people'];
  words: PeopleCardWords;
  portrait: (() => void) | undefined;
  settings: (() => void) | undefined;
  close: () => void;
}) {
  const { colors } = useTheme();
  const status = peopleStatus(row, o);
  const progress = peopleTripProgress(row, data.now);
  const Glyph = statusIcons[status.icon];
  const pin = fix && peopleMapPins(data, w.you).find((p) => p.person === row.person);
  // Everybody knows where home is.
  const area = row.place && row.place.id !== 'home' && status.kind === 'place' ? row.place : null;
  const audience = row.you && fix ? liveStatus(data, w).audience : null;
  const left = peopleLeft(row, o);
  const about = row.expected && fillWords(words.detail.about, { time: homeAlarmClock(row.expected, o) });
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <SquareFace person={row} size={76} radius={14} dim={status.kind === 'unknown'} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text accessibilityRole="header" size={21} lh={1.15} tracking={-0.028} weight={600}>
            {row.name}
            {row.you ? ` · ${w.you}` : ''}
          </Text>
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
            {status.kind === 'arriving' ? null : (
              <Glyph size={17} color={status.kind === 'home' ? colors.okText : colors.ink2} />
            )}
            <Text size={15.5} weight={500} color={colors.ink2} style={{ flex: 1 }}>
              {status.line}
            </Text>
          </View>
        </View>
      </View>
      {progress === null ? null : (
        <View accessible accessibilityLabel={[words.detail.way, left, about].filter(Boolean).join(', ')}>
          <Way row={row} progress={progress} on="sf" />
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              columnGap: 12,
              marginTop: 4,
            }}
          >
            <Text size={13.5} color={colors.mut}>
              {left ?? ''}
            </Text>
            <Text size={13.5} color={colors.mut}>
              {about}
            </Text>
          </View>
        </View>
      )}
      {pin && box && data.person ? (
        <PeopleMap
          box={box}
          viewer={data.person}
          pin={pin}
          photo={row.photo}
          w={w}
          centre={m.centre}
          caption={<LivePoint fix={pin} w={w} />}
        />
      ) : area && box && data.person ? (
        <PeopleMap
          box={box}
          viewer={data.person}
          w={w}
          centre={m.centre}
          radius={area.radiusM}
          pin={{
            person: 'area',
            name: area.name,
            label: `${m.area} · ${area.radiusM} m`,
            point: { latitude: area.latitude, longitude: area.longitude, accuracyM: area.radiusM },
            at: '',
            ageMinutes: 0,
          }}
        />
      ) : null}
      {status.kind === 'left' ? (
        <Note
          icon={Clock3}
          text={
            row.you ? words.detail.waitingYou : fillWords(words.detail.waiting, { name: firstName(row.name) })
          }
        />
      ) : !fix && peopleElsewhere(row, data.places) ? (
        <Note icon={MapPin} text={words.detail.noPlace} />
      ) : null}
      <Phone row={row} o={o} m={m} w={w} />
      <Visits row={row} data={data} o={o} m={m} w={w} />
      {audience ? (
        <Text size={14} color={colors.ink2}>
          {w.liveLabel} · {audience}
        </Text>
      ) : null}
      {portrait ? (
        <Button
          label={row.photo ? m.changePhoto : m.addPhoto}
          icon={Camera}
          variant="secondary"
          onPress={portrait}
        />
      ) : null}
      {settings ? (
        <Button label={words.settings.title} icon={Settings2} variant="secondary" wrap onPress={settings} />
      ) : null}
      <Button label={w.close} variant="secondary" onPress={close} disabled={data.pending} />
    </>
  );
}

function Note({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
      <Icon size={18} color={colors.brand} />
      <Text style={{ flex: 1 }}>{text}</Text>
    </View>
  );
}

function Phone({
  row,
  o,
  m,
  w,
}: {
  row: DashPeopleRow;
  o: HomeViewOptions;
  m: MobileWords;
  w: DashCtx['w']['people'];
}) {
  const { colors } = useTheme();
  const { battery, charging } = row;
  if (!row.device && battery === null && !charging) return null;
  const low = battery !== null && battery < PEOPLE_BATTERY_LOW && !charging;
  const Battery = charging
    ? BatteryCharging
    : low
      ? BatteryLow
      : battery !== null && battery < 75
        ? BatteryMedium
        : BatteryFull;
  const spoken = [battery !== null && fillWords(w.battery, { n: String(battery) }), charging && w.charging]
    .filter(Boolean)
    .join(' · ');
  const color = low ? colors.bad : colors.mut;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        minHeight: 50,
        borderTopWidth: 1,
        borderTopColor: colors.line,
      }}
    >
      <Smartphone size={18} color={colors.brand} />
      <Text style={{ flex: 1 }}>{row.device ?? m.phone}</Text>
      {spoken ? (
        <View
          accessible
          accessibilityLabel={spoken}
          style={{ flexDirection: 'row', gap: 5, alignItems: 'center' }}
        >
          <Battery size={18} color={color} />
          <Text size={14} weight={low ? 500 : 400} color={color}>
            {battery !== null ? formatHomePercent(battery, o.locale) : w.charging}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function Visits({
  row,
  data,
  o,
  m,
  w,
}: {
  row: DashPeopleRow;
  data: ReturnType<typeof useDashPeople>;
  o: HomeViewOptions;
  m: MobileWords;
  w: DashCtx['w']['people'];
}) {
  const { colors } = useTheme();
  const { places } = data;
  if (!row.you || !data.sharing || !places?.settings.sharing || !places.settings.history) return null;
  const { visits } = places;
  if (!visits.length) return null;
  const clock = (iso: string) => homeAlarmClock(iso, o);
  const formatter = new Intl.DateTimeFormat(o.locale ?? undefined, {
    day: 'numeric',
    month: 'short',
    timeZone: o.timeZone,
  });
  const date = (iso: string) => formatter.format(new Date(iso));
  return (
    <View style={{ gap: 9 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text weight={600}>{m.visits}</Text>
        <Text size={13} color={colors.mut}>
          {w.livePrivate}
        </Text>
      </View>
      {[...visits]
        .sort((a, b) => b.since.localeCompare(a.since))
        .map((visit, index, items) => {
          const place = places.places.find((p) => p.id === visit.place);
          const name = visit.place === 'away' ? w.away : visit.place === 'home' ? w.home : place?.name;
          const Icon = place ? placeIcons[place.icon] : MapPin;
          const previous = items[index - 1];
          const day = date(visit.since);
          return name ? (
            <View key={visit.since + visit.place} style={{ gap: 6 }}>
              {!previous || date(previous.since) !== day ? (
                <Text size={13} weight={600} color={colors.mut}>
                  {day === date(places.now) ? m.today : day}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
                <View style={{ padding: 8, backgroundColor: colors.sf2, borderRadius: 11 }}>
                  <Icon size={16} color={colors.ink2} />
                </View>
                <Text size={14} style={{ flex: 1 }}>
                  {name}
                </Text>
                <Text size={13} color={colors.ink2}>
                  {clock(visit.since)} – {visit.until ? clock(visit.until) : m.now}
                </Text>
              </View>
            </View>
          ) : null;
        })}
    </View>
  );
}
