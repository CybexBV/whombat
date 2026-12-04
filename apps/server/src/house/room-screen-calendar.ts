/**
 * The one calendar of the owner's a room screen shows: the owner's calendars to pick from, the pick checked against
 * the account, and the next events today and tomorrow, time and title only, read with the owner's own token.
 */
import {
  type CalendarEvent,
  HOUSE_ROOM_SCREEN_EVENTS_MAX,
  type HouseRoomScreenCalendar,
  type HouseRoomScreenCalendarAccount,
  type HouseRoomScreenCalendarPick,
  isAllDayTime,
} from '@whombat/core';
import { asc, eq } from 'drizzle-orm';
import { providerWorkspace } from '../connectors/providers';
import { connections } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { startOfLocalDay, tomorrowAt } from '../home/time';
import type { Services } from '../services';
import { accountCalendar, withAccountToken } from '../things/accounts/reads';
import { taggedHouseError } from './room-screen-access';

/** The owner's own accounts with a calendar connected (never an Email account, which has none). */
async function ownerCalendarAccounts(services: Services, accountId: string) {
  const rows = await services.db
    .select({
      id: connections.id,
      provider: connections.provider,
      email: connections.email,
      services: connections.services,
      status: connections.status,
    })
    .from(connections)
    .where(eq(connections.accountId, accountId))
    .orderBy(asc(connections.createdAt));
  return rows.filter((r) => r.services.includes('calendar') && r.provider !== 'imap');
}

/** The owner's calendars, each account's read with the owner's own token; an account that can't be read says so. */
export async function ownerCalendarList(
  services: Services,
  accountId: string,
): Promise<HouseRoomScreenCalendarAccount[]> {
  const rows = (await ownerCalendarAccounts(services, accountId)).slice(0, 20);
  return Promise.all(
    rows.map(async (row): Promise<HouseRoomScreenCalendarAccount> => {
      const calendars = await withAccountToken(services, accountId, row.provider, (token) =>
        providerWorkspace(services, row.provider).calendarList(token),
      ).catch(() => null);
      return {
        connectionId: row.id,
        provider: row.provider,
        email: row.email.slice(0, 320),
        calendars: (calendars ?? [])
          .filter((cal) => !cal.hidden || cal.primary)
          .slice(0, 100)
          .map((cal) => ({ id: cal.id, name: cal.name.slice(0, 200), primary: cal.primary })),
        problem: calendars === null,
      };
    }),
  );
}

/** The calendar as the owner's account names it now: refused when it isn't one of that account's. */
export async function resolveCalendarPick(
  services: Services,
  accountId: string,
  pick: { connectionId: string; calendarId: string },
): Promise<HouseRoomScreenCalendarPick> {
  const row = (await ownerCalendarAccounts(services, accountId)).find((r) => r.id === pick.connectionId);
  if (!row) throw taggedHouseError('bad_request', 'calendar_invalid', 'That calendar isn’t one of yours.');
  const calendars = await withAccountToken(services, accountId, row.provider, (token) =>
    providerWorkspace(services, row.provider).calendarList(token),
  ).catch(() => {
    throw taggedHouseError(
      'conflict',
      'not_answering',
      'Your calendar didn’t answer. Try again in a moment.',
    );
  });
  const found = calendars.find((cal) => cal.id === pick.calendarId);
  if (!found) throw taggedHouseError('bad_request', 'calendar_invalid', 'That calendar isn’t one of yours.');
  return { connectionId: row.id, calendarId: found.id, name: found.name.slice(0, 200) };
}

/**
 * The next events of the owner's picked calendar today and tomorrow (in the house's time zone), time and title only,
 * read with the owner's token through the reads the desk's widgets share. Nothing else of the owner's: no place,
 * notes, guests or links. A calendar that can't be read now says so.
 */
export async function readScreenCalendar(
  services: Services,
  burrowId: string,
  pick: HouseRoomScreenCalendarPick,
  now: Date,
  timeZone: string,
): Promise<HouseRoomScreenCalendar> {
  const unavailable: HouseRoomScreenCalendar = { name: pick.name, events: [], problem: 'unavailable' };
  const owner = await thePerson(services.db, burrowId);
  if (!owner?.accountId) return unavailable;
  const [row] = (await ownerCalendarAccounts(services, owner.accountId)).filter(
    (r) => r.id === pick.connectionId,
  );
  if (row?.status !== 'active') return unavailable;
  const from = startOfLocalDay(now, timeZone);
  const window = {
    from: from.toISOString(),
    // The start of the day after tomorrow: tomorrow's midday, then the next midnight.
    to: tomorrowAt(tomorrowAt(now, timeZone, 12, 0), timeZone, 0, 0).toISOString(),
  };
  let events: CalendarEvent[];
  try {
    events = (await accountCalendar(services, owner.accountId, row, window, pick.calendarId)).value;
  } catch {
    return unavailable;
  }
  return {
    name: pick.name,
    events: screenCalendarEvents(events, now, timeZone).map((e) => ({
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      title: e.summary.replace(/\s+/g, ' ').trim().slice(0, 200),
    })),
    problem: null,
  };
}

/** The day in the zone (“2026-10-28”). */
function dayIn(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * The events a room screen shows of what the calendar answered: those still to come or under way today and tomorrow in
 * the house's time zone, in the order they happen, at most `HOUSE_ROOM_SCREEN_EVENTS_MAX`. An all-day event counts
 * from its day's start, and one that ended yesterday is gone (a provider answers it for a window that starts today).
 */
export function screenCalendarEvents(
  events: readonly CalendarEvent[],
  now: Date,
  timeZone: string,
): CalendarEvent[] {
  const today = dayIn(now, timeZone);
  const todayStart = startOfLocalDay(now, timeZone).getTime();
  const tomorrowStart = tomorrowAt(now, timeZone, 0, 0);
  const tomorrow = dayIn(tomorrowStart, timeZone);
  // The start of the day after tomorrow: tomorrow's midday, then the next midnight.
  const windowEnd = tomorrowAt(tomorrowAt(now, timeZone, 12, 0), timeZone, 0, 0).getTime();
  const kept: { e: CalendarEvent; at: number }[] = [];
  for (const e of events) {
    if (e.cancelled) continue;
    if (e.allDay || isAllDayTime(e.start)) {
      const start = e.start.slice(0, 10);
      const end = e.end.slice(0, 10);
      // An all-day event's end is the day after its last.
      if (!(start <= tomorrow && (end > today || end === start))) continue;
      const at = start === tomorrow ? tomorrowStart.getTime() : start === today ? todayStart : todayStart - 1;
      kept.push({ e, at });
      continue;
    }
    const start = Date.parse(e.start);
    const end = Date.parse(e.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (end > now.getTime() && start < windowEnd) kept.push({ e, at: start });
  }
  return kept
    .sort((a, b) => a.at - b.at || Number(!a.e.allDay) - Number(!b.e.allDay))
    .slice(0, HOUSE_ROOM_SCREEN_EVENTS_MAX)
    .map((k) => k.e);
}
