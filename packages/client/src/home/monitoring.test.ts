import type { ThingHistory, ThingWatchCheck } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  durationWords,
  heldLine,
  historyView,
  holdSaysBadge,
  holdView,
  keepQuietBody,
  keepQuietOptions,
  keepQuietUntil,
  keptToast,
  limitLine,
  limitNow,
  limitView,
  lineLimit,
  parseLimit,
  pickedInstant,
  pickerValue,
  thingStateWords,
  withoutHoldLine,
} from './monitoring';

const ZONE = 'Europe/Amsterdam';
// 14:32 in Amsterdam (CET, UTC + 1).
const NOW = Date.parse('2026-11-24T13:32:00Z');
const at = (iso: string) => Date.parse(iso);

describe('keep quiet choices', () => {
  it('ends an hour from now, tonight at 23:00 and tomorrow at 09:00', () => {
    expect(keepQuietUntil('hour', NOW, ZONE)).toBe('2026-11-24T14:32:00.000Z');
    expect(keepQuietUntil('tonight', NOW, ZONE)).toBe('2026-11-24T22:00:00.000Z');
    expect(keepQuietUntil('morning', NOW, ZONE)).toBe('2026-11-25T08:00:00.000Z');
  });

  it('offers tonight only while it is ahead, and this morning before dawn', () => {
    expect(keepQuietUntil('tonight', at('2026-11-24T21:45:00Z'), ZONE)).toBeNull();
    expect(keepQuietUntil('tonight', at('2026-11-24T02:00:00Z'), ZONE)).toBeNull();
    expect(keepQuietUntil('morning', at('2026-11-24T02:00:00Z'), ZONE)).toBe('2026-11-24T08:00:00.000Z');
    expect(keepQuietOptions(at('2026-11-24T21:45:00Z'), ZONE).map((o) => o.choice)).toEqual([
      'hour',
      'morning',
      'pick',
    ]);
  });

  it('says when each choice ends', () => {
    expect(keepQuietOptions(NOW, ZONE)).toEqual([
      { choice: 'hour', label: 'For an hour', ends: '15:32' },
      { choice: 'tonight', label: 'Until tonight', ends: '23:00' },
      { choice: 'morning', label: 'Until tomorrow morning', ends: 'tomorrow 09:00' },
      { choice: 'pick', label: 'Pick a time', ends: null },
    ]);
  });

  it('reads a picked time in the Whombat’s zone and back', () => {
    expect(pickedInstant('2026-11-26T18:30', ZONE)).toBe('2026-11-26T17:30:00.000Z');
    expect(pickedInstant('tomorrow', ZONE)).toBeNull();
    expect(pickerValue(NOW, ZONE)).toBe('2026-11-24T14:32');
  });

  it('builds the body: minutes for an hour, the end otherwise, a trimmed note', () => {
    expect(keepQuietBody('hour', { now: NOW, timeZone: ZONE, note: '  ' })).toEqual({
      body: { minutes: 60 },
    });
    expect(keepQuietBody('tonight', { now: NOW, timeZone: ZONE, note: ' Moving the NAS ' })).toEqual({
      body: { until: '2026-11-24T22:00:00.000Z', note: 'Moving the NAS' },
    });
    expect(keepQuietBody('pick', { now: NOW, timeZone: ZONE, picked: '2026-11-26T18:30' })).toEqual({
      body: { until: '2026-11-26T17:30:00.000Z' },
    });
  });

  it('refuses a picked time that is gone, too close, too far or missing', () => {
    const problem = (picked?: string) =>
      'problem' in keepQuietBody('pick', { now: NOW, timeZone: ZONE, ...(picked ? { picked } : {}) });
    expect(problem()).toBe(true);
    expect(problem('2026-11-24T14:00')).toBe(true);
    expect(problem('2026-11-24T14:34')).toBe(true);
    expect(problem('2027-01-30T10:00')).toBe(true);
    expect(problem('2026-11-24T15:00')).toBe(false);
  });

  it('says until when in the toast', () => {
    expect(keptToast('2026-11-24T22:00:00.000Z', NOW, ZONE)).toBe('Quiet until 23:00.');
    expect(keptToast('2026-11-25T08:00:00.000Z', NOW, ZONE)).toBe('Quiet until tomorrow 09:00.');
  });
});

describe('a held thing', () => {
  const kept = {
    id: 'qw_1',
    words: 'Quiet until 23:00 · Moving the NAS',
    since: '2026-11-24T13:00:00Z',
    until: '2026-11-24T22:00:00Z',
    note: 'Moving the NAS',
    by: { id: 'prn_mara', name: 'Mara' },
    canEnd: true,
  };
  const cause = {
    thing: 'server:pve-02',
    name: 'pve-02',
    words: 'Not answering while pve-02 is down',
    href: '/things/server%3Apve-02',
  };

  it('draws a window with End now for who may end it, and a cause with its link', () => {
    expect(holdView({ keptQuiet: kept })).toMatchObject({ kind: 'window', endNow: true, link: null });
    expect(holdView({ keptQuiet: { ...kept, canEnd: false } })?.endNow).toBe(false);
    expect(holdView({ keptQuiet: { ...kept, by: undefined, whombat: true } })?.who).toContain('Whombat');
    expect(holdView({ causedBy: cause })).toMatchObject({
      kind: 'cause',
      endNow: false,
      link: { href: cause.href, label: 'Open pve-02' },
    });
    expect(holdView({})).toBeNull();
  });

  it('knows when the head’s pill says what the hold’s line says', () => {
    expect(holdSaysBadge({ badge: 'Quiet until 23:00', keptQuiet: kept })).toBe(true);
    expect(holdSaysBadge({ badge: cause.words, causedBy: cause })).toBe(true);
    // The server cuts a long cause to the badge's length.
    expect(holdSaysBadge({ badge: cause.words.slice(0, 20), causedBy: cause })).toBe(true);
    // Its own state while kept quiet (“1 offline”) or quiet with its server: the pill says something else.
    expect(holdSaysBadge({ badge: '1 offline', keptQuiet: kept })).toBe(false);
    expect(holdSaysBadge({ badge: 'Running fine', causedBy: { ...cause, kind: 'quiet' as const } })).toBe(
      false,
    );
    expect(holdSaysBadge({ badge: 'Running fine' })).toBe(false);
  });

  it('takes the Whombat’s word for it when it says, whatever the words read', () => {
    // A Dutch page: the badge and the window's words are translated apart, so only the flag can tell.
    expect(holdSaysBadge({ badge: 'Stil tot 23:00', keptQuiet: kept, badgeIsHold: true })).toBe(true);
    expect(holdSaysBadge({ badge: cause.words, causedBy: cause, badgeIsHold: false })).toBe(false);
    expect(holdSaysBadge({ badge: 'Quiet until 23:00', badgeIsHold: true })).toBe(false);
  });

  it('a kept window wins over a cause', () => {
    expect(holdView({ keptQuiet: kept, causedBy: cause })?.kind).toBe('window');
  });

  it('leaves out the heads-up line only when the page draws its hold', () => {
    const items = [{ id: 'quiet-window' }, { id: 'quiet-cause' }, { id: 'disk' }];
    expect(withoutHoldLine(items, { keptQuiet: kept }).map((n) => n.id)).toEqual(['quiet-cause', 'disk']);
    expect(withoutHoldLine(items, { causedBy: cause }).map((n) => n.id)).toEqual(['quiet-window', 'disk']);
    expect(withoutHoldLine(items, {})).toBe(items);
  });

  it('knows a held line from a line’s own quiet', () => {
    expect(heldLine({ quiet: { held: 'window' } })).toBe('window');
    expect(heldLine({ quiet: { held: 'cause' } })).toBe('cause');
    expect(heldLine({ quiet: {} })).toBeNull();
    expect(heldLine({})).toBeNull();
  });

  it('says a thing’s state in a list: its quiet, else its cause, else its line', () => {
    expect(thingStateWords({ line: 'Up', causedBy: cause }, NOW, ZONE)).toBe(cause.words);
    expect(thingStateWords({ line: 'Up', quietUntil: '2026-11-24T22:00:00Z' }, NOW, ZONE)).toBe(
      'Quiet until 23:00',
    );
    expect(thingStateWords({ line: 'Up', quietUntil: '2026-11-24T10:00:00Z' }, NOW, ZONE)).toBe('Up');
    expect(thingStateWords({}, NOW, ZONE)).toBeNull();
  });

  it('puts the person’s window before a cause, as the page does', () => {
    const both = { line: 'Up', causedBy: cause, quietUntil: '2026-11-24T22:00:00Z' };
    expect(thingStateWords(both, NOW, ZONE)).toBe('Quiet until 23:00');
    expect(holdView({ keptQuiet: kept, causedBy: cause })?.kind).toBe('window');
    // Once the window is over, the cause is what the list says.
    expect(thingStateWords({ ...both, quietUntil: '2026-11-24T10:00:00Z' }, NOW, ZONE)).toBe(cause.words);
  });
});

describe('what happened', () => {
  const history: ThingHistory = {
    thing: 'server:pve-02',
    days: 30,
    from: '2026-10-25T13:32:00Z',
    uptime: {
      text: 'Up 99.6 % in the last 30 days · down 3 times, 41 min',
      upPct: 99.6,
      downs: 3,
      downMinutes: 41,
      from: '2026-10-25T13:32:00Z',
    },
    incidents: [
      {
        id: 'inc_2',
        nature: 'down',
        words: 'Not answering',
        startedAt: '2026-11-24T12:50:00Z',
        endedAt: null,
        minutes: 42,
      },
      {
        id: 'inc_1',
        nature: 'problem',
        words: 'A disk is failing',
        startedAt: '2026-11-10T06:31:00Z',
        endedAt: '2026-11-10T08:36:00Z',
        minutes: 125,
        cause: { thing: 'server:pve-01', name: 'pve-01' },
      },
    ],
    alerts: [
      {
        title: 'Disk / is 93 % full',
        severity: 'warning',
        rule: 'disk.space_high',
        openedAt: '2026-11-23T20:00:00Z',
        resolvedAt: '2026-11-23T21:30:00Z',
      },
    ],
  };

  it('lists incidents newest first with when, how long and their cause', () => {
    const view = historyView(history, NOW, ZONE);
    expect(view.uptime).toContain('99.6 %');
    expect(view.rows.map((r) => [r.tone, r.words, r.open])).toEqual([
      ['bad', 'Not answering', true],
      ['warn', 'A disk is failing', false],
    ]);
    expect(view.rows[0]?.when).toBe('Today 13:50 · still going');
    expect(view.rows[1]?.when).toBe('10 Nov 07:31 · 2 h 5 min');
    expect(view.rows[1]?.cause).toBe('While pve-01 was down');
    expect(view.alerts[0]).toMatchObject({ tone: 'warn', when: 'Yesterday 21:00 · 1 h 30 min' });
    expect(view.empty).toBeNull();
  });

  it('puts what changed among the incidents, newest first, with who changed it (outside-changes.md)', () => {
    const view = historyView(
      {
        ...history,
        changes: [
          {
            id: 'och_2',
            kind: 'restart',
            words: 'Kernel updated to 6.12.1 and the server restarted',
            at: '2026-11-24T12:40:00Z',
            since: '2026-11-24T12:30:00Z',
            by: 'outside',
          },
          {
            id: 'och_1',
            kind: 'system',
            words: '12 updates were installed',
            at: '2026-11-20T03:10:00Z',
            by: 'whombat',
          },
        ],
      },
      NOW,
      ZONE,
    );
    expect(view.rows.map((r) => r.id)).toEqual(['inc_2', 'och_2', 'och_1', 'inc_1']);
    expect(view.rows[1]).toMatchObject({ tone: 'change', open: false, cause: 'Changed outside Whombat' });
    expect(view.rows[1]?.when).toBe('Today 13:40');
    expect(view.rows[2]?.cause).toBe('Changed by Whombat');
    expect(
      historyView({ ...history, incidents: [], alerts: [], changes: [] }, NOW, ZONE).empty,
    ).not.toBeNull();
  });

  it('says when server alerts could not be read and keeps the incident rows', () => {
    const partial = { ...history, alerts: undefined, alertsUnavailable: { serverName: 'pve-02' } };
    const empty = historyView({ ...partial, incidents: [] }, NOW, ZONE);
    expect(empty.empty).toContain('couldn’t read pve-02’s own alerts');
    const withIncidents = historyView(partial, NOW, ZONE);
    expect(withIncidents.empty).toBe(empty.empty);
    expect(withIncidents.rows.map((row) => row.id)).toEqual(history.incidents.map((row) => row.id));
  });

  it('leaves out a server’s offline alert that is the same outage as an incident', () => {
    const offline = {
      title: 'pve-02 isn’t checking in',
      severity: 'critical' as const,
      rule: 'agent.heartbeat_missing',
    };
    const view = historyView(
      {
        ...history,
        incidents: [
          ...history.incidents,
          {
            id: 'inc_0',
            nature: 'down',
            words: 'Not checking in',
            startedAt: '2026-11-17T07:22:00Z',
            endedAt: '2026-11-17T07:44:00Z',
            minutes: 22,
          },
        ],
        alerts: [
          // Opened a pass later than the incident: the same outage.
          { ...offline, openedAt: '2026-11-17T07:23:00Z', resolvedAt: '2026-11-17T07:44:00Z' },
          // Still open while the incident still lasts: the same.
          { ...offline, openedAt: '2026-11-24T12:51:00Z', resolvedAt: null },
          // An offline stretch with no incident of its own stays.
          { ...offline, openedAt: '2026-11-05T03:00:00Z', resolvedAt: '2026-11-05T03:09:00Z' },
          ...(history.alerts ?? []),
        ],
      },
      NOW,
      ZONE,
    );
    expect(view.alerts.map((a) => a.words)).toEqual(['pve-02 isn’t checking in', 'Disk / is 93 % full']);
    expect(view.alerts[0]?.when).toContain('5 Nov');
  });

  it('says nothing went wrong when the period is empty', () => {
    expect(historyView({ ...history, incidents: [], alerts: [] }, NOW, ZONE).empty).toBe(
      'Nothing went wrong in the last 30 days.',
    );
  });

  it('says how long in minutes, hours and days', () => {
    expect(durationWords(0)).toBe('1 min');
    expect(durationWords(41)).toBe('41 min');
    expect(durationWords(120)).toBe('2 h');
    expect(durationWords(27 * 60)).toBe('1 d 3 h');
  });
});

describe('change the limit', () => {
  const disk: Pick<ThingWatchCheck, 'check' | 'name' | 'limit' | 'perItem'> = {
    check: 'host.disk.space_high',
    name: 'Disks filling up',
    perItem: true,
    limit: {
      unit: '%',
      min: 1,
      max: 100,
      defaultValue: 90,
      value: 85,
      items: [{ subject: { id: '/mnt/backup', name: '/mnt/backup' }, value: 97 }],
    },
  };

  it('starts with the server’s own limit and says the default', () => {
    expect(limitView(disk)).toMatchObject({ value: 85, own: true, defaultValue: 90, unit: '%' });
    expect(limitView(disk)?.defaultWords).toContain('90 %');
  });

  it('for one item, starts with its own or the server’s and falls back to the server', () => {
    const own = limitView(disk, { id: '/mnt/backup', name: '/mnt/backup' });
    expect(own).toMatchObject({ value: 97, own: true, defaultValue: 85, name: '/mnt/backup' });
    expect(own?.defaultWords).toContain('follows the server');
    const other = limitView(disk, { id: '/', name: '/' });
    expect(other).toMatchObject({ value: 85, own: false });
  });

  it('says sensors have their own limits when the check has no default', () => {
    const temp = { ...disk, limit: { unit: '°C' as const, min: 1, max: 150, value: null, items: [] } };
    expect(limitView(temp)).toMatchObject({ value: null, own: false, defaultValue: null });
    expect(limitView(temp)?.defaultWords).toContain('each sensor');
  });

  it('offers it on a line of the check, for its item', () => {
    const line = { check: 'host.disk.space_high', subject: { id: '/mnt/backup', name: '/mnt/backup' } };
    expect(lineLimit(line, [disk])?.subject?.id).toBe('/mnt/backup');
    expect(lineLimit({ check: 'host.cpu.high' }, [disk])).toBeNull();
    expect(lineLimit(line, null)).toBeNull();
  });

  it('says the limit in What Whombat watches, with the items that have their own', () => {
    expect(limitLine(disk)).toEqual({
      words: 'Warns above 85 %',
      items: [{ subject: { id: '/mnt/backup', name: '/mnt/backup' }, words: 'above 97 %' }],
    });
    expect(
      limitLine({ limit: { ...(disk.limit as NonNullable<typeof disk.limit>), value: null, items: [] } })
        ?.words,
    ).toContain('the default');
    expect(limitLine({})).toBeNull();
  });

  it('says the limit that applies now under Change the limit', () => {
    expect(limitNow({ value: 90, unit: '%' })).toBe('Now 90 %');
    expect(limitNow({ value: null, unit: '°C' })).toContain('own');
  });

  it('reads a typed limit within its range', () => {
    const view = { min: 1, max: 100, unit: '%' };
    expect(parseLimit('95', view)).toBe(95);
    expect(parseLimit('92,5', view)).toBe(92.5);
    expect(parseLimit('0', view)).toEqual({ problem: expect.stringContaining('1 to 100') });
    expect(parseLimit('', view)).toHaveProperty('problem');
  });
});
