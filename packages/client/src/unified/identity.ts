import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { BurrowAccent } from '@whombat/core/domain';
import { z } from 'zod';
import { WHOMBAT_IDENTITY_WORDS } from '../i18n/messages/whombatIdentity';
import { clientTree } from '../i18n/tree';
import type { SyncStorage } from '../managed/registry';
import { whombatLetter } from './switch';

export const WHOMBAT_ICONS = [
  'letter',
  'house',
  'briefcase',
  'server',
  'code',
  'headset',
  'banknote',
  'star',
  'globe',
  'music',
  'camera',
  'zap',
] as const;

export type WhombatIcon = (typeof WHOMBAT_ICONS)[number];

export function whombatIdentityWords(locale?: string | null) {
  return clientTree(locale, WHOMBAT_IDENTITY_WORDS);
}

/** A local choice. Null follows the owner's colour, including later changes of purpose. */
const Choice = z.object({
  icon: z.enum(WHOMBAT_ICONS).catch('letter'),
  accent: BurrowAccent.nullable().catch(null),
});
export type WhombatIdentityChoice = Readonly<z.infer<typeof Choice>>;
export const DEFAULT_WHOMBAT_IDENTITY: WhombatIdentityChoice = Object.freeze({
  icon: 'letter',
  accent: null,
});

/** The same mark in the app and on a notification. A rename changes the initial without changing the choice. */
export function whombatIdentity(
  name: string,
  accent: BurrowAccent | null | undefined,
  choice: WhombatIdentityChoice = DEFAULT_WHOMBAT_IDENTITY,
) {
  return { icon: choice.icon, letter: whombatLetter(name), accent: choice.accent ?? accent ?? 'slate' };
}

const PREFIX = 'whombat:identity:';

/**
 * Key the preference by the pinned peer. Joining through a box's own address and later signing in with
 * Link can give that same box a new directory id. Keep names and raw identifiers out of preference storage.
 */
export function createWhombatIdentityStore(
  storage: () => SyncStorage,
  watch?: (changed: (key: string | null) => void) => () => void,
) {
  const keys = new Map<string, string>();
  const cache = new Map<string, { raw: string; value: WhombatIdentityChoice }>();
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;

  function keyOf(peerId: string) {
    let key = keys.get(peerId);
    if (!key) {
      key = PREFIX + bytesToHex(sha256(new TextEncoder().encode(peerId)));
      keys.set(peerId, key);
    }
    return key;
  }

  function changed(key: string | null) {
    if (key === null || key.startsWith(PREFIX)) {
      for (const listener of listeners) listener();
    }
  }

  return {
    /** Stable snapshots for useSyncExternalStore, also when a preference is missing or unreadable. */
    get(peerId: string | null | undefined): WhombatIdentityChoice {
      if (!peerId) return DEFAULT_WHOMBAT_IDENTITY;
      const key = keyOf(peerId);
      try {
        const raw = storage().getItem(key);
        if (!raw) return DEFAULT_WHOMBAT_IDENTITY;
        const previous = cache.get(key);
        if (previous?.raw === raw) return previous.value;
        const value = Object.freeze(Choice.parse(JSON.parse(raw)));
        cache.set(key, { raw, value });
        return value;
      } catch {
        return DEFAULT_WHOMBAT_IDENTITY;
      }
    },
    set(peerId: string, choice: WhombatIdentityChoice): boolean {
      if (!peerId) return false;
      const key = keyOf(peerId);
      try {
        if (choice.icon === 'letter' && choice.accent === null) storage().removeItem(key);
        else storage().setItem(key, JSON.stringify({ icon: choice.icon, accent: choice.accent }));
      } catch {
        return false;
      }
      changed(key);
      return true;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) stop = watch?.(changed);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stop?.();
      };
    },
  };
}
