import { describe, expect, it } from 'vitest';
import {
  type BoxLinkState,
  controlKnowsBox,
  linkActive,
  linkBackupUse,
  linkRuns,
  linkSendsPush,
} from './link';

const STATES: readonly BoxLinkState[] = ['off', 'starting', 'on', 'grace', 'ended'];
const where = (allows: (state: BoxLinkState) => boolean) => STATES.filter(allows);

describe('Link gates', () => {
  it('follow control: Link runs on and in grace, control knows any box but one turned off', () => {
    expect(where(linkActive)).toEqual(['starting', 'on', 'grace']);
    expect(where(linkRuns)).toEqual(['on', 'grace']);
    expect(where(controlKnowsBox)).toEqual(['starting', 'on', 'grace', 'ended']);
  });

  it('a security push still goes once Link ended, never once the owner turned it off', () => {
    expect(where((s) => linkSendsPush(s, 'security'))).toEqual(['starting', 'on', 'grace', 'ended']);
    for (const kind of ['message', 'mention', 'approval', 'run', 'update', 'backup', 'generic'] as const) {
      expect(
        where((s) => linkSendsPush(s, kind)),
        kind,
      ).toEqual(['on', 'grace']);
    }
  });
});

describe('linkBackupUse', () => {
  const on = { on: true };
  const counting = { on: false, deleteAt: 1_800_000_000 };

  it('writes only while Link Backup is on and the box’s own Link runs', () => {
    expect(linkBackupUse('on', on)).toBe('write');
    expect(linkBackupUse('grace', on)).toBe('write');
    // The status the box keeps may be older than its own Link's end: control refuses new copies then.
    expect(linkBackupUse('ended', on)).toBe('read');
    expect(linkBackupUse('starting', on)).toBe('read');
  });

  it('reads while the copies count down to their deletion, whatever the time looks like', () => {
    expect(linkBackupUse('on', counting)).toBe('read');
    expect(linkBackupUse('ended', counting)).toBe('read');
    expect(linkBackupUse('on', { on: false, deleteAt: '2027-01-08T10:00:00Z' })).toBe('read');
    // On with a delete date (an end control is settling): read-only all the same.
    expect(linkBackupUse('on', { on: true, deleteAt: '2027-01-08T10:00:00Z' })).toBe('read');
  });

  it('nothing without a status, when nothing is kept, or once the owner turned Link off', () => {
    expect(linkBackupUse('on', null)).toBe('none');
    expect(linkBackupUse('on', undefined)).toBe('none');
    expect(linkBackupUse('on', { on: false })).toBe('none');
    expect(linkBackupUse('on', { on: false, deleteAt: null })).toBe('none');
    expect(linkBackupUse('off', on)).toBe('none');
    expect(linkBackupUse('off', counting)).toBe('none');
  });
});
