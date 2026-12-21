/** The dashboard keeps only the open person's id. A sheet always reads the latest row, including expiry. */
import { initialsFor, toneFor } from '@whombat/avatars';
import { formatHomePercent } from '@whombat/client/home-box';
import { type DashPeopleRow, fillWords, homeAlarmClock } from '@whombat/client/home-box-app';
import { useDashPeople } from '@whombat/client/home-box-app/react';
import BatteryCharging from 'lucide-react-native/icons/battery-charging';
import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { HumanAvatar } from '../../../avatars/HumanAvatar';
import { DEMO } from '../../../data/config';
import { useHomeAlarmPlace } from '../../../homeBoxApp/alarmHere';
import { useHomeDevice } from '../../../homeBoxApp/device';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { LiveLocationStop, useLivePhone } from '../../../homeBoxApp/LiveLocationStop';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { IS_HOME } from '../../../product';
import { useAppActive } from '../../../push/active';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormMessage } from '../../../ui/formField';
import {
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  ChevronRight,
  CircleHelp,
  Clock,
  House,
  MapPin,
  Users,
} from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { HomeCard, HomeCardHead, HomeDot } from '../parts';
import { type Fix, LivePoint, liveAge, MapAction, PeopleLiveRow, PeopleLiveSheet } from './PeopleLive';
import { PeopleMap } from './PeopleMap';
import { PeopleSheet, StopSharing } from './PeopleSheet';
import type { DashCtx } from './sections';

type PeopleData = ReturnType<typeof useDashPeople>;
type Words = DashCtx['w']['people'];
type Props = { ctx: DashCtx; title: string | null };

export function People({ ctx, title }: Props) {
  const here = useHomeBoxScope();
  const place = useHomeAlarmPlace(here);
  // Only personal phone sessions can see check-ins. Gallery samples never start a read.
  if (here && (!ctx.peopleActive || here.view.notYours))
    return (
      <HomeCard>
        <HomeCardHead icon={Users} title={title ?? ctx.w.people.label} sub={ctx.w.kinds.people.line} />
      </HomeCard>
    );
  return (
    <LivePeople key={JSON.stringify([place?.box, place?.session])} ctx={ctx} title={title} place={place} />
  );
}

function LivePeople({ ctx, title, place }: Props & { place: ReturnType<typeof useHomeAlarmPlace> }) {
  const navigation = useAppNavigation();
  const subscribe = useCallback(
    (changed: () => void) => {
      const focus = navigation.addListener?.('focus', changed);
      const blur = navigation.addListener?.('blur', changed);
      return () => {
        focus?.();
        blur?.();
      };
    },
    [navigation],
  );
  const focused = useSyncExternalStore(subscribe, () => navigation.isFocused?.() ?? true);
  const active = useAppActive();
  const resident = !!place?.person && place.connected && place.app === ctx.app && !!place.role;
  // With no scope, the hook can only read ordinary presence through the fallback app.
  const foreground = focused && active && (!place || resident);
  const device = useHomeDevice();
  const phone =
    IS_HOME && !DEMO && device?.demo === null && resident && place?.person
      ? { box: place.box, person: place.person }
      : null;
  const data = useDashPeople(place, ctx.o, foreground, ctx.app, !!phone);
  const enabled = useLivePhone(foreground ? phone : null);
  const [panel, setPanel] = useState<'share' | 'live' | { person: string } | null>(null);
  const close = useCallback(() => setPanel(null), []);
  const w = ctx.w.people;
  const theme = useTheme();
  const offline =
    (place && !resident) ||
    (data.person && place && data.person !== place.person) ||
    data.status === 'offline' ||
    data.status === 'error';
  const loading = data.status === 'loading';
  const older = data.status === 'older' || !data.locationSupported;
  const ready = foreground && !offline && !loading;
  const personal = ready && resident && data.person === place?.person;
  const privateView = personal && !older;
  const canLive = phone && personal && data.liveSupported;
  const live = canLive && !data.liveError ? data.live : null;
  const rows = ready
    ? data.rows.map((row) => ({
        ...row,
        line: row.state === 'unknown' ? w.unknown : row.line,
        location: privateView && !data.locationError && data.sharing ? row.location : null,
        battery: data.sensorError ? null : row.battery,
        charging: data.sensorError ? null : row.charging,
      }))
    : [];
  const selected = panel && typeof panel === 'object' ? rows.find((r) => r.person === panel.person) : null;
  const fixFor = (row: DashPeopleRow) =>
    row.you || data.sharing ? live?.locations.find((fix) => fix.person === row.person) : undefined;
  const mine = rows.find((r) => r.you)?.location;
  const canShare = privateView && rows.some((row) => !row.you);
  const presenceOnly = !canShare && !data.sharing;
  const share = presenceOnly ? w.sharePresence : mine ? w.change : w.share;
  const ShareIcon = presenceOnly ? House : MapPin;
  const left = mine && fillWords(w.left, { n: String(mine.remainingMinutes) });
  const retry = data.status === 'error' || (ready && (data.locationError || data.sensorError));
  const note = offline ? w.unavailable : loading ? w.loading : data.status === 'empty' ? w.empty : null;
  const home = rows.filter((r) => r.state === 'home').length;
  useLayoutEffect(() => {
    if (
      !focused ||
      (panel && typeof panel === 'object' && !selected) ||
      (panel === 'live' && active && !loading && !canLive) ||
      (panel === 'share' && active && !loading && !privateView)
    )
      close();
  }, [focused, panel, selected, active, loading, privateView, canLive, close]);
  if (!focused) return null;
  return (
    <>
      {active ? (
        <HomeCard>
          <HomeCardHead
            icon={Users}
            title={title ?? w.label}
            sub={rows.length ? fillWords(w.count, { n: String(home), all: String(rows.length) }) : null}
          />
          {phone && live?.locations.length ? <PeopleMap box={phone.box} data={data} w={w} /> : null}
          {rows.map((row) => (
            <Person
              key={row.person}
              ctx={ctx}
              row={row}
              fix={fixFor(row)}
              onPress={() => setPanel({ person: row.person })}
            />
          ))}
          {note || retry || older || (enabled && !canLive) ? (
            <View
              style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}
              accessibilityLiveRegion="polite"
            >
              {note ? (
                <Text size={14} color={theme.colors.mut} lh={1.45}>
                  {note}
                </Text>
              ) : null}
              {ready && older ? (
                <Text size={14} color={theme.colors.mut} lh={1.45}>
                  {w.older}
                </Text>
              ) : null}
              {ready && data.locationError ? <FormMessage text={w.locationError} /> : null}
              {ready && data.sensorError ? <FormMessage text={w.sensorError} /> : null}
              {retry ? <Button label={w.retry} variant="secondary" onPress={data.refresh} /> : null}
              {offline || (ready && !data.liveSupported) ? <LiveLocationStop /> : null}
            </View>
          ) : null}
          {canLive ? (
            <PeopleLiveRow data={data} enabled={enabled} w={w} open={() => setPanel('live')} />
          ) : null}
          {privateView && (canShare || presenceOnly) ? (
            <Touchable
              feedback="wash"
              accessibilityLabel={share}
              accessibilityHint={left || undefined}
              onPress={() => setPanel('share')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 16,
                paddingVertical: 13,
                minHeight: 50,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <ShareIcon size={18} color={theme.colors.ink2} strokeWidth={1.75} />
              <Text size={14} weight={600} style={{ flex: 1 }}>
                {share}
              </Text>
              {left ? (
                <Text size={12.5} color={theme.colors.mut} style={{ maxWidth: '36%' }}>
                  {left}
                </Text>
              ) : null}
              <ChevronRight size={16} color={theme.colors.mut} />
            </Touchable>
          ) : null}
        </HomeCard>
      ) : null}
      {panel === 'live' && phone ? (
        <PeopleLiveSheet
          data={data}
          enabled={enabled}
          phone={phone}
          w={w}
          available={!!canLive}
          close={close}
        />
      ) : null}
      {selected || panel === 'share' ? (
        <PeopleSheet
          data={data}
          title={selected?.label ?? share}
          available={!!selected || privateView}
          w={w}
          close={close}
        >
          {selected ? (
            <Details
              row={selected}
              fix={fixFor(selected)}
              data={data}
              ctx={ctx}
              close={close}
              edit={canShare && selected.you ? () => setPanel('share') : undefined}
            />
          ) : null}
        </PeopleSheet>
      ) : null}
    </>
  );
}

function Face({ row }: { row: DashPeopleRow }) {
  const theme = useTheme();
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <HumanAvatar initials={initialsFor(row.name)} tone={toneFor(row.person)} size={38} />
      <View
        style={{
          position: 'absolute',
          right: -2,
          bottom: -2,
          borderRadius: 9,
          padding: 2,
          backgroundColor: theme.colors.sf,
        }}
      >
        {row.state === 'unknown' ? (
          <CircleHelp size={13} color={theme.colors.mut} />
        ) : (
          <HomeDot tone={row.state === 'home' ? 'ok' : 'off'} size={10} />
        )}
      </View>
    </View>
  );
}

function batteryLine(row: DashPeopleRow, w: Words) {
  return row.battery === null
    ? row.charging
      ? w.charging
      : null
    : [fillWords(w.battery, { n: String(row.battery) }), row.charging && w.charging]
        .filter(Boolean)
        .join(' · ');
}

function etaLine(row: DashPeopleRow, w: Words) {
  const eta = row.location?.etaRemainingMinutes;
  return eta ? fillWords(w.eta, { n: String(eta) }) : null;
}

function Person({
  row,
  ctx,
  onPress,
  fix,
}: {
  row: DashPeopleRow;
  fix: Fix | undefined;
  ctx: DashCtx;
  onPress: () => void;
}) {
  const theme = useTheme();
  const w = ctx.w.people;
  const name = row.name.trim().split(/\s+/)[0] || row.name;
  const location = row.location;
  const where = location ? (location.place ?? w.point) : null;
  const eta = etaLine(row, w);
  const liveLine = fix ? [w.liveLabel, liveAge(fix, w)].join(' · ') : null;
  const line = where ? (eta ? where : [where, w[row.state]].join(' · ')) : row.line;
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 360 || fontScale > 1.25 || row.battery === null;
  const battery = row.battery;
  const Icon = row.charging
    ? BatteryCharging
    : battery !== null && battery < 25
      ? BatteryLow
      : battery !== null && battery < 75
        ? BatteryMedium
        : BatteryFull;
  const reading =
    battery !== null || row.charging ? (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <Icon size={17} color={theme.colors.mut} strokeWidth={1.75} />
        <Text mono size={12} color={theme.colors.mut}>
          {battery !== null ? formatHomePercent(battery, ctx.o.locale) : w.charging}
        </Text>
      </View>
    ) : null;
  return (
    <Touchable
      accessibilityLabel={[row.name, row.you && w.you, row.line, where, eta, liveLine, batteryLine(row, w)]
        .filter(Boolean)
        .join(', ')}
      feedback="wash"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        paddingHorizontal: 16,
        paddingVertical: 13,
        minHeight: 68,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Face row={row} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 7 }}>
          <Text size={15.5} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>
            {name}
          </Text>
          {row.you ? (
            <Text size={12.5} color={theme.colors.mut}>
              {w.you}
            </Text>
          ) : null}
        </View>
        <Text size={13.5} lh={1.4} color={theme.colors.ink2} numberOfLines={2}>
          {line}
        </Text>
        {eta ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Clock size={13} color={theme.colors.mut} strokeWidth={1.75} />
            <Text size={12.5} color={theme.colors.mut} style={{ flexShrink: 1 }}>
              {eta}
            </Text>
          </View>
        ) : null}
        {liveLine ? (
          <Text size={12.5} color={theme.colors.ink2}>
            {liveLine}
          </Text>
        ) : null}
        {compact ? reading : null}
      </View>
      {compact ? null : reading}
      <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.75} />
    </Touchable>
  );
}

function Details({
  row,
  fix,
  data,
  ctx,
  close,
  edit,
}: {
  row: DashPeopleRow;
  data: PeopleData;
  fix: Fix | undefined;
  ctx: DashCtx;
  close: () => void;
  edit?: () => void;
}) {
  const { colors } = useTheme();
  const w = ctx.w.people;
  const battery = batteryLine(row, w);
  const eta = etaLine(row, w);
  const location = row.location;
  const point = location?.point;
  const time = location && homeAlarmClock(location.at, ctx.o);
  const names =
    row.you && location?.recipients
      ? data.rows
          .filter((r) => location.recipients?.includes(r.person))
          .map((r) => r.name)
          .join(', ')
      : '';
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <Face row={row} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text accessibilityRole="header" size={20} tracking={-0.02} weight={600}>
            {row.name}
          </Text>
          <Text size={14} color={colors.ink2}>
            {row.line}
          </Text>
          {battery ? (
            <Text size={13} color={colors.mut}>
              {battery}
            </Text>
          ) : null}
        </View>
      </View>
      {fix ? <LivePoint fix={fix} w={w} /> : null}
      {location && time ? (
        <View style={{ gap: 6, padding: 14, borderRadius: 14, backgroundColor: colors.sf2 }}>
          <View style={{ flexDirection: 'row', gap: 7, alignItems: 'center' }}>
            <MapPin size={17} color={colors.ink2} strokeWidth={1.75} />
            <Text weight={600} style={{ flex: 1 }}>
              {location.place ?? w.point}
            </Text>
          </View>
          <Text size={13.5} color={colors.ink2}>
            {[fillWords(w.time, { time }), fillWords(w.left, { n: String(location.remainingMinutes) })].join(
              ' · ',
            )}
          </Text>
          {eta ? <Text size={14}>{eta}</Text> : null}
          {point ? (
            <Text size={13.5} color={colors.mut}>
              {fillWords(w.accuracy, { n: String(Math.ceil(point.accuracyM)) })}
            </Text>
          ) : null}
          {names ? (
            <Text size={13.5} color={colors.ink2}>
              {fillWords(w.sharedWith, { names })}
            </Text>
          ) : null}
        </View>
      ) : fix ? null : (
        <Text size={14} color={colors.mut}>
          {!data.locationSupported ? w.older : data.locationError ? w.locationError : w.noLocation}
        </Text>
      )}
      {point ? <MapAction point={point} w={w} /> : null}
      {edit ? (
        <>
          <Button label={location ? w.change : w.share} wrap onPress={edit} disabled={data.pending} />
          <StopSharing data={data} w={w} close={close} />
        </>
      ) : null}
      <Button label={w.close} variant="secondary" onPress={close} disabled={data.pending} />
    </>
  );
}
