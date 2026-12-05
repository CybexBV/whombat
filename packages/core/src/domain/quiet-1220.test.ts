/**
 * Contracts 0.122.0, quiet notices (Whombat quiet-notices.md QN-01…QN-24; CT-1060…CT-1066): kinds of line, checks and
 * items, Ignore and quiet lines, What Whombat watches, the ops' bodies, Home's natures and the servers' checks.
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { QuietNoticeBody, SetThingWatchBody } from '../contracts/index.js';
import {
  HOST_OTHER_ALERT_CHECK,
  HOST_OTHER_HINT_CHECK,
  HOST_WATCH_CHECKS,
  hostAlertCheck,
  hostEntityName,
  hostHintCheck,
  hostHintNature,
  hostNoticeSubjectId,
} from './host-watch.js';
import {
  fillQuietWords,
  NoticeCheck,
  NoticeIgnore,
  NoticeQuiet,
  noticeNature,
  QUIET_WORDS,
  quietLine,
  quietWordsOf,
  stopWatchingLabel,
  THING_WATCH_CHECKS_MAX,
  THING_WATCH_EXCEPTIONS_MAX,
  ThingWatch,
  ThingWatchCheck,
} from './quiet.js';
import { ThingPageNotice } from './thing-page.js';

const ok = (schema: z.ZodType, value: unknown) =>
  expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(true);
const no = (schema: z.ZodType, value: unknown) =>
  expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(false);

const AT = '2026-10-22T10:15:00.000Z';
const JOHN = { id: 'prn_john0000000001', name: 'John' };
const hallway = { id: 'device:64a1c3f00e2b', name: 'Hallway AP' };
const ignore = { lifts: 'fixed', words: 'Until it’s back online.' } as const;
const quiet = { state: 'ignored', words: 'until it’s back online', by: JOHN, at: AT } as const;

describe('kinds of line, checks and items (CT-1060)', () => {
  it('takes checks of two parts or more in lower case', () => {
    for (const c of ['unifi.device_offline', 'host.hint.system.updates']) ok(NoticeCheck, c);
    for (const c of ['unifi', 'Unifi.offline', 'unifi..offline']) no(NoticeCheck, c);
  });

  it('ends an Ignore only in a known way, and quiets a line only by a person', () => {
    ok(NoticeIgnore, ignore);
    no(NoticeIgnore, { lifts: 'forever', words: 'Until it’s back online.' });
    ok(NoticeQuiet, quiet);
    // Stopped is for an item no longer watched, never a line's quiet.
    no(NoticeQuiet, { ...quiet, state: 'stopped' });
    no(NoticeQuiet, { ...quiet, by: { id: 'john', name: 'John' } });
  });

  it('reads an older line’s kind from its tone and link', () => {
    expect(noticeNature({ tone: 'info' })).toBe('fyi');
    expect(noticeNature({ tone: 'info', link: { kind: 'ask' } })).toBe('fyi');
    expect(noticeNature({ tone: 'warn', link: { kind: 'ask' } })).toBe('problem');
    expect(noticeNature({ tone: 'bad', link: { kind: 'url' } })).toBe('you');
    expect(noticeNature({ tone: 'bad' })).toBe('you');
    expect(noticeNature({ tone: 'info', nature: 'you' })).toBe('you');
    expect(noticeNature({ tone: 'bad', nature: 'fyi', link: { kind: 'ask' } })).toBe('fyi');
  });
});

describe('the words (CT-1060)', () => {
  it('fills the menu’s and the toasts’ words', () => {
    expect(fillQuietWords(QUIET_WORDS.menu, { title: 'Hallway AP is offline' })).toContain(
      'Hallway AP is offline',
    );
    expect(fillQuietWords(QUIET_WORDS.toastStopped, { name: 'Attic AP' })).toContain('Attic AP');
    expect(fillQuietWords(QUIET_WORDS.toastWatched, {})).toContain('{name}');
  });

  it('words a quiet line with or without who', () => {
    expect(quietLine(quiet)).toBe('Ignored by John until it’s back online');
    expect(quietLine({ state: 'snoozed', words: 'until tomorrow 09:00', by: JOHN })).toBe(
      'Snoozed by John until tomorrow 09:00',
    );
    expect(quietLine({ state: 'ignored', words: 'until it resolves' })).toBe('Ignored until it resolves');
    expect(quietLine({ state: 'snoozed', words: 'until tomorrow 09:00' })).toBe(
      'Snoozed until tomorrow 09:00',
    );
    expect(stopWatchingLabel(hallway)).toBe('Stop watching Hallway AP');
    expect(stopWatchingLabel()).toBe(QUIET_WORDS.stopThis);
  });

  it('turns Ignore’s sentence into a quiet line’s words', () => {
    expect(quietWordsOf('Until it’s back online.')).toBe('until it’s back online');
    expect(quietWordsOf(' Until the week resets. ')).toBe('until the week resets');
    expect(quietWordsOf('until it’s renewed')).toBe('until it’s renewed');
    for (const c of HOST_WATCH_CHECKS)
      ok(NoticeQuiet, { state: 'ignored', words: quietWordsOf(c.words), at: AT });
  });
});

describe('a line on a thing’s page (CT-1061)', () => {
  const line = {
    id: 'device_offline-64a1c3f00e2b',
    tone: 'warn',
    icon: 'network',
    title: 'Hallway AP is offline',
    link: { kind: 'ask', label: 'Look into it', question: 'Why is Hallway AP offline in UniFi?' },
  } as const;

  it('carries its kind, check, item, Ignore and quiet', () => {
    ok(ThingPageNotice, {
      ...line,
      nature: 'problem',
      check: 'unifi.device_offline',
      subject: hallway,
      ignore,
    });
    ok(ThingPageNotice, line);
    no(ThingPageNotice, { ...line, check: 'offline' });
  });
});

describe('What Whombat watches (CT-1062)', () => {
  const check = {
    check: 'unifi.device_offline',
    name: 'Access points and switches going offline',
    nature: 'problem',
    on: true,
    perItem: true,
    exceptions: [
      {
        subject: { id: 'device:garage', name: 'Garage AP' },
        state: 'ignored',
        words: 'until it’s back',
        by: JOHN,
        at: AT,
      },
      {
        subject: { id: 'device:attic', name: 'Attic AP' },
        state: 'stopped',
        words: QUIET_WORDS.always,
        at: AT,
      },
    ],
  } as const;

  it('keeps to its bounds', () => {
    const many = Array.from({ length: THING_WATCH_EXCEPTIONS_MAX + 1 }, () => check.exceptions[1]);
    no(ThingWatchCheck, { ...check, exceptions: many });
    ok(ThingWatchCheck, { ...check, exceptions: many.slice(1) });
    no(ThingWatch, {
      checks: Array.from({ length: THING_WATCH_CHECKS_MAX + 1 }, () => check),
      mayChange: true,
    });
  });
});

describe('the ops (CT-1063)', () => {
  it('takes a time only for a snooze, and switches a check off for a whole item', () => {
    ok(QuietNoticeBody, { notice: { check: 'unifi.device_offline', subject: hallway.id }, how: 'ignore' });
    ok(QuietNoticeBody, {
      notice: { check: 'conn.signin' },
      how: 'snooze',
      until: '2026-10-23T09:00:00+02:00',
    });
    no(QuietNoticeBody, {
      notice: { check: 'conn.signin' },
      how: 'ignore',
      until: '2026-10-23T09:00:00+02:00',
    });
    // A check switches off for an item named in full, or for the whole thing.
    ok(SetThingWatchBody, { check: 'unifi.device_offline', subject: hallway, watched: false });
    ok(SetThingWatchBody, { check: 'unifi.device_offline', watched: true });
    no(SetThingWatchBody, { check: 'unifi.device_offline', subject: hallway.id, watched: false });
  });
});

describe('servers (CT-1066)', () => {
  it('has one check per rule and hint kind, each valid', () => {
    expect(new Set(HOST_WATCH_CHECKS.map((c) => c.check)).size).toBe(HOST_WATCH_CHECKS.length);
    for (const c of HOST_WATCH_CHECKS) {
      expect(c.rule === undefined, c.check).not.toBe(c.hint === undefined);
      expect(c.check, c.check).toBe(c.rule ? `host.${c.rule}` : `host.hint.${c.hint}`);
      ok(NoticeCheck, c.check);
      ok(ThingWatchCheck, {
        check: c.check,
        name: c.name,
        nature: c.nature,
        on: true,
        perItem: c.perItem,
        exceptions: [],
      });
      ok(NoticeIgnore, { lifts: c.lifts, words: c.words });
      expect(c.words, c.check).toMatch(/^Until .+\.$/);
      expect(c.lifts, c.check).not.toBe('period');
    }
  });

  it('has Whombat’s own hints, each with its kind and whether it starts on', () => {
    const own = [
      'agent.update_failed',
      'agent.needs_install',
      'backup_place.cleanup',
      'backup_place.space',
      'restore_test.failed',
    ];
    expect(own.map((k) => hostHintCheck(k).nature)).toEqual(['you', 'you', 'you', 'fyi', 'problem']);
    // What a backup place's lines say starts off (backup-places.md); a backup that didn't come back in a restore
    // test starts on (backup-trust.md).
    expect(own.slice(2).map((k) => hostHintCheck(k).startsOn)).toEqual([false, false, true]);
  });

  it('finds a check by rule or kind, and names one a newer hub has', () => {
    expect(hostAlertCheck('disk.space_high').check).toBe('host.disk.space_high');
    expect(hostAlertCheck('guest.stopped')).toMatchObject({
      check: 'host.guest.stopped',
      startsOn: true,
      perItem: true,
      nature: 'problem',
    });
    expect(hostAlertCheck('agent.heartbeat_missing').words).toBe('Until it checks in again.');
    expect(hostHintCheck('system.updates').nature).toBe('fyi');
    const newer = hostAlertCheck('gpu.temp_high');
    expect([newer.check, newer.nature, newer.perItem]).toEqual(['host.gpu.temp_high', 'problem', true]);
    expect(hostAlertCheck('GPU hot').check).toBe(HOST_OTHER_ALERT_CHECK);
    expect(hostHintCheck('gpu.near_limit').check).toBe('host.hint.gpu.near_limit');
    expect(hostHintCheck('').check).toBe(HOST_OTHER_HINT_CHECK);
  });

  it('raises a hint’s kind at warning where the check says so', () => {
    expect(hostHintNature(hostHintCheck('incus.pool_full'), 'info')).toBe('fyi');
    expect(hostHintNature(hostHintCheck('incus.pool_full'), 'warning')).toBe('problem');
    expect(hostHintNature(hostHintCheck('unraid.notification'), 'warning')).toBe('you');
    expect(hostHintNature(hostHintCheck('sensor.near_limit'), 'warning')).toBe('fyi');
  });

  it('keys a line’s item by the hub’s entity, only for checks about one item', () => {
    const space = hostAlertCheck('disk.space_high');
    expect(hostNoticeSubjectId(space, 'fs:/mnt/data')).toBe('fs:/mnt/data');
    expect(hostNoticeSubjectId(space, 'host')).toBeUndefined();
    expect(hostNoticeSubjectId(space, undefined)).toBeUndefined();
    expect(hostNoticeSubjectId(hostAlertCheck('time.unsynced'), 'host')).toBeUndefined();
    expect(hostNoticeSubjectId(hostHintCheck('guests.unhealthy'), 'docker')).toBeUndefined();
    expect(hostEntityName('fs:/mnt/data')).toBe('/mnt/data');
    expect(hostEntityName('incus-pool:default')).toBe('default');
    expect(hostEntityName('pve/101')).toBe('pve/101');
  });
});
