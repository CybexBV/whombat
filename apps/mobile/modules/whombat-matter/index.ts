/**
 * `whombat-matter` — a new Matter device, set up with the phone for the Home box. Most new devices are first reached
 * over Bluetooth, which the Home box doesn't have. The phone's own system does that part with its own screens (Google
 * Play services on Android, MatterSupport on the iPhone): it scans the device's code, puts it on the home's Wi-Fi or
 * Thread and opens it once more for another controller. That gives a new, one-time pairing code, which goes to the
 * Home box in the person's own session.
 *
 * The code never leaves this file but to `add`: no log, no store, no screen. Without the native module (Whombat's own
 * app, tests, a build from before it) `phoneMatterStatus` says `unavailable` and the app shows only the code field.
 */
import { requireOptionalNativeModule } from 'expo';
import { AppRegistry, Platform } from 'react-native';
import { browseServices } from '../whombat-lan';
import {
  MATTER_COMMISSIONABLE,
  type MatterWindow,
  openedDevice,
  type PhoneStop,
  pairingCode,
  phoneStopOf,
} from './pairing';

export type { PhoneStop } from './pairing';

/** `update`: Google Play services on this phone is too old for it. */
export type PhoneMatterStatus = 'ready' | 'update' | 'unavailable';

/** iOS gives the code itself, Android what it is made of. */
type NativeWindow = { attempt: string } & ({ code: string } | MatterWindow);

interface NativeEnd {
  /** The system's own screens say it is done. */
  done: boolean;
  status?: number | null;
  name?: string | null;
}

interface NativeWhombatMatter {
  status(): Promise<string>;
  start(attempt: string, home: string): Promise<NativeEnd>;
  answer(attempt: string, added: boolean): Promise<void>;
  cancel(attempt: string): Promise<void>;
  addListener(event: 'onWindow', listener: (window: NativeWindow) => void): { remove(): void };
}

const native = () => requireOptionalNativeModule<NativeWhombatMatter>('WhombatMatter');

export async function phoneMatterStatus(): Promise<PhoneMatterStatus> {
  try {
    const status = await native()?.status();
    return status === 'ready' || status === 'update' ? status : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export type PhoneMatterEnd =
  /** The Home box has it. `name` is what the person called it in the phone's own screens. */
  | { end: 'added'; name: string | null }
  /** The Home box got the code and refused; `add`'s caller knows why. */
  | { end: 'refused' }
  /** The device is on the network, but its code couldn't be made for the Home box. */
  | { end: 'not_shared' }
  /** The phone's own setup stopped first. */
  | { end: 'stopped'; why: PhoneStop }
  | { end: 'unavailable' };

/** How often and how long the phone looks for the device on the network once it is on it. */
const LOOK = { times: 6, forMs: 4000 };

/**
 * Sets one new device up. `add` gives the code to the Home box and says whether it has the device; the phone's own
 * screens wait for that. Resolves when those screens are closed.
 */
export async function setUpWithPhone({
  home,
  add,
  look = LOOK,
}: {
  home: string;
  add: (code: string) => Promise<boolean>;
  look?: { times: number; forMs: number };
}): Promise<PhoneMatterEnd> {
  const module = native();
  if (!module) return { end: 'unavailable' };
  const attempt = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let result: 'added' | 'refused' | 'not_shared' | null = null;
  const share = async (window: NativeWindow) => {
    try {
      const code = 'code' in window ? window.code : await codeOf(window, look);
      if (!code) result = 'not_shared';
      else result = (await add(code)) ? 'added' : 'refused';
    } catch {
      result = 'refused';
    }
    await module.answer(attempt, result === 'added').catch(() => {});
  };
  // One at a time, and none after it was added: the system may open the device again when the first try failed.
  let sharing: Promise<void> = Promise.resolve();
  const sub = module.addListener('onWindow', (window) => {
    if (window.attempt !== attempt) return;
    sharing = sharing.then(() => (result === 'added' ? undefined : share(window)));
  });
  const awake = keepAwake();
  try {
    const end = await module.start(attempt, home);
    // The person can close the system's screens while the Home box is still adding the device: it goes on.
    await sharing;
    if (result === 'added') return { end: 'added', name: end.name?.trim() || null };
    if (result) return { end: result };
    // iOS gives no reason, also when it closed without passing a device on.
    return { end: 'stopped', why: end.done ? 'cancelled' : phoneStopOf(end.status) };
  } catch {
    return result === 'added' ? { end: 'added', name: null } : { end: 'unavailable' };
  } finally {
    sub.remove();
    awake();
  }
}

/** Android's code for the Home box: looks for the device on the network until it is there. */
async function codeOf(window: MatterWindow, look: { times: number; forMs: number }): Promise<string | null> {
  for (let n = 1; n <= look.times; n++) {
    const services = await browseServices(MATTER_COMMISSIONABLE, look.forMs);
    const device = openedDevice(window, services, n === look.times);
    if (device) return pairingCode(window, device);
  }
  return null;
}

/* Android stops an app's timers while Google's screens are in front of it. The native side starts this task to keep
 * them; it ends with the attempt. */
const awakeUntil = new Set<() => void>();
let holds = 0;
let registered = false;
function keepAwake(): () => void {
  if (!registered && Platform.OS === 'android')
    AppRegistry.registerHeadlessTask('WhombatMatterAwake', () => async () => {
      if (holds > 0) await new Promise<void>((resolve) => awakeUntil.add(resolve));
    });
  registered = true;
  holds += 1;
  return () => {
    holds -= 1;
    if (holds > 0) return;
    for (const resolve of awakeUntil) resolve();
    awakeUntil.clear();
  };
}
