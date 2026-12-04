import { describe, expect, it } from 'vitest';
import {
  applyRoomScreenLiveUpdate,
  FIXTURE_ROOM_SCREEN_STATE,
  type HouseRoomScreenLiveUpdate,
  roomScreenDoorWidgets,
  roomScreenWidgets,
} from './room-screen';

describe('room-screen reducer and widgets', () => {
  it('merges live watched-room device, room summary, weather, and outage updates cleanly', () => {
    const initial = FIXTURE_ROOM_SCREEN_STATE;
    const room = initial.room;
    const blindDev = initial.devices[2];
    const blindCap = blindDev?.capabilities[0];
    if (!room || !blindDev || !blindCap) throw new Error('fixture missing room or blind');
    const updatedBlind = {
      ...blindDev,
      capabilities: [
        {
          ...blindCap,
          state: {
            ...blindCap.state,
            coverState: 'closed' as const,
            position: 0,
          },
        },
      ],
    };

    const frame: HouseRoomScreenLiveUpdate = {
      houseId: initial.houseId,
      serverStartId: initial.serverStartId,
      seq: 1,
      revision: initial.revision,
      liveVersion: initial.liveVersion + 1,
      summary: {
        outsideWeather: { temp: 12, unit: 'C', condition: 'rainy', source: 'homeassistant' },
      },
      watchedRoom: {
        room: { ...room, temperature: 20.8, lightsOn: 2 },
        devices: [updatedBlind],
        sourcesNotAnswering: [],
      },
    };

    const { state, needsReload } = applyRoomScreenLiveUpdate(initial, frame);
    expect(needsReload).toBe(false);
    expect(state.liveVersion).toBe(initial.liveVersion + 1);
    expect(state.room?.temperature).toBe(20.8);
    expect(state.weather).toMatchObject({ temp: 12, condition: 'rainy' });
    // Preserves device order and patches only the changed blind.
    expect(state.devices.map((d) => d.id)).toEqual(initial.devices.map((d) => d.id));
    expect(state.devices[2]?.capabilities[0]?.state).toMatchObject({ coverState: 'closed', position: 0 });
  });

  it('takes the picked doors from a frame that has them, keeps them when it has none, and clears them on null', () => {
    const initial = FIXTURE_ROOM_SCREEN_STATE;
    const gate = initial.doors[0];
    if (!gate) throw new Error('fixture missing the gate');
    const base = {
      houseId: initial.houseId,
      serverStartId: initial.serverStartId,
      seq: 1,
      revision: initial.revision,
    };
    const opened = applyRoomScreenLiveUpdate(initial, {
      ...base,
      liveVersion: initial.liveVersion + 1,
      doors: [{ ...gate, open: true }],
    });
    expect(opened.needsReload).toBe(false);
    expect(opened.state.doors.map((d) => [d.deviceId, d.open])).toEqual([['hdv_gate01', true]]);

    const quiet = applyRoomScreenLiveUpdate(opened.state, { ...base, liveVersion: initial.liveVersion + 2 });
    expect(quiet.state.doors).toBe(opened.state.doors);

    const none = applyRoomScreenLiveUpdate(quiet.state, {
      ...base,
      liveVersion: initial.liveVersion + 3,
      doors: null,
    });
    expect(none.state.doors).toEqual([]);
  });

  it('offers a door only the commands a room screen may give, with open and unlock asking first', () => {
    const widgets = roomScreenDoorWidgets([
      ...FIXTURE_ROOM_SCREEN_STATE.doors,
      {
        ...(FIXTURE_ROOM_SCREEN_STATE.doors[0] as (typeof FIXTURE_ROOM_SCREEN_STATE.doors)[number]),
        deviceId: 'hdv_alarm01',
        doorKind: 'alarm',
        actions: [{ kind: 'arm_away', asksFirst: true }],
      },
    ]);
    expect(widgets.map((w) => [w.deviceId, w.canAct, w.commands])).toEqual([
      [
        'hdv_gate01',
        true,
        [
          { command: 'open', confirm: true },
          { command: 'close', confirm: false },
        ],
      ],
      ['hdv_frontlock01', true, [{ command: 'unlock', confirm: true }]],
      ['hdv_alarm01', false, []],
    ]);
  });

  it('ignores frames for another house or older liveVersion', () => {
    const initial = FIXTURE_ROOM_SCREEN_STATE;
    const otherHouse = applyRoomScreenLiveUpdate(initial, {
      houseId: 'hse_other',
      serverStartId: initial.serverStartId,
      seq: 1,
      revision: initial.revision,
      liveVersion: initial.liveVersion + 5,
    });
    expect(otherHouse).toEqual({ state: initial, needsReload: false });

    const staleVersion = applyRoomScreenLiveUpdate(initial, {
      houseId: initial.houseId,
      serverStartId: initial.serverStartId,
      seq: 1,
      revision: initial.revision,
      liveVersion: initial.liveVersion,
    });
    expect(staleVersion).toEqual({ state: initial, needsReload: false });
  });

  it('signals needsReload on revision change, server restart, removed room, or newly added device', () => {
    const initial = FIXTURE_ROOM_SCREEN_STATE;

    expect(
      applyRoomScreenLiveUpdate(initial, {
        houseId: initial.houseId,
        serverStartId: initial.serverStartId,
        seq: 1,
        revision: initial.revision + 1,
        liveVersion: initial.liveVersion + 1,
      }).needsReload,
    ).toBe(true);

    expect(
      applyRoomScreenLiveUpdate(initial, {
        houseId: initial.houseId,
        serverStartId: 'srv_restarted',
        seq: 1,
        revision: initial.revision,
        liveVersion: 1,
      }).needsReload,
    ).toBe(true);

    expect(
      applyRoomScreenLiveUpdate(initial, {
        houseId: initial.houseId,
        serverStartId: initial.serverStartId,
        seq: 1,
        revision: initial.revision,
        liveVersion: initial.liveVersion + 1,
        watchedRoom: null,
      }).needsReload,
    ).toBe(true);

    const room = initial.room;
    const firstDev = initial.devices[0];
    if (!room || !firstDev) throw new Error('fixture missing room or device');

    expect(
      applyRoomScreenLiveUpdate(initial, {
        houseId: initial.houseId,
        serverStartId: initial.serverStartId,
        seq: 1,
        revision: initial.revision,
        liveVersion: initial.liveVersion + 1,
        watchedRoom: {
          room,
          devices: [{ ...firstDev, id: 'hdv_brand_new' }],
        },
      }).needsReload,
    ).toBe(true);
  });

  it('builds light, blind, scene, weather, camera, and unassigned widget models', () => {
    const model = roomScreenWidgets(FIXTURE_ROOM_SCREEN_STATE);
    expect(model.unassigned).toBe(false);
    expect(model.roomName).toBe('Kitchen');
    expect(model.lights).toHaveLength(2);
    expect(model.lights[0]).toMatchObject({
      deviceId: 'hdv_klight01',
      name: 'Ceiling lights',
      on: true,
      brightness: 75,
      canAct: true,
      toggleAction: { kind: 'toggle' },
    });
    expect(model.blinds).toHaveLength(1);
    expect(model.blinds[0]).toMatchObject({
      deviceId: 'hdv_kblind01',
      name: 'Garden blind',
      coverState: 'open',
      position: 60,
      primaryAction: { kind: 'set_cover', command: 'close' },
      stopAction: { kind: 'set_cover', command: 'stop' },
    });
    expect(model.scenes).toHaveLength(1);
    expect(model.camera?.name).toBe('Front door camera');

    const unassigned = roomScreenWidgets({
      ...FIXTURE_ROOM_SCREEN_STATE,
      screen: { ...FIXTURE_ROOM_SCREEN_STATE.screen, roomId: null, roomName: null },
      room: null,
      devices: [],
      scenes: [],
    });
    expect(unassigned.unassigned).toBe(true);
    expect(unassigned.roomName).toBeNull();
    expect(unassigned.lights).toEqual([]);
    expect(unassigned.blinds).toEqual([]);
  });
});
