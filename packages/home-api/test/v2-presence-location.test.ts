import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, PEOPLE } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALLS,
  HOME_PEOPLE_MAX,
  HOME_PRESENCE_LOCATION_MINOR,
  PresenceLocationInput,
  PresenceLocationOutput,
  PresenceOutput,
  readCall,
} from '../src/v2/index.js';

const call = 'presence.location';
const { input, output } = CALL_EXAMPLES[call];
const point = { latitude: 52.1, longitude: -4.25, accuracyM: 8.5 };

describe('private location check-ins', () => {
  it('requires an app session at 2.47 on both sides and never accepts a linked actor', () => {
    const minor = HOME_PRESENCE_LOCATION_MINOR;
    expect(minor).toBe(47);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(minor);
    expect(HOME_CALLS[call]).toMatchObject({
      since: minor,
      need: 'member',
      changes: 'people',
      agents: false,
      screens: false,
    });
    for (const ask of [input, { action: 'read' }, { action: 'clear' }]) {
      expect(readCall('home_box', call, ask, minor, minor).ok).toBe(true);
      for (const result of [
        readCall('home_box', call, ask, minor - 1, minor),
        readCall('home_box', call, ask, minor, minor - 1),
        readCall('whombat', call, ask, minor, minor),
      ]) {
        expect(result).toMatchObject({ ok: false, error: { code: 'unknown_call' } });
      }
      expect(askerRefusal(call, { who: 'person', role: 'member' }, ask)).toBeNull();
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, ask)?.code).toBe(
        'not_allowed',
      );
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, ask)?.code).toBe('not_allowed');
    }
    expect(HOME_CALLS['presence.report'].input.safeParse({ at: 'home', via: 'manual', point }).success).toBe(
      false,
    );
  });

  it('advertises only the capability on ordinary presence and omits it below 2.47', () => {
    const legacy = { sharing: false, people: [] };
    const offered = { ...legacy, location: true } as const;
    expect(PresenceOutput.parse(legacy)).toEqual(legacy);
    expect(PresenceOutput.parse(offered)).toEqual(offered);
    expect(answerForMinor('presence', offered, 46)).toEqual(legacy);
    expect(answerForMinor('presence', offered, 47)).toEqual(offered);
  });

  it('takes a place, a point or both, with a bounded lifetime, ETA and audience', () => {
    expect(PresenceLocationInput.parse(input)).toEqual(input);
    const { place, ...base } = input;
    expect(PresenceLocationInput.safeParse({ ...base, point, durationMinutes: 60 }).success).toBe(true);
    expect(PresenceLocationInput.safeParse({ ...base, point, place, etaMinutes: 45 }).success).toBe(true);
    for (const bad of [
      base,
      { ...base, etaMinutes: 10 },
      { ...input, person: PEOPLE.ines.person },
      { ...input, at: output.now },
      { ...input, expiresAt: output.now },
      { ...input, durationMinutes: 30 },
      { ...input, recipients: [] },
      { ...input, recipients: ['everyone'] },
      { ...input, recipients: [PEOPLE.teo.person, PEOPLE.teo.person] },
      { ...input, recipients: Array(HOME_PEOPLE_MAX).fill(PEOPLE.teo.person) },
      ...['', ' ', ' trail ', 'a\nb', 'a\u202eb', 'x'.repeat(81)].map((place) => ({ ...input, place })),
      ...[0, 1.5, 1441].map((etaMinutes) => ({ ...input, etaMinutes })),
      ...[
        { latitude: 91 },
        { longitude: -181 },
        { latitude: Number.NaN },
        { accuracyM: -1 },
        { accuracyM: 100_001 },
        { accuracyM: undefined },
        { altitude: 20 },
      ].map((extra) => ({ ...base, point: { ...point, ...extra } })),
      { action: 'clear', person: PEOPLE.ines.person },
      { action: 'read', recipients: [PEOPLE.ines.person] },
    ]) {
      expect(PresenceLocationInput.safeParse(bad).success).toBe(false);
    }
  });

  it('only accepts current rows, one per sender, with at most one audience', () => {
    expect(PresenceLocationOutput.parse(output)).toEqual(output);
    const [row] = output.locations;
    for (const bad of [
      { ...output, now: row.expiresAt },
      { ...output, locations: [row, row] },
      { ...output, locations: [row, { ...row, person: PEOPLE.ines.person }] },
      { ...output, locations: [{ ...row, recipients: [row.person] }] },
      { ...output, locations: [{ ...row, expiresAt: '2026-12-13T14:47:00+01:00' }] },
    ]) {
      expect(PresenceLocationOutput.safeParse(bad).success).toBe(false);
    }
  });
});
