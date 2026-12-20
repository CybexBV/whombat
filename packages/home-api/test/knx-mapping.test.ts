import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, KNX_MAPPING_EXAMPLES, KNX_MAPPING_REFUSED } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALLS,
  HOME_KNX_MAPPING_MINOR,
  homeAnswerOutput,
  KNX_MAPPING_BATCH,
  KnxMappingInput,
  readCall,
} from '../src/v2/index.js';

describe('KNX mapping on Home API 2.47', () => {
  const call = 'knx.mapping';
  it('is an administrator’s call for a home that knows it', () => {
    expect(HOME_KNX_MAPPING_MINOR).toBe(47);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(47);
    expect(HOME_CALLS[call]).toMatchObject({
      since: 47,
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

  it('only advertises KNX setup to compatible clients and accepts a box without it', () => {
    const legacy = { connectors: [], code: { used: 0, max: 4 } };
    const current = {
      ...legacy,
      setup: { knx: true as const, directory: true as const, hue: true as const },
    };
    expect(homeAnswerOutput('connectors', legacy)).toEqual(legacy);
    expect(homeAnswerOutput('connectors', current)).toEqual(current);
    expect(answerForMinor('connectors', current, 47)).toEqual(current);
    expect(answerForMinor('connectors', current, 46)).toEqual(legacy);
  });

  it('reads each example only when both sides support the minimum minor', () => {
    for (const { input, output } of Object.values(KNX_MAPPING_EXAMPLES)) {
      expect(readCall('home_box', call, input, 47, 47)).toMatchObject({ ok: true, input });
      expect(homeAnswerOutput(call, output)).toEqual(output);
      for (const [app, box] of [
        [46, 47],
        [47, 46],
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
