/**
 * Which of the picked calendar's events a room screen shows (`screenCalendarEvents`): today and tomorrow in the house's
 * time zone, in the order they happen.
 */
import { type CalendarEvent, HOUSE_ROOM_SCREEN_EVENTS_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { screenCalendarEvents } from './room-screen-calendar';

function event(id: string, start: string, end: string, more: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    calendarId: 'family',
    summary: id,
    description: '',
    location: '',
    start,
    end,
    allDay: start.length === 10,
    guests: [],
    organizer: null,
    webUrl: null,
    meetUrl: null,
    ...more,
  };
}

const ids = (events: CalendarEvent[]) => events.map((e) => e.id);

describe('a room screen’s calendar events', () => {
  it('shows today and tomorrow in Amsterdam, in the order they happen', () => {
    // 22:30 on Wednesday 21 October in Amsterdam (summer time, +02:00).
    const now = new Date('2026-10-21T20:30:00Z');
    const shown = screenCalendarEvents(
      [
        event('yesterday all day', '2026-10-20', '2026-10-21'),
        event('today all day', '2026-10-21', '2026-10-22'),
        event('since yesterday until tomorrow', '2026-10-20', '2026-10-23'),
        event('tomorrow all day', '2026-10-22', '2026-10-23'),
        event('day after tomorrow all day', '2026-10-23', '2026-10-24'),
        event('ended this evening', '2026-10-21T18:00:00+02:00', '2026-10-21T19:00:00+02:00'),
        event('under way', '2026-10-21T22:00:00+02:00', '2026-10-21T23:00:00+02:00'),
        // Written in UTC: 08:15 tomorrow, after the 07:30 below though it reads earlier as text.
        event('swimming in UTC', '2026-10-22T06:15:00Z', '2026-10-22T07:15:00Z'),
        event('early tomorrow', '2026-10-22T07:30:00+02:00', '2026-10-22T08:00:00+02:00'),
        event('day after tomorrow', '2026-10-23T09:00:00+02:00', '2026-10-23T10:00:00+02:00'),
        event('cancelled', '2026-10-22T10:00:00+02:00', '2026-10-22T11:00:00+02:00', { cancelled: true }),
      ],
      now,
      'Europe/Amsterdam',
    );
    expect(ids(shown)).toEqual([
      'since yesterday until tomorrow',
      'today all day',
      'under way',
      'tomorrow all day',
      'early tomorrow',
      'swimming in UTC',
    ]);
    expect(ids(shown)).not.toContain('yesterday all day');
  });

  it('counts days in New York, not in UTC', () => {
    // 22:30 on Wednesday 21 October in New York (−04:00): already Thursday in UTC.
    const now = new Date('2026-10-22T02:30:00Z');
    const shown = screenCalendarEvents(
      [
        event('yesterday all day', '2026-10-20', '2026-10-21'),
        event('today all day', '2026-10-21', '2026-10-22'),
        event('tomorrow all day', '2026-10-22', '2026-10-23'),
        event('day after tomorrow all day', '2026-10-23', '2026-10-24'),
        event('ended tonight', '2026-10-22T01:00:00Z', '2026-10-22T02:00:00Z'),
        event('breakfast tomorrow', '2026-10-22T13:00:00Z', '2026-10-22T14:00:00Z'),
        event('late tomorrow', '2026-10-23T02:00:00Z', '2026-10-23T03:00:00Z'),
        event('after midnight tomorrow', '2026-10-23T05:00:00Z', '2026-10-23T06:00:00Z'),
      ],
      now,
      'America/New_York',
    );
    expect(ids(shown)).toEqual(['today all day', 'tomorrow all day', 'breakfast tomorrow', 'late tomorrow']);
  });

  it('keeps a one-day event whose end is its start, and the first few only', () => {
    const now = new Date('2026-10-21T06:00:00Z');
    const timed = Array.from({ length: HOUSE_ROOM_SCREEN_EVENTS_MAX + 2 }, (_, i) =>
      event(`at ${10 + i}`, `2026-10-21T${10 + i}:00:00+02:00`, `2026-10-21T${10 + i}:30:00+02:00`),
    );
    const shown = screenCalendarEvents(
      [...timed.reverse(), event('same-day all day', '2026-10-21', '2026-10-21')],
      now,
      'Europe/Amsterdam',
    );
    expect(shown).toHaveLength(HOUSE_ROOM_SCREEN_EVENTS_MAX);
    expect(ids(shown).slice(0, 3)).toEqual(['same-day all day', 'at 10', 'at 11']);
  });
});
