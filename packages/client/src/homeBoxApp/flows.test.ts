/**
 * Flows and scripts without React: a saved flow's form reads back exactly; a form that a person leaves unfinished
 * names each problem at its part (a missing input, a guard, a limit, a fixed delay that is a wait); the stand-in Home
 * box checks, reviews, saves switched off, undoes and refuses as the contract orders it; and the words come in both
 * languages.
 */
import { RulesFlowsOutput, type ScriptLike } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HOME_FLOWS_WORDS } from '../i18n/messages/homeFlows';
import {
  homeFlowCompare,
  homeFlowDryRunView,
  homeFlowLines,
  homeFlowPlaceText,
  homeFlowProblemText,
  homeFlowRefusalText,
  homeFlowScope,
  homeFlowStepText,
  homeFlowsShown,
} from './flows';
import { createFakeFlows, FAKE_FLOW_REFS } from './flowsFake';
import {
  type HomeFlowForm,
  type HomeFlowStepForm,
  homeFlowBlankStep,
  homeFlowCallOf,
  homeFlowFormOf,
  homeFlowInput,
  homeFlowKindsAt,
  homeFlowNewForm,
  homeFlowNewVar,
  homeFlowProblemsAt,
  homeScriptFormOf,
  homeScriptInput,
  homeScriptNewForm,
  homeScriptNewParam,
  homeScriptPlacesAfterRemove,
} from './flowsForm';

const NOW = new Date('2026-12-17T17:05:00Z');

function world() {
  const fake = createFakeFlows({ now: () => NOW });
  const scripts = new Map(fake.scripts().map((s) => [s.script, s]));
  const lookup = (id: string): ScriptLike | null => scripts.get(id) ?? null;
  const bath = fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.bath);
  if (!bath) throw new Error('bath');
  return { fake, lookup, bath };
}

const call = (form: HomeFlowForm, i: number) => form.do[i] as Extract<HomeFlowStepForm, { do: 'call' }>;

describe('who is offered flows', () => {
  it('shows them from 2.36 to owners and admins, changes only while connected', () => {
    expect(homeFlowsShown({ minor: 35, role: 'owner', connected: true })).toEqual({ view: 'older' });
    expect(homeFlowsShown({ minor: 36, role: 'member', connected: true })).toEqual({ view: 'none' });
    expect(homeFlowsShown({ minor: 36, role: 'admin', connected: false })).toEqual({
      view: 'shown',
      change: false,
    });
    expect(homeFlowsShown({ minor: 36, role: 'owner', connected: true })).toEqual({
      view: 'shown',
      change: true,
    });
    expect(homeFlowsShown({ minor: null, role: 'owner', connected: true })).toEqual({ view: 'none' });
  });
});

describe('a flow’s form', () => {
  it('reads a saved flow back exactly: branches, numbers, waits and calls', () => {
    const { bath, lookup } = world();
    const form = homeFlowFormOf(bath.name, bath.body);
    const back = homeFlowInput(form, { scripts: lookup });
    expect(back).toEqual({ ok: true, name: bath.name, body: bath.body });
  });

  it('names a required input a call leaves out, at the call, and checks nothing further', () => {
    const { bath, lookup } = world();
    const form = homeFlowFormOf(bath.name, bath.body);
    const light = call(form, 1);
    form.do[1] = { ...light, args: light.args.filter((a) => a.param !== 'light') };
    const out = homeFlowInput(form, { scripts: lookup });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.problems).toContainEqual({
      at: 'do.1',
      source: 'call',
      why: 'param_missing',
      script: FAKE_FLOW_REFS.light,
      param: 'light',
    });
    expect(homeFlowProblemText(out.problems[0] as never, { scripts: lookup })).toContain('Light');
  });

  it('names an argument outside its input’s limits and a script changed since', () => {
    const { bath, lookup } = world();
    const form = homeFlowFormOf(bath.name, bath.body);
    const light = call(form, 1);
    form.do[1] = {
      ...light,
      revision: 2,
      args: light.args.map((a) =>
        a.param === 'minutes'
          ? { param: 'minutes', arg: { kind: 'number', value: { kind: 'fixed', value: 90 } } }
          : a,
      ),
    };
    const out = homeFlowInput(form, { scripts: lookup });
    expect(out.ok ? [] : out.problems.map((p) => p.why)).toEqual(['script_changed', 'param_range']);
    // Taking the script's version now keeps what the call gave and fills the rest.
    const current = lookup(FAKE_FLOW_REFS.light) as ScriptLike;
    const taken = homeFlowCallOf(call(form, 1), current);
    expect(taken.revision).toBe(current.revision);
    expect(taken.args.map((a) => a.param)).toEqual(['light', 'minutes']);
  });

  it('leaves calls to the Home box while a script is still read', () => {
    const { bath } = world();
    const form = homeFlowFormOf(bath.name, bath.body);
    const out = homeFlowInput(form, { scripts: () => undefined });
    expect(out.ok).toBe(true);
  });

  it('keeps a fixed delay as a wait, and says a flow of plain steps is an automation', () => {
    const form = homeFlowNewForm();
    form.name = 'Plain';
    form.when = [{ on: 'time', at: '07:00', days: [] }];
    form.do = [{ do: 'delay', seconds: { kind: 'fixed', value: 30 } }];
    const out = homeFlowInput(form, { scripts: () => null });
    expect(out.ok ? [] : out.problems.map((p) => p.why)).toEqual(['plain_rule']);
  });

  it('names each unfinished part at its place, never dropping it', () => {
    const form = homeFlowNewForm();
    form.name = ' ';
    form.runs = { mode: 'queued', max: 0 };
    form.vars = [{ ...homeFlowNewVar(form), name: 'Minutes', min: 10, max: 5 }];
    form.do = [
      { do: 'repeat', times: { kind: 'fixed', value: 17 }, end: 'until', guards: [], steps: [] },
      { do: 'wait_until', value: null, test: null, timeout: 0, already: true, onTimeout: 'go_on', as: null },
      { do: 'call', script: null, revision: null, wait: true, args: [] },
    ];
    const out = homeFlowInput(form);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    const at = out.problems.map((p) => `${p.at}:${p.why}`);
    expect(at).toEqual(
      expect.arrayContaining([
        'name:name',
        'runs:max',
        'vars.0:bounds',
        'do.0.times:times',
        'do.0:guards',
        'do.0.steps:empty_block',
        'do.1:pick_value',
        'do.1:timeout',
        'do.2:pick_script',
      ]),
    );
    // A step shows its own problems; its block of steps shows its own.
    expect(homeFlowProblemsAt(out.problems, 'do.0').map((p) => p.why)).toEqual(['times', 'guards']);
    expect(homeFlowProblemsAt(out.problems, 'do.0.steps').map((p) => p.why)).toEqual(['empty_block']);
  });

  it('refuses a number set or a stop in a side-by-side branch, as the shape check does', () => {
    const form = homeFlowNewForm();
    form.name = 'Sides';
    form.vars = [{ ...homeFlowNewVar(form), name: 'Count' }];
    form.do = [
      {
        do: 'parallel',
        branches: [
          { steps: [{ do: 'let', var: form.vars[0]?.var ?? null, to: { kind: 'fixed', value: 2 } }] },
          { steps: [{ do: 'wait', seconds: 5 }] },
        ],
      },
    ];
    const out = homeFlowInput(form);
    expect(out.ok ? [] : out.problems).toContainEqual({
      at: 'do.0.branches.0.steps.0',
      source: 'shape',
      why: 'let_in_parallel',
    });
    expect(homeFlowKindsAt(1, true)).not.toContain('let');
    expect(homeFlowKindsAt(1, true)).not.toContain('stop');
    expect(homeFlowKindsAt(3, false)).toEqual(['set', 'scene', 'wait', 'wait_until', 'delay', 'let', 'stop']);
    expect(homeFlowBlankStep('choose', { vars: [] })).toMatchObject({ do: 'choose', otherwise: [] });
  });
});

describe('a script’s form', () => {
  it('reads a saved script back exactly', () => {
    const { lookup } = world();
    const script = lookup(FAKE_FLOW_REFS.light) as never as Parameters<typeof homeScriptFormOf>[0];
    const out = homeScriptInput(homeScriptFormOf(script));
    expect(out.ok && out.fields).toMatchObject({ name: script.name, params: script.params, do: script.do });
  });

  it('names an input without a step to fill, words that aren’t words, and an empty line about it', () => {
    const form = homeScriptNewForm();
    form.name = 'Speed';
    form.do = [{ do: 'wait', seconds: 5 }];
    form.params = [
      { ...homeScriptNewParam(form, 'target'), name: 'Fan' },
      {
        kind: 'value',
        param: 'input_9',
        name: 'Speed',
        required: false,
        at: ['do.0'],
        of: { is: 'choice', options: 'Low' },
      },
    ];
    const out = homeScriptInput(form);
    expect(out.ok ? [] : out.problems.map((p) => `${p.at}:${p.why}`)).toEqual(
      expect.arrayContaining(['about:about', 'params.0:places', 'params.1:options']),
    );
  });

  it('moves the places an input fills when a step is taken out', () => {
    expect(homeScriptPlacesAfterRemove(['do.0', 'do.2', 'do.3.steps.1'], 'do.1')).toEqual([
      'do.0',
      'do.1',
      'do.2.steps.1',
    ]);
    expect(homeScriptPlacesAfterRemove(['do.0', 'do.2'], 'do.0')).toEqual(['do.1']);
  });
});

describe('what an edit changes', () => {
  it('reads a changed number as changed, a new flow as all added', () => {
    const { bath, lookup } = world();
    const c = { scripts: lookup, locale: 'en' };
    const before = homeFlowLines({ name: bath.name, ...bath.body }, c);
    const body = structuredClone(bath.body);
    body.vars = [{ ...(body.vars[0] as (typeof body.vars)[number]), start: 15 }];
    const after = homeFlowLines({ name: bath.name, ...body }, c);
    const diff = homeFlowCompare(before, after);
    expect(diff).toMatchObject({ changed: 1, added: 0, removed: 0, any: true });
    const row = diff.rows.find((r) => r.kind === 'changed');
    expect(row?.part).toBe('vars');
    expect(row?.before).toContain('10');
    expect(homeFlowCompare(null, after).added).toBe(after.length);
    expect(homeFlowCompare(before, before).any).toBe(false);
  });

  it('says each step in a few words, with a script’s inputs by name', () => {
    const { bath, lookup } = world();
    const scope = homeFlowScope(bath.body);
    const text = homeFlowStepText(bath.body.do[1] as never, scope, { scripts: lookup });
    expect(text).toContain('Light for a while');
    expect(text).toContain('Light minutes');
    expect(homeFlowPlaceText('do.3.branches.0.steps.0', {}, bath.body.do)).toBe('step 4, choice 1, step 1');
    expect(homeFlowPlaceText('onlyIf.1')).toBe('condition 2');
  });
});

describe('the stand-in Home box', () => {
  function draftOf(fake: ReturnType<typeof createFakeFlows>, name = 'Copy of bath') {
    const bath = fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.bath);
    const out = fake.answer({ action: 'draft', name, body: bath?.body });
    if (out.status !== 'draft' || !out.draft) throw new Error('draft');
    const review = fake.review({ view: 'review', of: { of: 'draft', draft: out.draft }, limit: 64 });
    if (review?.status !== 'review') throw new Error('review');
    return { draft: out.draft, review: review.review };
  }

  it('reviews every effect of a draft, each script’s copy and branch included', () => {
    const { fake } = world();
    const { review } = draftOf(fake);
    expect(review.accepts).toBe(true);
    expect(review.counts.effects).toBe(review.effects.length);
    const guards = review.effects.flatMap((e) => e.when.map((g) => g.guard));
    expect(guards).toEqual(expect.arrayContaining(['branch', 'started_script']));
  });

  it('saves only naming the review, switched off; the same request answers again; undo takes it away', () => {
    const { fake } = world();
    const { draft, review } = draftOf(fake);
    const saved = fake.answer({ action: 'save', draft, reviewed: review.digest, request: 'save-flow-1' });
    expect(saved).toMatchObject({ status: 'saved', saved: { kind: 'flow', on: false }, again: false });
    const again = fake.answer({ action: 'save', draft, reviewed: review.digest, request: 'save-flow-1' });
    expect(again).toMatchObject({ status: 'saved', again: true });
    expect(fake.saves()).toBe(1);
    if (saved.status !== 'saved' || saved.saved.kind !== 'flow') return;
    const undone = fake.answer({ action: 'undo', undo: saved.undo, revision: saved.saved.revision });
    expect(undone).toMatchObject({ status: 'undone', undone: { kind: 'flow', revision: null } });
    expect(fake.answer({ action: 'undo', undo: saved.undo, revision: saved.saved.revision })).toMatchObject({
      status: 'refused',
      why: 'unknown_undo',
    });
  });

  it('refuses a review that changed since it was read, and a flow switched on', () => {
    const { fake } = world();
    const { draft, review } = draftOf(fake);
    fake.shiftReviews();
    const out = fake.answer({ action: 'save', draft, reviewed: review.digest, request: 'save-flow-2' });
    expect(out).toMatchObject({ status: 'refused', why: 'review_changed' });
    if (out.status === 'refused') expect(homeFlowRefusalText(out)).toMatch(/read it again/i);

    const bath = fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.bath);
    const edit = fake.answer({
      action: 'draft',
      rule: FAKE_FLOW_REFS.bath,
      revision: bath?.revision,
      name: 'Bath',
      body: bath?.body,
    });
    if (edit.status !== 'draft' || !edit.draft) throw new Error('draft');
    const r = fake.review({ view: 'review', of: { of: 'draft', draft: edit.draft }, limit: 64 });
    if (r?.status !== 'review') throw new Error('review');
    expect(
      fake.answer({ action: 'save', draft: edit.draft, reviewed: r.review.digest, request: 'save-flow-3' }),
    ).toMatchObject({ status: 'refused', why: 'rule_on' });
  });

  it('refuses an edit of a revision someone changed since', () => {
    const { fake } = world();
    const bath = fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.bath);
    fake.touchFlow(FAKE_FLOW_REFS.bath);
    const out = fake.answer({
      action: 'draft',
      rule: FAKE_FLOW_REFS.bath,
      revision: bath?.revision,
      name: 'Bath',
      body: bath?.body,
    });
    expect(out).toMatchObject({ status: 'refused', why: 'stale', revision: (bath?.revision ?? 0) + 1 });
  });

  it('keeps a script saved flows use, and names them', () => {
    const { fake } = world();
    const out = fake.answer({
      action: 'script.remove',
      script: FAKE_FLOW_REFS.light,
      revision: 3,
      request: 'remove-script-1',
    });
    expect(out).toMatchObject({ status: 'refused', why: 'in_use', usedBy: [FAKE_FLOW_REFS.bath] });
    if (out.status !== 'refused') return;
    expect(homeFlowRefusalText(out, { rule: () => 'Bathroom light' })).toContain('Bathroom light');
    expect(RulesFlowsOutput.safeParse(out).success).toBe(true);
  });

  it.each([
    ['en', 'Current reading', 'Target'],
    ['nl', 'Huidige waarde', 'Doelwaarde'],
  ])(
    'does not present a current reading as the value just before a delayed step (%s)',
    (locale, now, target) => {
      const fake = createFakeFlows({ now: () => NOW, reading: () => false });
      const result = fake.answer({ action: 'dry_run', of: { of: 'rule', rule: FAKE_FLOW_REFS.bath } });
      if (result.status !== 'dry_run') throw new Error('dry run');
      const view = homeFlowDryRunView(result.dryRun, null, { locale });
      const later = view.rows.find((row, i) => row.state === 'later' && result.dryRun.steps[i]?.change);
      expect(later?.detail).toContain(now);
      expect(later?.detail).toContain(target);
      expect(later?.detail).not.toContain('→');
    },
  );

  it('tries a flow without sending anything, each script step named in its script', () => {
    const { fake, lookup, bath } = world();
    const out = fake.answer({ action: 'dry_run', of: { of: 'rule', rule: FAKE_FLOW_REFS.bath } });
    if (out.status !== 'dry_run') throw new Error('dry run');
    expect(out.dryRun.sent).toBe(0);
    const view = homeFlowDryRunView(out.dryRun, bath.body, { scripts: lookup, locale: 'en' });
    const inScript = view.rows.find((r) => r.inScript);
    expect(inScript?.inScript).toContain('Light for a while');
    expect(view.rows.some((r) => r.state === 'later')).toBe(true);
  });
});

describe('the words', () => {
  it('has every English line in Dutch too', () => {
    expect(Object.keys(HOME_FLOWS_WORDS.nl).sort()).toEqual(Object.keys(HOME_FLOWS_WORDS.en).sort());
    // Dutch says it in Dutch: no line is left in English, apart from the ones that are the same in both.
    const same = Object.keys(HOME_FLOWS_WORDS.en).filter(
      (k) => JSON.stringify(HOME_FLOWS_WORDS.en[k]) === JSON.stringify(HOME_FLOWS_WORDS.nl[k]),
    );
    expect(same.length).toBeLessThan(Object.keys(HOME_FLOWS_WORDS.en).length / 10);
  });
});
