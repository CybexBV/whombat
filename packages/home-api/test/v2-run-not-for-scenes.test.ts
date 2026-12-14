import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CALL_EXAMPLES, RULE_RUNS_NOT_FOR_SCENES } from '../src/v2/examples.js';
import {
  answerForMinor,
  HOME_API,
  HOME_CALLS,
  HOME_RULES_MINOR,
  HOME_RUN_NOT_FOR_SCENES_MINOR,
  type HomeCallOutput,
  RUN_REFUSED_BEFORE_2_17,
  RuleRun,
  RuleRuns,
  RunRefused,
  RunSent,
  readCall,
} from '../src/v2/index.js';

/** `rules.runs` as a reader at 2.16 parses it: its `refused` knows three reasons. */
const RuleRuns216 = RuleRuns.extend({
  runs: z
    .array(
      RuleRun.extend({
        sent: z.array(RunSent.extend({ refused: z.enum(RUN_REFUSED_BEFORE_2_17).nullable() })),
      }),
    )
    .max(50),
});

type Runs = HomeCallOutput<'rules.runs'>;
const example = RULE_RUNS_NOT_FOR_SCENES.output as unknown as Runs;
const leftOut = (runs: Runs) => runs.runs.flatMap((r) => r.sent).filter((s) => s.state === 'refused');

describe('Home API 2.17: a step a scene from Home Assistant may not set', () => {
  it('is its own minor, and the Home box speaks it', () => {
    expect(HOME_RUN_NOT_FOR_SCENES_MINOR).toBe(17);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_RUN_NOT_FOR_SCENES_MINOR);
    expect(RunRefused.options).toEqual([...RUN_REFUSED_BEFORE_2_17, 'not_for_scenes']);
  });

  it('answers the example in rules.runs’ own shape, the gate’s step left out', () => {
    expect(readCall('home_box', 'rules.runs', RULE_RUNS_NOT_FOR_SCENES.input, 17, 17).ok).toBe(true);
    expect(HOME_CALLS['rules.runs'].output.parse(example)).toEqual(example);
    expect(leftOut(example)).toEqual([
      expect.objectContaining({ device: 'garden-gate', refused: 'not_for_scenes' }),
    ]);
    expect(example.runs[0]?.outcome).toBe('partly');
    // A reader at 2.16 couldn't read the answer as it is.
    expect(RuleRuns216.safeParse(example).success).toBe(false);
  });

  it('gives the newest askers the answer as it is', () => {
    expect(answerForMinor('rules.runs', example, HOME_RUN_NOT_FOR_SCENES_MINOR)).toBe(example);
    expect(answerForMinor('rules.runs', example, HOME_API.minor)).toBe(example);
  });

  it('says the step was refused as read only to an asker below 2.17, and changes nothing else', () => {
    for (const minor of [HOME_RUN_NOT_FOR_SCENES_MINOR - 1, 14, 8]) {
      const heard = answerForMinor('rules.runs', example, minor);
      expect(RuleRuns216.parse(heard)).toEqual(heard);
      expect(leftOut(heard)).toEqual([{ ...leftOut(example)[0], refused: 'read_only' }]);
      // The step the run set, its outcome and the order stay as they were.
      expect(heard.runs[0]?.sent[0]).toEqual(example.runs[0]?.sent[0]);
      expect({ ...heard.runs[0], sent: [] }).toEqual({ ...example.runs[0], sent: [] });
      expect(heard.next).toBe(example.next);
    }
    // The answer the Home box made is never changed for an older asker.
    expect(leftOut(example)[0]?.refused).toBe('not_for_scenes');
  });

  it('keeps every other run and reason as it is for an asker at 2.16', () => {
    const other = CALL_EXAMPLES['rules.runs'].output as unknown as Runs;
    expect(answerForMinor('rules.runs', other, 16)).toBe(other);
    const unreachable = {
      ...example.runs[0],
      run: 'hn_leavingrunbbbbbb',
      sent: example.runs[0]?.sent.map((s) => (s.refused ? { ...s, refused: 'unreachable' as const } : s)),
    } as Runs['runs'][number];
    const both = { runs: [unreachable, ...example.runs], next: null } satisfies Runs;
    const heard = answerForMinor('rules.runs', both, 16);
    expect(heard.runs[0]).toBe(unreachable);
    expect(leftOut(heard).map((s) => s.refused)).toEqual(['unreachable', 'read_only']);
  });

  it('changes no other call', () => {
    for (const call of ['rule', 'rules', 'scenes.apply'] as const) {
      const output = CALL_EXAMPLES[call].output as unknown as HomeCallOutput<typeof call>;
      expect(answerForMinor(call, output, 16)).toEqual(answerForMinor(call, output, 17));
    }
    expect(HOME_RULES_MINOR).toBeLessThan(HOME_RUN_NOT_FOR_SCENES_MINOR);
  });
});
