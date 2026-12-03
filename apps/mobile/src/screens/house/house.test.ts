import { readdirSync, readFileSync } from 'node:fs';
import { filterHaHousePanels } from '@whombat/client/house';
import { describe, expect, it } from 'vitest';
import { tabFor, tabsFor } from '../../data/memberApp';
import { placeOfScreen, placeRoute, sheetPlaces } from '../../data/places';
import { searchEntries } from '../../data/search';
import { BASE_TABS, TABS, tabWords } from '../../data/shell';
import { createFixtureServer } from '../../fixtures/fixture-server';
import { appScreenUrlForPath, LINKING_SCREENS } from '../../navigation/routes';
import { TAB_SYMBOLS } from '../../navigation/systemTabs';
import { PAGE_ROUTES, pageOfRoute } from '../../settings/pages';

describe('Whombat House on the phone', () => {
  it('adds the House tab after Inbox for the owner once a house exists and leaves tabs untouched without one', () => {
    expect(tabsFor('owner', false)).toEqual(BASE_TABS);
    expect(tabsFor('owner', true)).toEqual(['ChatRoom', 'NeedsYou', 'House', 'Automations', 'Settings']);
    expect(tabsFor('member', true)).toEqual(['ChatRoom', 'Settings']);
    expect(tabFor('owner', 'House', false)).toBe('ChatRoom');
    expect(tabFor('owner', 'House', true)).toBe('House');
    expect(TABS.map((t) => tabWords('en')[t])).toEqual(['Chat', 'Inbox', 'House', 'Automations', 'Settings']);
    expect(TABS.map((t) => tabWords('nl')[t])).toEqual([
      'Chat',
      'Inbox',
      'Huis',
      'Automatiseringen',
      'Instellingen',
    ]);
    expect(TAB_SYMBOLS.House).toBe('house.fill');
  });

  it('shows House after Inbox in Places and Search only once a house exists', () => {
    const without = sheetPlaces({ servers: true, connections: true, feedback: false, house: false });
    expect(without).not.toContain('house');

    const withHouse = sheetPlaces({ servers: true, connections: true, feedback: false, house: true });
    expect(withHouse.indexOf('house')).toBe(withHouse.indexOf('inbox') + 1);
    expect(placeRoute('house', 'Chat')).toEqual({ kind: 'tab', tab: 'House' });
    expect(placeOfScreen('House')).toBe('house');

    const entriesOff = searchEntries({
      threads: [],
      things: [],
      settings: [],
      assistant: 'Neo',
      house: false,
    });
    expect(entriesOff.some((e) => e.key === 'place:house')).toBe(false);

    const entriesOn = searchEntries({
      threads: [],
      things: [],
      settings: [],
      assistant: 'Neo',
      house: true,
    });
    expect(entriesOn.some((e) => e.key === 'place:house')).toBe(true);
  });

  it('wires Settings → House and deep links for /house and /house/setup', () => {
    expect(PAGE_ROUTES.house).toBe('SettingsHouse');
    expect(pageOfRoute('SettingsHouse')).toBe('house');
    expect(pageOfRoute('HouseSetup')).toBe('house');

    expect(LINKING_SCREENS.Tabs.screens.House).toBe('house');
    expect(LINKING_SCREENS.HouseSetup).toBe('house/setup');
    expect(LINKING_SCREENS.SettingsHouse).toBe('settings/house');

    expect(appScreenUrlForPath('/house')).toBe('whombat://house');
    expect(appScreenUrlForPath('/burrow-hq/house')).toBe('whombat://house');
    expect(appScreenUrlForPath('/house/setup')).toBe('whombat://house/setup');
    expect(appScreenUrlForPath('/burrow-hq/house/setup')).toBe('whombat://house/setup');
  });

  it('replaces HA Controls, Rooms and Home now panels structurally without matching translated prose', () => {
    const res = filterHaHousePanels([
      { id: 'worth-a-look', kind: 'notices' },
      { id: 'controls', kind: 'controls' },
      { id: 'home-now', kind: 'facts' },
      { id: 'rooms', kind: 'table' },
      { id: 'health', kind: 'facts' },
    ]);
    expect(res.replaced).toBe(true);
    expect(res.panels.map((p) => p.id)).toEqual(['worth-a-look', 'health']);
  });

  it('serves House through the mobile fixture server when enabled and stays off by default', async () => {
    const baseOpts = {
      inner: async () => new Response(null, { status: 404 }),
      now: () => new Date(),
    };
    const off = createFixtureServer(baseOpts);
    const offRes = await off.fetch('http://fixtures.local/api/v1/burrows/thuis/house/status');
    expect(await offRes.json()).toEqual({ exists: false });

    const on = createFixtureServer({ ...baseOpts, house: 'seeded' });
    const onRes = await on.fetch('http://fixtures.local/api/v1/burrows/thuis/house/status');
    expect((await onRes.json()).exists).toBe(true);
  });

  it('uses only @whombat/tokens theme colors (zero hex literals) across mobile House screens', () => {
    const dir = new URL('.', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.tsx'));
    const offenders: string[] = [];
    for (const file of files) {
      const src = readFileSync(new URL(file, dir), 'utf8');
      if (/#[0-9a-fA-F]{3,8}\b/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
