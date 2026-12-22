/** The list of your passkey this device keeps, and the Whombats it doesn't name yet. */
import { PersonalSignInList } from '@whombat/control-contracts';
import { isPersonalPasskeyRpId, type PasskeySummary, verifyOwnerPasskey } from '@whombat/protocol/session';
import type { PersonalLinkOutcome } from './personal-passkeys';
import type { KnownAppliance, SyncStorage } from './registry';

export interface PersonalPasskeyListStore {
  /** The list this device kept, when it still reads as one signed by its own owner handle. */
  get(): PersonalSignInList | null;
  /**
   * Keeps a list: another credential's replaces it, the same credential's only at the same or a newer revision. The
   * whole list is kept, whichever app saves it: never one cut down to that app's boxes. For the same credential the
   * hints the kept one had (where a box answers, which boxes are Home boxes) stay for the boxes the new one still names,
   * unless it says otherwise. With a link's outcomes, a Whombat the list names but whose link didn't go through stays to
   * be linked (`unlinked`), and one that took it no longer does.
   */
  put(list: PersonalSignInList, outcomes?: readonly Pick<PersonalLinkOutcome, 'appliance' | 'kind'>[]): void;
  /** Whombats the kept list names whose link didn't go through yet: still to be linked. */
  unlinked(): string[];
  clear(): void;
}

const LIST_KEY = 'whombat:personal-passkey-list';
const UNLINKED_KEY = 'whombat:personal-passkey-unlinked';

/**
 * The list on this device (local storage on a Whombat's page, the phone's file): a convenience, so linking another
 * Whombat needs no round to control. Storage that fails keeps nothing: control's copy is used then.
 */
export function createPersonalPasskeyListStore(
  storage: SyncStorage | (() => SyncStorage | null | undefined),
): PersonalPasskeyListStore {
  const reach = () => (typeof storage === 'function' ? storage() : storage);
  const get = (): PersonalSignInList | null => {
    try {
      const raw = reach()?.getItem(LIST_KEY);
      const parsed = raw ? PersonalSignInList.safeParse(JSON.parse(raw)) : null;
      if (!parsed?.success) return null;
      // This device wrote it; its signature still has to be its owner handle's.
      return verifyOwnerPasskey(parsed.data.record, parsed.data.record.userHandle) ? parsed.data : null;
    } catch {
      return null;
    }
  };
  const unlinked = (): string[] => {
    try {
      const v = JSON.parse(reach()?.getItem(UNLINKED_KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    get,
    unlinked,
    put(list, outcomes) {
      try {
        const kept = get();
        const same =
          kept?.record.credentialId === list.record.credentialId &&
          kept.record.userHandle === list.record.userHandle;
        if (same && kept.record.revision > list.record.revision) return;
        const keep = same ? withKeptHints(list, kept) : list;
        reach()?.setItem(LIST_KEY, JSON.stringify(PersonalSignInList.parse(keep)));
        // The signed list names every Whombat a link touched; the ones that didn't take it are linked again later.
        const took = new Set(outcomes?.filter((o) => o.kind === 'linked').map((o) => o.appliance));
        const missed = (outcomes ?? []).filter((o) => o.kind !== 'linked').map((o) => o.appliance);
        const next = [...new Set([...(same ? unlinked() : []), ...missed])].filter(
          (peer) => !took.has(peer) && list.record.appliances.includes(peer),
        );
        if (next.length > 0) reach()?.setItem(UNLINKED_KEY, JSON.stringify(next));
        else reach()?.removeItem(UNLINKED_KEY);
      } catch {
        // Nothing kept: the next link asks control.
      }
    },
    clear() {
      try {
        reach()?.removeItem(LIST_KEY);
        reach()?.removeItem(UNLINKED_KEY);
      } catch {
        // Nothing to clear.
      }
    },
  };
}

/**
 * `list` with the hints `kept` had for the boxes `list` still names: its own places win, and a box either calls a Home
 * box stays one. A sign-in that heard nothing of a box's address or kind doesn't make the device forget it.
 */
function withKeptHints(list: PersonalSignInList, kept: PersonalSignInList): PersonalSignInList {
  const named = new Set(list.record.appliances);
  const places = new Map(kept.places.filter((p) => named.has(p.appliance)).map((p) => [p.appliance, p]));
  for (const place of list.places) places.set(place.appliance, place);
  const home = new Set([...(kept.homeBoxes ?? []), ...(list.homeBoxes ?? [])]);
  const homeBoxes = list.record.appliances.filter((peer) => home.has(peer));
  // A fresh answer replaces all labels, even on the same revision. A local edit has no labels of its own.
  const names = (list.names ?? kept.names)?.filter(
    ({ appliance }) => named.has(appliance) && !home.has(appliance),
  );
  return {
    record: list.record,
    ...(names && { names }),
    places: [...places.values()],
    ...(homeBoxes.length > 0 && { homeBoxes }),
  };
}

/** Whether `p` is your passkey (its RP ID is `app.whombat.com` or `whombat.app`), not a single-box passkey. */
export function isPersonalPasskey(p: Pick<PasskeySummary, 'rpId'>): boolean {
  return isPersonalPasskeyRpId(p.rpId);
}

/**
 * Enrolled Whombats on this device that are missing from the kept personal-passkey list (or failed to link before),
 * excluding `here` (the currently open Whombat's PeerId). Drives “Use your passkey on all your Whombats” on web & phone.
 */
export function missingPersonalPasskey<T extends Pick<KnownAppliance, 'device' | 'peerId' | 'enrolled'>>(
  known: readonly T[],
  list: PersonalSignInList | null,
  here: string,
  unlinked: readonly string[] = [],
): T[] {
  if (!list) return [];
  const has = new Set(list.record.appliances.filter((peer) => !unlinked.includes(peer)));
  const seen = new Set<string>();
  return known.filter((k) => {
    if (!k.enrolled || k.peerId === here || has.has(k.peerId) || seen.has(k.peerId)) return false;
    seen.add(k.peerId);
    return true;
  });
}
