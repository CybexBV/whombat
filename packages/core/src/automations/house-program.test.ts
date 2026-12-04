import { describe, expect, it } from 'vitest';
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
});
