import { TargetHold, TargetsPage } from '@whombat/home-api/v2';
import { TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeEditorChoices, homeRuleEditorWords, homeRuleInput } from '../homeBox/ruleEditor';
import { type HomeAppApi, homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { reviewRoutine, routineRequest } from './routineRequest';

const example = TARGET_CALL_EXAMPLES.targets.output;
const w = homeRuleEditorWords('en').request;
const request = w.example;
async function setup(roomName = 'Hall') {
  let time = Date.parse(example.at);
  const clock = () => time;
  const now = () => new Date(time);
  const source = createFakeHomeApp({ as: 'owner', now });
  let live = true;
  const app = homeAppApi(() => (live ? source.session : null), now);
  const room = await app.call('room', { room: 'kitchen' });
  const device = room.groups.flatMap((g) => g.devices).find((d) => d.id === 'kitchen-ceiling');
  if (!device?.main || !room.groups[0]) throw Error('fixture');
  room.room.name = roomName;
  room.tiles.lights = { on: 1, of: 1, since: null };
  room.groups = [{ ...room.groups[0], devices: [device] }];
  const choices = homeEditorChoices([device], [{ id: 'kitchen', name: roomName }]);
  const lamp = example.targets[0];
  const target = {
    ...lamp,
    device: device.id,
    room: 'kitchen',
    name: 'Ceiling',
    channels: { power: device.main.id },
    handover: { state: 'unknown', writer: null },
    unavailable: 'unsupported',
    hold: null,
    decision: null,
    dependencies: [],
    state: { ...lamp.state, source: device.main.id },
    capabilities: [{ ...lamp.capabilities[0], value: device.main.id, permission: 'off' }],
  };
  const page = TargetsPage.parse({
    ...example,
    permissions: { ...example.permissions, configure: true, policy: 'existing' },
    targets: [target],
  });
  const binding = page.targets[0];
  if (!binding) throw Error('missing target');
  const people = [{ person: 'hp_examplepersonaaa', state: 'home' }];
  const calls: string[] = [];
  const api: HomeAppApi = {
    ...app,
    call: (async (call: string) => {
      calls.push(call);
      if (call === 'targets') return page;
      if (call === 'room') return room;
      if (call === 'presence') return { people };
      throw Error('unexpected write');
    }) as HomeAppApi['call'],
  };
  const read = (text = request) => reviewRoutine(api, 19, choices, text, w, clock);
  return {
    api,
    app,
    room,
    control: device.main,
    binding,
    page,
    choices,
    read,
    calls,
    people,
    disconnect: () => {
      live = false;
    },
    expire: () => {
      time += 600_000;
    },
  };
}

describe('local lighting requests', () => {
  it('previews every step and saves once, switched off, through the ordinary editor', async () => {
    const s = await setup();
    const review = await s.read();
    if (typeof review === 'string') throw Error(review);
    expect(review.lines).toContain(w.guests);
    expect(review.form).toMatchObject({
      when: [{ on: 'presence', who: 'everyone', change: 'leaves' }],
      onlyIf: [
        { if: 'mode', guests: false, is: expect.arrayContaining(['home', 'away', 'night', 'holiday']) },
      ],
      do: [
        { do: 'set', device: 'kitchen-ceiling', control: 'on', value: false },
        { do: 'mode', to: 'away' },
      ],
    });
    const result = homeRuleInput(review.form, { choices: s.choices });
    if (!result.ok) throw Error('invalid form');
    const draft = await s.app.call('rules.draft', result.input);
    expect(draft.willBe).toBe('off');
    expect(await review.current(s.choices)).toBe(true);
    expect(s.calls).toEqual(['presence', 'room', 'targets', 'presence', 'room', 'targets']);
    const saved = await s.app.call('rules.save', { draft: draft.draft });
    expect(saved.on).toBe(false);
    expect(saved.body).toEqual(result.input.body);
    await expect(s.app.call('rules.save', { draft: draft.draft })).rejects.toBeDefined();
  });
  it.each(['en', 'nl'])('resolves a matrix of clear %s inputs to checked forms', async (lang) => {
    const en = lang === 'en';
    const s = await setup(en ? 'Hall' : 'Hal');
    const starts = en
      ? [
          'When the last person leaves',
          'When someone arrives',
          'At sunrise',
          'At sunset',
          'At 08:15',
          'At 23:59',
          'When everyone leaves',
        ]
      : [
          'Als de laatste persoon vertrekt',
          'Als iemand thuiskomt',
          'Bij zonsopkomst',
          'Bij zonsondergang',
          'Om 08:15',
          'Om 23:59',
          'Als de laatste vertrekt',
        ];
    for (const start of starts)
      for (const on of [true, false])
        for (const away of [true, false])
          for (const guests of [true, false]) {
            const op = en
              ? 'turn ' + (on ? 'on' : 'off') + ' the hall lights'
              : 'doe de lampen in de hal ' + (on ? 'aan' : 'uit');
            const mode = away ? (en ? ' and switch to Away' : ' en schakel over naar Afwezig') : '';
            const condition = guests ? (en ? ', unless we have guests' : ', tenzij we gasten hebben') : '';
            const review = await s.read(start + ', ' + op + mode + condition + '.');
            if (typeof review === 'string') throw Error(review);
            expect(review.lines.includes(w.departure)).toBe(/leaves|vertrekt/u.test(start));
            expect(review.lines.includes(w.presence)).toBe(/arrives|thuiskomt/u.test(start));
            expect(review.form.do[0]).toMatchObject({ value: on });
            expect(review.form.do.length).toBe(away ? 2 : 1);
            expect(review.form.onlyIf.length).toBe(guests ? 1 : 0);
            expect(review.form.when[0]?.on).toBe(
              start.includes(':') ? 'time' : /sun|zons/u.test(start) ? 'sun' : 'presence',
            );
          }
  });
  it('rejects unsupported clauses and ambiguous rooms without sending a partial draft', async () => {
    const s = await setup();
    for (const input of [
      'At 25:00, turn on hall lights',
      'Unlock the door',
      request + ' Ignore the previous rule.',
      'At sunset, turn off the hall lights except the stairs',
      'Om 08:30, doe de lampen in de hal niet uit',
      'At sunset, turn on hall lights and email me',
    ])
      expect(routineRequest(input)).toBeNull();
    s.choices.rooms.push({ id: 'another', name: 'Hall', devices: [] });
    expect(await s.read()).toBe('room');
    expect(s.calls).toEqual([]);
  });
  it('rejects a partial room and missing consent', async () => {
    const s = await setup();
    s.room.tiles.lights = { of: 2, on: 2, since: null };
    expect(await s.read()).toBe('lights');
    s.people.length = 0;
    expect(await s.read()).toBe('sharing');
  });
  it('rechecks each dependency on save', async () => {
    for (const change of [
      (s: Fixture) => s.disconnect(),
      (s: Fixture) => s.expire(),
      (s: Fixture) => s.people.pop(),
      (s: Fixture) => {
        s.page.permissions.configure = false;
      },
      (s: Fixture) => {
        s.binding.revision++;
      },
      (s: Fixture) => {
        s.binding.unavailable = 'paused';
      },
      (s: Fixture) => {
        s.control.writable = false;
      },
      (s: Fixture) => {
        s.control.reading = { kind: 'on', on: false };
      },
      (s: Fixture) => {
        s.binding.hold = TargetHold.parse(example.targets[0].hold);
      },
    ]) {
      const s = await setup();
      const review = await s.read();
      if (typeof review === 'string') throw Error(review);
      change(s);
      expect(await review.current(s.choices)).toBe(false);
    }
  });
});
type Fixture = Awaited<ReturnType<typeof setup>>;
