/**
 * Where Home sits on the web and how its addresses read (docs/decisions/home.md): its row after Automations and before
 * Finance while a Home box is paired, selected on all its pages, and Devices' filters in the address. Who sees Home at
 * all is the client's (`homePlaceShown`).
 */
import { describe, expect, it } from 'vitest';
import { buildAssistantSidebarModel } from '../../app/shell/assistantSidebarModel';
import { parseShellLocation } from '../../app/shell/location';
import { validateHomeSearch } from './search';

const navIds = (homeBox: boolean | undefined) =>
  buildAssistantSidebarModel(
    {
      burrow: { name: 'Burrow HQ', slug: 'burrow-hq' } as never,
      me: { id: 'prn_mara', name: 'Mara' } as never,
    },
    { location: { kind: 'homeBox' }, things: [], chats: [], needsYou: null, homeBox, finance: true },
  ).nav.map((r) => [r.id, r.selected, r.href] as const);

describe('Home’s place', () => {
  it('sits after Automations and before Finance while a Home box is paired, and is absent otherwise', () => {
    const ids = navIds(true).map(([id]) => id);
    expect(ids.indexOf('homeBox')).toBe(ids.indexOf('automations') + 1);
    expect(ids.indexOf('finance')).toBe(ids.indexOf('homeBox') + 1);
    expect(navIds(true).find(([id]) => id === 'homeBox')).toEqual(['homeBox', true, '/home']);
    expect(navIds(false).map(([id]) => id)).not.toContain('homeBox');
    expect(navIds(undefined).map(([id]) => id)).not.toContain('homeBox');
  });

  it('is the place of its tabs, a room’s page and a device’s', () => {
    for (const path of ['/home', '/home/devices', '/home/rooms/kitchen', '/home/devices/kitchen-thermostat'])
      expect(parseShellLocation(path)).toEqual({ kind: 'homeBox' });
    // The assistant's own Home stays the root's.
    expect(parseShellLocation('/')).toEqual({ kind: 'home' });
  });
});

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
