/** Native location and one short, sealed phone session per update. Never put a fix in the query cache. */
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import {
  HOME_PRESENCE_LIVE_MINOR,
  type HomeAppApi,
  homeAppApi,
  homeConnectionOpening,
  type OwnHomeBox,
} from '@whombat/client/home-box-app';
import * as Location from 'expo-location';
import { Platform } from 'react-native';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { connectHomeBox } from '../homeBoxApp/scope';
import { deviceLocale } from '../i18n/locale';
import type { LiveNotice, LiveTarget } from './live';
import { askHomeLocation, HOME_LIVE_TASK, homeLocationAccess, within } from './phone';

export { askHomeLocation, homeLocationAccess };

export function enrollment(box: string): OwnHomeBox | undefined {
  const device = nativeHomeDevice();
  return device.demo ? undefined : device.own.list().find((home) => home.box === box);
}

export async function watch(notice: LiveNotice | null): Promise<void> {
  if (!notice) {
    if (await Location.hasStartedLocationUpdatesAsync(HOME_LIVE_TASK))
      await Location.stopLocationUpdatesAsync(HOME_LIVE_TASK);
    return;
  }
  await Location.startLocationUpdatesAsync(HOME_LIVE_TASK, {
    accuracy: Location.Accuracy.Balanced,
    mayShowUserSettingsDialog: false,
    // Android can provide a low-power update even at rest. iOS also wakes for significant moves.
    ...(Platform.OS === 'android'
      ? {
          timeInterval: 120_000,
          distanceInterval: 0,
          foregroundService: {
            notificationTitle: notice.title,
            notificationBody: notice.body,
            killServiceOnDestroy: false,
          },
        }
      : { distanceInterval: 50, showsBackgroundLocationIndicator: true, pausesUpdatesAutomatically: true }),
  });
}

export function currentPosition() {
  return within(
    Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
      mayShowUserSettingsDialog: false,
    }),
    15_000,
  );
}

type Fix = Pick<Location.LocationObject, 'coords' | 'timestamp'>;

/** Take only the newest usable fix from one OS delivery. Never replay a batch or replace its timestamps. */
export function newestFix(data: unknown): Fix | null {
  const locations = (data as { locations?: unknown } | null)?.locations;
  if (!Array.isArray(locations)) return null;
  let latest: Fix | null = null;
  for (const fix of locations as Fix[]) {
    if (!fix?.coords || !fresh(fix.timestamp)) continue;
    const { latitude, longitude, accuracy } = fix.coords;
    if (
      Number.isFinite(latitude) &&
      Math.abs(latitude) <= 90 &&
      Number.isFinite(longitude) &&
      Math.abs(longitude) <= 180 &&
      typeof accuracy === 'number' &&
      accuracy >= 0 &&
      accuracy <= 100_000 &&
      (!latest || fix.timestamp > latest.timestamp)
    )
      latest = fix;
  }
  return latest;
}

function fresh(timestamp: number): boolean {
  const age = Date.now() - timestamp;
  return Number.isFinite(timestamp) && age >= -60_000 && age <= 300_000;
}

/** The picker already removed the home from the list but still holds its open session. */
export async function clearHeld(api: HomeAppApi, person: string): Promise<boolean> {
  const current = api.reviewSession?.();
  if (!current) return false;
  const me = await within(api.call('me', {}), 4_000);
  if (!current() || me?.person !== person) return false;
  const presence = await within(api.call('presence', {}), 4_000);
  if (!current() || !presence?.liveLocation) return false;
  return !!(await within(api.call('presence.live', { action: 'clear' }), 4_000));
}

type Outcome = 'sent' | 'gone' | 'failed' | 'unavailable';

/** A null fix clears only this source. An old membership or another person's session must never send. */
export async function sendLive(
  target: LiveTarget,
  fix: Fix | null,
  current: () => boolean,
  options: { first?: boolean; forgotten?: OwnHomeBox } = {},
): Promise<Outcome> {
  const { box, person, joined } = target;
  const device = nativeHomeDevice();
  if (device.demo) return 'gone';
  const own = device.own as typeof device.own & { ready?: Promise<void> };
  // A locked iPhone can keep the keys unavailable. Drop the fix if they aren't ready in time.
  if (
    own.ready &&
    !(await within(
      own.ready.then(() => true),
      3_000,
    ))
  )
    return 'failed';
  const home = options.forgotten ?? enrollment(box);
  if (!home || home.box !== box || home.joined !== joined) return 'gone';
  const [entry] = homeBoxEntries({ own: [home], app: 'phone' });
  if (!entry || !current()) return 'failed';
  const connection = connectHomeBox(box, device, { current: { entry, locale: deviceLocale() } });
  try {
    const opening = homeConnectionOpening(connection)();
    if (opening) await within(opening, 12_000);
    const state = connection.state();
    if (state.phase === 'refused' || (state.phase === 'closed' && state.why === 'removed')) return 'gone';
    const session = connection.session();
    if (state.phase !== 'open' || !session) return 'failed';
    const bound = homeAppApi(() => connection.session()).reviewSession?.();
    const open = session.state();
    if (!bound || open.state !== 'open' || session.box !== box || open.you.person !== person) return 'gone';
    if (open.api.major !== 2 || open.api.minor < HOME_PRESENCE_LIVE_MINOR) return 'unavailable';
    const allowed = () => current() && bound() && (!fix || enrollment(box)?.joined === joined);
    if (!allowed()) return 'failed';
    const presence = await within(session.call('presence', {}), 5_000);
    if (!presence || !allowed()) return 'failed';
    if (presence.liveLocation !== true) return 'unavailable';
    // Starting again, including after an offline stop, must not inherit an earlier audience.
    if (!fix || options.first) {
      const cleared = await within(session.call('presence.live', { action: 'clear' }), 5_000);
      if (!cleared) return 'failed';
      if (!fix) return 'sent';
    }
    if (!allowed() || !fresh(fix.timestamp)) return 'failed';
    const { latitude, longitude, accuracy } = fix.coords;
    if (accuracy === null) return 'failed';
    const reported = await within(
      session.call('presence.live', {
        action: 'report',
        at: new Date(fix.timestamp).toISOString(),
        point: { latitude, longitude, accuracyM: accuracy },
      }),
      5_000,
    );
    return reported ? 'sent' : 'failed';
  } finally {
    connection.close();
  }
}
