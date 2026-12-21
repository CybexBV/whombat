import { GeofenceLimitError, HOME_PLACES_MINOR } from '@whombat/client/home-box-app';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useAppInFront } from '../homeBoxApp/appSensorsHere';
import { type HomeDevice, useHomeDevice } from '../homeBoxApp/device';
import { Tick } from '../homeBoxApp/HomeChoices';
import type { HomeBoxHere } from '../homeBoxApp/here';
import { type HomeLocationAccess, homePhoneLocation } from '../homeBoxApp/phoneLocation';
import { useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import { Text } from '../theme/Text';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { placeChoice as choice } from './file';
import { type Config, configured, enablePlaces, type Membership, syncPlaces } from './places';

interface Props {
  here: HomeBoxHere;
  setup?: boolean;
  /** “Almost home” as the sheet around this shows it: changing it there reaches this phone's watch at once. */
  arrival?: boolean | undefined;
  onChanged?(): void;
}

const engine = async () => (await import('./runtime')).homeGeofence();

/** One offer per enrollment. Only Settings can switch the primary from a different phone. */
export function PhonePlacesControl(props: Props) {
  const device = useHomeDevice();
  const { box, state } = props.here;
  if (
    !device ||
    device.demo ||
    state.phase !== 'open' ||
    state.api.major !== 2 ||
    state.api.minor < HOME_PLACES_MINOR
  )
    return null;
  const joined = device.own.list().find((h) => h.box === box)?.joined;
  if (!joined) return null;
  const person = state.you.person;
  return (
    <Control
      key={JSON.stringify([box, person, joined])}
      {...props}
      device={device}
      member={{ box, person, joined }}
    />
  );
}

function Control({
  here,
  member,
  device,
  setup,
  arrival,
  onChanged,
}: Props & { member: Membership; device: HomeDevice }) {
  const { t } = useMobileT();
  const { box, joined, person } = member;
  const { app, name } = here;
  const nav = useAppNavigation();
  const active = useAppInFront();
  const [config, setConfig] = useState<Config | null>(null);
  const [offer, setOffer] = useState(false);
  const [auto, setAuto] = useState(true);
  const [access, setAccess] = useState<HomeLocationAccess | null>(null);
  const [overflow, setOverflow] = useState(false);
  const [watching, setWatching] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<'phonePlaces.failed' | 'phonePlaces.limit' | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies(arrival): a changed choice is read again.
  useEffect(() => {
    if (!active || busy) return;
    let generation = 0;
    async function read() {
      const n = ++generation;
      const bound = app.reviewSession?.();
      const current = () =>
        n === generation && !pending.current && !!bound?.() && nav.isFocused?.() !== false;
      if (!current()) return;
      try {
        const presence = await app.call('presence', {});
        if (!current() || !presence.places) return;
        const { places, revision, source, settings, people, visits } = await app.call('presence.places', {
          action: 'read',
        });
        if (!current()) return;
        const next = { places, revision, source, settings };
        setConfig(next);
        if (setup) {
          if (configured(next) && source === 'none' && choice(box).read() !== joined) setOffer(true);
          if (source !== 'none') setOffer(false);
        }
        const location = homePhoneLocation(device);
        const target = await location.watched(box);
        if (!current()) return;
        if (target?.places) {
          // A restarted Home has forgotten its latest readings. History or device information
          // just enabled needs a new reading too, even if the person hasn't moved.
          const mine = people.find((row) => row.person === person);
          const missing =
            !mine?.place || (settings.device && !mine.device) || (settings.history && !visits.length);
          await syncPlaces(await engine(), { box, joined, person }, next, current, {
            renew: !!setup && missing && !!target.places.sent,
          });
        }
        if (setup && target && !target.places && (!presence.sharing || source === 'other'))
          await location.stop(box);
        if (setup || !current()) return;
        setWatching(!!target && (!target.places || source === 'this'));
        if (target || source === 'this') {
          const [permission, count] = await Promise.all([location.access(), (await engine()).overflow(box)]);
          if (!current()) return;
          setAccess(permission);
          setOverflow(count > 0);
          setWaiting(
            !target?.places?.sent ||
              target.places.sent.place !== target.places.seen?.place ||
              !people.some((row) => row.person === person && row.place),
          );
        }
      } catch {
        if (current() && !setup) setProblem('phonePlaces.failed');
      }
    }
    const update = () => void read();
    update();
    const focus = nav.addListener?.('focus', update);
    const off = app.onLive?.((event) => {
      if (
        event.type === 'read_again' ||
        (event.type === 'message' &&
          event.message.kind === 'changed' &&
          event.message.what.some((k) => k === 'presence' || k === 'people' || k === 'you'))
      )
        update();
    });
    return () => {
      generation++;
      off?.();
      focus?.();
    };
  }, [app, nav, box, joined, person, device, setup, active, busy, arrival]);

  if (!config || (setup && !offer)) return null;
  const skip = () => {
    try {
      choice(box).write(joined);
    } catch {}
    setOffer(false);
  };
  const change = async (enable: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setProblem(null);
    const bound = app.reviewSession?.();
    const current = () =>
      mounted.current && !!bound?.() && device.own.list().some((h) => h.box === box && h.joined === joined);
    try {
      const e = await engine();
      if (enable) {
        choice(box).write(joined);
        const allowed = await enablePlaces(app, member, config, homePhoneLocation(device).ask, e, current);
        setAccess(allowed);
        if (allowed !== 'always') return;
      } else {
        await e.stop(box);
        setWatching(false);
        if (current() && config.source === 'this')
          await app.call('presence.places', { action: 'source', enabled: false });
      }
      setOffer(false);
    } catch (error) {
      setProblem(error instanceof GeofenceLimitError ? 'phonePlaces.limit' : 'phonePlaces.failed');
    } finally {
      pending.current = false;
      setBusy(false);
      onChanged?.();
    }
  };
  const title = t('phonePlaces.title', { home: name });
  const ready = configured(config);
  const running = watching && config.source === 'this';
  const need = access !== null && access !== 'always';
  const body = (
    <View style={{ gap: 12, padding: setup ? 22 : 0 }} testID="phone-places">
      {setup ? (
        <Text size={20} weight={600}>
          {title}
        </Text>
      ) : null}
      <Text size={15} lh={1.4}>
        {t(config.settings.arrival ? 'phonePlaces.bodyArrival' : 'phonePlaces.body', { home: name })}
      </Text>
      {!ready ? <Text size={14}>{t('phonePlaces.missing')}</Text> : null}
      {config.source === 'other' ? <Text size={14}>{t('phonePlaces.other')}</Text> : null}
      {setup ? (
        <Tick label={t('phonePlaces.choice')} checked={auto} onChange={setAuto} disabled={busy} />
      ) : null}
      {ready && (!running || need) && auto ? <Text size={14}>{t('phonePlaces.permissions')}</Text> : null}
      {need ? (
        <>
          <Text size={14}>
            {t(
              access === 'services_off'
                ? 'phonePlaces.off'
                : access === 'unavailable'
                  ? 'phonePlaces.unavailable'
                  : 'phonePlaces.denied',
            )}
          </Text>
          <Button
            variant="secondary"
            label={t('phonePlaces.settings')}
            onPress={() => homePhoneLocation(device).openSettings()}
          />
        </>
      ) : null}
      {running && !need ? (
        <Text size={14}>{t(waiting ? 'phonePlaces.waiting' : 'phonePlaces.active')}</Text>
      ) : null}
      {overflow && running ? <Text size={14}>{t('phonePlaces.overflow')}</Text> : null}
      {problem ? (
        <Text size={14} accessibilityLiveRegion="polite">
          {t(problem)}
        </Text>
      ) : null}
      {ready && !running ? (
        <Button
          disabled={busy}
          label={t(setup ? 'phonePlaces.next' : 'phonePlaces.enable')}
          onPress={() => (auto ? void change(true) : skip())}
        />
      ) : null}
      {watching || config.source === 'this' ? (
        <Button
          disabled={busy}
          variant="secondary"
          label={t('phonePlaces.pause')}
          onPress={() => void change(false)}
        />
      ) : null}
      {setup ? (
        <Button variant="secondary" disabled={busy} label={t('phonePlaces.skip')} onPress={skip} />
      ) : null}
    </View>
  );
  return setup ? (
    <Sheet visible={offer} label={title} onClose={skip} dismissible={!busy}>
      {body}
    </Sheet>
  ) : (
    body
  );
}

/** A phone can pause even when Home is unreachable. Sync only updates an existing local watch. */
export function OfflinePlacesStop({ here }: { here: HomeBoxHere }) {
  const device = useHomeDevice();
  const { t } = useMobileT();
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { box } = here;
  const offline = here.state.phase !== 'open';
  useEffect(() => {
    if (!offline || !device || device.demo) return;
    let current = true;
    void homePhoneLocation(device)
      .watched(box)
      .then((target) => {
        if (current) setEnabled(!!target?.places);
      });
    return () => {
      current = false;
    };
  }, [device, box, offline]);
  if (!offline || !enabled || !device || device.demo) return null;
  return (
    <>
      <Text size={14}>{t('phonePlaces.offline')}</Text>
      <Button
        variant="secondary"
        disabled={busy}
        label={t('phonePlaces.pause')}
        onPress={() => {
          setBusy(true);
          void homePhoneLocation(device)
            .stop(box)
            .then(
              () => setEnabled(false),
              () => setFailed(true),
            )
            .finally(() => setBusy(false));
        }}
      />
      {failed ? <Text size={14}>{t('phonePlaces.failed')}</Text> : null}
    </>
  );
}
