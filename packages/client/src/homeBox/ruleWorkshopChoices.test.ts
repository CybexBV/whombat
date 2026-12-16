import { EventSourceRow, HelperRow } from '@whombat/home-api/v2';
import { WORKSHOP_EXAMPLES, WORKSHOP_IDS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeAppApi } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import {
  type HomeEditorChoices,
  type HomeRuleForm,
  homeBlankTest,
  homeEditorChoices,
  homeEditorRooms,
  homeNewRuleForm,
  homeRuleChoicesIn,
  homeRuleEditorWords,
  homeRuleEventNote,
  homeRuleInput,
  homeRuleWorkshopReach,
  homeRuleWorkshopValues,
  homeSceneInput,
  homeSceneSetsNow,
  homeStateLabel,
  homeTestChoices,
  homeValueLabelOf,
} from './ruleEditor';

const w = homeRuleEditorWords('en');
const helperRows = WORKSHOP_EXAMPLES.helpers.output.helpers.map((h) => HelperRow.parse(h));
const sourceRows = WORKSHOP_EXAMPLES.sources.output.sources.map((s) => EventSourceRow.parse(s));
const values = homeRuleWorkshopValues(helperRows, sourceRows);

async function base(): Promise<HomeEditorChoices> {
  const app = createFakeHomeApp({ as: 'owner' });
  const api = homeAppApi(() => app.session);
  const devices = (await api.call('devices', { limit: 200 })).rows;
  const rooms = (await api.call('overview', {})).floors.flatMap((f) => f.rooms);
  return homeEditorChoices(devices, rooms);
}

const ids = (choices: HomeEditorChoices, use: 'when' | 'read' | 'set') =>
  homeEditorRooms(choices, use)
    .filter((r) => r.id?.startsWith('~'))
    .flatMap((r) => r.devices.flatMap((d) => d.values.map((v) => v.id)));

const rule = (patch: Partial<HomeRuleForm>): HomeRuleForm => ({
  ...homeNewRuleForm(),
  name: 'Hall',
  ...patch,
});

describe('when the automation editor reads helpers and events', () => {
  it('reads them only for an owner or admin, live at home or over the box’s own Link, from 2.21', () => {
    const at = { role: 'owner', minor: 21, route: 'home_network' } as const;
    expect(homeRuleWorkshopReach(at)).toBe('read');
    expect(homeRuleWorkshopReach({ ...at, role: 'admin', route: 'own_link' })).toBe('read');
    expect(homeRuleWorkshopReach({ ...at, route: 'whombat' })).toBe('none');
    expect(homeRuleWorkshopReach({ ...at, role: 'member' })).toBe('none');
    expect(homeRuleWorkshopReach({ ...at, role: null })).toBe('none');
    expect(homeRuleWorkshopReach({ ...at, minor: 20 })).toBe('none');
    // Away for a moment: what was read stays, nothing is asked.
    expect(homeRuleWorkshopReach({ ...at, route: null })).toBe('keep');
  });
});

describe('what the editor keeps of them', () => {
  it('keeps names, value ids and shapes, never a text, a preset’s text or an unexposed field', () => {
    const kept = JSON.stringify(values);
    expect(kept).not.toContain('The cleaner comes today');
    expect(kept).not.toContain('event.washer-power');
    expect(kept).not.toContain('POST');
    expect(values.helpers.map((h) => h.value)).toEqual([
      'helper.hall-timer',
      'helper.school-run',
      'helper.house-note',
      'helper.downstairs-temperature',
    ]);
    expect(values.sources.find((s) => s.value === 'event.doorbell')?.fields).toEqual([
      { value: 'event.doorbell-button', name: 'Button', reads: { kind: 'state', states: ['front', 'back'] } },
    ]);
  });
});

describe('the automation editor’s choices', () => {
  it('is the home’s own without helpers or events', async () => {
    const home = await base();
    expect(homeRuleChoicesIn(home, null, w)).toBe(home);
  });

  it('offers helpers and events after the rooms, each where a part may use it', async () => {
    const home = await base();
    const choices = homeRuleChoicesIn(home, values, w);
    // A start reads every helper, every source and its exposed fields.
    expect(ids(choices, 'when')).toEqual([
      'helper.hall-timer',
      'helper.school-run',
      'helper.house-note',
      'helper.downstairs-temperature',
      'event.doorbell',
      'event.doorbell-button',
      'event.washer',
      'event.family-calendar',
    ]);
    // A condition doesn't read a webhook’s or message’s own value: it is `received` only while its run starts.
    expect(ids(choices, 'read')).not.toContain('event.doorbell');
    expect(ids(choices, 'read')).not.toContain('event.washer');
    expect(ids(choices, 'read')).toContain('event.family-calendar');
    expect(ids(choices, 'read')).toContain('event.doorbell-button');
    // A step sets only a helper a rule may set; nothing sets an event, a schedule or a derived value.
    expect(ids(choices, 'set')).toEqual(['helper.hall-timer', 'helper.house-note']);
    // The rooms stay the home's: a routine request or a scene never sees them.
    expect(choices.rooms).toBe(home.rooms);
    expect(homeSceneSetsNow(choices, null)).toEqual(homeSceneSetsNow(home, null));
  });

  it('tests a helper by what it reads, with its own words', async () => {
    const choices = homeRuleChoicesIn(await base(), values, w);
    const timer = choices.value('helper.hall-timer');
    if (!timer) throw new Error('no timer');
    expect(homeTestChoices(timer, w).map((c) => c.key)).toEqual(['state']);
    expect(homeStateLabel(timer, 'idle')).toBe(w.workshop.timer.idle);
    expect(homeBlankTest(choices.value('event.doorbell') ?? timer)).toEqual({
      is: 'state',
      states: ['received'],
    });
    const temperature = choices.value('helper.downstairs-temperature');
    expect(temperature && homeTestChoices(temperature, w).map((c) => c.key)).toEqual(['above', 'below']);
  });

  it('drafts a start on a timer running out and a step that starts it again', async () => {
    const choices = homeRuleChoicesIn(await base(), values, w);
    const form = rule({
      when: [
        {
          on: 'value',
          value: 'helper.hall-timer',
          test: { is: 'state', states: ['finished'] },
          forSeconds: null,
        },
      ],
      do: [{ do: 'set', device: 'helper', control: 'hall-timer', value: 'active' }],
    });
    const out = homeRuleInput(form, { choices });
    expect(out.ok && out.input.body).toMatchObject({
      when: [{ on: 'value', value: 'helper.hall-timer' }],
      do: [{ do: 'set', device: 'helper', control: 'hall-timer', value: 'active' }],
    });
    // Running out is the timer’s own: no step sets it.
    const finished = homeRuleInput(rule({ ...form, do: [{ ...form.do[0], value: 'finished' } as never] }), {
      choices,
    });
    expect(!finished.ok && finished.problems).toEqual([{ at: 'do.0', why: 'out_of_range' }]);
  });

  it('never waits for an event to last, and never sets one', () => {
    const held = homeRuleInput(
      rule({
        when: [
          {
            on: 'value',
            value: 'event.doorbell',
            test: { is: 'state', states: ['received'] },
            forSeconds: 60,
          },
        ],
        do: [{ do: 'set', device: 'event', control: 'doorbell', value: 'received' }],
      }),
    );
    expect(!held.ok && held.problems).toEqual([
      { at: 'when.0', why: 'event_hold' },
      { at: 'do.0', why: 'read_only' },
    ]);
  });

  it('keeps a helper or event the editor can’t list, as it is', async () => {
    const home = await base();
    const form = rule({
      when: [
        {
          on: 'value',
          value: 'event.doorbell',
          test: { is: 'state', states: ['received'] },
          forSeconds: null,
        },
      ],
      onlyIf: [{ if: 'value', value: 'helper.school-run', test: { is: 'on', on: true } }],
      do: [{ do: 'set', device: 'helper', control: 'hall-timer', value: 'active' }],
    });
    const out = homeRuleInput(form, { choices: home });
    expect(out.ok && out.input.body).toMatchObject({
      when: [{ on: 'value', value: 'event.doorbell' }],
      onlyIf: [{ if: 'value', value: 'helper.school-run', test: { is: 'on', on: true } }],
      do: [{ do: 'set', device: 'helper', control: 'hall-timer', value: 'active' }],
    });
    expect(homeValueLabelOf('helper.hall-timer', home, w)).toContain('hall-timer');
    expect(homeValueLabelOf('event.doorbell', home, w)).toContain('doorbell');
    expect(homeValueLabelOf('kitchen-gone.level', home, w)).toBeNull();
  });

  it('keeps helpers and events out of a scene', async () => {
    const out = homeSceneInput(
      { name: 'Dinner', room: null, sets: [{ device: 'helper', control: 'hall-timer', value: 'active' }] },
      { choices: homeRuleChoicesIn(await base(), values, w) },
    );
    expect(!out.ok && out.problems).toEqual([{ at: 'sets.0', why: 'not_for_scenes' }]);
  });
});

describe('the note beside an event', () => {
  it('says when the owner hasn’t let this automation hear it, or nobody may', () => {
    const doorbell = 'event.doorbell-button';
    expect(homeRuleEventNote(doorbell, values, WORKSHOP_IDS.doorbellRule)).toBeNull();
    expect(homeRuleEventNote(doorbell, values, null)?.note).toBe('new');
    expect(homeRuleEventNote(doorbell, values, WORKSHOP_IDS.landingRule)?.note).toBe('not_permitted');
    expect(homeRuleEventNote('event.family-calendar', values, WORKSHOP_IDS.landingRule)?.note).toBe('off');
    expect(homeRuleEventNote('helper.hall-timer', values, null)).toBeNull();
    expect(homeRuleEventNote(doorbell, null, null)).toBeNull();
  });
});
