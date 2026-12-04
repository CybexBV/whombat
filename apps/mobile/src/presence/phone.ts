/**
 * The phone's own location for Home or Away (expo-location, expo-task-manager, expo-background-task): what it allows,
 * one fix when the engine needs a look, the two circles per house its geofencing watches, and a background wake now and
 * then for renewals. iPhone and Android both watch the circles only with location allowed “Always”; iPhone wakes a
 * closed app for a crossing, Android runs the task without the app open. A fix never leaves the phone.
 */
import * as BackgroundTask from 'expo-background-task';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Linking, Platform } from 'react-native';
import type { PresenceOs } from './engine';
import { PRESENCE_FIX_MAX_AGE_MS, type PresenceAccess, type PresenceRegion } from './model';

export const PRESENCE_GEOFENCE_TASK = 'whombat.presence.geofence';
export const PRESENCE_RENEW_TASK = 'whombat.presence.renew';

/** The background wake for renewals asks for at least this many minutes between runs; the phone picks when. */
const RENEW_EVERY_MINUTES = 60;
/** A fix the phone has to look for itself is given up after this long. */
const FIX_TIMEOUT_MS = 8_000;
/** A fix rougher than this is no use for a house's circle. */
const FIX_GOOD_ENOUGH_M = 200;

export async function presenceAccess(): Promise<PresenceAccess> {
  try {
    if (!(await TaskManager.isAvailableAsync())) return 'unavailable';
    if (!(await Location.hasServicesEnabledAsync())) return 'services_off';
    const fg = await Location.getForegroundPermissionsAsync();
    if (fg.status !== 'granted') return fg.canAskAgain ? 'ask' : 'denied';
    if (Platform.OS === 'android' && fg.android?.accuracy === 'coarse') return 'approximate';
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
export async function askPresenceAccess(): Promise<PresenceAccess> {
  let access = await presenceAccess();
  if (access === 'ask') {
    await Location.requestForegroundPermissionsAsync().catch(() => null);
    access = await presenceAccess();
  }
  if (access === 'while_using') {
    await Location.requestBackgroundPermissionsAsync().catch(() => null);
    access = await presenceAccess();
  }
  return access;
}

/** The phone's settings for this app, where location is changed after a refusal. */
export function openPresenceSettings(): void {
  void Linking.openSettings().catch(() => {});
}

function timeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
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

async function presenceFix() {
  const recent = await Location.getLastKnownPositionAsync({
    maxAge: PRESENCE_FIX_MAX_AGE_MS,
    requiredAccuracy: FIX_GOOD_ENOUGH_M,
  }).catch(() => null);
  const position =
    recent ??
    (await timeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      FIX_TIMEOUT_MS,
    ));
  if (!position) return null;
  return {
    lat: position.coords.latitude,
    lon: position.coords.longitude,
    accuracyM: position.coords.accuracy ?? null,
  };
}

async function watchRegions(regions: PresenceRegion[]): Promise<void> {
  if (regions.length > 0) {
    // Without “Always” the phone refuses: the engine reports while the app is open instead.
    await Location.startGeofencingAsync(PRESENCE_GEOFENCE_TASK, regions).catch(() => {});
    return;
  }
  const started = await Location.hasStartedGeofencingAsync(PRESENCE_GEOFENCE_TASK).catch(() => false);
  if (started) await Location.stopGeofencingAsync(PRESENCE_GEOFENCE_TASK).catch(() => {});
}

async function renewals(on: boolean): Promise<void> {
  const registered = await TaskManager.isTaskRegisteredAsync(PRESENCE_RENEW_TASK).catch(() => false);
  if (on && !registered) {
    await BackgroundTask.registerTaskAsync(PRESENCE_RENEW_TASK, { minimumInterval: RENEW_EVERY_MINUTES });
  } else if (!on && registered) {
    await BackgroundTask.unregisterTaskAsync(PRESENCE_RENEW_TASK);
  }
}

export const phonePresenceOs: PresenceOs = {
  access: presenceAccess,
  fix: presenceFix,
  watch: watchRegions,
  renewals,
};

/** What a geofencing task's data says, in the engine's words (null for anything else). */
export function presenceRegionEventOf(data: unknown): { identifier: string; event: 'enter' | 'exit' } | null {
  const d = data as { eventType?: unknown; region?: { identifier?: unknown } } | null;
  const identifier = d?.region?.identifier;
  if (typeof identifier !== 'string') return null;
  if (d?.eventType === Location.GeofencingEventType.Enter) return { identifier, event: 'enter' };
  if (d?.eventType === Location.GeofencingEventType.Exit) return { identifier, event: 'exit' };
  return null;
}
