/** The dashboard keeps only the open person's id. A sheet always reads the latest row, including expiry. */

import { formatHomePercent } from '@whombat/client/home-box';
import {
  type DashPeopleRow,
  fillWords,
  homeAlarmClock,
  homeDashboardWords,
  peopleMapPins,
  peopleMobileWords,
} from '@whombat/client/home-box-app';
import { useDashPeople, useHomePortrait } from '@whombat/client/home-box-app/react';
import BatteryCharging from 'lucide-react-native/icons/battery-charging';
import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { DEMO } from '../../../data/config';
import { useHomeAlarmPlace } from '../../../homeBoxApp/alarmHere';
import { useHomeDevice } from '../../../homeBoxApp/device';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { LiveLocationStop, useLivePhone } from '../../../homeBoxApp/LiveLocationStop';
import { PhonePlacesControl } from '../../../homePresence/PhonePlacesControl';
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
  Camera,
  House,
  MapPin,
  Radio,
  SlidersHorizontal,
  Smartphone,
  Users,
} from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { HomeCard, HomeCardHead, useHomeOptions } from '../parts';
import { type Fix, LivePoint, liveAge, liveStatus, MapAction, usePeopleLiveForm } from './PeopleLive';
import { PeopleMap } from './PeopleMap';
import { PlacesList } from './PeoplePlaces';
import { type MobileWords, Portrait, placeIcons, portraitStatus } from './PeoplePortrait';
import { PortraitPicker, Sharing, usePortraitDraft } from './PeopleSharing';
import { PeopleSheet, StopSharing } from './PeopleSheet';
import type { DashCtx } from './sections';

type PeopleData = ReturnType<typeof useDashPeople>;
type Words = DashCtx['w']['people'];
type Context = Pick<DashCtx, 'o' | 'app' | 'w' | 'peopleActive'>;
type Props = { ctx: Context; title: string | null };

export function PeoplePreferences({ close }: { close: () => void }) {
  const here = useHomeBoxScope();
  const o = useHomeOptions();
  const place = useHomeAlarmPlace(here);
  if (!here || here.view.notYours) return null;
  return (
    <LivePeople
      key={JSON.stringify([place?.box, place?.session])}
      ctx={{ o, app: here.app, w: homeDashboardWords(o.locale) }}
      title={null}
      place={place}
      dismiss={close}
    />
  );
}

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

function LivePeople({
  ctx,
  title,
  place,
  dismiss,
}: Props & { dismiss?: () => void; place: ReturnType<typeof useHomeAlarmPlace> }) {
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

  const here = useHomeBoxScope();
  const m = peopleMobileWords(ctx.o.locale);
  const { fontScale } = useWindowDimensions();
  const [panel, setPanel] = useState<
    'share' | 'live' | 'settings' | 'places' | 'portrait' | { person: string } | null
  >(dismiss ? 'settings' : null);
  const [fromDetails, setFromDetails] = useState(false);
  const { draft, clearPhoto, choose, photoError } = usePortraitDraft();
  const close = useCallback(() => {
    clearPhoto();
    setPanel(null);
    dismiss?.();
  }, [dismiss, clearPhoto]);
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
  const places = personal ? data.places : null;
  const self = rows.find((row) => row.you);
  const ownPortrait = useHomePortrait(panel === 'portrait' && !data.sharing ? place : null);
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
  const advanced = panel === 'places' || panel === 'settings' || panel === 'portrait';
  const columns = fontScale > 1.3 ? 1 : 2;
  const headAction = (
    label: string,
    Icon: typeof MapPin,
    open: () => void,
    showLabel = false,
    hint?: string,
  ) => (
    <Touchable
      accessibilityLabel={label}
      accessibilityHint={hint}
      feedback="wash"
      onPress={open}
      style={{
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        minHeight: 44,
        minWidth: 44,
        paddingHorizontal: 9,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
        flexDirection: 'row',
      }}
    >
      <Icon size={17} color={theme.colors.ink2} />
      {showLabel ? (
        <Text size={14} weight={500}>
          {label}
        </Text>
      ) : null}
    </Touchable>
  );
  const home = rows.filter((r) => r.state === 'home').length;
  useLayoutEffect(() => {
    if (
      !focused ||
      (advanced && active && offline) ||
      (panel && typeof panel === 'object' && !selected) ||
      (panel === 'live' && active && !loading && !canLive) ||
      (panel === 'share' && active && !loading && !privateView)
    )
      close();
  }, [advanced, offline, focused, panel, selected, active, loading, privateView, canLive, close]);
  const liveForm = usePeopleLiveForm({
    data,
    enabled,
    phone,
    w,
    open: panel === 'live',
    available: panel === 'live' && !!canLive,
    close,
  });
  if (!focused) return null;
  return (
    <>
      {active && !dismiss ? (
        <HomeCard>
          <HomeCardHead
            icon={Users}
            title={title ?? m.people}
            sub={rows.length ? fillWords(m.homeCount, { n: String(home) }) : null}
            right={
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {places ? (
                  <>
                    {headAction(m.places, MapPin, () => setPanel('places'), fontScale < 1.3)}
                    {headAction(m.settings, SlidersHorizontal, () => setPanel('settings'))}
                  </>
                ) : (
                  <>
                    {canLive
                      ? headAction(
                          enabled || live?.locations.some((p) => p.person === data.person)
                            ? w.liveTitle
                            : w.liveStart,
                          Radio,
                          () => setPanel('live'),
                        )
                      : null}
                    {privateView && (canShare || presenceOnly)
                      ? headAction(share, ShareIcon, () => setPanel('share'), false, left || undefined)
                      : null}
                  </>
                )}
              </View>
            }
          />
          {rows.length ? (
            <View style={{ gap: 9, paddingHorizontal: 13, paddingBottom: 13 }}>
              {rows.map((row, index) =>
                index % columns === 0 ? (
                  <View key={row.person} style={{ flexDirection: 'row', gap: 9 }}>
                    {rows.slice(index, index + columns).map((person) => {
                      const fix = fixFor(person);
                      return (
                        <Portrait
                          key={person.person}
                          row={person}
                          w={w}
                          m={m}
                          sharing={data.sharing}
                          accessibilityLabel={[
                            person.name,
                            person.you && w.you,
                            portraitStatus(person, w, m, data.sharing).label,
                            person.line,
                            etaLine(person, w),
                            fix && liveAge(fix, w),
                            batteryLine(person, w),
                          ]
                            .filter(Boolean)
                            .join(', ')}
                          onPress={() => setPanel({ person: person.person })}
                        />
                      );
                    })}
                    {columns === 2 && index + 1 === rows.length ? (
                      <View style={{ flex: 1, padding: 11 }} />
                    ) : null}
                  </View>
                ) : null,
              )}
            </View>
          ) : null}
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
        </HomeCard>
      ) : null}
      {selected || panel === 'share' || advanced || liveForm.content ? (
        <PeopleSheet
          data={data}
          busy={liveForm.busy}
          title={
            liveForm.content
              ? w.liveTitle
              : (selected?.label ??
                (advanced
                  ? panel === 'places'
                    ? m.places
                    : panel === 'portrait'
                      ? m.photo
                      : m.settings
                  : share))
          }
          available={!!liveForm.content || advanced || !!selected || privateView}
          w={w}
          close={close}
        >
          {liveForm.content ??
            (advanced && here ? (
              <>
                {panel === 'places' ? (
                  <PlacesList
                    places={places ?? null}
                    box={here.box}
                    data={data}
                    m={m}
                    w={w}
                    real={!!phone}
                    back={dismiss ? () => setPanel('settings') : close}
                  />
                ) : null}
                {panel === 'portrait' && places ? (
                  <PortraitPicker
                    data={ownPortrait ?? data}
                    current={self?.photo ?? ownPortrait?.photo}
                    m={m}
                    w={w}
                    draft={draft}
                    choose={() => void choose()}
                    failed={photoError}
                    back={() => {
                      clearPhoto();
                      setPanel(fromDetails && self ? { person: self.person } : 'settings');
                    }}
                  />
                ) : null}
                {panel === 'settings' && places ? (
                  <Sharing
                    data={data}
                    places={places}
                    here={here}
                    m={m}
                    w={w}
                    enabled={enabled}
                    live={canLive ? () => setPanel('live') : undefined}
                    edit={() => setPanel('places')}
                    portrait={() => {
                      setFromDetails(false);
                      setPanel('portrait');
                    }}
                  />
                ) : null}
                {/* A permission prompt can background Home. Keep the controller, hide its contents and drop the location read. */}
                {panel === 'settings' && phone ? (
                  <View style={{ display: places ? 'flex' : 'none' }}>
                    <PhonePlacesControl here={here} onChanged={data.refresh} />
                  </View>
                ) : null}
                {!places ? (
                  <View style={{ gap: 12 }}>
                    <Text>{!active || loading ? w.loading : w.unavailable}</Text>
                    {active && !loading ? <Button label={w.retry} onPress={data.refresh} /> : null}
                  </View>
                ) : null}
                {panel === 'settings' || !places ? (
                  <Button label={m.done} disabled={data.pending} onPress={close} />
                ) : null}
              </>
            ) : selected ? (
              <Details
                row={selected}
                m={m}
                box={phone?.box}
                portrait={
                  places && selected.you && data.setPhoto
                    ? () => {
                        setFromDetails(true);
                        setPanel('portrait');
                      }
                    : undefined
                }
                settings={places && selected.you ? () => setPanel('settings') : undefined}
                fix={fixFor(selected)}
                data={data}
                ctx={ctx}
                close={close}
                edit={canShare && selected.you ? () => setPanel('share') : undefined}
              />
            ) : null)}
        </PeopleSheet>
      ) : null}
    </>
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

function Details({
  m,
  box,
  settings,
  portrait,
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
  ctx: Context;
  m: MobileWords;
  box: string | undefined;
  settings: (() => void) | undefined;
  portrait: (() => void) | undefined;
  close: () => void;
  edit?: () => void;
}) {
  const { colors } = useTheme();
  const w = ctx.w.people;
  const battery = batteryLine(row, w);
  const Battery = row.charging
    ? BatteryCharging
    : row.battery !== null && row.battery < 25
      ? BatteryLow
      : row.battery !== null && row.battery < 75
        ? BatteryMedium
        : BatteryFull;
  const { icon: Glyph, label } = portraitStatus(row, w, m, data.sharing);
  const pin = fix && peopleMapPins(data, w.you).find((p) => p.person === row.person);
  const audience = row.you && fix ? liveStatus(data, w).audience : null;
  const visits =
    row.you && data.sharing && data.places?.settings.sharing && data.places?.settings.history
      ? data.places.visits
      : [];
  const since = row.placeSince ?? (!row.place && !row.location?.place ? row.since : null);
  const clock = (iso: string) => homeAlarmClock(iso, ctx.o);
  const formatter = new Intl.DateTimeFormat(ctx.o.locale ?? undefined, {
    day: 'numeric',
    month: 'short',
    timeZone: ctx.o.timeZone,
  });
  const date = (iso: string) => formatter.format(new Date(iso));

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
      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" size={22} tracking={-0.025} weight={600}>
          {row.name}
          {row.you ? ` · ${w.you}` : ''}
        </Text>
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          <Glyph size={16} color={colors.ink2} />
          <Text size={14} color={colors.ink2} style={{ flex: 1 }}>
            {since ? fillWords(m.since, { place: label, time: clock(since) }) : label}
          </Text>
        </View>
      </View>
      {pin && box && data.person ? (
        <PeopleMap box={box} viewer={data.person} pin={pin} photo={row.photo} w={w} centre={m.centre} />
      ) : row.place && box && data.person && !location ? (
        <PeopleMap
          box={box}
          viewer={data.person}
          w={w}
          centre={m.centre}
          radius={row.place.radiusM}
          pin={{
            person: 'area',
            name: label,
            label: `${m.area} · ${row.place.radiusM} m`,
            point: {
              latitude: row.place.latitude,
              longitude: row.place.longitude,
              accuracyM: row.place.radiusM,
            },
            at: '',
            ageMinutes: 0,
          }}
        />
      ) : null}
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
      ) : fix ? null : row.place ? (
        <Text size={13.5} color={colors.ink2}>
          {row.placeUpdated ? `${fillWords(m.updated, { time: clock(row.placeUpdated) })} · ` : ''}
          {m.noPin}
        </Text>
      ) : data.places && !data.locationError ? (
        <View
          style={{ alignItems: 'center', padding: 22, backgroundColor: colors.sf2, borderRadius: 15, gap: 8 }}
        >
          <Glyph size={24} color={colors.mut} />
          <Text weight={600}>{label}</Text>
          <Text size={13.5} color={colors.ink2}>
            {row.placeUpdated ? `${fillWords(m.updated, { time: clock(row.placeUpdated) })} · ` : ''}
            {m.noPin}
          </Text>
        </View>
      ) : (
        <Text size={14} color={colors.mut}>
          {!data.locationSupported ? w.older : data.locationError ? w.locationError : w.noLocation}
        </Text>
      )}
      {point ? <MapAction point={point} w={w} /> : null}
      {row.device || battery ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingVertical: 12,
            borderTopWidth: 1,
            borderTopColor: colors.line,
          }}
        >
          <Smartphone size={18} color={colors.mut} />
          <Text weight={500} style={{ flex: 1 }}>
            {row.device ?? m.phone}
          </Text>
          {battery ? (
            <View
              accessible
              accessibilityLabel={battery}
              style={{ flexDirection: 'row', gap: 5, alignItems: 'center' }}
            >
              <Battery size={19} color={colors.ink2} />
              <Text size={14}>
                {row.battery !== null ? formatHomePercent(row.battery, ctx.o.locale) : w.charging}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {visits.length ? (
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
              const place = data.places?.places.find((p) => p.id === visit.place);
              const name = visit.place === 'away' ? w.away : visit.place === 'home' ? w.home : place?.name;
              const Icon = place ? placeIcons[place.icon] : MapPin;
              const previous = items[index - 1];
              const day = date(visit.since);
              return name ? (
                <View key={visit.since + visit.place} style={{ gap: 6 }}>
                  {!previous || date(previous.since) !== day ? (
                    <Text size={13} weight={600} color={colors.mut}>
                      {data.places && day === date(data.places.now) ? m.today : day}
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
      ) : null}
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
        <Button label={m.open} icon={SlidersHorizontal} variant="secondary" onPress={settings} />
      ) : null}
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
