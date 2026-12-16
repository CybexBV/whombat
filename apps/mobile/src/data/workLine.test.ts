/** The work line's bar on a Chat row. */
import { describe, expect, it } from 'vitest';
import { workSegments } from './workLine';

describe('the work line’s bar', () => {
  it('has a segment per member or task, done ones first, then the ones at work', () => {
    expect(workSegments({ kind: 'steps', done: 2, working: 1, total: 3 })).toEqual([
      'done',
      'done',
      'working',
    ]);
    expect(workSegments({ kind: 'steps', done: 2, working: 0, total: 5 })).toEqual([
      'done',
      'done',
      'todo',
      'todo',
      'todo',
    ]);
    expect(workSegments({ kind: 'sweep' })).toEqual([]);
    expect(workSegments(null)).toEqual([]);
  });

  it('keeps a long list to a dozen segments, still showing work going on', () => {
    const many = workSegments({ kind: 'steps', done: 10, working: 1, total: 40 });
    expect(many).toHaveLength(12);
    expect(many).toContain('working');
  });
});
