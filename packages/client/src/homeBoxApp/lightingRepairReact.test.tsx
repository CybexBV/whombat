// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  type HomeError,
  type LightingRoutine,
  type RulesLightingInput,
  RulesLightingOutput,
  RulesOperationsOutput,
} from '@whombat/home-api/v2';
import {
  LIGHTING_EXAMPLES,
  LIGHTING_REFS,
  NIGHT_LANDING_BODY,
  NIGHT_LANDING_DRAFT,
  NIGHT_LANDING_REPAIRED,
  NIGHT_LANDING_ROUTINE,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { homeLightingValues } from './lightingRepair';
import { useHomeLightingCompare, useHomeLightingImports, useHomeLightingRepair } from './lightingRepairReact';
import { makeHomeBoxQueryClient } from './react';

const RULE = LIGHTING_REFS.landing;
const OLD = 'landing-motion.presence';
const NEW = 'landing-motion-2.presence';
const DIGEST = 'c0ffee00c0ffee00c0ffee00c0ffee00';

beforeEach(() => {
  // The contract's draft holds until the evening after the landing was repaired; the tests run in that window.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-17T18:06:00+01:00'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The landing's rule as the Home box keeps it: on, with its season, fades, floor and no counterparts. */
const DETAIL = { rule: RULE, name: 'Landing at night', on: true, body: NIGHT_LANDING_BODY, takesOver: [] };

/** What the repair's draft would send: the lamp up and down, both accepted. */
function draftReview(accepts: boolean) {
  const write = (order: number) => ({
    order,
    path: `actions[${order}]`,
    when: [],
    issue: accepts
      ? null
      : { problem: 'unsupported_option', option: 'transition_ms', range: null, blocks: true },
    kind: 'write',
    operation: 'brightness',
    terms: { privilege: 'everyday', retry: 'same_value', feedback: 'reading', unit: '%' },
    device: 'landing-lamp',
    value: 'landing-lamp.brightness',
    inScene: null,
  });
  return RulesOperationsOutput.parse({
    status: 'review',
    review: {
      of: { of: 'draft', draft: LIGHTING_REFS.draft },
      at: '2026-12-17T18:05:30+01:00',
      catalogue: 2,
      digest: DIGEST,
      complete: true,
      accepts,
      counts: {
        effects: 2,
        writes: 2,
        scenes: 0,
        quiet: 0,
        waits: 0,
        other: 0,
        issues: accepts ? 0 : 2,
        blocking: accepts ? 0 : 2,
      },
      partialScenes: [],
      partialScenesMore: 0,
      held: null,
      grant: accepts
        ? {
            catalogue: 2,
            digest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
            operations: [{ operation: 'brightness', digest: '0b1a2c3d4e5f60718293a4b5c6d7e8f9' }],
          }
        : null,
      from: 0,
      effects: [write(0), write(1)],
      next: null,
    },
  });
}

interface Options {
  /** The body the repair's draft carries; the routine's own with the new sensor unless said. */
  draftBody?: unknown;
  accepts?: boolean;
  saveError?: HomeError;
  routine?: RulesLightingOutput;
}

/**
 * The landing's Home box for one owner's session: it answers `rules.lighting` as the contract's examples do, checks a
 * repair's digest and replacements again, and records every call. Every answer is parsed by the contract first.
 */
function standIn(options: Options = {}) {
  let routine: LightingRoutine = NIGHT_LANDING_ROUTINE as unknown as LightingRoutine;
  let open = true;
  let same = true;
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const lighting = (input: RulesLightingInput): unknown => {
    switch (input.action) {
      case 'routine':
        return options.routine ?? { status: 'routine', routine };
      case 'repair': {
        const refused = (why: string, value: string | null = null, digest: string | null = null) => ({
          status: 'refused',
          why,
          rule: RULE,
          value,
          digest,
        });
        if (input.seen !== routine.digest) return refused('changed', null, routine.digest);
        const used = homeLightingValues(routine);
        for (const r of input.replace) {
          if (!used.has(r.from)) return refused('not_in_routine', r.from);
          if (used.has(r.to)) return refused('in_use', r.to);
          const offered = routine.problems.some(
            (p) => p.value === r.from && p.candidates.some((c) => c.value === r.to),
          );
          if (!offered) return refused('not_candidate', r.to);
        }
        return {
          ...LIGHTING_EXAMPLES.repair.output,
          draft: { ...NIGHT_LANDING_DRAFT, body: options.draftBody ?? NIGHT_LANDING_DRAFT.body },
        };
      }
      case 'compare':
        return { ...LIGHTING_EXAMPLES.compare.output, a: input.a, b: input.b };
      case 'imports':
        return LIGHTING_EXAMPLES.imports.output;
      default:
        return LIGHTING_EXAMPLES.options.output;
    }
  };
  const app: HomeAppApi = {
    reviewSession: () => (open ? () => open && same : null),
    call: (async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input });
      if (!open) throw new HomeBoxV2Error({ code: 'unreachable', since: '2026-12-17T18:06:00+01:00' });
      switch (name) {
        case 'rules.lighting':
          return RulesLightingOutput.parse(lighting(input as RulesLightingInput));
        case 'rule':
          return DETAIL;
        case 'rules.operations':
          return draftReview(options.accepts ?? true);
        case 'rules.save':
          if (options.saveError) throw new HomeBoxV2Error(options.saveError);
          routine = NIGHT_LANDING_REPAIRED as unknown as LightingRoutine;
          return { ...DETAIL, body: NIGHT_LANDING_DRAFT.body };
        default:
          throw new HomeBoxV2Error({ code: 'unknown_call', call: name } as HomeError);
      }
    }) as HomeAppApi['call'],
  };
  return {
    app,
    calls,
    names: () => calls.map((c) => c.name),
    goOffline: () => {
      open = false;
    },
    changeSession: () => {
      same = false;
    },
    moveOn: () => {
      routine = { ...routine, digest: 'ffffffffffffffffffffffffffffffff' };
    },
  };
}

function render<T>(hook: () => T) {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return renderHook(hook, { wrapper });
}

async function readyToCheck(box: ReturnType<typeof standIn>) {
  const hook = render(() => useHomeLightingRepair(box.app, RULE));
  await waitFor(() => expect(hook.result.current.phase).toBe('routine'));
  act(() => hook.result.current.pick(OLD, NEW));
  return hook;
}

describe('repairing a lighting routine in the person’s session', () => {
  it('reads, checks, reviews and saves only when asked, naming the review, never switching anything', async () => {
    const box = standIn();
    const hook = render(() => useHomeLightingRepair(box.app, RULE));
    await waitFor(() => expect(hook.result.current.phase).toBe('routine'));
    expect(hook.result.current.canCheck).toBe(false);
    act(() => hook.result.current.pick(OLD, 'attic-spots.brightness'));
    expect(hook.result.current.picks.size).toBe(0);
    act(() => hook.result.current.pick(OLD, NEW));
    expect(hook.result.current.replace).toEqual([{ from: OLD, to: NEW }]);
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.phase).toBe('draft'));
    await waitFor(() => expect(hook.result.current.reviewed).toBe(DIGEST));
    expect(box.names()).not.toContain('rules.save');
    expect(hook.result.current.canSave).toBe(true);
    act(() => hook.result.current.save());
    await waitFor(() => expect(hook.result.current.saved).toBe('on'));
    await waitFor(() => expect(hook.result.current.phase).toBe('routine'));
    const save = box.calls.find((c) => c.name === 'rules.save');
    expect(save?.input).toEqual({ draft: LIGHTING_REFS.draft, reviewed: DIGEST });
    expect(box.names().filter((n) => n === 'rules.save')).toHaveLength(1);
    expect(box.names()).not.toContain('rules.switch');
    expect(hook.result.current.routine?.problems).toEqual([]);
    expect(hook.result.current.picks.size).toBe(0);
  });

  it('never saves a review it couldn’t read as accepted', async () => {
    const box = standIn({ accepts: false });
    const hook = await readyToCheck(box);
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.review.state).toBe('ready'));
    expect(hook.result.current.reviewed).toBeNull();
    expect(hook.result.current.canSave).toBe(false);
    act(() => hook.result.current.save());
    expect(box.names()).not.toContain('rules.save');
  });

  it('drops a draft that would change more than the chosen sensor', async () => {
    const changedFade = {
      ...NIGHT_LANDING_DRAFT.body,
      do: [{ do: 'set', device: 'landing-lamp', control: 'brightness', value: 60, transitionMs: 1500 }],
    };
    const box = standIn({ draftBody: changedFade });
    const hook = await readyToCheck(box);
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.notice).toEqual({ code: 'mismatch' }));
    expect(hook.result.current.phase).toBe('routine');
    expect(hook.result.current.repair).toBeNull();
    expect(box.names()).not.toContain('rules.operations');
    expect(box.names()).not.toContain('rules.save');
  });

  it('reads again when the routine changed since it was seen, keeping a pick that still holds', async () => {
    const box = standIn();
    const hook = await readyToCheck(box);
    box.moveOn();
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.notice).toEqual({ code: 'changed' }));
    await waitFor(() => expect(hook.result.current.phase).toBe('routine'));
    expect(hook.result.current.routine?.digest).toBe('ffffffffffffffffffffffffffffffff');
    expect([...hook.result.current.picks]).toEqual([[OLD, NEW]]);
  });

  it('names a refused replacement and drops the pick', async () => {
    const box = standIn();
    const hook = render(() => useHomeLightingRepair(box.app, RULE));
    await waitFor(() => expect(hook.result.current.phase).toBe('routine'));
    // The Home box no longer offers the new sensor by the time the repair is checked.
    act(() => hook.result.current.pick(OLD, NEW));
    const routine = box.app.call;
    box.app.call = (async (name: string, input: never) => {
      if (name === 'rules.lighting' && (input as { action: string }).action === 'repair')
        return RulesLightingOutput.parse({
          status: 'refused',
          why: 'not_candidate',
          rule: RULE,
          value: NEW,
          digest: null,
        });
      return routine(name as never, input);
    }) as HomeAppApi['call'];
    act(() => hook.result.current.check());
    await waitFor(() =>
      expect(hook.result.current.notice).toEqual({
        code: 'not_candidate',
        value: NEW,
        name: 'Landing motion by the window',
      }),
    );
    await waitFor(() => expect(hook.result.current.phase).toBe('routine'));
    expect(hook.result.current.picks.size).toBe(0);
  });

  it('drops everything when the session changes, and says the person is offline', async () => {
    const box = standIn();
    const hook = await readyToCheck(box);
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.phase).toBe('draft'));
    box.changeSession();
    await waitFor(() => expect(hook.result.current.failure).toBe('session'), { timeout: 3000 });
    expect(hook.result.current.repair).toBeNull();
    act(() => hook.result.current.save());
    expect(box.names()).not.toContain('rules.save');
    box.goOffline();
    act(() => hook.result.current.read());
    await waitFor(() => expect(hook.result.current.failure).toBe('offline'));
  });

  it('keeps the draft and reads its review again when the save says what it does changed', async () => {
    const box = standIn({
      saveError: {
        code: 'expired',
        operation: { problem: 'review_changed', at: null, scene: null, option: null, range: null },
      } as HomeError,
    });
    const hook = await readyToCheck(box);
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.canSave).toBe(true));
    const reviews = box.names().filter((n) => n === 'rules.operations').length;
    act(() => hook.result.current.save());
    await waitFor(() => expect(hook.result.current.notice?.code).toBe('refusal'));
    expect(hook.result.current.phase).toBe('draft');
    await waitFor(() =>
      expect(box.names().filter((n) => n === 'rules.operations').length).toBeGreaterThan(reviews),
    );
  });

  it('says a save that got no answer may have happened and drops the draft', async () => {
    const box = standIn({ saveError: { code: 'unreachable', since: '2026-12-17T18:06:00+01:00' } });
    const hook = await readyToCheck(box);
    act(() => hook.result.current.check());
    await waitFor(() => expect(hook.result.current.canSave).toBe(true));
    act(() => hook.result.current.save());
    await waitFor(() => expect(hook.result.current.notice).toEqual({ code: 'saveUnsure' }));
    expect(hook.result.current.repair).toBeNull();
  });

  it('reads a rule that isn’t a routine as its gaps, and an older Home box as unsupported', async () => {
    const gaps = standIn({ routine: LIGHTING_EXAMPLES.notLighting.output as unknown as RulesLightingOutput });
    const a = render(() => useHomeLightingRepair(gaps.app, RULE));
    await waitFor(() => expect(a.result.current.phase).toBe('not_lighting'));
    expect(a.result.current.gaps?.gaps[0]?.code).toBe('flow_step');
    const older: HomeAppApi = {
      call: (async () => {
        throw new HomeBoxV2Error({ code: 'unknown_call', call: 'rules.lighting' } as HomeError);
      }) as HomeAppApi['call'],
    };
    const b = render(() => useHomeLightingRepair(older, RULE));
    await waitFor(() => expect(b.result.current.failure).toBe('unsupported'));
  });

  it('reads nothing while not enabled', async () => {
    const box = standIn();
    const hook = render(() => useHomeLightingRepair(box.app, RULE, false));
    await act(async () => {});
    expect(hook.result.current.phase).toBe('idle');
    expect(box.calls).toEqual([]);
  });
});

describe('comparing routines and Bring in’s lights', () => {
  it('compares this routine with another', async () => {
    const box = standIn();
    const hook = render(() => useHomeLightingCompare(box.app, RULE));
    act(() => hook.result.current.compare(LIGHTING_REFS.landingImported));
    await waitFor(() => expect(hook.result.current.state.state).toBe('differs'));
    expect(box.calls[0]?.input).toEqual({ action: 'compare', a: LIGHTING_REFS.landingImported, b: RULE });
  });

  it('reads Bring in’s lights on movement', async () => {
    const box = standIn();
    const hook = render(() => useHomeLightingImports(box.app));
    await waitFor(() => expect(hook.result.current.imports.state).toBe('ready'));
    const state = hook.result.current.imports;
    expect(state.state === 'ready' && state.imports.total).toBe(3);
  });
});
