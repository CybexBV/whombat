import type { ProjectedHouseCapability, ProjectedHouseDevice } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import { createHouseFixtureWorld } from './fixtures';
import {
  emptyHouseSceneDraft,
  houseRoomScenesInOrder,
  houseSceneActionForChoice,
  houseSceneActionLabel,
  houseSceneCandidates,
  houseSceneChoiceOf,
  houseSceneDefaultAction,
  houseSceneDraftReady,
  houseSceneErrorMessage,
  houseSceneLine,
  houseSceneLineWithBounds,
  houseSceneName,
  houseSceneOutcomeMessage,
  houseSceneSetBody,
  houseSceneStepTemperature,
  houseSceneTemperatureBounds,
} from './scenes';

async function roomDevices(roomId: string): Promise<ProjectedHouseDevice[]> {
  const world = createHouseFixtureWorld({ kind: 'later' });
  const res = await world.handle(new Request(`http://f/api/v1/burrows/b/house/rooms/${roomId}`));
  if (!res) throw new Error('no room');
  return ((await res.json()) as { devices: ProjectedHouseDevice[] }).devices;
}

describe('scene words', () => {
  it('names a room’s All off in the person’s language and says where a scene works', () => {
    const allOff = { name: 'All off', builtIn: 'all_off' as const, roomName: 'Keuken', actionCount: 1 };
    expect(houseSceneName(allOff, 'nl')).toBe('Alles uit');
    expect(houseSceneLine(allOff, 'en')).toContain('Keuken');
    expect(houseSceneLine(allOff, 'en', { inRoom: true })).not.toContain('Keuken');
    const own = { name: 'Goedemorgen', roomName: 'Keuken', actionCount: 3 };
    expect(houseSceneName(own, 'en')).toBe('Goedemorgen');
    expect(houseSceneLine(own, 'en')).toContain('3');
    expect(houseSceneLine(own, 'en', { inRoom: true })).not.toContain('Keuken');
  });

  it('says how a run went from its receipt', () => {
    expect(houseSceneOutcomeMessage({ outcome: 'done', results: [] }, 'Goedenavond', 'en')).toMatchObject({
      ok: true,
    });
    const partial = houseSceneOutcomeMessage(
      {
        outcome: 'partial',
        results: [
          { actionId: 'a', deviceId: 'd1', capabilityId: 'c1', outcome: 'done' },
          { actionId: 'b', deviceId: 'd2', capabilityId: 'c2', outcome: 'failed' },
        ],
      },
      'Goedenavond',
      'en',
    );
    expect(partial.ok).toBe(false);
    expect(partial.message).toContain('1');
    expect(houseSceneOutcomeMessage({ outcome: 'failed', results: [] }, 'Goedenavond', 'en').ok).toBe(false);
  });

  it('turns a refused save into the scene’s own words', () => {
    const limit = new ApiError(409, 'conflict', 'x', null, 'house.scene.set', {}, { code: 'scene_limit' });
    expect(houseSceneErrorMessage(limit, 'en')).toContain('100');
    expect(houseSceneErrorMessage(new Error('boom'), 'en').length).toBeGreaterThan(0);
  });

  it('phrases what a scene sets', () => {
    expect(houseSceneActionLabel({ kind: 'turn_on', brightness: 40 }, 'en')).toContain('40%');
    expect(houseSceneActionLabel({ kind: 'turn_off' }, 'nl')).toBe('Uit');
    expect(houseSceneActionLabel({ kind: 'set_cover', position: 30 }, 'en')).toContain('30%');
    expect(houseSceneActionLabel({ kind: 'set_temperature', temperature: 19.5, unit: 'C' }, 'en')).toContain(
      '19',
    );
  });

  it('keeps own scenes before the built-in All off', () => {
    const ordered = houseRoomScenesInOrder([
      { id: 'off', builtIn: 'all_off' as const, position: 0 },
      { id: 'b', position: 2 },
      { id: 'a', position: 1 },
    ]);
    expect(ordered.map((s) => s.id)).toEqual(['a', 'b', 'off']);
  });
});

describe('scene editor', () => {
  it('offers a room’s lights and blinds as they are now, and never a door', async () => {
    const devices = await roomDevices('hrm_woonkamer');
    const candidates = houseSceneCandidates(devices, emptyHouseSceneDraft('hrm_woonkamer'), 'en');
    expect(candidates.map((c) => c.capabilityKind)).toEqual(expect.arrayContaining(['light', 'cover']));
    expect(candidates.some((c) => c.capabilityKind === 'lock')).toBe(false);
    // What the draft has is not offered again.
    const draft = { ...emptyHouseSceneDraft('hrm_woonkamer'), actions: candidates.slice(0, 1) };
    expect(houseSceneCandidates(devices, draft, 'en')).toHaveLength(candidates.length - 1);
  });

  it('needs a name and at least one thing before it saves', async () => {
    const devices = await roomDevices('hrm_keuken');
    const draft = emptyHouseSceneDraft('hrm_keuken');
    expect(houseSceneDraftReady(draft)).toBe(false);
    const ready = {
      ...draft,
      name: '  Ontbijt ',
      actions: houseSceneCandidates(devices, draft, 'en').slice(0, 2),
    };
    expect(houseSceneDraftReady(ready)).toBe(true);
    const body = houseSceneSetBody(ready);
    expect(body.name).toBe('Ontbijt');
    expect(body.roomId).toBe('hrm_keuken');
    expect(body.actions).toHaveLength(2);
  });

  it('switches a line between on and off, open and close, and steps a thermostat by half a degree', () => {
    const on = houseSceneActionForChoice({ kind: 'turn_on', brightness: 60 }, 'on');
    expect(on).toEqual({ kind: 'turn_on', brightness: 60 });
    expect(houseSceneChoiceOf(houseSceneActionForChoice(on, 'off'))).toBe('off');
    expect(houseSceneChoiceOf({ kind: 'set_cover', position: 0 })).toBe('close');
    const line = {
      action: { kind: 'set_temperature' as const, temperature: 20, unit: 'C' as const },
      min: 18,
      max: 21,
    };
    expect(houseSceneStepTemperature(line, 1)).toMatchObject({ temperature: 20.5 });
    expect(
      houseSceneStepTemperature({ ...line, action: { ...line.action, temperature: 21 } }, 1),
    ).toMatchObject({
      temperature: 21,
    });
  });

  it('steps a thermostat in its own unit, within its own range, and falls back only when it has none', () => {
    const fahrenheit = { kind: 'set_temperature' as const, temperature: 68, unit: 'F' as const };
    // No range from the thermostat: 41–95 °F, never the Celsius 5–35.
    expect(houseSceneStepTemperature({ action: fahrenheit }, 1)).toMatchObject({
      temperature: 69,
      unit: 'F',
    });
    expect(houseSceneStepTemperature({ action: { ...fahrenheit, temperature: 95 } }, 1)).toMatchObject({
      temperature: 95,
    });
    expect(
      houseSceneStepTemperature({ action: { kind: 'set_temperature', temperature: 35, unit: 'C' } }, 1),
    ).toMatchObject({ temperature: 35 });

    // A Fahrenheit thermostat in a Celsius house: its own range, and the owner's 17–22 °C limit for this viewer.
    const cap = {
      kind: 'climate' as const,
      state: { targetTemp: 70 },
      meta: { unit: '°F', min: 45, max: 90 },
      climateLimits: { minTemp: 17, maxTemp: 22, unit: 'C' as const },
    } as unknown as ProjectedHouseCapability;
    expect(houseSceneDefaultAction(cap, 'C')).toEqual({
      kind: 'set_temperature',
      temperature: 70,
      unit: 'F',
    });
    expect(houseSceneTemperatureBounds(cap, 'F', 'C')).toEqual({ min: 62.6, max: 71.6 });
    expect(
      houseSceneStepTemperature({ action: { ...fahrenheit, temperature: 71 }, min: 62.6, max: 71.6 }, 1),
    ).toMatchObject({ temperature: 71 });
    expect(houseSceneTemperatureBounds({ ...cap, climateLimits: null }, 'F', 'C')).toEqual({
      min: 45,
      max: 90,
    });

    // A stored scene's line takes its range from the room's devices when the editor opens it.
    const stored = { capabilityId: 'hcp_thermo', action: fahrenheit };
    const devices = [
      { capabilities: [{ ...cap, id: 'hcp_thermo', climateLimits: null }] },
    ] as ProjectedHouseDevice[];
    const bounded = houseSceneLineWithBounds(stored, devices, 'C');
    expect(bounded).toMatchObject({ min: 45, max: 90 });
    expect(
      houseSceneStepTemperature({ ...bounded, action: { ...fahrenheit, temperature: 90 } }, 1),
    ).toMatchObject({
      temperature: 90,
    });
    expect(houseSceneLineWithBounds(stored, [], 'C')).toBe(stored);
  });
});
