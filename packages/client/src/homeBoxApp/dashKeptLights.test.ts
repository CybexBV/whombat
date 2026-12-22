import { describe, expect, it } from 'vitest';
import type { DashLightView } from './dashboards';
import { type DashLightsNow, dashKeepLights } from './dashKeptLights';

const light = (key: string, on: boolean, level: number | null = null): DashLightView => ({
  key,
  name: key,
  room: null,
  on,
  level: level === null ? null : on ? level : 0,
  dimmable: level !== null,
  switch: { device: key, control: 'on', value: `${key}.on` },
  dim: null,
  state: on ? 'On' : 'Off',
});
const now = (lights: DashLightView[], more: Partial<DashLightsNow> = {}): DashLightsNow => ({
  place: 'family/lights',
  lights,
  whole: true,
  ...more,
});
/** The rows as “name” when on and “(name)” when off, answer after answer. */
const rows = (...answers: DashLightsNow[]) => {
  let kept: ReturnType<typeof dashKeepLights> | null = null;
  for (const answer of answers) kept = dashKeepLights(kept, answer, 'Off');
  return kept?.lights.map((l) => (l.on ? l.key : `(${l.key})`));
};

describe('the lights a page of every light on keeps', () => {
  it('starts with what is on, and shows nothing when nothing is', () => {
    expect(rows(now([light('hall', true), light('desk', false)]))).toEqual(['hall']);
    expect(rows(now([light('hall', false)]))).toEqual([]);
  });

  it('keeps a light that went off in its place, and lets it come on again there', () => {
    const start = now([light('hall', true), light('desk', true), light('lamp', true)]);
    // Read again, the Home box lists the lights that are on first.
    const off = now([light('desk', true), light('lamp', true), light('hall', false)]);
    expect(rows(start, off)).toEqual(['(hall)', 'desk', 'lamp']);
    expect(rows(start, off, start)).toEqual(['hall', 'desk', 'lamp']);
  });

  it('keeps them all after All lights off', () => {
    expect(
      rows(
        now([light('hall', true), light('desk', true)]),
        now([light('hall', false), light('desk', false)]),
      ),
    ).toEqual(['(hall)', '(desk)']);
  });

  it('adds a light that comes on under the others', () => {
    expect(
      rows(now([light('hall', true), light('desk', false)]), now([light('desk', true), light('hall', true)])),
    ).toEqual(['hall', 'desk']);
  });

  it('starts again on another page', () => {
    const start = now([light('hall', true)]);
    expect(rows(start, now([light('hall', false)], { place: 'family/upstairs' }))).toEqual([]);
  });

  it('keeps a light a large home’s answer has no room for as Off, and drops one that is gone', () => {
    const start = now([light('hall', true, 60), light('desk', true)], { whole: false });
    const cut = dashKeepLights(
      dashKeepLights(null, start, 'Off'),
      now([light('desk', true), light('lamp', false)], { whole: false }),
      'Off',
    );
    expect(cut.lights[0]).toMatchObject({ key: 'hall', on: false, level: 0, state: 'Off' });
    expect(cut.lights[0]?.switch).toEqual(start.lights[0]?.switch);
    // With only lit lights in the answer, one it leaves out may still be on: it stays as it was.
    expect(rows(start, now([light('desk', true)], { whole: false }))).toEqual(['hall', 'desk']);
    expect(rows(start, now([light('desk', true)]))).toEqual(['desk']);
  });

  it('gives the same rows back for the same answer, so a page can ask on every render', () => {
    const answer = now([light('hall', true)]);
    const kept = dashKeepLights(null, answer, 'Off');
    expect(dashKeepLights(kept, answer, 'Off')).toBe(kept);
  });
});
