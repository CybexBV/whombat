import { describe, expect, it } from 'vitest';
import {
  APP_SENSOR_EXAMPLES,
  APP_SENSOR_MARA,
  APP_SENSOR_REFS,
  APP_SENSOR_REFUSED,
  CALL_EXAMPLES,
} from '../src/v2/examples.js';
import {
  APP_SENSOR_BINDINGS_MAX,
  APP_SENSOR_CLOCK_SKEW_SECONDS,
  APP_SENSOR_FRESH_SECONDS,
  APP_SENSOR_HOUSEHOLD_MAX,
  APP_SENSOR_KINDS,
  APP_SENSOR_REPEAT_SECONDS,
  APP_SENSOR_TERMS_DAYS,
  AppSensorBinding,
  type AppSensorReading,
  AppSensorShared,
  AppSensorsInput,
  AppSensorsOutput,
  answerForMinor,
  appSensorBindCheck,
  appSensorFresh,
  appSensorReadingCheck,
  appSensorReportCheck,
  appSensorReportInput,
  appSensorRevokeCheck,
  askerRefusal,
  HOME_APP_SENSORS_MINOR,
  HOME_CALLS,
  HOME_MESSAGE_MAX_BYTES,
  HOME_PRESENCE_MINOR,
  homeAnswerOutput,
  homeJsonBytes,
  readCall,
} from '../src/v2/index.js';

const CALL = 'app.sensors';
const at = HOME_APP_SENSORS_MINOR;
const before = at - 1;
const NOW = Date.parse('2026-12-17T09:30:00+01:00');
const S = 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const parses = (output: unknown) => AppSensorsOutput.safeParse(output).success;
const level = (percent: number, ms: number): AppSensorReading => ({
  sensor: 'battery_level',
  percent,
  at: iso(ms),
});
const charging = (on: boolean, ms: number): AppSensorReading => ({
  sensor: 'battery_charging',
  charging: on,
  at: iso(ms),
});
const inputs = Object.values(APP_SENSOR_EXAMPLES).map((e) => e.input);

describe('Home API 2.27: app sensors', () => {
  it('is one call for everyone on the Home box in their own session, never a screen’s or an assistant’s', () => {
    expect(HOME_CALLS[CALL]).toMatchObject({
      answeredBy: 'home_box',
      need: 'member',
      screens: false,
      agents: false,
      changes: 'people',
      since: HOME_APP_SENSORS_MINOR,
    });
    expect(CALL_EXAMPLES[CALL]).toBe(APP_SENSOR_EXAMPLES.mine);
    for (const input of inputs) {
      for (const role of ['owner', 'admin', 'member'] as const)
        expect(askerRefusal(CALL, { who: 'person', role }, input)).toBeNull();
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toMatchObject({
        code: 'not_allowed',
      });
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toMatchObject({
        code: 'not_allowed',
      });
    }
  });

  it('is unknown to an older app or Home box, and changes no older answer', () => {
    for (const input of inputs) {
      expect(readCall('home_box', CALL, input, before, at)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, at, before).ok).toBe(false);
      expect(readCall('home_box', CALL, input, at, at).ok).toBe(true);
    }
    expect(HOME_PRESENCE_MINOR).toBeLessThan(at);
    for (const call of ['presence', 'notify.devices'] as const) {
      const answer = homeAnswerOutput(call, CALL_EXAMPLES[call].output);
      expect(answerForMinor(call, answer, at)).toEqual(answerForMinor(call, answer, before));
    }
  });

  it('reads every example, and every answer fits its schema', () => {
    for (const [name, example] of Object.entries(APP_SENSOR_EXAMPLES)) {
      expect(readCall('home_box', CALL, example.input, at, at).ok, name).toBe(true);
      expect(() => homeAnswerOutput(CALL, example.output), name).not.toThrow();
    }
  });

  it('refuses another person or phone, made-up names, locations, network names and open-ended consent', () => {
    for (const { input, why } of APP_SENSOR_REFUSED) {
      const read = readCall('home_box', CALL, input, at, at);
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
    expect([...APP_SENSOR_KINDS]).toEqual(['battery_level', 'battery_charging']);
    expect([...APP_SENSOR_TERMS_DAYS]).toEqual([1, 7, 30, 90]);
    for (const days of APP_SENSOR_TERMS_DAYS)
      expect(AppSensorsInput.safeParse({ ...APP_SENSOR_EXAMPLES.bind.input, days }).success).toBe(true);
    for (const days of [0, 2, 91, 365, Number.POSITIVE_INFINITY, null])
      expect(AppSensorsInput.safeParse({ ...APP_SENSOR_EXAMPLES.bind.input, days }).success).toBe(false);
  });
});

describe('binding a phone', () => {
  const bind = APP_SENSOR_EXAMPLES.bind.input;

  it('is the phone’s own, answers a lost answer again, and never lets a browser, a Whombat or a passkey bind', () => {
    expect(appSensorBindCheck(bind, { way: 'phone', earlier: null })).toEqual({ do: 'bind' });
    for (const way of ['browser', 'whombat', 'passkey'] as const)
      expect(appSensorBindCheck(bind, { way, earlier: null })).toEqual({ do: 'refuse', why: 'not_phone' });
    expect(appSensorBindCheck(bind, { way: 'phone', earlier: bind })).toEqual({ do: 'again' });
    expect(
      appSensorBindCheck(
        { ...bind, sensors: ['battery_charging', 'battery_level'] },
        { way: 'phone', earlier: bind },
      ),
    ).toEqual({ do: 'again' });
    for (const other of [
      { ...bind, audience: 'self' },
      { ...bind, days: 30 },
      { ...bind, sensors: ['battery_level'] },
    ] as const)
      expect(appSensorBindCheck(other, { way: 'phone', earlier: bind })).toEqual({
        do: 'refuse',
        why: 'request_reused',
      });
  });

  it('answers a new binding as this phone’s, active, within its term and with nothing in it', () => {
    const bound = APP_SENSOR_EXAMPLES.bind.output;
    expect(parses(bound)).toBe(true);
    expect(parses({ ...bound, binding: { ...APP_SENSOR_MARA, thisOne: false } })).toBe(false);
    expect(parses({ ...bound, binding: { ...APP_SENSOR_MARA, state: 'ended' } })).toBe(false);
    const reading = { sensor: 'battery_level', percent: 64, at: APP_SENSOR_MARA.since, fresh: true };
    expect(parses({ ...bound, binding: { ...APP_SENSOR_MARA, readings: [reading] } })).toBe(false);
    expect(parses({ ...bound, again: true, binding: { ...APP_SENSOR_MARA, readings: [reading] } })).toBe(
      true,
    );
    const ok = (b: unknown) => AppSensorBinding.safeParse(b).success;
    expect(ok({ ...APP_SENSOR_MARA, expires: '2027-03-17T09:30:01+01:00' })).toBe(false);
    expect(ok({ ...APP_SENSOR_MARA, expires: APP_SENSOR_MARA.since })).toBe(false);
    expect(
      ok({
        ...APP_SENSOR_MARA,
        sensors: ['battery_level'],
        readings: [{ ...reading, sensor: 'battery_charging', charging: true, percent: undefined }],
      }),
    ).toBe(false);
    expect(ok({ ...APP_SENSOR_MARA, state: 'ended', readings: [reading] })).toBe(false);
    for (const leak of [
      { latitude: 52.37 },
      { ssid: 'LindenWiFi' },
      { address: '10.100.0.7' },
      { person: 'hp_teolindqvistaaaa' },
    ])
      expect(ok({ ...APP_SENSOR_MARA, ...leak })).toBe(false);
  });
});

describe('reporting from a phone', () => {
  const binding = {
    binding: APP_SENSOR_REFS.maraBinding,
    sensors: ['battery_level', 'battery_charging'] as const,
    since: iso(NOW - 60 * S),
    expires: '2026-12-24T09:30:00+01:00',
  };
  const report = (readings: AppSensorReading[]) => ({ binding: APP_SENSOR_REFS.maraBinding, readings });

  it('never sends or saves samples measured outside this consent period', () => {
    const active = { ...binding, state: 'active' as const };
    for (const [at, now] of [
      [Date.parse(binding.since) - 1, NOW],
      [Date.parse(binding.expires), Date.parse(binding.expires) - 1],
    ] as const) {
      const measured = [level(54, at)];
      expect(appSensorReportInput(active, measured, now)).toBeNull();
      expect(appSensorReportCheck(report(measured), { now, binding, kept: () => null })).toEqual({
        do: 'take',
        keep: [],
        ignored: [{ sensor: 'battery_level', why: 'stale' }],
      });
    }
  });

  it('takes readings only from the phone that bound, while the binding holds, of the sensors it grants', () => {
    const fresh = [level(64, NOW - 20 * S), charging(true, NOW - 20 * S)];
    expect(appSensorReportCheck(report(fresh), { now: NOW, binding, kept: () => null })).toEqual({
      do: 'take',
      keep: fresh,
      ignored: [],
    });
    // Another phone's binding, the same person's or someone else's, is not held for this phone.
    expect(appSensorReportCheck(report(fresh), { now: NOW, binding: null, kept: () => null })).toEqual({
      do: 'refuse',
      why: 'unknown_ref',
    });
    expect(
      appSensorReportCheck(report(fresh), {
        now: NOW,
        binding: { ...binding, binding: APP_SENSOR_REFS.teoBinding },
        kept: () => null,
      }),
    ).toEqual({ do: 'refuse', why: 'unknown_ref' });
    expect(
      appSensorReportCheck(report(fresh), { now: Date.parse(binding.expires), binding, kept: () => null }),
    ).toEqual({
      do: 'refuse',
      why: 'ended',
    });
    expect(appSensorReportCheck(report(fresh), { now: Number.NaN, binding, kept: () => null })).toEqual({
      do: 'refuse',
      why: 'ended',
    });
    expect(
      appSensorReportCheck(report(fresh), {
        now: NOW,
        binding: { ...binding, sensors: ['battery_level'] },
        kept: () => null,
      }),
    ).toEqual({ do: 'refuse', why: 'not_granted' });
  });

  it('ignores a reading from the future, too old, not newer, or the same again too soon', () => {
    const skew = APP_SENSOR_CLOCK_SKEW_SECONDS * S;
    const freshFor = APP_SENSOR_FRESH_SECONDS * S;
    const repeat = APP_SENSOR_REPEAT_SECONDS * S;
    expect(appSensorReadingCheck(level(50, NOW + skew), null, NOW)).toEqual({ do: 'keep' });
    expect(appSensorReadingCheck(level(50, NOW + skew + 1), null, NOW)).toEqual({
      do: 'ignore',
      why: 'future',
    });
    expect(appSensorReadingCheck(level(50, NOW - freshFor), null, NOW)).toEqual({ do: 'keep' });
    expect(appSensorReadingCheck(level(50, NOW - freshFor - 1), null, NOW)).toEqual({
      do: 'ignore',
      why: 'stale',
    });
    expect(appSensorReadingCheck(level(50, NOW), null, Number.NaN)).toEqual({ do: 'ignore', why: 'stale' });
    const kept = level(50, NOW - 30 * S);
    expect(appSensorReadingCheck(level(49, NOW - 30 * S), kept, NOW)).toEqual({ do: 'ignore', why: 'older' });
    expect(appSensorReadingCheck(level(49, NOW - 40 * S), kept, NOW)).toEqual({ do: 'ignore', why: 'older' });
    expect(appSensorReadingCheck(level(50, NOW - 30 * S + repeat - 1), kept, NOW)).toEqual({
      do: 'ignore',
      why: 'repeat',
    });
    expect(appSensorReadingCheck(level(50, NOW - 30 * S + repeat), kept, NOW)).toEqual({ do: 'keep' });
    // A change is kept at once: unplugging the phone is the event that matters.
    expect(appSensorReadingCheck(level(49, NOW - 29 * S), kept, NOW)).toEqual({ do: 'keep' });
    const plugged = charging(true, NOW - 10 * S);
    expect(appSensorReadingCheck(charging(false, NOW - 9 * S), plugged, NOW)).toEqual({ do: 'keep' });
    expect(appSensorReadingCheck(charging(true, NOW - 9 * S), plugged, NOW)).toEqual({
      do: 'ignore',
      why: 'repeat',
    });
  });

  it('answers a report with what it kept and ignored, each reading once', () => {
    expect(parses(APP_SENSOR_EXAMPLES.reportAgain.output)).toBe(true);
    expect(
      parses({
        status: 'reported',
        binding: APP_SENSOR_REFS.maraBinding,
        kept: ['battery_level'],
        ignored: [{ sensor: 'battery_level', why: 'older' }],
      }),
    ).toBe(false);
    expect(
      parses({
        status: 'reported',
        binding: APP_SENSOR_REFS.maraBinding,
        kept: [],
        ignored: [{ sensor: 'battery_level', why: 'too_far' }],
      }),
    ).toBe(false);
    const mixed = appSensorReportCheck(
      report([level(63, NOW), charging(true, NOW - 2 * APP_SENSOR_FRESH_SECONDS * S)]),
      {
        now: NOW,
        binding,
        kept: () => null,
      },
    );
    expect(mixed).toEqual({
      do: 'take',
      keep: [level(63, NOW)],
      ignored: [{ sensor: 'battery_charging', why: 'stale' }],
    });
  });

  it('builds a report only of granted, fresh, measured readings, and none after the binding ends', () => {
    const active = { ...binding, sensors: ['battery_level'] as const, state: 'active' as const };
    const measured = [level(64, NOW - S), charging(true, NOW - S), level(63, NOW - 2 * S)];
    expect(appSensorReportInput(active, measured, NOW)).toEqual({
      action: 'report',
      binding: APP_SENSOR_REFS.maraBinding,
      readings: [level(64, NOW - S)],
    });
    expect(AppSensorsInput.safeParse(appSensorReportInput(active, measured, NOW)).success).toBe(true);
    expect(appSensorReportInput({ ...active, state: 'ended' }, measured, NOW)).toBeNull();
    expect(appSensorReportInput(active, measured, Date.parse(active.expires))).toBeNull();
    expect(appSensorReportInput(active, [charging(true, NOW)], NOW)).toBeNull();
    expect(appSensorReportInput(active, [level(64, NOW - 2 * APP_SENSOR_FRESH_SECONDS * S)], NOW)).toBeNull();
    const outOfRange = { sensor: 'battery_level', percent: 140, at: iso(NOW) } as const;
    expect(appSensorReportInput(active, [outOfRange], NOW)).toBeNull();
    expect(appSensorReportInput(null, measured, NOW)).toBeNull();
  });
});

describe('revoking and reading', () => {
  const revoke = APP_SENSOR_EXAMPLES.revoke.input;

  it('lets the person end any of their own bindings, once, and nobody else’s', () => {
    const holds = (b: string) => b === APP_SENSOR_REFS.maraBinding;
    expect(appSensorRevokeCheck(revoke, { earlier: null, holds })).toEqual({ do: 'revoke' });
    expect(appSensorRevokeCheck(revoke, { earlier: APP_SENSOR_REFS.maraBinding, holds })).toEqual({
      do: 'again',
    });
    expect(appSensorRevokeCheck(revoke, { earlier: APP_SENSOR_REFS.teoBinding, holds })).toEqual({
      do: 'refuse',
      why: 'request_reused',
    });
    expect(
      appSensorRevokeCheck({ ...revoke, binding: APP_SENSOR_REFS.teoBinding }, { earlier: null, holds }),
    ).toEqual({
      do: 'refuse',
      why: 'unknown_ref',
    });
  });

  it('lists one binding per phone, with at most one asking, and an ended one empty', () => {
    const mine = APP_SENSOR_EXAMPLES.mineTeo.output;
    expect(parses(mine)).toBe(true);
    const [now, old] = mine.bindings;
    expect(parses({ ...mine, bindings: [now, { ...old, way: now.way }] })).toBe(false);
    expect(parses({ ...mine, bindings: [now, { ...old, binding: now.binding }] })).toBe(false);
    expect(parses({ ...mine, bindings: [now, { ...old, thisOne: true }] })).toBe(false);
    expect(parses({ ...mine, bindings: [now, { ...old, readings: now.readings }] })).toBe(false);
  });

  it('shows the household only what people share, with no phone’s way in or binding', () => {
    const shared = APP_SENSOR_EXAMPLES.household.output;
    expect(parses(shared)).toBe(true);
    const phone = shared.phones[0];
    for (const leak of [
      { way: APP_SENSOR_REFS.maraPhone },
      { binding: APP_SENSOR_REFS.maraBinding },
      { audience: 'household' },
      { location: 'home' },
    ])
      expect(AppSensorShared.safeParse({ ...phone, ...leak }).success).toBe(false);
    const many = {
      status: 'household',
      phones: Array.from({ length: APP_SENSOR_HOUSEHOLD_MAX }, () => ({
        ...phone,
        name: 'N'.repeat(80),
        device: 'D'.repeat(80),
      })),
      more: 9,
    };
    expect(homeJsonBytes(many)).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
    expect(parses(many)).toBe(true);
    expect(parses({ ...many, phones: [...many.phones, phone] })).toBe(false);
  });

  it('fits every binding a person may have in one answer', () => {
    const longest = (i: number) => ({
      ...APP_SENSOR_MARA,
      binding: `as_${'a'.repeat(14)}${'abcdefghijklmnopqrstuvwxyz234567'[i >> 5]}${'abcdefghijklmnopqrstuvwxyz234567'[i & 31]}`,
      way: `hw_${'a'.repeat(14)}${'abcdefghijklmnopqrstuvwxyz234567'[i >> 5]}${'abcdefghijklmnopqrstuvwxyz234567'[i & 31]}`,
      device: 'D'.repeat(80),
      thisOne: i === 0,
      readings: [
        { sensor: 'battery_level', percent: 100, at: APP_SENSOR_MARA.since, fresh: true },
        { sensor: 'battery_charging', charging: true, at: APP_SENSOR_MARA.since, fresh: true },
      ],
    });
    const mine = {
      status: 'mine',
      bindings: Array.from({ length: APP_SENSOR_BINDINGS_MAX }, (_, i) => longest(i)),
    };
    expect(homeJsonBytes(mine)).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
    expect(parses(mine)).toBe(true);
  });

  it('calls a reading fresh only within its window and not from the future', () => {
    expect(appSensorFresh(iso(NOW), NOW)).toBe(true);
    expect(appSensorFresh(iso(NOW - APP_SENSOR_FRESH_SECONDS * S), NOW)).toBe(true);
    expect(appSensorFresh(iso(NOW - APP_SENSOR_FRESH_SECONDS * S - 1), NOW)).toBe(false);
    expect(appSensorFresh(iso(NOW + APP_SENSOR_CLOCK_SKEW_SECONDS * S + 1), NOW)).toBe(false);
    expect(appSensorFresh('yesterday', NOW)).toBe(false);
    expect(appSensorFresh(iso(NOW), Number.NaN)).toBe(false);
  });

  it('carries no coordinates, network names or addresses in any example answer', () => {
    const json = JSON.stringify(Object.values(APP_SENSOR_EXAMPLES).map((e) => e.output));
    expect(json).not.toMatch(/latitude|longitude|ssid|bssid|zone|carrier|\b\d{1,3}(\.\d{1,3}){3}\b/i);
  });
});
