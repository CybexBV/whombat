import { CalendarFrom } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { icsTimes } from './icsTimes';

const now = new Date('2026-12-10T12:00:00Z');
const file = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:bin-day@example.com', ...lines, 'END:VEVENT'];
const read = (text: string, timeZone = 'Europe/Amsterdam') => {
  const out = icsTimes(text, { now, timeZone });
  if (!out) throw new Error('not a calendar');
  // Every answer is one the contract takes.
  expect(CalendarFrom.safeParse({ from: 'file', until: out.until, times: out.times }).success).toBe(true);
  return out;
};
const starts = (text: string, zone?: string) => read(text, zone).times.map((t) => t.start);

describe('a calendar file', () => {
  it('keeps when, and nothing of what', () => {
    const out = read(
      file(
        ...event(
          'SUMMARY:Dentist with Robin',
          'LOCATION:12 Example Street',
          'ATTENDEE;CN="Robin; the dentist":mailto:robin@example.com',
          'DTSTART:20261212T090000Z',
          'DTEND:20261212T093000Z',
        ),
      ),
    );
    expect(out.times).toEqual([
      {
        start: '2026-12-12T09:00:00Z',
        end: '2026-12-12T09:30:00Z',
        key: expect.stringMatching(/^[a-f0-9]{16}$/),
      },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/dentist|robin|street|bin-day/i);
    expect(out).toMatchObject({ skipped: 0, cut: false });
  });

  it('stays at the same hour when the clocks change', () => {
    const text = file(
      ...event(
        'DTSTART;TZID=Europe/Amsterdam:20270320T080000',
        'DTEND;TZID=Europe/Amsterdam:20270320T090000',
        'RRULE:FREQ=WEEKLY;COUNT=3',
      ),
    );
    expect(starts(text)).toEqual(['2027-03-20T07:00:00Z', '2027-03-27T07:00:00Z', '2027-04-03T06:00:00Z']);
  });

  it('reads the zone from the file when its name is unknown', () => {
    const text = file(
      'BEGIN:VTIMEZONE',
      'TZID:W. Europe Standard Time',
      'BEGIN:STANDARD',
      'DTSTART:16010101T030000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:16010101T020000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
      ...event('DTSTART;TZID="W. Europe Standard Time":20270115T080000', 'DURATION:PT1H'),
      ...event('DTSTART;TZID="W. Europe Standard Time":20270715T080000', 'DURATION:PT1H'),
    );
    expect(starts(text, 'America/New_York')).toEqual(['2027-01-15T07:00:00Z', '2027-07-15T06:00:00Z']);
  });

  it('gives a whole day the home’s own midnight, also when it is 23 hours long', () => {
    const { times } = read(file(...event('DTSTART;VALUE=DATE:20270328', 'DTEND;VALUE=DATE:20270329')));
    expect(times).toMatchObject([{ start: '2027-03-27T23:00:00Z', end: '2027-03-28T22:00:00Z' }]);
  });

  it('leaves out exceptions, and moves an occurrence under the same key', () => {
    const weekly = [
      'DTSTART;TZID=Europe/Amsterdam:20261214T080000',
      'DTEND;TZID=Europe/Amsterdam:20261214T083000',
      'RRULE:FREQ=WEEKLY;UNTIL=20270104T070000Z',
    ];
    const plain = read(file(...event(...weekly)));
    const changed = read(
      file(
        ...event(...weekly, 'EXDATE;TZID=Europe/Amsterdam:20261228T080000'),
        ...event(
          'RECURRENCE-ID;TZID=Europe/Amsterdam:20261221T080000',
          'DTSTART;TZID=Europe/Amsterdam:20261222T100000',
          'DTEND;TZID=Europe/Amsterdam:20261222T103000',
        ),
      ),
    );
    expect(plain.times).toHaveLength(4);
    expect(changed.times.map((t) => t.start)).toEqual([
      '2026-12-14T07:00:00Z',
      '2026-12-22T09:00:00Z',
      '2027-01-04T07:00:00Z',
    ]);
    expect(changed.times[1]?.key).toBe(plain.times[1]?.key);
  });

  it('drops what was cancelled', () => {
    const text = file(
      ...event('DTSTART:20261214T080000Z', 'RRULE:FREQ=DAILY;COUNT=3'),
      ...event('RECURRENCE-ID:20261215T080000Z', 'DTSTART:20261215T080000Z', 'STATUS:CANCELLED'),
    );
    expect(starts(text)).toEqual(['2026-12-14T08:00:00Z', '2026-12-16T08:00:00Z']);
  });

  it('knows the second Tuesday, the last day and the last workday of a month', () => {
    const monthly = (rule: string) =>
      starts(file(...event('DTSTART:20270101T060000Z', `RRULE:FREQ=MONTHLY;UNTIL=20270401T000000Z;${rule}`)));
    expect(monthly('BYDAY=2TU')).toEqual([
      '2027-01-12T06:00:00Z',
      '2027-02-09T06:00:00Z',
      '2027-03-09T06:00:00Z',
    ]);
    expect(monthly('BYMONTHDAY=-1')).toEqual([
      '2027-01-31T06:00:00Z',
      '2027-02-28T06:00:00Z',
      '2027-03-31T06:00:00Z',
    ]);
    expect(monthly('BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')).toEqual([
      '2027-01-29T06:00:00Z',
      '2027-02-26T06:00:00Z',
      '2027-03-31T06:00:00Z',
    ]);
  });

  it('skips the months that have no 31st', () => {
    expect(starts(file(...event('DTSTART:20270131T060000Z', 'RRULE:FREQ=MONTHLY;COUNT=3')))).toEqual([
      '2027-01-31T06:00:00Z',
      '2027-03-31T06:00:00Z',
      '2027-05-31T06:00:00Z',
    ]);
  });

  it('counts a repeat from its real start, long ago', () => {
    const { times, until } = read(
      file(
        ...event(
          'DTSTART:20050103T060000Z',
          'DTEND:20050103T063000Z',
          'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO',
        ),
      ),
    );
    expect(times[0]?.start).toBe('2026-12-21T06:00:00Z');
    expect(times).toHaveLength(28);
    expect(until).toBe('2028-01-14T12:00:00Z');
  });

  it('says so when a repeat is beyond it, or there is too much', () => {
    expect(read(file(...event('DTSTART:20261214T080000Z', 'RRULE:FREQ=HOURLY')))).toMatchObject({
      times: [],
      skipped: 1,
    });
    const many = read(
      file(
        ...event('DTSTART:20261214T080000Z', 'RRULE:FREQ=DAILY'),
        ...event('DTSTART:20261214T180000Z', 'RRULE:FREQ=DAILY'),
      ),
    );
    expect(many).toMatchObject({ cut: true, until: '2027-07-02T08:00:00Z' });
    expect(many.times).toHaveLength(400);
  });

  it('refuses what isn’t a calendar', () => {
    expect(icsTimes('<html>Sign in</html>', { now, timeZone: 'UTC' })).toBeNull();
  });
});
