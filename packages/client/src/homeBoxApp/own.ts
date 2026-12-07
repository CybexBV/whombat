/**
 * The Home boxes a device joined itself, and its own key for Home (docs/decisions/home.md). Each platform keeps them
 * where it keeps its keys: the browser in IndexedDB, the phone in its secure store. The key is one per device and never
 * a key a Whombat knows. Pure helpers here; the stores are the platforms'.
 */

import type { Identity } from '@whombat/secure-channel';
import { OWN_HOME_BOXES_MAX, type OwnHomeBox, OwnHomeBoxes } from '../homeBox/v2/boxes';

/** Where a platform keeps the device's own Home boxes. */
export interface OwnHomeBoxStore {
  list(): readonly OwnHomeBox[];
  /** Adds or replaces one (by its key); the oldest goes past the most a device keeps. */
  put(box: OwnHomeBox): void;
  remove(box: string): void;
  subscribe(listener: () => void): () => void;
}

/** The device's own key for Home, made the first time it is asked for. */
export interface HomeIdentityStore {
  get(): Promise<Identity>;
}

/** The list with `box` in it (replacing the same Home box), newest last, at most `OWN_HOME_BOXES_MAX`. */
export function withOwnHomeBox(list: readonly OwnHomeBox[], box: OwnHomeBox): OwnHomeBox[] {
  const rest = list.filter((b) => b.box !== box.box);
  return [...rest, box].slice(-OWN_HOME_BOXES_MAX);
}

/** The list as stored, or empty when it isn't one (an older or broken copy is dropped, never trusted). */
export function readOwnHomeBoxes(raw: unknown): OwnHomeBox[] {
  const parsed = OwnHomeBoxes.safeParse(raw);
  return parsed.success ? parsed.data.boxes : [];
}

/** The list as a device stores it. */
export function writeOwnHomeBoxes(list: readonly OwnHomeBox[]): OwnHomeBoxes {
  return OwnHomeBoxes.parse({ v: 1, boxes: list });
}

/** A store in memory: for tests, the demo and a browser that can't keep anything. */
export function memoryOwnHomeBoxStore(initial: readonly OwnHomeBox[] = []): OwnHomeBoxStore {
  let list = [...initial];
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const l of [...listeners]) l();
  };
  return {
    list: () => list,
    put(box) {
      list = withOwnHomeBox(list, box);
      changed();
    },
    remove(box) {
      const next = list.filter((b) => b.box !== box);
      if (next.length === list.length) return;
      list = next;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
