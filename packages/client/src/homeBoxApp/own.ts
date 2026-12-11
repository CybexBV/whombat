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
  /** Gives one the name its home has now, where it stands in the list; nothing when it isn't kept. */
  rename(box: string, name: string): void;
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

/**
 * The list with `box` named `name`, in its place: a new name is no reason to move a home in the menus. The same list
 * when it isn't there or already has that name.
 */
export function withOwnHomeBoxName(
  list: readonly OwnHomeBox[],
  box: string,
  name: string,
): readonly OwnHomeBox[] {
  const named = name.trim();
  const at = list.findIndex((b) => b.box === box);
  const was = list[at];
  if (!was || !named || was.name === named) return list;
  return list.map((b, i) => (i === at ? { ...b, name: named } : b));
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
    rename(box, name) {
      const next = withOwnHomeBoxName(list, box, name);
      if (next === list) return;
      list = [...next];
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

/**
 * This device's own record of a Home box that the account lists in Whombat Link: by the Home box's control device id
 * when the device already noted it, else by its own address (only a record that names no device yet). The account's
 * list carries no Home box key, so this is how the account site finds the Home box's pages for it. Null when this
 * device never joined it.
 */
export function ownHomeBoxOfLinked(
  own: readonly OwnHomeBox[],
  linked: { device: string; host: string | null | undefined },
): OwnHomeBox | null {
  const byDevice = own.find((b) => b.device === linked.device);
  if (byDevice) return byDevice;
  const host = linked.host?.trim().toLowerCase();
  if (!host) return null;
  // A record that names another device is another Home box that once had this address.
  return own.find((b) => !b.device && b.host?.trim().toLowerCase() === host) ?? null;
}
