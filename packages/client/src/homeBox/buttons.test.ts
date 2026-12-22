/**
 * Buttons and switching a room off in the automation form (Home API 2.54): what an automation has goes back exactly as
 * it came, what the Home box doesn't list any more is kept and said, and an older Home box is offered none of it.
 */

import type { RuleBody } from '@whombat/home-api/v2';
import { CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  HOME_BUTTON_FIND_START,
  type HomeButtonRow,
  homeButtonChoices,
  homeButtonFindAnswered,
  homeButtonFindHeard,
  homeButtonLabel,
  homeButtonOtherRules,
  homeHeardRows,
  homePressChoices,
  homePressOfKey,
  homePressText,
  homeRoomOffNow,
  homeRoomOffRows,
  homeStartsShareAPush,
  homeWhenFromHeard,
  homeWhenWithButton,
} from './buttons';
import { homeRuleEditorWords } from './ruleEditor';
import {
  type HomeEditorChoices,
  type HomeRuleForm,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankWhen,
  homeEditorChoices,
  homeRuleFormOf,
  homeRuleInput,
  homeRuleKinds,
} from './ruleForm';
import { homeRuleProblemNote, homeRunLine } from './rules';

const E = homeRuleEditorWords('en');
const ROOMS = [
  { id: 'study', name: 'Study' },
  { id: 'hall', name: 'Hall' },
];
const [keypad, remote] = structuredClone(CALL_EXAMPLES.buttons.output.buttons) as unknown as [
  HomeButtonRow,
  HomeButtonRow,
];
/** The whole study off with one long push. */
const STUDY_OFF = {
  kind: 'steps',
  when: [{ on: 'button', button: remote.button, press: { is: 'long' } }],
  onlyIf: [],
  do: [{ do: 'room_off', room: 'study', what: 'lights_and_devices' }],
  until: null,
} as const;
const choices: HomeEditorChoices = {
  ...homeEditorChoices([], ROOMS),
  allRooms: ROOMS,
  buttons: homeButtonChoices([keypad, remote], ROOMS),
};
const NOW = { choices, minor: 54 };

const formOf = (body: unknown) =>
  homeRuleFormOf({ name: 'Study off', body: body as RuleBody, takesOver: [] }) as HomeRuleForm;
const withWhen = (...when: HomeWhenForm[]): HomeRuleForm => ({ ...formOf(STUDY_OFF), when });
const start = (press: unknown, button = remote.button): HomeWhenForm =>
  ({ on: 'button', button, press }) as HomeWhenForm;
const whys = (form: HomeRuleForm, options: Parameters<typeof homeRuleInput>[1] = NOW) => {
  const out = homeRuleInput(form, options);
  return out.ok ? [] : out.problems.map((p) => `${p.at} ${p.why}`);
};

describe('the form', () => {
  it('gives an automation with a button and a room-off step back exactly as it was', () => {
    const body = {
      ...STUDY_OFF,
      when: [
        ...STUDY_OFF.when,
        {
          on: 'button',
          button: { ...keypad.button, address: '6/1/9' },
          press: { is: 'scene', number: 7 },
          replies: true,
        },
        { on: 'button', button: remote.button, press: { is: 'other', word: 'shake' } },
      ],
      until: {
        when: { on: 'button', button: remote.button, press: { is: 'short' } },
        do: [{ do: 'room_off', room: 'hall', what: 'lights' }],
      },
    };
    // Without the lists the Home box decides, so nothing is held back while they are read.
    const out = homeRuleInput(formOf(body), { minor: 54 });
    expect(out.ok && out.input.body).toEqual(body);
  });

  it('keeps a button and a room the Home box doesn’t list, says so, and asks for another', () => {
    const gone = { value: 'old-remote.button-1' };
    const form: HomeRuleForm = {
      ...withWhen(start({ is: 'long' }, gone)),
      do: [{ do: 'room_off', room: 'attic', what: 'lights' }],
    };
    expect(whys(form)).toEqual(['when.0 pick_button', 'do.0 pick_room']);
    expect(form.when[0]).toMatchObject({ button: gone, press: { is: 'long' } });
    expect(homeButtonLabel(gone, choices.buttons, E)).toBe(E.button.gone);
    expect(homePressChoices(null, { is: 'long' }, E).map((p) => p.key)).toEqual(['long']);
  });

  it('asks for a button, a press, a scene number and a room, and refuses the same start twice', () => {
    expect(whys({ ...withWhen(homeBlankWhen('button')), do: [homeBlankDo('room_off')] })).toEqual([
      'when.0 pick_button',
      'do.0 pick_room',
    ]);
    expect(whys(withWhen(start(null)))).toEqual(['when.0 pick_press']);
    for (const number of [null, 0, 65, 1.5])
      expect(whys(withWhen(start({ is: 'scene', number }, keypad.button)))).toEqual(['when.0 scene_number']);
    expect(whys(withWhen(start({ is: 'short' }), start({ is: 'long' }), start({ is: 'short' })))).toEqual([
      'when.2 same_press',
    ]);
  });

  it('offers both kinds from 2.54 only, and never sends one to an older Home box', () => {
    expect(homeRuleKinds(54).when.slice(0, 2)).toEqual(['value', 'button']);
    expect(homeRuleKinds(54).do.slice(0, 3)).toEqual(['set', 'scene', 'room_off']);
    expect(homeRuleKinds(53).when).not.toContain('button');
    expect(homeRuleKinds(53).do).not.toContain('room_off');
    expect(whys(formOf(STUDY_OFF), { choices, minor: 53 })).toEqual(['when.0 newer_home', 'do.0 newer_home']);
  });
});

describe('picking a button', () => {
  it('lists them by room in Rooms’ order, those without a room last', () => {
    const loose = { ...remote, button: { value: 'loose.button-1' }, room: null };
    const by = homeButtonChoices([loose, keypad, remote], ROOMS);
    expect(by.rooms.map((r) => [r.id, r.buttons.length])).toEqual([
      ['study', 1],
      ['hall', 1],
      [null, 1],
    ]);
  });

  it('keeps the press when the new button has it, and drops what belonged to the old one', () => {
    const before = { ...start({ is: 'long' }, { value: 'x.y' }), replies: true } as Extract<
      HomeWhenForm,
      { on: 'button' }
    >;
    expect(homeWhenWithButton(before, remote)).toEqual(start({ is: 'long' }));
    expect(homeWhenWithButton(before, keypad)).toEqual(start({ is: 'scene', number: 1 }, keypad.button));
    const same = { ...before, button: remote.button };
    expect(homeWhenWithButton(same, remote)).toBe(same);
  });

  it('says a scene by its number and name, and keeps the number when the kind is picked again', () => {
    expect(homePressText({ is: 'scene', number: 2 }, E, keypad)).toBe('scene 2, Film');
    expect(homePressText({ is: 'scene', number: 9 }, E, keypad)).toBe('scene 9');
    expect(homePressOfKey('scene', keypad, { is: 'scene', number: 9 })).toEqual({ is: 'scene', number: 9 });
    expect(homePressText({ is: 'other', word: 'double_shake' }, E)).toBe('double shake');
  });
});

describe('one push that counts twice', () => {
  it('sees “pushed down” with a short or long push of the same button, and nothing else', () => {
    const down = start({ is: 'press' }) as Extract<HomeWhenForm, { on: 'button' }>;
    expect(homeStartsShareAPush(down, [start({ is: 'long' })])).toBe(true);
    expect(homeStartsShareAPush(down, [start({ is: 'press' })])).toBe(false);
    expect(homeStartsShareAPush(down, [start({ is: 'long' }, keypad.button)])).toBe(false);
    expect(homeStartsShareAPush({ ...down, press: { is: 'short' } }, [start({ is: 'long' })])).toBe(false);
  });

  it('looks only into other automations of a button that has both', () => {
    const row = { ...remote, rules: ['hr_aaaaaaaaaaaaaaaa', 'hr_bbbbbbbbbbbbbbbb'] };
    expect(homeButtonOtherRules(row, { is: 'press' }, 'hr_aaaaaaaaaaaaaaaa')).toEqual([
      'hr_bbbbbbbbbbbbbbbb',
    ]);
    expect(homeButtonOtherRules({ ...row, presses: ['press'] }, { is: 'press' }, null)).toEqual([]);
    expect(homeButtonOtherRules(row, { is: 'double' }, null)).toEqual([]);
  });
});

describe('what Home heard', () => {
  const push = {
    what: 'button',
    at: '2026-12-22T16:10:04Z',
    button: remote,
    press: { is: 'short' },
  } as const;
  const unknown = { what: 'unknown_knx', at: '2026-12-22T16:10:09Z', address: '6/1/9', scene: 4 } as const;
  const find = 'bf_cccccccccccccccc';

  it('puts the newest first and counts a push told live and read again once', () => {
    const begun = homeButtonFindAnswered(HOME_BUTTON_FIND_START, {
      find,
      until: '2026-12-22T16:11:00Z',
      heard: [],
    });
    const live = homeButtonFindHeard(homeButtonFindHeard(begun, find, push), find, unknown);
    expect(live.heard).toEqual([unknown, push]);
    expect(homeButtonFindHeard(live, 'bf_dddddddddddddddd', push)).toBe(live);
    const again = homeButtonFindAnswered(live, { find, until: null, heard: [push] });
    expect(again).toMatchObject({ phase: 'ended', heard: [unknown, push] });
  });

  it('names a button with its room and press, and an address Home doesn’t know', () => {
    const [first, second] = homeHeardRows([unknown, push], ROOMS, E);
    expect(first).toMatchObject({ start: null, add: { address: '6/1/9', scene: 4 } });
    expect(first?.title).toContain('6/1/9');
    expect(second).toMatchObject({ title: remote.name, sub: 'Study · short push', add: null });
    expect(homeWhenFromHeard(push)).toEqual(start({ is: 'short' }));
  });
});

describe('what goes off with a room', () => {
  const off = structuredClone(CALL_EXAMPLES['rooms.off'].output) as never;

  it('counts a chosen device only when the step takes devices', () => {
    const chosen = structuredClone(off) as { rows: { device: string; goes: boolean }[] };
    for (const r of chosen.rows) if (r.device === 'study-screens') r.goes = true;
    expect(homeRoomOffNow(chosen as never, 'lights')?.names).toEqual(['Desk lamp']);
    expect(homeRoomOffNow(chosen as never, 'lights_and_devices')?.names).toEqual(['Desk lamp', 'Screens']);
  });

  it('says why one stays, and lets only a replaced one be chosen again', () => {
    const rows = homeRoomOffRows(off, E);
    expect(rows.devices.map((r) => [r.device, r.may, r.why])).toEqual([
      ['study-screens', true, null],
      ['study-router', false, E.room.stays.essential],
    ]);
  });
});

describe('an automation’s lines', () => {
  it('says which button was used, and that its room or button is gone', () => {
    const names = {
      device: () => 'Study remote',
      value: () => ({ name: 'Button 1', device: 'Study remote', unit: null }),
      room: () => null,
      roomOf: () => null,
    };
    const run = {
      run: 'hn_aaaaaaaaaaaaaaaa',
      at: '2026-12-22T16:10:04Z',
      because: { by: 'when', part: 'do', when: STUDY_OFF.when[0], reading: null },
      outcome: 'done',
      notMet: null,
    } as never;
    const o = { locale: 'en', now: new Date('2026-12-22T17:00:00Z'), timeZone: 'UTC', names };
    expect(homeRunLine(run, o).text).toBe('Ran at 16:10: Study remote · Button 1 was used.');
    for (const problem of [
      { problem: 'room_gone', room: 'study' },
      { problem: 'button_gone', value: 'study-remote.button-1' },
    ] as const)
      expect(homeRuleProblemNote({ problem, takesOver: [] })).toBeTruthy();
  });
});
