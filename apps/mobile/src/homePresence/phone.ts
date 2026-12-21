/**
 * The phone's own location for who's home on a Whombat Home (expo-location, expo-task-manager): what it allows, one
 * position when a home is turned on, and the circles its geofencing watches. iPhone and Android both watch the circles
 * only with location allowed “Always”; iPhone wakes a closed app for a crossing, Android runs the task without the app
 * open. A position taken for the circles never leaves the phone. Live location is a separate choice.
 */
import type { GeofenceFix, GeofenceOs, GeofenceRegion } from '@whombat/client/home-box-app';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Linking, Platform } from 'react-native';

export const HOME_GEOFENCE_TASK = 'whombat.home.geofence';
export const HOME_LIVE_TASK = 'whombat.home.live-location';

/** What the phone allows: `always` is what the circles need. */
export type HomeLocationAccess =
  | 'always'
  | 'while_using'
  | 'ask'
  | 'denied'
  | 'approximate'
  | 'services_off'
  | 'unavailable';

/** A position the phone has to look for itself is given up after this long. */
const FIX_TIMEOUT_MS = 8_000;

export async function homeLocationAccess(): Promise<HomeLocationAccess> {
  try {
    if (!(await TaskManager.isAvailableAsync())) return 'unavailable';
    if (!(await Location.hasServicesEnabledAsync())) return 'services_off';
    const fg = await Location.getForegroundPermissionsAsync();
    if (fg.status !== 'granted') return fg.canAskAgain ? 'ask' : 'denied';
    // Approximate only (Android's coarse, iPhone's Precise Location off): too rough for a home's circle.
    if (fg.android?.accuracy === 'coarse' || fg.ios?.accuracy === 'reduced') return 'approximate';
    const bg = await Location.getBackgroundPermissionsAsync();
    return bg.status === 'granted' ? 'always' : 'while_using';
  } catch {
    return 'unavailable';
  }
}

/**
 * Asks as the phone wants it: “While using the app” first, then “Always” (iPhone asks to change it; Android opens its
 * location page for “Allow all the time”). Returns what the phone allows afterwards.
 */
export async function askHomeLocation(): Promise<HomeLocationAccess> {
  let access = await homeLocationAccess();
  if (access === 'ask') {
    await Location.requestForegroundPermissionsAsync().catch(() => null);
    access = await homeLocationAccess();
  }
  if (access === 'while_using') {
    await Location.requestBackgroundPermissionsAsync().catch(() => null);
    access = await homeLocationAccess();
  }
  return access;
}

/** The phone's settings for this app, where location is changed after a refusal. */
export function openHomeLocationSettings(): void {
  void Linking.openSettings().catch(() => {});
}

export function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

async function fix(): Promise<GeofenceFix | null> {
  if ((await homeLocationAccess()) !== 'always') return null;
  const position = await within(
    Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
      mayShowUserSettingsDialog: false,
    }),
    FIX_TIMEOUT_MS,
  );
  if (!position || !Number.isFinite(position.timestamp) || Math.abs(Date.now() - position.timestamp) > 60_000)
    return null;
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracyM: position.coords.accuracy ?? null,
  };
}

async function watch(regions: GeofenceRegion[]): Promise<void> {
  if (regions.length > 0) {
    // Let OS registration failures propagate so the UI never shows location watching as enabled when it is not.
    await Location.startGeofencingAsync(HOME_GEOFENCE_TASK, regions);
    return;
  }
  const started = await Location.hasStartedGeofencingAsync(HOME_GEOFENCE_TASK).catch(() => false);
  if (started) await Location.stopGeofencingAsync(HOME_GEOFENCE_TASK).catch(() => {});
}

export const phoneGeofenceOs: GeofenceOs = { watch, fix, regionLimit: Platform.OS === 'android' ? 100 : 20 };

/** What a geofencing task's data says (null for anything else). */
export function homeGeofenceEventOf(
  data: unknown,
): { identifier: string; crossing: 'enter' | 'exit' } | null {
  const d = data as { eventType?: unknown; region?: { identifier?: unknown } } | null;
  const identifier = d?.region?.identifier;
  if (typeof identifier !== 'string') return null;
  if (d?.eventType === Location.GeofencingEventType.Enter) return { identifier, crossing: 'enter' };
  if (d?.eventType === Location.GeofencingEventType.Exit) return { identifier, crossing: 'exit' };
  return null;
}
