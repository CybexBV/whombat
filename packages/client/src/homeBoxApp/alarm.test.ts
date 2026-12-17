/**
 * The local alarm in the apps (Home API 2.34), over Willow Lane, an invented home with a house and a garage: who sees
 * what on which route; each person's copy made by the contract's own `alarmStatusFor`, so only their own rights reach
 * them; requests offered only where the contract's controls offer them, and checked again for the answer's age, the
 * route and the rights just before sending; refusals and blockers by name; and the owner's draft from scratch or from
 * the saved setup, its problems before review, and Home's review in words. Nothing here moves anything: the views say
 * the alarm is a rehearsal.
 */
import {
  type AlarmPersonGrant,
  type AlarmSetup,
  type AlarmSetupPreview,
  type AlarmStatus,
  type AlarmStatusBase,
  AlarmStatusOutput,
  alarmStatusFor,
  type DeviceRow,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  homeAlarmAccess,
  homeAlarmAddPartition,
  homeAlarmAddSiren,
  homeAlarmAddZone,
  homeAlarmArmChoice,
  homeAlarmControls,
  homeAlarmDoneText,
  homeAlarmDraftChanged,
  homeAlarmDraftOf,
  homeAlarmDraftProblems,
  homeAlarmGrantRemove,
  homeAlarmGrantSet,
  homeAlarmNewId,
  homeAlarmPartitionSet,
  homeAlarmPreviewView,
  homeAlarmRefusalText,
  homeAlarmRemove,
  homeAlarmRequestCall,
  homeAlarmRequestOffered,
  homeAlarmSeconds,
  homeAlarmSetupView,
  homeAlarmValueChoices,
  homeAlarmView,
  homeAlarmWords,
  homeAlarmZoneSet,
} from './alarm';
import { fillWords } from './words';

const W = homeAlarmWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const NOW = Date.parse('2027-04-02T19:00:00Z');
const at = (s: number) => new Date(NOW + s * 1000).toISOString();

const MAARTJE = 'hp_maartjewillowlan';
const RUBEN = 'hp_rubenwillowlanea';
const SANNE = 'hp_sannewillowlanea';
const TIJS = 'hp_tijswillowlaneaa';
const PEOPLE = [
  { person: MAARTJE, name: 'Maartje' },
  { person: RUBEN, name: 'Ruben' },
  { person: SANNE, name: 'Sanne' },
];
const NAMES = new Map(PEOPLE.map((p) => [p.person, p.name]));

const GRANTS: AlarmPersonGrant[] = [
  {
    person: MAARTJE,
    arm: ['main', 'garage'],
    disarm: ['main', 'garage'],
    access: ['back_lock', 'garden_gate'],
  },
  { person: RUBEN, arm: ['main'], disarm: ['main'], access: [] },
  { person: SANNE, arm: ['main'], disarm: [], access: ['garden_gate'] },
];

function base(over: Partial<AlarmStatusBase> = {}): AlarmStatusBase {
  return {
    status: 'alarm',
    revision: 41,
    setupRevision: 3,
    operation: 'shadow',
    outputs: 'disconnected',
    fault: null,
    fenced: false,
    checked: at(-5),
    partitions: [
      {
        id: 'main',
        name: 'House',
        modes: ['armed_away', 'armed_home'],
        phase: 'disarmed',
        mode: null,
        since: at(-3600),
        deadline: null,
        sirenUntil: null,
        audible: false,
        bypassed: [],
        maxBypass: 1,
        remoteDisarm: false,
        blocking: [
          { kind: 'zone', id: 'study_window', problem: 'open', tamper: false },
          { kind: 'access', id: 'back_lock', problem: 'not_secured' },
        ],
        lockedUntil: null,
      },
      {
        id: 'garage',
        name: 'Garage',
        modes: ['armed_away'],
        phase: 'armed',
        mode: 'armed_away',
        since: at(-7200),
        deadline: null,
        sirenUntil: null,
        audible: false,
        bypassed: [],
        maxBypass: 0,
        remoteDisarm: true,
        blocking: [],
        lockedUntil: null,
      },
    ],
    zones: [
      {
        id: 'back_door',
        name: 'Back door',
        partition: 'main',
        type: 'entry_exit',
        modes: ['armed_away', 'armed_home'],
        bypassable: false,
      },
      {
        id: 'landing',
        name: 'Landing',
        partition: 'main',
        type: 'follower',
        modes: ['armed_away'],
        bypassable: false,
      },
      {
        id: 'study_window',
        name: 'Study window',
        partition: 'main',
        type: 'instant',
        modes: ['armed_away'],
        bypassable: true,
      },
      {
        id: 'cupboard_loop',
        name: 'Cupboard loop',
        partition: 'main',
        type: 'day24',
        modes: [],
        bypassable: false,
      },
      {
        id: 'garage_door',
        name: 'Garage door',
        partition: 'garage',
        type: 'instant',
        modes: ['armed_away'],
        bypassable: false,
      },
    ],
    sirens: [{ id: 'landing_siren', name: 'Landing siren', partitions: ['main', 'garage'], told: false }],
    access: [
      {
        id: 'back_lock',
        name: 'Back door lock',
        kind: 'lock',
        partition: 'main',
        armRequiresSecured: true,
        remoteRelease: false,
        secured: 'not_secured',
        lockedUntil: null,
      },
      {
        id: 'garden_gate',
        name: 'Garden gate',
        kind: 'gate',
        partition: null,
        armRequiresSecured: false,
        remoteRelease: true,
        secured: 'secured',
        lockedUntil: null,
      },
    ],
    latches: [
      {
        id: 7,
        partition: 'garage',
        kind: 'intrusion',
        items: [{ kind: 'zone', id: 'garage_door' }],
        openedAt: at(-600),
        updatedAt: at(-600),
        count: 2,
        acknowledgedAt: null,
      },
    ],
    gaps: {
      digest: 'a'.repeat(64),
      engine: 'local-alarm/1',
      missing: ['security_review', 'walk_test', 'release_not_cleared', 'outputs_disconnected'],
      walkTestPending: ['cupboard_loop'],
      peopleGone: [],
    },
    ...over,
  };
}

/** One person's copy, as Home makes it, checked against the contract. */
function copyFor(person: string, role: HomeRole, over: Partial<AlarmStatusBase> = {}): AlarmStatus {
  const s = alarmStatusFor(base(over), GRANTS, { person, role });
  return AlarmStatusOutput.parse(s) as AlarmStatus;
}

const asker = (role: HomeRole, route: HomeRoute = 'home_network', connected = true) =>
  homeAlarmAccess({ major: 2, minor: 34 }, { role, route, connected });

describe('who sees the alarm', () => {
  it('shows nothing below 2.34 and the setup only to the owner on the home network or the box’s own Link', () => {
    expect(
      homeAlarmAccess({ major: 2, minor: 33 }, { role: 'owner', route: 'home_network', connected: true }),
    ).toEqual({
      view: 'older',
    });
    expect(asker('owner')).toMatchObject({ view: 'shown', setup: true, owner: true });
    expect(asker('owner', 'own_link')).toMatchObject({ setup: true });
    expect(asker('owner', 'whombat')).toMatchObject({ setup: false });
    expect(asker('admin')).toMatchObject({ setup: false, owner: false });
    // Offline, the route counts as a Whombat's: nothing that needs the home network is offered.
    expect(asker('owner', 'home_network', false)).toMatchObject({
      setup: false,
      route: 'whombat',
      connected: false,
    });
  });
});

describe('the status, for each person', () => {
  it('says it is a rehearsal in both operations, in English and Dutch', () => {
    const v = homeAlarmView(copyFor(SANNE, 'member'), asker('member'), NOW, O);
    expect(v.rehearsal).toBe(W.rehearsal.shadow);
    const off = homeAlarmView(copyFor(SANNE, 'member', { operation: 'off' }), asker('member'), NOW, O);
    expect(off.rehearsal).toBe(W.rehearsal.off);
    expect(homeAlarmWords('nl').rehearsal.shadow).not.toBe(W.rehearsal.shadow);
    expect(off.partitions.every((p) => p.actions.length === 0)).toBe(true);
  });

  it('offers each person only what their own rights allow, and never another person’s rights', () => {
    const sanne = homeAlarmView(copyFor(SANNE, 'member'), asker('member'), NOW, O);
    const house = sanne.partitions.find((p) => p.id === 'main');
    expect(house?.actions.map((a) => a.kind)).toEqual(['arm']);
    expect(house?.controls.bypass).toEqual([]);
    expect(sanne.partitions.find((p) => p.id === 'garage')?.actions).toEqual([]);
    expect(sanne.access.find((a) => a.id === 'garden_gate')?.actions.map((a) => a.kind)).toEqual(['release']);
    // Anyone may lock: the back door lock is open, so even Sanne may secure it from the blocker.
    expect(house?.blockers.find((b) => b.id === 'back_lock')?.secure?.spoken).toBe(
      fillWords(W.act.of, { action: W.act.lock, name: 'Back door lock' }),
    );
    expect(sanne.rights.join(' ')).toContain('House');
    expect(sanne.rights.join(' ')).not.toContain('Garage');
    expect(sanne.gaps).toBeNull();

    const maartje = homeAlarmView(copyFor(MAARTJE, 'owner'), asker('owner'), NOW, O);
    expect(maartje.partitions.find((p) => p.id === 'garage')?.actions.map((a) => a.kind)).toEqual([
      'disarm',
      'acknowledge',
    ]);
    expect(maartje.partitions.find((p) => p.id === 'main')?.controls.bypass).toEqual(['study_window']);
    expect(maartje.gaps?.items).toContain(W.setup.gaps.outputs_disconnected);
  });

  it('keeps disarming at home unless the partition allows away, and offers nothing on an old, future or fenced answer', () => {
    const ruben = copyFor(RUBEN, 'admin', {
      partitions: base().partitions.map((p) =>
        p.id === 'main' ? { ...p, phase: 'armed', mode: 'armed_away', blocking: [] } : p,
      ),
    });
    expect(homeAlarmView(ruben, asker('admin'), NOW, O).partitions[0]?.actions.map((a) => a.kind)).toEqual([
      'disarm',
    ]);
    expect(homeAlarmView(ruben, asker('admin', 'whombat'), NOW, O).partitions[0]?.actions).toEqual([]);
    expect(homeAlarmView(ruben, asker('admin'), NOW + 40_000, O).partitions[0]?.actions).toEqual([]);
    expect(homeAlarmView(ruben, asker('admin'), NOW - 60_000, O).partitions[0]?.actions).toEqual([]);
    expect(
      homeAlarmView(ruben, asker('admin', 'home_network', false), NOW, O).partitions[0]?.actions,
    ).toEqual([]);
    const fenced = copyFor(RUBEN, 'admin', { fenced: true });
    expect(homeAlarmControls(fenced, asker('admin'), NOW).partitions).toEqual([]);
  });

  it('turns what needs doing into the next action where the person can do it, and the setup only for the owner at home', () => {
    const maartje = homeAlarmView(copyFor(MAARTJE, 'owner'), asker('owner'), NOW, O);
    const ack = maartje.needs.find((n) => n.key.startsWith('acknowledge'));
    expect(ack?.action?.kind).toBe('acknowledge');
    expect(maartje.needs.find((n) => n.key.startsWith('walk_test'))?.text).toContain('Cupboard loop');
    const sanne = homeAlarmView(copyFor(SANNE, 'member'), asker('member'), NOW, O);
    const other = sanne.needs.find((n) => n.key.startsWith('acknowledge'));
    expect(other?.action).toBeNull();
    expect(other?.text).toBe(fillWords(W.needs.acknowledgeOther, { name: 'Garage' }));
    const off = copyFor(MAARTJE, 'owner', { operation: 'off' });
    expect(
      homeAlarmView(off, asker('owner'), NOW, O).needs.find((n) => n.key.startsWith('shadow'))?.action?.kind,
    ).toBe('setup');
    expect(
      homeAlarmView(off, asker('owner', 'whombat'), NOW, O).needs.find((n) => n.key.startsWith('shadow'))
        ?.action,
    ).toBeNull();
  });

  it('names latches without saying who acknowledged them', () => {
    const v = homeAlarmView(copyFor(MAARTJE, 'owner'), asker('owner'), NOW, O);
    const latch = v.partitions.find((p) => p.id === 'garage')?.latches[0];
    expect(latch?.text).toContain(W.latches.kinds.intrusion);
    expect(latch?.text).toContain('Garage door');
    expect(latch?.state).toBe(W.latches.open);
    expect(JSON.stringify(v)).not.toContain(RUBEN);
  });
});

describe('a person’s requests', () => {
  const sanne = copyFor(SANNE, 'member');
  const maartje = copyFor(MAARTJE, 'owner');

  it('is offered just before sending only as the answer held allows it now', () => {
    const arm = { kind: 'arm', partition: 'main', mode: 'armed_home', bypass: [] } as const;
    expect(homeAlarmRequestOffered(sanne, asker('member'), NOW, arm)).toBe(true);
    // Leaving a zone out needs the disarm right.
    expect(homeAlarmRequestOffered(sanne, asker('member'), NOW, { ...arm, bypass: ['study_window'] })).toBe(
      false,
    );
    expect(homeAlarmRequestOffered(maartje, asker('owner'), NOW, { ...arm, bypass: ['study_window'] })).toBe(
      true,
    );
    expect(homeAlarmRequestOffered(maartje, asker('owner'), NOW, { ...arm, bypass: ['back_door'] })).toBe(
      false,
    );
    expect(homeAlarmRequestOffered(maartje, asker('owner'), NOW, { ...arm, mode: 'armed_night' })).toBe(
      false,
    );
    expect(homeAlarmRequestOffered(sanne, asker('member'), NOW + 31_000, arm)).toBe(false);
    expect(
      homeAlarmRequestOffered(sanne, asker('member'), NOW, { kind: 'disarm', partition: 'garage' }),
    ).toBe(false);
    expect(
      homeAlarmRequestOffered(maartje, asker('owner'), NOW, { kind: 'disarm', partition: 'garage' }),
    ).toBe(true);
    expect(
      homeAlarmRequestOffered(sanne, asker('member'), NOW, { kind: 'release', access: 'garden_gate' }),
    ).toBe(true);
    expect(
      homeAlarmRequestOffered(sanne, asker('member'), NOW, { kind: 'release', access: 'back_lock' }),
    ).toBe(false);
    expect(homeAlarmRequestOffered({ status: 'none' }, asker('member'), NOW, arm)).toBe(false);
  });

  it('names the revision Home answered, and only the fields of the call', () => {
    expect(
      homeAlarmRequestCall(
        { kind: 'arm', partition: 'main', mode: 'armed_away', bypass: ['study_window'] },
        41,
      ),
    ).toEqual({
      call: 'alarm.arm',
      input: { revision: 41, partition: 'main', mode: 'armed_away', bypass: ['study_window'] },
    });
    expect(homeAlarmRequestCall({ kind: 'reset', partition: 'garage' }, 9)).toEqual({
      call: 'alarm.reset',
      input: { revision: 9, partition: 'garage' },
    });
    expect(homeAlarmRequestCall({ kind: 'secure', access: 'back_lock' }, 9)).toEqual({
      call: 'alarm.access.secure',
      input: { revision: 9, access: 'back_lock' },
    });
  });

  it('chooses nothing for the person in the arm sheet, and shows what is in the way for the chosen mode', () => {
    const c = homeAlarmControls(maartje, asker('owner'), NOW).partitions.find((p) => p.partition === 'main');
    if (!c) throw new Error('no controls');
    expect(homeAlarmArmChoice(maartje, 'main', { mode: null, bypass: [] }, c)).toMatchObject({
      ok: false,
      missing: ['mode'],
    });
    const away = homeAlarmArmChoice(maartje, 'main', { mode: 'armed_away', bypass: [] }, c);
    expect(away.blockers.map((b) => b.id)).toEqual(['study_window', 'back_lock']);
    // The study window watches only in Away: at home it isn't in the way.
    const home = homeAlarmArmChoice(maartje, 'main', { mode: 'armed_home', bypass: [] }, c);
    expect(home.blockers.map((b) => b.id)).toEqual(['back_lock']);
    const left = homeAlarmArmChoice(maartje, 'main', { mode: 'armed_away', bypass: ['study_window'] }, c);
    expect(left).toMatchObject({ ok: true, request: { bypass: ['study_window'] } });
    expect(left.blockers.map((b) => b.id)).toEqual(['back_lock']);
  });

  it('says refusals and their items by name, and that a lock held back didn’t move', () => {
    const r = homeAlarmRefusalText(
      'not_ready',
      [
        { kind: 'zone', id: 'study_window', problem: 'not_bypassable' },
        { kind: 'access', id: 'back_lock', problem: 'stale' },
        { kind: 'latch', id: 7, latch: 'intrusion' },
      ],
      maartje,
      O,
    );
    expect(r.text).toBe(W.refused.not_ready);
    expect(r.items).toEqual([
      fillWords(W.items.not_bypassable, { name: 'Study window' }),
      fillWords(W.blockers.lockStale, { name: 'Back door lock' }),
      fillWords(W.items.latch, { kind: W.latches.kinds.intrusion }),
    ]);
    expect(homeAlarmDoneText({ kind: 'release', access: 'garden_gate' }, maartje, O)).toBe(
      fillWords(W.done.withheld, { name: 'Garden gate' }),
    );
  });
});

/* The owner's setup ------------------------------------------------------------------------------------------------ */

const row = (id: string, name: string, values: DeviceRow['more'], room: string | null = 'Hall'): DeviceRow =>
  ({
    id,
    name,
    room: room ? 'r1' : null,
    roomName: room,
    kind: 'sensor',
    maker: 'zigbee',
    where: 'model',
    main: values[0] ?? null,
    more: values.slice(1),
    compare: 'not_compared',
  }) as DeviceRow;
const value = (id: string, name: string, reading: unknown, writable = false) =>
  ({ id, name, reading, since: null, compare: 'not_compared', writable }) as DeviceRow['more'][number];

const DEVICES: DeviceRow[] = [
  row('back-contact', 'Back door contact', [
    value('back-contact.open', 'Open', { kind: 'open', open: false }),
    value('back-contact.battery', 'Battery', { kind: 'number', value: 80, unit: '%' }),
  ]),
  row('landing-pir', 'Landing sensor', [
    value('landing-pir.presence', 'Movement', { kind: 'presence', present: false }),
  ]),
  row('landing-sounder', 'Landing sounder', [
    value('landing-sounder.on', 'Power', { kind: 'on', on: false }, true),
  ]),
  row('desk-lamp', 'Desk lamp', [value('desk-lamp.on', 'Power', null, true)]),
];

describe('a setup from scratch', () => {
  it('starts switched off with a partition, zones and a siren the owner chose, every id unique', () => {
    let d = homeAlarmAddPartition(null, 'House', ['armed_away', 'armed_home']);
    expect(d.partitions[0]).toMatchObject({
      id: 'house',
      screenMayArm: false,
      automationMayArm: [],
      delays: { armed_away: { exitS: 30 }, armed_home: { entryS: 30 } },
    });
    expect(homeAlarmDraftProblems(d, NAMES, O).map((p) => p.text)).toContain(
      fillWords(W.setup.problems.noZones, { name: W.setup.zones }),
    );
    expect(homeAlarmDraftProblems({ ...d, partitions: [] }, NAMES, O).map((p) => p.text)).toEqual([
      W.setup.problems.noPartition,
    ]);
    const choices = homeAlarmValueChoices(DEVICES, d, 'zone', O);
    expect(choices.map((c) => [c.valueId, c.sense])).toEqual([
      ['back-contact.open', 'open'],
      ['landing-pir.presence', 'presence'],
      ['landing-sounder.on', 'on'],
    ]);
    const back = choices[0];
    if (!back) throw new Error('no choice');
    d = homeAlarmAddZone(d, { partition: 'house', name: 'House', type: 'entry_exit', value: back });
    // A name another part has gets its own id.
    expect(d.zones[0]?.id).toBe('house_2');
    expect(d.zones[0]?.modes).toEqual(['armed_away', 'armed_home']);
    expect(homeAlarmValueChoices(DEVICES, d, 'zone', O).map((c) => c.valueId)).not.toContain(
      'back-contact.open',
    );
    const sounder = homeAlarmValueChoices(DEVICES, d, 'siren', O);
    expect(sounder.map((c) => c.valueId)).toEqual(['landing-sounder.on']);
    d = homeAlarmAddSiren(d, { name: 'Landing siren', value: sounder[0] as (typeof sounder)[number] });
    d = homeAlarmGrantSet(d, MAARTJE, 'disarm', 'house', true);
    expect(homeAlarmDraftProblems(d, NAMES, O)).toEqual([]);
    expect(homeAlarmDraftChanged(null, d)).toBe(true);
  });

  it('makes ids from names the alarm accepts', () => {
    expect(homeAlarmNewId('Woonkamer raam', new Set(), 'zone')).toBe('woonkamer_raam');
    expect(homeAlarmNewId('Échelle', new Set(), 'zone')).toBe('echelle');
    expect(homeAlarmNewId('1e verdieping', new Set(), 'area')).toBe('area_1e_verdieping');
    expect(homeAlarmNewId('!!!', new Set(['zone']), 'zone')).toBe('zone_2');
  });
});

const SAVED: AlarmSetup = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away']);
  d = homeAlarmAddPartition(d, 'Garage', ['armed_away']);
  const [open, pir, sounder] = homeAlarmValueChoices(DEVICES, d, 'zone', O);
  if (!open || !pir || !sounder) throw new Error('no values');
  d = homeAlarmAddZone(d, { partition: 'house', name: 'Back door', type: 'entry_exit', value: open });
  d = homeAlarmAddZone(d, { partition: 'garage', name: 'Garage motion', type: 'instant', value: pir });
  d = homeAlarmAddSiren(d, { name: 'Landing siren', value: sounder });
  d = homeAlarmGrantSet(d, MAARTJE, 'arm', 'house', true);
  d = homeAlarmGrantSet(d, MAARTJE, 'disarm', 'house', true);
  d = homeAlarmGrantSet(d, MAARTJE, 'disarm', 'garage', true);
  d = homeAlarmGrantSet(d, TIJS, 'arm', 'garage', true);
  return d;
})();

describe('changing the saved setup', () => {
  it('changes a copy, never the saved setup, and keeps bypasses within the zones that may be left out', () => {
    let d = homeAlarmDraftOf(SAVED);
    d = homeAlarmPartitionSet(d, 'house', { maxBypass: 1 });
    expect(homeAlarmDraftProblems(d, NAMES, O).map((p) => p.key)).toEqual([
      'maxBypass:partitions.0.maxBypass',
    ]);
    d = homeAlarmZoneSet(d, 'back_door', true);
    expect(homeAlarmDraftProblems(d, NAMES, O)).toEqual([]);
    d = homeAlarmZoneSet(d, 'back_door', false);
    expect(d.partitions[0]?.maxBypass).toBe(0);
    d = homeAlarmPartitionSet(d, 'house', { mode: 'armed_away', delay: 'sirenS', seconds: 10 });
    expect(homeAlarmDraftProblems(d, NAMES, O)[0]?.text).toBe(
      fillWords(W.setup.problems.delay, { name: 'House' }),
    );
    expect(SAVED.partitions[0]?.maxBypass).toBe(0);
    expect(SAVED.partitions[0]?.delays.armed_away?.sirenS).toBe(180);
  });

  it('gives and takes each right on its own, and removing a partition takes what names it', () => {
    let d = homeAlarmGrantSet(homeAlarmDraftOf(SAVED), SANNE, 'arm', 'house', true);
    expect(d.grants.find((g) => g.person === SANNE)).toEqual({
      person: SANNE,
      arm: ['house'],
      disarm: [],
      access: [],
    });
    d = homeAlarmGrantSet(d, SANNE, 'arm', 'house', false);
    expect(d.grants.some((g) => g.person === SANNE)).toBe(false);
    d = homeAlarmRemove(d, 'partition', 'garage');
    expect(d.zones.map((z) => z.id)).toEqual(['back_door']);
    expect(d.sirens[0]?.partitions).toEqual(['house']);
    expect(d.grants.find((g) => g.person === MAARTJE)?.disarm).toEqual(['house']);
    // Tijs could only arm the garage: with it gone, he has no entry left.
    expect(d.grants.some((g) => g.person === TIJS)).toBe(false);
    expect(homeAlarmGrantRemove(homeAlarmDraftOf(SAVED), TIJS).grants.map((g) => g.person)).toEqual([
      MAARTJE,
    ]);
  });

  it('lists everyone on the box with their rights, and rights that still name someone who left', () => {
    const v = homeAlarmSetupView(SAVED, PEOPLE, O);
    expect(v.people.map((p) => p.name)).toEqual(['Maartje', 'Ruben', 'Sanne', W.setup.rights.gone]);
    expect(v.people.find((p) => p.person === RUBEN)?.detail).toBe(W.setup.rights.none);
    expect(v.people.find((p) => p.person === TIJS)?.gone).toBe(true);
    expect(v.partitions[0]?.delays[0]).toBe(
      fillWords(W.setup.delays, { mode: W.modes.armed_away, exit: '30', entry: '30', siren: '180 s' }),
    );
    expect(v.zones[0]?.detail).toContain(W.setup.senses.open);
  });

  it('reads typed seconds only as whole numbers', () => {
    expect(homeAlarmSeconds(' 45 ')).toBe(45);
    expect(homeAlarmSeconds('4.5')).toBeNull();
    expect(homeAlarmSeconds('-1')).toBeNull();
    expect(homeAlarmSeconds('')).toBeNull();
  });
});

describe('Home’s review in words', () => {
  const preview = (over: Partial<AlarmSetupPreview> = {}): AlarmSetupPreview => ({
    status: 'preview',
    revision: 3,
    change: 'save',
    ready: true,
    digest: 'b'.repeat(64),
    issues: [],
    notes: [{ path: 'zones[1].input', code: 'no_reading' }],
    owns: [{ kind: 'siren', id: 'landing_siren', valueId: 'landing-sounder.on' }],
    frees: [],
    grants: [
      {
        person: SANNE,
        gains: { arm: ['house'], disarm: [], access: [] },
        loses: { arm: [], disarm: [], access: [] },
      },
    ],
    clears: { latches: 2, lockouts: 0, evidence: true },
    armed: [],
    confirm: 'c'.repeat(64),
    expires: new Date(NOW + 300_000).toISOString(),
    ...over,
  });

  it('names parts and people, and offers the save only while its token holds', () => {
    const v = homeAlarmPreviewView(preview(), SAVED, SAVED, NAMES, NOW, O);
    expect(v.change).toBe(W.setup.preview.change.save);
    expect(v.notes).toEqual([fillWords(W.setup.preview.no_reading, { name: 'Garage motion' })]);
    expect(v.owns).toEqual(['Landing siren']);
    expect(v.grants).toEqual([
      fillWords(W.setup.preview.gains, {
        name: 'Sanne',
        list: fillWords(W.setup.preview.armRight, { name: 'House' }),
      }),
    ]);
    expect(v.clears).toEqual(['2 incidents', W.setup.preview.evidence]);
    expect(v.confirm).toBe(true);
    expect(homeAlarmPreviewView(preview(), SAVED, SAVED, NAMES, NOW + 301_000, O)).toMatchObject({
      confirm: false,
      expired: true,
      holds: null,
    });
  });

  it('says each problem by the part it is about, with fixed words', () => {
    const v = homeAlarmPreviewView(
      preview({
        ready: false,
        digest: null,
        issues: [
          { path: 'sirens[0].output', code: 'other_writer' },
          { path: 'grants[1]', code: 'not_on_box' },
          { path: '', code: 'shape' },
        ],
        confirm: null,
        expires: null,
      }),
      SAVED,
      SAVED,
      NAMES,
      NOW,
      O,
    );
    expect(v.issues).toEqual([
      fillWords(W.setup.issues.other_writer, { name: 'Landing siren' }),
      fillWords(W.setup.issues.not_on_box, { name: W.setup.rights.gone }),
      fillWords(W.setup.issues.shape, { name: W.setup.theSetup }),
    ]);
    expect(v.confirm).toBe(false);
  });
});
