import { describe, expect, it } from 'vitest';
import { AutomationDefinition } from '../domain/automation.js';
import { HA_ALARM_ARMED_STATES } from '../house/ha-automations/templates.js';
import { coreTranslator } from '../i18n/catalog.js';
import { houseStateWords } from './house.js';
import {
  houseAutomationFlow,
  houseAutomationGlance,
  housePlanSections,
  houseProgramCanDisarm,
  houseProgramPostsToChat,
  houseStepSummary,
  houseTriggerText,
} from './house-program.js';
import { automationFlow, planSections } from './plan.js';
import { validateDefinition } from './validate.js';

const program = {
  revision: 1,
  triggers: [{ kind: 'sun', event: 'sunset' }],
  steps: [
    { kind: 'capability', deviceId: 'hdv_hall', capabilityId: 'hcp_hall', command: { kind: 'turn_on' } },
  ],
};

const house = {
  version: 1,
  conversationId: 'cnv_home',
  triggers: [],
  steps: [],
  house: program,
};

describe('house automation definitions', () => {
  it('keeps what it starts on and does in its program', () => {
    expect(validateDefinition(house).ok).toBe(true);
  });

  it('refuses triggers and steps outside the program', () => {
    const r = validateDefinition({
      ...house,
      triggers: [{ kind: 'manual' }],
      steps: [{ id: 'hello', kind: 'post_message', text: 'Hello' }],
    });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toContain('house.triggers');
    expect(r.problems.join(' ')).toContain('house.steps');
  });

  it('refuses a server step that reaches for a house device', () => {
    const r = validateDefinition({
      ...house,
      house: {
        ...program,
        steps: [
          {
            kind: 'foreign',
            stepKind: 'post_message',
            payload: { text: 'Open it', deviceId: 'hdv_gate' },
            onError: 'stop',
          },
        ],
      },
    });
    expect(r.ok).toBe(false);
  });

  const LAMP_ON = {
    kind: 'capability',
    deviceId: 'hdv_hall',
    capabilityId: 'hcp_hall',
    command: { kind: 'turn_on' },
  };
  const nested = (inner: Record<string, unknown>) => ({
    ...house,
    house: {
      ...program,
      // Built from entries so no object literal carries a `then` key.
      steps: [
        Object.fromEntries([
          ['kind', 'if'],
          ['conditions', [{ kind: 'sun', is: 'night' }]],
          ['then', [LAMP_ON]],
          ['else', [{ kind: 'repeat', count: 2, steps: [inner] }]],
        ]),
      ],
    },
  });

  it('looks inside branches and loops for a server step that reaches for a house device', () => {
    const r = validateDefinition(
      nested({
        kind: 'foreign',
        stepKind: 'post_message',
        payload: { text: 'Open it', deviceId: 'hdv_gate' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toContain('house.steps[0].else[0].steps[0]');
  });

  it('says what a branch and a loop do, and sees a message posted inside them', () => {
    const definition = AutomationDefinition.parse(
      nested({ kind: 'foreign', stepKind: 'post_message', payload: { text: 'Still dark' } }),
    );
    const house = definition.house;
    if (!house) throw new Error('no program');
    expect(houseProgramPostsToChat(house)).toBe(true);
    const tr = coreTranslator('en');
    const [branch] = house.steps;
    if (!branch) throw new Error('no step');
    const summary = houseStepSummary(branch, 'Dusty', tr);
    expect(summary.detail).toContain(houseStepSummary(LAMP_ON as never, 'Dusty', tr).title);
    const glance = houseAutomationGlance(definition, { conversationTitle: () => 'Home' } as never, tr);
    expect(glance.does.map((d) => d.id)).toEqual(expect.arrayContaining(['act', 'post']));
  });

  it('says plainly that an automation can turn the alarm off, wherever the step is', () => {
    const DISARM = {
      kind: 'capability',
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      command: { kind: 'door', command: 'disarm' },
    };
    const definition = AutomationDefinition.parse(nested(DISARM));
    const house = definition.house;
    if (!house) throw new Error('no program');
    expect(houseProgramCanDisarm(house)).toBe(true);
    expect(houseProgramCanDisarm(program as never)).toBe(false);
    // A named sequence that disarms counts too, when the caller can read it.
    const viaSequence = { steps: [{ kind: 'sequence', sequenceId: 'hsq_home' }] } as never;
    expect(houseProgramCanDisarm(viaSequence)).toBe(false);
    expect(houseProgramCanDisarm(viaSequence, () => ({ steps: [DISARM as never] }))).toBe(true);

    const tr = coreTranslator('en');
    const said = tr.t('houseAuto.canDisarm');
    const names = { conversationTitle: () => 'Home', agent: 'Dusty' } as never;
    const lines = planSections(definition, [], names, 'en').flatMap((s) => s.lines.map((l) => l.text));
    expect(lines).toContain(said);
    const flow = automationFlow(definition, [], names, 'en');
    const first = flow[0];
    expect(first?.kind === 'when' ? first.warning : undefined).toBe(said);
    const marks = flow.flatMap((i) => ('marks' in i ? (i.marks ?? []) : [])).map((m) => m.label);
    expect(marks).toContain(tr.t('houseAuto.mark.disarms'));
    expect(houseStepSummary(DISARM as never, 'Dusty', tr).title).toBe(tr.t('houseAuto.step.disarm'));
  });

  it('says so for a sequence that turns the alarm off when the server says it does', () => {
    const definition = AutomationDefinition.parse(nested({ kind: 'sequence', sequenceId: 'hsq_home' }));
    const said = coreTranslator('en').t('houseAuto.canDisarm');
    const names = { conversationTitle: () => 'Home', agent: 'Dusty' } as never;
    const told = { ...(names as object), houseCanDisarm: true } as never;
    const planLines = (n: never) =>
      planSections(definition, [], n, 'en').flatMap((s) => s.lines.map((l) => l.text));
    const flowWarning = (n: never) => {
      const first = automationFlow(definition, [], n, 'en')[0];
      return first?.kind === 'when' ? first.warning : undefined;
    };
    // The app can't read the house's sequences: without the server's word it says nothing.
    expect(planLines(names)).not.toContain(said);
    expect(flowWarning(names)).toBeUndefined();
    expect(planLines(told)).toContain(said);
    expect(flowWarning(told)).toBe(said);
  });

  it('names the sun event on its own beside an offset', () => {
    const before = houseTriggerText({ kind: 'sun', event: 'sunset', offsetMinutes: -15 }, 'en');
    expect(before).toContain('before sunset');
    expect(before).not.toContain('At');
    expect(houseTriggerText({ kind: 'sun', event: 'sunrise', offsetMinutes: 10 }, 'nl')).toContain(
      'na zonsopkomst',
    );
  });

  it('describes trigger ids, months, colour with white, media controls, and live-reading alerts on plan cards and automation pages in EN and NL', () => {
    const extended = AutomationDefinition.parse({
      version: 1,
      conversationId: 'cnv_home',
      triggers: [],
      steps: [],
      house: {
        revision: 1,
        triggers: [
          { kind: 'sun', event: 'sunset', id: 'dusk' },
          { kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', to: 'on', id: 'motion' },
        ],
        conditions: [
          { kind: 'time', months: [10, 11, 12] },
          { kind: 'not', condition: { kind: 'trigger', ids: ['motion'] } },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_strip',
            capabilityId: 'hcp_strip',
            command: { kind: 'turn_on', rgb: [255, 100, 0], white: 180 },
          },
          {
            kind: 'capability',
            deviceId: 'hdv_strip',
            capabilityId: 'hcp_strip',
            command: { kind: 'set_color', rgb: [0, 80, 255], white: 100 },
          },
          {
            kind: 'capability',
            deviceId: 'hdv_amp',
            capabilityId: 'hcp_amp',
            command: { kind: 'set_media', source: 'Radio' },
          },
          {
            kind: 'capability',
            deviceId: 'hdv_amp',
            capabilityId: 'hcp_amp',
            command: { kind: 'set_media', volume: 35 },
          },
          {
            kind: 'capability',
            deviceId: 'hdv_amp',
            capabilityId: 'hcp_amp',
            command: { kind: 'set_media', command: 'pause' },
          },
          {
            kind: 'notify',
            message: 'Basement humidity is [Basement humidity]%',
            parts: [
              { kind: 'text', text: 'Basement humidity is ' },
              {
                kind: 'reading',
                deviceId: 'hdv_hum',
                capabilityId: 'hcp_hum',
                label: 'Basement humidity',
                round: 1,
              },
              { kind: 'text', text: '%' },
            ],
          },
          {
            kind: 'choose',
            options: [
              {
                conditions: [{ kind: 'trigger', ids: ['dusk'] }],
                steps: [
                  {
                    kind: 'capability',
                    deviceId: 'hdv_amp',
                    capabilityId: 'hcp_amp',
                    command: { kind: 'set_media', command: 'play' },
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    const names = { agent: 'Dusty', conversationTitle: () => 'Home' } as never;
    const en = coreTranslator('en');
    const nl = coreTranslator('nl');

    for (const [locale, tr, expectedMonth] of [
      ['en', en, 'October'],
      ['nl', nl, 'oktober'],
    ] as const) {
      const [trig, motion] = extended.house?.triggers ?? [];
      if (!trig || !motion) throw new Error('missing trigger');
      // A trigger never shows its id; “started by” says that trigger's own words.
      const dusk = houseTriggerText(trig, locale);
      const moved = houseTriggerText(motion, locale);
      expect(dusk).not.toContain('dusk');

      const sections = housePlanSections(extended, [], names, tr);
      const whenLines = sections.find((s) => s.id === 'when')?.lines.map((l) => l.text) ?? [];
      const doesLines = sections.find((s) => s.id === 'does')?.lines ?? [];
      const doesText = doesLines.map((l) => `${l.text} ${l.detail ?? ''}`).join('\n');

      expect(whenLines).toEqual([dusk, moved]);
      expect(doesText).toContain(expectedMonth);
      expect(doesText).toContain(`“${moved}”`);
      expect(doesText).toContain(`“${dusk}”`);
      expect(doesText).not.toMatch(/dusk|motion/);
      expect(doesText).toContain('Radio');
      expect(doesText).toContain('35%');
      // An alert's live reading reads by its name, never in template brackets.
      expect(doesText).toContain('Basement humidity');
      expect(doesText).not.toMatch(/[[\]]/);
      expect(doesText).not.toMatch(/\{\w+\}/);

      const flow = houseAutomationFlow(extended, names, tr);
      const gate = flow.find((i) => i.kind === 'gate');
      expect(gate && gate.kind === 'gate' ? gate.text : '').toContain(expectedMonth);
      expect(gate && gate.kind === 'gate' ? gate.text : '').toContain(`“${moved}”`);
      const stepTexts = flow
        .filter((i) => i.kind === 'step')
        .map((i) => (i.kind === 'step' ? `${i.title} ${i.details.join(' ')}` : ''))
        .join('\n');
      expect(stepTexts).toContain('Radio');
      expect(stepTexts).toContain('35%');
      expect(stepTexts).not.toMatch(/\{\w+\}/);
    }

    // EN and NL produce distinct localised copy for the new steps and months.
    const enPlan = housePlanSections(extended, [], names, en);
    const nlPlan = housePlanSections(extended, [], names, nl);
    expect(enPlan.find((s) => s.id === 'does')?.lines).not.toEqual(
      nlPlan.find((s) => s.id === 'does')?.lines,
    );

    // Unreferenced trigger ids are omitted on plan cards and automation pages, and NL unmute reads naturally.
    const unreferenced = AutomationDefinition.parse({
      version: 1,
      conversationId: 'cnv_home',
      triggers: [],
      steps: [],
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset', id: 'unused_id' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_amp',
            capabilityId: 'hcp_amp',
            command: { kind: 'set_media', command: 'unmute' },
          },
        ],
      },
    });
    const nlUnrefPlan = housePlanSections(unreferenced, [], names, nl);
    expect(nlUnrefPlan.find((s) => s.id === 'when')?.lines[0]?.text).not.toContain('unused_id');
    expect(nlUnrefPlan.find((s) => s.id === 'does')?.lines[0]?.text).toBe('Geluid weer aan');
    const nlUnrefFlow = houseAutomationFlow(unreferenced, names, nl);
    expect(nlUnrefFlow[0]?.kind === 'when' ? nlUnrefFlow[0].text : '').not.toContain('unused_id');
  });

  it('gives every house check words on plan cards and automation pages, in EN and NL', () => {
    const state = (device: string, is: string | string[]) => ({
      kind: 'state' as const,
      deviceId: `hdv_${device}`,
      capabilityId: `hcp_${device}`,
      is,
    });
    const reading = { kind: 'numeric' as const, deviceId: 'hdv_lux', capabilityId: 'hcp_lux' };
    const definition = AutomationDefinition.parse({
      version: 1,
      conversationId: 'cnv_home',
      triggers: [],
      steps: [],
      house: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        conditions: [
          state('alarm', [...HA_ALARM_ARMED_STATES]),
          state('alarm', ['armed_away', 'armed_night']),
          { ...reading, below: 40 },
          { kind: 'not', condition: { ...reading, above: 4.5 } },
          {
            kind: 'not',
            condition: { kind: 'any', conditions: [state('smoke_hall', 'on'), state('smoke_attic', 'on')] },
          },
          {
            kind: 'any',
            conditions: [
              { kind: 'presence', match: 'anyone_home' },
              { kind: 'sun', is: 'night' },
            ],
          },
          {
            kind: 'any',
            conditions: [
              { kind: 'time', after: '22:00' },
              { kind: 'time', before: '06:00' },
            ],
          },
          { kind: 'helper', helperId: 'hhp_guest', check: 'mode', is: false },
        ],
        steps: [
          {
            kind: 'condition',
            conditions: [
              {
                kind: 'all',
                conditions: [state('porch', 'off'), { kind: 'presence', match: 'everyone_away' }],
              },
            ],
          },
          {
            kind: 'capability',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            command: { kind: 'turn_on' },
          },
          {
            kind: 'condition',
            conditions: [
              { kind: 'state', deviceId: 'hdv_smoke_hall', capabilityId: 'hcp_smoke_hall', isNot: 'on' },
              { kind: 'not', condition: state('smoke_attic', 'on') },
            ],
          },
        ],
      },
    });
    const names = { agent: 'Dusty', conversationTitle: () => 'Home' } as never;
    for (const [locale, anyMode] of [
      ['en', '(any mode)'],
      ['nl', '(elke stand)'],
    ] as const) {
      const tr = coreTranslator(locale);
      const does = housePlanSections(definition, [], names, tr).find((s) => s.id === 'does')?.lines ?? [];
      const [anyArmed, modes, below, notAbove, noneOf, oneOf, overnight, helper] = does.map((l) => l.text);
      expect(anyArmed).toContain(anyMode);
      expect(modes).toContain(houseStateWords('armed_away', locale));
      expect(modes).toContain(houseStateWords('armed_night', locale));
      expect(below).toContain('40');
      expect(notAbove).toContain(locale === 'nl' ? '4,5' : '4.5');
      expect(noneOf).toBe(tr.t('houseAuto.cond.noneOf', { count: 2, states: houseStateWords('on', locale) }));
      expect(oneOf).toContain(tr.t('houseAuto.cond.night').toLowerCase());
      expect(overnight).toBe(tr.t('houseAuto.cond.timeBetween', { after: '22:00', before: '06:00' }));
      expect(helper).toBe(tr.t('houseAuto.cond.helperOff'));
      const check = does[8];
      expect(check?.text).toBe(tr.t('houseAuto.step.condition'));
      expect(check?.detail).toContain(houseStateWords('off', locale));
      expect(check?.detail).toContain(tr.t('houseAuto.cond.presence.everyone_away'));
      // Two devices that must each not be on read as one line, as the “none of these” above.
      expect(does[10]?.detail).toBe(noneOf);
      for (const line of does) expect(`${line.text} ${line.detail ?? ''}`).not.toMatch(/armed_|\{\w+\}/);

      // The automation page says the same checks.
      const gate = houseAutomationFlow(definition, names, tr).find((i) => i.kind === 'gate');
      expect(gate?.kind === 'gate' ? gate.text.split(' · ') : []).toEqual([
        anyArmed,
        modes,
        below,
        notAbove,
        noneOf,
        oneOf,
        overnight,
        helper,
      ]);
    }
  });
});
