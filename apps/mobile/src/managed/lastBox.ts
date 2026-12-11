/**
 * The box used last on this phone (docs/decisions/multi-box.md), a Whombat or a home, kept across restarts beside the
 * Whombats' registry in its file: the app starts there, and someone with only homes starts in their home. A home's pages
 * set it when they open; a Whombat that opens sets it back to the registry's own record of the Whombat used last.
 */
import {
  type LastBox,
  readLastBox,
  type SyncStorage,
  sameLastBox,
  writeLastBox,
} from '@whombat/client/managed';

const KEY = 'whombat.last-box';

let kept: SyncStorage | null = null;

/** Where the record lives: the app's registry file, given once at start (none in the demo world and the tests). */
export function keepPhoneLastBoxIn(storage: SyncStorage): void {
  kept = storage;
}

export function readPhoneLastBox(storage: SyncStorage | null = kept): LastBox | null {
  try {
    const raw = storage?.getItem(KEY);
    return raw ? readLastBox(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** A home's pages opened (`home`), or a Whombat did (null: the registry says which). */
export function notePhoneLastBox(last: LastBox | null, storage: SyncStorage | null = kept): void {
  if (!storage || sameLastBox(readPhoneLastBox(storage), last)) return;
  try {
    if (last) storage.setItem(KEY, writeLastBox(last));
    else storage.removeItem(KEY);
  } catch {
    // The app opens as it did before.
  }
}
