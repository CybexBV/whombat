import { describe, expect, it } from 'vitest';
import { homeJsonBytes } from '../src/sizes.js';
import { alarmPartAt } from '../src/v2/alarm-for-minor.js';
import {
  ALARM_CALL_EXAMPLES,
  ALARM_CONFIRM,
  ALARM_DIGESTS,
  ALARM_PEOPLE,
  HERON_NEXT_SETUP,
  HERON_SETUP,
} from '../src/v2/examples.js';
import {
  ALARM_GRANTS_MAX,
  ALARM_SAVE_REFUSALS,
  ALARM_SETUP_CONFIRM_SECONDS,
  ALARM_SETUP_ISSUES,
  ALARM_SETUP_MAX_BYTES,
  AlarmGrantChange,
  AlarmOperationInput,
  AlarmSetup,
  AlarmSetupOutput,
  AlarmSetupPath,
  AlarmSetupPreview,
  AlarmSetupSaveOutput,
  alarmGrantChanges,
  alarmOperationRefusal,
  alarmOwnedOutputs,
  alarmSaveRefusal,
  alarmSetupProblems,
  alarmSetupRouteAllowed,
  HOME_API,
  readCall,
} from '../src/v2/index.js';

type Setup = typeof HERON_SETUP;
const copy = (): { -readonly [K in keyof Setup]: unknown[] } & Record<string, unknown> =>
  structuredClone(HERON_SETUP) as never;
/** The paths a setup is refused at, as `invalid_input` names them. */
function refusedAt(setup: unknown): string[] {
  const read = AlarmSetup.safeParse(setup);
  return read.success ? [] : read.error.issues.map((i) => i.path.join('.'));
}
const at = (list: unknown[], i: number) => list[i] as Record<string, unknown>;
const preview = ALARM_CALL_EXAMPLES['alarm.setup.preview'].output;
const SETUP = AlarmSetup.parse(HERON_SETUP);
const NEXT = AlarmSetup.parse(HERON_NEXT_SETUP);

/** A setup at every bound the schema has: each count, id, name and value as long as it may be. */
function largestSetup() {
  const id = (kind: string, i: number) => `${kind}${String(i).padStart(2, '0')}`.padEnd(32, 'x');
  const device = (kind: string, i: number) => `${kind}${String(i).padStart(2, '0')}`.padEnd(64, '0');
  const value = (dev: string, end: string) => `${dev}.${end.padEnd(40, '0')}`;
  const name = '窗'.repeat(48);
  const modes = ['armed_away', 'armed_home', 'armed_night', 'armed_vacation'];
  const partitions = ['p00', 'p01', 'p02', 'p03'].map((p) => ({
    id: p.padEnd(32, 'x'),
    name,
    modes,
    delays: Object.fromEntries(modes.map((m) => [m, { exitS: 300, entryS: 300, sirenS: 900 }])),
    afterTrigger: 'rearm',
    maxBypass: 1,
    swingerLimit: 10,
    notify: { roles: ['owner', 'admin', 'member'], minRole: 'member' },
    automationMayArm: [],
    screenMayArm: false,
    remoteDisarm: true,
  }));
  const partitionOf = (i: number) => `p0${i % 4}`.padEnd(32, 'x');
  const zones = [...Array(64)].map((_, i) => {
    const dev = device('z', i);
    return {
      id: id('z', i),
      name,
      partition: partitionOf(i),
      type: 'entry_exit',
      modes,
      input: { deviceId: dev, valueId: value(dev, 'open'), sense: 'open' },
      tamper: { deviceId: dev, valueId: value(dev, 'tamper') },
      bypassable: true,
      supervisionS: 86_400,
    };
  });
  const sirens = [...Array(8)].map((_, i) => {
    const dev = device('s', i);
    return {
      id: id('s', i),
      name,
      output: { deviceId: dev, valueId: value(dev, 'on') },
      partitions: partitions.map((p) => p.id),
    };
  });
  const access = [...Array(16)].map((_, i) => {
    const dev = device('a', i);
    return {
      id: id('a', i),
      name,
      kind: 'gate',
      output: { deviceId: dev, valueId: value(dev, 'position') },
      release: { kind: 'position', percent: 100 },
      secure: { kind: 'position', percent: 0 },
      feedback: {
        deviceId: dev,
        valueId: value(dev, 'state'),
        sense: 'state',
        securedWhen: 'c'.repeat(40),
        maxAgeS: 3_600,
      },
      obstruction: { deviceId: dev, valueId: value(dev, 'beam'), sense: 'on' },
      partition: partitionOf(i),
      armRequiresSecured: true,
      remoteRelease: true,
      automationMaySecure: false,
    };
  });
  const grants = [...Array(32)].map((_, i) => ({
    person: `hp_${'abcdefghijklmnopqrstuvwxyz234567'[i]}${'q'.repeat(15)}`,
    arm: partitions.map((p) => p.id),
    disarm: partitions.map((p) => p.id),
    access: access.map((a) => a.id),
  }));
  return { partitions, zones, sirens, access, grants };
}

describe('the alarm setup: one shape with the Home box’s alarm', () => {
  it('reads the example home as it is', () => {
    expect(AlarmSetup.parse(HERON_SETUP)).toEqual(HERON_SETUP);
    expect(AlarmSetup.parse(HERON_NEXT_SETUP)).toEqual(HERON_NEXT_SETUP);
    expect(alarmSetupProblems(SETUP)).toEqual([]);
    expect(alarmOwnedOutputs(SETUP)).toEqual([
      { kind: 'siren', id: 'hall_siren', valueId: 'hall-siren.on' },
      { kind: 'access', id: 'front_lock', valueId: 'front-lock.bolt' },
      { kind: 'access', id: 'drive_gate', valueId: 'drive-gate.position' },
    ]);
  });

  it('bounds every delay, siren time, supervision, feedback age and count', () => {
    const delays = (d: object) => {
      const s = copy();
      Object.assign(at(s.partitions, 0).delays as object, { armed_home: d });
      return refusedAt(s);
    };
    expect(delays({ exitS: 300, entryS: 0, sirenS: 900 })).toEqual([]);
    expect(delays({ exitS: 0, entryS: 0, sirenS: 0 })).toEqual([]);
    expect(delays({ exitS: 301, entryS: 0, sirenS: 0 })).toEqual(['partitions.0.delays.armed_home.exitS']);
    expect(delays({ exitS: 0, entryS: -1, sirenS: 0 })).toEqual(['partitions.0.delays.armed_home.entryS']);
    expect(delays({ exitS: 0, entryS: 0, sirenS: 29 })).toEqual(['partitions.0.delays.armed_home.sirenS']);
    expect(delays({ exitS: 0, entryS: 0, sirenS: 901 })).toEqual(['partitions.0.delays.armed_home.sirenS']);
    expect(delays({ exitS: 1.5, entryS: 0, sirenS: 0 })).toEqual(['partitions.0.delays.armed_home.exitS']);
    const zone = (over: object) => {
      const s = copy();
      Object.assign(at(s.zones, 0), over);
      return refusedAt(s);
    };
    expect(zone({ supervisionS: 59 })).toEqual(['zones.0.supervisionS']);
    expect(zone({ supervisionS: 86_401 })).toEqual(['zones.0.supervisionS']);
    const s = copy();
    Object.assign(at(s.access, 0).feedback as object, { maxAgeS: 3_601 });
    expect(refusedAt(s)).toEqual(['access.0.feedback.maxAgeS']);
    const many = copy();
    many.partitions = [...Array(5)].map((_, i) => ({
      ...(HERON_SETUP.partitions[1] as object),
      id: `p${i}`,
    }));
    expect(refusedAt(many)).toContain('partitions');
  });

  it('keeps each part’s own rules', () => {
    const zone = (i: number, over: object) => {
      const s = copy();
      Object.assign(at(s.zones, i), over);
      return refusedAt(s);
    };
    expect(zone(3, { bypassable: true })).toEqual(['zones.3']);
    expect(zone(3, { modes: ['armed_away'] })).toEqual(['zones.3']);
    expect(zone(2, { modes: [] })).toEqual(['zones.2']);
    expect(zone(0, { tamper: { deviceId: 'hall-motion', valueId: 'hall-motion.tamper' } })).toEqual([
      'zones.0',
    ]);
    expect(
      zone(0, { input: { deviceId: 'front-door-contact', valueId: 'hall-motion.motion', sense: 'on' } }),
    ).toEqual(['zones.0.input']);
    expect(zone(0, { name: 'Front\u0007door' })).toEqual(['zones.0.name']);
    expect(zone(0, { name: 'x'.repeat(49) })).toEqual(['zones.0.name']);
    expect(zone(0, { name: '   ' })).toEqual(['zones.0.name']);
    expect(zone(0, { id: 'Front_door' })).toEqual(['zones.0.id']);
    const access = (i: number, over: object) => {
      const s = copy();
      Object.assign(at(s.access, i), over);
      return refusedAt(s);
    };
    expect(access(0, { secure: { kind: 'switch', on: false } })).toEqual(['access.0']);
    expect(access(1, { obstruction: null })).toEqual(['access.1']);
    expect(access(1, { armRequiresSecured: true })).toEqual(['access.1']);
    expect(access(1, { release: { kind: 'position', percent: 101 } })).toEqual(['access.1.release.percent']);
    expect(access(1, { release: { kind: 'brightness', percent: 50 } })).toEqual(['access.1.release.kind']);
    expect(access(1, { release: { kind: 'move', direction: 'up', speed: 3 } })).toEqual(['access.1.release']);
    const feedback = (over: object) =>
      access(0, { feedback: { ...HERON_SETUP.access[0].feedback, ...over } });
    expect(feedback({ securedWhen: true })).toEqual(['access.0.feedback']);
    expect(feedback({ sense: 'open', securedWhen: 'locked' })).toEqual(['access.0.feedback']);
    expect(feedback({ securedWhen: 'Locked!' })).toEqual(['access.0.feedback.securedWhen']);
    const part = (over: object) => {
      const s = copy();
      Object.assign(at(s.partitions, 0), over);
      return refusedAt(s);
    };
    expect(part({ delays: { armed_away: HERON_SETUP.partitions[0].delays.armed_away } })).toEqual([
      'partitions.0',
    ]);
    const twice = copy();
    Object.assign(at(twice.partitions, 1), { modes: ['armed_away', 'armed_away'] });
    expect(refusedAt(twice)).toEqual(['partitions.1.modes']);
    expect(part({ notify: { roles: [], minRole: 'member' } })).toEqual(['partitions.0.notify.roles']);
    expect(part({ swingerLimit: 0 })).toEqual(['partitions.0.swingerLimit']);
  });

  it('holds the rules across parts and names where each breaks', () => {
    const check = (change: (s: ReturnType<typeof copy>) => void) => {
      const s = copy();
      change(s);
      return refusedAt(s);
    };
    expect(check((s) => Object.assign(at(s.zones, 0), { partition: 'garage' }))).toEqual([
      'zones.0.partition',
    ]);
    expect(check((s) => Object.assign(at(s.zones, 4), { modes: ['armed_home'] }))).toEqual([
      'zones.4.modes.0',
    ]);
    expect(check((s) => Object.assign(at(s.sirens, 0), { partitions: ['house', 'garage'] }))).toEqual([
      'sirens.0.partitions.1',
    ]);
    expect(check((s) => Object.assign(at(s.access, 0), { partition: 'garage' }))).toEqual([
      'access.0.partition',
    ]);
    expect(check((s) => Object.assign(at(s.grants, 2), { access: ['back_lock'] }))).toEqual([
      'grants.2.access.0',
    ]);
    expect(check((s) => Object.assign(at(s.grants, 2), { disarm: ['garage'] }))).toEqual([
      'grants.2.disarm.0',
    ]);
    expect(check((s) => Object.assign(at(s.grants, 2), { person: ALARM_PEOPLE.lieke }))).toEqual([
      'grants.2.person',
    ]);
    // An id names one part in the whole setup.
    expect(check((s) => Object.assign(at(s.sirens, 0), { id: 'front_door' }))).toEqual(['sirens.0.id']);
    expect(check((s) => Object.assign(at(s.zones, 1), { id: 'front_door' }))).toEqual(['zones.1.id']);
    // One physical value has one role: two inputs, an input and an output, two outputs.
    expect(
      check((s) =>
        Object.assign(at(s.zones, 1), {
          input: { deviceId: 'front-door-contact', valueId: 'front-door-contact.tamper', sense: 'on' },
        }),
      ),
    ).toEqual(['zones.1.input']);
    expect(
      check((s) =>
        Object.assign(at(s.sirens, 0), { output: { deviceId: 'shed-door', valueId: 'shed-door.open' } }),
      ),
    ).toEqual(['sirens.0.output']);
    expect(
      check((s) =>
        Object.assign(at(s.access, 1), { output: { deviceId: 'hall-siren', valueId: 'hall-siren.on' } }),
      ),
    ).toEqual(['access.1.output']);
    expect(
      check((s) =>
        Object.assign(at(s.access, 1), {
          feedback: {
            deviceId: 'front-lock',
            valueId: 'front-lock.bolt',
            sense: 'on',
            securedWhen: true,
            maxAgeS: 5,
          },
        }),
      ),
    ).toEqual(['access.1.feedback']);
    // A lock may report on the value it is told by.
    expect(
      check((s) =>
        Object.assign(at(s.access, 0), {
          feedback: {
            deviceId: 'front-lock',
            valueId: 'front-lock.bolt',
            sense: 'on',
            securedWhen: true,
            maxAgeS: 5,
          },
        }),
      ),
    ).toEqual([]);
    // Each partition has a zone, and no more bypasses than bypassable zones.
    expect(check((s) => Object.assign(at(s.partitions, 0), { maxBypass: 2 }))).toEqual([
      'partitions.0.maxBypass',
    ]);
    expect(check((s) => (s.zones = s.zones.slice(0, 4)))).toEqual(['partitions.1']);
  });

  it('holds no permission nobody can see: no screen, no alert and no rule beyond the modes it has', () => {
    const part = (over: object) => {
      const s = copy();
      Object.assign(at(s.partitions, 0), over);
      return refusedAt(s);
    };
    expect(part({ screenMayArm: true })).toEqual(['partitions.0.screenMayArm']);
    // From 2.59 the owner may open a mode the partition has to routines; an older app still can't say it.
    expect(part({ automationMayArm: ['armed_away'] })).toEqual([]);
    const opened = copy();
    Object.assign(at(opened.partitions, 0), { automationMayArm: ['armed_away'] });
    expect(alarmPartAt('alarm.setup.preview', { setup: opened })).toBe('setup');
    expect(alarmPartAt('alarm.setup.preview', { setup: copy() })).toBeNull();
    const s = copy();
    Object.assign(at(s.access, 0), { automationMaySecure: true });
    expect(refusedAt(s)).toEqual(['access.0.automationMaySecure']);
    for (const key of ['code', 'codeTemplate', 'alerts', 'roles'] as const) {
      const g = copy();
      Object.assign(at(g.grants, 0), { [key]: 'x' });
      expect(refusedAt(g), key).toEqual(['grants.0']);
    }
    const r = copy();
    Object.assign(at(r.grants, 0), { role: 'owner' });
    expect(refusedAt(r)).toEqual(['grants.0']);
  });

  it('is never bigger than its answers can carry: refused whole, never cut', () => {
    const largest = largestSetup();
    // Only its size breaks it.
    expect(AlarmSetup.safeParse(largest).error?.issues.map((i) => i.path)).toEqual([[]]);
    expect(homeJsonBytes(largest)).toBeGreaterThan(ALARM_SETUP_MAX_BYTES);
    const draft = (setup: unknown) => ({ from: 'draft', revision: 4, setup });
    expect(readCall('home_box', 'alarm.setup.preview', draft(largest), 34, 34)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['setup'] },
    });
    // The biggest setup that fits still comes back whole from `alarm.setup`, with every field at its longest.
    const fits = largestSetup();
    // Every count at its bound doesn't fit, so fewer people and zones.
    while (homeJsonBytes(fits) > ALARM_SETUP_MAX_BYTES && fits.grants.length > 1) fits.grants.pop();
    while (homeJsonBytes(fits) > ALARM_SETUP_MAX_BYTES && fits.zones.length > 4) fits.zones.pop();
    expect(homeJsonBytes(fits)).toBeGreaterThan(ALARM_SETUP_MAX_BYTES - 1_000);
    expect(readCall('home_box', 'alarm.setup.preview', draft(fits), 34, 34).ok).toBe(true);
    const answer = {
      status: 'setup',
      revision: 1_000_000_000,
      setup: fits,
      digest: ALARM_DIGESTS.saved,
      operation: 'shadow',
      savedAt: '2026-12-17T21:40:00.123456789+13:45',
      undo: { to: 'previous', revision: 999_999_999, digest: ALARM_DIGESTS.previous },
    };
    expect(AlarmSetupOutput.safeParse(answer).success).toBe(true);
  });
});

describe('alarm.setup.preview and save', () => {
  it('is the owner’s, at home or on the box’s own Link only', () => {
    expect(alarmSetupRouteAllowed('home_network')).toBe(true);
    expect(alarmSetupRouteAllowed('own_link')).toBe(true);
    expect(alarmSetupRouteAllowed('whombat')).toBe(false);
  });

  it('gives a token only when nothing stands in the way, for five minutes', () => {
    expect(ALARM_SETUP_CONFIRM_SECONDS).toBe(300);
    expect(AlarmSetupPreview.parse(preview)).toEqual(preview);
    const without = { ...preview, confirm: null, expires: null };
    expect(AlarmSetupPreview.safeParse({ ...preview, armed: ['shed'] }).success).toBe(false);
    expect(AlarmSetupPreview.safeParse({ ...without, armed: ['shed'] }).success).toBe(true);
    const notReady = {
      ...without,
      ready: false,
      digest: null,
      issues: [{ path: 'partitions[0]', code: 'no_disarm' }],
    };
    expect(AlarmSetupPreview.safeParse(notReady).success).toBe(true);
    expect(
      AlarmSetupPreview.safeParse({ ...notReady, confirm: ALARM_CONFIRM, expires: preview.expires }).success,
    ).toBe(false);
    expect(AlarmSetupPreview.safeParse({ ...notReady, ready: true }).success).toBe(false);
    expect(AlarmSetupPreview.safeParse({ ...preview, digest: null }).success).toBe(false);
    expect(AlarmSetupPreview.safeParse({ ...preview, confirm: null }).success).toBe(false);
  });

  it('previews an undo that removes the alarm as running nothing', () => {
    const remove = {
      ...preview,
      change: 'remove',
      digest: null,
      notes: [],
      owns: [],
      frees: ['hall-siren.on', 'front-lock.bolt', 'drive-gate.position'],
      grants: alarmGrantChanges(SETUP, null),
    };
    expect(AlarmSetupPreview.parse(remove)).toEqual(remove);
    expect(AlarmSetupPreview.safeParse({ ...remove, owns: preview.owns }).success).toBe(false);
    expect(AlarmSetupPreview.safeParse({ ...remove, digest: ALARM_DIGESTS.next }).success).toBe(false);
    expect(readCall('home_box', 'alarm.setup.preview', { from: 'undo', revision: 4 }, 34, 34).ok).toBe(true);
    expect(
      readCall('home_box', 'alarm.setup.preview', { from: 'undo', revision: 4, setup: HERON_SETUP }, 34, 34)
        .ok,
    ).toBe(false);
  });

  it('names problems by place and fixed code, never by text', () => {
    for (const path of [
      '',
      'revision',
      'partitions[0]',
      'zones[63].input.valueId',
      'partitions[3].delays.armed_vacation.sirenS',
      'access[15].feedback.securedWhen',
      'grants[31].person',
    ])
      expect(AlarmSetupPath.safeParse(path).success, path).toBe(true);
    for (const path of ['No such device on this box', 'zones[3]; drop', 'zones[100].input', 'people[0]'])
      expect(AlarmSetupPath.safeParse(path).success, path).toBe(false);
    expect(ALARM_SETUP_ISSUES).toContain('other_writer');
    expect(ALARM_SETUP_ISSUES).toContain('no_disarm');
    expect(
      AlarmSetupPreview.safeParse({
        ...preview,
        ready: false,
        digest: null,
        confirm: null,
        expires: null,
        issues: [{ path: 'sirens[0].output', code: 'other_writer', detail: '2 rules write it' }],
      }).success,
    ).toBe(false);
  });

  it('shows each person’s grants gained and lost, once each', () => {
    expect(alarmGrantChanges(SETUP, NEXT)).toEqual(preview.grants);
    expect(alarmGrantChanges(SETUP, SETUP)).toEqual([]);
    expect(alarmGrantChanges(null, SETUP).map((c) => c.person)).toEqual(
      [ALARM_PEOPLE.femke, ALARM_PEOPLE.joris, ALARM_PEOPLE.lieke].sort(),
    );
    const removed = alarmGrantChanges(SETUP, null).find((c) => c.person === ALARM_PEOPLE.joris);
    expect(removed).toEqual({
      person: ALARM_PEOPLE.joris,
      gains: { arm: [], disarm: [], access: [] },
      loses: { arm: ['house'], disarm: ['house'], access: ['front_lock'] },
    });
    for (const c of alarmGrantChanges(SETUP, null)) expect(AlarmGrantChange.parse(c)).toEqual(c);
    const none = { arm: [], disarm: [], access: [] };
    expect(AlarmGrantChange.safeParse({ person: ALARM_PEOPLE.femke, gains: none, loses: none }).success).toBe(
      false,
    );
    const both = { arm: [], disarm: ['house'], access: [] };
    expect(AlarmGrantChange.safeParse({ person: ALARM_PEOPLE.femke, gains: both, loses: both }).success).toBe(
      false,
    );
    expect(
      AlarmSetupPreview.safeParse({ ...preview, grants: [preview.grants[0], preview.grants[0]] }).success,
    ).toBe(false);
    expect(ALARM_GRANTS_MAX).toBe(32);
  });

  it('saves only off, and a removal leaves no revision or digest', () => {
    const saved = ALARM_CALL_EXAMPLES['alarm.setup.save'].output;
    expect(AlarmSetupSaveOutput.parse(saved)).toEqual(saved);
    expect(AlarmSetupSaveOutput.safeParse({ ...saved, operation: 'shadow' }).success).toBe(false);
    expect(
      AlarmSetupSaveOutput.safeParse({
        status: 'saved',
        change: 'remove',
        revision: 0,
        digest: null,
        operation: 'off',
      }).success,
    ).toBe(true);
    expect(
      AlarmSetupSaveOutput.safeParse({
        status: 'saved',
        change: 'remove',
        revision: 5,
        digest: null,
        operation: 'off',
      }).success,
    ).toBe(false);
    expect(AlarmSetupSaveOutput.safeParse({ ...saved, digest: null }).success).toBe(false);
    for (const why of ALARM_SAVE_REFUSALS)
      expect(AlarmSetupSaveOutput.safeParse({ status: 'refused', why, revision: 4 }).success).toBe(true);
    expect(
      readCall('home_box', 'alarm.setup.save', { revision: 4, confirm: 'abc' }, 34, HOME_API.minor).ok,
    ).toBe(false);
  });

  it('reads the alarm’s save and switch refusals as the contract’s, nothing changed otherwise', () => {
    expect(alarmSaveRefusal('not_ready')).toBe('changed');
    expect(alarmSaveRefusal('disarm_first')).toBe('disarm_first');
    expect(alarmSaveRefusal('fenced')).toBe('fenced');
    expect(alarmSaveRefusal('owner_only')).toBe('stale');
    expect(alarmSaveRefusal('hasOwnProperty')).toBe('stale');
    expect(alarmOperationRefusal('off')).toBe('no_setup');
    expect(alarmOperationRefusal('disarm_first')).toBe('disarm_first');
    expect(alarmOperationRefusal('not_ready')).toBe('stale');
  });
});

describe('alarm.setup and alarm.operation', () => {
  it('answers a setup with its revision, digest and time, and nothing running without one', () => {
    const read = ALARM_CALL_EXAMPLES['alarm.setup'].output;
    expect(AlarmSetupOutput.parse(read)).toEqual(read);
    const none = {
      status: 'setup',
      revision: 0,
      setup: null,
      digest: null,
      operation: 'off',
      savedAt: null,
      undo: null,
    };
    expect(AlarmSetupOutput.safeParse(none).success).toBe(true);
    expect(
      AlarmSetupOutput.safeParse({
        ...none,
        undo: { to: 'previous', revision: 3, digest: ALARM_DIGESTS.previous },
      }).success,
    ).toBe(true);
    expect(AlarmSetupOutput.safeParse({ ...none, operation: 'shadow' }).success).toBe(false);
    expect(AlarmSetupOutput.safeParse({ ...read, digest: null }).success).toBe(false);
    expect(AlarmSetupOutput.safeParse({ ...read, revision: 0 }).success).toBe(false);
    expect(
      AlarmSetupOutput.safeParse({
        ...read,
        undo: { to: 'previous', revision: 0, digest: ALARM_DIGESTS.previous },
      }).success,
    ).toBe(false);
  });

  it('switches only between off and shadow, at the revision and digest seen', () => {
    const input = ALARM_CALL_EXAMPLES['alarm.operation'].input;
    expect(AlarmOperationInput.parse(input)).toEqual(input);
    expect(AlarmOperationInput.safeParse({ ...input, operation: 'live' }).success).toBe(false);
    expect(AlarmOperationInput.safeParse({ ...input, revision: 0 }).success).toBe(false);
    const { digest: _digest, ...noDigest } = input;
    expect(AlarmOperationInput.safeParse(noDigest).success).toBe(false);
  });
});
