/** A session's query cache follows it into All Whombats too. Bind the place and drafts to that same
 * box, browser key and authenticated account, even while several composers share one tab. */
import type { QueryClient } from '@tanstack/react-query';
import type { CacheScope } from '@whombat/client/session';

const scopes = new WeakMap<QueryClient, () => string | null>();

export function bindPlaceScope(cache: QueryClient, storageScope: string, current: () => CacheScope | null) {
  scopes.set(cache, () => {
    const scope = current();
    return scope ? `${storageScope}:${encodeURIComponent(scope.accountId)}:${scope.authzGeneration}:` : null;
  });
}

/** Undefined for fixtures, null while a managed cache has no authenticated viewer. */
export function placeScope(cache: QueryClient): string | null | undefined {
  return scopes.get(cache)?.();
}

export const DRAFT_PREFIX = 'whombat:draft:';
export const PLACE_PREFIX = 'whombat:place:';

const listeners = new Set<(prefix: string) => void>();

export function onForgetPlace(clear: (prefix: string) => void) {
  listeners.add(clear);
}

/** Also works when signing out from Home or forgetting a box whose screens never loaded in this tab. */
export function forgetPlaces(storageScope?: string) {
  const prefix = storageScope ? `${storageScope}:` : '';
  for (const clear of listeners) clear(prefix);
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PLACE_PREFIX + prefix) || key.startsWith(DRAFT_PREFIX + prefix))
        localStorage.removeItem(key);
    }
  } catch {
    // Storage blocked.
  }
}
