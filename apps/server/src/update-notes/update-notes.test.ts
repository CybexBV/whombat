/**
 * The note about an update (docs/decisions/update-notes.md), its pure parts: the changelog's days between two releases,
 * what changed on the box, Whombat's own words, the Inbox item, and which note shows.
 */
import { UPDATE_NOTE_MAX, type UpdateNoteFacts } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { changelogBetween, headingDate, parseChangelog, releaseDate, whombatPoint } from './changelog';
import {
  boxChanges,
  cleanNote,
  mergedRuns,
  type NoteRow,
  namesRelease,
  parseOsRelease,
  plainNote,
  runsDiggerAlone,
  shownNote,
  UPDATE_NOTE_SHOWS_MS,
  updateNoteItem,
  WHATS_NEW_HREF,
} from './facts';

it('can skip waiting for a separate engine version only after a Digger-only runner reports', () => {
  const runner = { connected: true, seenAt: null };
  const hermes = { ready: false, problem: 'missing' as const, detail: null, version: null };
  const digger = { ready: true, problem: null, detail: null };
  expect(runsDiggerAlone({ runner, hermes, digger })).toBe(true);
  expect(runsDiggerAlone({ runner, hermes })).toBe(false);
  expect(runsDiggerAlone({ runner, hermes: null, digger })).toBe(false);
  expect(runsDiggerAlone({ runner, hermes, digger: { ...digger, ready: false } })).toBe(false);
  expect(runsDiggerAlone({ runner: { ...runner, connected: false }, hermes, digger })).toBe(false);
});

const CHANGELOG = `# What's new in Whombat

New things and fixes you can notice, newest first.

## 29 November 2026

- Dusty tells you what an update brought.

## 28 November 2026

- Keep a copy of your backups somewhere else: under Settings you can add a
  bucket at an S3 storage.
- Does it really work? Pages can test a service.

## 27 November 2026

- Live faces.

---

For those who keep this file: newest first.

## 1 January 2027

- Never read.
`;

describe('the changelog between two releases', () => {
  const days = parseChangelog(CHANGELOG);

  it('reads the days and joins a point’s lines, up to the first ---', () => {
    expect(days.map((d) => d.date)).toEqual(['20261129', '20261128', '20261127']);
    expect(days[1]?.points).toEqual([
      'Keep a copy of your backups somewhere else: under Settings you can add a bucket at an S3 storage.',
      'Does it really work? Pages can test a service.',
    ]);
  });

  it('dates headings and releases', () => {
    expect(headingDate('28 November 2026')).toBe('20261128');
    expect(headingDate('Soon')).toBeNull();
    expect(releaseDate('whombat-20261129.3')).toBe('20261129');
    expect(releaseDate('0.320.0')).toBeNull();
  });

  it('takes the days from the earlier release’s day up to this one’s, newest first, or that day’s own', () => {
    const picked = changelogBetween(days, 'whombat-20261127.4', 'whombat-20261129.1');
    expect(picked.map((d) => d.day)).toEqual(['29 November 2026', '28 November 2026', '27 November 2026']);
    // Both on one day: that day's own; the earlier can't be dated: only this day's.
    expect(changelogBetween(days, 'whombat-20261128.1', 'whombat-20261128.2').map((d) => d.day)).toEqual([
      '28 November 2026',
    ]);
    expect(changelogBetween(days, null, 'whombat-20261127.9').map((d) => d.day)).toEqual([
      '27 November 2026',
    ]);
    expect(changelogBetween(days, 'whombat-20261127.1', 'not-a-release')).toEqual([]);
  });
});

describe('the changelog’s points for Whombat and for Home', () => {
  const days = parseChangelog(`# What's new in Whombat

## 18 December 2026

- [Home] Scenes can dim the lights slowly.
- [Whombat and Home] Your passkey opens both
  apps.
- [Whombat] Servers show their disks.
- [Beta] Tags that name no app stay as written.

## 17 December 2026

- [Whombat Home] Cameras show live pictures.
`);

  it('tells Whombat’s points and the shared ones without their tags, never one about Home alone', () => {
    expect(whombatPoint('[Home] Scenes.')).toBeNull();
    expect(whombatPoint('[Both] Sign-in.')).toBe('Sign-in.');
    expect(whombatPoint('Chats load faster.')).toBe('Chats load faster.');
    expect(days.map((d) => d.points)).toEqual([
      [
        'Your passkey opens both apps.',
        'Servers show their disks.',
        '[Beta] Tags that name no app stay as written.',
      ],
      [],
    ]);
  });

  it('leaves a day with only Home’s points out of an update’s note', () => {
    expect(changelogBetween(days, 'whombat-20261217.1', 'whombat-20261218.1').map((d) => d.day)).toEqual([
      '18 December 2026',
    ]);
    expect(changelogBetween(days, null, 'whombat-20261217.2')).toEqual([]);
  });
});

describe('what changed on the box', () => {
  const before = {
    whombat: '0.320.0',
    assistant: '0.23.4',
    system: '26.05',
    systemBuild: '26.05.20260924.aaa',
    kernel: '6.12.40',
  };

  it('names each part that moved, only parts known on both sides, and a new system version as such', () => {
    const after = {
      whombat: '0.321.0',
      assistant: '0.23.5',
      system: '26.05',
      systemBuild: '26.05.20261128.bbb',
    };
    expect(boxChanges(before, after)).toEqual([
      { part: 'whombat', before: '0.320.0', after: '0.321.0' },
      { part: 'assistant', before: '0.23.4', after: '0.23.5' },
      { part: 'system', before: '26.05.20260924.aaa', after: '26.05.20261128.bbb', sameVersion: true },
    ]);
    // A new system version as such, and nothing without an earlier record.
    const newer = { ...before, system: '26.11', systemBuild: '26.11.20261201.ccc' };
    expect(boxChanges(before, newer)).toEqual([{ part: 'system', before: '26.05', after: '26.11' }]);
    expect(boxChanges(null, newer)).toEqual([]);
  });

  it('keeps what an earlier record knew and the new one doesn’t yet', () => {
    expect(mergedRuns({ assistant: '0.23.5', whombat: '0.1' }, { whombat: '0.2' })).toEqual({
      assistant: '0.23.5',
      whombat: '0.2',
    });
  });

  it('reads os-release', () => {
    expect(parseOsRelease('ID=nixos\nVERSION_ID="26.05"\nBUILD_ID="26.05.20260924.aaa"\n')).toMatchObject({
      VERSION_ID: '26.05',
      BUILD_ID: '26.05.20260924.aaa',
    });
  });
});

const facts = (over: Partial<UpdateNoteFacts> = {}): UpdateNoteFacts => ({
  at: '2026-11-29T03:00:00.000Z',
  changes: [
    { part: 'assistant', before: '0.23.4', after: '0.23.5' },
    { part: 'system', before: 'a', after: 'b', sameVersion: true },
    { part: 'kernel', before: '6.12.40', after: '6.12.41' },
  ],
  changelog: [{ day: '29 November 2026', points: ['Dusty tells you what an update brought.'] }],
  ...over,
});

describe('Whombat’s own words', () => {
  it('says what changed and why, the kernel with the system once, in the person’s language', () => {
    const en = plainNote(facts(), 'en-GB');
    expect(en).toContain('assistant');
    expect(en).toContain('security');
    expect(en).not.toContain('kernel');
    expect(en).toContain('What’s new');
    const nl = plainNote(facts(), 'nl-NL');
    expect(nl).toContain('beveiliging');
    expect(nl).not.toEqual(en);
  });
});

const row = (over: Partial<NoteRow> = {}): NoteRow => ({
  releaseId: 'whombat-20261129.1',
  installedAt: new Date('2026-11-29T03:00:00Z'),
  facts: facts(),
  state: 'written',
  note: 'Whombat was updated overnight.  Your assistant got a newer engine.',
  ...over,
});

describe('the Inbox item', () => {
  it('is a calm heads-up with the note and See what’s new', () => {
    const item = updateNoteItem(row(), 'en-GB');
    expect(item).toMatchObject({
      id: 'update_note:whombat-20261129.1',
      ref: { kind: 'update_note', id: 'whombat-20261129.1' },
      severity: 'info',
      nature: 'fyi',
      title: 'Whombat was updated',
      body: 'Whombat was updated overnight. Your assistant got a newer engine.',
      href: WHATS_NEW_HREF,
    });
    expect(item.actions).toEqual([expect.objectContaining({ kind: 'open', href: WHATS_NEW_HREF })]);
  });

  it('tells it in Whombat’s own words when no note was written', () => {
    const item = updateNoteItem(row({ state: 'plain', note: null }), 'en-GB');
    expect(item.body).toBe(plainNote(facts(), 'en-GB'));
  });

  it('keeps a note to one paragraph within the body, and spots release names', () => {
    expect(cleanNote(`a\n\nb ${'x'.repeat(700)}`).length).toBe(UPDATE_NOTE_MAX);
    expect(namesRelease('You now run whombat-20261129.1.')).toBe(true);
    expect(namesRelease('Your assistant got newer.')).toBe(false);
  });
});

describe('which note shows', () => {
  const now = new Date('2026-11-30T09:00:00Z');

  it('the newest update’s: a newer note takes an older one’s place', () => {
    const older = row({ releaseId: 'whombat-20261128.1', installedAt: new Date('2026-11-28T03:00:00Z') });
    expect(shownNote([older, row()], now)?.releaseId).toBe('whombat-20261129.1');
  });

  it('nothing while the newest is still being written', () => {
    expect(
      shownNote([row(), row({ releaseId: 'whombat-20261130.1', installedAt: now, state: 'writing' })], now),
    ).toBeNull();
  });

  it('goes by itself a week after its update', () => {
    const later = new Date(row().installedAt.getTime() + UPDATE_NOTE_SHOWS_MS);
    expect(shownNote([row()], new Date(later.getTime() - 1))).not.toBeNull();
    expect(shownNote([row()], later)).toBeNull();
  });
});
