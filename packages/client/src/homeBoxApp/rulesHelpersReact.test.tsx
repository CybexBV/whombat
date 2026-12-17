// @vitest-environment jsdom
/**
 * Helpers through `rules.helpers` (Home API 2.29) in the shared hook: a Home box at 2.29 lists, saves, sets and removes
 * every kind there, counters included, and undoes through the workshop's ticket; one below never hears of the call; what
 * Bring in did is paged, those that need a person on request; Change opens the helper's form; and while the session is
 * away nothing is sent. The stand-in Home box reads every input and answer through the contract.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  counterAfter,
  type HomeRole,
  type ImportedHelperRow,
  type RulesHelperRow,
  RulesHelpersInput,
  RulesHelpersOutput,
  RulesWorkshopInput,
  RulesWorkshopOutput,
} from '@whombat/home-api/v2';
import {
  FAN_LEVEL,
  GUESTS_TONIGHT,
  IMPORTED_HELPER_ROWS,
  IMPORTED_HELPERS_SUMMARY,
  WORKSHOP_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { makeHomeBoxQueryClient } from './react';
import { useHomeWorkshopHelpers } from './workshopHelpersReact';

afterEach(cleanup);

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const RULES = [{ rule: 'hr_hallmotionaaaaaa', name: 'Hall light on movement' }];
const NIGHT = 'night-mode';

/** A Home box at 2.29, as far as helpers go, or (`minor` below 29) one that doesn't know the call. */
function fakeHome(minor: number) {
  const night: RulesHelperRow = {
    helper: NIGHT,
    value: `helper.${NIGHT}`,
    name: 'Night mode',
    spec: { kind: 'toggle', initial: null },
    reading: { kind: 'on', on: false },
    text: null,
    endsAt: null,
    usedBy: [],
    usedByMore: 0,
    problem: null,
    revision: 3,
    imported: 'ih_nightmodeaaaaaaa',
  };
  let helpers = [clone(GUESTS_TONIGHT), clone(FAN_LEVEL), night] as unknown as RulesHelperRow[];
  const imported = Object.values(clone(IMPORTED_HELPER_ROWS)) as unknown as ImportedHelperRow[];
  const undos = new Map<string, () => void>();
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  let tickets = 0;
  let session = true;
  const saved = (helper: string, back: () => void) => {
    const undo = `un_rh_${String(++tickets).padStart(4, '0')}`;
    undos.set(undo, back);
    return {
      status: 'saved',
      saved: { what: 'helper', helper },
      undo,
      undoUntil: '2099-01-01T00:00:00+01:00',
    };
  };
  function helpersCall(input: RulesHelpersInput): unknown {
    switch (input.action) {
      case 'helpers':
        return { status: 'helpers', helpers, next: null };
      case 'helper.save': {
        const old = helpers.find((h) => h.helper === input.helper);
        if ((old?.revision ?? null) !== input.revision)
          return { status: 'refused', why: 'conflict', usedBy: [] };
        const before = helpers;
        const row: RulesHelperRow = {
          ...(old ?? night),
          helper: input.helper,
          value: `helper.${input.helper}`,
          name: input.name,
          spec: input.spec,
          reading: input.spec.kind === 'counter' ? { kind: 'count', value: input.spec.initial } : null,
          usedBy: old?.usedBy ?? [],
          revision: (old?.revision ?? 0) + 1,
          imported: old?.imported ?? null,
        };
        helpers = old ? helpers.map((h) => (h === old ? row : h)) : [...helpers, row];
        return saved(input.helper, () => {
          helpers = before;
        });
      }
      case 'helper.remove': {
        const old = helpers.find((h) => h.helper === input.helper);
        if (!old) return { status: 'refused', why: 'not_found', usedBy: [] };
        if (old.usedBy.length)
          return {
            status: 'refused',
            why: 'in_use',
            usedBy: [{ rule: RULES[0]?.rule, name: RULES[0]?.name }],
          };
        const before = helpers;
        helpers = helpers.filter((h) => h !== old);
        return saved(input.helper, () => {
          helpers = before;
        });
      }
      case 'helper.set': {
        const old = helpers.find((h) => h.helper === input.helper);
        if (!old) return { status: 'refused', why: 'not_found', usedBy: [] };
        let row = old;
        const to = input.to;
        if (to.kind === 'counter' && old.spec.kind === 'counter' && old.reading?.kind === 'count') {
          const value = counterAfter(old.spec, old.reading.value, to.change);
          if (value === null) return { status: 'refused', why: 'not_editable', usedBy: [] };
          row = { ...old, reading: { kind: 'count', value } };
        }
        helpers = helpers.map((h) => (h === old ? row : h));
        return { status: 'helper', helper: row, request: input.request, again: false };
      }
      case 'imported': {
        const rows = input.attention ? imported.filter((r) => !r.usable || r.takeover !== null) : imported;
        // Four a page, so the list needs a second one.
        const start = input.after ? Number(input.after.slice(1)) : 0;
        const page = rows.slice(start, start + 4);
        const next = start + 4 < rows.length ? `p${start + 4}` : null;
        return { status: 'imported', summary: IMPORTED_HELPERS_SUMMARY, rows: page, next };
      }
    }
  }
  function workshopCall(input: RulesWorkshopInput): unknown {
    switch (input.action) {
      case 'helpers':
        // 2.21's workshop never carries a counter or a number without a unit.
        return {
          status: 'helpers',
          helpers: helpers
            .filter(
              (h) => h.spec.kind !== 'counter' && !(h.spec.kind === 'number' && h.spec.range.unit === null),
            )
            .map(({ imported: _i, ...row }) => row),
          next: null,
        };
      case 'sources':
        return WORKSHOP_EXAMPLES.sources.output;
      case 'undo': {
        const back = undos.get(input.undo);
        if (!back) return { status: 'refused', why: 'expired', usedBy: [] };
        undos.delete(input.undo);
        back();
        return { status: 'undone', saved: { what: 'helper', helper: 'x' } };
      }
      default:
        throw new Error(`not in this stand-in: ${input.action}`);
    }
  }
  const app: HomeAppApi = {
    reviewSession: () => () => session,
    call: (async (name: string, raw: Record<string, unknown>) => {
      calls.push({ name, input: raw });
      if (name === 'rules') return { rules: RULES, total: RULES.length, next: null };
      if (name === 'rules.helpers') {
        if (minor < 29) throw new Error('unknown_call');
        return RulesHelpersOutput.parse(helpersCall(RulesHelpersInput.parse(raw)));
      }
      if (name === 'rules.workshop')
        return RulesWorkshopOutput.parse(workshopCall(RulesWorkshopInput.parse(raw)));
      throw new Error(`not in this stand-in: ${name}`);
    }) as HomeAppApi['call'],
  };
  return {
    app,
    calls,
    writes: () => calls.filter((c) => !['helpers', 'sources', 'imported'].includes(String(c.input.action))),
    helpers: () => helpers,
    endSession: () => {
      session = false;
    },
  };
}

function setup(options: { minor?: number; role?: HomeRole; offline?: boolean } = {}) {
  const box = fakeHome(options.minor ?? 29);
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    (offline: boolean) =>
      useHomeWorkshopHelpers(box.app, {
        locale: 'en',
        role: options.role ?? 'owner',
        minor: options.minor ?? 29,
        offline,
      }),
    { wrapper, initialProps: options.offline ?? false },
  );
  const view = () => hook.result.current;
  return { box, hook, view };
}

async function ready(view: ReturnType<typeof setup>['view']) {
  await waitFor(() => expect(view().helpers.rows.length).toBeGreaterThan(0));
}

describe('helpers on a Home box at 2.29', () => {
  it('lists every kind through rules.helpers, counters and Bring in’s helpers marked', async () => {
    const { view, box } = setup({ role: 'admin' });
    await ready(view);
    expect(view().spoken).toBe(true);
    expect(box.calls.some((c) => c.name === 'rules.workshop' && c.input.action === 'helpers')).toBe(false);
    const [guests, fan, night] = view().helpers.rows;
    expect(guests).toMatchObject({ kind: 'counter', hand: 'counter', reading: '3', fromBringIn: false });
    expect(fan?.reading).toBe('2');
    expect(night?.fromBringIn).toBe(true);
  });

  it('counts a counter up by hand and shows what Home answered', async () => {
    const { view, box } = setup();
    await ready(view);
    await act(() => view().set('guests-tonight', { kind: 'counter', change: { do: 'increment' } }));
    expect(box.writes().at(-1)).toMatchObject({
      name: 'rules.helpers',
      input: {
        action: 'helper.set',
        helper: 'guests-tonight',
        to: { kind: 'counter', change: { do: 'increment' } },
      },
    });
    await waitFor(() => expect(view().helpers.rows[0]?.reading).toBe('4'));
  });

  it('saves a new counter through rules.helpers and undoes it through the workshop’s ticket', async () => {
    const { view, box } = setup();
    await ready(view);
    expect(view().helpers.rows).toHaveLength(3);
    act(() => view().startNew('counter'));
    expect(view().editor?.kinds).toContain('counter');
    act(() => view().change({ name: 'Doorbell rings' }));
    act(() => view().change({ min: '0', max: '50', step: '1', initial: '0', restore: false }));
    await act(view().save);
    expect(box.writes().at(-1)).toEqual({
      name: 'rules.helpers',
      input: {
        action: 'helper.save',
        helper: 'doorbell-rings',
        revision: null,
        name: 'Doorbell rings',
        spec: { kind: 'counter', min: 0, max: 50, step: 1, initial: 0, restore: false },
      },
    });
    await waitFor(() => expect(view().helpers.rows).toHaveLength(4));
    expect(view().undo).not.toBeNull();
    await act(() => view().undo?.run() ?? Promise.resolve());
    expect(box.writes().at(-1)).toMatchObject({ name: 'rules.workshop', input: { action: 'undo' } });
    await waitFor(() => expect(view().helpers.rows).toHaveLength(3));
  });

  it('keeps a number without a unit when it is edited', async () => {
    const { view, box } = setup();
    await ready(view);
    act(() => view().startEdit('bathroom-fan-level'));
    expect(view().editor).toMatchObject({ unitless: true, draft: { noUnit: true } });
    act(() => view().change({ max: '6' }));
    await act(view().save);
    expect(box.writes().at(-1)?.input).toMatchObject({
      action: 'helper.save',
      revision: 2,
      spec: { kind: 'number', range: { min: 0, max: 6, step: 1, unit: null } },
    });
  });

  it('says why a counter in use can’t be removed', async () => {
    const { view } = setup();
    await ready(view);
    act(() => view().askRemove('bathroom-fan-level'));
    expect(view().removing?.used).toBe(true);
  });
});

describe('what Bring in did', () => {
  it('pages every helper it found, and only those that need a person on request', async () => {
    const { view, box } = setup();
    await waitFor(() => expect(view().imported?.rows.length).toBe(4));
    expect(view().imported?.summary).toMatchObject({ readable: true, attention: 4 });
    expect(view().imported?.more).toBe(true);
    act(() => view().imported?.loadMore());
    await waitFor(() => expect(view().imported?.rows.length).toBe(7));
    expect(box.calls.filter((c) => c.input.action === 'imported').at(-1)?.input).toMatchObject({
      after: 'p4',
    });
    act(() => view().imported?.setAttentionOnly(true));
    await waitFor(() => expect(view().imported?.rows).toHaveLength(4));
    expect(view().imported?.rows.every((r) => r.attention)).toBe(true);
    expect(box.calls.filter((c) => c.input.action === 'imported').at(-1)?.input).toEqual({
      action: 'imported',
      attention: true,
    });
  });

  it('opens the home’s helper an imported row names', async () => {
    const { view } = setup();
    await ready(view);
    await waitFor(() => expect(view().imported?.rows.length).toBeGreaterThan(0));
    const night = view().imported?.rows.find((r) => r.change === NIGHT);
    expect(night?.blocked).toBeTruthy();
    act(() => view().imported?.change(NIGHT));
    await waitFor(() => expect(view().editor?.draft.helper).toBe(NIGHT));
  });
});

describe('a Home box below 2.29', () => {
  it('stays the workshop’s: no counter, no unitless number, no rules.helpers', async () => {
    const { view, box } = setup({ minor: 28 });
    await ready(view);
    expect(view().spoken).toBe(false);
    expect(view().imported).toBeNull();
    expect(view().helpers.rows.map((r) => r.helper)).toEqual([NIGHT]);
    act(() => view().startNew('toggle'));
    expect(view().editor?.kinds).not.toContain('counter');
    expect(view().editor?.unitless).toBe(false);
    await act(() => view().set(NIGHT, { kind: 'counter', change: { do: 'increment' } }));
    expect(box.calls.some((c) => c.name === 'rules.helpers')).toBe(false);
  });
});

describe('while the session is away', () => {
  it('keeps what Home said last and sends nothing', async () => {
    const { view, box, hook } = setup();
    await ready(view);
    await waitFor(() => expect(view().imported?.more).toBe(true));
    hook.rerender(true);
    expect(view().offline).toBe(view().words.offline);
    const before = box.calls.length;
    // Bring in's list stays as it was read: neither the filter nor the next page reads again.
    act(() => view().imported?.setAttentionOnly(true));
    act(() => view().imported?.loadMore());
    expect(view().imported?.attentionOnly).toBe(false);
    await act(() => view().set('guests-tonight', { kind: 'counter', change: { do: 'increment' } }));
    act(() => view().startNew('counter'));
    act(() => view().startEdit('guests-tonight'));
    act(() => view().askRemove('guests-tonight'));
    expect(view().editor).toBeNull();
    expect(view().removing).toBeNull();
    expect(box.calls.length).toBe(before);
    expect(view().helpers.rows[0]?.reading).toBe('3');
  });
});
