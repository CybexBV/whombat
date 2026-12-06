/**
 * A tablet's or computer's screen page (Whombat desk-display.md DK-133, DK-135, DK-138, DK-146): the pure parts — the
 * words, what it calls itself, how often it asks for its state, which page shows, what the modal shows and whether it
 * was removed — tested without a page.
 */
import { DESK_FIRST_PAGE_AFTER_S, type ScreenState } from '@whombat/client/desk';
import { OperationError } from '@whombat/client/session';
import { liveText } from '../../../i18n/live';

export const SCREEN_MODE_TEXT = liveText({
  way: 'screenMode.way',
  use: 'screenMode.use',
  on: 'screenMode.on',
  title: 'screenMode.title',
  steps: 'screenMode.steps',
  works: 'screenMode.works',
  expired: 'screenMode.expired',
  again: 'screenMode.again',
  back: 'screenMode.back',
  failed: 'screenMode.failed',
  online: 'screenMode.online',
  offline: 'screenMode.offline',
  locked: 'screenMode.locked',
  unlocked: 'screenMode.unlocked',
  lock: 'screenMode.lock',
  unlock: 'screenMode.unlock',
  fullscreen: 'screenMode.fullscreen',
  exitFullscreen: 'screenMode.exitFullscreen',
  pin: 'screenMode.pin',
  pinWrong: 'screenMode.pinWrong',
  pinWait: 'screenMode.pinWait',
  noPin: 'screenMode.noPin',
  cancel: 'screenMode.cancel',
  delete: 'screenMode.delete',
  answerElsewhere: 'screenMode.answerElsewhere',
  lookElsewhere: 'screenMode.lookElsewhere',
  notNow: 'screenMode.notNow',
  of: 'screenMode.of',
  previous: 'screenMode.previous',
  next: 'screenMode.next',
  removed: 'screenMode.removed',
  page: 'screenMode.page',
});

/** How the device calls itself in the letters' title: “tablet”, “phone”, “computer”. */
export function deviceKind(ua: string, touch: boolean): 'tablet' | 'phone' | 'computer' {
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch) || (/Android/.test(ua) && !/Mobile/.test(ua)))
    return 'tablet';
  if (/iPhone|Android.*Mobile|Mobile/.test(ua)) return 'phone';
  return 'computer';
}

/**
 * The endpoint's label for this device: “Safari on iPad”, “Chrome on Mac”, as every endpoint's; the runtime shows it in
 * Settings → Screens as “iPad · Safari”.
 */
export function screenDeviceLabel(ua: string, touch = false): string {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\/|CriOS\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const device = /iPad/.test(ua)
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Macintosh/.test(ua) && touch
        ? 'iPad'
        : /Android/.test(ua)
          ? /Mobile/.test(ua)
            ? 'Android phone'
            : 'Android tablet'
          : /Mac OS X/.test(ua)
            ? 'Mac'
            : /Windows/.test(ua)
              ? 'Windows'
              : /CrOS/.test(ua)
                ? 'Chromebook'
                : /Linux/.test(ua)
                  ? 'Linux'
                  : 'Computer';
  return `${browser} on ${device}`;
}

/** The six letters as the screen shows them: “KTR·MWP”. */
export function lettersShown(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)}·${code.slice(3)}` : code;
}

/** How often a device waiting for its letters to be typed asks (the unenrolled budget is 20 requests a minute). */
export const STATUS_POLL_MS = 5_000;

/**
 * How long until the next `screen.state`: every 10 s, every 3 s for two minutes after a touch, and every 3 s while it
 * shows a Home box's widgets, so a wall screen follows the lights and doors as they change.
 */
export const POLL_MS = 10_000;
export const POLL_TOUCHED_MS = 3_000;
export const POLL_HOME_MS = 3_000;
export function pollDelay(now: number, touchedAt: number | null, home = false): number {
  if (home) return POLL_HOME_MS;
  return touchedAt !== null && now - touchedAt < DESK_FIRST_PAGE_AFTER_S * 1000 ? POLL_TOUCHED_MS : POLL_MS;
}

/** Whether a screen's views show a Home box's widgets. */
export const showsHome = (views: readonly { kind: string }[] | undefined) =>
  !!views?.some((v) => v.kind === 'homebox');

/**
 * The assistant's name for the drawing (“Dusty did 3 things today”): `screen.state` doesn't carry it, so it's read from
 * what does — a question's item names it, the assistant's work is “{name}’s work” — else “Whombat”.
 */
export function assistantOf(state: Pick<ScreenState, 'grid' | 'assistant'>): string {
  if (state.assistant) return state.assistant;
  // An older runtime doesn't say: a question or the assistant's work names it.
  const ask = state.grid?.attention.items.find((i) => i.kind === 'ask' && i.name);
  if (ask?.name) return ask.name;
  const work = state.grid?.views.find((v) => /’s work$/.test(v.title));
  return work ? work.title.replace(/’s work$/, '') : 'Whombat';
}

/**
 * Whether an unlocked screen should lock itself now (DK-138): two minutes untouched. The runtime counts every
 * `screen.state` as use, so the page locks it.
 */
export function relockDue(now: number, touchedAt: number | null, unlockedAt: number | null): boolean {
  if (unlockedAt === null) return false;
  const last = Math.max(unlockedAt, touchedAt ?? 0);
  return now - last >= DESK_FIRST_PAGE_AFTER_S * 1000;
}

/** Whether an answer says this device isn't a screen any more (removed in Settings, its endpoint revoked). */
export function screenRemoved(error: unknown): boolean {
  return (
    error instanceof OperationError &&
    (error.code === 'revoked' || error.code === 'enrollment_required' || error.code === 'unknown_op')
  );
}
