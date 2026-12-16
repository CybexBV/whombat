/**
 * Home modes and who's home on a Whombat Home's Rooms, on the phone (Home API 2.8; docs/decisions/home.md): the mode,
 * since when and who or what set it, one tap to change it and the guests switch; then who's home among the people who
 * share it, the person's own sharing switch with what it shares, home or away by hand, and “Use this phone's location”:
 * the phone watches a circle around the home and tells it only home or away. Only when the Home box speaks 2.8.
 *
 * The location and its background task load only when the person turns it on or it is on already, so a page that never
 * uses them (and the screen's tests) doesn't load the phone's location module.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  GEOFENCE_RADIUS_STEPS_M,
  GeofenceLimitError,
  type GeofenceTarget,
  homeDiscoverySpoken,
  homeModesSpoken,
  homeModesWords,
  homeModeView,
  homePresenceSpoken,
  homePresenceView,
  type PlaceMode,
  type PresenceState,
  readGeofenceTargets,
} from '@whombat/client/home-box-app';
import {
  useHomeMode,
  useHomeModeSet,
  useHomePlace,
  useHomePresence,
  useHomePresenceChanges,
} from '@whombat/client/home-box-app/react';
import { useCallback, useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { Face } from '../../homeBoxApp/parts';
import { HOME_GEOFENCE_FILE } from '../../homePresence/file';
import type { HomeLocationAccess } from '../../homePresence/phone';
import { documentTextFile } from '../../managed/expoStores';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { DoorOpen, House, type LucideIcon, Luggage, Moon } from '../../ui/icons';
import { Segmented } from '../../ui/Segmented';
import { switchColors } from '../../ui/switchColors';
import { HomeCard, HomeCardHead, HomeDot, HomeSmallButton } from './parts';

const MODE_ICONS: Record<PlaceMode, LucideIcon> = {
  home: House,
  away: DoorOpen,
  night: Moon,
  holiday: Luggage,
};
const STATE_DOT: Record<PresenceState, 'ok' | 'off'> = { home: 'ok', away: 'off', unknown: 'off' };

function phone(): typeof import('../../homePresence/phone') {
  return require('../../homePresence/phone') as typeof import('../../homePresence/phone');
}
function geofence() {
  return (
    require('../../homePresence/runtime') as typeof import('../../homePresence/runtime')
  ).homeGeofence();
}

/** The two cards; nothing on a Home box before 2.8. `onSettings` opens the Home box's Settings (its location). */
export function HomeModesCards({
  here,
  o,
  onSettings,
}: {
  here: HomeBoxHere;
  o: HomeViewOptions;
  onSettings: () => void;
}) {
  const api = here.state.phase === 'open' ? here.state.api : null;
  const person = here.state.phase === 'open' ? here.state.you.person : null;
  if (!homeModesSpoken(api) && !homePresenceSpoken(api)) return null;
  return (
    <>
      {homeModesSpoken(api) ? <ModeCard here={here} o={o} person={person} /> : null}
      {homePresenceSpoken(api) ? (
        <WhosHomeCard here={here} o={o} person={person} onSettings={onSettings} />
      ) : null}
    </>
  );
}

function SwitchRow({
  title,
  line,
  value,
  onChange,
  disabled,
  testID,
}: {
  title: string;
  line?: string | null;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600}>
          {title}
        </Text>
        {line ? (
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {line}
          </Text>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        accessibilityLabel={title}
        accessibilityRole="switch"
        {...switchColors(theme, value)}
        style={{ minHeight: 44 }}
      />
    </View>
  );
}

function ModeCard({ here, o, person }: { here: HomeBoxHere; o: HomeViewOptions; person: string | null }) {
  const theme = useTheme();
  const w = homeModesWords(o.locale).mode;
  const mode = useHomeMode(here.app);
  const set = useHomeModeSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  if (!mode.data) return null;
  const view = homeModeView(mode.data, { ...o, person });
  const change = (input: { mode?: PlaceMode; guests?: boolean }) => {
    setProblem(null);
    set.mutate(input, { onError: () => setProblem(w.failed) });
  };
  // While a change goes, the choice stands where it was put.
  const shown = set.isPending && set.variables ? { ...view, ...set.variables } : view;
  return (
    <View testID="home-mode">
      <HomeCard>
        <HomeCardHead
          icon={MODE_ICONS[view.mode]}
          lit={view.mode === 'home'}
          title={view.label}
          sub={view.line}
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
          <Segmented
            label={w.label}
            value={shown.mode}
            disabled={here.state.phase !== 'open' || set.isPending}
            options={view.options.map((x) => ({ value: x.mode, label: x.label, icon: MODE_ICONS[x.mode] }))}
            onChange={(next) => change({ mode: next })}
          />
        </View>
        <SwitchRow
          testID="home-guests"
          title={w.guests}
          line={w.guestsLine}
          value={shown.guests}
          disabled={here.state.phase !== 'open' || set.isPending}
          onChange={(guests) => change({ guests })}
        />
        {problem ? (
          <Text size={13} color={theme.colors.warnText} style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
            {problem}
          </Text>
        ) : null}
      </HomeCard>
    </View>
  );
}

function WhosHomeCard({
  here,
  o,
  person,
  onSettings,
}: {
  here: HomeBoxHere;
  o: HomeViewOptions;
  person: string | null;
  onSettings: () => void;
}) {
  const theme = useTheme();
  const words = homeModesWords(o.locale);
  const w = words.presence;
  const presence = useHomePresence(here.app);
  const change = useHomePresenceChanges(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  if (!presence.data) return null;
  const view = homePresenceView(presence.data, { ...o, person });
  const failed = { onError: () => setProblem(w.failed) };
  const busy = here.state.phase !== 'open' || change.share.isPending || change.report.isPending;
  const sharing =
    change.share.isPending && change.share.variables ? change.share.variables.sharing : view.sharing;
  return (
    <View testID="home-presence">
      <HomeCard>
        <HomeCardHead title={w.title} />
        {view.rows.length === 0 ? (
          <Text
            size={14}
            lh={1.45}
            color={theme.colors.mut}
            style={{ paddingHorizontal: 16, paddingBottom: 14 }}
          >
            {w.empty}
          </Text>
        ) : (
          view.rows.map((row) => (
            <View
              key={row.person}
              accessible
              accessibilityLabel={`${row.label}, ${row.line}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 56,
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Face name={row.name} size={32} />
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text size={14.5} weight={600} numberOfLines={1}>
                  {row.label}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {row.line}
                </Text>
              </View>
              <HomeDot tone={STATE_DOT[row.state]} />
            </View>
          ))
        )}
        <SwitchRow
          testID="presence-share"
          title={w.share}
          line={sharing ? `${w.shareLine} ${w.shareOffLine}` : w.shareLine}
          value={sharing}
          disabled={busy}
          onChange={(next) => {
            setProblem(null);
            change.share.mutate({ sharing: next }, failed);
          }}
        />
        {view.sharing ? (
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 12,
              gap: 8,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={14.5} weight={600}>
              {w.setYourself}
            </Text>
            <Segmented
              label={w.setYourself}
              value={view.own === 'home' || view.own === 'away' ? view.own : ('' as 'home')}
              disabled={busy}
              options={[
                { value: 'home', label: w.iAmHome },
                { value: 'away', label: w.iAmAway },
              ]}
              onChange={(at) => {
                setProblem(null);
                change.report.mutate({ at, via: 'manual' }, failed);
              }}
            />
          </View>
        ) : null}
        {problem ? (
          <Text size={13} color={theme.colors.warnText} style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
            {problem}
          </Text>
        ) : null}
        <LocationPart here={here} o={o} sharing={view.sharing} onSettings={onSettings} />
      </HomeCard>
    </View>
  );
}

const ACCESS_WORDS: Record<
  Exclude<HomeLocationAccess, 'always'>,
  'ask' | 'denied' | 'whileUsing' | 'approximate' | 'servicesOff' | 'unavailable'
> = {
  ask: 'ask',
  denied: 'denied',
  while_using: 'whileUsing',
  approximate: 'approximate',
  services_off: 'servicesOff',
  unavailable: 'unavailable',
};

/** “Use this phone's location”: the circle around the home, watched by the phone's own geofencing. */
function LocationPart({
  here,
  o,
  sharing,
  onSettings,
}: {
  here: HomeBoxHere;
  o: HomeViewOptions;
  sharing: boolean;
  onSettings: () => void;
}) {
  const theme = useTheme();
  const words = homeModesWords(o.locale);
  const w = words.location;
  const open = here.state.phase === 'open';
  const place = useHomePlace(
    here.app,
    open && homeDiscoverySpoken(here.state.phase === 'open' ? here.state.api : null),
  );
  const centre = place.data?.location ?? null;
  const [target, setTarget] = useState<GeofenceTarget | null>(null);
  const [access, setAccess] = useState<HomeLocationAccess | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const problemOf = useCallback(
    (err: unknown) =>
      err instanceof GeofenceLimitError ? w.limit.replace('{max}', String(err.max)) : w.failed,
    [w.failed, w.limit],
  );

  const box = here.box;
  const read = useCallback(async () => {
    // Only a phone that watches a home loads the location module to look.
    const has = (await readStored()).find((t) => t.box === box) ?? null;
    setTarget(has);
    if (has) setAccess(await phone().homeLocationAccess());
  }, [box]);
  useEffect(() => {
    void read();
  }, [read]);

  // Stopping sharing stops the phone too; a home that moved is watched where it is now.
  useEffect(() => {
    if (!target) return;
    if (!sharing) {
      void geofence()
        .stop(box)
        .then(() => setTarget(null));
      return;
    }
    if (
      centre &&
      (centre.latitude !== target.centre.latitude || centre.longitude !== target.centre.longitude)
    )
      void geofence()
        .start(box, centre, target.radiusM)
        .then(
          (next) => {
            setProblem(null);
            setTarget(next);
          },
          (err) => setProblem(problemOf(err)),
        );
  }, [sharing, centre, target, box, problemOf]);

  const turn = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      if (!on) {
        await geofence().stop(box);
        setTarget(null);
        return;
      }
      if (!centre) return;
      const allowed = await phone().askHomeLocation();
      setAccess(allowed);
      if (allowed !== 'always') return;
      setTarget(await geofence().start(box, centre));
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const radius = async (metres: number) => {
    if (!centre) return;
    setBusy(true);
    setProblem(null);
    try {
      setTarget(await geofence().start(box, centre, metres));
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  const on = target !== null;
  const accessWord = access && access !== 'always' ? w[ACCESS_WORDS[access]] : null;
  const settingsFix = access === 'denied' || access === 'while_using' || access === 'approximate';
  const waiting =
    target?.seen && target.seen.state !== target.sent?.state
      ? w.waiting.replace('{state}', words.presence.states[target.seen.state])
      : null;
  return (
    <View testID="presence-location">
      <SwitchRow
        title={w.title}
        line={sharing ? w.line : w.needsSharing}
        value={on}
        disabled={busy || !sharing || (!on && !centre)}
        onChange={(next) => void turn(next)}
      />
      {sharing && !centre && place.isSuccess ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
          <Text size={13} lh={1.4} color={theme.colors.ink2}>
            {w.noPlace}
          </Text>
          {here.powers.setUp ? (
            <View style={{ flexDirection: 'row' }}>
              <HomeSmallButton label={w.setPlace} onPress={onSettings} />
            </View>
          ) : (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {w.askAdmin}
            </Text>
          )}
        </View>
      ) : null}
      {accessWord ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }} accessibilityLiveRegion="polite">
          <Text size={13} lh={1.4} color={theme.colors.warnText}>
            {accessWord}
          </Text>
          {settingsFix ? (
            <View style={{ flexDirection: 'row' }}>
              <HomeSmallButton label={w.openSettings} onPress={() => phone().openHomeLocationSettings()} />
            </View>
          ) : null}
        </View>
      ) : null}
      {problem ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 14 }} accessibilityLiveRegion="polite">
          <Text size={13} lh={1.4} color={theme.colors.warnText}>
            {problem}
          </Text>
        </View>
      ) : null}
      {on && target ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
          <Text size={13} weight={500} color={theme.colors.mut}>
            {w.radius}
          </Text>
          <Segmented
            label={w.radius}
            value={String(target.radiusM)}
            disabled={busy}
            fit
            options={GEOFENCE_RADIUS_STEPS_M.map((m) => ({
              value: String(m),
              label: w.metres.replace('{metres}', String(m)),
            }))}
            onChange={(next) => void radius(Number(next))}
          />
          {waiting ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {waiting}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** The homes this phone watches, read from the file without loading the location module. */
async function readStored(): Promise<GeofenceTarget[]> {
  try {
    return readGeofenceTargets(documentTextFile(HOME_GEOFENCE_FILE).read());
  } catch {
    return [];
  }
}
