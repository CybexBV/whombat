/**
 * Reloading the page when one of its code files can't be fetched (a new release replaced the files the open page still
 * names), without ever reloading in a loop. Part of the page's first chunk, so it stays this small and imports nothing.
 */

/** When this tab last reloaded by itself, in the tab's session storage. */
export const RELOADED_AT_KEY = 'whombat.boot.reloadedAt';

/** A tab that reloaded by itself this recently doesn't do it again: the page shows its error instead. */
export const RELOAD_WINDOW_MS = 60_000;

export interface ReloadOnceDeps {
  /** The tab's session storage, or null where it's blocked. */
  storage?: () => Storage | null;
  now?: () => number;
  reload?: () => void;
}

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Reloads the page unless it reloaded by itself within the last minute. Without storage it can't know, so it doesn't
 * reload at all. True when it reloads.
 */
export function reloadOnce({
  storage = sessionStore,
  now = Date.now,
  reload = () => window.location.reload(),
}: ReloadOnceDeps = {}): boolean {
  const store = storage();
  if (!store) return false;
  const at = now();
  try {
    const last = Number(store.getItem(RELOADED_AT_KEY));
    if (Number.isFinite(last) && last > 0 && at - last >= 0 && at - last < RELOAD_WINDOW_MS) return false;
    store.setItem(RELOADED_AT_KEY, String(at));
  } catch {
    return false;
  }
  reload();
  return true;
}

/**
 * Listens for Vite's `vite:preloadError` (a code file of the page failed to load) and reloads the page once for it,
 * so the tab picks up the current release's files. When it doesn't reload, the error goes on to the page's own
 * handling, which shows the error page.
 */
export function reloadOnPreloadError(target: Window = window, deps: ReloadOnceDeps = {}): () => void {
  const onError = (event: Event) => {
    if (reloadOnce(deps)) event.preventDefault();
  };
  target.addEventListener('vite:preloadError', onError);
  return () => target.removeEventListener('vite:preloadError', onError);
}
