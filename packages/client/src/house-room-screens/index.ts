/**
 * Room screens in the apps (`@whombat/client/house-room-screens`): a tablet or wall screen that shows one room's
 * lights, blinds and safe scenes to anyone who walks by (docs/decisions/house-room-screens.md). The owner adds one with
 * the six letters it shows, picks its room and an optional camera still, and removes it; the screen itself reads only
 * its own room. Pure, so web and mobile word and check them the same way.
 */
import { DESK_SCREEN_CODE_RE, type HouseRoomScreen, type HouseRoomScreenCalendar } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { dayKey, formatClock } from '@whombat/core/text';
import {
  HOUSE_ROOM_SCREENS_MINOR,
  HOUSE_WALL_SCREENS_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { screensErrorText } from '../desk/screens';
import { formatHouseTime, houseErrorWords } from '../house/format';
import { houseRefusal } from '../house/index';
import { clientTree } from '../i18n/catalog';
import { HOUSE_ROOM_SCREENS_WORDS } from '../i18n/messages/houseRoomScreens';
import { OperationError } from '../session/managed-ops';

export { HOUSE_ROOM_SCREENS_MAX } from '@whombat/core';

/** Whether the box has room screens (session minor 49). */
export function houseRoomScreensAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_ROOM_SCREENS_MINOR);
}

/** Whether the box lets the owner put doors, whole-house scenes and a calendar on a room screen. */
export function houseRoomScreenPicksAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_WALL_SCREENS_MINOR);
}

/** The room screens' words, read in a locale. */
export function houseRoomScreensWords(locale?: string | null) {
  return clientTree(locale, HOUSE_ROOM_SCREENS_WORDS);
}

/** What the six boxes take: letters without I or O, upper case, six at most (as the desk screens' letters). */
export function roomScreenLettersInput(typed: string): string {
  return typed
    .toUpperCase()
    .replace(/[^A-HJ-NP-Z]/g, '')
    .slice(0, 6);
}

/** Whether `code` is six letters the box can take. */
export function roomScreenLettersComplete(code: string): boolean {
  return DESK_SCREEN_CODE_RE.test(code);
}

/** A screen's name as the box takes it: one line, spaces tidied, 40 characters at most. */
export function roomScreenName(typed: string): string {
  return typed.replace(/\s+/g, ' ').trim().slice(0, 40);
}

/**
 * A camera's name inside a sentence (“the driveway still”): its first letter small, as House writes names after the
 * first in one sentence, unless the name starts with a short all-capitals word (“UPS”).
 */
function nameInSentence(name: string): string {
  const first = name.split(/\s+/)[0] ?? '';
  if (first.length > 1 && first === first.toUpperCase()) return name;
  return name.charAt(0).toLocaleLowerCase() + name.slice(1);
}

/**
 * A room screen's line in House settings, as the reference writes it: what it shows (“Lights, blinds, scenes and the
 * driveway still”), led by its room when the screen is named otherwise, and when it isn't connected, since when.
 */
export function formatRoomScreenLine(
  screen: Pick<HouseRoomScreen, 'name' | 'roomName' | 'roomId' | 'cameraName' | 'online' | 'lastSeenAt'> &
    Partial<Pick<HouseRoomScreen, 'doorDeviceIds' | 'calendar'>>,
  locale?: string | null,
  opts?: { timeZone?: string },
): string {
  const w = houseRoomScreensWords(locale);
  const shows = screen.cameraName
    ? interpolate(w.showsWithCamera, { camera: nameInSentence(screen.cameraName) })
    : w.shows;
  const parts: string[] = [];
  if (!screen.roomId || !screen.roomName) parts.push(w.noRoom);
  else if (screen.roomName.trim().toLocaleLowerCase() !== screen.name.trim().toLocaleLowerCase())
    parts.push(screen.roomName);
  parts.push(shows);
  const doors = screen.doorDeviceIds?.length ?? 0;
  if (doors > 0) parts.push(w.showsDoors(doors, { count: doors }));
  if (screen.calendar) parts.push(interpolate(w.showsCalendar, { name: screen.calendar.name }));
  if (!screen.online) {
    parts.push(
      screen.lastSeenAt
        ? interpolate(w.lastSeen, {
            when: formatHouseTime(screen.lastSeenAt, {
              locale,
              ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
            }),
          })
        : w.notSeen,
    );
  }
  return parts.join(' · ');
}

/** The code a refused room-screen op carries: a session op's `details.code` or the House API refusal's. */
export function roomScreenErrorCode(error: unknown): string | null {
  if (error instanceof OperationError) {
    const code = (error.details as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? code : error.code;
  }
  return houseRefusal(error)?.code ?? null;
}

const LETTER_CODES: ReadonlySet<string> = new Set(['wrong_code', 'pairing_expired', 'not_paired']);

/** Whether a refusal is about the six letters (shown under them), rather than about the whole form. */
export function roomScreenLettersProblem(error: unknown): boolean {
  const code = roomScreenErrorCode(error);
  return code !== null && LETTER_CODES.has(code);
}

/** How many tries the letters have left, when the box said (0: locked out for a while). */
export function roomScreenTriesLeft(error: unknown): number | null {
  if (!(error instanceof OperationError)) return null;
  const left = (error.details as { triesLeft?: unknown } | undefined)?.triesLeft;
  return typeof left === 'number' && Number.isInteger(left) && left >= 0 ? left : null;
}

/**
 * A refused room-screen op in words: the letters' own words (wait ten minutes when no tries are left), then House's,
 * then a plain try again.
 */
export function roomScreenErrorText(error: unknown, locale?: string | null): string {
  const code = roomScreenErrorCode(error);
  if (code === 'wrong_code' && roomScreenTriesLeft(error) === 0) {
    return houseRoomScreensWords(locale).edit.lockedOut;
  }
  if (code && LETTER_CODES.has(code)) return screensErrorText(error, undefined, locale);
  return houseErrorWords(code, locale) ?? houseRoomScreensWords(locale).screen.didntWork;
}

/** The remove question's line: which room the screen stops showing, left out when the screen is named after it. */
export function roomScreenRemoveBody(name: string, roomName: string | null, locale?: string | null): string {
  const w = houseRoomScreensWords(locale).edit;
  const own = !roomName || roomName.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase();
  return own
    ? interpolate(w.removeBodyOwnRoom, { name })
    : interpolate(w.removeBody, { name, room: roomName });
}

/**
 * Whether the owner's calendars list the one saved on a screen (the same account and calendar). One that isn't listed
 * (they haven't loaded, its account can't be read or lists none, or it is gone) stays a choice of its own, so opening
 * the settings never loses it.
 */
export function roomScreenCalendarListed(
  accounts: readonly { connectionId: string; calendars: readonly { id: string }[] }[] | null,
  saved: { connectionId: string; calendarId: string },
): boolean {
  return (accounts ?? []).some(
    (a) => a.connectionId === saved.connectionId && a.calendars.some((cal) => cal.id === saved.calendarId),
  );
}

export interface RoomScreenCalendarDay {
  /** Today or Tomorrow, in the screen's words. */
  label: string;
  events: { key: string; time: string; title: string }[];
}

/** The day after `key` (`YYYY-MM-DD`), counted on the calendar so a clock change never skips or repeats a day. */
function nextDayKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1)).toISOString().slice(0, 10);
}

/**
 * A room screen's calendar as it reads on the wall: its events under Today and Tomorrow in the house's time zone, each
 * with its start time or All day. An event that began before today and still runs is under Today.
 */
export function roomScreenCalendarDays(
  calendar: Pick<HouseRoomScreenCalendar, 'events'>,
  now: Date | string | number,
  timeZone: string,
  locale?: string | null,
): RoomScreenCalendarDay[] {
  const w = houseRoomScreensWords(locale).screen;
  const today = dayKey(now, timeZone);
  const tomorrow = nextDayKey(today);
  const days: RoomScreenCalendarDay[] = [
    { label: w.today, events: [] },
    { label: w.tomorrow, events: [] },
  ];
  calendar.events.forEach((event, i) => {
    const day = event.allDay ? event.start.slice(0, 10) : dayKey(event.start, timeZone);
    const at = day <= today ? days[0] : day === tomorrow ? days[1] : undefined;
    at?.events.push({
      key: `${i}:${event.start}`,
      time: event.allDay ? w.allDay : formatClock(event.start, timeZone),
      title: event.title,
    });
  });
  return days.filter((d) => d.events.length > 0);
}
