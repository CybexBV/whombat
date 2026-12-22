import { describe, expect, it } from 'vitest';
import {
  ALARM_CALL_EXAMPLES,
  ALARM_PEOPLE,
  HERON_BASE,
  HERON_FEMKE_STATUS,
  HERON_LIEKE_STATUS,
  HERON_SETUP,
} from '../src/v2/examples.js';
import {
  ALARM_CALL_NAMES,
  ALARM_CALL_ROUTES,
  ALARM_REFUSALS,
  ALARM_SUPPORT_CALLS,
  AlarmAccessOutput,
  AlarmSetup,
  type AlarmStatus,
  type AlarmStatusBase,
  AlarmStatusOutput,
  alarmArmBlockers,
  alarmCallForSupport,
  alarmControls,
  alarmNeeds,
  alarmRefusal,
  alarmRefusalItems,
  alarmRouteAllowed,
  alarmStatusFor,
  alarmView,
  askerRefusal,
  HOME_ALARM_MINOR,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  type HomeAsker,
  LINK_JOBS,
  readCall,
} from '../src/v2/index.js';

const GRANTS = AlarmSetup.parse(HERON_SETUP).grants;
/** One row of a list the test knows holds it. */
function one<T>(list: readonly T[], i: number): T {
  const row = list[i];
  if (row === undefined) throw new Error(`no row ${i}`);
  return row;
}

const person = (role: 'owner' | 'admin' | 'member'): HomeAsker => ({ who: 'person', role });
const NOW = Date.parse(HERON_BASE.checked) + 5_000;
const lieke = { person: ALARM_PEOPLE.lieke, role: 'owner' } as const;
const joris = { person: ALARM_PEOPLE.joris, role: 'admin' } as const;
const femke = { person: ALARM_PEOPLE.femke, role: 'member' } as const;

/** The Heron Row base, copied so a test may change it. */
function base(): AlarmStatusBase {
  return structuredClone(HERON_BASE) as unknown as AlarmStatusBase;
}
function status(
  over: (b: AlarmStatusBase) => void = () => {},
  viewer: typeof lieke | typeof joris | typeof femke = lieke,
) {
  const b = base();
  over(b);
  return alarmStatusFor(b, GRANTS, viewer);
}
const issuePaths = (v: unknown) => {
  const read = AlarmStatusOutput.safeParse(v);
  return read.success ? [] : read.error.issues.map((i) => i.path.join('.'));
};

describe('Home API 2.34: the local alarm', () => {
  it('is 2.34 and brings exactly the alarm calls, unknown below it', () => {
    expect(HOME_ALARM_MINOR).toBe(34);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_ALARM_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_ALARM_MINOR).sort()).toEqual(
      [...ALARM_CALL_NAMES].sort(),
    );
    for (const name of ALARM_CALL_NAMES) {
      const { input } = ALARM_CALL_EXAMPLES[name];
      expect(readCall('home_box', name, input, 33, HOME_API.minor)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_ALARM_MINOR, HOME_API.minor).ok, name).toBe(true);
    }
    expect(alarmView(33, { role: 'owner', route: 'home_network' })).toEqual({ view: 'older' });
    expect(alarmView(Number.NaN, { role: 'owner', route: 'home_network' })).toEqual({ view: 'older' });
    expect(alarmView(34, { role: 'owner', route: 'home_network' })).toEqual({ view: 'shown', setup: true });
    expect(alarmView(34, { role: 'owner', route: 'whombat' })).toEqual({ view: 'shown', setup: false });
    expect(alarmView(34, { role: 'admin', route: 'home_network' })).toEqual({ view: 'shown', setup: false });
  });

  it('answers people only: never a linked Whombat’s screen or assistant, whatever its jobs', () => {
    for (const name of ALARM_CALL_NAMES) {
      const spec = HOME_CALLS[name];
      expect(spec.screens, name).toBe(false);
      expect(spec.agents, name).toBe(false);
      expect(askerRefusal(name, { who: 'screen', jobs: LINK_JOBS })?.code, name).toBe('not_allowed');
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: LINK_JOBS })?.code, name).toBe(
        'not_allowed',
      );
    }
  });

  it('lets every person read and ask by their own grants, admins reset, and only the owner set up', () => {
    const member = [
      'alarm',
      'alarm.arm',
      'alarm.disarm',
      'alarm.acknowledge',
      'alarm.access.release',
    ] as const;
    for (const name of [...member, 'alarm.access.secure'] as const)
      expect(askerRefusal(name, person('member')), name).toBeNull();
    expect(askerRefusal('alarm.reset', person('member'))).toEqual({ code: 'not_allowed', need: 'admin' });
    expect(askerRefusal('alarm.reset', person('admin'))).toBeNull();
    for (const name of [
      'alarm.setup',
      'alarm.setup.preview',
      'alarm.setup.save',
      'alarm.operation',
    ] as const) {
      expect(askerRefusal(name, person('admin'))).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(name, person('owner'))).toBeNull();
    }
  });

  it('keeps the setup at home and leaves remote disarming and releasing to the alarm’s own setup', () => {
    for (const name of ALARM_CALL_NAMES) {
      const setup = name === 'alarm.setup' || name.startsWith('alarm.setup.') || name === 'alarm.operation';
      expect(alarmRouteAllowed(name, 'home_network'), name).toBe(true);
      expect(alarmRouteAllowed(name, 'own_link'), name).toBe(true);
      expect(alarmRouteAllowed(name, 'whombat'), name).toBe(!setup);
    }
    expect(Object.keys(ALARM_CALL_ROUTES).sort()).toEqual([...ALARM_CALL_NAMES].sort());
  });

  it('lets support on the box’s root socket read the alarm and nothing else', () => {
    expect(ALARM_SUPPORT_CALLS).toEqual(['alarm']);
    for (const name of ALARM_CALL_NAMES) expect(alarmCallForSupport(name), name).toBe(name === 'alarm');
    expect(alarmCallForSupport('cameras')).toBe(false);
  });

  it('takes no alert, answer, role, person, code or incident in any request', () => {
    for (const name of ALARM_CALL_NAMES) {
      const { input } = ALARM_CALL_EXAMPLES[name];
      for (const key of ['alert', 'reply', 'role', 'person', 'code', 'incident', 'asker']) {
        const read = readCall('home_box', name, { ...input, [key]: 'x' }, HOME_API.minor, HOME_API.minor);
        expect(read.ok, `${name} ${key}`).toBe(false);
      }
    }
  });
});

describe('alarm status, by role', () => {
  it('gives each person their own grants and needs, and the gaps to the owner alone', () => {
    expect(alarmStatusFor(base(), GRANTS, lieke)).toEqual(HERON_LIEKE_STATUS);
    expect(alarmStatusFor(base(), GRANTS, femke)).toEqual(HERON_FEMKE_STATUS);
    const j = alarmStatusFor(base(), GRANTS, joris);
    expect(j.you).toEqual({ arm: ['house'], disarm: ['house'], access: ['front_lock'] });
    expect(j.gaps).toBeNull();
    expect(j.needed).toEqual([{ need: 'acknowledge', partition: 'house', latches: [3], you: true }]);
    for (const s of [HERON_LIEKE_STATUS, HERON_FEMKE_STATUS, j])
      expect(AlarmStatusOutput.parse(s)).toEqual(s);
  });

  it('gives an owner without a grant none: a role never implies one', () => {
    const s = alarmStatusFor(base(), GRANTS, { person: 'hp_otherowneraaaaaa', role: 'owner' });
    expect(s.you).toEqual({ arm: [], disarm: [], access: [] });
    expect(s.needed).toContainEqual({ need: 'acknowledge', partition: 'house', latches: [3], you: false });
    expect(s.gaps).not.toBeNull();
  });

  it('copies field by field, so nothing else of the view reaches a person', () => {
    const b = base() as AlarmStatusBase & { grants?: unknown };
    (b.partitions[0] as unknown as Record<string, unknown>).entryZone = 'front_door';
    (b.latches[0] as unknown as Record<string, unknown>).acknowledgedBy = ALARM_PEOPLE.joris;
    b.grants = GRANTS;
    const s = alarmStatusFor(b, GRANTS, femke);
    expect(JSON.stringify(s)).not.toContain('entryZone');
    expect(JSON.stringify(s)).not.toContain(ALARM_PEOPLE.joris);
    expect(JSON.stringify(s)).not.toContain(ALARM_PEOPLE.lieke);
  });

  it('never says who acknowledged, and claims connected outputs only while live', () => {
    const latch = { ...HERON_LIEKE_STATUS.latches[0], acknowledgedBy: ALARM_PEOPLE.joris };
    expect(issuePaths({ ...HERON_LIEKE_STATUS, latches: [latch] })).toEqual(['latches.0']);
    // Connected outputs and a live alarm only ever go together.
    expect(issuePaths({ ...HERON_LIEKE_STATUS, outputs: 'connected' })).not.toEqual([]);
    expect(issuePaths({ ...HERON_LIEKE_STATUS, operation: 'live' })).not.toEqual([]);
    const gaps = {
      ...HERON_LIEKE_STATUS.gaps,
      missing: ['security_review', 'walk_test', 'outputs_disconnected'],
    };
    // A release may clear outputs from 2.59, so `release_not_cleared` can be gone; the walk test's zones still agree.
    expect(issuePaths({ ...HERON_LIEKE_STATUS, gaps })).toEqual([]);
    expect(issuePaths({ ...HERON_LIEKE_STATUS, gaps: { ...gaps, walkTestPending: [] } })).toEqual(['gaps']);
  });

  it('keeps each partition’s phase whole', () => {
    const house = HERON_LIEKE_STATUS.partitions[0];
    const withPartition = (p: object) => ({
      ...HERON_LIEKE_STATUS,
      partitions: [{ ...house, ...p }, HERON_LIEKE_STATUS.partitions[1]],
    });
    const at = '2026-12-17T21:41:00+01:00';
    const ok = (p: object) => AlarmStatusOutput.safeParse(withPartition(p)).success;
    expect(ok({ phase: 'exit', mode: 'armed_home', deadline: at })).toBe(true);
    expect(ok({ phase: 'exit', mode: 'armed_home' })).toBe(false);
    expect(ok({ deadline: at })).toBe(false);
    expect(ok({ phase: 'armed' })).toBe(false);
    expect(ok({ phase: 'armed', mode: 'armed_vacation' })).toBe(false);
    expect(ok({ phase: 'triggered', sirenUntil: at, audible: true })).toBe(true);
    expect(ok({ phase: 'triggered' })).toBe(false);
    expect(ok({ audible: true })).toBe(false);
    expect(ok({ bypassed: ['living_window'] })).toBe(false);
    expect(ok({ phase: 'armed', mode: 'armed_home', bypassed: ['shed_door'] })).toBe(false);
    expect(ok({ blocking: [{ kind: 'zone', id: 'living_window', problem: 'tamper', tamper: false }] })).toBe(
      false,
    );
    expect(ok({ blocking: [{ kind: 'zone', id: 'shed_door', problem: 'open', tamper: false }] })).toBe(false);
    expect(ok({ blocking: [{ kind: 'access', id: 'living_window', problem: 'stale' }] })).toBe(false);
  });

  it('names only parts the alarm has', () => {
    const s = HERON_LIEKE_STATUS;
    expect(issuePaths({ ...s, you: { ...s.you, disarm: ['garage'] } })).toEqual(['']);
    expect(
      issuePaths({ ...s, latches: [{ ...s.latches[0], items: [{ kind: 'zone', id: 'shed' }] }] }),
    ).toEqual(['']);
    expect(issuePaths({ ...s, latches: [s.latches[0], { ...s.latches[0], id: 4 }] })).toEqual(['']);
    expect(issuePaths({ ...s, zones: [...s.zones, { ...s.zones[0], id: 'house' }] })).toEqual(['']);
    expect(issuePaths({ ...s, setupRevision: 0 })).toEqual(['']);
  });

  it('answers an unreadable setup with no parts, and only the owner hears to set it up again', () => {
    const fault = (b: AlarmStatusBase) => {
      Object.assign(b, { fault: 'config_unreadable', setupRevision: 0, gaps: null });
      Object.assign(b, { partitions: [], zones: [], sirens: [], access: [], latches: [] });
    };
    const owner = status(fault);
    expect(owner.needed).toEqual([{ need: 'setup' }]);
    expect(AlarmStatusOutput.parse(owner)).toEqual(owner);
    expect(status(fault, femke).needed).toEqual([]);
    expect(AlarmStatusOutput.safeParse({ status: 'none' }).success).toBe(true);
  });
});

describe('what needs doing', () => {
  const faulted = (b: AlarmStatusBase) => {
    Object.assign(b.partitions[0] as object, { phase: 'fault' });
    b.fault = 'state_unreadable';
    b.latches = [{ ...one(b.latches, 0), id: 1, kind: 'fault', items: [] }];
  };

  it('takes a partition out of fault by an owner or admin who may disarm it, never a member', () => {
    expect(status(faulted, joris).needed).toContainEqual({ need: 'fault', partition: 'house', you: true });
    const b = base();
    faulted(b);
    const member = alarmStatusFor(b, [{ ...one(GRANTS, 1), person: ALARM_PEOPLE.femke }], femke);
    expect(member.needed).toContainEqual({ need: 'fault', partition: 'house', you: false });
  });

  it('asks for a reset once every latch is acknowledged and the partition is disarmed', () => {
    const acked = (b: AlarmStatusBase) => {
      b.latches = [{ ...one(b.latches, 0), acknowledgedAt: '2026-12-17T21:00:00+01:00' }];
    };
    expect(status(acked, joris).needed).toEqual([
      { need: 'reset', partition: 'house', latches: [3], you: true },
    ]);
    expect(status(acked, femke).needed).toEqual([
      { need: 'reset', partition: 'house', latches: [3], you: false },
    ]);
  });

  it('tells the owner alone to rehearse in shadow, to finish the walk test and to review grants of people gone', () => {
    const off = status((b) => {
      b.operation = 'off';
    });
    expect(off.needed).toContainEqual({ need: 'shadow' });
    expect(off.needed.some((n) => n.need === 'walk_test')).toBe(false);
    const gone = status((b) => {
      b.gaps = b.gaps && { ...b.gaps, peopleGone: [ALARM_PEOPLE.joris] };
    });
    expect(gone.needed).toContainEqual({ need: 'review_grants', people: [ALARM_PEOPLE.joris] });
    const member = alarmNeeds({ ...gone, gaps: gone.gaps }, 'member');
    expect(member.map((n) => n.need)).toEqual(['acknowledge']);
  });
});

describe('what an app offers', () => {
  const at = (s: AlarmStatus, route: 'home_network' | 'own_link' | 'whombat', role = 'owner' as const) =>
    alarmControls(s, { role, route }, NOW);

  it('offers the owner at home what her grants and the alarm allow', () => {
    const c = at(HERON_LIEKE_STATUS as unknown as AlarmStatus, 'home_network');
    expect(c.partitions).toEqual([
      {
        partition: 'house',
        arm: ['armed_away', 'armed_home', 'armed_night'],
        bypass: ['living_window'],
        disarm: false,
        acknowledge: true,
        reset: false,
      },
      { partition: 'shed', arm: [], bypass: [], disarm: true, acknowledge: false, reset: false },
    ]);
    expect(c.access).toEqual([
      { access: 'front_lock', release: true, secure: false },
      { access: 'drive_gate', release: false, secure: true },
    ]);
  });

  it('keeps disarming and releasing to the home network unless the setup allows a remote route', () => {
    const c = at(HERON_LIEKE_STATUS as unknown as AlarmStatus, 'whombat');
    expect(c.partitions[1]?.disarm).toBe(true);
    expect(c.access[0]?.release).toBe(false);
  });

  it('offers a member only her own grants: arming the house and opening the gate, no bypass', () => {
    const c = alarmControls(
      HERON_FEMKE_STATUS as unknown as AlarmStatus,
      { role: 'member', route: 'home_network' },
      NOW,
    );
    expect(c.partitions[0]).toMatchObject({ arm: ['armed_away', 'armed_home', 'armed_night'], bypass: [] });
    expect(c.partitions[0]?.acknowledge).toBe(false);
    expect(c.partitions[1]).toMatchObject({ arm: [], disarm: false });
    expect(c.access).toEqual([
      { access: 'front_lock', release: false, secure: false },
      { access: 'drive_gate', release: false, secure: true },
    ]);
  });

  it('holds arming for an unacknowledged alarm latch, not for trouble', () => {
    const intrusion = status((b) => {
      b.latches = [{ ...one(b.latches, 0), kind: 'intrusion', items: [{ kind: 'zone', id: 'front_door' }] }];
    });
    expect(at(intrusion, 'home_network').partitions[0]?.arm).toEqual([]);
  });

  it('offers nothing on an old, future, switched-off or fenced answer, and nothing while locked out', () => {
    const s = HERON_LIEKE_STATUS as unknown as AlarmStatus;
    const nothing = { partitions: [], access: [] };
    expect(alarmControls(s, { role: 'owner', route: 'home_network' }, NOW + 30_000)).toEqual(nothing);
    expect(alarmControls(s, { role: 'owner', route: 'home_network' }, NOW - 10_000)).toEqual(nothing);
    expect(alarmControls(s, { role: 'owner', route: 'home_network' }, Number.NaN)).toEqual(nothing);
    expect(at({ ...s, operation: 'off' }, 'home_network')).toEqual(nothing);
    expect(at({ ...s, fenced: true }, 'home_network')).toEqual(nothing);
    expect(alarmControls({ status: 'none' }, { role: 'owner', route: 'home_network' }, NOW)).toEqual(nothing);
    const locked = status((b) => {
      Object.assign(b.partitions[1] as object, { lockedUntil: '2026-12-17T21:44:00+01:00' });
      Object.assign(b.access[0] as object, { lockedUntil: '2026-12-17T21:44:00+01:00' });
    });
    const c = at(locked, 'home_network');
    expect(c.partitions[1]?.disarm).toBe(false);
    expect(c.access[0]?.release).toBe(false);
  });

  it('keeps a lock tied to an armed partition shut, and a fault for owners and admins', () => {
    const armed = status((b) => {
      Object.assign(b.partitions[0] as object, { phase: 'armed', mode: 'armed_night' });
    });
    expect(at(armed, 'home_network').access[0]?.release).toBe(false);
    const fault = status((b) => {
      Object.assign(b.partitions[0] as object, { phase: 'fault' });
    });
    expect(at(fault, 'home_network').partitions[0]?.disarm).toBe(true);
    expect(alarmControls(fault, { role: 'member', route: 'home_network' }, NOW).partitions[0]?.disarm).toBe(
      false,
    );
    expect(at(fault, 'home_network').access[0]).toEqual({
      access: 'front_lock',
      release: false,
      secure: false,
    });
  });
});

describe('arming criteria', () => {
  const s = HERON_LIEKE_STATUS as unknown as AlarmStatus;

  it('counts the zones of the mode and the 24-hour zones, and a bypass lifts all but tamper', () => {
    expect(alarmArmBlockers(s, 'house', 'armed_night', [])).toEqual([
      { kind: 'zone', id: 'living_window', problem: 'open', tamper: false },
    ]);
    expect(alarmArmBlockers(s, 'house', 'armed_night', ['living_window'])).toEqual([]);
    const tampered = status((b) => {
      Object.assign(b.partitions[0] as object, {
        blocking: [
          { kind: 'zone', id: 'living_window', problem: 'open', tamper: true },
          { kind: 'zone', id: 'hall_motion', problem: 'stale', tamper: false },
          { kind: 'zone', id: 'panic_button', problem: 'unknown', tamper: false },
          { kind: 'access', id: 'front_lock', problem: 'not_secured' },
        ],
      });
    });
    expect(alarmArmBlockers(tampered, 'house', 'armed_home', ['living_window']).map((b) => b.id)).toEqual([
      'living_window',
      'panic_button',
      'front_lock',
    ]);
    expect(alarmArmBlockers(tampered, 'house', 'armed_away', ['hall_motion']).map((b) => b.id)).toContain(
      'hall_motion',
    );
    expect(alarmArmBlockers(s, 'garage', 'armed_away', [])).toEqual([]);
  });
});

describe('what the alarm says, as people hear it', () => {
  it('keeps every reason of the contract, reads the alarm’s stale revision as stale, and anything else as not granted', () => {
    for (const why of ALARM_REFUSALS) expect(alarmRefusal(why)).toBe(why);
    expect(alarmRefusal('stale_revision')).toBe('stale');
    for (const why of [
      'personal_authority_required',
      'reply_grants_nothing',
      'output_failed',
      'toString',
      '',
    ])
      expect(alarmRefusal(why), why).toBe('not_granted');
  });

  it('names latches by number and zones and locks by the setup, leaving out what the setup doesn’t hold', () => {
    const kindOf = (id: string) =>
      HERON_SETUP.zones.some((z) => z.id === id)
        ? 'zone'
        : HERON_SETUP.access.some((a) => a.id === id)
          ? 'access'
          : null;
    expect(
      alarmRefusalItems(
        [
          { id: '3', problem: 'trouble' },
          { id: 'living_window', problem: 'open' },
          { id: 'front_lock', problem: 'not_secured' },
          { id: 'front_door', problem: 'not_bypassable' },
          { id: 'garage', problem: 'open' },
          { id: 'front_door', problem: 'not_secured' },
          { id: '4', problem: 'open' },
          { id: '0', problem: 'intrusion' },
        ],
        kindOf,
      ),
    ).toEqual([
      { kind: 'latch', id: 3, latch: 'trouble' },
      { kind: 'zone', id: 'living_window', problem: 'open' },
      { kind: 'access', id: 'front_lock', problem: 'not_secured' },
      { kind: 'zone', id: 'front_door', problem: 'not_bypassable' },
    ]);
  });

  it('never answers that a lock or gate moved: a release or secure is withheld or refused', () => {
    expect(AlarmAccessOutput.safeParse({ status: 'done', revision: 816 }).success).toBe(false);
    expect(AlarmAccessOutput.safeParse({ status: 'sent', revision: 816 }).success).toBe(false);
    expect(AlarmAccessOutput.safeParse({ status: 'withheld', revision: 816 }).success).toBe(true);
    expect(
      AlarmAccessOutput.safeParse({ status: 'refused', why: 'output_failed', items: [], revision: 816 })
        .success,
    ).toBe(false);
  });
});

describe('size', () => {
  it('fits a whole alarm at its bounds, every zone blocking and latched, in one answer', () => {
    const name = (i: number) => `Zone number ${i} on the first floor landing`.slice(0, 48);
    const zid = (i: number) => `zone_${String(i).padStart(2, '0')}_first_floor_landing_x`.slice(0, 32);
    const pid = (p: number) => `partition_${p}_of_the_house_main`.slice(0, 32);
    const aid = (a: number) => `access_${String(a).padStart(2, '0')}_garden_side_door_x`.slice(0, 32);
    const sid = (r: number) => `siren_${r}_outside_wall_front_xx`.slice(0, 32);
    const at = HERON_BASE.checked;
    const zones = Array.from({ length: 64 }, (_, i) => ({
      id: zid(i),
      name: name(i),
      partition: pid(i % 4),
      type: 'entry_exit' as const,
      modes: ['armed_away', 'armed_home', 'armed_night', 'armed_vacation'] as const,
      bypassable: true,
    }));
    const access = Array.from({ length: 16 }, (_, a) => ({
      id: aid(a),
      name: `Garden side door number ${a} lock`,
      kind: 'lock' as const,
      partition: pid(a % 4),
      armRequiresSecured: true,
      remoteRelease: false,
      secured: 'unknown' as const,
      lockedUntil: at,
    }));
    const partitions = Array.from({ length: 4 }, (_, p) => ({
      id: pid(p),
      name: `Partition ${p} of the whole house and garden`,
      modes: ['armed_away', 'armed_home', 'armed_night', 'armed_vacation'] as const,
      phase: 'triggered' as const,
      mode: 'armed_away' as const,
      since: at,
      deadline: null,
      sirenUntil: at,
      audible: true,
      bypassed: zones.filter((z) => z.partition === pid(p)).map((z) => z.id),
      maxBypass: 16,
      remoteDisarm: false,
      blocking: [
        ...zones
          .filter((z) => z.partition === pid(p))
          .map((z) => ({ kind: 'zone' as const, id: z.id, problem: 'tamper' as const, tamper: true })),
        ...access.map((a) => ({ kind: 'access' as const, id: a.id, problem: 'stale' as const })),
      ],
      lockedUntil: at,
    }));
    // As the alarm latches them: zones for an intrusion, tamper or trouble (and sirens that didn't do as told), the
    // partition and its locks for refused attempts, nothing for a fault.
    const sirenIds = Array.from({ length: 8 }, (_, r) => sid(r));
    const latches = partitions.flatMap((p, i) => {
      const own = zones.filter((z) => z.partition === p.id).map((z) => ({ kind: 'zone' as const, id: z.id }));
      const items = {
        intrusion: own,
        tamper: own,
        trouble: [...own, ...sirenIds.map((id) => ({ kind: 'siren' as const, id }))],
        denied: [
          { kind: 'partition' as const, id: p.id },
          ...access.filter((a) => a.partition === p.id).map((a) => ({ kind: 'access' as const, id: a.id })),
        ],
        fault: [],
      };
      return (['intrusion', 'tamper', 'trouble', 'denied', 'fault'] as const).map((kind, k) => ({
        id: i * 5 + k + 1,
        partition: p.id,
        kind,
        items: items[kind],
        openedAt: at,
        updatedAt: at,
        count: 1_000,
        acknowledgedAt: null,
      }));
    });
    const b = {
      ...base(),
      partitions,
      zones,
      access,
      latches,
      sirens: sirenIds.map((id, r) => ({
        id,
        name: `Siren ${r} on the outside wall`,
        partitions: partitions.map((p) => p.id),
        told: true,
      })),
      gaps: {
        ...HERON_BASE.gaps,
        walkTestPending: zones.map((z) => z.id),
        peopleGone: Array.from(
          { length: 32 },
          (_, i) => `hp_${'abcdefghijklmnop'.slice(0, 15)}${'abcdefghijklmnopqrstuvwxyz234567'[i]}`,
        ),
      },
    } as unknown as AlarmStatusBase;
    const owner = alarmStatusFor(
      b,
      [
        {
          person: ALARM_PEOPLE.lieke,
          arm: [],
          disarm: partitions.map((p) => p.id),
          access: access.map((a) => a.id),
        },
      ],
      lieke,
    );
    const read = AlarmStatusOutput.safeParse(owner);
    expect(read.success, JSON.stringify(read.error?.issues.slice(0, 3))).toBe(true);
  });
});
