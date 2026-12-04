/**
 * Branches, waits and loops in house automations: the model parses and limits them, the engine runs them (also
 * across a restart), and the safety allowlist and placement judge every step inside them like a top-level one.
 */
import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta, HouseCapabilityState } from '../../domain/house.js';
import { checkHouseAutomationAllowed } from './allowlist.js';
import {
  HouseAutomationEngine,
  type HouseAutomationExecuteResult,
  type HouseAutomationRunEvent,
  type HouseEngineClock,
  type HouseEngineTimerHandle,
  type HouseEngineTimers,
} from './engine.js';
import { REPEAT_ROUND_PAUSE_MS } from './engine-flow.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  HouseAutomationProgram,
  type HouseAutomationStep,
  HouseSequenceDefinition,
  MAX_BLOCK_DEPTH,
  MAX_REPEAT_ROUNDS,
  validateHouseAutomationStructure,
  validateHouseSequenceStructure,
} from './model.js';
import { decideHouseAutomationPlacement } from './placement.js';

class FakeClock implements HouseEngineClock, HouseEngineTimers {
  private current = Date.parse('2026-06-21T10:00:00Z');
  private nextId = 1;
  private readonly scheduled = new Map<number, { dueAt: number; fn: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
    const id = this.nextId++;
    this.scheduled.set(id, { dueAt: this.current + Math.max(0, ms), fn });
    return { cancel: () => this.scheduled.delete(id) };
  }

  async advance(ms: number, flush: () => Promise<void>): Promise<void> {
    const target = this.current + ms;
    while (true) {
      let next: [number, { dueAt: number; fn: () => void }] | null = null;
      for (const entry of this.scheduled) {
        if (entry[1].dueAt <= target && (!next || entry[1].dueAt < next[1].dueAt)) next = entry;
      }
      if (!next) break;
      this.scheduled.delete(next[0]);
      this.current = next[1].dueAt;
      next[1].fn();
      await flush();
    }
    this.current = target;
    await flush();
  }
}

function meta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return { deviceClass: null, unit: null, min: null, max: null, step: null, ...overrides };
}

function cap(
  slug: string,
  overrides: Partial<HouseAutomationCapabilityInfo> = {},
): HouseAutomationCapabilityInfo {
  return {
    deviceId: `hdv_${slug}`,
    capabilityId: `hcp_${slug}`,
    deviceName: slug,
    capabilityName: slug,
    roomName: 'Hall',
    engine: 'native',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    kind: 'light',
    seenWith: 'see',
    actedWith: 'use',
    meta: meta(),
    ...overrides,
  };
}

const DOOR = cap('door', { kind: 'binary', readOnly: true, actedWith: 'none' });
const LAMP = cap('lamp');
const FAN = cap('fan', { kind: 'fan' });
const LOCK = cap('lock', {
  kind: 'lock',
  seenWith: 'doors',
  actedWith: 'doors',
  deviceClass: 'door',
  meta: meta({ doorKind: 'lock' }),
});
const VALVE = cap('valve', {
  kind: 'valve',
  isWateringValve: true,
  wateringMaxRunSeconds: 1800,
  meta: meta({ deviceClass: 'water' }),
});
const SIREN = cap('siren', { kind: 'switch', isSiren: true });
const BRIDGED = cap('bridged', { engine: 'homeassistant' });
const ALL_CAPS = [DOOR, LAMP, FAN, LOCK, VALVE, SIREN, BRIDGED];

const at = (iso: string) => ({ lastChanged: iso });
function state(overrides: Partial<HouseCapabilityState> = {}): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: null, ...overrides };
}

const lampOn = {
  kind: 'capability',
  deviceId: 'hdv_lamp',
  capabilityId: 'hcp_lamp',
  command: { kind: 'turn_on' },
};
const lampOff = {
  kind: 'capability',
  deviceId: 'hdv_lamp',
  capabilityId: 'hcp_lamp',
  command: { kind: 'turn_off' },
};
const fanOn = {
  kind: 'capability',
  deviceId: 'hdv_fan',
  capabilityId: 'hcp_fan',
  command: { kind: 'turn_on' },
};
const unlock = {
  kind: 'capability',
  deviceId: 'hdv_lock',
  capabilityId: 'hcp_lock',
  command: { kind: 'door', command: 'unlock' },
};
const doorIs = (is: string) => ({ kind: 'state', deviceId: 'hdv_door', capabilityId: 'hcp_door', is });
const doorBecomes = (to: string, forSeconds?: number) => ({
  kind: 'state',
  deviceId: 'hdv_door',
  capabilityId: 'hcp_door',
  to,
  ...(forSeconds ? { forSeconds } : {}),
});
const helperOn = { kind: 'helper', helperId: 'hhp_guest', change: 'mode', to: true };

/** An `if` step, built from entries so no object literal carries a `then` key. */
function ifStep(conditions: unknown[], thenSteps: unknown[], elseSteps?: unknown[]): Record<string, unknown> {
  return Object.fromEntries([
    ['kind', 'if'],
    ['conditions', conditions],
    ['then', thenSteps],
    ...(elseSteps ? [['else', elseSteps]] : []),
  ]);
}

function program(steps: unknown[], extra: Record<string, unknown> = {}): HouseAutomationProgram {
  return HouseAutomationProgram.parse({ revision: 1, triggers: [helperOn], steps, ...extra });
}

function lookup() {
  const byKey = new Map(ALL_CAPS.map((c) => [`${c.deviceId}:${c.capabilityId}`, c]));
  return { getCapability: (d: string, c: string) => byKey.get(`${d}:${c}`) };
}

function harness(
  steps: unknown[],
  opts: { doorOpen?: boolean; sequences?: unknown[]; program?: Record<string, unknown> } = {},
) {
  const clock = new FakeClock();
  const calls: string[] = [];
  const events: HouseAutomationRunEvent[] = [];
  let answer: HouseAutomationExecuteResult = { outcome: 'done' };
  const engine = new HouseAutomationEngine({
    clock,
    timers: clock,
    host: {
      executeCapabilityAction: async (req) => {
        calls.push(`${req.deviceId}:${req.command.kind}`);
        return answer;
      },
      emitNotice: () => undefined,
      onRunEvent: (ev) => events.push(ev),
    },
  });
  engine.syncCapabilities(
    ALL_CAPS.map((info) => ({
      info,
      state: info === DOOR ? state({ on: opts.doorOpen ?? false, ...at('2026-06-21T09:00:00Z') }) : state(),
    })),
  );
  engine.syncHelpers([{ kind: 'mode', id: 'hhp_guest', name: 'Guest mode', initial: false }]);
  engine.syncSequences((opts.sequences ?? []).map((s) => HouseSequenceDefinition.parse(s)));
  engine.syncAutomations([
    HouseAutomationEntry.parse({ id: 'aut_flow', program: program(steps, opts.program) }),
  ]);
  const flush = () => engine.flush();
  return {
    clock,
    engine,
    calls,
    events,
    flush,
    setAnswer(next: HouseAutomationExecuteResult) {
      answer = next;
    },
    async fire() {
      await engine.applyHelperOperation('hhp_guest', { op: 'mode_off' });
      await engine.applyHelperOperation('hhp_guest', { op: 'mode_on' });
      await flush();
    },
    async door(open: boolean, iso = '2026-06-21T10:00:01Z') {
      engine.onStateChange({
        deviceId: 'hdv_door',
        capabilityId: 'hcp_door',
        state: state({ on: open, ...at(iso) }),
      });
      await flush();
    },
    ends() {
      return events.filter((e) => e.kind === 'run_completed' || e.kind === 'run_stopped');
    },
  };
}

describe('model: branches, waits and loops', () => {
  it('parses each new step and refuses what has no meaning', () => {
    const parsed = program([
      ifStep([doorIs('on')], [lampOn], [lampOff]),
      { kind: 'choose', options: [{ conditions: [doorIs('on')], steps: [lampOn] }], default: [fanOn] },
      { kind: 'wait_for', triggers: [doorBecomes('off')], timeoutSeconds: 600 },
      { kind: 'wait_for', condition: doorIs('off'), timeoutSeconds: 60, continueOnTimeout: false },
      { kind: 'repeat', count: 3, steps: [lampOn, { kind: 'wait', seconds: 1 }] },
      { kind: 'repeat', until: [doorIs('off')], steps: [lampOn] },
      { kind: 'condition', conditions: [{ kind: 'not', condition: { kind: 'wait_timed_out' } }] },
    ]);
    expect(parsed.steps.map((s) => s.kind)).toEqual([
      'if',
      'choose',
      'wait_for',
      'wait_for',
      'repeat',
      'repeat',
      'condition',
    ]);
    expect(parsed.steps[2]).toMatchObject({ continueOnTimeout: true });

    const refused = (step: unknown) =>
      !HouseAutomationProgram.safeParse({ revision: 1, triggers: [helperOn], steps: [step] }).success;
    expect(refused({ kind: 'repeat', count: 2, while: [doorIs('on')], steps: [lampOn] })).toBe(true);
    expect(refused({ kind: 'repeat', count: 101, steps: [lampOn] })).toBe(true);
    expect(refused({ kind: 'wait_for', timeoutSeconds: 60 })).toBe(true);
    expect(
      refused({
        kind: 'wait_for',
        triggers: [doorBecomes('on')],
        condition: doorIs('on'),
        timeoutSeconds: 60,
      }),
    ).toBe(true);
    expect(refused({ kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 86_401 })).toBe(true);
    expect(
      refused({
        kind: 'wait_for',
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 5 } }],
        timeoutSeconds: 60,
      }),
    ).toBe(true);
    expect(
      refused({ kind: 'wait_for', condition: { ...doorIs('on'), forSeconds: 5 }, timeoutSeconds: 60 }),
    ).toBe(true);
    expect(
      refused({
        kind: 'choose',
        options: Array.from({ length: 11 }, () => ({ conditions: [doorIs('on')], steps: [lampOn] })),
      }),
    ).toBe(true);
    // A wait that ends the whole run when its time runs out can't also go on.
    const endsRun = {
      kind: 'wait_for',
      triggers: [doorBecomes('on')],
      timeoutSeconds: 60,
      onTimeout: 'end_run',
    };
    expect(refused(endsRun)).toBe(true);
    expect(refused({ ...endsRun, continueOnTimeout: false })).toBe(false);
  });

  it('refuses a wait check among the checks before any step', () => {
    const before = (condition: unknown) =>
      validateHouseAutomationStructure(program([lampOn], { conditions: [condition] }));
    expect(before({ kind: 'wait_timed_out' })).toEqual([
      { code: 'wait_check_before_steps', path: 'conditions[0]' },
    ]);
    expect(
      before({
        kind: 'any',
        conditions: [doorIs('on'), { kind: 'not', condition: { kind: 'wait_timed_out' } }],
      }),
    ).toEqual([{ code: 'wait_check_before_steps', path: 'conditions[0]' }]);
    expect(before(doorIs('on'))).toEqual([]);
  });

  it('limits how deep branches nest, alone and together with named sequences', () => {
    const nest = (depth: number): unknown =>
      depth === 0 ? lampOn : ifStep([doorIs('on')], [nest(depth - 1)]);
    expect(
      HouseAutomationProgram.safeParse({ revision: 1, triggers: [helperOn], steps: [nest(MAX_BLOCK_DEPTH)] })
        .success,
    ).toBe(true);
    expect(
      HouseAutomationProgram.safeParse({
        revision: 1,
        triggers: [helperOn],
        steps: [nest(MAX_BLOCK_DEPTH + 1)],
      }).success,
    ).toBe(false);

    // Five branches deep is fine alone; a named sequence called at the bottom sits one level too deep.
    const seq = HouseSequenceDefinition.parse({ id: 'hsq_deep', name: 'Deep', revision: 1, steps: [lampOn] });
    const deepCall = (depth: number): unknown =>
      depth === 0
        ? { kind: 'sequence', sequenceId: 'hsq_deep' }
        : ifStep([doorIs('on')], [deepCall(depth - 1)]);
    const tooDeep = program([deepCall(MAX_BLOCK_DEPTH)]);
    expect(validateHouseAutomationStructure(tooDeep, () => seq).map((p) => p.code)).toContain(
      'sequence_depth_exceeded',
    );
    expect(validateHouseAutomationStructure(program([deepCall(4)]), () => seq)).toEqual([]);

    // A named sequence counts its own branches: five deep inside it, it sits one level too deep when called.
    const fiveDeep = HouseSequenceDefinition.parse({
      id: 'hsq_five',
      name: 'Five',
      revision: 1,
      steps: [nest(MAX_BLOCK_DEPTH)],
    });
    const fourDeep = HouseSequenceDefinition.parse({ ...fiveDeep, steps: [nest(MAX_BLOCK_DEPTH - 1)] });
    expect(validateHouseSequenceStructure(fiveDeep, () => fiveDeep).map((p) => p.code)).toEqual([
      'sequence_depth_exceeded',
    ]);
    expect(validateHouseSequenceStructure(fourDeep, () => fourDeep)).toEqual([]);
  });

  it('checks step ids and check depth inside branches, and counts a repeat as often as it runs', () => {
    const dup = program([lampOn, ifStep([doorIs('on')], [{ ...lampOff, id: 'a' }], [{ ...fanOn, id: 'a' }])]);
    expect(validateHouseAutomationStructure(dup).map((p) => p.code)).toEqual(['duplicate_step_id']);

    let deep: unknown = doorIs('on');
    for (let i = 0; i < 4; i++) deep = { kind: 'not', condition: deep };
    const deepCheck = program([{ kind: 'condition', conditions: [deep] }]);
    expect(validateHouseAutomationStructure(deepCheck)).toEqual([
      { code: 'condition_depth_exceeded', path: 'steps[0].conditions[0]' },
    ]);

    const six = Array.from({ length: 6 }, () => lampOn);
    const big = program([{ kind: 'repeat', count: 100, steps: six }]);
    expect(validateHouseAutomationStructure(big, () => undefined).map((p) => p.code)).toEqual([
      'expanded_steps_exceeded',
    ]);
    expect(checkHouseAutomationAllowed(big, lookup())).toMatchObject({
      allowed: false,
      code: 'expanded_steps_exceeded',
    });
  });
});

describe('engine: branches', () => {
  it('runs then or else by the check, and the first choose option that holds or the default', async () => {
    const steps = [
      ifStep([doorIs('on')], [lampOn], [lampOff]),
      {
        kind: 'choose',
        options: [
          { conditions: [doorIs('on')], steps: [fanOn] },
          { conditions: [doorIs('off')], steps: [lampOn, fanOn] },
        ],
        default: [lampOff],
      },
    ];
    const closed = harness(steps);
    await closed.engine.start();
    await closed.fire();
    expect(closed.calls).toEqual(['hdv_lamp:turn_off', 'hdv_lamp:turn_on', 'hdv_fan:turn_on']);

    const open = harness(steps, { doorOpen: true });
    await open.engine.start();
    await open.fire();
    expect(open.calls).toEqual(['hdv_lamp:turn_on', 'hdv_fan:turn_on']);
    expect(open.ends().map((e) => e.kind)).toEqual(['run_completed']);
  });

  it('runs only the first of two choose options that both hold', async () => {
    const h = harness(
      [
        {
          kind: 'choose',
          options: [
            { conditions: [doorIs('on')], steps: [lampOn] },
            { conditions: [doorIs('on')], steps: [fanOn] },
          ],
          default: [lampOff],
        },
      ],
      { doorOpen: true },
    );
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
  });

  it('stops the run at a branch that would sit too deep while running', async () => {
    // Saved alone the sequence is fine; called from an automation its fifth branch sits one level too deep.
    const nest = (depth: number): unknown =>
      depth === 0 ? lampOn : ifStep([doorIs('off')], [nest(depth - 1)]);
    const h = harness([{ kind: 'sequence', sequenceId: 'hsq_deep' }, fanOn], {
      sequences: [{ id: 'hsq_deep', name: 'Deep', revision: 1, steps: [nest(MAX_BLOCK_DEPTH)] }],
    });
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual([]);
    expect(h.events).toContainEqual(
      expect.objectContaining({ kind: 'step_refused', code: 'sequence_depth_exceeded' }),
    );
    expect(h.ends()).toEqual([expect.objectContaining({ kind: 'run_stopped', reason: 'step_error' })]);
  });

  it('goes on after a choose with no option and no default, and after an if without else', async () => {
    const h = harness([
      { kind: 'choose', options: [{ conditions: [doorIs('on')], steps: [fanOn] }] },
      ifStep([doorIs('on')], [fanOn]),
      lampOn,
    ]);
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
  });

  it('ends the run quietly at a check that doesn’t hold, but only the named sequence it is in', async () => {
    const top = harness([lampOn, { kind: 'condition', conditions: [doorIs('on')] }, fanOn]);
    await top.engine.start();
    await top.fire();
    expect(top.calls).toEqual(['hdv_lamp:turn_on']);
    expect(top.ends()).toEqual([expect.objectContaining({ kind: 'run_completed', endedBy: 'condition' })]);

    const inSequence = harness([{ kind: 'sequence', sequenceId: 'hsq_check' }, fanOn], {
      sequences: [
        {
          id: 'hsq_check',
          name: 'Check',
          revision: 1,
          steps: [
            ifStep([doorIs('off')], [{ kind: 'condition', conditions: [doorIs('on')] }, lampOn]),
            lampOff,
          ],
        },
      ],
    });
    await inSequence.engine.start();
    await inSequence.fire();
    expect(inSequence.calls).toEqual(['hdv_fan:turn_on']);
    expect(inSequence.ends()).toEqual([expect.objectContaining({ kind: 'run_completed' })]);
    expect(inSequence.ends()[0]).not.toHaveProperty('endedBy');
  });
});

describe('engine: wait_for', () => {
  it('goes on when what it waits for happens, and records that it didn’t time out', async () => {
    const h = harness([
      { kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600 },
      ifStep([{ kind: 'wait_timed_out' }], [fanOn], [lampOn]),
    ]);
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual([]);
    await h.clock.advance(60_000, h.flush);
    await h.door(true, '2026-06-21T10:01:00Z');
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
    expect(h.engine.activeRunIds()).toEqual([]);
    expect(h.engine.nextWakeAt()).toBeNull();
  });

  it('goes on after its time runs out, or ends quietly when told not to', async () => {
    const goesOn = harness([
      { kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600 },
      ifStep([{ kind: 'wait_timed_out' }], [fanOn], [lampOn]),
    ]);
    await goesOn.engine.start();
    await goesOn.fire();
    await goesOn.clock.advance(600_000, goesOn.flush);
    expect(goesOn.calls).toEqual(['hdv_fan:turn_on']);
    // A change after the wait ended starts nothing more.
    await goesOn.door(true, '2026-06-21T10:11:00Z');
    expect(goesOn.calls).toEqual(['hdv_fan:turn_on']);

    const stops = harness([
      { kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600, continueOnTimeout: false },
      lampOn,
    ]);
    await stops.engine.start();
    await stops.fire();
    await stops.clock.advance(600_000, stops.flush);
    expect(stops.calls).toEqual([]);
    expect(stops.ends()).toEqual([
      expect.objectContaining({ kind: 'run_completed', endedBy: 'wait_timeout' }),
    ]);
  });

  it('ends the whole run, also from inside a named sequence, when a wait meant to last for good runs out', async () => {
    const h = harness([{ kind: 'sequence', sequenceId: 'hsq_wait' }, lampOff], {
      sequences: [
        {
          id: 'hsq_wait',
          name: 'Wait',
          revision: 1,
          steps: [
            {
              kind: 'wait_for',
              triggers: [doorBecomes('on')],
              timeoutSeconds: 86_400,
              continueOnTimeout: false,
              onTimeout: 'end_run',
            },
            lampOn,
          ],
        },
      ],
    });
    await h.engine.start();
    await h.fire();
    await h.clock.advance(86_401_000, h.flush);
    expect(h.calls).toEqual([]);
    expect(h.ends()).toEqual([expect.objectContaining({ kind: 'run_completed', endedBy: 'wait_timeout' })]);
  });

  it('waits for a held trigger the whole hold, and only for changes after it started', async () => {
    const h = harness(
      [{ kind: 'wait_for', triggers: [doorBecomes('on', 30)], timeoutSeconds: 600 }, lampOn],
      {
        doorOpen: true,
      },
    );
    await h.engine.start();
    await h.fire();
    // Already open when the wait starts: Home Assistant waits for the next change too.
    await h.clock.advance(60_000, h.flush);
    expect(h.calls).toEqual([]);
    await h.door(false, '2026-06-21T10:01:00Z');
    await h.door(true, '2026-06-21T10:01:00Z');
    await h.clock.advance(20_000, h.flush);
    expect(h.calls).toEqual([]);
    await h.clock.advance(10_000, h.flush);
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
  });

  it('waits for a condition, going on at once when it already holds', async () => {
    const h = harness([{ kind: 'wait_for', condition: doorIs('off'), timeoutSeconds: 600 }, lampOn], {
      doorOpen: true,
    });
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual([]);
    await h.door(false);
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);

    const already = harness([{ kind: 'wait_for', condition: doorIs('off'), timeoutSeconds: 600 }, lampOn]);
    await already.engine.start();
    await already.fire();
    expect(already.calls).toEqual(['hdv_lamp:turn_on']);
  });

  it('ends with the engine like a wait does, and nothing resumes it after a restart', async () => {
    const steps = [{ kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600 }, lampOn];
    const h = harness(steps);
    await h.engine.start();
    await h.fire();
    h.engine.stop();
    expect(h.ends()).toEqual([expect.objectContaining({ kind: 'run_stopped', reason: 'stopped' })]);
    expect(h.engine.nextWakeAt()).toBeNull();

    await h.engine.start({ lastActiveAt: h.clock.now() });
    await h.door(true);
    await h.clock.advance(700_000, h.flush);
    expect(h.calls).toEqual([]);
    expect(h.engine.activeRunIds()).toEqual([]);
  });

  it('drops the wait of a run restarted by a new trigger', async () => {
    const h = harness([{ kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600 }, lampOn]);
    await h.engine.start();
    await h.fire();
    await h.fire();
    expect(h.engine.activeRunIds()).toHaveLength(1);
    expect(h.engine.waitingRunIds()).toEqual(h.engine.activeRunIds());
    await h.door(true);
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
    expect(h.engine.waitingRunIds()).toEqual([]);
  });

  it('starts nothing for a wait whose run the same change restarted', async () => {
    const h = harness([{ kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600 }, lampOn], {
      program: { mode: 'restart', triggers: [doorBecomes('on')] },
    });
    await h.engine.start();
    await h.door(true, '2026-06-21T10:00:01Z');
    await h.door(false, '2026-06-21T10:00:02Z');
    await h.door(true, '2026-06-21T10:00:03Z');
    const started = h.events.filter((e) => e.kind === 'run_started');
    expect(started.map((e) => e.automationId)).toEqual(['aut_flow', 'aut_flow']);
    expect(h.ends()).toEqual([expect.objectContaining({ kind: 'run_stopped', reason: 'restarted' })]);
    expect(h.engine.activeRunIds()).toHaveLength(1);
    expect(h.engine.waitingRunIds()).toEqual(h.engine.activeRunIds());
  });

  it('forgets a wait when its automation changes and when the engine stops', async () => {
    const steps = [{ kind: 'wait_for', triggers: [doorBecomes('on')], timeoutSeconds: 600 }, lampOn];
    const changed = harness(steps);
    await changed.engine.start();
    await changed.fire();
    expect(changed.engine.waitingRunIds()).toHaveLength(1);
    changed.engine.upsertAutomation(
      HouseAutomationEntry.parse({ id: 'aut_flow', program: { ...program([lampOff]), revision: 2 } }),
    );
    expect(changed.engine.waitingRunIds()).toEqual([]);
    expect(changed.ends()).toEqual([expect.objectContaining({ reason: 'revision_changed' })]);

    const inSequence = harness([{ kind: 'sequence', sequenceId: 'hsq_wait' }, fanOn], {
      sequences: [{ id: 'hsq_wait', name: 'Wait', revision: 1, steps }],
    });
    await inSequence.engine.start();
    await inSequence.fire();
    expect(inSequence.engine.waitingRunIds()).toHaveLength(1);
    inSequence.engine.upsertSequence(
      HouseSequenceDefinition.parse({ id: 'hsq_wait', name: 'Wait', revision: 2, steps: [lampOff] }),
    );
    expect(inSequence.engine.waitingRunIds()).toEqual([]);

    const stopped = harness(steps);
    await stopped.engine.start();
    await stopped.fire();
    stopped.engine.stop();
    expect(stopped.engine.waitingRunIds()).toEqual([]);
  });
});

describe('engine: repeat', () => {
  it('repeats a count with a wait in each round', async () => {
    const h = harness([{ kind: 'repeat', count: 3, steps: [lampOn, { kind: 'wait', seconds: 10 }] }, fanOn]);
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
    await h.clock.advance(30_000, h.flush);
    expect(h.calls).toEqual(['hdv_lamp:turn_on', 'hdv_lamp:turn_on', 'hdv_lamp:turn_on', 'hdv_fan:turn_on']);
  });

  it('repeats while a check holds, and until one does', async () => {
    const whileOpen = harness(
      [{ kind: 'repeat', while: [doorIs('on')], steps: [lampOn, { kind: 'wait', seconds: 60 }] }, fanOn],
      { doorOpen: true },
    );
    await whileOpen.engine.start();
    await whileOpen.fire();
    await whileOpen.clock.advance(120_000, whileOpen.flush);
    await whileOpen.door(false, '2026-06-21T10:02:30Z');
    await whileOpen.clock.advance(60_000, whileOpen.flush);
    expect(whileOpen.calls).toEqual([
      'hdv_lamp:turn_on',
      'hdv_lamp:turn_on',
      'hdv_lamp:turn_on',
      'hdv_fan:turn_on',
    ]);

    const neverOpen = harness([{ kind: 'repeat', while: [doorIs('on')], steps: [lampOn] }, fanOn]);
    await neverOpen.engine.start();
    await neverOpen.fire();
    expect(neverOpen.calls).toEqual(['hdv_fan:turn_on']);

    const untilClosed = harness([{ kind: 'repeat', until: [doorIs('off')], steps: [lampOn] }, fanOn]);
    await untilClosed.engine.start();
    await untilClosed.fire();
    expect(untilClosed.calls).toEqual(['hdv_lamp:turn_on', 'hdv_fan:turn_on']);
  });

  it('pauses a moment between rounds that sent a command without waiting, and sends at most 100', async () => {
    const h = harness([{ kind: 'repeat', while: [doorIs('off')], steps: [fanOn] }, lampOn]);
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual(['hdv_fan:turn_on']);
    await h.clock.advance(REPEAT_ROUND_PAUSE_MS - 1, h.flush);
    expect(h.calls).toHaveLength(1);
    await h.clock.advance(1, h.flush);
    expect(h.calls).toHaveLength(2);
    await h.clock.advance(60_000, h.flush);
    expect(h.calls).toEqual(Array.from({ length: MAX_REPEAT_ROUNDS }, () => 'hdv_fan:turn_on'));
    expect(h.ends()).toEqual([
      expect.objectContaining({ kind: 'run_stopped', reason: 'repeat_limit_reached' }),
    ]);

    // The loop's check is read after the pause: a change during it ends the loop.
    const stops = harness([{ kind: 'repeat', while: [doorIs('off')], steps: [fanOn] }, lampOn]);
    await stops.engine.start();
    await stops.fire();
    await stops.door(true);
    await stops.clock.advance(REPEAT_ROUND_PAUSE_MS, stops.flush);
    expect(stops.calls).toEqual(['hdv_fan:turn_on', 'hdv_lamp:turn_on']);
  });

  it('stops a loop that never lets go after its most rounds, and a run past its step budget', async () => {
    const forever = harness(
      [{ kind: 'repeat', while: [doorIs('on')], steps: [{ kind: 'wait', seconds: 1 }] }, fanOn],
      {
        doorOpen: true,
      },
    );
    await forever.engine.start();
    await forever.fire();
    await forever.clock.advance(200_000, forever.flush);
    expect(forever.calls).toEqual([]);
    expect(forever.ends()).toEqual([
      expect.objectContaining({ kind: 'run_stopped', reason: 'repeat_limit_reached' }),
    ]);

    // Six steps a round reach the run's 500-step budget before the loop's 100 rounds.
    const busy = harness(
      [
        {
          kind: 'repeat',
          while: [doorIs('on')],
          steps: [lampOn, lampOff, { kind: 'wait', seconds: 1 }, fanOn, lampOn, lampOff],
        },
      ],
      { doorOpen: true },
    );
    await busy.engine.start();
    await busy.fire();
    await busy.clock.advance(200_000, busy.flush);
    expect(busy.ends()).toEqual([
      expect.objectContaining({ kind: 'run_stopped', reason: 'step_budget_exceeded' }),
    ]);
  });
});

describe('safety inside branches', () => {
  it('refuses an unlock inside an else at save time like a top-level unlock', () => {
    const topLevel = checkHouseAutomationAllowed(program([unlock]), lookup());
    const inElse = checkHouseAutomationAllowed(
      program([lampOn, ifStep([doorIs('on')], [lampOn], [unlock])]),
      lookup(),
    );
    expect(topLevel).toMatchObject({ allowed: false, code: 'unlock_not_allowed' });
    expect(inElse).toEqual({ allowed: false, code: 'unlock_not_allowed', actionIndex: 1 });
    for (const step of [
      { kind: 'choose', options: [{ conditions: [doorIs('on')], steps: [lampOn] }], default: [unlock] },
      { kind: 'repeat', count: 2, steps: [lampOn, unlock] },
      ifStep([doorIs('on')], [{ kind: 'repeat', until: [doorIs('on')], steps: [unlock] }]),
    ]) {
      expect(checkHouseAutomationAllowed(program([step]), lookup())).toMatchObject({
        code: 'unlock_not_allowed',
      });
    }
  });

  it('keeps the siren and watering rules inside branches', () => {
    const siren = {
      kind: 'capability',
      deviceId: 'hdv_siren',
      capabilityId: 'hcp_siren',
      command: { kind: 'turn_on' },
    };
    const water = {
      kind: 'capability',
      deviceId: 'hdv_valve',
      capabilityId: 'hcp_valve',
      command: { kind: 'turn_on' },
    };
    expect(checkHouseAutomationAllowed(program([ifStep([doorIs('on')], [siren])]), lookup())).toMatchObject({
      code: 'siren_requires_alarm_trigger',
    });
    expect(
      checkHouseAutomationAllowed(program([{ kind: 'repeat', count: 2, steps: [water] }]), lookup()),
    ).toMatchObject({ code: 'watering_duration_required' });
  });

  it('refuses an unlock inside a branch at run time and gives a watering valve its deadline there', async () => {
    const h = harness([
      ifStep([doorIs('off')], [{ ...unlock, onError: 'continue' }, lampOn]),
      {
        kind: 'choose',
        options: [
          {
            conditions: [doorIs('off')],
            steps: [
              {
                kind: 'capability',
                deviceId: 'hdv_valve',
                capabilityId: 'hcp_valve',
                command: { kind: 'turn_on' },
                durationSeconds: 600,
              },
            ],
          },
        ],
      },
    ]);
    await h.engine.start();
    await h.fire();
    expect(h.events).toContainEqual(
      expect.objectContaining({ kind: 'step_refused', code: 'unlock_not_allowed' }),
    );
    expect(h.calls).toEqual(['hdv_lamp:turn_on', 'hdv_valve:turn_on']);
    expect(h.engine.snapshotDeadlines()).toEqual([
      expect.objectContaining({ kind: 'watering', deviceId: 'hdv_valve' }),
    ]);
    await h.clock.advance(600_000, h.flush);
    expect(h.calls).toEqual(['hdv_lamp:turn_on', 'hdv_valve:turn_on', 'hdv_valve:turn_off']);
  });

  it('stops the run at a failure inside a branch when the step says so', async () => {
    const h = harness([ifStep([doorIs('off')], [{ ...lampOn, onError: 'stop' }, fanOn]), fanOn]);
    h.setAnswer({ outcome: 'failed' });
    await h.engine.start();
    await h.fire();
    expect(h.calls).toEqual(['hdv_lamp:turn_on']);
    expect(h.ends()).toEqual([expect.objectContaining({ kind: 'run_stopped', reason: 'step_error' })]);
  });
});

describe('placement looks inside branches', () => {
  const place = (steps: unknown[]) =>
    decideHouseAutomationPlacement({ program: program(steps), lookup: lookup() });
  const bridged = {
    kind: 'capability',
    deviceId: 'hdv_bridged',
    capabilityId: 'hcp_bridged',
    command: { kind: 'turn_on' },
  };
  const bridgedOn = { kind: 'state', deviceId: 'hdv_bridged', capabilityId: 'hcp_bridged', is: 'on' };

  it('keeps an all-native program in the house service', () => {
    expect(place([ifStep([doorIs('on')], [lampOn], [fanOn])])).toMatchObject({
      runner: 'house',
    });
  });

  it.each<[string, HouseAutomationStep | Record<string, unknown>]>([
    ['an else', ifStep([doorIs('on')], [lampOn], [bridged])],
    ['a choose check', { kind: 'choose', options: [{ conditions: [bridgedOn], steps: [lampOn] }] }],
    ['a loop', { kind: 'repeat', until: [doorIs('on')], steps: [bridged] }],
    [
      'a wait',
      {
        kind: 'wait_for',
        triggers: [{ ...doorBecomes('on'), deviceId: 'hdv_bridged', capabilityId: 'hcp_bridged' }],
        timeoutSeconds: 60,
      },
    ],
    ['a check step', { kind: 'condition', conditions: [bridgedOn] }],
  ])('runs on the server when a bridged device sits in %s', (_where, step) => {
    expect(place([lampOn, step])).toMatchObject({ ok: true, runner: 'server', reasons: ['uses_bridge'] });
  });
});
