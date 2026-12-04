import { describe, expect, it } from 'vitest';
import { AutomationDefinition } from '../domain/automation.js';
import { coreTranslator } from '../i18n/catalog.js';
import { houseAutomationGlance, houseProgramPostsToChat, houseStepSummary } from './house-program.js';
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
});
