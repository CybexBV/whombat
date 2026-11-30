/**
 * This phone's passkeys and the nudge's memory (passkeys.md AP-798, AP-800): Credential Manager through
 * `whombat-passkeys`, and “Open faster next time” remembered in the registry's file next to the Whombats. Your passkey
 * (Whombat one-passkey.md): the list of Whombats it opens, as this phone keeps it, and where “Use your passkey here too”
 * was put off, each in a file of its own.
 */
import { createPasskeyNudge, createPersonalPasskeyListStore } from '@whombat/client/managed';
import { documentTextFile } from './expoStores';
import { preloadedStorage } from './stores';
import { createPersonalNudgeMemory } from './yourPasskey';

export { PASSKEYS } from './passkeys';

let nudgeStorage: ReturnType<typeof preloadedStorage> | null = null;

export const PASSKEY_NUDGE = createPasskeyNudge(() => {
  nudgeStorage ??= preloadedStorage(documentTextFile('whombat-passkeys.json'));
  return nudgeStorage;
});

let personalStorage: ReturnType<typeof preloadedStorage> | null = null;
/** One small file for both: the list (signed, checked when read) and the Whombats where Not now was said. */
const personalFile = () => {
  personalStorage ??= preloadedStorage(documentTextFile('whombat-personal-passkey.json'));
  return personalStorage;
};

/** The list of Whombats your passkey opens, as this phone last saw it (a starting point; linking asks control too). */
export const PERSONAL_LIST = createPersonalPasskeyListStore(personalFile);

/** “Use your passkey here too” put off, per Whombat and this phone's key. */
export const PERSONAL_NUDGE = createPersonalNudgeMemory(personalFile);
