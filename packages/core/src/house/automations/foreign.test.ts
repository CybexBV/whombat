import { describe, expect, it } from 'vitest';
import { validateDefinition } from '../../automations/validate.js';
import { checkHouseForeignStepAllowed } from './foreign.js';

describe('checkHouseForeignStepAllowed', () => {
  it('accepts allowlisted non-house foreign steps with strict payloads', () => {
    expect(checkHouseForeignStepAllowed('post_message', { text: 'Lights are off.' })).toEqual({
      ok: true,
      step: { kind: 'post_message', payload: { text: 'Lights are off.' } },
    });
    expect(checkHouseForeignStepAllowed('dispatch_agent', { prompt: 'Summarize the leak.' })).toEqual({
      ok: true,
      step: { kind: 'dispatch_agent', payload: { prompt: 'Summarize the leak.' } },
    });
    expect(
      checkHouseForeignStepAllowed('request_approval', {
        title: 'Run backup',
        details: 'Copy photos tonight.',
      }),
    ).toEqual({
      ok: true,
      step: {
        kind: 'request_approval',
        payload: { title: 'Run backup', details: 'Copy photos tonight.', onDecline: 'stop' },
      },
    });
  });

  it('refuses run_action, house.*, and any device-acting foreign step or payload', () => {
    for (const kind of ['run_action', 'house.act', 'house.door', 'call_service', 'unlock_door', 'ha_act']) {
      const res = checkHouseForeignStepAllowed(kind, {});
      expect(res.ok, kind).toBe(false);
      if (!res.ok) expect(res.code, kind).toBe('foreign_house_action_refused');
    }

    const withDevice = checkHouseForeignStepAllowed('post_message', {
      text: 'Unlock',
      deviceId: 'hdv_frontdoor',
      command: { kind: 'door', command: 'unlock' },
    });
    expect(withDevice.ok).toBe(false);
    if (!withDevice.ok) expect(withDevice.code).toBe('foreign_house_action_refused');

    const withNested = checkHouseForeignStepAllowed('dispatch_agent', {
      prompt: 'Check',
      nested: { entityId: 'lock.front_door' },
    });
    expect(withNested.ok).toBe(false);
    if (!withNested.ok) expect(withNested.code).toBe('foreign_house_action_refused');
  });

  it('rejects disallowed foreign steps during validateDefinition', () => {
    const res = validateDefinition({
      version: 1,
      conversationId: 'cnv_chat',
      triggers: [],
      steps: [],
      house: {
        revision: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        conditions: [],
        steps: [
          {
            kind: 'foreign',
            stepKind: 'run_action',
            payload: { thing: 'connection:con_ha1', action: 'turn_on', target: 'light.hall' },
          },
        ],
      },
    });
    expect(res.ok).toBe(false);
    expect(res.problems.length).toBeGreaterThan(0);
  });
});
