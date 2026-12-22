import { describe, expect, it } from 'vitest';
import { FIXTURE_FLOWS_VIEW } from './fixtures';
import { newsText, releaseName } from './flowsText';
import type { DeskFlowChange, DeskFlowShip } from './types';
import { changeSay, changesInOrder, withChanges } from './wayText';
import { screenWords } from './words';

const fw = screenWords('en').flows;
const nl = screenWords('nl').flows;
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

  it('says where each change is in a few plain words', () => {
    const say = (c: Partial<DeskFlowChange>) => changeSay(change(c), fw, { timeZone: 'Europe/Amsterdam' });
    expect(say({ done: 2, of: 3 })).toContain('2 of 3');
    // A share of the whole isn't parts anyone counts.
    expect(say({ done: 40, of: 100 })).toBe(fw.change.checking);
    expect(say({ stop: 'join', state: 'fixing' })).toBe(fw.change.chipFixing);
    expect(say({ state: 'fixing' })).toBe(fw.change.notYet);
    expect(say({ state: 'fixing', cause: 'machine' })).toBe(fw.change.machine);
    expect(say({ stop: 'join', state: 'waiting', ahead: 2 })).toContain('2 ahead');
    expect(say({ stop: 'join', state: 'passed', at: '2026-10-27T12:58:00Z' })).toContain('13:58');
    // A release that stopped is the release's own: the change itself waits.
    expect(say({ stop: 'release', state: 'fixing' })).toBe(fw.change.releaseWaits);
  });

  it('reads the changes from a feed’s tests and its land where the feed doesn’t name them', () => {
    const plain: DeskFlowShip = {
      ...ship,
      changes: undefined,
      tests: [
        { label: 'thetitan', what: 't3/room-screens', state: 'running', progress: 66 },
        { label: 'thetitan', what: 't3/notes', state: 'failed' },
        { label: 'thetitan', what: 't3/old', state: 'passed' },
      ],
      land: { now: { label: 'land', what: 't3/receipts', state: 'running' }, queue: ['t3/wave-5'] },
    };
    expect(withChanges(plain)?.changes?.map((c) => [c.title, c.stop, c.state])).toEqual([
      ['receipts', 'join', 'running'],
      ['room-screens', 'check', 'running'],
      ['notes', 'check', 'fixing'],
      ['wave-5', 'join', 'waiting'],
    ]);
  });

  it('gives a change without a time left that of the run with its name', () => {
    const timed = withChanges({
      ...ship,
      tests: [{ label: 'the-falcon', what: 'A change', state: 'running', etaS: 40 }],
      changes: [change({})],
    });
    expect(timed?.changes?.[0]?.etaS).toBe(40);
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
});
