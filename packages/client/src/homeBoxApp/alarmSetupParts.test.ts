/**
 * The owner's alarm setup part by part (Home API 2.34), over an invented home with a side door lock, a drive gate and
 * its safety beam: a lock or gate built from scratch or changed, offered only the commands its value takes; a zone's
 * modes, tamper input and silence; a partition's behaviour after a trigger, swinger limit and who hears of incidents; a
 * siren's partitions; and what is still to add told apart from what is wrong. Nothing here gives a right or moves
 * anything: outputs stay disconnected.
 */
import {
  ALARM_FEEDBACK_MAX_AGE_SECONDS,
  type AlarmAccessSetup,
  AlarmSetup,
  type DeviceRow,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  HOME_ALARM_COMMAND_CHOICES,
  type HomeAlarmAccessForm,
  type HomeAlarmDraft,
  homeAlarmAccessForm,
  homeAlarmAccessFormWith,
  homeAlarmAccessMissing,
  homeAlarmAccessOptions,
  homeAlarmAccessPut,
  homeAlarmAddPartition,
  homeAlarmAddSiren,
  homeAlarmAddZone,
  homeAlarmCommandKey,
  homeAlarmCommandText,
  homeAlarmDraftOf,
  homeAlarmDraftProblems,
  homeAlarmFeedbackText,
  homeAlarmGrantSet,
  homeAlarmPartitionEdit,
  homeAlarmRolesBelow,
  homeAlarmSetupView,
  homeAlarmSirenPartition,
  homeAlarmTamperChoices,
  homeAlarmValueChoices,
  homeAlarmWhole,
  homeAlarmWords,
  homeAlarmZoneEdit,
} from './alarm';
import { fillWords } from './words';

const W = homeAlarmWords('en');
const NL = homeAlarmWords('nl');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const OWNER = 'hp_ownerwillowlanea';
const NAMES = new Map([[OWNER, 'Maartje']]);

const value = (id: string, name: string, reading: unknown, more: Record<string, unknown> = {}) =>
  ({ id, name, reading, since: null, compare: 'not_compared', ...more }) as DeviceRow['more'][number];
const row = (id: string, name: string, kind: DeviceRow['kind'], values: DeviceRow['more']): DeviceRow =>
  ({
    id,
    name,
    room: 'r1',
    roomName: 'Drive',
    kind,
    maker: 'zigbee',
    where: 'model',
    main: values[0] ?? null,
    more: values.slice(1),
    compare: 'not_compared',
  }) as DeviceRow;
const percent = (min: number, max: number, step: number) => ({ kind: 'number', min, max, step, unit: '%' });

const DEVICES: DeviceRow[] = [
  row('back-contact', 'Back door contact', 'contact', [
    value('back-contact.open', 'Open', { kind: 'open', open: false }),
    value('back-contact.tamper', 'Tamper', { kind: 'on', on: false }),
    value('back-contact.battery', 'Battery', { kind: 'number', value: 80, unit: '%' }),
  ]),
  row('side-lock', 'Side door lock', 'power', [
    value('side-lock.on', 'Bolt', { kind: 'on', on: true }, { writable: true, range: { kind: 'on' } }),
    value(
      'side-lock.state',
      'Lock',
      { kind: 'state', state: 'locked' },
      { range: { kind: 'state', states: ['locked', 'unlocked', 'jammed'] } },
    ),
  ]),
  row('drive-gate', 'Drive gate', 'contact', [
    value(
      'drive-gate.position',
      'Position',
      { kind: 'number', value: 100, unit: '%' },
      { writable: true, range: percent(0, 100, 1) },
    ),
    value('drive-gate.closed', 'Closed', { kind: 'open', open: false }),
  ]),
  row('garage-pir', 'Garage sensor', 'sensor', [
    value('garage-pir.presence', 'Movement', { kind: 'presence', present: false }),
  ]),
  row('drive-beam', 'Drive beam', 'sensor', [
    value('drive-beam.presence', 'Beam', { kind: 'presence', present: false }),
  ]),
  // Values the alarm is never offered as a lock or gate: a valve counts its position the other way, a blind whose
  // steps never reach 100, a partial range, an on and off it may not set, and a lamp not read yet.
  row('hall-valve', 'Hall valve', 'valve', [
    value('hall-valve.position', 'Position', null, { writable: true, range: percent(0, 100, 1) }),
  ]),
  row('study-blind', 'Study blind', 'blind', [
    value('study-blind.closed', 'Closed', null, { writable: true, range: percent(0, 100, 7) }),
  ]),
  row('shed-blind', 'Shed blind', 'blind', [
    value('shed-blind.closed', 'Closed', null, { writable: true, range: percent(10, 90, 1) }),
  ]),
  row('porch-light', 'Porch light', 'light', [value('porch-light.on', 'Power', { kind: 'on', on: false })]),
  row('desk-lamp', 'Desk lamp', 'light', [value('desk-lamp.on', 'Power', null, { writable: true })]),
  row('landing-sounder', 'Landing sounder', 'power', [
    value(
      'landing-sounder.on',
      'Power',
      { kind: 'on', on: false },
      { writable: true, range: { kind: 'on' } },
    ),
  ]),
];

/** A saved setup: a house and a garage with a zone each, a siren, and the owner may disarm both. */
const SAVED: AlarmSetup = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away', 'armed_home']);
  d = homeAlarmAddPartition(d, 'Garage', ['armed_away']);
  const choices = homeAlarmValueChoices(DEVICES, d, 'zone', O);
  const zone = choices.find((c) => c.valueId === 'back-contact.open');
  const motion = choices.find((c) => c.valueId === 'garage-pir.presence');
  const siren = homeAlarmValueChoices(DEVICES, d, 'siren', O).find((c) => c.valueId === 'landing-sounder.on');
  if (!zone || !motion || !siren) throw new Error('no values');
  d = homeAlarmAddZone(d, { partition: 'house', name: 'Back door', type: 'entry_exit', value: zone });
  d = homeAlarmAddZone(d, { partition: 'garage', name: 'Garage motion', type: 'instant', value: motion });
  d = homeAlarmAddSiren(d, { name: 'Landing siren', value: siren });
  d = homeAlarmGrantSet(d, OWNER, 'disarm', 'house', true);
  d = homeAlarmGrantSet(d, OWNER, 'disarm', 'garage', true);
  return AlarmSetup.parse(d) as AlarmSetup;
})();

const fill = (form: HomeAlarmAccessForm, change: Partial<HomeAlarmAccessForm>) =>
  homeAlarmAccessFormWith(form, change);

describe('a lock or gate from scratch', () => {
  it('offers only the command pairs a value takes, never a partial position, a valve or a guess', () => {
    const { outputs } = homeAlarmAccessOptions(DEVICES, SAVED, null, homeAlarmAccessForm(null), O);
    expect(outputs.map((c) => [c.valueId, c.commands.map((x) => x.key)])).toEqual([
      ['side-lock.on', ['switch_on', 'switch_off']],
      ['drive-gate.position', ['position']],
    ]);
    const position = outputs[1]?.commands[0];
    expect(position).toMatchObject({
      release: { kind: 'position', percent: 0 },
      secure: { kind: 'position', percent: 100 },
    });
    // The siren's value has its role already.
    expect(outputs.map((c) => c.valueId)).not.toContain('landing-sounder.on');
  });

  it('offers readings that can say it is secured, and a safety sensor that is neither its output nor its feedback', () => {
    const form = fill(homeAlarmAccessForm(null), {
      output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' },
      feedback: { deviceId: 'drive-gate', valueId: 'drive-gate.closed', sense: 'open', securedWhen: false },
    });
    const { feedback, sensors } = homeAlarmAccessOptions(DEVICES, SAVED, null, form, O);
    expect(feedback.map((f) => f.key)).toEqual([
      'back-contact.tamper#true',
      'back-contact.tamper#false',
      'side-lock.on#true',
      'side-lock.on#false',
      'side-lock.state#locked',
      'side-lock.state#unlocked',
      'side-lock.state#jammed',
      'drive-gate.closed#false',
      'porch-light.on#true',
      'porch-light.on#false',
    ]);
    expect(sensors.map((s) => [s.valueId, s.sense])).toEqual([
      ['back-contact.tamper', 'on'],
      ['side-lock.on', 'on'],
      ['drive-beam.presence', 'presence'],
      ['porch-light.on', 'on'],
    ]);
    // The beam, once chosen, is no longer offered as an output or a feedback.
    const beamed = fill(form, {
      obstruction: { deviceId: 'drive-beam', valueId: 'drive-beam.presence', sense: 'presence' },
    });
    const again = homeAlarmAccessOptions(DEVICES, SAVED, null, beamed, O);
    expect(again.feedback.map((f) => f.valueId)).not.toContain('drive-beam.presence');
  });

  it('adds a gate only with its exact output, commands, feedback and safety beam, and gives nobody a right', () => {
    let form = homeAlarmAccessForm(null);
    expect(homeAlarmAccessMissing(form)).toEqual(['name', 'kind', 'output', 'commands', 'feedback']);
    expect(homeAlarmAccessPut(SAVED, null, form)).toEqual(SAVED);
    form = fill(form, {
      name: ' Drive gate ',
      kind: 'gate',
      output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' },
    });
    const offered = homeAlarmAccessOptions(DEVICES, SAVED, null, form, O).commands;
    expect(offered.map((c) => c.key)).toEqual(['position']);
    const [position] = offered;
    if (!position) throw new Error('no commands');
    form = fill(form, {
      commands: { release: position.release, secure: position.secure },
      feedback: { deviceId: 'drive-gate', valueId: 'drive-gate.closed', sense: 'open', securedWhen: false },
      maxAgeS: 90,
      partition: 'house',
      armRequiresSecured: true,
    });
    // A gate without its safety beam stays out of the draft.
    expect(homeAlarmAccessMissing(form)).toEqual(['obstruction']);
    expect(homeAlarmAccessPut(SAVED, null, form)).toEqual(SAVED);
    form = fill(form, {
      obstruction: { deviceId: 'drive-beam', valueId: 'drive-beam.presence', sense: 'presence' },
    });
    const d = homeAlarmAccessPut(SAVED, null, form);
    expect(d.access).toEqual([
      {
        id: 'drive_gate',
        name: 'Drive gate',
        kind: 'gate',
        output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' },
        release: { kind: 'position', percent: 0 },
        secure: { kind: 'position', percent: 100 },
        feedback: {
          deviceId: 'drive-gate',
          valueId: 'drive-gate.closed',
          sense: 'open',
          securedWhen: false,
          maxAgeS: 90,
        },
        obstruction: { deviceId: 'drive-beam', valueId: 'drive-beam.presence', sense: 'presence' },
        partition: 'house',
        armRequiresSecured: true,
        remoteRelease: false,
        automationMaySecure: false,
      },
    ]);
    expect(d.grants).toEqual(SAVED.grants);
    expect(AlarmSetup.safeParse(d).success).toBe(true);
    expect(homeAlarmDraftProblems(d, NAMES, O)).toEqual([]);
    expect(SAVED.access).toEqual([]);
  });

  it('asks for a feedback age Home accepts, and keeps the right to wait for a partition', () => {
    const form = fill(homeAlarmAccessForm(null), {
      name: 'Side door',
      kind: 'lock',
      output: { deviceId: 'side-lock', valueId: 'side-lock.on' },
      commands: { release: { kind: 'switch', on: false }, secure: { kind: 'switch', on: true } },
      feedback: { deviceId: 'side-lock', valueId: 'side-lock.state', sense: 'state', securedWhen: 'locked' },
      maxAgeS: null,
      armRequiresSecured: true,
    });
    expect(form.armRequiresSecured).toBe(false);
    expect(homeAlarmAccessMissing(form)).toEqual(['maxAge']);
    expect(homeAlarmAccessMissing({ ...form, maxAgeS: 0 })).toEqual(['maxAge']);
    expect(homeAlarmAccessMissing({ ...form, maxAgeS: ALARM_FEEDBACK_MAX_AGE_SECONDS + 1 })).toEqual([
      'maxAge',
    ]);
    // A lock needs no safety beam.
    expect(homeAlarmAccessMissing({ ...form, maxAgeS: ALARM_FEEDBACK_MAX_AGE_SECONDS })).toEqual([]);
    // A partition the draft doesn't have is not kept.
    const d = homeAlarmAccessPut(SAVED, null, { ...form, maxAgeS: 60, partition: 'attic' });
    expect(d.access[0]).toMatchObject({ id: 'side_door', partition: null, armRequiresSecured: false });
  });
});

/** The saved setup with a lock whose commands were saved as movements, which the form never offers anew. */
const WITH_LOCK: AlarmSetup = (() => {
  const d = homeAlarmDraftOf(SAVED);
  const lock: AlarmAccessSetup = {
    id: 'side_lock',
    name: 'Side door',
    kind: 'lock',
    output: { deviceId: 'side-lock', valueId: 'side-lock.on' },
    release: { kind: 'move', direction: 'up' },
    secure: { kind: 'move', direction: 'down' },
    feedback: {
      deviceId: 'side-lock',
      valueId: 'side-lock.state',
      sense: 'state',
      securedWhen: 'locked',
      maxAgeS: 45,
    },
    obstruction: null,
    partition: 'house',
    armRequiresSecured: true,
    remoteRelease: false,
    automationMaySecure: false,
  };
  d.access.push(lock);
  return d;
})();

describe('changing a saved lock or gate', () => {
  it('keeps every field the owner leaves alone, commands saved another way too', () => {
    const was = WITH_LOCK.access[0] as AlarmAccessSetup;
    const form = homeAlarmAccessForm(was);
    const options = homeAlarmAccessOptions(DEVICES, WITH_LOCK, 'side_lock', form, O);
    expect(options.commands.map((c) => c.key)).toEqual(['switch_on', 'switch_off', 'saved']);
    expect(homeAlarmCommandKey(was, options.commands)).toBe('saved');
    // Its own values stay offered while it is the one changed.
    expect(options.outputs.map((c) => c.valueId)).toContain('side-lock.on');
    expect(options.feedback.map((f) => f.key)).toContain('side-lock.state#locked');
    const d = homeAlarmAccessPut(WITH_LOCK, 'side_lock', fill(form, { remoteRelease: true }));
    expect(d.access).toEqual([{ ...was, remoteRelease: true }]);
    expect(d.grants).toEqual(WITH_LOCK.grants);
    // A lock that isn't there is not added in its place.
    expect(homeAlarmAccessPut(WITH_LOCK, 'gone', form)).toEqual(WITH_LOCK);
  });

  it('drops the commands with another output, and never offers values another lock already has', () => {
    const form = homeAlarmAccessForm(WITH_LOCK.access[0] as AlarmAccessSetup);
    const moved = fill(form, { output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' } });
    expect(moved.commands).toBeNull();
    const same = fill(form, { output: { deviceId: 'side-lock', valueId: 'side-lock.on' } });
    expect(same.commands).toEqual(form.commands);
    const fresh = homeAlarmAccessOptions(DEVICES, WITH_LOCK, null, homeAlarmAccessForm(null), O);
    expect(fresh.outputs.map((c) => c.valueId)).toEqual(['drive-gate.position']);
    expect(fresh.feedback.map((f) => f.valueId)).not.toContain('side-lock.state');
  });

  it('says commands and readings in words, in English and Dutch', () => {
    const v = homeAlarmSetupView(WITH_LOCK, [{ person: OWNER, name: 'Maartje' }], O);
    const detail = v.access[0]?.detail ?? '';
    expect(detail).toContain(
      fillWords(W.setup.door.commandsKept, {
        release: W.setup.door.command.up,
        secure: W.setup.door.command.down,
      }),
    );
    expect(detail).toContain(
      fillWords(W.setup.door.lockedWhen, {
        reading: fillWords(W.setup.door.readings.word, { word: 'locked' }),
      }),
    );
    const choice = HOME_ALARM_COMMAND_CHOICES[0];
    if (choice?.key !== 'switch_on') throw new Error('switched on first');
    expect(homeAlarmCommandText(choice, 'gate', O)).toBe(W.setup.door.gate.switchOn);
    expect(homeAlarmCommandText(choice, 'lock', { locale: 'nl' })).toBe(NL.setup.door.lock.switchOn);
    expect(NL.setup.door.lock.switchOn).not.toBe(W.setup.door.lock.switchOn);
    expect(homeAlarmFeedbackText({ sense: 'open', securedWhen: false }, 'gate', O)).toBe(
      fillWords(W.setup.door.closedWhen, { reading: W.setup.door.readings.closed }),
    );
  });
});

describe('zones, partitions and sirens', () => {
  it('changes a zone’s modes within its partition’s, its own tamper input and its silence, and nothing else', () => {
    const zone = SAVED.zones[0];
    if (!zone) throw new Error('no zone');
    let d = homeAlarmZoneEdit(SAVED, zone.id, { modes: ['armed_vacation', 'armed_home'] });
    expect(d.zones[0]?.modes).toEqual(['armed_home']);
    expect(homeAlarmTamperChoices(DEVICES, d, zone.id, O).map((c) => c.valueId)).toEqual([
      'back-contact.tamper',
    ]);
    d = homeAlarmZoneEdit(d, zone.id, {
      tamper: { deviceId: 'back-contact', valueId: 'back-contact.tamper' },
    });
    // Another device's value is never its tamper input.
    expect(
      homeAlarmZoneEdit(d, zone.id, { tamper: { deviceId: 'porch-light', valueId: 'porch-light.on' } }),
    ).toEqual(d);
    d = homeAlarmZoneEdit(d, zone.id, { supervisionS: 3600 });
    expect(d.zones[0]).toEqual({
      ...zone,
      modes: ['armed_home'],
      tamper: { deviceId: 'back-contact', valueId: 'back-contact.tamper' },
      supervisionS: 3600,
    });
    expect(SAVED.zones[0]).toEqual(zone);
    // A tamper input taken is not offered to a new lock's feedback.
    const options = homeAlarmAccessOptions(DEVICES, d, null, homeAlarmAccessForm(null), O);
    expect(options.feedback.map((f) => f.valueId)).not.toContain('back-contact.tamper');
  });

  it('changes how a partition behaves after a trigger, its swinger limit and who hears of incidents', () => {
    let d = homeAlarmPartitionEdit(SAVED, 'house', { afterTrigger: 'disarm' });
    d = homeAlarmPartitionEdit(d, 'house', { swingerLimit: 5 });
    d = homeAlarmPartitionEdit(d, 'house', { notifyRole: 'owner', on: false });
    d = homeAlarmPartitionEdit(d, 'house', { notifyRole: 'member', on: true });
    d = homeAlarmPartitionEdit(d, 'house', { notifyRole: 'owner', on: true });
    expect(d.partitions[0]).toEqual({
      ...SAVED.partitions[0],
      afterTrigger: 'disarm',
      swingerLimit: 5,
      notify: { roles: ['admin', 'member', 'owner'], minRole: 'admin' },
    });
    expect(homeAlarmRolesBelow(d.partitions[0]?.notify ?? { roles: [], minRole: 'owner' })).toEqual([
      'member',
    ]);
    d = homeAlarmPartitionEdit(d, 'house', { minRole: 'member' });
    expect(homeAlarmRolesBelow(d.partitions[0]?.notify ?? { roles: [], minRole: 'owner' })).toEqual([]);
    expect(d.partitions[1]).toEqual(SAVED.partitions[1]);
  });

  it('sounds a siren for the partitions the owner chooses, and only those the draft has', () => {
    let d = homeAlarmSirenPartition(SAVED, 'landing_siren', 'garage', false);
    expect(d.sirens[0]?.partitions).toEqual(['house']);
    expect(homeAlarmSirenPartition(d, 'landing_siren', 'attic', true)).toEqual(d);
    d = homeAlarmSirenPartition(d, 'landing_siren', 'garage', true);
    expect(d.sirens[0]?.partitions).toEqual(['house', 'garage']);
  });

  it('reads typed numbers only as whole numbers', () => {
    expect(homeAlarmWhole(' 3600 ')).toBe(3600);
    expect(homeAlarmWhole('36.5')).toBeNull();
    expect(homeAlarmWhole('')).toBeNull();
    expect(homeAlarmWhole('1234567')).toBeNull();
  });
});

describe('what is still to add, apart from what is wrong', () => {
  const kinds = (d: HomeAlarmDraft) =>
    homeAlarmDraftProblems(d, NAMES, O).map((p) => [p.key.split(':')[0], p.kind, p.blocks]);

  it('calls missing parts gaps and numbers out of range errors, every one of them in the way of a review', () => {
    const d = homeAlarmDraftOf(SAVED);
    const [house, garage] = d.partitions;
    const [zone] = d.zones;
    const [siren] = d.sirens;
    if (!house || !garage || !zone || !siren) throw new Error('no parts');
    house.notify.roles = [];
    house.swingerLimit = 0;
    zone.modes = [];
    zone.supervisionS = 30;
    siren.partitions = [];
    d.access.push({
      ...(WITH_LOCK.access[0] as AlarmAccessSetup),
      kind: 'gate',
      partition: null,
      armRequiresSecured: false,
    });
    expect(kinds(d)).toEqual(
      expect.arrayContaining([
        ['notify', 'gap', true],
        ['swinger', 'invalid', true],
        ['supervision', 'invalid', true],
        ['sirenPartitions', 'gap', true],
      ]),
    );
    // Once the zone is whole again, its missing modes and the gate's missing beam show by themselves.
    zone.supervisionS = null;
    expect(kinds(d)).toEqual(
      expect.arrayContaining([
        ['zoneModes', 'gap', true],
        ['obstruction', 'gap', true],
      ]),
    );
  });

  it('tells a partition nobody may disarm yet without keeping the owner from asking Home', () => {
    const d = homeAlarmGrantSet(homeAlarmDraftOf(SAVED), OWNER, 'disarm', 'garage', false);
    const problems = homeAlarmDraftProblems(d, NAMES, O);
    expect(problems.map((p) => [p.key, p.kind, p.blocks])).toEqual([['noDisarm:partitions.1', 'gap', false]]);
    expect(problems[0]?.text).toBe(fillWords(W.setup.problems.noDisarm, { name: 'Garage' }));
  });
});
