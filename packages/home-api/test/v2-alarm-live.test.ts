import { describe, expect, it } from 'vitest';
import { alarmNeeds259 } from '../src/v2/alarm-for-minor.js';
import {
  ALARM_LIVE_CALL_EXAMPLES,
  HERON_LIVE_SETUP,
  HERON_LIVE_STATUS,
} from '../src/v2/alarm-live-examples.js';
import { HERON_LIEKE_STATUS, HERON_SETUP } from '../src/v2/examples.js';
import { type AlarmSetup, AlarmStatusOutput, answerForMinor, HOME_CALLS, readCall } from '../src/v2/index.js';
import { SAFETY_CALL_EXAMPLES } from '../src/v2/safety-examples.js';

const EXAMPLES = { ...ALARM_LIVE_CALL_EXAMPLES, ...SAFETY_CALL_EXAMPLES };
const CALLS = Object.keys(EXAMPLES) as (keyof typeof EXAMPLES)[];
const setup = HERON_SETUP as unknown as AlarmSetup;
const liveSetup = HERON_LIVE_SETUP as unknown as AlarmSetup;

describe('Home API 2.59: the alarm for real, and safety sensors', () => {
  it('reads and answers every example at 2.59, and knows none of the calls before', () => {
    for (const call of CALLS) {
      const { input, output } = EXAMPLES[call];
      expect(readCall('home_box', call, input, 59, 60), call).toMatchObject({ ok: true });
      expect(() => HOME_CALLS[call].output.parse(output), call).not.toThrow();
      for (const [app, box] of [
        [58, 60],
        [60, 58],
      ] as const)
        expect(readCall('home_box', call, input, app, box), call).toMatchObject({
          ok: false,
          error: { code: 'unknown_call' },
        });
    }
  });

  it('gives no screen and no assistant any alarm or safety call that changes something', () => {
    for (const [name, spec] of Object.entries(HOME_CALLS) as [string, { [k: string]: unknown }][])
      if (/^(alarm|safety)/.test(name) && spec.changes !== 'nothing') {
        expect(spec.screens ?? false, name).toBe(false);
        expect(spec.agents ?? false, name).toBe(false);
      }
  });

  it('has connected outputs and a live alarm only together', () => {
    const live = AlarmStatusOutput.parse(HERON_LIVE_STATUS);
    if (live.status !== 'alarm') throw new Error('an alarm');
    expect([live.operation, live.outputs]).toEqual(['live', 'connected']);
    expect(AlarmStatusOutput.safeParse({ ...live, outputs: 'disconnected' }).success).toBe(false);
    expect(AlarmStatusOutput.safeParse({ ...live, operation: 'shadow' }).success).toBe(false);
  });

  it('never has an older form for a live alarm, so no app can show one as a rehearsal', () => {
    expect(alarmNeeds259('live', setup)).toBe(true);
    expect(alarmNeeds259('shadow', liveSetup)).toBe(true);
    expect(alarmNeeds259('shadow', setup)).toBe(false);
    const live = { ...HERON_LIVE_STATUS } as never;
    expect(() => answerForMinor('alarm', live, 58)).toThrow();
    const rehearsing = { ...HERON_LIEKE_STATUS } as never;
    expect(answerForMinor('alarm', rehearsing, 58)).toMatchObject({ outputs: 'disconnected' });
  });
});
