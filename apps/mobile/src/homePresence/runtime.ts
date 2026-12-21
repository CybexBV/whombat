/**
 * Who's home from this phone as the app runs it: the homes in a small file, the phone's own geofencing, and each report
 * sent in the person's own sealed session with that Home box, opened for it when no page holds one. One engine per app
 * process, shared by the screens and the background task, made the first time something needs it.
 *
 * The file holds each home's circle, what was last seen and sent, and the times of a trip home, never where the phone
 * was. It isn't in the keystore, so a crossing that wakes a locked phone can still note what it saw. The person's key
 * for Home is (an iPhone can't read it while locked): a report that can't go then waits, and goes when the app next
 * comes to the foreground.
 */
import { type HomeBoxEntry, homeBoxEntries } from '@whombat/client/home-box/v2';
import {
  createGeofenceEngine,
  type GeofenceArrivalSend,
  type GeofenceEngine,
  type GeofencePlaceSend,
  type GeofenceSend,
  HOME_ARRIVAL_MINOR,
  HOME_PLACES_MINOR,
  type HomeAppApi,
  homeAppApi,
  readGeofenceTargets,
  writeGeofenceTargets,
} from '@whombat/client/home-box-app';
import { AppState } from 'react-native';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { connectHomeBox } from '../homeBoxApp/scope';
import { deviceLocale } from '../i18n/locale';
import { documentTextFile } from '../managed/expoStores';
import { HOME_GEOFENCE_FILE } from './file';
import { within as bounded, homeLocationAccess, phoneGeofenceOs } from './phone';

/** How long a report waits for the session to open before it waits for the next chance instead. */
const OPEN_WAIT_MS = 20_000;
/**
 * How long a report waits for the phone's list of Home boxes. A locked iPhone doesn't give it until the app comes to
 * the front; waiting longer would hold every later crossing until the phone ends the background run.
 */
export const OWN_READ_WAIT_MS = 3_000;

/** True when `ready` settles within `ms`. */
function within(ready: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void ready.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

/** Sends one report in a session of its own (the demo's made-up Home box answers in its own). */
type Result = 'sent' | 'not_sharing' | 'failed';
async function sessionFor<T = never>(
  box: string,
  deliver: (app: HomeAppApi, person: string, minor: number) => Promise<Result | T>,
): Promise<Result | T> {
  const device = nativeHomeDevice();
  const own = device.own as typeof device.own & { ready?: Promise<void> };
  // Not readable now (a locked phone): the report goes at the next chance, and the queue moves on.
  if (own.ready && !(await within(own.ready, OWN_READ_WAIT_MS))) return 'failed';
  const entry: HomeBoxEntry | null =
    device.demo?.app.box === box
      ? device.demo.app.entry()
      : (homeBoxEntries({ own: own.list(), app: 'phone' }).find((e) => e.box === box) ?? null);
  // The phone no longer has this home: nothing more goes there.
  if (!entry) return 'not_sharing';
  const connection = connectHomeBox(box, device, {
    current: { entry, locale: deviceLocale() },
  });
  try {
    const opened = await new Promise<'open' | 'gone' | 'not_yet'>((resolve) => {
      let off = () => {};
      const settle = (v: 'open' | 'gone' | 'not_yet') => {
        clearTimeout(timer);
        off();
        resolve(v);
      };
      const timer = setTimeout(() => settle('not_yet'), OPEN_WAIT_MS);
      const check = () => {
        const s = connection.state();
        if (s.phase === 'open') settle('open');
        else if (s.phase === 'closed' && s.why === 'removed') settle('gone');
      };
      off = connection.subscribe(check);
      check();
    });
    if (opened === 'gone') return 'not_sharing';
    if (opened !== 'open') return 'failed';
    const state = connection.state();
    if (state.phase !== 'open') return 'failed';
    return await deliver(
      homeAppApi(() => connection.session()),
      state.you.person,
      state.api.minor,
    );
  } catch {
    return 'failed';
  } finally {
    connection.close();
  }
}

const send: GeofenceSend = (box, report) =>
  sessionFor(box, async (app) => {
    const out = await app.call('presence.report', report);
    return out.sharing ? 'sent' : 'not_sharing';
  });

const sendPlace: GeofencePlaceSend = (box, plan, match, current) =>
  sessionFor<{ arrival: boolean }>(box, async (app, person, minor) => {
    const device = nativeHomeDevice();
    const bound = app.reviewSession?.();
    const enrolled = () => device.own.list().some((h) => h.box === box && h.joined === plan.joined);
    if (!bound || person !== plan.person || !enrolled() || minor < HOME_PLACES_MINOR) return 'not_sharing';
    if (!current() || (await homeLocationAccess()) !== 'always') return 'failed';
    const config = await bounded(app.call('presence.places', { action: 'read' }), 5000);
    if (!config || !current() || !bound() || !enrolled()) return 'failed';
    if (config.source !== 'this' || !config.settings.sharing) return 'not_sharing';
    if (config.revision !== plan.revision || Date.now() - match.at > 300_000) return 'failed';
    const out = await bounded(
      app.call('presence.places', {
        action: 'report',
        place: match.place,
        at: new Date(match.at).toISOString(),
        revision: plan.revision,
        ...(config.settings.device && { device: device.phoneName().slice(0, 40) }),
      }),
      5000,
    );
    if (!out) return 'failed';
    return out.source === 'this' ? { arrival: config.settings.arrival === true } : 'not_sharing';
  });

const sendArrival: GeofenceArrivalSend = async (box, plan, minutes, current) => {
  let off = false;
  const result = await sessionFor(box, async (app, person, minor) => {
    if (person !== plan.person || minor < HOME_ARRIVAL_MINOR) {
      off = true;
      return 'failed';
    }
    const bound = app.reviewSession?.();
    if (!bound || !current()) return 'failed';
    const config = await bounded(app.call('presence.places', { action: 'read' }), 5000);
    if (!config || !current() || !bound()) return 'failed';
    off = config.source !== 'this' || !config.settings.arrival;
    if (off || config.revision !== plan.revision) return 'failed';
    const out = await bounded(
      app.call('presence.places', {
        action: 'arrival',
        at: new Date().toISOString(),
        revision: plan.revision,
        minutes,
      }),
      5000,
    );
    return out ? 'sent' : 'failed';
  });
  return off || result === 'not_sharing' ? 'off' : result === 'sent' ? 'sent' : 'failed';
};

let engine: GeofenceEngine | null = null;

export function homeGeofence(): GeofenceEngine {
  if (engine) return engine;
  const file = documentTextFile(HOME_GEOFENCE_FILE);
  engine = createGeofenceEngine({
    store: {
      read: async () => readGeofenceTargets(file.read()),
      write: async (targets) => {
        if (targets.length === 0) file.remove();
        else file.write(writeGeofenceTargets(targets));
      },
    },
    os: phoneGeofenceOs,
    send,
    sendPlace,
    sendArrival,
  });
  return engine;
}

let upkeep: (() => void) | null = null;

/**
 * While the app runs: the circles are watched again at start (after an update or a restart), and each time the app
 * comes to the foreground what waits goes out and an old report is said again.
 */
export function startHomePresenceUpkeep(): () => void {
  if (upkeep) return upkeep;
  const e = homeGeofence();
  // Only flush all Homes at startup when the app launched in the foreground; on a cold background geofence wake,
  // flushing unrelated unreachable Homes would burn the short OS background window ahead of the triggering crossing.
  void e
    .rearm()
    .catch(() => {})
    .then(() => {
      if (AppState.currentState === 'active') return e.flush().catch(() => {});
    });
  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'active') void e.flush().catch(() => {});
  });
  // A phone left open at one place may go all day without crossing a circle.
  const timer = setInterval(() => {
    if (AppState.currentState === 'active') void e.flush().catch(() => {});
  }, 60 * 60_000);
  upkeep = () => {
    clearInterval(timer);
    sub.remove();
    upkeep = null;
  };
  return upkeep;
}
