/** The dashboard keeps only the open person's id. A sheet always reads the latest row, including expiry. */

import {
  type DashPeopleRow,
  HOME_PLACES_MINOR,
  homeDashboardWords,
  peopleCard,
  peopleCardWords,
  peopleMobileWords,
} from '@whombat/client/home-box-app';
import { useDashPeople, useHomePortrait } from '@whombat/client/home-box-app/react';
import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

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
import { Users } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { HomeCard, HomeCardHead, useHomeOptions } from '../parts';
import { PeopleHead, PeopleList } from './PeopleCard';
import { PersonDetails } from './PeopleDetails';
import { usePeopleLiveForm } from './PeopleLive';
import { PlacesList } from './PeoplePlaces';
import { MoreSharing, PortraitPicker, Sharing, usePortraitDraft } from './PeopleSharing';
import { PeopleSheet } from './PeopleSheet';
import type { DashCtx } from './sections';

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
  // Gallery samples never start a read.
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
  const theme = useTheme();
  const w = ctx.w.people;
  const m = peopleMobileWords(ctx.o.locale);
  const words = peopleCardWords(ctx.o.locale);
  const o = { ...ctx.o, now: new Date(data.now) };
  const [panel, setPanel] = useState<
    'live' | 'settings' | 'places' | 'more' | 'portrait' | { person: string } | null
  >(dismiss ? 'settings' : null);
  const [fromDetails, setFromDetails] = useState(false);
  const editor = usePortraitDraft();
  const { clearPhoto } = editor;
  const close = useCallback(() => {
    clearPhoto();
    setPanel(null);
    dismiss?.();
  }, [dismiss, clearPhoto]);
  const offline =
    (place && !resident) ||
    (data.person && place && data.person !== place.person) ||
    data.status === 'offline' ||
    data.status === 'error';
  const loading = data.status === 'loading';
  const older = data.status === 'older';
  const ready = foreground && !offline && !loading;
  // Turning sharing on or off reads everything again. An open settings sheet waits for that.
  const mayChange = foreground && !offline && !older && resident && data.person === place?.person;
  const personal = ready && mayChange;
  const canLive = phone && personal && data.liveSupported;
  const live = canLive && !data.liveError ? data.live : null;
  const rows = ready
    ? data.rows.map((row) => ({
        ...row,
        battery: data.sensorError ? null : row.battery,
        charging: data.sensorError ? null : row.charging,
      }))
    : [];
  const card = peopleCard(rows, o);
  const places = mayChange ? (data.places ?? null) : null;
  const self = rows.find((row) => row.you);
  const ownPortrait = useHomePortrait(
    (panel === 'portrait' || panel === 'settings') && !data.sharing ? place : null,
  );
  const selected = panel && typeof panel === 'object' ? rows.find((r) => r.person === panel.person) : null;
  const fixFor = (row: DashPeopleRow) =>
    row.you || data.sharing ? live?.locations.find((fix) => fix.person === row.person) : undefined;
  const retry = data.status === 'error' || (ready && data.sensorError);
  const note = offline
    ? w.unavailable
    : loading
      ? w.loading
      : older
        ? w.older
        : data.status === 'empty'
          ? w.empty
          : null;
  const setting = panel === 'places' || panel === 'settings' || panel === 'more' || panel === 'portrait';
  useLayoutEffect(() => {
    if (
      !focused ||
      (setting && active && offline) ||
      (panel && typeof panel === 'object' && !selected) ||
      (panel === 'live' && active && !loading && !canLive)
    )
      close();
  }, [setting, offline, focused, panel, selected, active, loading, canLive, close]);
  const liveForm = usePeopleLiveForm({
    data,
    enabled,
    phone,
    centre: m.centre,
    w,
    open: panel === 'live',
    available: panel === 'live' && !!canLive,
    close,
  });
  if (!focused) return null;
  const you = here?.state.phase === 'open' ? here.state.you : null;
  const sheetTitle = liveForm.content
    ? w.liveTitle
    : selected
      ? selected.name
      : panel === 'places'
        ? words.settings.places
        : panel === 'more'
          ? words.settings.more
          : panel === 'portrait'
            ? m.photo
            : words.settings.title;
  return (
    <>
      {active && !dismiss ? (
        <HomeCard>
          <PeopleHead
            small={card ? title : null}
            title={card?.title ?? title ?? m.people}
            sub={card?.sub ?? null}
            settings={mayChange ? { label: words.settings.title, open: () => setPanel('settings') } : null}
          />
          {card ? (
            <PeopleList
              home={card.home}
              out={card.out}
              o={o}
              words={words}
              now={data.now}
              batteryWord={w.battery}
              open={(person) => setPanel({ person })}
            />
          ) : null}
          {note || retry || (enabled && !canLive) ? (
            <View
              style={{ paddingHorizontal: 15, paddingBottom: 14, gap: 8 }}
              accessibilityLiveRegion="polite"
            >
              {note ? (
                <Text size={14} color={theme.colors.mut} lh={1.45}>
                  {note}
                </Text>
              ) : null}
              {ready && data.sensorError ? <FormMessage text={w.sensorError} /> : null}
              {retry ? <Button label={w.retry} variant="secondary" onPress={data.refresh} /> : null}
              {offline || (ready && !data.liveSupported) ? <LiveLocationStop /> : null}
            </View>
          ) : null}
        </HomeCard>
      ) : null}
      {selected || setting || liveForm.content ? (
        <PeopleSheet title={sheetTitle} busy={data.pending || liveForm.busy} close={close}>
          {liveForm.content ??
            (selected ? (
              <PersonDetails
                row={selected}
                data={data}
                fix={fixFor(selected)}
                box={phone?.box}
                o={o}
                m={m}
                w={w}
                words={words}
                portrait={
                  places && selected.you && data.setPhoto
                    ? () => {
                        setFromDetails(true);
                        setPanel('portrait');
                      }
                    : undefined
                }
                settings={mayChange && selected.you ? () => setPanel('settings') : undefined}
                close={close}
              />
            ) : here ? (
              <>
                {panel === 'settings' && mayChange && you ? (
                  <Sharing
                    data={data}
                    places={places}
                    placesSpoken={place?.version?.major === 2 && place.version.minor >= HOME_PLACES_MINOR}
                    me={
                      self ?? {
                        person: you.person,
                        name: you.name,
                        ...(ownPortrait?.photo && { photo: ownPortrait.photo }),
                      }
                    }
                    o={o}
                    m={m}
                    w={w}
                    words={words}
                    enabled={enabled}
                    live={canLive ? () => setPanel('live') : undefined}
                    edit={() => setPanel('places')}
                    more={() => setPanel('more')}
                  />
                ) : null}
                {/* A permission prompt can background Home. Keep the controller, hide its contents and drop the location read. */}
                {panel === 'settings' && phone ? (
                  <View style={{ display: mayChange ? 'flex' : 'none' }}>
                    <PhonePlacesControl
                      here={here}
                      arrival={places?.settings.arrival}
                      onChanged={data.refresh}
                    />
                  </View>
                ) : null}
                {panel === 'places' ? (
                  <PlacesList
                    title={words.settings.places}
                    places={places}
                    box={here.box}
                    data={data}
                    m={m}
                    w={w}
                    real={!!phone}
                    back={() => setPanel('settings')}
                  />
                ) : null}
                {panel === 'more' && places ? (
                  <MoreSharing
                    data={data}
                    here={here}
                    places={places}
                    m={m}
                    w={w}
                    words={words}
                    portrait={() => {
                      setFromDetails(false);
                      setPanel('portrait');
                    }}
                    back={() => setPanel('settings')}
                  />
                ) : null}
                {panel === 'portrait' && places ? (
                  <PortraitPicker
                    data={ownPortrait ?? data}
                    current={self?.photo ?? ownPortrait?.photo}
                    m={m}
                    w={w}
                    editor={editor}
                    back={() => {
                      clearPhoto();
                      setPanel(fromDetails && self ? { person: self.person } : 'more');
                    }}
                  />
                ) : null}
                {panel === 'settings' ? (
                  mayChange ? null : (
                    <Text>{w.loading}</Text>
                  )
                ) : places ? null : (
                  <View style={{ gap: 12 }}>
                    <Text>{!active || loading ? w.loading : w.unavailable}</Text>
                    {active && !loading ? <Button label={w.retry} onPress={data.refresh} /> : null}
                  </View>
                )}
                {panel === 'settings' || !places ? (
                  <Button label={m.done} disabled={data.pending} onPress={close} />
                ) : null}
              </>
            ) : null)}
        </PeopleSheet>
      ) : null}
    </>
  );
}
