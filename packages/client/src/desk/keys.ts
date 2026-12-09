import { QUERY_ROOT } from '../query/keys';

/** Where `desk.get` is kept: an endpoint-shaped key, so `queryKeys.scope('desk.get')` finds it. */
export const DESK_QUERY_KEY = [QUERY_ROOT, 'desk.get', {}, {}] as const;

/** Where `desk.screens` is kept: `desk.changed` refetches it as it does `desk.get`. */
export const DESK_SCREENS_KEY = [QUERY_ROOT, 'desk.screens', {}, {}] as const;

/** What `desk.changed` refetches of Settings → Screens: the list and every screen's own read. */
export const DESK_SCREENS_CHANGED = [
  [QUERY_ROOT, 'desk.screens'],
  [QUERY_ROOT, 'desk.screen.get'],
] as const;
