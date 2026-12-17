// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  type EventSourceRow,
  type HelperRow,
  type HomeRole,
  RulesWorkshopInput,
  RulesWorkshopOutput,
  type WorkshopSaved,
} from '@whombat/home-api/v2';
import { DOORBELL_SOURCE, WORKSHOP_EXAMPLES, WORKSHOP_IDS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { makeHomeBoxQueryClient } from './react';
import { HOME_WORKSHOP_HELPERS_KEY, useHomeWorkshopHelpers } from './workshopHelpersReact';

afterEach(cleanup);

const RULES = [
  { rule: WORKSHOP_IDS.doorbellRule, name: 'Porch light when the doorbell rings' },
  { rule: 'hr_hallmotionaaaaaa', name: 'Hall light on movement' },
];
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/**
 * A Home box's workshop in memory, as far as helpers and event sources go: every input and answer read through the
 * contract, revisions checked, one undo ticket per save.
 */
function fakeWorkshop() {
  let helpers = clone(WORKSHOP_EXAMPLES.helpers.output.helpers) as unknown as HelperRow[];
  let sources = clone(WORKSHOP_EXAMPLES.sources.output.sources) as unknown as EventSourceRow[];
  const undos = new Map<string, () => void>();
  const asked: RulesWorkshopInput[] = [];
  let tickets = 0;
  let lose = 0;
  let refuse: RulesWorkshopOutput | null = null;
  let session = true;
  const saved = (what: WorkshopSaved, back: () => void) => {
    const undo = `un_test_${String(++tickets).padStart(4, '0')}`;
    undos.set(undo, back);
    return {
      status: 'saved',
      saved: what,
      undo,
      undoUntil: '2099-01-01T00:00:00+01:00',
    } as RulesWorkshopOutput;
  };
  function answer(input: RulesWorkshopInput): RulesWorkshopOutput {
    if (refuse) {
      const out = refuse;
      refuse = null;
      return out;
    }
    switch (input.action) {
      case 'helpers':
        return { status: 'helpers', helpers, next: null };
      case 'sources':
        return { status: 'sources', sources, next: null };
      case 'helper.save': {
        const old = helpers.find((h) => h.helper === input.helper);
        if ((old?.revision ?? null) !== input.revision)
          return { status: 'refused', why: 'conflict', usedBy: [] };
        const before = helpers;
        const row: HelperRow = {
          helper: input.helper,
          value: `helper.${input.helper}`,
          name: input.name,
          spec: input.spec,
          reading: null,
          text: null,
          endsAt: null,
          usedBy: old?.usedBy ?? [],
          usedByMore: 0,
          problem: null,
          revision: (old?.revision ?? 0) + 1,
        };
        helpers = old ? helpers.map((h) => (h === old ? row : h)) : [...helpers, row];
        return saved({ what: 'helper', helper: input.helper }, () => {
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
            usedBy: old.usedBy.map((rule) => ({
              rule,
              name: RULES.find((r) => r.rule === rule)?.name ?? 'Rule',
            })),
          };
        const before = helpers;
        helpers = helpers.filter((h) => h !== old);
        return saved({ what: 'helper_removed', helper: input.helper }, () => {
          helpers = before;
        });
      }
      case 'helper.set': {
        const old = helpers.find((h) => h.helper === input.helper);
        if (!old) return { status: 'refused', why: 'not_found', usedBy: [] };
        const to = input.to;
        const row: HelperRow =
          to.kind === 'timer'
            ? {
                ...old,
                reading: {
                  kind: 'state',
                  state: to.do === 'pause' ? 'paused' : to.do === 'cancel' ? 'idle' : 'active',
                },
                endsAt: to.do === 'start' || to.do === 'resume' ? '2099-01-01T00:05:00+01:00' : null,
              }
            : to.kind === 'toggle'
              ? { ...old, reading: { kind: 'on', on: to.on } }
              : old;
        helpers = helpers.map((h) => (h === old ? row : h));
        return { status: 'helper', helper: row, request: input.request, again: false };
      }
      case 'source.permissions.set': {
        const old = sources.find((s) => s.source === input.source);
        if (!old) return { status: 'refused', why: 'not_found', usedBy: [] };
        if (old.revision !== input.revision) return { status: 'refused', why: 'conflict', usedBy: [] };
        const before = sources;
        const row: EventSourceRow = {
          ...old,
          rules: input.rules.map((rule) => ({
            rule,
            name: RULES.find((r) => r.rule === rule)?.name ?? 'Rule',
          })),
          fields: old.fields.map((f) => ({ ...f, exposed: input.fields.includes(f.field.field) })),
          revision: old.revision + 1,
        };
        sources = sources.map((s) => (s === old ? row : s));
        return saved({ what: 'permissions', source: input.source }, () => {
          sources = before;
        });
      }
      case 'undo': {
        const back = undos.get(input.undo);
        if (!back) return { status: 'refused', why: 'expired', usedBy: [] };
        undos.delete(input.undo);
        back();
        return { status: 'undone', saved: { what: 'helper', helper: 'x' } };
      }
      default:
        throw new Error(`not in this fake: ${input.action}`);
    }
  }
  const app: HomeAppApi = {
    reviewSession: () => () => session,
    call: (async (name: string, raw: unknown) => {
      if (name === 'rules') return { rules: RULES, total: RULES.length, next: null };
      expect(name).toBe('rules.workshop');
      const input = RulesWorkshopInput.parse(raw);
      asked.push(input);
      if (lose > 0) {
        lose--;
        throw new Error('lost answer');
      }
      return RulesWorkshopOutput.parse(answer(input));
    }) as HomeAppApi['call'],
  };
  return {
    app,
    asked,
    writes: () => asked.filter((a) => a.action !== 'helpers' && a.action !== 'sources'),
    helpers: () => helpers,
    sources: () => sources,
    loseNext: () => {
      lose = 1;
    },
    refuseNext: (out: RulesWorkshopOutput) => {
      refuse = out;
    },
    endSession: () => {
      session = false;
    },
  };
}

function setup(role: HomeRole = 'owner') {
  const box = fakeWorkshop();
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    (locale: string) =>
      useHomeWorkshopHelpers(box.app, {
        locale,
        role,
        values: [
          { id: 'kitchen.temperature', name: 'Kitchen · Temperature', reads: 'number' },
          { id: 'living-room.temperature', name: 'Living room · Temperature', reads: 'number' },
        ],
      }),
    { wrapper, initialProps: 'en' },
  );
  const view = () => hook.result.current;
  return { box, qc, hook, view };
}

async function ready(view: () => ReturnType<typeof useHomeWorkshopHelpers>) {
  await waitFor(() => expect(view().helpers.rows.length).toBeGreaterThan(0));
  await waitFor(() => expect(view().sources.rows.length).toBeGreaterThan(0));
}

describe('helpers on the Home box', () => {
  it('lists every kind with what it reads and who uses it', async () => {
    const { view } = setup('admin');
    await ready(view);
    const [timer, schedule, note, temperature] = view().helpers.rows;
    expect(timer?.kindName).toBe(view().words.kinds.timer);
    expect(timer?.timer).toEqual(['pause', 'cancel']);
    expect(timer?.used).toContain('1');
    expect(schedule?.hand).toBeNull();
    expect(schedule?.about).toContain('07:00');
    expect(note?.reading).toBe('The cleaner comes today');
    expect(temperature?.about).toContain('2');
    expect(view().mayPermit).toBe(false);
    act(() => view().editPermissions(WORKSHOP_IDS.doorbell));
    expect(view().permissions).toBeNull();
  });

  it('adds a timer, offers Undo for it and takes it back only on Undo', async () => {
    const { view, box } = setup();
    await ready(view);
    act(() => view().startNew('timer'));
    act(() => view().change({ name: 'Tea timer' }));
    act(() => view().change({ minutes: '4', seconds: '0' }));
    expect(view().editor?.draft.helper).toBe('tea-timer');
    await act(view().save);
    expect(box.writes().at(-1)).toEqual({
      action: 'helper.save',
      helper: 'tea-timer',
      revision: null,
      name: 'Tea timer',
      spec: { kind: 'timer', seconds: 240, keepsAcrossRestart: true },
    });
    expect(view().editor).toBeNull();
    expect(view().notice?.tone).toBe('done');
    await waitFor(() => expect(view().helpers.rows.map((r) => r.helper)).toContain('tea-timer'));
    expect(view().undo?.until).toBeTruthy();
    await act(() => view().undo?.run());
    expect(box.writes().at(-1)).toMatchObject({ action: 'undo', undo: 'un_test_0001' });
    expect(view().undo).toBeNull();
    expect(view().notice?.text).toBe(view().words.done.undone);
    await waitFor(() => expect(view().helpers.rows.map((r) => r.helper)).not.toContain('tea-timer'));
  });

  it('sends nothing for a form with problems, and says them only after Save', async () => {
    const { view, box } = setup();
    await ready(view);
    act(() => view().startNew('choice'));
    act(() => view().change({ name: 'Mode', options: 'home' }));
    expect(view().editor?.problems).toEqual([]);
    await act(view().save);
    expect(view().editor?.problems).toEqual(['options']);
    expect(box.writes()).toEqual([]);
    act(() => view().change({ name: 'Hall timer' }));
    act(() => view().change({ helper: 'hall-timer', options: 'home, away' }));
    await act(view().save);
    expect(view().editor?.problems).toEqual(['wordTaken']);
    expect(box.writes()).toEqual([]);
  });

  it('edits a helper under its revision and reads the list again after a conflict', async () => {
    const { view, box } = setup();
    await ready(view);
    act(() => view().startEdit('school-run'));
    expect(view().editor?.isNew).toBe(false);
    act(() => view().change({ helper: 'other' }));
    expect(view().editor?.draft.helper).toBe('school-run');
    box.refuseNext({ status: 'refused', why: 'conflict', usedBy: [] });
    const reads = box.asked.length;
    await act(view().save);
    expect(box.writes().at(-1)).toMatchObject({ action: 'helper.save', helper: 'school-run', revision: 1 });
    expect(view().notice).toEqual({ tone: 'problem', text: view().words.refused.conflict });
    expect(view().editor).not.toBeNull();
    expect(view().undo).toBeNull();
    await waitFor(() => expect(box.asked.length).toBeGreaterThan(reads + 1));
  });

  it('runs a timer by hand, asks a lost answer again with the same request and shows the answer at once', async () => {
    const { view, box, qc } = setup();
    await ready(view);
    box.loseNext();
    await act(() => view().set('hall-timer', { kind: 'timer', do: 'pause' }));
    const sets = box.writes().filter((a) => a.action === 'helper.set');
    expect(sets).toHaveLength(2);
    expect(sets[0]).toEqual(sets[1]);
    expect(qc.getQueryData<HelperRow[]>(HOME_WORKSHOP_HELPERS_KEY)?.[0]?.reading).toEqual({
      kind: 'state',
      state: 'paused',
    });
    expect(view().helpers.rows[0]?.timer).toEqual(['resume', 'cancel']);
    expect(view().undo).toBeNull();
  });

  it('asks before removing, and names the automations that still use one', async () => {
    const { view, box } = setup();
    await ready(view);
    act(() => view().askRemove('hall-timer'));
    expect(view().removing?.used).toBe(true);
    act(() => view().askRemove('house-note'));
    expect(view().removing?.used).toBe(false);
    await act(view().confirmRemove);
    expect(box.writes().at(-1)).toEqual({ action: 'helper.remove', helper: 'house-note', revision: 3 });
    expect(view().removing).toBeNull();
    expect(view().undo).not.toBeNull();
    act(() => view().askRemove('hall-timer'));
    await act(view().confirmRemove);
    expect(view().notice?.tone).toBe('problem');
    expect(view().notice?.text).toContain('Hall light on movement');
  });

  it('offers no Undo once the session that saved is gone', async () => {
    const { view, box } = setup();
    await ready(view);
    act(() => view().askRemove('house-note'));
    await act(view().confirmRemove);
    expect(view().undo).not.toBeNull();
    box.endSession();
    const before = box.writes().length;
    await act(() => view().undo?.run());
    expect(box.writes()).toHaveLength(before);
    expect(view().undo).toBeNull();
  });
});

describe('who hears an event source', () => {
  it('lets the owner change the automations and fields, under the source’s revision, with Undo', async () => {
    const { view, box } = setup('owner');
    await ready(view);
    const doorbell = view().sources.rows[0];
    expect(doorbell?.rules.map((r) => r.name)).toEqual(['Porch light when the doorbell rings']);
    expect(doorbell?.fields[0]).toMatchObject({ field: 'button', exposed: true });
    // A calendar brings no fields, and nothing names a token, path or topic.
    expect(JSON.stringify(view().sources.rows)).not.toMatch(/token|topic|path/);
    act(() => view().editPermissions(DOORBELL_SOURCE.source));
    expect(view().permissions?.changed).toBe(false);
    act(() => view().toggleRule('hr_hallmotionaaaaaa'));
    act(() => view().toggleField('button'));
    expect(view().permissions?.changed).toBe(true);
    await act(view().savePermissions);
    expect(box.writes().at(-1)).toEqual({
      action: 'source.permissions.set',
      source: DOORBELL_SOURCE.source,
      revision: 4,
      rules: [WORKSHOP_IDS.doorbellRule, 'hr_hallmotionaaaaaa'],
      fields: [],
    });
    expect(view().permissions).toBeNull();
    await waitFor(() => expect(view().sources.rows[0]?.rules).toHaveLength(2));
    await act(() => view().undo?.run());
    await waitFor(() => expect(view().sources.rows[0]?.rules).toHaveLength(1));
    expect(box.sources()[0]?.fields[0]?.exposed).toBe(true);
  });

  it('saves nothing when nothing changed', async () => {
    const { view, box } = setup('owner');
    await ready(view);
    act(() => view().editPermissions(DOORBELL_SOURCE.source));
    await act(view().savePermissions);
    expect(box.writes()).toEqual([]);
    expect(view().permissions).toBeNull();
  });

  it('speaks Dutch when the page does', async () => {
    const { view, hook } = setup('owner');
    await ready(view);
    hook.rerender('nl');
    expect(view().sources.rows[2]?.kindName).toBe('Agenda');
    expect(view().words.title).toBe('Helpers');
  });
});

describe('a camera among the event sources', () => {
  /** Hearth Court's gate bell, invented: who rings, and where on the path. */
  const GATE_RING = {
    source: 'he_gatebellringaaaa',
    kind: 'camera',
    name: 'Gate bell ring',
    value: 'event.gate-ring',
    state: 'ready',
    methods: [],
    fields: [
      {
        field: { type: 'choice', field: 'kind', name: 'What', options: ['doorbell', 'person'] },
        value: 'event.gate-ring-kind',
        exposed: true,
      },
      {
        field: { type: 'choice', field: 'zone', name: 'Where', options: ['path', 'lawn'] },
        value: 'event.gate-ring-zone',
        exposed: false,
      },
    ],
    rules: [],
    last: null,
    revision: 1,
  } as const satisfies EventSourceRow;

  function at(minor: number, locale = 'en') {
    const box = fakeWorkshop();
    box.sources().push(clone(GATE_RING) as unknown as EventSourceRow);
    const qc = makeHomeBoxQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    return renderHook(() => useHomeWorkshopHelpers(box.app, { locale, role: 'owner', minor }), { wrapper });
  }

  it('shows a camera row from 2.31, its kind and event kinds in words and a zone as Home names it', async () => {
    const { result } = at(31);
    await waitFor(() =>
      expect(result.current.sources.rows.some((r) => r.source === GATE_RING.source)).toBe(true),
    );
    const row = result.current.sources.rows.find((r) => r.source === GATE_RING.source);
    expect(row?.kindName).toBe('Camera');
    expect(row?.fields[0]?.about).toContain('Doorbell, Person');
    expect(row?.fields[1]?.about).toContain('path, lawn');
    const nl = at(31, 'nl');
    await waitFor(() => expect(nl.result.current.sources.rows.length).toBeGreaterThan(0));
    const nlRow = nl.result.current.sources.rows.find((r) => r.source === GATE_RING.source);
    expect(nlRow?.fields[0]?.about).toContain('Deurbel, Persoon');
  });

  it('never shows one to an app below 2.31, or one that doesn’t know the minor, while the others stay', async () => {
    for (const minor of [30, 0]) {
      const { result } = at(minor);
      await waitFor(() => expect(result.current.sources.rows.length).toBeGreaterThan(0));
      expect(result.current.sources.rows.map((r) => r.source)).not.toContain(GATE_RING.source);
      expect(result.current.sources.rows.map((r) => r.source)).toContain(DOORBELL_SOURCE.source);
    }
  });
});
