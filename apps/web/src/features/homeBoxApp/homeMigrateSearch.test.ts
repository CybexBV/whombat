/**
 * The move's address: what it may open (a step, What still needs Home Assistant and its parts, the address and token)
 * and that nothing else in the address reaches the page.
 */
import { describe, expect, it } from 'vitest';
import { moveSearchOf } from './HomeMigrateSearch';

describe('the move’s address', () => {
  it('keeps a known step and each part of What still needs Home Assistant', () => {
    expect(moveSearchOf({ step: 'bring_in' })).toEqual({ step: 'bring_in' });
    expect(moveSearchOf({ status: true, ledger: true })).toEqual({ status: true, ledger: true });
    expect(moveSearchOf({ status: true, entities: true })).toEqual({ status: true, entities: true });
    expect(moveSearchOf({ status: true, maintenance: true })).toEqual({ status: true, maintenance: true });
    expect(moveSearchOf({ manual: 'yes' })).toEqual({ manual: true });
  });

  it('leaves out a step the page doesn’t know, parts turned off and anything else', () => {
    expect(moveSearchOf({ step: 'take_over' })).toEqual({});
    expect(moveSearchOf({ step: ['bring_in'] })).toEqual({});
    expect(moveSearchOf({ status: true, ledger: false, entities: 0, maintenance: '' })).toEqual({
      status: true,
    });
    expect(moveSearchOf({ bring: true, rooms: true, status: false })).toEqual({});
  });
});
