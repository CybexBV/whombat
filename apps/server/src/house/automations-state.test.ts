import { describe, expect, it } from 'vitest';
import {
  firstOwnership,
  type HouseAutomationOwnership,
  houseCopy,
  nextOwnership,
  serverRuns,
} from './automations-state';

/** A step the test expects to change the row. */
function must<T>(value: T | null): T {
  if (value === null) throw new Error('expected a change');
  return value;
}

const NOW = new Date('2026-12-04T10:00:00Z');
const LATER = new Date('2026-12-04T10:05:00Z');

function step(row: HouseAutomationOwnership, ...events: Parameters<typeof nextOwnership>[1][]) {
  let cur = row;
  for (const e of events) cur = nextOwnership(cur, e, NOW) ?? cur;
  return cur;
}

const on = (target: 'house' | 'server', newVersion = false) =>
  ({
    kind: 'set',
    enabled: true,
    target,
    reasons: [target === 'house' ? 'all_native' : 'uses_bridge'],
    newVersion,
  }) as const;
const off = (target: 'house' | 'server' = 'house') =>
  ({ kind: 'set', enabled: false, target, reasons: ['all_native'], newVersion: false }) as const;

describe('house automation ownership', () => {
  it('runs where placement puts it when nobody else may run it', () => {
    const house = firstOwnership(true, 'house', ['all_native']);
    expect(house).toMatchObject({ owner: 'house', state: 'running_in_house', revision: 1 });
    expect(houseCopy(house)).toBe('run');
    expect(serverRuns(house)).toBe(false);

    const server = firstOwnership(true, 'server', ['uses_bridge']);
    expect(server).toMatchObject({ owner: 'server', state: 'running_in_server' });
    expect(serverRuns(server)).toBe(true);
    expect(houseCopy(server)).toBe('none');
  });

  it('turns a house-run automation off only once the house service confirmed it stopped', () => {
    const running = firstOwnership(true, 'house', ['all_native']);
    const turning = nextOwnership(running, off(), NOW);
    expect(turning).toMatchObject({ owner: 'house', state: 'turning_off', revision: 2, pendingSince: NOW });
    expect(houseCopy(must(turning))).toBe('stop');
    // An answer about the older revision changes nothing.
    expect(nextOwnership(must(turning), { kind: 'house_ack', revision: 1, stopped: true }, LATER)).toBeNull();
    // Still running a step of it: stays Turning off.
    const busy = nextOwnership(must(turning), { kind: 'house_ack', revision: 2, stopped: false }, LATER);
    expect(busy?.state).toBe('turning_off');
    const done = nextOwnership(must(busy), { kind: 'house_ack', revision: 2, stopped: true }, LATER);
    expect(done).toMatchObject({ owner: null, state: 'off', pendingSince: null, houseAckRevision: 2 });
  });

  it('turns a server-run automation off at once', () => {
    const running = firstOwnership(true, 'server', ['uses_bridge']);
    const stopped = nextOwnership(running, off('server'), NOW);
    expect(stopped).toMatchObject({ owner: null, state: 'off', revision: 2 });
    expect(serverRuns(must(stopped))).toBe(false);
  });

  it('moves from the house to the server only after the house confirmed it stopped', () => {
    const running = firstOwnership(true, 'house', ['all_native']);
    const moving = nextOwnership(
      running,
      { kind: 'placed', target: 'server', reasons: ['uses_bridge'] },
      NOW,
    );
    expect(moving).toMatchObject({
      owner: 'house',
      state: 'moving_to_server',
      revision: 2,
      pendingSince: NOW,
    });
    // Neither engine runs it twice: the server waits, the house stops it.
    expect(serverRuns(must(moving))).toBe(false);
    expect(houseCopy(must(moving))).toBe('stop');
    const moved = nextOwnership(must(moving), { kind: 'house_ack', revision: 2, stopped: true }, LATER);
    expect(moved).toMatchObject({ owner: 'server', state: 'running_in_server', pendingSince: null });
    expect(serverRuns(must(moved))).toBe(true);
    expect(houseCopy(must(moved))).toBe('none');
  });

  it('moves from the server to the house: the server stops first, then the house takes the revision', () => {
    const running = firstOwnership(true, 'server', ['uses_bridge']);
    const moving = nextOwnership(running, { kind: 'placed', target: 'house', reasons: ['all_native'] }, NOW);
    expect(moving).toMatchObject({ owner: 'server', state: 'moving_to_house', revision: 2 });
    expect(serverRuns(must(moving))).toBe(false);
    expect(houseCopy(must(moving))).toBe('none');
    const handed = nextOwnership(must(moving), { kind: 'server_stopped' }, NOW);
    expect(handed).toMatchObject({ owner: 'house', state: 'moving_to_house' });
    expect(houseCopy(must(handed))).toBe('run');
    const moved = nextOwnership(must(handed), { kind: 'house_ack', revision: 2, stopped: false }, LATER);
    expect(moved).toMatchObject({ owner: 'house', state: 'running_in_house', pendingSince: null });
  });

  it('raises the revision for a new version and keeps a settled row when nothing changed', () => {
    const running = firstOwnership(true, 'house', ['all_native']);
    expect(nextOwnership(running, on('house'), NOW)).toBeNull();
    expect(nextOwnership(running, { ...on('house', true), reasons: ['all_native'] }, NOW)).toMatchObject({
      revision: 2,
      state: 'running_in_house',
    });
  });

  it('switching on again during Turning off… keeps it with the house at a newer revision', () => {
    const turning = step(firstOwnership(true, 'house', ['all_native']), off());
    const back = nextOwnership(turning, { ...on('house'), reasons: ['all_native'] }, LATER);
    expect(back).toMatchObject({
      owner: 'house',
      state: 'running_in_house',
      revision: 3,
      turningOffNotifiedAt: null,
    });
  });

  it('switching on during Turning off… with a server placement waits for the house to stop', () => {
    const turning = step(firstOwnership(true, 'house', ['all_native']), off());
    const moving = nextOwnership(turning, on('server'), LATER);
    expect(moving).toMatchObject({ owner: 'house', state: 'moving_to_server', revision: 3 });
  });

  it('a placement change of an automation that is off only records where it would run', () => {
    const offRow = firstOwnership(false, 'house', ['all_native']);
    expect(offRow).toMatchObject({ owner: null, state: 'off' });
    const placed = nextOwnership(offRow, { kind: 'placed', target: 'server', reasons: ['uses_bridge'] }, NOW);
    expect(placed).toMatchObject({ owner: null, state: 'off', targetRunner: 'server', revision: 1 });
  });
});
