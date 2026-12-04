import { describe, expect, it } from 'vitest';
import { AutomationDefinition } from '../domain/automation.js';
import { coreTranslator } from '../i18n/catalog.js';
import {
  houseAutomationGlance,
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
});
