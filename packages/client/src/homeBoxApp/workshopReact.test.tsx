// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { RuleBody, RulesWorkshopInput, RulesWorkshopOutput } from '@whombat/home-api/v2';
import { LANDING_BODY, OCCUPANCY_TEMPLATE_HOLD, WORKSHOP_IDS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';
import type { HomeStepsBody } from './workshop';
import { createFakeWorkshop } from './workshopFake';
import {
  useHomeRuleDeliveries,
  useHomeRuleDryRun,
  useHomeRuleSkipped,
  useHomeTemplateMaker,
  useHomeTemplateRemove,
  useHomeTemplateUse,
  useHomeWorkshopTemplates,
} from './workshopReact';
import { homeWorkshopWords } from './workshopWords';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const landing = JSON.parse(JSON.stringify(LANDING_BODY)) as HomeStepsBody;
const context = { locale: 'en', timeZone: 'Europe/Amsterdam' };

function setup(
  intercept?: (ask: RulesWorkshopInput, out: () => RulesWorkshopOutput) => Promise<RulesWorkshopOutput>,
) {
  let clock = Date.parse('2026-12-16T14:32:00+01:00');
  const now = () => new Date(clock);
  const fake = createFakeWorkshop({ now });
  let session = 1;
  const calls: RulesWorkshopInput[] = [];
  const app: HomeAppApi = {
    reviewSession() {
      if (!session) return null;
      const mine = session;
      return () => session === mine;
    },
    call: (async (name: string, ask: RulesWorkshopInput) => {
      expect(name).toBe('rules.workshop');
      calls.push(ask);
      const out = () => fake.answer(ask);
      return intercept ? intercept(ask, out) : out();
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return {
    fake,
    now,
    app,
    calls,
    qc,
    wrapper,
    of: (action: string) => calls.filter((c) => c.action === action),
    later: (ms: number) => {
      clock += ms;
    },
    newSession: () => {
      session++;
    },
    closeSession: () => {
      session = 0;
    },
  };
}

describe('making a template from an automation', () => {
  it('saves only the choices the person makes, then undoes it', async () => {
    const t = setup();
    const source = {
      kind: 'rule' as const,
      name: 'Landing light on movement',
      says: 'It follows movement.',
      body: landing,
    };
    const { result } = renderHook(() => useHomeTemplateMaker(t.app, source, context), { wrapper: t.wrapper });
    await act(result.current.open);
    expect(result.current.phase).toBe('edit');
    expect(result.current.slots.every((s) => s.value === 'fixed')).toBe(true);
    expect(result.current.canSave).toBe(false);
    expect(result.current.problems).toContain('Pick at least one part people choose.');

    act(() => result.current.bind('do.0.target', 'new'));
    const light = result.current.drafts[0]?.id ?? '';
    act(() => result.current.bind('until_do.0.target', light));
    act(() => result.current.bind('when.0.source', 'new'));
    act(() =>
      result.current.setDraft(result.current.drafts[1]?.id ?? '', { name: result.current.drafts[0]?.name }),
    );
    expect(result.current.drafts[1]?.problem).toBe(result.current.words.make.problems.sameName);
    expect(result.current.canSave).toBe(false);
    act(() => result.current.setDraft(result.current.drafts[1]?.id ?? '', { name: 'Movement' }));
    // A slot offers only choices of its own kind.
    expect(
      result.current.slots.find((s) => s.key === 'until_when.0.source')?.options.map((o) => o.label),
    ).toEqual(['Keep as it is', 'New choice', 'Same as “Movement”']);
    expect(result.current.canSave).toBe(true);
    const save = result.current.save;
    await act(async () => {
      await Promise.all([save(), save()]);
    });
    expect(t.of('template.save')).toHaveLength(1);
    const sent = t.of('template.save')[0] as Extract<RulesWorkshopInput, { action: 'template.save' }>;
    expect(sent.params.map((p) => [p.kind, p.at.length, p.required])).toEqual([
      ['target', 2, true],
      ['source', 1, true],
    ]);
    expect(result.current.phase).toBe('saved');
    expect(result.current.undoLine).toMatch(/15:02|15.02/);
    const saved = result.current.saved as string;
    expect(t.fake.templates.get(saved)?.origin).toBe('household');
    await act(result.current.undo);
    expect(result.current.phase).toBe('undone');
    expect(t.fake.templates.has(saved)).toBe(false);
  });

  it('changes a household template it reads back, and won’t change the box’s own', async () => {
    const t = setup();
    const first = t.fake.answer({
      action: 'template.save',
      name: 'Landing',
      about: 'Follows movement.',
      body: landing,
      params: [
        {
          kind: 'duration',
          param: 'quiet',
          name: 'Quiet for',
          required: false,
          min: 60,
          max: 600,
          at: [{ part: 'until_when', index: 0, field: 'for' }],
        },
      ],
    });
    const id = first.status === 'saved' && first.saved.what === 'template' ? first.saved.template : '';
    const { result, rerender } = renderHook(
      ({ template }: { template: string }) =>
        useHomeTemplateMaker(t.app, { kind: 'template', template }, context),
      { wrapper: t.wrapper, initialProps: { template: id } },
    );
    await act(result.current.open);
    expect(result.current.editing).toBe(true);
    expect(result.current.drafts.map((d) => [d.param, d.min, d.max])).toEqual([['quiet', 60, 600]]);
    act(() => result.current.setDraft('p1', { max: 900 }));
    await act(result.current.save);
    expect(t.fake.templates.get(id)?.revision).toBe(2);
    rerender({ template: WORKSHOP_IDS.motionLight });
    await act(result.current.open);
    expect(result.current.phase).toBe('unavailable');
    expect(result.current.error).toBe(result.current.words.refused.not_editable);
  });
});

describe('removing a template', () => {
  it('lists the templates, removes a household one and brings it back', async () => {
    const t = setup();
    t.fake.answer({ action: 'template.save', name: 'Mine', about: 'Mine.', body: landing, params: [] });
    const list = renderHook(() => useHomeWorkshopTemplates(t.app), { wrapper: t.wrapper });
    await waitFor(() => expect(list.result.current.data?.length).toBe(2));
    const mine = list.result.current.data?.find((r) => r.origin === 'household');
    const { result } = renderHook(() => useHomeTemplateRemove(t.app, context), { wrapper: t.wrapper });
    const box = list.result.current.data?.find((r) => r.origin === 'built_in');
    await act(() => result.current.remove(box as never));
    expect(t.of('template.remove')).toHaveLength(0);
    await act(() => result.current.remove(mine as never));
    expect(result.current.line).toBe('Template “Mine” removed.');
    expect(result.current.canUndo).toBe(true);
    await waitFor(() => expect(list.result.current.data?.length).toBe(1));
    await act(result.current.undo);
    expect(result.current.phase).toBe('undone');
    await waitFor(() => expect(list.result.current.data?.length).toBe(2));
  });
});

describe('using a template', () => {
  async function filled(t: ReturnType<typeof setup>) {
    const hook = renderHook(() => useHomeTemplateUse(t.app, WORKSHOP_IDS.motionLight, context), {
      wrapper: t.wrapper,
    });
    await act(hook.result.current.open);
    const r = hook.result;
    expect(r.current.phase).toBe('fill');
    expect(r.current.canReview).toBe(false);
    expect(r.current.missing).toBe('Choose Movement sensor, Light.');
    act(() => r.current.setAnswer('movement', { kind: 'source', value: 'landing-motion.present' }));
    act(() => r.current.setAnswer('light', { kind: 'target', value: 'landing-light.on' }));
    act(() => r.current.setAnswer('quiet', { kind: 'duration', seconds: 120 }));
    act(() => r.current.setName('Landing light on movement'));
    expect(r.current.canReview).toBe(true);
    return hook;
  }

  it('reviews with a dry run, saves the rule switched off and undoes it', async () => {
    const t = setup();
    const { result, unmount } = await filled(t);
    await act(result.current.review);
    expect(result.current.phase).toBe('review');
    expect(result.current.reviewed?.says).toContain('landing light');
    expect(result.current.reviewed?.dryRun?.sent).toBe(result.current.words.dryRun.nothingSent);
    expect(result.current.reviewed?.dryRun?.headline).toBe(result.current.words.dryRun.would.not_met);
    expect(result.current.clock).toBe('10:00');
    expect(result.current.canSave).toBe(true);
    t.qc.setQueryData(homeAppQueryKey('rules'), { rules: [], total: 0 });
    await act(result.current.save);
    expect(result.current.phase).toBe('saved');
    const rule = result.current.created as string;
    expect(t.fake.rules.get(rule)).toMatchObject({ on: false, name: 'Landing light on movement' });
    expect(t.qc.getQueryState(homeAppQueryKey('rules'))?.isInvalidated).toBe(true);
    await act(result.current.undo);
    expect(result.current.phase).toBe('undone');
    expect(t.fake.rules.get(rule)).toBeNull();
    unmount();
    expect(t.of('cancel')).toHaveLength(0);
  });

  it('cancels the review when the person goes back or leaves', async () => {
    const t = setup();
    const { result, unmount } = await filled(t);
    await act(result.current.review);
    act(result.current.back);
    expect(result.current.phase).toBe('fill');
    expect(t.of('cancel')).toHaveLength(1);
    expect(t.fake.reviews.size).toBe(0);
    await act(result.current.review);
    expect(t.fake.reviews.size).toBe(1);
    unmount();
    expect(t.of('cancel')).toHaveLength(2);
  });

  it('keeps Save off once the review lapses, and drops it with the session', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-12-16T14:32:00+01:00'));
    const t = setup();
    const { result } = await filled(t);
    await act(result.current.review);
    expect(result.current.canSave).toBe(true);
    act(() => {
      vi.advanceTimersByTime(10 * 60_000 + 1000);
    });
    expect(result.current.seconds).toBe(0);
    expect(result.current.canSave).toBe(false);
    t.newSession();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.phase).toBe('unavailable');
    expect(result.current.error).toBe(result.current.words.common.disconnected);
  });

  it('shows the Home box’s own problems and sends no save', async () => {
    const t = setup();
    const hook = renderHook(() => useHomeTemplateUse(t.app, WORKSHOP_IDS.motionLight, context), {
      wrapper: t.wrapper,
    });
    const r = hook.result;
    await act(r.current.open);
    act(() => r.current.setAnswer('movement', { kind: 'source', value: 'landing-motion.present' }));
    act(() => r.current.setAnswer('light', { kind: 'target', value: 'landing-light.on' }));
    act(() => r.current.setAnswer('quiet', { kind: 'duration', seconds: 7200 }));
    expect(r.current.canReview).toBe(false);
    expect(r.current.problems).toEqual(['“Off after quiet for”: outside what the template allows.']);
  });

  it('speaks Dutch', async () => {
    const t = setup();
    const { result } = renderHook(
      () => useHomeTemplateUse(t.app, WORKSHOP_IDS.motionLight, { locale: 'nl' }),
      {
        wrapper: t.wrapper,
      },
    );
    await act(result.current.open);
    expect(result.current.title).not.toContain('Use');
    expect(result.current.missing).toBe('Kies Movement sensor, Light.');
  });
});

describe('an automation’s checks', () => {
  function withRule(t: ReturnType<typeof setup>, body: RuleBody, on = true) {
    const rule = t.fake.rules.create('Hall', body as HomeStepsBody);
    if (on) (t.fake.rules.get(rule) as { on: boolean }).on = true;
    return rule;
  }

  it('dry-runs each part and drops an answer for a part the person left', async () => {
    let release: (() => void) | null = null;
    const t = setup(async (ask, out) => {
      if (ask.action === 'dry_run' && ask.part === 'do') await new Promise<void>((done) => (release = done));
      return out();
    });
    const rule = withRule(t, landing);
    const { result } = renderHook(() => useHomeRuleDryRun(t.app, rule, landing, context), {
      wrapper: t.wrapper,
    });
    expect(result.current.hasUntil).toBe(true);
    let first: Promise<void> | undefined;
    act(() => {
      first = result.current.check('do');
    });
    await act(() => result.current.check('until'));
    expect(result.current.part).toBe('until');
    expect(result.current.view?.changes[0]?.wanted).toBe('Off');
    await act(async () => {
      (release as unknown as () => void)();
      await first;
    });
    expect(result.current.part).toBe('until');
    expect(result.current.view?.conditions).toEqual([]);
  });

  it('reads who a run’s message reached and the runs it skipped, page by page', async () => {
    const t = setup();
    const body: HomeStepsBody = {
      ...landing,
      do: [
        {
          do: 'notify',
          to: { everyone: true },
          title: 'Everyone left',
          says: 'The house is empty.',
          urgent: false,
        },
      ],
      until: null,
    } as HomeStepsBody;
    const rule = withRule(t, body);
    const deliveries = renderHook(
      () => useHomeRuleDeliveries(t.app, rule, WORKSHOP_IDS.leftRun, true, { ...context, now: t.now() }),
      {
        wrapper: t.wrapper,
      },
    );
    await waitFor(() => expect(deliveries.result.current.view).not.toBeNull());
    const status = homeWorkshopWords('en').deliveries.status;
    expect(deliveries.result.current.view?.messages[0]?.recipients.map((r) => r.text)).toEqual([
      `${status.sent(2)} at 08:41`,
      status.muted,
      status.no_devices,
    ]);
    const skipped = renderHook(() => useHomeRuleSkipped(t.app, rule, body, true, context), {
      wrapper: t.wrapper,
    });
    await waitFor(() => expect(skipped.result.current.rows).toHaveLength(1));
    expect(skipped.result.current.more).toBe(true);
    act(skipped.result.current.showMore);
    await waitFor(() => expect(skipped.result.current.rows).toHaveLength(2));
    expect(skipped.result.current.more).toBe(false);
    expect(t.of('skipped').map((c) => ('after' in c ? c.after : null))).toEqual([null, 'page2']);
  });
});

describe('a template’s manual override (2.32)', () => {
  const hold = { ...OCCUPANCY_TEMPLATE_HOLD };
  /** The made-up workshop's answers, with the motion template offering an override as a 2.32 Home box lists it. */
  const withHold = (ask: RulesWorkshopInput, out: () => RulesWorkshopOutput) => {
    const answer = out();
    if (answer.status === 'template')
      return Promise.resolve({ ...answer, template: { ...answer.template, hold } });
    if (answer.status === 'instance' && ask.action === 'instantiate')
      return Promise.resolve({
        ...answer,
        hold: ask.hold === 0 ? null : { seconds: ask.hold ?? hold.seconds, scope: hold.scope },
      });
    return Promise.resolve(answer);
  };

  it('keeps the override when a household template is changed, never saving it without', async () => {
    const t = setup(withHold);
    const first = t.fake.answer({
      action: 'template.save',
      name: 'Landing',
      about: 'Light.',
      body: landing,
      params: [
        {
          kind: 'duration',
          param: 'quiet',
          name: 'Quiet for',
          required: false,
          min: 60,
          max: 600,
          at: [{ part: 'until_when', index: 0, field: 'for' }],
        },
      ],
    });
    const id = first.status === 'saved' && first.saved.what === 'template' ? first.saved.template : '';
    const { result } = renderHook(
      () => useHomeTemplateMaker(t.app, { kind: 'template', template: id }, { ...context, minor: 32 }),
      { wrapper: t.wrapper },
    );
    await act(result.current.open);
    expect(result.current.hold).toMatchObject({
      name: hold.name,
      unit: 'minutes',
      seconds: 15,
      min: 0,
      max: 120,
    });
    act(() => result.current.setName('Landing at night'));
    await act(result.current.save);
    expect(t.of('template.save').at(-1)).toMatchObject({ name: 'Landing at night', hold });
  });

  it('lets the owner change or remove it, and waits while its bounds don’t fit', async () => {
    const t = setup(withHold);
    const first = t.fake.answer({
      action: 'template.save',
      name: 'Landing',
      about: 'Light.',
      body: landing,
      params: [
        {
          kind: 'duration',
          param: 'quiet',
          name: 'Quiet for',
          required: false,
          min: 60,
          max: 600,
          at: [{ part: 'until_when', index: 0, field: 'for' }],
        },
      ],
    });
    const id = first.status === 'saved' && first.saved.what === 'template' ? first.saved.template : '';
    const { result } = renderHook(
      () => useHomeTemplateMaker(t.app, { kind: 'template', template: id }, { ...context, minor: 32 }),
      { wrapper: t.wrapper },
    );
    await act(result.current.open);
    const draft = result.current.hold;
    if (!draft) throw new Error('no override');
    act(() => result.current.setHold({ ...draft, max: 10 }));
    expect(result.current.canSave).toBe(false);
    expect(result.current.holdProblem).toBe(result.current.words.hold.bounds);
    act(() => result.current.setHold({ ...draft, scope: 'rule', seconds: 30 }));
    expect(result.current.canSave).toBe(true);
    await act(result.current.save);
    expect(
      t.of('template.save').at(-1)?.action === 'template.save' && t.of('template.save').at(-1),
    ).toMatchObject({
      hold: { ...hold, seconds: 1800, scope: 'rule' },
    });
    act(() => result.current.offerHold(false));
  });

  it('offers a new override only on a Home box at 2.32', async () => {
    const t = setup();
    const source = { kind: 'rule' as const, name: 'Landing', says: 'Light.', body: landing as RuleBody };
    const older = renderHook(() => useHomeTemplateMaker(t.app, source, { ...context, minor: 31 }), {
      wrapper: t.wrapper,
    });
    await act(older.result.current.open);
    expect(older.result.current.holdOffered).toBe(false);
    act(() => older.result.current.offerHold(true));
    expect(older.result.current.hold).toBeNull();
    const now = renderHook(() => useHomeTemplateMaker(t.app, source, { ...context, minor: 32 }), {
      wrapper: t.wrapper,
    });
    await act(now.result.current.open);
    act(() => now.result.current.offerHold(true));
    expect(now.result.current.hold).toMatchObject({ unit: 'minutes', seconds: 15, scope: 'device' });
  });

  it('lets a person choose its length within the template’s bounds, and shows the one the save keeps', async () => {
    const t = setup(withHold);
    const { result } = renderHook(() => useHomeTemplateUse(t.app, WORKSHOP_IDS.motionLight, context), {
      wrapper: t.wrapper,
    });
    await act(result.current.open);
    act(() => result.current.setAnswer('movement', { kind: 'source', value: 'landing-motion.present' }));
    act(() => result.current.setAnswer('light', { kind: 'target', value: 'landing-light.on' }));
    act(() => result.current.setName('Landing light on movement'));
    expect(result.current.hold).toMatchObject({
      name: hold.name,
      unit: 'minutes',
      value: 15,
      min: 0,
      max: 120,
    });
    expect(result.current.hold?.problem).toBeNull();
    act(() => result.current.setHold(7201));
    expect(result.current.hold?.problem).toContain('2 h');
    expect(result.current.canReview).toBe(false);
    act(() => result.current.setHold(null));
    expect(result.current.canReview).toBe(false);
    act(() => result.current.setHold(1800));
    expect(result.current.canReview).toBe(true);
    await act(result.current.review);
    expect(t.of('instantiate').at(-1)).toMatchObject({ hold: 1800 });
    expect(result.current.reviewed?.hold).toContain('30 min');
    await act(result.current.back);
    act(() => result.current.setHold(0));
    await act(result.current.review);
    expect(t.of('instantiate').at(-1)).toMatchObject({ hold: 0 });
    // Off is said as off, by the template's own name for it.
    expect(result.current.reviewed?.hold).toBe(
      `${hold.name}: ${result.current.words.hold.none.split(': ')[1]}`,
    );
  });

  it('sends no override for a template without one', async () => {
    const t = setup();
    const builtIn = t.fake.answer({ action: 'template', template: WORKSHOP_IDS.motionLight });
    if (builtIn.status !== 'template') throw new Error('Missing motion template');
    const saved = t.fake.answer({
      action: 'template.save',
      name: 'No override',
      about: 'Motion light.',
      body: builtIn.template.body,
      params: builtIn.template.params,
    });
    if (saved.status !== 'saved' || saved.saved.what !== 'template') throw new Error('Template not saved');
    const id = saved.saved.template;
    const { result } = renderHook(() => useHomeTemplateUse(t.app, id, context), {
      wrapper: t.wrapper,
    });
    await act(result.current.open);
    expect(result.current.hold).toBeNull();
    act(() => result.current.setHold(60));
    act(() => result.current.setAnswer('movement', { kind: 'source', value: 'landing-motion.present' }));
    act(() => result.current.setAnswer('light', { kind: 'target', value: 'landing-light.on' }));
    act(() => result.current.setName('Landing light on movement'));
    await act(result.current.review);
    expect(t.of('instantiate').at(-1)).not.toHaveProperty('hold');
    expect(result.current.reviewed?.hold).toBeNull();
  });
});
