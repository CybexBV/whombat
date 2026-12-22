import type { KnxHeard, KnxMappedDevice, KnxMappedPoint } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  type KnxDevicesDraft,
  type KnxDevicesStatus,
  type KnxKind,
  knxDeviceGroups,
  knxDeviceState,
  knxDevicesSupported,
  knxDevicesWords,
  knxGateWord,
  knxSharedLines,
  knxTakenLines,
  knxTakenPoints,
} from './knxDevices';
import * as form from './knxDevicesForm';

const w = knxDevicesWords('en');
const blindMoves = [
  { point: 'move', dpt: '1.008', feedback: null, command: '2/0/4' },
  { point: 'stop', dpt: '1.007', feedback: null, command: '2/1/4' },
] as const;
const rooms = [
  { id: 'study', name: 'Study', floor: 'Upstairs' },
  { id: 'hall', name: 'Hall', floor: 'Downstairs' },
];
const at = '2026-12-22T15:58:10Z';
const lamp = {
  kind: 'light',
  device: 'hall-lamp',
  name: 'Hall lamp',
  room: 'hall',
  source: 'imported',
  editable: true,
  points: [
    {
      point: 'on',
      dpt: '1.001',
      feedback: '1/1/1',
      command: '1/0/1',
      control: 'enabled',
      proof: 'feedback',
      reading: { kind: 'on', on: true },
      since: at,
    },
  ],
} satisfies KnxMappedDevice;
const status = (...devices: KnxMappedDevice[]): KnxDevicesStatus => ({
  status: 'status',
  revision: 'ab'.repeat(16),
  interface: '10.100.0.2',
  tunnel: 'connected',
  mapped: devices.length,
  imported: 1,
  devices,
  next: null,
});
const start = (...kinds: KnxKind[]): KnxDevicesDraft =>
  kinds.reduce((draft, kind) => form.addKnxDevice(draft, kind, w), {
    source: 'manual',
    base: null,
    rows: [],
  } as KnxDevicesDraft);
const check = (draft: KnxDevicesDraft, ...devices: KnxMappedDevice[]) =>
  form.checkKnxDevices(draft, rooms, status(...devices));
/** A named blind with its up/down and stop addresses. */
function blind() {
  let draft = form.editKnxDevice(start('blind'), 0, { name: ' Garden blind ', room: 'study' });
  draft = form.editKnxPoint(draft, 0, 'move', { command: '2/0/4' });
  return form.editKnxPoint(draft, 0, 'stop', { command: '2/1/4' });
}
const heard = (patch: Partial<KnxHeard>): KnxHeard => ({
  address: '6/1/9',
  from: '1.1.42',
  at,
  times: 1,
  size: 'byte',
  raw: 1,
  device: null,
  ...patch,
});

describe('the KNX device form', () => {
  it('starts each kind with the parts it needs and offers only the rest of that kind', () => {
    expect(start('blind').rows[0]?.points.map((p) => p.point)).toEqual(['move', 'stop']);
    expect(form.knxMorePoints(start('blind').rows[0] as never)).toEqual(['position', 'slats']);
    expect(start('sensor').rows[0]?.points).toEqual([]);
    expect(form.knxPointFields('move')).toEqual(['command']);
    expect(form.knxPointFields('temperature')).toEqual(['feedback']);
    expect(form.knxCanRemovePoint('valve')).toBe(false);
    const sorted = form.addKnxPoint(form.addKnxPoint(start('blind'), 0, 'slats'), 0, 'position');
    expect(sorted.rows[0]?.points.map((p) => p.point)).toEqual(['move', 'stop', 'position', 'slats']);
  });

  it('sends a trimmed blind, and leaves out a part nobody filled in', () => {
    const { change, issues } = check(form.addKnxPoint(blind(), 0, 'position'));
    expect(issues).toEqual([]);
    expect(change).toEqual({
      kind: 'add',
      source: 'manual',
      devices: [
        {
          kind: 'blind',
          name: 'Garden blind',
          room: 'study',
          points: [
            { point: 'move', dpt: '1.008', feedback: null, command: '2/0/4' },
            { point: 'stop', dpt: '1.007', feedback: null, command: '2/1/4' },
          ],
        },
      ],
    });
  });

  it('puts each problem at the field that solves it, one per field', () => {
    let draft = form.editKnxPoint(start('blind'), 0, 'move', { command: '2-0-4' });
    draft = form.editKnxPoint(form.addKnxPoint(draft, 0, 'position'), 0, 'position', { command: '1/1/1' });
    const { issues, change } = check(draft, lamp);
    expect(change).toBeNull();
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ at: null, field: 'name', why: 'name' }),
        expect.objectContaining({ at: 'move', field: 'command', why: 'address' }),
        expect.objectContaining({ at: 'stop', field: 'command', why: 'missing_command' }),
        expect.objectContaining({ at: 'position', field: 'feedback', why: 'missing_feedback' }),
        expect.objectContaining({ at: 'position', field: 'command', device: 'hall-lamp' }),
      ]),
    );
    expect(issues).toHaveLength(5);
    const clash = issues.find((issue) => issue.at === 'position' && issue.field === 'command');
    expect(form.knxIssueText(clash as never, { kind: 'blind' }, 'Hall lamp', w)).toContain(
      'Hall lamp reports',
    );
    const empty = check(form.editKnxDevice(start('sensor'), 0, { name: 'Roof' })).issues[0];
    expect(empty).toMatchObject({ why: 'missing_point', field: null });
    expect(form.knxIssueText(empty as never, { kind: 'sensor' }, null, w)).toContain(w.point.wind);
  });

  it('lets a wall button sit on a lamp’s own address and checks its scene numbers', () => {
    let draft = form.editKnxDevice(start('button'), 0, { name: 'Keypad' });
    draft = form.editKnxKey(draft, 0, 1, { address: '1/0/1', sends: 'switch' });
    draft = form.editKnxKey(form.addKnxKey(draft, 0, w), 0, 2, { sends: 'scene', address: '6/1/1' });
    const scenes = (...numbers: string[]) =>
      check(
        form.editKnxKey(draft, 0, 2, { scenes: numbers.map((number) => ({ number, name: `S${number}` })) }),
        lamp,
      );
    expect(scenes('0').issues).toMatchObject([{ at: 2, field: 'scenes', why: 'scene_number' }]);
    expect(scenes('3', '3').issues).toMatchObject([{ why: 'scene_twice' }]);
    expect(scenes('1', '64').change).toMatchObject({
      devices: [
        {
          keys: [
            { key: 1, sends: 'switch' },
            { key: 2, dpt: '17.001', scenes: [{ number: 1 }, { number: 64 }] },
          ],
        },
      ],
    });
    // Taking the first key away keeps the second key's place, and its own values in Home with it.
    const without = form.addKnxKey(form.removeKnxKey(draft, 0, 1), 0, w);
    expect(without.rows[0]?.keys.map((k) => k.key)).toEqual([2, 1]);
  });

  it('changes a device without meeting itself, and says which points must be checked again', () => {
    const draft: KnxDevicesDraft = { source: 'manual', base: lamp, rows: [form.knxRowOf(lamp)] };
    const same = check(draft, lamp).change;
    expect(same).toMatchObject({ kind: 'change', device: 'hall-lamp' });
    if (same?.kind !== 'change') throw new Error('Expected a change');
    expect(form.knxCheckAgain(lamp, same.to)).toEqual([]);
    const moved = check(form.editKnxPoint(draft, 0, 'on', { command: '1/0/9' }), lamp).change;
    if (moved?.kind !== 'change') throw new Error('Expected a change');
    expect(form.knxCheckAgain(lamp, moved.to)).toEqual(['on']);
    // Up/down and stop are approved as one, together with the position that shows they work.
    const works = (point: { control: 'enabled'; proof: 'position' | 'feedback' }) => ({
      ...point,
      reading: null,
      since: null,
    });
    const moves = blindMoves.map((p) => ({ ...p, ...works({ control: 'enabled', proof: 'position' }) }));
    const position = {
      point: 'position' as const,
      dpt: '5.001',
      feedback: '2/4/4',
      command: '2/3/4',
      ...works({ control: 'enabled', proof: 'feedback' }),
    };
    const before: KnxMappedDevice = { ...lamp, kind: 'blind', points: [...moves, position] };
    const to = (feedback: string, stop: string) => ({
      kind: 'blind' as const,
      name: 'B',
      room: null,
      points: [
        { ...blindMoves[0], command: '2/0/4' },
        { ...blindMoves[1], command: stop },
        { point: 'position' as const, dpt: '5.001', feedback, command: '2/3/4' },
      ],
    });
    expect(form.knxCheckAgain(before, to('2/4/4', '2/1/4'))).toEqual([]);
    expect(form.knxCheckAgain(before, to('2/4/4', '2/1/9'))).toEqual(['move', 'stop']);
    expect(form.knxCheckAgain(before, to('2/4/9', '2/1/4'))).toEqual(['move', 'stop', 'position']);
    expect(form.togetherKnxPoints(['move', 'stop', 'position'], 'stop', false)).toEqual(['position']);
  });
});

describe('finding an address', () => {
  const groups = [
    { address: '2/0/4', name: 'Garden', dpt: '1.001', under: ['Blinds', 'Up and down'], repeated: false },
    { address: '2/4/4', name: 'Garden', dpt: '5.001', under: ['Blinds', 'Position'], repeated: false },
    { address: '9/0/1', name: null, dpt: '9.001', under: [], repeated: false },
  ];

  it('shows the project’s groups that fit, searches their folders too and takes the type along', () => {
    const [row] = blind().rows;
    const fits = form.knxFieldGroups(groups, row, 'move');
    expect(fits.map((g) => g.address)).toEqual(['2/0/4']);
    expect(form.searchKnxGroups(groups, 'garden pos').map((g) => g.address)).toEqual(['2/4/4']);
    expect(form.knxFirstSearch(groups, 'Garden')).toBe('Garden');
    expect(form.knxFirstSearch(groups, 'Roof')).toBe('');
    const picked = form.pickKnxAddress(
      blind(),
      { index: 0, at: 'move', field: 'command' },
      groups[0] as never,
      w,
    );
    expect(picked.rows[0]?.points[0]).toMatchObject({ command: '2/0/4', dpt: '1.001' });
  });

  it('knows what a telegram’s size can be, and adds the scene number it heard', () => {
    const [row] = blind().rows;
    expect(form.knxHeardFits(heard({}), row, 'move')).toBe(false);
    expect(form.knxHeardFits(heard({ size: 'bits' }), row, 'move')).toBe(true);
    let draft = form.editKnxKey(start('button'), 0, 1, { sends: 'scene' });
    const place = { index: 0, at: 1, field: 'address' } as const;
    // Bit 7 asks the actuator to learn; the number stays the same.
    for (const raw of [1, 129, 5])
      draft = form.pickKnxAddress(draft, place, { address: '6/1/9', heard: heard({ raw }) }, w);
    expect(draft.rows[0]?.keys[0]).toMatchObject({
      address: '6/1/9',
      scenes: [
        { number: '2', name: 'Scene 2' },
        { number: '6', name: 'Scene 6' },
      ],
    });
    const power = form.addKnxPoint(start('sensor'), 0, 'power');
    const sized = form.pickKnxAddress(
      power,
      { index: 0, at: 'power', field: 'feedback' },
      { address: '7/1/1', heard: heard({ size: 'two_bytes', raw: null }) },
      w,
    );
    expect(sized.rows[0]?.points[0]?.dpt).toBe('9.024');
  });
});

describe('what the list says', () => {
  it('shows what needs a person first, and never lets a plain reading hide it', () => {
    const [on] = lamp.points;
    if (!on) throw new Error('Missing point');
    const device = (...controls: KnxMappedPoint['control'][]) =>
      ({ ...lamp, points: controls.map((control) => ({ ...on, control })) }) as KnxMappedDevice;
    expect(knxDeviceState(device('read_only', 'enabled'))).toBe('enabled');
    expect(knxDeviceState(device('enabled', 'verified', 'waiting'))).toBe('waiting');
    expect(knxDeviceState(device('read_only'))).toBe('read_only');
  });

  it('finds a device by name, room or address, and names the others on an address', () => {
    const state = { status: status(lamp), rooms };
    expect(knxDeviceGroups(state, 'hall', w)).toMatchObject([
      { title: 'Hall', devices: [{ device: 'hall-lamp' }] },
    ]);
    expect(knxDeviceGroups(state, '1/0', w)).toHaveLength(1);
    expect(knxDeviceGroups(state, 'attic', w)).toEqual([]);
    const use = {
      index: 0,
      at: 1,
      address: '1/0/1',
      effect: 'drives',
      devices: ['hall-lamp'],
      more: 2,
    } as const;
    const [line] = knxSharedLines([{ ...use, devices: [...use.devices] }], state.status, w);
    expect(line?.text).toBe('1/0/1 also sets Hall lamp and 2 more. They act together.');
  });

  it('says that a second device on an address Home already sets can only listen, and why', () => {
    const [on] = lamp.points;
    if (!on) throw new Error('Missing point');
    const twin: KnxMappedDevice = {
      ...lamp,
      device: 'twin',
      name: 'Twin',
      points: [{ ...on, feedback: '1/1/2', control: 'verified' }],
    };
    const both = status(lamp, twin);
    const taken = knxTakenPoints(both, twin);
    expect(taken).toEqual([{ point: 'on', address: '1/0/1', by: 'hall-lamp' }]);
    expect(knxDeviceState(twin, taken)).toBe('read_only');
    expect(knxTakenLines(taken, both, w)[0]).toContain('Hall lamp');
    expect(knxTakenPoints(both, lamp)).toEqual([]);
    const use = {
      index: 0,
      at: 'on',
      address: '1/0/1',
      effect: 'drives',
      devices: ['hall-lamp'],
      more: 0,
    } as const;
    const line = (at: 'on' | 1) =>
      knxSharedLines([{ ...use, at, devices: [...use.devices] }], both, w)[0]?.text;
    expect(line('on')).toContain('only listens');
    expect(line(1)).toContain('act together.');
  });

  it('starts a wall button from what was heard, and sends a gate to its own page from 2.55', () => {
    const scene = form.knxButtonDraft({ address: '6/1/9', scene: 4 }, 'manual', w).rows[0]?.keys[0];
    expect(scene).toMatchObject({
      sends: 'scene',
      address: '6/1/9',
      scenes: [{ number: '4', name: 'Scene 4' }],
    });
    const push = form.knxButtonDraft({ address: '6/1/9', scene: null }, 'manual', w).rows[0]?.keys[0];
    expect(push).toMatchObject({ sends: 'press', address: '6/1/9' });
    expect(knxGateWord(54, w)).toBe(w.gate);
    expect(knxGateWord(55, w)).toBe(w.gateDoors);
  });

  it('is for an owner or admin of a box at 2.53', () => {
    expect(knxDevicesSupported({ major: 2, minor: 53 }, 'admin')).toBe(true);
    expect(knxDevicesSupported({ major: 2, minor: 52 }, 'owner')).toBe(false);
    expect(knxDevicesSupported({ major: 2, minor: 60 }, 'member')).toBe(false);
  });
});
