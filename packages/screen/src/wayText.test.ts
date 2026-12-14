import { describe, expect, it } from 'vitest';
import { FIXTURE_FLOWS_VIEW } from './fixtures';
import { newsText, releaseName } from './flowsText';
import type { DeskFlowChange, DeskFlowShip } from './types';
import { changeLook, changesInOrder, outToday, releaseLook, wayAlert, wayHeading } from './wayText';
import { screenWords } from './words';

const fw = screenWords('en').flows;
const nl = screenWords('nl').flows;
const NOW = Date.parse('2026-10-27T13:34:20Z');
const ship = FIXTURE_FLOWS_VIEW.ship as DeskFlowShip;
const change = (over: Partial<DeskFlowChange>): DeskFlowChange => ({
  id: 'c_test0000000',
  title: 'A change',
  stop: 'check',
  state: 'running',
  ...over,
});

describe('the changes on their way', () => {
  it('puts those on their way first, the furthest along first and one being fixed before the rest at its stop', () => {
    const order = changesInOrder([
      change({ id: 'out_old', stop: 'out', state: 'passed', at: '2026-10-27T10:00:00Z' }),
      change({ id: 'check_run' }),
      change({ id: 'out_new', stop: 'out', state: 'passed', at: '2026-10-27T12:00:00Z' }),
      change({ id: 'check_fix', state: 'fixing' }),
      change({ id: 'join_wait', stop: 'join', state: 'waiting' }),
      change({ id: 'release', stop: 'release', state: 'waiting' }),
    ]).map((c) => c.id);
    expect(order).toEqual(['release', 'join_wait', 'check_fix', 'check_run', 'out_new', 'out_old']);
  });

  it('lists what went out on the Whombat’s own day, newest first', () => {
    const out = (id: string, at: string) => change({ id, stop: 'out', state: 'passed', at });
    const list = outToday(
      [
        out('yesterday', '2026-10-26T22:30:00Z'),
        out('early', '2026-10-26T23:30:00Z'),
        out('late', '2026-10-27T12:00:00Z'),
        change({ id: 'going' }),
      ],
      NOW,
      'Europe/Amsterdam',
    ).map((c) => c.id);
    expect(list).toEqual(['late', 'early']);
  });

  it('says where each change is in plain words, with how far its stop is', () => {
    const look = (c: Partial<DeskFlowChange>) =>
      changeLook(change(c), fw, { now: NOW, timeZone: 'Europe/Amsterdam' });
    const checking = look({ done: 2, of: 3, etaS: 95, where: 'thetitan' });
    expect(checking).toMatchObject({ tone: 'live', stop: 0, pct: 67, etaS: 95, where: 'on thetitan' });
    expect(checking.say).toContain('2 of 3');
    // Running without parts: a sliding bar.
    expect(look({}).pct).toBeUndefined();
    expect(look({ state: 'fixing' })).toMatchObject({ tone: 'fix', pct: 100, chip: fw.change.chipFixing });
    expect(look({ stop: 'join', state: 'waiting', ahead: 2 }).say).toContain('2 ahead');
    expect(look({ stop: 'join', state: 'waiting', ahead: 2 }).chip).not.toContain('ahead');
    // A release that stopped is the release card's: the change itself waits, amber.
    expect(look({ stop: 'release', state: 'fixing' })).toMatchObject({
      tone: 'wait',
      say: fw.change.releaseWaits,
    });
    expect(look({ stop: 'out', state: 'passed', at: '2026-10-27T12:58:00Z' })).toMatchObject({
      tone: 'done',
      stop: 3,
      say: 'In Beta since 13:58',
    });
    // Another project's change is out once it joined.
    expect(look({ stop: 'out', state: 'passed', ships: false, at: '2026-10-27T12:58:00Z' }).say).toBe(
      'Joined at 13:58',
    );
  });

  it('heads the column with how many are on their way, and which need fixing or wait', () => {
    expect(wayHeading(ship.changes ?? [], fw)).toBe('4 changes · 1 being fixed');
    expect(wayHeading([change({ state: 'waiting' })], fw)).toBe('1 change · 1 waiting');
    expect(wayHeading([change({ stop: 'out', state: 'passed' })], fw)).toBe(fw.way.nothing);
    expect(wayHeading([change({}), change({ id: 'c_two0000000' })], nl)).toBe('2 wijzigingen');
  });

  it('names a release by its day and number', () => {
    expect(releaseName('whombat-20261205.10', fw, 'en')).toBe('5 Dec · no. 10');
    expect(releaseName('whombat-20261205.10', nl, 'nl')).toBe('5 dec · nr. 10');
    expect(releaseName('0.361.2', fw, 'en')).toBe('0.361.2');
    expect(releaseName(undefined, fw, 'en')).toBe('–');
    // The newest event and the servers' work say it the same way.
    expect(newsText({ kind: 'beta', at: '', what: 'whombat-20261205.16' }, fw, 'en')).toBe(
      '5 Dec · no. 16 is in Beta',
    );
  });

  it('says how the next release is getting on, and keeps red for one that stopped', () => {
    const opts = { now: NOW, timeZone: 'Europe/Amsterdam' };
    expect(releaseLook(ship, fw, opts)).toMatchObject({
      tone: 'live',
      say: 'Being built with 1 change · then Beta',
    });
    const stopped = {
      ...ship,
      release: {
        ...ship.release,
        candidate: { label: 'r', state: 'failed' as const, at: '2026-10-27T13:02:00Z' },
      },
    };
    expect(releaseLook(stopped, fw, opts)).toMatchObject({
      tone: 'bad',
      title: fw.release.stoppedTitle,
      right: 'at 14:02',
    });
    const waiting = { ...ship, release: { ...ship.release, candidate: undefined } };
    expect(releaseLook(waiting, fw, opts)).toMatchObject({ tone: 'wait', say: fw.release.readyOne });
    const calm = { ...waiting, changes: [] };
    expect(releaseLook(calm, fw, opts)).toMatchObject({ tone: 'idle', say: fw.release.allIn });
  });

  it('calls for people only for a stopped release, last night’s failed check or an app that failed', () => {
    expect(wayAlert(ship)).toBe(false);
    expect(wayAlert({ ...ship, changes: [change({ state: 'fixing' })] })).toBe(false);
    expect(wayAlert({ ...ship, night: { state: 'failed' } })).toBe(true);
    expect(wayAlert({ ...ship, apps: [{ platform: 'ios', job: { label: 'Mac', state: 'failed' } }] })).toBe(
      true,
    );
  });
});
