/**
 * House's own desk widgets (`house.ts`) over a house without Home Assistant: its lights and locks from a native
 * integration, its camera from UniFi Protect. The page meets the contract and its widgets go through the screens' own
 * path (`thing-views.ts`, `thing-kinds.ts`), with the person's House rights and a locked screen's privacy.
 */
import {
  DESK_HOUSE_REF,
  type HouseCapability,
  type HouseDevice,
  type HouseSnapshot,
  type HouseViewer,
  ThingPage,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { houseDeskPageOf } from './house';
import { as, groupOn, NOW, panelOn, pictureRef, TZ, viewsOn } from './thing-testing';

const OWNER: HouseViewer = { role: 'owner' };
const LIGHTS_ONLY: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
};

function cap(
  deviceId: string,
  engine: 'native' | 'protect',
  c: Pick<HouseCapability, 'id' | 'kind' | 'name'> &
    Partial<Omit<HouseCapability, 'state' | 'meta'>> & {
      state?: Partial<HouseCapability['state']>;
      meta?: Partial<HouseCapability['meta']>;
    },
): HouseCapability {
  return {
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    deviceId,
    ...c,
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null, ...c.meta },
    source: {
      engine,
      sourceId: engine === 'native' ? 'hsrc_hue' : 'hsrc_protect',
      externalId: `ext_${c.id}`,
      deviceExternalId: null,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    state: { available: true, stale: false, lastChanged: NOW.toISOString(), ...c.state },
  };
}

function dev(
  id: string,
  name: string,
  roomId: string,
  engine: 'native' | 'protect',
  capabilities: HouseCapability[],
  more: Partial<HouseDevice> = {},
): HouseDevice {
  return {
    id,
    placement: 'room',
    roomId,
    position: 0,
    name,
    deviceClass: 'everyday',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: {
      engine,
      sourceId: engine === 'native' ? 'hsrc_hue' : 'hsrc_protect',
      externalId: `ext_${id}`,
      deviceExternalId: null,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    capabilities,
    ...more,
  };
}

/** Sam's house without Home Assistant: a native integration's lights, sensor and lock, and a Protect camera. */
function nativeHouse(): HouseSnapshot {
  return {
    houseId: 'hse_native',
    name: 'Thuis',
    temperatureUnit: 'C',
    revision: 2,
    liveVersion: 7,
    serverStartId: 'srv_native',
    climateLimits: null,
    insideSensorIds: [],
    groups: [{ id: 'hgp_ground', name: 'Ground floor', kind: 'rooms', position: 0, externalFloorId: null }],
    rooms: [
      {
        id: 'hrm_keuken',
        groupId: 'hgp_ground',
        name: 'Keuken',
        icon: null,
        position: 0,
        externalAreaId: null,
      },
      { id: 'hrm_hal', groupId: 'hgp_ground', name: 'Hal', icon: null, position: 1, externalAreaId: null },
      {
        id: 'hrm_oprit',
        groupId: 'hgp_ground',
        name: 'Oprit',
        icon: null,
        position: 2,
        externalAreaId: null,
      },
    ],
    scenes: [],
    gridPower: null,
    needsLookCount: 0,
    sourcesNotAnswering: [],
    outsideWeather: null,
    devices: [
      dev('hdv_klamp', 'Keukenlamp', 'hrm_keuken', 'native', [
        cap('hdv_klamp', 'native', {
          id: 'hcp_klamp',
          kind: 'light',
          name: 'Keukenlamp',
          state: { on: true },
        }),
      ]),
      dev('hdv_ktemp', 'Keuken sensor', 'hrm_keuken', 'native', [
        cap('hdv_ktemp', 'native', {
          id: 'hcp_ktemp',
          kind: 'sensor',
          name: 'Temperatuur',
          meta: { deviceClass: 'temperature', unit: '°C' },
          state: { value: 20.5 },
        }),
      ]),
      dev(
        'hdv_voordeur',
        'Voordeur',
        'hrm_hal',
        'native',
        [
          cap('hdv_voordeur', 'native', {
            id: 'hcp_voordeur',
            kind: 'lock',
            name: 'Voordeur',
            seenWith: 'doors',
            actedWith: 'doors',
            meta: { doorKind: 'lock' },
            state: { lockState: 'unlocked' },
          }),
        ],
        { deviceClass: 'door' },
      ),
      dev('hdv_cam', 'Oprit', 'hrm_oprit', 'protect', [
        cap('hdv_cam', 'protect', {
          id: 'hcp_cam',
          kind: 'camera',
          name: 'Oprit',
          readOnly: true,
          seenWith: 'cameras',
          actedWith: 'none',
        }),
      ]),
    ],
  };
}

const pageFor = (viewer: HouseViewer, snapshot = nativeHouse()) =>
  houseDeskPageOf(
    snapshot,
    viewer,
    [
      { kind: 'room', roomId: 'hrm_keuken' },
      { kind: 'door', deviceId: 'hdv_voordeur', capabilityId: 'hcp_voordeur' },
    ],
    { now: NOW, timeZone: TZ },
    (c, alt) => ({ ref: pictureRef(`house-still/${c.id}`, true), alt, shape: 'wide' }),
  );

describe('House’s own desk widgets', () => {
  it('render Home now, Favourites, Rooms and Cameras from a house without Home Assistant', async () => {
    const page = pageFor(OWNER);
    expect(() => ThingPage.parse(page)).not.toThrow();
    expect(page.id).toBe(DESK_HOUSE_REF);

    const group = await groupOn(page);
    expect(group.thing).toBe(DESK_HOUSE_REF);
    expect(group.items.map((i) => i.opts?.panel).filter(Boolean)).toEqual(
      expect.arrayContaining(['home-now', 'favourites', 'rooms', 'cameras']),
    );

    const homeNow = await panelOn(page, 'home-now');
    expect(homeNow.private).toBe(true);
    expect(as(homeNow, 'list').rows.map((r) => r.title)).toContain('Voordeur');

    const favourites = await panelOn(page, 'favourites');
    expect(as(favourites, 'list').rows.map((r) => r.title)).toEqual(['Keuken', 'Voordeur']);
    // A lock among the favourites keeps the widget off a locked screen.
    expect(favourites.private).toBe(true);

    const rooms = as(await panelOn(page, 'rooms'), 'list');
    expect(rooms.rows.map((r) => r.title)).toEqual(['Keuken']);

    const cameras = await panelOn(page, 'cameras');
    expect(cameras.private).toBe(true);
    expect(JSON.stringify(cameras.view)).toContain('Oprit');
  });

  it('show a member only what their House rights let them see', async () => {
    const page = pageFor(LIGHTS_ONLY);
    expect(page.tabs[0]?.panels.map((p) => p.id)).not.toContain('cameras');

    const views = await viewsOn(page, [
      { id: 'w_home', type: 'panel', opts: { panel: 'home-now' } },
      { id: 'w_fav', type: 'panel', opts: { panel: 'favourites' } },
    ]);
    const homeRows = as(views.get('w_home'), 'list').rows.map((r) => r.title);
    expect(homeRows).not.toContain('Voordeur');
    // The lock is a door this member may not see: only the kitchen stays among the favourites.
    expect(as(views.get('w_fav'), 'list').rows.map((r) => r.title)).toEqual(['Keuken']);
  });

  it('say so when a source isn’t answering', () => {
    const page = pageFor(OWNER, {
      ...nativeHouse(),
      sourcesNotAnswering: [
        {
          sourceId: 'hsrc_protect',
          engine: 'protect',
          connectionId: 'con_protect',
          name: 'UniFi Protect',
          since: NOW.toISOString(),
        },
      ],
    });
    expect(page.status).toBe('warn');
  });
});
