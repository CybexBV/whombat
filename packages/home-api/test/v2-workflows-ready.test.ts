import { describe, expect, it } from 'vitest';
import { HOME_CALLS, readCall } from '../src/v2/index.js';
import { WORKFLOW_READY_CALL_EXAMPLES } from '../src/v2/workflows-ready-examples.js';

const CALLS = ['workflows.candidates', 'workflows.checks', 'workflows.live'] as const;

describe('Home API 2.57 and 2.58: climate and watering, ready for real equipment', () => {
  it('reads and answers every example, and knows none of the calls before 2.57', () => {
    for (const call of CALLS) {
      const { input, output } = WORKFLOW_READY_CALL_EXAMPLES[call];
      expect(readCall('home_box', call, input, 57, 60), call).toMatchObject({ ok: true });
      expect(() => HOME_CALLS[call].output.parse(output), call).not.toThrow();
      for (const [app, box] of [
        [56, 60],
        [60, 56],
      ] as const)
        expect(readCall('home_box', call, input, app, box), call).toMatchObject({
          ok: false,
          error: { code: 'unknown_call' },
        });
    }
  });

  it('gives them to no screen and no assistant', () => {
    for (const call of CALLS) {
      const spec = HOME_CALLS[call] as { screens?: boolean; agents?: boolean };
      expect([spec.screens ?? false, spec.agents ?? false], call).toEqual([false, false]);
    }
  });
});
