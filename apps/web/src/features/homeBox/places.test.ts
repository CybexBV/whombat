/**
 * Devices' filters in the address (docs/decisions/home.md).
 */
import { describe, expect, it } from 'vitest';
import { validateHomeSearch } from './search';

describe('Devices’ address', () => {
  it('keeps a maker, what differs and what was typed, and drops anything else', () => {
    expect(validateHomeSearch({ maker: 'knx', differs: true, find: ' kitchen ' })).toEqual({
      maker: 'knx',
      differs: true,
      find: 'kitchen',
    });
    expect(validateHomeSearch({ maker: 'zigbee' })).toEqual({ maker: 'zigbee' });
    expect(validateHomeSearch({ maker: 'zwave', differs: 'no', find: '  ' })).toEqual({});
  });
});
