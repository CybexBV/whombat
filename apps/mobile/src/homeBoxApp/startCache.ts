/**
 * Encrypted at-rest start-page snapshot storage for Whombat Home on the phone.
 *
 * Uses the phone's `SecureBox` (ChaCha20-Poly1305 under the Keychain/Keystore-held 256-bit key, hashed filenames,
 * scope-bound AAD). Stores only the allowlisted start-screen snapshot (`dashboards`, start `dashboard` page 1,
 * `overview`, `pause`, `mode`, `presence`, `favourites`), never settings, people, invites, or credentials.
 * Wiped immediately on sign-out (`SecureBox.wipe`), refusal, removal, or forget.
 */
import type { QueryClient } from '@tanstack/react-query';
import {
  extractHomeStartSnapshot,
  HOME_START_CACHE_MAX_CHARS,
  type HomeApiVersion,
  type HomeStartSnapshot,
  readHomeStartSnapshot,
} from '@whombat/client/home-box-app';
import type { SecureBox } from '../data/secureBox';

const SNAPSHOT_NAME = 'start';
const scopeOf = (box: string) => `home:${box}`;

let overrideBox: SecureBox | null = null;
const wipeCallbacks = new Set<() => void>();
let wipeWired = false;

function getBox(): SecureBox | null {
  if (overrideBox) return overrideBox;
  try {
    // Loaded lazily so Node tests with an injected SecureBox never pull in native expo-crypto / expo-secure-store.
    const { deviceBox } = require('../data/secureBoxNative') as typeof import('../data/secureBoxNative');
    const b = deviceBox();
    if (!wipeWired) {
      wipeWired = true;
      b.onWipe(() => {
        for (const cb of [...wipeCallbacks]) cb();
      });
    }
    return b;
  } catch {
    return null;
  }
}

/** Test hook to supply an in-memory `SecureBox` without touching native Expo file/keystore modules. */
export function setHomeStartSecureBoxForTests(box: SecureBox | null): void {
  overrideBox = box;
  if (box) {
    box.onWipe(() => {
      for (const cb of [...wipeCallbacks]) cb();
    });
  }
}

/** Registers a callback invoked synchronously when the device's encrypted cache is wiped (e.g. sign-out). */
export function onHomeStartCacheWipe(listener: () => void): () => void {
  wipeCallbacks.add(listener);
  // Ensure the underlying SecureBox wipe hook is wired if available.
  getBox();
  return () => {
    wipeCallbacks.delete(listener);
  };
}

/** Starts reading and decrypting a Home box's start snapshot ahead of navigation. */
export function prefetchHomeStartSnapshot(box: string): void {
  if (!box) return;
  try {
    getBox()?.prefetch(scopeOf(box), SNAPSHOT_NAME);
  } catch {
    // Best-effort prefetch only.
  }
}

/** Loads and validates a Home box's encrypted start snapshot, deleting expired or malformed entries. */
export async function loadHomeStartSnapshot(
  box: string,
  nowMs = Date.now(),
): Promise<HomeStartSnapshot | null> {
  if (!box) return null;
  const secure = getBox();
  if (!secure) return null;
  try {
    const raw = await secure.load<unknown>(scopeOf(box), SNAPSHOT_NAME);
    if (raw === null) return null;
    const valid = readHomeStartSnapshot(raw, box, nowMs);
    if (!valid) {
      void secure.remove(scopeOf(box), SNAPSHOT_NAME).catch(() => {});
      return null;
    }
    return valid;
  } catch {
    return null;
  }
}

/** Persists the current live start-screen queries encrypted to disk when within the size cap. */
export async function saveHomeStartSnapshot(
  box: string,
  qc: QueryClient,
  options: { api?: HomeApiVersion; nowMs?: number } = {},
): Promise<void> {
  if (!box) return;
  const secure = getBox();
  if (!secure) return;
  const snapshot = extractHomeStartSnapshot(qc, box, options);
  if (!snapshot) return;
  const json = JSON.stringify(snapshot);
  if (json.length > HOME_START_CACHE_MAX_CHARS) return;
  try {
    await secure.saveJson(scopeOf(box), SNAPSHOT_NAME, json);
  } catch {
    // Non-fatal: next live update will try again.
  }
}

/** Deletes a single Home box's encrypted start snapshot immediately (refusal, removal, or forget). */
export async function clearHomeStartSnapshot(box: string): Promise<void> {
  if (!box) return;
  const secure = getBox();
  if (!secure) return;
  try {
    await secure.remove(scopeOf(box), SNAPSHOT_NAME);
  } catch {
    // Already absent or keystore unavailable.
  }
}
