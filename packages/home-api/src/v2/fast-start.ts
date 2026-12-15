/**
 * Home API 2.18: fast start on app session open (`app_hello.start` → `app_welcome.start`).
 *
 * When a phone or browser opens a sealed app session to a Home box that speaks 2.18 or later, `app_hello` may ask for
 * the initial screen's data in `start`. The Home box includes what fits inside one frame (`HOME_MESSAGE_MAX_BYTES`) in
 * `app_welcome.start` — the dashboard list, the start dashboard's first page, overview, pause, mode, presence and
 * favourites — so the app renders the live home immediately after the welcome without waiting for serial follow-up
 * calls. Any field omitted because of size or role (such as `pause` for non-owners) is read on demand as before.
 */
import { z } from 'zod';
import { PauseState } from '../control.js';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../sizes.js';
import type { HomeApiVersion } from '../version.js';
import { DashboardsList, DashboardView } from './dashboards.js';
import { FavouritesOutput } from './favourites.js';
import { PlaceModeState } from './mode.js';
import { HomeOverview } from './overview.js';
import { PresenceOutput } from './presence.js';

/** First Home API 2 minor where `app_hello.start` and `app_welcome.start` are defined. */
export const HOME_FAST_START_MINOR = 18;

/** Whether a Home box speaking `api` understands `app_hello.start` / `app_welcome.start`. */
export function homeFastStartSpoken(api: HomeApiVersion | null | undefined): boolean {
  return Boolean(api && api.major === 2 && api.minor >= HOME_FAST_START_MINOR);
}

/** Optional fast-start request carried in `app_hello` (2.18+). */
export const AppHelloStart = z.object({
  /** Specific dashboard page key when opening directly to a page; omitted for the start dashboard's first page. */
  page: z.string().min(1).max(64).optional(),
});
export type AppHelloStart = z.infer<typeof AppHelloStart>;

/**
 * Initial read bundle piggybacked on `app_welcome` (2.18+). Every field is optional so the Home box packs only what
 * the person is allowed to read and what fits inside `HOME_MESSAGE_MAX_BYTES`.
 */
export const AppWelcomeStart = z.object({
  dashboards: DashboardsList.optional(),
  dashboard: DashboardView.optional(),
  overview: HomeOverview.optional(),
  pause: PauseState.optional(),
  mode: PlaceModeState.optional(),
  presence: PresenceOutput.optional(),
  favourites: FavouritesOutput.optional(),
});
export type AppWelcomeStart = z.infer<typeof AppWelcomeStart>;

const START_FIELD_ORDER = [
  'dashboards',
  'dashboard',
  'overview',
  'pause',
  'mode',
  'presence',
  'favourites',
] as const satisfies readonly (keyof AppWelcomeStart)[];

/**
 * Packs as many `start` fields as fit alongside `baseWelcome` within `maxBytes` (default `HOME_MESSAGE_MAX_BYTES`,
 * leaving safe headroom below `HOME_LINK_FRAME_MAX_BYTES`). Returns `undefined` if nothing fits.
 */
export function packAppWelcomeStart(
  baseWelcome: Readonly<Record<string, unknown>>,
  start: AppWelcomeStart,
  maxBytes = HOME_MESSAGE_MAX_BYTES,
): AppWelcomeStart | undefined {
  const packed: Record<string, unknown> = {};
  let any = false;
  for (const key of START_FIELD_ORDER) {
    const value = start[key];
    if (value === undefined) continue;
    const candidate = { ...packed, [key]: value };
    if (homeJsonBytes({ ...baseWelcome, start: candidate }) <= maxBytes) {
      packed[key] = value;
      any = true;
    }
  }
  return any ? (packed as AppWelcomeStart) : undefined;
}
