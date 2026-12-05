/**
 * The engine as the app runs it: the houses in their file, reports over the open app's connection or a short session
 * of their own, and the phone's own geofencing. One engine per app process, shared by the screens and the background
 * tasks, made the first time something needs it.
 */
import { AppState, Platform } from 'react-native';
import { documentTextFile } from '../managed/expoStores';
import type { PresenceHere, PresencePhone } from './context';
import { createPresenceEngine, type PresenceEngine } from './engine';
import { createPresenceKeyStore } from './keys';
import { openPresenceLink } from './open';
import { askPresenceAccess, openPresenceSettings, phonePresenceOs, presenceAccess } from './phone';
import { createPresenceSender } from './send';
import { filePresenceStore, PRESENCE_FILE } from './store';

let engine: PresenceEngine | null = null;

export function presenceEngine(): PresenceEngine {
  if (engine) return engine;
  const keys = createPresenceKeyStore();
  engine = createPresenceEngine({
    store: filePresenceStore(documentTextFile(PRESENCE_FILE)),
    // Only an iPhone can't read its own key while locked: only there does the box get a presence-only key.
    sender: createPresenceSender({ open: openPresenceLink, ...(Platform.OS === 'ios' && { keys }) }),
    os: phonePresenceOs,
    keys,
  });
  return engine;
}

let upkeep: (() => void) | null = null;

/**
 * While the signed-in app runs: the circles are watched again at start (after an update or a reboot), and each time
 * the app comes to the foreground what waits goes out and an old report is renewed. The open Whombat's own connection
 * flushes again when it opens (`ApplianceRoot`), so the first look waits for it instead of racing it.
 */
export function startPresenceUpkeep(): () => void {
  if (upkeep) return upkeep;
  const e = presenceEngine();
  void e.rearm();
  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'active') void e.flush();
  });
  upkeep = () => {
    sub.remove();
    upkeep = null;
  };
  return upkeep;
}

/** The switch's phone for the open Whombat: this phone's location and the one engine. */
export function managedPresencePhone(here: PresenceHere): PresencePhone {
  return {
    here,
    access: presenceAccess,
    ask: askPresenceAccess,
    openSettings: openPresenceSettings,
    engine: presenceEngine(),
  };
}

/**
 * This phone forgets a Whombat (`device`) or every one (signed out, set up again): it stops watching their houses at
 * once rather than at the next crossing. The box can't be told without a session; it shows Unknown after a while.
 */
export async function forgetPresence(device?: string): Promise<void> {
  const e = presenceEngine();
  if (device === undefined) return e.stopAll();
  for (const target of await e.targets()) {
    if (target.device === device) await e.stop(target.key);
  }
}
