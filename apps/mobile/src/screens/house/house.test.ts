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
import { houseLightLine } from './lightLine';
import { pickedFileKeeper } from './pickedFile';
import { HOUSE_TILE_GAP, houseTileWidth } from './tileLayout';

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

  it('hides only House-covered HA panels and keeps scenes, scripts, buttons, media, cameras, alarms, favourites and people', () => {
    // Auto-Controls with mixed items + Home now with people + Rooms.
    const mixed = filterHaHousePanels([
      { id: 'worth-a-look', kind: 'notices' },
      {
        id: 'controls',
        kind: 'controls',
        hint: 'Pin favourites on Home Assistant’s Home dashboard to choose what shows here.',
        groups: [
          {
            id: 'living',
            title: 'Living room',
            items: [
              { id: 'light.living', icon: 'light' },
              { id: 'climate.living', icon: 'thermostat' },
              { id: 'scene.evening', icon: 'scene' },
              { id: 'script.movie', icon: 'script' },
              { id: 'media_player.sonos', icon: 'media' },
              { id: 'camera.driveway', icon: 'camera' },
              { id: 'alarm_control_panel.home', icon: 'alarm' },
              { id: 'button.reboot', icon: 'button' },
            ],
          },
          {
            id: 'kitchen',
            title: 'Kitchen',
            items: [{ id: 'light.kitchen', icon: 'light' }],
          },
        ],
      },
      {
        id: 'home-now',
        kind: 'list',
        meta: '2 home · 2 lights on',
        items: [
          { id: 'person.sam' },
          { id: 'person.anna' },
          { id: 'lights' },
          { id: 'doors' },
          { id: 'locks' },
        ],
      },
      { id: 'rooms', kind: 'table' },
      { id: 'health', kind: 'facts' },
    ]);
    expect(mixed.replaced).toBe(true);
    expect(mixed.panels.map((p) => p.id)).toEqual(['worth-a-look', 'controls', 'home-now', 'health']);
    const controls = mixed.panels.find((p) => p.id === 'controls');
    expect(controls?.groups).toHaveLength(1);
    expect(controls?.groups?.[0]?.items.map((i) => i.id)).toEqual([
      'scene.evening',
      'script.movie',
      'media_player.sonos',
      'camera.driveway',
      'alarm_control_panel.home',
      'button.reboot',
    ]);
    const homeNow = mixed.panels.find((p) => p.id === 'home-now');
    expect(homeNow?.items?.map((i) => i.id)).toEqual(['person.sam', 'person.anna']);
    expect(homeNow?.meta).toBeUndefined();

    // Pinned HA favourites stay intact.
    const fav = filterHaHousePanels([
      {
        id: 'controls',
        kind: 'controls',
        pinned: true,
        groups: [{ id: 'g1', title: 'Favs', items: [{ id: 'light.desk', icon: 'light' }] }],
      },
      { id: 'rooms', kind: 'table' },
    ]);
    expect(fav.replaced).toBe(true);
    expect(fav.panels.map((p) => p.id)).toEqual(['controls']);
    expect(fav.panels[0]?.groups?.[0]?.items.map((i) => i.id)).toEqual(['light.desk']);

    // Empty / fully-covered Controls and Home now drop cleanly.
    const dropped = filterHaHousePanels([
      {
        id: 'controls',
        kind: 'controls',
        hint: '...',
        groups: [{ id: 'g', title: 'K', items: [{ id: 'light.a', icon: 'light' }] }],
      },
      { id: 'home-now', kind: 'list', items: [{ id: 'lights' }, { id: 'doors' }] },
      { id: 'rooms', kind: 'table' },
      { id: 'health', kind: 'facts' },
    ]);
    expect(dropped.replaced).toBe(true);
    expect(dropped.panels.map((p) => p.id)).toEqual(['health']);
  });

  it('says why a light in the room sheet is on instead of calling it off', () => {
    const state = {
      available: true,
      stale: false,
      lastChanged: '2026-12-03T17:42:00.000Z',
      on: true,
      cause: {
        kind: 'whombat' as const,
        since: '2026-12-03T17:42:00.000Z',
        olderThanDay: false,
        byName: 'Sam',
        automationName: null,
        actionId: null,
      },
    };
    const on = houseLightLine({ state }, true, 'en', 'Sam');
    expect(on).not.toBe('Off');
    expect(on).toContain('you');
    expect(houseLightLine({ state }, true, 'nl', 'Sam')).not.toBe('Uit');
    expect(houseLightLine({ state: { ...state, cause: null } }, true, 'en')).not.toBe('Off');
    expect(houseLightLine({ state: { ...state, on: false } }, false, 'en')).toBe('Off');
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

  it('keeps an odd last For you tile at half the row instead of stretching it across', () => {
    // A 375pt phone less the screen's 16pt sides: two tiles and the gap fill the row exactly.
    expect(houseTileWidth(343)).toBe(166);
    expect(2 * (houseTileWidth(343) as number) + HOUSE_TILE_GAP).toBeLessThanOrEqual(343);
    expect(houseTileWidth(0)).toBe('48%');
    const src = readFileSync(new URL('./HouseScreen.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/flexGrow: 1/);
    expect(src.match(/width: tileWidth/g)?.length).toBe(5);
  });

  it('draws doors, pinned devices and the Technical row from the shared House helpers', () => {
    const src = readFileSync(new URL('./HouseScreen.tsx', import.meta.url), 'utf8');
    // Door buttons stay, switched off, while the source is down, and a second tap can't send twice.
    expect(src.match(/houseDoorButtons\(/g)?.length).toBe(2);
    expect(src).toContain('taps.runOnce(`door:');
    expect(src).not.toMatch(/canAct && !(tile|door)\.stale/);
    // A pinned device is drawn as what it is, not as a light.
    expect(src).toContain('deviceIconComponent(tile.capabilityKind)');
    expect(src).not.toContain('Lightbulb');
    // The Technical row's line comes from the house's own devices, and its names are never cut.
    expect(src).toContain('houseTechnicalLineParts(');
    expect(src).not.toMatch(/numberOfLines=\{2\}>\s*\{techNames\}/);
    // The Technical tile carries the house's own name for its Technical part, as the web's does.
    expect(src).toContain('formatHouseTechnicalName(overview, locale)');
  });

  it('serves the later house through the fixture server: scenes, people, the alarm and a camera still', async () => {
    const server = createFixtureServer({
      inner: async () => new Response(null, { status: 404 }),
      now: () => new Date(),
      house: 'later',
    });
    const base = 'http://fixtures.local/api/v1/burrows/thuis/house';
    const overview = await (await server.fetch(`${base}/overview`)).json();
    expect(overview.summary.needsLookCount).toBe(1);
    expect(overview.people.map((p: { name: string }) => p.name)).toContain('Noor');
    expect(overview.doors.some((d: { doorKind: string }) => d.doorKind === 'alarm')).toBe(true);
    expect(overview.forYou.some((t: { kind: string }) => t.kind === 'scene')).toBe(true);

    const scenes = await (await server.fetch(`${base}/scenes?includeBuiltIn=false`)).json();
    expect(scenes.scenes.map((s: { id: string }) => s.id)).toEqual(['hsc_goedemorgen', 'hsc_goedenavond']);
    const still = await server.fetch(`${base}/cameras/hcp_cam_oprit/image?size=640`);
    expect(still.ok).toBe(true);
  });

  it('draws the alarm, scenes, alerts and people from the shared House helpers', () => {
    const later = readFileSync(new URL('./HouseLater.tsx', import.meta.url), 'utf8');
    // The countdown, the buttons and what set the alarm off come from the client, as on the web.
    expect(later).toContain('useHouseAlarmCardView(door, locale, burrow)');
    expect(later).toContain('houseAlertLines(');
    expect(later).toContain('housePeopleInOrder(');
    const settings = readFileSync(new URL('./HouseLaterSettings.tsx', import.meta.url), 'utf8');
    // Every change to the alarm goes through the shared rules, so phone and web save the same settings.
    for (const rule of [
      'withAlarmSensorMode(',
      'withAlarmSiren(',
      'withAlarmRecipient(',
      'houseSceneSetBody(',
    ]) {
      expect(settings).toContain(rule);
    }
    const screen = readFileSync(new URL('./HouseScreen.tsx', import.meta.url), 'utf8');
    // A scene tile runs through the one runner that ignores a second tap while the first is on its way.
    expect(screen).toContain('useHouseSceneRunner(slug, locale, toast)');
    expect(screen).toContain("door.doorKind === 'alarm'");
    expect(screen).toContain('houseAlarmArmNotice(');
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

describe('a file picked for a setup step', () => {
  const keeper = () => {
    const removed: string[] = [];
    return { removed, files: pickedFileKeeper((uri) => removed.push(uri)) };
  };

  it('deletes the copy before when another file is picked, and keeps one picked twice', () => {
    const { removed, files } = keeper();
    files.pick('file:///cache/picker/a.zip');
    files.pick('file:///cache/picker/a.zip');
    expect(removed).toEqual([]);
    files.pick('file:///cache/picker/b.zip');
    expect(removed).toEqual(['file:///cache/picker/a.zip']);
  });

  it('deletes the sent copy when the send ends, also when it fails, and not while it reads', async () => {
    const { removed, files } = keeper();
    files.pick('file:///cache/picker/backup.json');
    let finish: (ok: boolean) => void = () => {};
    const sending = files.send(
      'file:///cache/picker/backup.json',
      () =>
        new Promise<string>(
          (resolve, reject) => (finish = (ok) => (ok ? resolve('sent') : reject(new Error('refused')))),
        ),
    );
    // Leaving mid-send leaves the copy to the upload that still reads it.
    files.drop();
    expect(removed).toEqual([]);
    finish(false);
    await expect(sending).rejects.toThrow('refused');
    expect(removed).toEqual(['file:///cache/picker/backup.json']);

    files.pick('file:///cache/picker/again.json');
    await expect(files.send('file:///cache/picker/again.json', async () => 'sent')).resolves.toBe('sent');
    expect(removed).toEqual(['file:///cache/picker/backup.json', 'file:///cache/picker/again.json']);
  });

  it('deletes the held copy on Cancel or leaving, once, even when deleting fails', () => {
    const removed: string[] = [];
    const files = pickedFileKeeper((uri) => {
      removed.push(uri);
      throw new Error('already gone');
    });
    files.pick('file:///cache/picker/project.knxproj');
    files.drop();
    files.drop();
    expect(removed).toEqual(['file:///cache/picker/project.knxproj']);
  });
});
