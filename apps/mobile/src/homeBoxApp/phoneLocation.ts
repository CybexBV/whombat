/**
 * “Use this phone's location” for a home (Home API 2.8): the circle the phone watches around it, the phone's permission
 * and what forgetting the home stops. On the phone that is its own geofencing and the small file of the homes it
 * watches (`homePresence/`); the location module loads only when something asks, so a page that never uses it doesn't
 * load it. The demo's made-up homes get the same circles in memory: the demo never reads the phone's file, asks for its
 * location or starts its geofencing, and a restart forgets what it watched.
 */
import {
  createGeofenceEngine,
  type GeofenceCentre,
  type GeofenceTarget,
  readGeofenceTargets,
} from '@whombat/client/home-box-app';
import { HOME_GEOFENCE_FILE } from '../homePresence/file';
import type { HomeLocationAccess } from '../homePresence/phone';
import { documentTextFile } from '../managed/expoStores';
import type { HomeDevice } from './device';

export type { HomeLocationAccess };

export interface HomePhoneLocation {
  /** The circle this phone watches around the home; null when it watches none. */
  watched(box: string): Promise<GeofenceTarget | null>;
  /** What the phone lets the app do with its location now. */
  access(): Promise<HomeLocationAccess>;
  /** Asks the person to let the app use the phone's location, also in the background. */
  ask(): Promise<HomeLocationAccess>;
  /** The phone's settings for the app's location. */
  openSettings(): void;
  /** Starts (or moves) watching the home; more homes than the phone may watch is a `GeofenceLimitError`. */
  start(box: string, centre: GeofenceCentre, radiusM?: number): Promise<GeofenceTarget>;
  /** Stops watching the home. */
  stop(box: string): Promise<void>;
}

/** The location for this device's homes: the phone's own, or memory for the demo's made-up homes. */
export function homePhoneLocation(device: Pick<HomeDevice, 'demo'> | null): HomePhoneLocation {
  if (!device?.demo) return ON_THE_PHONE;
  let kept = demoLocations.get(device);
  if (!kept) {
    kept = demoLocation();
    demoLocations.set(device, kept);
  }
  return kept;
}

/* The phone's own ------------------------------------------------------------------------------------------------- */

const engine = async () => (await import('../homePresence/runtime')).homeGeofence();

const ON_THE_PHONE: HomePhoneLocation = {
  async watched(box) {
    // Read from the file itself: only a phone that watches a home loads the location module to look.
    try {
      return (
        readGeofenceTargets(documentTextFile(HOME_GEOFENCE_FILE).read()).find((t) => t.box === box) ?? null
      );
    } catch {
      return null;
    }
  },
  access: async () => (await import('../homePresence/phone')).homeLocationAccess(),
  ask: async () => (await import('../homePresence/phone')).askHomeLocation(),
  openSettings: () =>
    void import('../homePresence/phone').then(
      (phone) => phone.openHomeLocationSettings(),
      () => {},
    ),
  start: async (box, centre, radiusM) => (await engine()).start(box, centre, radiusM),
  stop: async (box) => (await engine()).stop(box),
};

/* The demo's ------------------------------------------------------------------------------------------------------ */

/** Each demo phone's circles, for as long as the app runs. */
const demoLocations = new WeakMap<object, HomePhoneLocation>();

/**
 * The demo phone's circles in memory, kept as the phone's own engine keeps them (its radii, its limit on homes). The
 * demo phone lets the app use its location and never takes a position, so nothing is ever due to tell a home.
 */
function demoLocation(): HomePhoneLocation {
  let targets: GeofenceTarget[] = [];
  const memory = createGeofenceEngine({
    store: {
      read: async () => targets,
      write: async (next) => {
        targets = next;
      },
    },
    os: { watch: async () => {} },
    send: async () => 'failed',
  });
  return {
    watched: async (box) => targets.find((t) => t.box === box) ?? null,
    access: async () => 'always',
    ask: async () => 'always',
    openSettings: () => {},
    start: (box, centre, radiusM) => memory.start(box, centre, radiusM),
    stop: (box) => memory.stop(box),
  };
}
