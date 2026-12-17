/**
 * The routine workshop in React (Home API 2.21, `rules.workshop`): the templates list; making a template from an
 * automation or changing one, with explicit typed choices; using one, through the Home box's review and dry run to a
 * rule saved off; undo; and an automation's dry run, who a run's messages reached and its skipped runs. Each flow keeps
 * its one-use tickets in its own state, bound to the session it started in, and drops an answer that comes after the
 * person moved on. Nothing here invents an outcome: every line comes from what the Home box answered.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RuleBody, RulesWorkshopInput, RulesWorkshopOutput, TemplateParam } from '@whombat/home-api/v2';
import { useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppError } from './api';
import { homeAppQueryKey } from './reactBase';
import { fillWords } from './words';
import {
  type HomeStepsBody,
  type HomeWorkshopAnswer,
  type HomeWorkshopContext,
  type HomeWorkshopDraft,
  type HomeWorkshopHoldDraft,
  type HomeWorkshopMakeProblem,
  type HomeWorkshopTemplate,
  homeWorkshopAnswerBlank,
  homeWorkshopArgs,
  homeWorkshopBounds,
  homeWorkshopClock,
  homeWorkshopDeliveriesView,
  homeWorkshopDraftsOf,
  homeWorkshopDryRunView,
  homeWorkshopHoldDraftOf,
  homeWorkshopHoldFits,
  homeWorkshopHoldOf,
  homeWorkshopHoldOffered,
  homeWorkshopHoldView,
  homeWorkshopInstanceView,
  homeWorkshopMessageMax,
  homeWorkshopNewDraft,
  homeWorkshopNewHold,
  homeWorkshopParams,
  homeWorkshopProblemText,
  homeWorkshopRefusedText,
  homeWorkshopSkipView,
  homeWorkshopSlots,
  homeWorkshopSources,
  homeWorkshopTargets,
  homeWorkshopTemplateBody,
  homeWorkshopTemplateProblems,
  homeWorkshopUndoLine,
} from './workshop';
import { homeWorkshopWords } from './workshopWords';

type Out<S extends RulesWorkshopOutput['status']> = Extract<RulesWorkshopOutput, { status: S }>;
type Saved = Out<'saved'>;
export type HomeWorkshopTemplateRow = Out<'templates'>['templates'][number];

const TEMPLATES_KEY = homeAppQueryKey('rules.workshop', { action: 'templates' });
/** Templates come 32 a page; a home keeps 64 besides the box's own. */
const TEMPLATE_PAGES = 4;
const SKIPPED_PAGES = 10;

async function ask(app: HomeAppApi, input: RulesWorkshopInput): Promise<RulesWorkshopOutput> {
  return (await app.call('rules.workshop', input as never)) as RulesWorkshopOutput;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
const retryOnce = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;

/* One flow at a time, in one session ------------------------------------------------------------------------------ */

/**
 * A flow's hold on the session it started in: every answer is taken only while the person is still at that step of
 * that flow, in that same session (`reviewSession`); otherwise it is dropped.
 */
function useFlow(app: HomeAppApi) {
  const session = useRef<(() => boolean) | null>(null);
  const turn = useRef(0);
  return {
    /** Starts a new flow; false when there is no open session to start it in. */
    begin() {
      turn.current++;
      session.current = app.reviewSession?.() ?? null;
      return session.current !== null;
    },
    /** A new step of the flow; answers for earlier steps are dropped. */
    step() {
      return ++turn.current;
    },
    /** Whether the answer for step `id` still counts; null when the session went. */
    current(id: number): boolean | null {
      if (id !== turn.current) return false;
      return session.current?.() ? true : null;
    },
    live() {
      return !!session.current?.();
    },
    end() {
      turn.current++;
      session.current = null;
    },
  };
}

function refusedOrFailed(out: RulesWorkshopOutput, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale);
  return out.status === 'refused' ? homeWorkshopRefusedText(out.why, c) : w.common.failed;
}

/** What a thrown call means to the person: gone with the session, too late, or just no answer. */
function thrownText(error: unknown, c: HomeWorkshopContext, uncertain = false): string {
  const w = homeWorkshopWords(c.locale);
  const code = homeAppError(error)?.code;
  if (code === 'expired') return w.refused.expired;
  if (code === 'unreachable') return w.common.disconnected;
  return uncertain ? w.common.uncertain : w.common.failed;
}

/* Templates ------------------------------------------------------------------------------------------------------ */

/** Every template on the Home box, the box's own first as it lists them. */
export function useHomeWorkshopTemplates(app: HomeAppApi | null, enabled = true) {
  return useQuery<HomeWorkshopTemplateRow[]>({
    queryKey: TEMPLATES_KEY,
    queryFn: async () => {
      if (!app) throw unreachable();
      const rows: HomeWorkshopTemplateRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < TEMPLATE_PAGES; page++) {
        const out = await ask(app, { action: 'templates', ...(after ? { after } : {}) });
        if (out.status !== 'templates') throw new Error('templates');
        rows.push(...out.templates);
        if (!out.next) break;
        after = out.next;
      }
      return rows;
    },
    enabled: app !== null && enabled,
    retry: retryOnce,
    staleTime: 30_000,
  });
}

/** An undo of something the workshop saved: what it was, the ticket and until when it holds. */
interface Receipt {
  undo: string;
  undoUntil: string;
  saved: Saved['saved'];
}

/** Removing a household template, and undoing that while the Home box still allows it. */
export function useHomeTemplateRemove(app: HomeAppApi, context: HomeWorkshopContext) {
  const qc = useQueryClient();
  const flow = useFlow(app);
  const [s, set] = useState<{
    phase: 'idle' | 'busy' | 'removed' | 'undone';
    name: string;
    error: string | null;
    receipt: Receipt | null;
  }>({ phase: 'idle', name: '', error: null, receipt: null });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session or Home box starts again.
  useEffect(() => () => flow.end(), [app]);
  const w = homeWorkshopWords(context.locale);
  async function remove(row: Pick<HomeWorkshopTemplateRow, 'template' | 'name' | 'revision' | 'origin'>) {
    if (s.phase === 'busy' || row.origin !== 'household' || !flow.begin()) return;
    const id = flow.step();
    set({ phase: 'busy', name: row.name, error: null, receipt: null });
    try {
      const out = await ask(app, {
        action: 'template.remove',
        template: row.template,
        revision: row.revision,
      });
      if (!flow.current(id)) return;
      if (out.status !== 'saved' || out.saved.what !== 'template_removed')
        return set({ phase: 'idle', name: row.name, error: refusedOrFailed(out, context), receipt: null });
      set({ phase: 'removed', name: row.name, error: null, receipt: out });
    } catch (e) {
      if (flow.current(id))
        set({ phase: 'idle', name: row.name, error: thrownText(e, context, true), receipt: null });
    } finally {
      void qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
    }
  }
  async function undo() {
    const receipt = s.receipt;
    if (s.phase !== 'removed' || !receipt) return;
    const id = flow.step();
    set({ ...s, phase: 'busy', error: null });
    try {
      const out = await ask(app, { action: 'undo', undo: receipt.undo });
      if (!flow.current(id)) return;
      if (out.status !== 'undone')
        return set({ ...s, phase: 'removed', error: refusedOrFailed(out, context) });
      set({ ...s, phase: 'undone', error: null, receipt: null });
    } catch (e) {
      if (flow.current(id)) set({ ...s, phase: 'removed', error: thrownText(e, context) });
    } finally {
      void qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
    }
  }
  return {
    words: w,
    phase: s.phase,
    busy: s.phase === 'busy',
    error: s.error,
    line:
      s.phase === 'removed'
        ? fillWords(w.templates.removed, { name: s.name })
        : s.phase === 'undone'
          ? w.make.undone
          : null,
    undoLine: s.receipt ? homeWorkshopUndoLine(s.receipt.undoUntil, context) : null,
    canUndo: s.phase === 'removed' && !!s.receipt,
    remove,
    undo,
    dismiss() {
      flow.end();
      set({ phase: 'idle', name: '', error: null, receipt: null });
    },
  };
}

/* Making or changing a template ---------------------------------------------------------------------------------- */

/** Where a new template comes from: an automation's own steps, or a template of the household to change. */
export type HomeTemplateSource =
  | { kind: 'rule'; name: string; says: string; body: RuleBody }
  | { kind: 'template'; template: string };

interface MakerState {
  phase: 'closed' | 'loading' | 'edit' | 'saved' | 'undone' | 'unavailable';
  busy: boolean;
  error: string | null;
  body: HomeStepsBody | null;
  name: string;
  about: string;
  drafts: HomeWorkshopDraft[];
  base: { template: string; revision: number } | null;
  receipt: Receipt | null;
  made: number;
  /** What the template leaves out of the rule it is made from (2.30: starts on answers to its alerts). */
  note: string | null;
  /**
   * From 2.32, the manual override the template offers, as the person makes or changes it; null for none. A template
   * that has one keeps it exactly unless the person changes or removes it.
   */
  hold: HomeWorkshopHoldDraft | null;
}

const closedMaker: MakerState = {
  phase: 'closed',
  busy: false,
  error: null,
  body: null,
  name: '',
  about: '',
  drafts: [],
  base: null,
  receipt: null,
  made: 0,
  note: null,
  hold: null,
};

/**
 * A template made from an automation, or a household template changed: the person picks, part by part, which fields
 * people choose when they use it (nothing is picked for them), names each choice and its bounds, and saves it. Save
 * stays off until the choices fit the automation as the Home box checks them.
 */
export function useHomeTemplateMaker(
  app: HomeAppApi,
  source: HomeTemplateSource,
  context: HomeWorkshopContext,
) {
  const qc = useQueryClient();
  const flow = useFlow(app);
  const [s, set] = useState<MakerState>(closedMaker);
  const live = useRef(s);
  const put = (next: MakerState) => {
    live.current = next;
    set(next);
  };
  const w = homeWorkshopWords(context.locale);
  const sourceKey =
    source.kind === 'rule' ? `rule:${JSON.stringify(source.body)}` : `template:${source.template}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session, Home box or source starts again.
  useEffect(() => {
    put(closedMaker);
    return () => flow.end();
  }, [app, sourceKey]);

  function unavailable(error: string) {
    flow.end();
    put({ ...closedMaker, phase: 'unavailable', error });
  }

  async function open() {
    if (live.current.busy) return;
    if (!flow.begin()) return unavailable(w.common.disconnected);
    if (source.kind === 'rule') {
      if (source.body.kind !== 'steps') return unavailable(w.make.none);
      const kept = homeWorkshopTemplateBody(source.body);
      if (!kept) return unavailable(w.make.onlyAnswers);
      const about = source.says.trim();
      return put({
        ...closedMaker,
        phase: 'edit',
        body: kept.body,
        note: kept.leftOut ? w.make.answersLeftOut : null,
        name: source.name.slice(0, 80),
        about: about.length <= 280 ? about : '',
      });
    }
    const id = flow.step();
    put({ ...closedMaker, phase: 'loading', busy: true });
    try {
      const out = await ask(app, { action: 'template', template: source.template });
      const now = flow.current(id);
      if (now === null) return unavailable(w.common.disconnected);
      if (!now) return;
      if (out.status !== 'template') return unavailable(refusedOrFailed(out, context));
      const t = out.template;
      if (t.origin !== 'household') return unavailable(w.refused.not_editable);
      put({
        ...closedMaker,
        phase: 'edit',
        body: t.body,
        name: t.name,
        about: t.about,
        drafts: homeWorkshopDraftsOf(t, context),
        base: { template: t.template, revision: t.revision },
        made: t.params.length,
        hold: t.hold ? homeWorkshopHoldDraftOf(t.hold) : null,
      });
    } catch (e) {
      if (flow.current(id) !== false) unavailable(thrownText(e, context));
    }
  }

  function edit(patch: Partial<MakerState>) {
    const now = live.current;
    if (now.phase !== 'edit' || now.busy) return;
    put({ ...now, ...patch, error: null });
  }

  /** Which choice fills a field: none (`fixed`), a new one, or an existing choice of the same kind. */
  function bind(key: string, to: 'fixed' | 'new' | string) {
    const now = live.current;
    if (now.phase !== 'edit' || now.busy || !now.body) return;
    const slot = homeWorkshopSlots(now.body, context).find((x) => x.key === key);
    if (!slot) return;
    let drafts = now.drafts
      .map((d) => {
        if (!d.slots.includes(key)) return d;
        const slots = d.slots.filter((k) => k !== key);
        return { ...d, slots, maxLength: d.kind === 'message' ? homeWorkshopMessageMax(slots) : d.maxLength };
      })
      .filter((d) => d.slots.length > 0);
    let made = now.made;
    if (to === 'new') drafts = [...drafts, homeWorkshopNewDraft(now.body, slot, `n${++made}`, context)];
    else if (to !== 'fixed')
      drafts = drafts.map((d) =>
        d.id === to && d.kind === slot.kind
          ? {
              ...d,
              slots: [...d.slots, key],
              maxLength: d.kind === 'message' ? homeWorkshopMessageMax([...d.slots, key]) : d.maxLength,
            }
          : d,
      );
    put({ ...now, drafts, made, error: null });
  }

  function setDraft(
    id: string,
    patch: Partial<Pick<HomeWorkshopDraft, 'name' | 'required' | 'min' | 'max' | 'step' | 'options'>>,
  ) {
    const now = live.current;
    if (now.phase !== 'edit' || now.busy) return;
    put({ ...now, drafts: now.drafts.map((d) => (d.id === id ? { ...d, ...patch } : d)), error: null });
  }

  const checked = s.body ? homeWorkshopParams(s.body, s.drafts) : null;
  const topProblems = homeWorkshopTemplateProblems(s.name, s.about);
  // An override is sent exactly as shown, or the save waits until it fits: it is never left out.
  const hold = s.hold ? homeWorkshopHoldOf(s.hold) : null;
  const holdOk = !s.hold || hold !== null;
  const canSave = s.phase === 'edit' && !s.busy && !!checked?.ok && topProblems.length === 0 && holdOk;

  async function save() {
    const now = live.current;
    if (!canSave || now !== s || !now.body || !checked?.ok) return;
    const id = flow.step();
    put({ ...now, busy: true, error: null });
    const base = now.base;
    try {
      const out = await ask(app, {
        action: 'template.save',
        ...(base ? { template: base.template, revision: base.revision } : {}),
        name: now.name.trim(),
        about: now.about.trim(),
        body: now.body,
        params: checked.params,
        ...(hold ? { hold } : {}),
      });
      const ok = flow.current(id);
      if (ok === null) return unavailable(w.common.uncertain);
      if (!ok) return;
      if (out.status !== 'saved' || out.saved.what !== 'template')
        return put({ ...live.current, busy: false, error: refusedOrFailed(out, context) });
      put({ ...live.current, phase: 'saved', busy: false, receipt: out });
    } catch (e) {
      if (flow.current(id) !== false) unavailable(thrownText(e, context, true));
    } finally {
      void qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
    }
  }

  async function undo() {
    const now = live.current;
    if (now.phase !== 'saved' || now.busy || !now.receipt) return;
    const id = flow.step();
    put({ ...now, busy: true, error: null });
    try {
      const out = await ask(app, { action: 'undo', undo: now.receipt.undo });
      if (!flow.current(id)) return;
      if (out.status !== 'undone')
        return put({ ...live.current, busy: false, error: refusedOrFailed(out, context) });
      put({ ...live.current, phase: 'undone', busy: false, receipt: null });
    } catch (e) {
      if (flow.current(id)) put({ ...live.current, busy: false, error: thrownText(e, context) });
    } finally {
      void qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
    }
  }

  const slots = s.body ? homeWorkshopSlots(s.body, context) : [];
  const problemOf = (draft: string) =>
    checked && !checked.ok ? (checked.problems.find((p) => p.draft === draft)?.problem ?? null) : null;
  const problemText = (p: HomeWorkshopMakeProblem) => w.make.problems[p];
  const general = [
    ...topProblems,
    ...(checked && !checked.ok ? checked.problems.filter((p) => p.draft === null).map((p) => p.problem) : []),
  ];
  return {
    words: w,
    phase: s.phase,
    busy: s.busy,
    error: s.error,
    editing: s.base !== null,
    title: s.base ? w.make.editTitle : w.make.title,
    name: s.name,
    about: s.about,
    note: s.note,
    slots: slots.map((slot) => {
      const bound = s.drafts.find((d) => d.slots.includes(slot.key));
      return {
        ...slot,
        kindText: w.kinds[slot.kind],
        value: bound?.id ?? 'fixed',
        options: [
          { value: 'fixed', label: w.make.fixed },
          { value: 'new', label: w.make.newChoice },
          ...s.drafts
            .filter((d) => d.kind === slot.kind)
            .map((d) => ({
              value: d.id,
              label: fillWords(w.make.sameAs, { name: d.name.trim() || w.kinds[d.kind] }),
            })),
        ],
      };
    }),
    drafts: s.drafts.map((d) => {
      const problem = problemOf(d.id);
      return {
        ...d,
        kindText: w.kinds[d.kind],
        fills: fillWords(w.make.usedIn, {
          parts: d.slots
            .map((k) => {
              const slot = slots.find((x) => x.key === k);
              return slot ? `${slot.part} · ${slot.field}` : k;
            })
            .join(', '),
        }),
        problem: problem ? problemText(problem) : null,
      };
    }),
    problems: [...new Set(general)].map(problemText),
    /** From 2.32: the override it offers, whether one may be added here, and why it doesn't fit yet. */
    hold: s.hold,
    holdOffered: s.hold !== null || homeWorkshopHoldOffered(context),
    holdProblem: holdOk ? null : w.hold.bounds,
    setHold(next: HomeWorkshopHoldDraft | null) {
      edit({ hold: next });
    },
    offerHold(on: boolean) {
      if (on && !homeWorkshopHoldOffered(context) && !live.current.hold) return;
      edit({ hold: on ? (live.current.hold ?? homeWorkshopNewHold(context)) : null });
    },
    canSave,
    saved: s.receipt?.saved.what === 'template' ? s.receipt.saved.template : null,
    undoLine: s.receipt ? homeWorkshopUndoLine(s.receipt.undoUntil, context) : null,
    open,
    close() {
      flow.end();
      put(closedMaker);
    },
    setName: (name: string) => edit({ name }),
    setAbout: (about: string) => edit({ about }),
    bind,
    setDraft,
    save,
    undo,
  };
}

/* Using a template ----------------------------------------------------------------------------------------------- */

type Instance = Out<'instance'>;

interface UseState {
  phase: 'closed' | 'loading' | 'fill' | 'review' | 'saved' | 'undone' | 'unavailable';
  busy: boolean;
  error: string | null;
  template: HomeWorkshopTemplate | null;
  name: string;
  answers: Record<string, HomeWorkshopAnswer | null>;
  instance: Instance | null;
  /**
   * From 2.32, the length of the template's manual override the person chose, in seconds (null while the field is
   * empty or not whole seconds); null itself for the template's own.
   */
  hold: { seconds: number | null } | null;
  ticket: string | null;
  /** When the review lapses, on this device's clock. */
  expires: number;
  receipt: Receipt | null;
}

const closedUse: UseState = {
  phase: 'closed',
  busy: false,
  error: null,
  template: null,
  name: '',
  answers: {},
  instance: null,
  hold: null,
  ticket: null,
  expires: 0,
  receipt: null,
};

/** The longest a review is held on the Home box. */
const REVIEW_MS = 10 * 60_000;

/**
 * Using a template: the person answers each choice (a device, value, scene or people they pick themselves), the Home
 * box works out the automation and checks it with a dry run, and Save keeps it switched off while the review holds.
 * Leaving, going back or closing cancels the review; Undo removes the rule while it is still off.
 */
export function useHomeTemplateUse(app: HomeAppApi, template: string, context: HomeWorkshopContext) {
  const qc = useQueryClient();
  const flow = useFlow(app);
  const [s, set] = useState<UseState>(closedUse);
  const live = useRef(s);
  const [now, tick] = useState(Date.now);
  const put = (next: UseState) => {
    live.current = next;
    set(next);
  };
  const w = homeWorkshopWords(context.locale);

  function cancel(ticket: string | null) {
    if (ticket && flow.live()) void ask(app, { action: 'cancel', review: ticket }).catch(() => {});
  }
  function end() {
    cancel(live.current.ticket);
    flow.end();
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session, Home box or template starts again.
  useEffect(() => {
    put(closedUse);
    return end;
  }, [app, template]);

  // The review's clock, and the session it was made in: a review never outlives either.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the flow and its state live in refs.
  useEffect(() => {
    if (s.phase !== 'review') return;
    const clock = setInterval(() => {
      if (!flow.live()) {
        flow.end();
        put({ ...closedUse, phase: 'unavailable', error: w.common.disconnected });
        return;
      }
      tick(Date.now());
    }, 1000);
    return () => clearInterval(clock);
  }, [s.phase, w.common.disconnected]);

  function unavailable(error: string) {
    end();
    put({ ...closedUse, phase: 'unavailable', error });
  }

  async function open() {
    if (live.current.busy) return;
    end();
    if (!flow.begin()) return unavailable(w.common.disconnected);
    const id = flow.step();
    put({ ...closedUse, phase: 'loading', busy: true });
    try {
      const out = await ask(app, { action: 'template', template });
      const ok = flow.current(id);
      if (ok === null) return unavailable(w.common.disconnected);
      if (!ok) return;
      if (out.status !== 'template') return unavailable(refusedOrFailed(out, context));
      const t = out.template;
      const answers: Record<string, HomeWorkshopAnswer | null> = {};
      for (const p of t.params) answers[p.param] = homeWorkshopAnswerBlank(p, t.body);
      put({ ...closedUse, phase: 'fill', template: t, name: t.name, answers });
    } catch (e) {
      if (flow.current(id) !== false) unavailable(thrownText(e, context));
    }
  }

  function fill(patch: Partial<UseState>) {
    const cur = live.current;
    if (cur.phase !== 'fill' || cur.busy) return;
    put({ ...cur, ...patch, instance: null, error: null });
  }
  function setAnswer(param: string, answer: HomeWorkshopAnswer | null) {
    const cur = live.current;
    const p = cur.template?.params.find((x) => x.param === param);
    if (!p || (answer && answer.kind !== p.kind) || (!answer && p.required)) return;
    fill({ answers: { ...cur.answers, [param]: answer } });
  }

  const checked = s.template ? homeWorkshopArgs(s.template, s.answers) : null;
  const nameOk = s.name.trim().length > 0 && s.name.trim().length <= 80;
  const templateHold = s.template?.hold;
  const holdOk =
    !templateHold || homeWorkshopHoldFits(templateHold, s.hold ? s.hold.seconds : templateHold.seconds);
  const canReview =
    s.phase === 'fill' &&
    !s.busy &&
    nameOk &&
    holdOk &&
    !!checked &&
    checked.missing.length === 0 &&
    checked.problems.length === 0;

  async function review() {
    const cur = live.current;
    const t = cur.template;
    if (!canReview || cur !== s || !t || !checked) return;
    const id = flow.step();
    put({ ...cur, busy: true, error: null, instance: null });
    try {
      const out = await ask(app, {
        action: 'instantiate',
        template: t.template,
        revision: t.revision,
        name: cur.name.trim(),
        args: checked.args,
        // The person's own length of the template's manual override; left out, the template's own applies.
        ...(t.hold && cur.hold?.seconds != null ? { hold: cur.hold.seconds } : {}),
      });
      const ok = flow.current(id);
      if (ok !== true) {
        if (out.status === 'instance' && out.review) cancel(out.review);
        if (ok === null) unavailable(w.common.disconnected);
        return;
      }
      if (out.status !== 'instance')
        return put({ ...live.current, busy: false, error: refusedOrFailed(out, context) });
      if (out.template !== t.template) {
        cancel(out.review);
        return put({ ...live.current, busy: false, error: w.common.failed });
      }
      // The Home box's own problems stand until the person changes an answer; there is no review to save.
      if (!out.review || out.problems.length) return put({ ...live.current, busy: false, instance: out });
      // The time left is read on the Home box's own clock (its dry run's time to its expiry), then counted down on
      // this device's, so a phone whose clock is off still shows the review's true minutes.
      const at = Date.now();
      const boxNow = out.dryRun ? Date.parse(out.dryRun.at) : Number.NaN;
      const left = out.expires && Number.isFinite(boxNow) ? Date.parse(out.expires) - boxNow : REVIEW_MS;
      tick(at);
      put({
        ...live.current,
        phase: 'review',
        busy: false,
        instance: out,
        ticket: out.review,
        expires: at + Math.max(0, Math.min(REVIEW_MS, Number.isFinite(left) ? left : 0)),
      });
    } catch (e) {
      if (flow.current(id) !== false) put({ ...live.current, busy: false, error: thrownText(e, context) });
    }
  }

  function back() {
    const cur = live.current;
    if (cur.phase !== 'review' || cur.busy) return;
    flow.step();
    cancel(cur.ticket);
    put({ ...cur, phase: 'fill', ticket: null, instance: null, error: null });
  }

  const seconds = Math.max(0, Math.ceil((s.expires - now) / 1000));
  const canSave = s.phase === 'review' && !!s.ticket && !s.busy && seconds > 0;

  async function save() {
    const cur = live.current;
    if (!canSave || cur !== s || !cur.ticket) return;
    if (Date.now() >= cur.expires) return tick(Date.now());
    const id = flow.step();
    const ticket = cur.ticket;
    put({ ...cur, busy: true, ticket: null, error: null });
    try {
      const out = await ask(app, { action: 'instance.save', review: ticket });
      const ok = flow.current(id);
      if (ok === null) return unavailable(w.common.uncertain);
      if (!ok) return;
      if (out.status === 'refused')
        return put({
          ...live.current,
          phase: 'fill',
          busy: false,
          instance: null,
          error: refusedOrFailed(out, context),
        });
      if (out.status !== 'saved' || out.saved.what !== 'rule') return unavailable(w.common.uncertain);
      put({ ...live.current, phase: 'saved', busy: false, receipt: out });
    } catch (e) {
      if (flow.current(id) !== false) unavailable(thrownText(e, context, true));
    } finally {
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules') });
    }
  }

  async function undo() {
    const cur = live.current;
    if (cur.phase !== 'saved' || cur.busy || !cur.receipt) return;
    const id = flow.step();
    put({ ...cur, busy: true, error: null });
    try {
      const out = await ask(app, { action: 'undo', undo: cur.receipt.undo });
      if (!flow.current(id)) return;
      if (out.status !== 'undone')
        return put({ ...live.current, busy: false, error: refusedOrFailed(out, context) });
      put({ ...live.current, phase: 'undone', busy: false, receipt: null });
    } catch (e) {
      if (flow.current(id)) put({ ...live.current, busy: false, error: thrownText(e, context) });
    } finally {
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules') });
    }
  }

  const t = s.template;
  const params: TemplateParam[] = t?.params ?? [];
  const choices = context.choices ?? null;
  const instance = s.instance ? homeWorkshopInstanceView(s.instance, params, context, t?.hold?.name) : null;
  return {
    words: w,
    phase: s.phase,
    busy: s.busy,
    error: s.error,
    title: t ? fillWords(w.use.title, { name: t.name }) : '',
    about: t?.about ?? '',
    name: s.name,
    params: params.map((p) => ({
      param: p,
      kindText: w.kinds[p.kind],
      answer: s.answers[p.param] ?? null,
      bounds: homeWorkshopBounds(p, context),
      rooms:
        choices && p.kind === 'target'
          ? homeWorkshopTargets(p, choices)
          : choices && p.kind === 'source'
            ? homeWorkshopSources(p, choices)
            : [],
      blank: homeWorkshopAnswerBlank({ ...p, required: true } as TemplateParam, t?.body ?? emptyBody),
    })),
    missing: checked?.missing.length ? fillWords(w.use.missing, { names: checked.missing.join(', ') }) : null,
    problems: [
      ...(checked?.problems ?? []).map((p) => homeWorkshopProblemText(p, params, context)),
      ...(s.phase === 'fill' && instance ? instance.problems : []),
    ],
    canReview,
    reviewed: s.phase === 'review' ? instance : null,
    seconds,
    clock: homeWorkshopClock(seconds),
    canSave,
    created: s.receipt?.saved.what === 'rule' ? s.receipt.saved.rule : null,
    undoLine: s.receipt ? homeWorkshopUndoLine(s.receipt.undoUntil, context) : null,
    open,
    close() {
      end();
      put(closedUse);
    },
    setName: (name: string) => fill({ name }),
    setAnswer,
    /** From 2.32: the template's manual override, its length the person chose (seconds; null while typed). */
    hold: t?.hold ? homeWorkshopHoldView(t.hold, s.hold ? s.hold.seconds : undefined, context) : null,
    setHold(seconds: number | null) {
      if (!live.current.template?.hold) return;
      // A length being typed stays as it is; the review waits until it fits.
      fill({ hold: { seconds } });
    },
    review,
    back,
    save,
    undo,
  };
}

const emptyBody: HomeStepsBody = { kind: 'steps', when: [], onlyIf: [], do: [], until: null } as never;

/* An automation: its dry run, a run's deliveries and its skipped runs -------------------------------------------- */

/**
 * What an automation would do if it started now, as the Home box works it out without sending anything; asked when
 * the person asks, and again for the other part (`until`) of an automation that has one.
 */
export function useHomeRuleDryRun(
  app: HomeAppApi,
  rule: string,
  body: RuleBody | null,
  context: HomeWorkshopContext,
) {
  const flow = useFlow(app);
  const [s, set] = useState<{
    phase: 'closed' | 'busy' | 'done' | 'failed';
    part: 'do' | 'until';
    dry: Out<'dry_run'>['dryRun'] | null;
    error: string | null;
  }>({ phase: 'closed', part: 'do', dry: null, error: null });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session, Home box or automation starts again.
  useEffect(() => {
    set({ phase: 'closed', part: 'do', dry: null, error: null });
    return () => flow.end();
  }, [app, rule]);
  const w = homeWorkshopWords(context.locale);
  async function check(part: 'do' | 'until' = s.part) {
    if (!flow.begin()) return set({ phase: 'failed', part, dry: null, error: w.common.disconnected });
    const id = flow.step();
    set({ phase: 'busy', part, dry: s.part === part ? s.dry : null, error: null });
    try {
      const out = await ask(app, { action: 'dry_run', of: { of: 'rule', rule }, part });
      if (!flow.current(id)) return;
      if (out.status !== 'dry_run' || out.dryRun.of.of !== 'rule' || out.dryRun.of.rule !== rule)
        return set({
          phase: 'failed',
          part,
          dry: null,
          error: out.status === 'refused' ? refusedOrFailed(out, context) : w.dryRun.failed,
        });
      set({ phase: 'done', part, dry: out.dryRun, error: null });
    } catch (e) {
      if (flow.current(id) !== false)
        set({ phase: 'failed', part, dry: null, error: thrownText(e, context) });
    }
  }
  return {
    words: w,
    phase: s.phase,
    busy: s.phase === 'busy',
    part: s.part,
    hasUntil: body?.kind === 'steps' && body.until !== null,
    error: s.error,
    view: s.dry ? homeWorkshopDryRunView(s.dry, body, context) : null,
    check,
    close() {
      flow.end();
      set({ phase: 'closed', part: 'do', dry: null, error: null });
    },
  };
}

/** Who a run's messages reached, person by person, as the Home box recorded it; read when the person asks. */
export function useHomeRuleDeliveries(
  app: HomeAppApi | null,
  rule: string,
  run: string,
  enabled: boolean,
  context: HomeWorkshopContext,
) {
  const q = useQuery<Out<'deliveries'>>({
    queryKey: homeAppQueryKey('rules.workshop', { action: 'deliveries', rule, run }),
    queryFn: async () => {
      if (!app) throw unreachable();
      const out = await ask(app, { action: 'deliveries', rule, run });
      if (out.status !== 'deliveries' || out.rule !== rule || out.run !== run) throw new Error('deliveries');
      return out;
    },
    enabled: app !== null && enabled,
    retry: retryOnce,
    staleTime: 30_000,
  });
  const w = homeWorkshopWords(context.locale);
  return {
    words: w,
    loading: q.isPending && enabled,
    error: q.isError ? w.deliveries.failed : null,
    view: q.data ? homeWorkshopDeliveriesView(q.data, context) : null,
    retry: () => void q.refetch(),
  };
}

/** The runs an automation skipped, newest first, and why each; more pages when the person asks. */
export function useHomeRuleSkipped(
  app: HomeAppApi | null,
  rule: string,
  body: RuleBody | null,
  enabled: boolean,
  context: HomeWorkshopContext,
) {
  const q = useInfiniteQuery({
    queryKey: homeAppQueryKey('rules.workshop', { action: 'skipped', rule }),
    queryFn: async ({ pageParam }) => {
      if (!app) throw unreachable();
      const out = await ask(app, { action: 'skipped', rule, ...(pageParam ? { after: pageParam } : {}) });
      if (out.status !== 'skipped' || out.rule !== rule) throw new Error('skipped');
      return out;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, all) => (all.length < SKIPPED_PAGES ? last.next : null),
    enabled: app !== null && enabled,
    retry: retryOnce,
    staleTime: 30_000,
  });
  const w = homeWorkshopWords(context.locale);
  const skips = q.data?.pages.flatMap((p) => p.skips) ?? [];
  return {
    words: w,
    loading: q.isPending && enabled,
    error: q.isError ? w.skipped.failed : null,
    rows: skips.map((skip) => homeWorkshopSkipView(skip, body, context)),
    more: q.hasNextPage && !q.isFetchingNextPage,
    loadingMore: q.isFetchingNextPage,
    showMore: () => void q.fetchNextPage(),
    retry: () => void q.refetch(),
  };
}
