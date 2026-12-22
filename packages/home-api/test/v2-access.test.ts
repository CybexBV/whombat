import { describe, expect, test } from 'vitest';
import {
  ACCESS_EXAMPLES,
  ACCESS_REFUSED,
  ACCESS_SENT,
  ACCESS_UNCERTAIN,
  DRIVEWAY_GATE,
} from '../src/v2/access-examples.js';
import { readCall } from '../src/v2/envelope.js';
import {
  ACCESS_CALL_SPECS,
  AccessActOutput,
  AccessPoint,
  AccessSetup,
  accessActionOf,
  accessConfirmed,
  accessControlOf,
  accessOffers,
  accessSetupProblems,
  answerForMinor,
  dashboardSaveRefusalForMinor,
  HOME_API,
  liveForMinor,
  ruleBodyMinMinor,
} from '../src/v2/index.js';

describe('2.55 gates, garage doors and locks', () => {
  for (const [name, e] of Object.entries(ACCESS_EXAMPLES))
    test(name, () => {
      const spec = ACCESS_CALL_SPECS[name as keyof typeof ACCESS_CALL_SPECS];
      expect(spec.input.parse(e.input)).toEqual(e.input);
      expect(spec.output.parse(e.output)).toEqual(e.output);
      expect(spec.screens || spec.agents).toBe(false);
      expect(spec.since).toBe(55);
    });
  test('answers', () => {
    for (const o of [ACCESS_SENT, ACCESS_REFUSED, ACCESS_UNCERTAIN])
      expect(AccessActOutput.parse(o)).toEqual(o);
    const asked = ACCESS_EXAMPLES['access.act'].input;
    const answer = AccessActOutput.parse(ACCESS_EXAMPLES['access.act'].output);
    if (answer.status !== 'confirm') throw new Error('confirm');
    expect(accessConfirmed(answer, asked)).toEqual({
      ...asked,
      request: 'home-9d2e7710',
      review: answer.review,
    });
    expect(accessConfirmed(answer, { ...asked, device: 'front-door' })).toBeNull();
  });
  test('no state without something that tells it', () => {
    expect(AccessPoint.safeParse({ ...DRIVEWAY_GATE, basis: 'none' }).success).toBe(false);
    expect(AccessPoint.safeParse({ ...DRIVEWAY_GATE, state: 'locked' }).success).toBe(false);
  });
  test('an old answer offers no opening', () => {
    expect(accessOffers(AccessPoint.parse(DRIVEWAY_GATE), 31_000)).toEqual([]);
    expect(accessOffers(AccessPoint.parse(DRIVEWAY_GATE), 2_000)).toHaveLength(1);
  });
  test('closing by itself needs both ends on one button', () => {
    const s = ACCESS_EXAMPLES['access.setup.save'].input.setup;
    expect(AccessSetup.safeParse(s).success).toBe(true);
    expect(accessSetupProblems({ ...s, opened: null } as never)).toEqual([
      { at: 'autoCloseSeconds', code: 'needs_opened' },
    ]);
    expect(accessSetupProblems({ ...s, beam: null } as never)).toEqual([
      { at: 'autoCloseSeconds', code: 'needs_beam' },
    ]);
  });
  test('a screen asks with control, and never presses blindly', () => {
    expect(accessControlOf('open')).toEqual({ control: 'open', value: true });
    expect(accessActionOf('locked', false)).toBe('unlock');
    expect(accessControlOf('press')).toBeNull();
    expect(accessActionOf('open', 'yes')).toBeNull();
  });
  test('below 2.55', () => {
    const row = {
      id: 'driveway-gate',
      name: 'Driveway gate',
      room: 'garden',
      roomName: 'Garden',
      kind: 'gate',
      maker: 'shelly',
      where: 'Shelly 1',
      main: {
        id: 'driveway-gate.state',
        name: 'State',
        reading: { kind: 'state', state: 'closed' },
        since: null,
        compare: 'not_compared',
        writable: false,
      },
      more: [
        {
          id: 'driveway-gate.open',
          name: 'Open',
          reading: { kind: 'open', open: false },
          since: null,
          compare: 'not_compared',
          writable: false,
        },
      ],
      compare: 'not_compared',
    } as const;
    const list = { total: 1, makers: [], rows: [row], next: null };
    const old = answerForMinor('devices', list as never, 54) as {
      rows: { kind: string; main: { id: string } }[];
    };
    expect(old.rows[0]?.kind).toBe('contact');
    expect(old.rows[0]?.main.id).toBe('driveway-gate.open');
    expect(answerForMinor('devices', list as never, 55)).toEqual(list);
    expect(liveForMinor({ kind: 'changed', what: ['access'] } as never, 54)).toEqual({
      kind: 'changed',
      what: ['devices'],
    });
    expect(liveForMinor({ kind: 'changed', what: ['access'] } as never, 55)).toEqual({
      kind: 'changed',
      what: ['access'],
    });
    const body = {
      kind: 'steps',
      when: [{ on: 'time', at: '23:00' }],
      onlyIf: [],
      do: [{ do: 'access', device: 'driveway-gate', action: 'close' }],
      until: null,
    } as const;
    expect(ruleBodyMinMinor(body as never)).toBe(55);
    const pages = [{ sections: [{ kind: 'access' }] }] as never;
    expect(dashboardSaveRefusalForMinor(pages, 54, HOME_API)?.code).toBe('unsupported_version');
    expect(dashboardSaveRefusalForMinor(pages, 55, HOME_API)).toBeNull();
    expect(
      (readCall('home_box', 'access.act', ACCESS_EXAMPLES['access.act'].input, 54, 55) as { ok: boolean }).ok,
    ).toBe(false);
    expect(
      (readCall('home_box', 'devices.update', { device: 'x', kind: 'gate' }, 54, 55) as { ok: boolean }).ok,
    ).toBe(false);
  });
});
