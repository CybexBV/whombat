import { type AlarmSensorRow, AlarmSetup, type DeviceRow } from '@whombat/home-api/v2';
import { ALARM_PEOPLE, HERON_LIVE_SETUP, HERON_SETUP } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  homeAlarmAddSounder,
  homeAlarmAddZone,
  homeAlarmDoorRows,
  homeAlarmDoorSet,
  homeAlarmDoorsMove,
  homeAlarmDraftProblems,
  homeAlarmDuressSet,
  homeAlarmGrantRemove,
  homeAlarmGuardsOn,
  homeAlarmLikelyWords,
  homeAlarmPartitionMore,
  homeAlarmRemove,
  homeAlarmSensorChoices,
  homeAlarmSetupView,
  homeAlarmSharedSet,
  homeAlarmSounderSet,
  homeAlarmTamperChoices,
  homeAlarmValueChoices,
  homeAlarmWayRows,
  homeAlarmZoneEdit,
} from './alarm';
import { homeAlarmLiveWords } from './alarmLive';

const OLD = AlarmSetup.parse(HERON_SETUP);
const NEW = AlarmSetup.parse(HERON_LIVE_SETUP);
const o = { locale: 'en' };
const row = (id: string, kind: string, values: { word: string; reading: unknown; range?: unknown }[]) =>
  ({
    id,
    name: id,
    kind,
    room: null,
    roomName: null,
    main: null,
    more: values.map((v) => ({
      id: `${id}.${v.word}`,
      name: v.word,
      reading: v.reading,
      range: v.range ?? null,
      writable: v.word === 'on',
    })),
  }) as unknown as DeviceRow;
const vibration = row('attic', 'sensor', [
  {
    word: 'shake',
    reading: { kind: 'state', state: 'still' },
    range: { kind: 'state', states: ['still', 'vibration'] },
  },
  {
    word: 'case',
    reading: { kind: 'state', state: 'clear' },
    range: { kind: 'state', states: ['clear', 'tampered'] },
  },
]);

describe('the setup’s 2.59 parts', () => {
  it('guard on after the siren, whatever an older setup said, and say so', () => {
    expect(OLD.partitions.map((p) => p.afterTrigger)).toContain('disarm');
    const sent = homeAlarmGuardsOn(OLD);
    expect(sent.partitions.every((p) => p.afterTrigger === 'rearm')).toBe(true);
    expect(AlarmSetup.safeParse(sent).success).toBe(true);
    const said = (guardsOn: boolean) => JSON.stringify(homeAlarmSetupView(OLD, [], o, guardsOn));
    expect(said(true)).toContain('Only a person turns it off.');
    expect(said(true)).not.toContain('disarms after');
    expect(said(false)).toContain('disarms after');
  });

  it('leave a setup without them exactly as it was, also after a change is taken back', () => {
    const way = 'hw_halltabletaaaaaa';
    const there = homeAlarmSharedSet(homeAlarmDuressSet(OLD, ALARM_PEOPLE.joris, true), way, true);
    expect(AlarmSetup.parse(there)).toMatchObject({ shared: [way], duressTo: [ALARM_PEOPLE.joris] });
    const back = homeAlarmSharedSet(homeAlarmDuressSet(there, ALARM_PEOPLE.joris, false), way, false);
    expect(JSON.stringify(back)).toBe(JSON.stringify(OLD));
    const panic = homeAlarmPartitionMore(OLD, 'house', { panic: 'audible' });
    expect(panic.partitions[0]?.panic).toBe('audible');
    const calm = homeAlarmPartitionMore(panic, 'house', { panic: 'off' });
    expect(JSON.stringify(calm)).toBe(JSON.stringify(OLD));
  });

  it('let the alarm look at the home’s own doors, and take its old ones out with their rights', () => {
    const doors = [row('front-lock', 'lock', []), row('hall-lamp', 'light', [])];
    expect(homeAlarmDoorRows(doors, NEW, o).map((d) => [d.device, d.partition, d.gone])).toEqual([
      ['front-lock', 'house', false],
      ['drive-gate', 'house', true],
    ]);
    const none = homeAlarmDoorSet(homeAlarmDoorSet(NEW, 'front-lock', { partition: null }), 'drive-gate', {
      partition: null,
    });
    expect(none).not.toHaveProperty('doors');
    const moved = homeAlarmDoorsMove(OLD);
    expect(moved.access).toEqual([]);
    expect(moved.grants.every((g) => g.access.length === 0)).toBe(true);
    expect(AlarmSetup.safeParse(moved).success).toBe(true);
  });

  it('watch a sensor as Home judged it, and never one that anyone on the network can write', () => {
    // An older Home box is offered opening, movement and on-and-off alone, from the devices.
    expect(homeAlarmValueChoices([vibration], OLD, 'zone', o)).toEqual([]);
    expect(homeAlarmLikelyWords(['still', 'vibration'], false)).toEqual(['vibration']);
    const w = homeAlarmLiveWords('en');
    const sensor = (over: Partial<AlarmSensorRow>): AlarmSensorRow => ({
      deviceId: 'attic',
      valueId: 'attic.shake',
      name: 'Attic window',
      roomName: 'Attic',
      sense: 'state',
      activeWhen: ['vibration'],
      tamper: null,
      supervisionS: 14_400,
      fit: 'basic',
      why: ['no_tamper', 'unmeasured'],
      ...over,
    });
    const open = sensor({
      deviceId: 'cellar',
      valueId: 'cellar.open',
      name: 'Cellar window',
      fit: null,
      why: ['open_network'],
    });
    const { choices, never } = homeAlarmSensorChoices([sensor({}), open], OLD, o);
    expect(choices.map((c) => c.valueId)).toEqual(['attic.shake']);
    expect(never).toEqual([
      {
        valueId: 'cellar.open',
        label: 'Cellar window · Attic',
        why: `Can’t be chosen: ${w.fitWhy.open_network}`,
      },
    ]);
    const zone = { partition: 'house', name: 'Attic', type: 'instant', value: choices[0] as never } as const;
    const d = homeAlarmAddZone(OLD, zone);
    expect(AlarmSetup.safeParse(d).success).toBe(true);
    // Home's judgement holds with its own silence limit and tamper switch, so both come along.
    expect(d.zones.at(-1)).toMatchObject({
      supervisionS: 14_400,
      tamper: null,
      input: { activeWhen: ['vibration'] },
    });
    const sealedBy = { deviceId: 'attic', valueId: 'attic.case', activeWhen: ['tampered'] };
    const [sealed] = homeAlarmSensorChoices([sensor({ tamper: sealedBy })], OLD, o).choices;
    expect(homeAlarmAddZone(OLD, { ...zone, value: sealed as never }).zones.at(-1)?.tamper).toEqual(sealedBy);
    expect(homeAlarmSensorChoices([sensor({})], d, o).choices).toEqual([]);
    const id = d.zones.at(-1)?.id as string;
    const [, tamper] = [0, ...homeAlarmTamperChoices([vibration], d, id, o, true)];
    expect(tamper).toMatchObject({ states: ['clear', 'tampered'] });
    const set = homeAlarmZoneEdit(d, id, {
      tamper: { deviceId: 'attic', valueId: 'attic.case', activeWhen: ['tampered'] },
    });
    expect(AlarmSetup.safeParse(set).success).toBe(true);
    // An older Home box is offered on-and-off inputs alone.
    expect(homeAlarmTamperChoices([vibration], d, id, o)).toEqual([]);
  });

  it('let nothing keep naming a partition or a person that went', () => {
    const d = homeAlarmRemove(NEW, 'partition', 'house');
    expect(d).not.toHaveProperty('doors');
    expect(d).not.toHaveProperty('sounders');
    expect(AlarmSetup.safeParse(d).success).toBe(true);
    expect(homeAlarmGrantRemove(NEW, ALARM_PEOPLE.joris)).not.toHaveProperty('duressTo');
  });

  it('say what a buzzer still lacks, and name each part of it', () => {
    const value = { deviceId: 'shed-buzzer', valueId: 'shed-buzzer.on' };
    let d = homeAlarmAddSounder(OLD, { name: 'Shed buzzer', value });
    expect(AlarmSetup.safeParse(d).success).toBe(true);
    const id = d.sounders?.[0]?.id as string;
    for (const sound of ['exit', 'entry'] as const) d = homeAlarmSounderSet(d, id, { sound, on: false });
    const problems = homeAlarmDraftProblems(d, new Map(), o);
    expect(problems.some((p) => p.kind === 'gap' && p.text.startsWith('Shed buzzer'))).toBe(true);
  });

  it('list other people’s devices by person and kind alone', () => {
    const people = {
      people: [
        {
          person: 'hp_joostbrookendaaa',
          name: 'Joost',
          ways: [
            { way: 'hw_joostphoneaaaaaa', kind: 'phone' },
            { way: 'hw_joostkeyaaaaaaaa', kind: 'passkey' },
          ],
        },
      ],
    } as never;
    const rows = homeAlarmWayRows(
      people,
      [{ way: 'hw_halltabletaaaaaa', name: 'Hall tablet', kind: 'browser' }],
      NEW,
      o,
    );
    expect(rows.map((r) => [r.label, r.chosen])).toEqual([
      ['Hall tablet', true],
      ['Joost · Phone', false],
    ]);
  });

  it('show on the setup’s card', () => {
    const view = homeAlarmSetupView(NEW, [], o);
    expect(view.partitions[0]?.settings.join(' ')).toContain('Panic button in the app: Without a sound');
  });
});
