import {
  HA_ALARM_ARMED_STATES,
  HOUSE_ALLOWLIST_REFUSAL_CODES,
  HOUSE_HA_CHANGE_CODES,
  HOUSE_HA_REASON_CODES,
  houseStateWords,
} from '@whombat/core';
import { HOUSE_HA_AUTOMATIONS_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { houseAlarmWords } from '../house/alarm';
import { ApiError } from '../http/errors';
import {
  houseHaAutomationsAvailable,
  houseHaAutomationsRefusal,
  houseHaAutomationsText,
  houseHaFix,
} from './index';

const SUMMARY = {
  triggers: [
    { kind: 'sun' as const, event: 'sunset' as const, offsetMinutes: -30 },
    { kind: 'state' as const, targetName: 'Hall motion', to: 'on', forSeconds: 120 },
    { kind: 'helper' as const, helperName: 'Guest mode', change: 'mode' as const, to: true },
  ],
  conditions: [
    { kind: 'time' as const, after: '18:00', before: '23:00', days: [1, 5] },
    { kind: 'numeric' as const, targetName: 'Outdoor temperature', below: 12.5 },
  ],
  steps: [
    {
      kind: 'capability' as const,
      targetName: 'Reading lamp',
      command: { kind: 'turn_on' as const, brightness: 40 },
    },
    { kind: 'wait' as const, seconds: 300 },
    { kind: 'helper' as const, helperName: 'Hall timer', operation: { op: 'timer_cancel' as const } },
  ],
  helperCurrent: { kind: 'number' as const, value: 21.5, unit: '°C' },
};

describe('house Home Assistant automations in the apps', () => {
  it('is there only for the owner on a box that knows it', () => {
    const now = { major: SESSION_PROTOCOL.major, minor: HOUSE_HA_AUTOMATIONS_MINOR };
    const older = { major: SESSION_PROTOCOL.major, minor: HOUSE_HA_AUTOMATIONS_MINOR - 1 };
    expect(houseHaAutomationsAvailable({ protocol: now, owner: true })).toBe(true);
    expect(houseHaAutomationsAvailable({ protocol: now, owner: false })).toBe(false);
    expect(houseHaAutomationsAvailable({ protocol: older, owner: true })).toBe(false);
  });

  it('reads a refusal’s code and phrases it', () => {
    const err = new ApiError(
      409,
      'conflict',
      'Refused',
      { error: { code: 'conflict', message: 'Refused', details: { code: 'still_on' } } },
      'house.haAutomations.remove',
      {},
      { code: 'still_on' },
    );
    expect(houseHaAutomationsRefusal(err)).toBe('still_on');
    const en = houseHaAutomationsText('en');
    const nl = houseHaAutomationsText('nl');
    expect(en.refusalText(err)).toBe(en.errors.still_on);
    expect(nl.refusalText(err)).toBe(nl.errors.still_on);
    expect(en.refusalText(new Error('boom'))).toBe(en.errors.failed);
  });

  it('names the device or scene a refusal is about', () => {
    const refused = (details: Record<string, unknown>) =>
      new ApiError(409, 'conflict', 'Refused', undefined, 'house.haAutomations.setEnabled', {}, details);
    for (const locale of ['en', 'nl']) {
      const t = houseHaAutomationsText(locale);
      for (const why of ['look_only', 'read_only', 'gone']) {
        const text = t.refusalText(refused({ code: 'device_not_writable', deviceName: 'Porch light', why }));
        expect(text, `${locale} ${why}`).toContain('“Porch light”');
      }
      expect(t.refusalText(refused({ code: 'device_not_writable', deviceName: null, why: 'gone' }))).toBe(
        t.refusals.goneUnnamed,
      );
      expect(t.refusalText(refused({ code: 'uses_scene', sceneName: 'Evening' }))).toContain('“Evening”');
      expect(t.refusalText(refused({ code: 'uses_scene' }))).toBe(t.errors.uses_scene);
    }
  });

  it('phrases every reason, change and allowlist code in English and Dutch', () => {
    for (const locale of ['en', 'nl']) {
      const t = houseHaAutomationsText(locale);
      for (const code of HOUSE_HA_REASON_CODES) expect(t.reasonText({ code }), code).not.toContain('houseHa');
      for (const code of HOUSE_HA_CHANGE_CODES) expect(t.changeText({ code }), code).not.toContain('houseHa');
      for (const code of HOUSE_ALLOWLIST_REFUSAL_CODES)
        expect(t.allowlistText(code), code).not.toContain('houseHa');
    }
    const en = houseHaAutomationsText('en');
    // An allowlist refusal names the exact rule, not the general reason.
    expect(en.reasonText({ code: 'allowlist_refused', allowlistCode: 'unlock_not_allowed' })).toBe(
      en.allowlist.unlock_not_allowed,
    );
  });

  it('names what keeps using a copied helper and the phone settings left out, and warns when nothing runs an automation', () => {
    for (const locale of ['en', 'nl']) {
      const t = houseHaAutomationsText(locale);
      const named = t.changeText({ code: 'helper_copied', names: ['Guest unlock', 'Night lock'] });
      expect(named).toContain('Guest unlock');
      expect(named).toContain('Night lock');
      expect(named).not.toMatch(/\{\w+\}/);
      expect(t.changeText({ code: 'helper_copied' })).toBe(t.changes.helper_copied);
      const phone = t.changeText({ code: 'notify_detail_omitted', names: ['tag', 'group'] });
      expect(phone).toContain('“tag”');
      expect(phone).toContain('“group”');
      expect(phone).not.toMatch(/\{\w+\}/);
      expect(t.changeText({ code: 'notify_detail_omitted' })).toBe(t.changes.notify_detail_omitted);
      const lockChange = t.changeText({ code: 'scene_locks_to_steps', names: ['Front door'] });
      expect(lockChange).toContain('“Front door”');
      expect(lockChange).not.toMatch(/\{\w+\}/);
      expect(t.changeText({ code: 'scene_locks_to_steps' })).toBe(t.changes.scene_locks_to_steps);
      expect(t.nothingRunsIt).toContain('Home Assistant');
    }
  });

  it('describes what an automation does with its names, numbers and times', () => {
    const en = houseHaAutomationsText('en').describeSummary(SUMMARY);
    expect(en.triggers).toHaveLength(3);
    expect(en.triggers[0]).toContain('30');
    expect(en.triggers[1]).toContain('Hall motion');
    expect(en.triggers[1]).toContain('2');
    expect(en.triggers[2]).toContain('Guest mode');
    expect(en.conditions[0]).toContain('18:00');
    expect(en.conditions[0]).toContain('23:00');
    expect(en.conditions[0]).toContain('Monday');
    expect(en.conditions[0]).toContain('Friday');
    expect(en.conditions[1]).toContain('12.5');
    expect(en.steps[0]).toContain('Reading lamp');
    expect(en.steps[0]).toContain('40');
    expect(en.steps[1]).toContain('5');
    expect(en.steps[2]).toContain('Hall timer');
    expect(en.helperNow).toContain('21.5');

    const nl = houseHaAutomationsText('nl').describeSummary(SUMMARY);
    expect(nl.conditions[0]).toContain('maandag');
    expect(nl.conditions[1]).toContain('12,5');
    expect(nl.helperNow).toContain('21,5');
    expect(nl.steps[0]).not.toBe(en.steps[0]);
    for (const line of [...nl.triggers, ...nl.conditions, ...nl.steps]) expect(line).not.toMatch(/\{\w+\}/);
  });

  it('says a device check turned round as that check, not as a check that fails', () => {
    const temp = { kind: 'numeric' as const, targetName: 'Outdoor temperature' };
    const summary = {
      triggers: [],
      conditions: [
        { kind: 'state' as const, targetName: 'Hall light', values: ['on'], negated: true },
        { ...temp, above: 20, negated: true },
        { ...temp, below: 5, negated: true },
        { ...temp, above: 5, below: 20, negated: true },
        { ...temp, above: 20 },
        { ...temp, below: 5 },
        { ...temp, above: 5, below: 20 },
      ],
      steps: [],
    };
    for (const locale of ['en', 'nl']) {
      const t = houseHaAutomationsText(locale);
      const [light, notAbove, notBelow, notBetween, above, below, between] =
        t.describeSummary(summary).conditions;
      expect(light).toContain('Hall light');
      expect(light).not.toBe(t.summary.condition.not(1));
      for (const [turned, plain] of [
        [notAbove, above],
        [notBelow, below],
        [notBetween, between],
      ]) {
        expect(turned).toContain('Outdoor temperature');
        expect(turned).not.toBe(plain);
      }
      expect(notAbove).toContain('20');
      expect(notBelow).toContain('5');
      for (const line of [light, notAbove, notBelow, notBetween]) expect(line).not.toMatch(/\{\w+\}/);
    }
  });

  it('indents the steps of branches, waits and loops under their head line', () => {
    const door = { kind: 'state' as const, targetName: 'Back door', values: ['open'] };
    const nested = {
      triggers: [],
      conditions: [],
      steps: [
        {
          kind: 'wait_for' as const,
          triggers: [{ kind: 'state' as const, targetName: 'Back door', to: 'closed' }],
          timeoutSeconds: 600,
          continueOnTimeout: true,
        },
        { kind: 'branch' as const, first: true, conditions: [{ kind: 'wait_timed_out' as const }, door] },
        { kind: 'notify' as const, depth: 1, message: 'The back door is still open' },
        { kind: 'otherwise' as const },
        { kind: 'repeat' as const, depth: 1, count: 3 },
        { kind: 'wait' as const, depth: 2, seconds: 60 },
        { kind: 'condition' as const, conditions: [{ kind: 'wait_timed_out' as const, negated: true }] },
        {
          kind: 'wait_for' as const,
          triggers: [],
          condition: door,
          timeoutSeconds: 3600,
          continueOnTimeout: false,
        },
      ],
    };
    for (const locale of ['en', 'nl']) {
      const t = houseHaAutomationsText(locale);
      const text = t.describeSummary(nested);
      expect(text.stepLines.map((l) => l.depth)).toEqual([0, 0, 1, 0, 1, 2, 0, 0]);
      expect(text.steps).toEqual(text.stepLines.map((l) => l.text));
      expect(text.steps[0]).toContain('Back door');
      expect(text.steps[0]).toContain('10');
      expect(text.steps[1]).toContain(t.summary.condition.waitTimedOut);
      expect(text.steps[1]).toContain('Back door');
      expect(text.steps[3]).toBe(t.summary.step.otherwise);
      expect(text.steps[4]).toContain('3');
      expect(text.steps[6]).toContain(t.summary.condition.waitCame);
      expect(text.steps[7]).toContain('Back door');
      expect(text.steps[7]).not.toBe(text.steps[0]);
      for (const line of text.steps) expect(line).not.toMatch(/\{\w+\}/);
    }
  });

  it('says when a schedule runs in words, never as its cron expression', () => {
    const schedule = (expr: string) => ({
      ...SUMMARY,
      triggers: [{ kind: 'schedule' as const, scheduleKind: 'cron' as const, expr }],
    });
    const [weekdays] = houseHaAutomationsText('en').describeSummary(schedule('30 6 * * 1,2,3,4,5')).triggers;
    expect(weekdays).toContain('weekday');
    expect(weekdays).toContain('06:30');
    const [nlDaily] = houseHaAutomationsText('nl').describeSummary(schedule('0 23 * * *')).triggers;
    expect(nlDaily).toContain('23:00');
    const [odd] = houseHaAutomationsText('en').describeSummary(schedule('*/10 6 * * *')).triggers;
    const [nlOdd] = houseHaAutomationsText('nl').describeSummary(schedule('*/10 6 * * *')).triggers;
    expect(odd).not.toContain('*/10');
    expect(nlOdd).not.toContain('*/10');
    expect(nlOdd).not.toBe(odd);
  });

  it('describes trigger ids, months, white colour, media controls, and new refusal reasons in EN and NL', () => {
    const extendedSummary = {
      triggers: [{ kind: 'state' as const, targetName: 'Front door', to: 'open', triggerId: 'door_opened' }],
      conditions: [
        { kind: 'trigger' as const, ids: ['door_opened'] },
        { kind: 'trigger' as const, ids: ['night_timer'], negated: true },
        { kind: 'time' as const, months: [10, 11, 12] },
        { kind: 'time' as const, months: [6, 7, 8], negated: true },
      ],
      steps: [
        {
          kind: 'capability' as const,
          targetName: 'Cove strip',
          command: { kind: 'turn_on' as const, rgb: [255, 80, 0] as [number, number, number], white: 190 },
        },
        {
          kind: 'capability' as const,
          targetName: 'Cove strip',
          command: { kind: 'set_color' as const, rgb: [20, 40, 200] as [number, number, number], white: 80 },
        },
        {
          kind: 'capability' as const,
          targetName: 'Living receiver',
          command: { kind: 'set_media' as const, source: 'TV' },
        },
        {
          kind: 'capability' as const,
          targetName: 'Living receiver',
          command: { kind: 'set_media' as const, volume: 45 },
        },
        {
          kind: 'capability' as const,
          targetName: 'Living receiver',
          command: { kind: 'set_media' as const, command: 'pause' as const },
        },
        {
          kind: 'capability' as const,
          targetName: 'Living receiver',
          command: { kind: 'set_media' as const, command: 'mute' as const },
        },
        {
          kind: 'capability' as const,
          targetName: 'Living receiver',
          command: { kind: 'set_media' as const, command: 'unmute' as const },
        },
      ],
    };

    for (const [locale, month] of [
      ['en', 'October'],
      ['nl', 'oktober'],
    ] as const) {
      const t = houseHaAutomationsText(locale);
      const out = t.describeSummary(extendedSummary);
      // A trigger never shows its id; “started by” says that trigger's own words.
      expect(out.triggers[0]).toContain('Front door');
      expect(out.triggers[0]).not.toContain('door_opened');
      expect(out.conditions[0]).toContain(`“${out.triggers[0]}”`);
      expect(out.conditions[0]).not.toContain('door_opened');
      expect(out.conditions[1]).toContain(t.summary.condition.someTrigger);
      expect(out.conditions[1]).not.toContain('night_timer');
      expect(out.conditions[1]).not.toBe(out.conditions[0]);
      expect(out.conditions[2]).toContain(month);
      expect(out.conditions[3]).not.toBe(out.conditions[2]);
      expect(out.steps[0]).toContain('Cove strip');
      expect(out.steps[1]).toContain('Cove strip');
      expect(out.steps[2]).toContain('Living receiver');
      expect(out.steps[2]).toContain('“TV”');
      expect(out.steps[3]).toContain('45%');
      expect(out.steps[4]).toContain('Living receiver');
      expect(out.steps[5]).toContain('Living receiver');
      expect(out.steps[6]).toContain('Living receiver');
      if (locale === 'nl') {
        expect(out.steps[6]).toBe('Zet het geluid van Living receiver weer aan');
      }
      expect(t.reasonText({ code: 'media_play_media_not_brought_over' })).toBeTruthy();
      expect(t.reasonText({ code: 'unsupported_media_source' })).toBeTruthy();
      // A negated non-months-only time check never renders as its positive opposite.
      const negTime = t.describeSummary({
        triggers: [],
        conditions: [{ kind: 'time' as const, after: '22:00', before: '06:00', negated: true }],
        steps: [],
      }).conditions[0];
      expect(negTime).toContain('22:00');
      expect(negTime).toMatch(locale === 'nl' ? /^Niet:/ : /^Not:/);
      for (const line of [...out.triggers, ...out.conditions, ...out.steps, negTime ?? '']) {
        expect(line).not.toMatch(/\{\w+\}/);
      }
    }
  });
});

describe('placing what an automation needs', () => {
  it('says alarm modes, on and off, and a “none of these” in words, never as Home Assistant’s keys', () => {
    const alarm = { kind: 'state' as const, targetName: 'Alarm' };
    const smoke = (name: string) => ({
      kind: 'state' as const,
      targetName: name,
      values: ['on'],
      negated: true,
    });
    const summary = {
      triggers: [{ kind: 'state' as const, targetName: 'Driveway motion', to: 'on' }],
      conditions: [
        { ...alarm, values: [...HA_ALARM_ARMED_STATES] },
        { ...alarm, values: ['armed_away', 'armed_night'] },
        smoke('Smoke hall'),
        smoke('Smoke attic'),
        { kind: 'state' as const, targetName: 'Heat pump', values: ['eco'] },
      ],
      steps: [
        {
          kind: 'condition' as const,
          conditions: ['A', 'B', 'C', 'D', 'E'].map((n) => smoke(`Smoke ${n}`)),
        },
      ],
    };
    for (const [locale, anyMode] of [
      ['en', '(any mode)'],
      ['nl', '(elke stand)'],
    ] as const) {
      const t = houseHaAutomationsText(locale);
      const out = t.describeSummary(summary);
      expect(out.triggers[0]).toContain(houseStateWords('on', locale));
      expect(out.triggers[0]).not.toContain('“on”');
      const [anyArmed, modes, noneOf, unknown] = out.conditions;
      expect(out.conditions).toHaveLength(4);
      expect(anyArmed).toContain('Alarm');
      expect(anyArmed).toContain(anyMode);
      // The modes read as the alarm card says them.
      expect(modes).toContain(houseAlarmWords(locale).states.armed_away.toLowerCase());
      expect(modes).toContain(houseAlarmWords(locale).states.armed_night.toLowerCase());
      expect(noneOf).toContain('Smoke hall');
      expect(noneOf).toContain('Smoke attic');
      expect(noneOf).toContain(houseStateWords('on', locale));
      // A state Whombat has no words for stays as Home Assistant has it.
      expect(unknown).toContain('“eco”');
      // Long lists fold after three names.
      const folded = out.steps[0] ?? '';
      expect(folded).toContain('Smoke C');
      expect(folded).not.toContain('Smoke D');
      expect(folded).toContain('2');
      for (const line of [...out.triggers, ...out.conditions, ...out.steps]) {
        expect(line).not.toMatch(/armed_|\{\w+\}/);
      }
    }
  });

  it('offers marking an unmarked switch, and placing or marking a device only the owner may use', () => {
    const base = { code: 'allowlist_refused' as const, deviceId: 'hdv_pump', targetName: 'Pond pump' };
    expect(houseHaFix({ ...base, allowlistCode: 'switch_unmarked' })).toEqual({
      deviceId: 'hdv_pump',
      name: 'Pond pump',
      kind: 'mark',
    });
    expect(houseHaFix({ ...base, allowlistCode: 'cover_unmarked' })?.kind).toBe('mark');
    expect(houseHaFix({ ...base, allowlistCode: 'owner_only_capability' })?.kind).toBe('place_or_mark');
    // Never for a safety rule the owner can't change here, nor without the device.
    expect(houseHaFix({ ...base, allowlistCode: 'door_not_allowed' })).toBeNull();
    expect(houseHaFix({ code: 'allowlist_refused', allowlistCode: 'switch_unmarked' })).toBeNull();
    expect(houseHaFix({ code: 'unmapped_device', deviceId: 'hdv_pump' })).toBeNull();
  });

  it('lists each check inside an or-group summary and formats new helper triggers, checks and steps in EN and NL', () => {
    const summary = {
      triggers: [
        { kind: 'helper' as const, helperName: 'House mode', change: 'select' as const, toText: 'Night' },
        { kind: 'helper' as const, helperName: 'Wake time', change: 'datetime_at' as const, days: [1, 2] },
        { kind: 'helper' as const, helperName: 'Morning heat', change: 'schedule' as const, to: true },
        { kind: 'helper' as const, helperName: 'Door opens', change: 'numeric' as const, equals: 5 },
      ],
      conditions: [
        {
          kind: 'logic' as const,
          operator: 'any' as const,
          count: 2,
          checks: [
            { kind: 'state' as const, targetName: 'Front door', values: ['open'] },
            { kind: 'helper' as const, helperName: 'Guests', check: 'mode' as const, is: true },
          ],
        },
        { kind: 'logic' as const, operator: 'any' as const, count: 3 },
        { kind: 'time' as const, afterHelperName: 'Wake time', before: '22:00' },
        {
          kind: 'helper' as const,
          helperName: 'House mode',
          check: 'select' as const,
          values: ['Home', 'Guest'],
        },
        { kind: 'helper' as const, helperName: 'Morning heat', check: 'schedule' as const, is: true },
        {
          kind: 'helper' as const,
          helperName: 'Wake time',
          check: 'datetime' as const,
          relation: 'after' as const,
        },
      ],
      steps: [
        { kind: 'helper' as const, helperName: 'Door opens', operation: { op: 'number_reset' as const } },
        {
          kind: 'helper' as const,
          helperName: 'House mode',
          operation: { op: 'select_option' as const, option: 'Away' },
        },
        {
          kind: 'helper' as const,
          helperName: 'Daily note',
          operation: { op: 'text_set' as const, value: '' },
        },
        {
          kind: 'helper' as const,
          helperName: 'Wake time',
          operation: { op: 'datetime_set' as const, value: '07:30' },
        },
        {
          kind: 'notify' as const,
          message: 'opened',
          parts: [
            { kind: 'trigger_device' as const, field: 'name' as const },
            { kind: 'text' as const, text: ' in ' },
            { kind: 'trigger_device' as const, field: 'room' as const },
            { kind: 'text' as const, text: ' opened' },
          ],
        },
      ],
      helperCurrent: { kind: 'schedule' as const, on: true, blockCount: 5 },
    };

    for (const locale of ['en', 'nl']) {
      const t = houseHaAutomationsText(locale);
      const out = t.describeSummary(summary);
      // Expanded `or` group names both inner checks rather than only a count.
      expect(out.conditions[0]).toContain('Front door');
      expect(out.conditions[0]).toContain('Guests');
      // Without `checks` (older boxes), falls back to the count phrasing.
      expect(out.conditions[1]).toContain('3');
      expect(out.conditions[2]).toContain('Wake time');
      expect(out.conditions[2]).toContain('22:00');
      expect(out.conditions[3]).toContain('House mode');
      expect(out.conditions[3]).toContain('“Home”');
      expect(out.conditions[4]).toContain('Morning heat');
      expect(out.conditions[5]).toContain('Wake time');
      expect(out.triggers[0]).toContain('“Night”');
      expect(out.triggers[1]).toContain('Wake time');
      expect(out.triggers[2]).toContain('Morning heat');
      expect(out.triggers[3]).toContain('5');
      expect(out.steps[0]).toContain('Door opens');
      expect(out.steps[1]).toContain('“Away”');
      expect(out.steps[2]).toContain('Daily note');
      expect(out.steps[3]).toContain('07:30');
      if (locale === 'en') {
        expect(out.steps[4]).toContain('the device that started it');
        expect(out.steps[4]).toContain('the room of the device that started it');
      } else {
        expect(out.steps[4]).toContain('het apparaat dat dit startte');
        expect(out.steps[4]).toContain('de kamer van het apparaat dat dit startte');
        expect(out.steps[4]).not.toContain('the device that started it');
      }
      expect(out.helperNow).toContain('5');
      for (const line of [...out.triggers, ...out.conditions, ...out.steps, out.helperNow ?? '']) {
        expect(line).not.toMatch(/\{\w+\}/);
      }
    }
  });
});
