import { MoveInRow } from '@whombat/home-api/v2';
import { MOVE_IN_ROWS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { dashLightToggle } from './dashboards';
import { homeMoveInLight } from './moveInLight';

const id = 'move-1234567890abcdef12345678';
const light = {
  key: `${id}.on`,
  name: 'Lamp',
  room: null,
  level: null,
  on: false,
  state: 'Off',
  switch: null,
  dim: null,
  dimmable: false,
};
const connected = MoveInRow.parse({
  ...MOVE_IN_ROWS.connected,
  native: null,
  dashboardValues: [light.key, `${id}.level`],
});

describe('one imported light on the dashboard', () => {
  it('distinguishes no reading from off, even before the routes arrive', () => {
    const initial = homeMoveInLight(light, undefined);
    expect(initial?.light.state).toMatch(/no reading/i);
    expect(initial?.light.switch).toBeNull();
    expect(homeMoveInLight(light, { ...connected, dashboardValues: undefined })?.light.dim).toBeNull();
    expect(homeMoveInLight({ ...light, key: 'native.on' }, undefined)).toBeNull();
  });
  it('explains why switching is unavailable before identifying the route', () => {
    const off = homeMoveInLight(light, {
      ...connected,
      controls: [],
      reasons: ['through_home_assistant', 'compatibility_off'],
    });
    expect(off?.via).toMatch(/off/i);
  });
  it('offers the owner an individual tap only when allowed, without adding it to room actions', () => {
    const shown = homeMoveInLight(light, connected);
    expect(shown?.light.state).toMatch(/40.*from Home Assistant .+\. It may have changed since\./i);
    expect(shown?.throughHomeAssistant).toBe(true);
    expect(shown?.light.dim?.value).toBe(`${id}.level`);
    expect(shown?.light.switch?.value).toBe(light.key);
    expect(dashLightToggle(light, true)).toBeNull();
    const paused = homeMoveInLight(light, {
      ...connected,
      controls: connected.controls.map((c) => ({ ...c, now: false })),
    });
    expect(paused?.throughHomeAssistant).toBe(false);
    expect(paused?.light.switch).toBeNull();
    expect(paused?.light.dim).toBeNull();
  });
});
