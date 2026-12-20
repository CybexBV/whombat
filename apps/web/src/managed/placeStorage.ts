/** A session's query cache follows it into All Whombats too. Bind its place, drafts and channel choices to that same
 * box, browser key and authenticated account, even while several composers share one tab. */
import type { QueryClient } from '@tanstack/react-query';
import type { CacheScope } from '@whombat/client/session';
import { sha256Hex } from '@whombat/core/audit';
import { AccountId } from '@whombat/core/ids';

const scopes = new WeakMap<QueryClient, { storageScope: string; current(): CacheScope | null }>();

export function bindPlaceScope(cache: QueryClient, storageScope: string, current: () => CacheScope | null) {
  scopes.set(cache, { storageScope, current });
}

/** Undefined for fixtures, null while a managed cache has no authenticated viewer. */
export function placeScope(cache: QueryClient): string | null | undefined {
  const binding = scopes.get(cache);
  if (!binding) return undefined;
  const scope = binding.current();
  return scope
    ? `${binding.storageScope}:${encodeURIComponent(scope.accountId)}:${scope.authzGeneration}:`
    : null;
}

export const DRAFT_PREFIX = 'whombat:draft:';
export const PLACE_PREFIX = 'whombat:place:';
export const NEW_CHAT_KEY = 'whombat:all:new-chat';

/** A forgotten Whombat must not remain the default destination for a new conversation. */
export function forgetNewChatBox(device?: string) {
  try {
    if (!device || localStorage.getItem(NEW_CHAT_KEY) === device) localStorage.removeItem(NEW_CHAT_KEY);
  } catch {
    // Storage blocked.
  }
}

/** Forget can identify every viewer's choices from the pinned box and browser key alone. */
function channelPrefix(storageScope?: string) {
  return storageScope ? `whombat:channel-groups:${sha256Hex(storageScope)}:` : 'whombat:channel-groups:';
}

export function channelChoiceKey(cache: QueryClient, accountId?: string, fixtureDevice?: string) {
  if (!AccountId.safeParse(accountId).success) return null;
  const binding = scopes.get(cache);
  const scope = binding?.current();
  if (binding && scope?.accountId !== accountId) return null;
  const storage = binding?.storageScope ?? (fixtureDevice && `fixture:${fixtureDevice}`);
  if (!storage) return null;
  return channelPrefix(storage) + sha256Hex(JSON.stringify([storage, accountId, scope?.authzGeneration]));
}

type ForgetListener = (prefix: string, channelPrefix: string) => void;
const listeners = new Set<ForgetListener>();

export function onForgetPlace(clear: ForgetListener) {
  listeners.add(clear);
  return () => {
    listeners.delete(clear);
  };
}

/** Also works when signing out from Home or forgetting a box whose screens never loaded in this tab. */
export function forgetPlaces(storageScope?: string) {
  if (!storageScope) forgetNewChatBox();
  const prefix = storageScope ? `${storageScope}:` : '';
  const channels = channelPrefix(storageScope);
  for (const clear of listeners) clear(prefix, channels);
  try {
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith(PLACE_PREFIX + prefix) ||
        key.startsWith(DRAFT_PREFIX + prefix) ||
        key.startsWith(channels)
      )
        localStorage.removeItem(key);
    }
  } catch {
    // Storage blocked.
  }
}
