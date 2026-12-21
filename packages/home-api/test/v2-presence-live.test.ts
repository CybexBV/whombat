import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, PEOPLE } from '../src/v2/examples.js';
import {
  answerForMinor,
  HOME_CALLS,
  PresenceLiveInput,
  PresenceLiveOutput,
  readCall,
} from '../src/v2/index.js';

const call = 'presence.live';
const { input, output } = CALL_EXAMPLES[call];

describe('live phone location', () => {
  it('is an optional personal app call, separate from ordinary presence', () => {
    expect(HOME_CALLS[call]).toMatchObject({ since: 47, need: 'member', agents: false, screens: false });
    expect(readCall('home_box', call, input, 47, 46).ok).toBe(false);
    const ordinary = { people: [], sharing: false };
    const offered = { ...ordinary, liveLocation: true } as const;
    expect(answerForMinor('presence', offered, 46)).toEqual(ordinary);
    expect(answerForMinor('presence', offered, 47)).toEqual(offered);
  });
  it('never takes identity or audience with a fix and permits an empty audience', () => {
    const id = PEOPLE.teo.person;
    for (const action of [
      input,
      { action: 'clear' },
      { action: 'read' },
      { action: 'share', recipients: [] },
      { action: 'share', recipients: [id] },
    ])
      expect(PresenceLiveInput.safeParse(action).success).toBe(true);
    for (const action of [
      { ...input, person: id },
      { ...input, recipients: [id] },
      { ...input, point: { ...input.point, latitude: 91 } },
      { action: 'share', recipients: [id, id] },
      { action: 'read', person: id },
    ])
      expect(PresenceLiveInput.safeParse(action).success).toBe(false);
  });
  it('rejects history, expired fixes and future fixes beyond clock tolerance', () => {
    expect(PresenceLiveOutput.parse(output)).toEqual(output);
    expect(
      PresenceLiveOutput.safeParse({ ...output, locations: [...output.locations, ...output.locations] })
        .success,
    ).toBe(false);
    for (const offset of [3600000, -60001])
      expect(
        PresenceLiveOutput.safeParse({
          ...output,
          now: new Date(Date.parse(output.now) + offset).toISOString(),
        }).success,
      ).toBe(false);
  });
});
