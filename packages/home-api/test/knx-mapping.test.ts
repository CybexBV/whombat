import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, KNX_MAPPING_EXAMPLES, KNX_MAPPING_REFUSED } from '../src/v2/examples.js';
import {
  askerRefusal,
  HOME_API,
  HOME_CALLS,
  HOME_KNX_MAPPING_MINOR,
  homeAnswerOutput,
  KNX_MAPPING_BATCH,
  KnxMappingInput,
  readCall,
} from '../src/v2/index.js';

describe('KNX mapping on Home API 2.48', () => {
  const call = 'knx.mapping';
  it('is an administrator’s call for a home that knows it', () => {
    expect(HOME_KNX_MAPPING_MINOR).toBe(48);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(48);
    expect(HOME_CALLS[call]).toMatchObject({
      since: 48,
      need: 'admin',
      changes: 'home_records',
      agents: false,
      screens: false,
    });
    for (const role of ['owner', 'admin'] as const) {
      expect(askerRefusal(call, { who: 'person', role })).toBeNull();
    }
    expect(askerRefusal(call, { who: 'person', role: 'member' })).toMatchObject({ code: 'not_allowed' });
    expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] })).not.toBeNull();
    expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] })).not.toBeNull();
    expect(CALL_EXAMPLES[call]).toBe(KNX_MAPPING_EXAMPLES.status);
  });

  it('reads each example only at the new minor', () => {
    for (const { input, output } of Object.values(KNX_MAPPING_EXAMPLES)) {
      expect(readCall('home_box', call, input, 48, 48)).toMatchObject({ ok: true, input });
      expect(homeAnswerOutput(call, output)).toEqual(output);
      for (const [app, box] of [
        [47, 48],
        [48, 47],
      ] as const) {
        expect(readCall('home_box', call, input, app, box)).toMatchObject({
          ok: false,
          error: { code: 'unknown_call' },
        });
      }
    }
  });

  it('bounds the batch and rejects invalid addresses, client evidence and modified approvals', () => {
    for (const { input } of KNX_MAPPING_REFUSED) expect(KnxMappingInput.safeParse(input).success).toBe(false);
    const input = KNX_MAPPING_EXAMPLES.preview.input;
    const valid = input.change.lights[0];
    const accepts = (lights: unknown[]) =>
      KnxMappingInput.safeParse({ ...input, change: { ...input.change, lights } }).success;
    expect(accepts([])).toBe(false);
    expect(accepts(Array(KNX_MAPPING_BATCH + 1).fill(valid))).toBe(false);
    expect(accepts([{ ...valid, dpt: '5.001', feedback: '31/7/255', command: null }])).toBe(true);
    for (const command of ['32/1/0', '1/1/256', '1/1/01', '1/123', '1.1.1']) {
      expect(accepts([{ ...valid, command }])).toBe(false);
    }
  });
});
