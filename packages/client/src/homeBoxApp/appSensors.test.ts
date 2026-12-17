/**
 * A phone's battery shared with a Home box, in words (Home API 2.27): only the phone app on a phone starts sharing and a
 * shared screen shows none of it; nothing is chosen for the person; a sharing past its end shows nothing; a reading is
 * current only while it truly is now; and a report carries only what this phone's own sharing grants, from values the
 * phone actually measured.
 */
import { type AppSensorBinding, AppSensorsInput, type AppSensorsOutput } from '@whombat/home-api/v2';
import { APP_SENSOR_EXAMPLES, APP_SENSOR_MARA, APP_SENSOR_REFS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  HOME_APP_SENSOR_EMPTY_DRAFT,
  homeAppSensorActive,
  homeAppSensorBindInput,
  homeAppSensorBindingView,
  homeAppSensorChoice,
  homeAppSensorChoiceKey,
  homeAppSensorHouseholdView,
  homeAppSensorMeasured,
  homeAppSensorMineView,
  homeAppSensorRefusalText,
  homeAppSensorReport,
  homeAppSensorReportText,
  homeAppSensorRevokeInput,
  homeAppSensorsAccess,
  homeAppSensorsSpoken,
  homeAppSensorsWords,
  homeAppSensorTermOptions,
  homeAppSensorThisBinding,
  homeThisWayKind,
} from './appSensors';

const V27 = { major: 2, minor: 27 } as const;
const plain = <T>(x: unknown) => structuredClone(x) as T;
const NOW = Date.parse('2026-12-17T09:30:30+01:00');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(NOW) };
type Mine = Extract<AppSensorsOutput, { status: 'mine' }>;
type Household = Extract<AppSensorsOutput, { status: 'household' }>;
const mara = plain<AppSensorBinding>(APP_SENSOR_MARA);

describe('who sees it and where it starts', () => {
  it('speaks it from 2.27 on Home API 2 only', () => {
    expect(homeAppSensorsSpoken({ major: 2, minor: 26 })).toBe(false);
    expect(homeAppSensorsSpoken(V27)).toBe(true);
    expect(homeAppSensorsSpoken({ major: 3, minor: 27 })).toBe(false);
    expect(homeAppSensorsSpoken(null)).toBe(false);
    expect(
      homeAppSensorsAccess({
        version: { major: 2, minor: 26 },
        surface: 'phone',
        way: 'phone',
        connected: true,
      }),
    ).toEqual({ view: 'older' });
  });

  it('starts only in the phone app on a phone, connected; a shared screen shows nothing', () => {
    const at = { version: V27, connected: true } as const;
    expect(homeAppSensorsAccess({ ...at, surface: 'phone', way: 'phone' })).toEqual({
      view: 'shown',
      canBind: true,
      noBind: null,
      canStop: true,
    });
    expect(homeAppSensorsAccess({ ...at, surface: 'web', way: 'browser' })).toMatchObject({
      canBind: false,
      noBind: 'not_phone',
      canStop: true,
    });
    // The phone app signed in some other way (a linked Whombat, a passkey) isn't a phone's own way in.
    expect(homeAppSensorsAccess({ ...at, surface: 'phone', way: 'whombat' })).toMatchObject({
      canBind: false,
      noBind: 'not_phone',
    });
    expect(homeAppSensorsAccess({ ...at, surface: 'phone', way: null })).toMatchObject({ canBind: false });
    expect(homeAppSensorsAccess({ ...at, surface: 'phone', way: 'phone', connected: false })).toMatchObject({
      canBind: false,
      noBind: 'offline',
      canStop: false,
    });
    expect(homeAppSensorsAccess({ ...at, surface: 'wall', way: 'phone' })).toEqual({ view: 'hidden' });
  });

  it('finds the kind of this session’s own way in', () => {
    expect(
      homeThisWayKind([
        { kind: 'browser', thisOne: false },
        { kind: 'phone', thisOne: true },
      ]),
    ).toBe('phone');
    expect(homeThisWayKind([{ kind: 'phone', thisOne: false }])).toBeNull();
    expect(homeThisWayKind(null)).toBeNull();
  });
});

describe('the person’s choice', () => {
  it('chooses nothing for them: every part must be picked', () => {
    expect(homeAppSensorChoice(HOME_APP_SENSOR_EMPTY_DRAFT)).toEqual({
      ok: false,
      missing: ['sensors', 'audience', 'days'],
    });
    expect(homeAppSensorChoice({ sensors: ['battery_level'], audience: 'self', days: null })).toEqual({
      ok: false,
      missing: ['days'],
    });
    expect(
      homeAppSensorChoice({ sensors: ['battery_level'], audience: null, days: 7 } as never),
    ).toMatchObject({ ok: false, missing: ['audience'] });
    // A term the contract doesn't offer is not a choice.
    expect(
      homeAppSensorChoice({ sensors: ['battery_level'], audience: 'self', days: 14 } as never),
    ).toMatchObject({ ok: false, missing: ['days'] });
  });

  it('sends the choice as the contract takes it, with nothing else', () => {
    const made = homeAppSensorChoice({
      sensors: ['battery_charging', 'battery_level'],
      audience: 'household',
      days: 7,
    });
    if (!made.ok) throw new Error('whole choice');
    expect(homeAppSensorBindInput(made.choice, 'rq_sensors_mara_1')).toEqual(APP_SENSOR_EXAMPLES.bind.input);
    expect(homeAppSensorChoiceKey(made.choice)).toBe(
      homeAppSensorChoiceKey({
        sensors: ['battery_level', 'battery_charging'],
        audience: 'household',
        days: 7,
      }),
    );
    expect(homeAppSensorRevokeInput(APP_SENSOR_REFS.maraBinding, 'rq_sensors_mara_2')).toEqual(
      APP_SENSOR_EXAMPLES.revoke.input,
    );
    expect(() => AppSensorsInput.parse(homeAppSensorBindInput(made.choice, 'rq_x'))).toThrow();
    expect(homeAppSensorTermOptions(o).map((t) => t.days)).toEqual([1, 7, 30, 90]);
  });
});

describe('sharings and readings', () => {
  it('shows this phone’s sharing with its current readings and when it ends', () => {
    const mine = homeAppSensorMineView(plain<Mine>(APP_SENSOR_EXAMPLES.mine.output), NOW, o);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ thisOne: true, active: true, noReading: null });
    expect(mine[0]?.readings.map((r) => r.fresh)).toEqual([true, true]);
    expect(mine[0]?.readings[0]?.value).toContain('64');
    expect(homeAppSensorThisBinding(plain<Mine>(APP_SENSOR_EXAMPLES.mine.output), NOW)?.binding).toBe(
      APP_SENSOR_REFS.maraBinding,
    );
  });

  it('shows a sharing past its end as ended, with no readings, before the Home box says so', () => {
    const late = Date.parse(APP_SENSOR_MARA.expires) + 1000;
    const withReading = {
      ...mara,
      readings: [{ sensor: 'battery_level', percent: 64, at: APP_SENSOR_MARA.expires, fresh: true }],
    } as AppSensorBinding;
    expect(homeAppSensorActive(withReading, late)).toBe(false);
    const v = homeAppSensorBindingView(withReading, late, o);
    expect(v).toMatchObject({ active: false, readings: [], noReading: null });
    expect(v.until).not.toBe(homeAppSensorsWords('en').mine.stoppedEarly);
    expect(homeAppSensorThisBinding({ status: 'mine', bindings: [withReading] }, late)).toBeNull();
    // Stopped before its end (the Home box says it ended early): it says it stopped.
    const stopped = homeAppSensorBindingView({ ...mara, state: 'ended' }, NOW, o);
    expect(stopped).toMatchObject({ active: false, until: homeAppSensorsWords('en').mine.stoppedEarly });
    // Not begun yet by this clock: it doesn't hold.
    expect(homeAppSensorActive(mara, Date.parse(APP_SENSOR_MARA.since) - 1)).toBe(false);
  });

  it('never shows a reading as current once it is too old now, whatever the answer said', () => {
    const later = Date.parse('2026-12-17T10:01:00+01:00');
    const mine = homeAppSensorMineView(plain<Mine>(APP_SENSOR_EXAMPLES.mine.output), later, o);
    expect(mine[0]?.readings.every((r) => !r.fresh)).toBe(true);
    const teo = homeAppSensorMineView(plain<Mine>(APP_SENSOR_EXAMPLES.mineTeo.output), NOW, o);
    expect(teo.map((b) => [b.thisOne, b.active])).toEqual([
      [true, true],
      [false, false],
    ]);
    expect(teo[0]?.readings[0]?.fresh).toBe(false);
    expect(teo[1]?.readings).toEqual([]);
  });

  it('shows the household what people share with everyone, with only their own readings', () => {
    const h = homeAppSensorHouseholdView(plain<Household>(APP_SENSOR_EXAMPLES.household.output), NOW, o);
    expect(h.phones).toHaveLength(2);
    expect(h.phones[0]?.title).toContain('Mara');
    expect(h.phones[1]?.readings[0]?.fresh).toBe(false);
    expect(h).toMatchObject({ more: null, none: null });
    expect(homeAppSensorHouseholdView({ status: 'household', phones: [], more: 0 }, NOW, o).none).toBe(
      homeAppSensorsWords('en').household.none,
    );
  });
});

describe('what the phone reports', () => {
  const at = new Date(NOW);

  it('reports only values the phone measured: whole percents 0 to 100 and a known charging state', () => {
    expect(homeAppSensorMeasured({ percent: 64, charging: true }, at)).toHaveLength(2);
    expect(homeAppSensorMeasured({ percent: null, charging: true }, at).map((r) => r.sensor)).toEqual([
      'battery_charging',
    ]);
    for (const bad of [-1, 101, 64.5, Number.NaN]) {
      expect(homeAppSensorMeasured({ percent: bad, charging: null }, at)).toEqual([]);
    }
    expect(homeAppSensorMeasured(null, at)).toEqual([]);
  });

  it('sends only what this phone’s own sharing grants, while it holds', () => {
    expect(homeAppSensorReport(mara, { percent: 64, charging: true }, NOW)).toMatchObject({
      action: 'report',
      binding: APP_SENSOR_REFS.maraBinding,
      readings: [
        { sensor: 'battery_level', percent: 64 },
        { sensor: 'battery_charging', charging: true },
      ],
    });
    const levelOnly = { ...mara, sensors: ['battery_level'] } as AppSensorBinding;
    expect(homeAppSensorReport(levelOnly, { percent: 64, charging: true }, NOW)?.readings).toHaveLength(1);
    // Another phone's sharing, an ended one, or nothing measured: nothing to send.
    expect(homeAppSensorReport({ ...mara, thisOne: false }, { percent: 64, charging: true }, NOW)).toBeNull();
    expect(
      homeAppSensorReport(mara, { percent: 64, charging: true }, Date.parse(APP_SENSOR_MARA.expires) + 1),
    ).toBeNull();
    expect(homeAppSensorReport({ ...mara, state: 'ended' }, { percent: 64, charging: true }, NOW)).toBeNull();
    expect(homeAppSensorReport(mara, { percent: null, charging: null }, NOW)).toBeNull();
    expect(homeAppSensorReport(null, { percent: 64, charging: true }, NOW)).toBeNull();
  });

  it('says what was kept, and why a reading wasn’t, without repeating what was already there', () => {
    const kept = homeAppSensorReportText(plain(APP_SENSOR_EXAMPLES.report.output), o);
    expect(kept).toBe(homeAppSensorsWords('en').kept);
    const again = homeAppSensorReportText(plain(APP_SENSOR_EXAMPLES.reportAgain.output), o);
    expect(again).toBe(homeAppSensorsWords('en').keptNothing);
    const future = homeAppSensorReportText(
      {
        status: 'reported',
        binding: APP_SENSOR_REFS.maraBinding,
        kept: [],
        ignored: [{ sensor: 'battery_level', why: 'future' }],
      },
      o,
    );
    expect(future.length).toBeGreaterThan(again.length);
    for (const why of ['not_phone', 'unknown_ref', 'ended', 'not_granted', 'request_reused'] as const) {
      expect(homeAppSensorRefusalText(why, o)).not.toBe(homeAppSensorRefusalText(why, { locale: 'nl' }));
    }
  });
});
