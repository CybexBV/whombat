import type { DeskFlowChange, DeskFlowShip } from '@whombat/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BRANCH_READS_MAX,
  branchWords,
  forgetThreadBranches,
  namedChanges,
  namedNews,
  nameShip,
  threadBranches,
} from './software-changes';

const change = (over: Partial<DeskFlowChange>): DeskFlowChange => ({
  id: 'c_0123456789ab',
  project: 'Whombat',
  branch: 't3/notes-watch-only',
  stop: 'check',
  state: 'running',
  ...over,
});

const ship = (changes: DeskFlowChange[]): DeskFlowShip => ({
  tests: [{ label: 'The Beast', what: 't3/notes-watch-only', state: 'running' }],
  land: { now: { label: 'Whombat', what: 't3/room-list', state: 'running' }, queue: ['t3/room-list'] },
  ci: [],
  release: {},
  apps: [],
  changes,
});

describe('changes on their way', () => {
  it('says a branch in words when no thread names it', () => {
    expect(branchWords('t3/notes-watch-only')).toBe('Notes watch only');
    expect(branchWords('feature/room_list')).toBe('Room list');
    expect(branchWords('main')).toBe('Main');
  });

  it('names a change after the thread on its branch in its project, and links its card', () => {
    const threads = new Map([
      [
        't3/notes-watch-only',
        [
          { key: 'k_other', title: 'Other project’s work', project: 'Notes' },
          { key: 'k_mine', title: 'Notes app: watch-only folders', project: 'whombat' },
        ],
      ],
    ]);
    const [c] = namedChanges([change({})], threads);
    expect(c?.title).toBe('Notes app: watch-only folders');
    expect(c?.thread).toBe('k_mine');
  });

  it('takes the only thread on a branch, but not one of two in other projects', () => {
    const one = new Map([['t3/notes-watch-only', [{ key: 'k_one', title: 'Notes', project: 'Elsewhere' }]]]);
    expect(namedChanges([change({})], one)[0]?.thread).toBe('k_one');
    const two = new Map([
      [
        't3/notes-watch-only',
        [
          { key: 'k_a', title: 'A', project: 'A' },
          { key: 'k_b', title: 'B', project: 'B' },
        ],
      ],
    ]);
    const [c] = namedChanges([change({})], two);
    expect(c?.thread).toBeUndefined();
    expect(c?.title).toBe('Notes watch only');
  });

  it('calls the tests, the land and the news by the change’s name', () => {
    const named = nameShip(
      ship([change({}), change({ id: 'c_room00000000', branch: 't3/room-list', stop: 'join' })]),
      new Map([['t3/room-list', [{ key: 'k_room', title: 'House: room list', project: 'Whombat' }]]]),
    );
    expect(named.tests[0]?.what).toBe('Notes watch only');
    expect(named.land.now?.what).toBe('House: room list');
    expect(named.land.queue).toEqual(['t3/room-list']);
    expect(namedNews({ kind: 'passed', what: 't3/room-list', at: '2026-10-27T13:00:00Z' }, named).what).toBe(
      'House: room list',
    );
    expect(
      namedNews({ kind: 'beta', what: 'whombat-20261027.3', at: '2026-10-27T13:00:00Z' }, named).what,
    ).toBe('whombat-20261027.3');
  });

  it('leaves a feed without changes as it is', () => {
    const plain = { ...ship([]), changes: undefined };
    expect(nameShip(plain, new Map())).toBe(plain);
  });
});

describe('which branch each thread works on', () => {
  beforeEach(() => forgetThreadBranches());

  it('reads a few threads a time, keeps what it read, and lets go of threads no longer listed', async () => {
    const asked: string[] = [];
    const read = async (id: string) => {
      asked.push(id);
      return id === 't2' ? null : `t3/${id}`;
    };
    const ids = Array.from({ length: BRANCH_READS_MAX + 2 }, (_, i) => `t${i}`);
    const first = await threadBranches('con_a', ids, read, 0);
    expect(asked).toHaveLength(BRANCH_READS_MAX);
    expect(first.get('t0')).toBe('t3/t0');
    expect(first.has('t2')).toBe(false);
    asked.length = 0;
    const second = await threadBranches('con_a', ids, read, 10_000);
    expect(asked).toEqual([`t${BRANCH_READS_MAX}`, `t${BRANCH_READS_MAX + 1}`]);
    expect(second.size).toBe(ids.length - 1);
    asked.length = 0;
    await threadBranches('con_a', ['t0'], read, 20_000);
    expect(asked).toEqual([]);
    // Half an hour on, it reads again.
    await threadBranches('con_a', ['t0'], read, 31 * 60_000);
    expect(asked).toEqual(['t0']);
  });

  it('tries a thread that failed again after five minutes, not on every read', async () => {
    let fail = true;
    let reads = 0;
    const read = async () => {
      reads++;
      if (fail) throw new Error('down');
      return 't3/x';
    };
    expect((await threadBranches('con_b', ['t'], read, 0)).size).toBe(0);
    await threadBranches('con_b', ['t'], read, 60_000);
    expect(reads).toBe(1);
    fail = false;
    expect((await threadBranches('con_b', ['t'], read, 6 * 60_000)).get('t')).toBe('t3/x');
  });
});
