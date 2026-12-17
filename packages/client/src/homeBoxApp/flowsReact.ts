/**
 * Flows and reusable scripts in React (Home API 2.36, `rules.flows`): the lists, a script's page, making or changing a
 * flow through the Home box's draft, its review and a save that is always switched off, undo, the try-out, and making,
 * changing and removing a script. Each editor keeps its tickets in its own state, bound to the session it began in, and
 * drops an answer that comes after the person moved on. Nothing here invents an outcome: every line comes from what
 * the Home box answered.
 */
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  FlowBody,
  FlowDetail,
  FlowDryRun,
  FlowRow,
  FlowScript,
  RulesFlowsInput,
  RulesFlowsOutput,
  ScriptLike,
  ScriptRow,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeFlowCompare,
  type HomeFlowDraftAnswer,
  type HomeFlowDryRunView,
  type HomeFlowOutputsView,
  type HomeFlowRefused,
  type HomeFlowSaved,
  type HomeFlowsContext,
  homeFlowBoxProblems,
  homeFlowCompare,
  homeFlowDryRunView,
  homeFlowLines,
  homeFlowOutputsOf,
  homeFlowOutputsView,
  homeFlowRefusalText,
  homeFlowsWords,
} from './flows';
import {
  type HomeFlowForm,
  type HomeFlowProblem,
  type HomeFlowStepForm,
  type HomeScriptFields,
  type HomeScriptForm,
  homeFlowFormOf,
  homeFlowInput,
  homeFlowNewForm,
  homeFlowWalkForm,
  homeScriptFormOf,
  homeScriptInput,
  homeScriptNewForm,
} from './flowsForm';
import { homeAppQueryKey } from './reactBase';
import { fillWords } from './words';

type Out<S extends RulesFlowsOutput['status']> = Extract<RulesFlowsOutput, { status: S }>;
export type HomeFlowScriptPage = Out<'script'>;

export const HOME_FLOWS_KEY = homeAppQueryKey('rules.flows', { action: 'flows' });
export const HOME_FLOW_SCRIPTS_KEY = homeAppQueryKey('rules.flows', { action: 'scripts' });
const scriptKey = (script: string) => homeAppQueryKey('rules.flows', { action: 'script', script });
/** A household keeps 64 scripts and a page holds 32; flows come 50 a page. */
const SCRIPT_PAGES = 2;
const FLOW_PAGES = 4;

async function ask(app: HomeAppApi, input: RulesFlowsInput): Promise<RulesFlowsOutput> {
  return (await app.call('rules.flows', input as never)) as RulesFlowsOutput;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
const retryOnce = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;

/** A change's hold on the session it began in: answers count only at the same step, in that same session. */
function useTurns(app: HomeAppApi | null) {
  const session = useRef<(() => boolean) | null>(null);
  const turn = useRef(0);
  return {
    begin() {
      turn.current++;
      session.current = app?.reviewSession?.() ?? null;
      return session.current !== null;
    },
    step() {
      return ++turn.current;
    },
    current(id: number): boolean | null {
      if (id !== turn.current) return false;
      return session.current?.() ? true : null;
    },
    end() {
      turn.current++;
      session.current = null;
    },
  };
}

/** A state whose latest value an answer reads, so a slow answer never writes over what the person did since. */
function useLive<T>(initial: T) {
  const [state, setState] = useState(initial);
  const live = useRef(state);
  const put = (next: T) => {
    live.current = next;
    setState(next);
  };
  return [state, put, live] as const;
}

/** What a thrown call means to the person: gone with the session, or no answer (maybe done: look before trying). */
function thrownText(error: unknown, c: HomeFlowsContext, uncertain = false): string {
  const w = homeFlowsWords(c.locale).common;
  const code = homeAppError(error)?.code;
  if (code === 'unreachable' || code === 'removed') return w.disconnected;
  if (code === 'not_allowed' || code === 'unknown_call') return w.notAllowed;
  return uncertain ? w.uncertain : w.failed;
}

function invalidate(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.flows') });
  void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules') });
  void qc.invalidateQueries({ queryKey: homeAppQueryKey('rule') });
}

/* Lists ---------------------------------------------------------------------------------------------------------- */

/** Every flow on the Home box, as it lists them. */
export function useHomeFlows(app: HomeAppApi | null, enabled = true) {
  return useQuery<FlowRow[]>({
    queryKey: HOME_FLOWS_KEY,
    queryFn: async () => {
      if (!app) throw unreachable();
      const rows: FlowRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < FLOW_PAGES; page++) {
        const out = await ask(app, { action: 'flows', ...(after ? { after } : {}) });
        if (out.status !== 'flows') throw new Error('flows');
        rows.push(...out.flows);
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

/** Every script the household keeps. */
export function useHomeFlowScripts(app: HomeAppApi | null, enabled = true) {
  return useQuery<ScriptRow[]>({
    queryKey: HOME_FLOW_SCRIPTS_KEY,
    queryFn: async () => {
      if (!app) throw unreachable();
      const rows: ScriptRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < SCRIPT_PAGES; page++) {
        const out = await ask(app, { action: 'scripts', ...(after ? { after } : {}) });
        if (out.status !== 'scripts') throw new Error('scripts');
        rows.push(...out.scripts);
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

/** One flow in full, as the Home box keeps it; null when it is gone. */
export function useHomeFlow(app: HomeAppApi | null, rule: string | null) {
  return useQuery<FlowDetail | null>({
    queryKey: homeAppQueryKey('rules.flows', { action: 'flow', rule: rule ?? '' }),
    queryFn: async () => {
      if (!app || !rule) throw unreachable();
      const out = await ask(app, { action: 'flow', rule });
      if (out.status === 'refused' && out.why === 'not_found') return null;
      if (out.status !== 'flow') throw new Error('flow');
      return out.flow;
    },
    enabled: app !== null && rule !== null,
    retry: retryOnce,
    staleTime: 15_000,
  });
}

/** One script's page: the script as the Home box keeps it and the flows that use it; null when it is gone. */
export function useHomeFlowScript(app: HomeAppApi | null, script: string | null) {
  return useQuery<HomeFlowScriptPage | null>({
    queryKey: scriptKey(script ?? ''),
    queryFn: async () => {
      if (!app || !script) throw unreachable();
      const out = await ask(app, { action: 'script', script });
      if (out.status === 'refused' && out.why === 'not_found') return null;
      if (out.status !== 'script') throw new Error('script');
      return out;
    },
    enabled: app !== null && script !== null,
    retry: retryOnce,
    staleTime: 15_000,
  });
}

/**
 * The scripts a flow calls, read in full so its calls are checked as the Home box will check them: a script as kept, null
 * when it is gone, undefined while it is read or couldn't be.
 */
export function useHomeFlowScriptsRead(app: HomeAppApi | null, ids: readonly string[]) {
  const unique = useMemo(() => [...new Set(ids)].sort(), [ids]);
  const results = useQueries({
    queries: unique.map((script) => ({
      queryKey: scriptKey(script),
      queryFn: async (): Promise<HomeFlowScriptPage | null> => {
        if (!app) throw unreachable();
        const out = await ask(app, { action: 'script', script });
        if (out.status === 'refused' && out.why === 'not_found') return null;
        if (out.status !== 'script') throw new Error('script');
        return out;
      },
      enabled: app !== null,
      retry: retryOnce,
      staleTime: 15_000,
    })),
  });
  const known = new Map<string, FlowScript | null>();
  unique.forEach((id, i) => {
    const r = results[i];
    if (r?.data !== undefined) known.set(id, r.data?.script ?? null);
  });
  const key = unique
    .map((id) => `${id}:${known.has(id) ? (known.get(id)?.revision ?? 'gone') : '?'}`)
    .join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key says every script and its revision.
  return useMemo(() => {
    const map = new Map(known);
    return {
      lookup: (id: string): ScriptLike | null | undefined =>
        map.has(id) ? (map.get(id) ?? null) : undefined,
      loading: unique.some((id) => !map.has(id)),
    };
  }, [key]);
}

function callsOf(steps: readonly HomeFlowStepForm[]): string[] {
  const ids: string[] = [];
  for (const s of homeFlowWalkForm(steps)) if (s.do === 'call' && s.script) ids.push(s.script);
  return ids;
}

function bodyCalls(body: FlowBody | null | undefined): string[] {
  if (!body) return [];
  const ids: string[] = [];
  const visit = (steps: FlowBody['do']) => {
    for (const s of steps) {
      if (s.do === 'call') ids.push(s.script);
      if (s.do === 'choose') {
        for (const b of s.branches) visit(b.steps);
        visit(s.otherwise);
      }
      if (s.do === 'repeat') visit(s.steps);
      if (s.do === 'parallel') for (const b of s.branches) visit(b.steps);
    }
  };
  visit(body.do);
  return ids;
}

/* The try-out ---------------------------------------------------------------------------------------------------- */

export type HomeFlowTryState =
  | { state: 'idle' }
  | { state: 'trying' }
  | { state: 'ready'; dryRun: FlowDryRun }
  | { state: 'failed'; error: string };

/** The Home box's try-out of a saved flow or a draft: what it would do now. It sends nothing. */
export function useHomeFlowTry(app: HomeAppApi | null, context: HomeFlowsContext) {
  const [s, put, live] = useLive<HomeFlowTryState>({ state: 'idle' });
  const turn = useRef(0);
  async function tryNow(of: { of: 'rule'; rule: string } | { of: 'draft'; draft: string }) {
    if (!app || live.current.state === 'trying') return;
    const id = ++turn.current;
    put({ state: 'trying' });
    try {
      const out = await ask(app, { action: 'dry_run', of });
      if (id !== turn.current) return;
      if (out.status !== 'dry_run')
        return put({
          state: 'failed',
          error:
            out.status === 'refused'
              ? homeFlowRefusalText(out, context)
              : homeFlowsWords(context.locale).dry.failed,
        });
      put({ state: 'ready', dryRun: out.dryRun });
    } catch (e) {
      if (id === turn.current) put({ state: 'failed', error: thrownText(e, context) });
    }
  }
  return {
    state: s,
    tryNow,
    clear() {
      turn.current++;
      put({ state: 'idle' });
    },
  };
}

/* A flow --------------------------------------------------------------------------------------------------------- */

export type HomeFlowEditorPhase =
  | 'closed'
  | 'loading'
  | 'edit'
  | 'checking'
  | 'review'
  | 'saving'
  | 'saved'
  | 'undoing'
  | 'undone'
  | 'unavailable';

interface FlowEditorState {
  phase: HomeFlowEditorPhase;
  /** The flow changed, and the revision the person opened; null for a new one. */
  base: FlowDetail | null;
  form: HomeFlowForm;
  /** Shown once the person asked Home to check. */
  tried: boolean;
  /** The Home box's own problems with the last draft, until the form changes. */
  boxProblems: HomeFlowProblem[];
  draft: HomeFlowDraftAnswer | null;
  checked: { name: string; body: FlowBody } | null;
  /** The save's request id, kept when no answer came, so trying again can't save twice. */
  request: string | null;
  receipt: HomeFlowSaved | null;
  error: string | null;
  /** Someone else changed it since it was opened: open it again. */
  reopen: boolean;
  /** The review changed under the person: read it again before saving. */
  reviewChanged: number;
}

const closedFlow = (): FlowEditorState => ({
  phase: 'closed',
  base: null,
  form: homeFlowNewForm(),
  tried: false,
  boxProblems: [],
  draft: null,
  checked: null,
  request: null,
  receipt: null,
  error: null,
  reopen: false,
  reviewChanged: 0,
});

/**
 * Making or changing a flow: the form, checked here and then by the Home box's draft with every script it calls; then
 * the review, read whole, named by the save, which is always switched off; then undo while the Home box holds it. A
 * flow that is on can't be changed until it is switched off (`rule_on`); a flow someone changed since is opened again.
 */
export function useHomeFlowEditor(app: HomeAppApi | null, context: HomeFlowsContext) {
  const qc = useQueryClient();
  const turns = useTurns(app);
  const [s, put, live] = useLive<FlowEditorState>(closedFlow());
  const w = homeFlowsWords(context.locale);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session or Home box starts again.
  useEffect(() => () => turns.end(), [app]);

  const ids = useMemo(() => [...callsOf(s.form.do), ...bodyCalls(s.base?.body)], [s.form.do, s.base?.body]);
  const scripts = useHomeFlowScriptsRead(app, ids);
  const ctx: HomeFlowsContext = { ...context, scripts: scripts.lookup };
  const tryOut = useHomeFlowTry(app, ctx);

  const local = homeFlowInput(s.form, ctx);
  const problems: HomeFlowProblem[] = local.ok ? s.boxProblems : local.problems;

  function unavailable(error: string) {
    put({ ...live.current, phase: 'unavailable', error });
  }

  function openNew() {
    if (!turns.begin()) return put({ ...closedFlow(), phase: 'unavailable', error: w.common.disconnected });
    tryOut.clear();
    put({ ...closedFlow(), phase: 'edit' });
  }

  async function openEdit(rule: string) {
    if (!app || !turns.begin())
      return put({ ...closedFlow(), phase: 'unavailable', error: w.common.disconnected });
    tryOut.clear();
    const id = turns.step();
    put({ ...closedFlow(), phase: 'loading' });
    try {
      const out = await ask(app, { action: 'flow', rule });
      const ok = turns.current(id);
      if (ok === null) return unavailable(w.common.disconnected);
      if (!ok) return;
      if (out.status !== 'flow')
        return unavailable(out.status === 'refused' ? homeFlowRefusalText(out, ctx) : w.common.failed);
      put({
        ...closedFlow(),
        phase: 'edit',
        base: out.flow,
        form: homeFlowFormOf(out.flow.name, out.flow.body),
      });
    } catch (e) {
      if (turns.current(id) !== false) unavailable(thrownText(e, ctx));
    }
  }

  function change(form: HomeFlowForm) {
    const cur = live.current;
    if (cur.phase !== 'edit') return;
    put({ ...cur, form, boxProblems: [], error: null });
  }

  async function check() {
    const cur = live.current;
    if (!app || cur.phase !== 'edit') return;
    const input = homeFlowInput(cur.form, ctx);
    if (!input.ok) return put({ ...cur, tried: true, error: null });
    const id = turns.step();
    put({ ...cur, phase: 'checking', tried: true, error: null, boxProblems: [] });
    try {
      const out = await ask(app, {
        action: 'draft',
        ...(cur.base ? { rule: cur.base.rule, revision: cur.base.revision } : {}),
        name: input.name,
        body: input.body,
      });
      const ok = turns.current(id);
      if (ok === null) return unavailable(w.common.disconnected);
      if (!ok) return;
      if (out.status === 'refused')
        return put({
          ...live.current,
          phase: 'edit',
          error: homeFlowRefusalText(out, ctx),
          reopen: out.why === 'stale' || out.why === 'not_found',
          boxProblems: homeFlowBoxProblems(out.problems),
        });
      if (out.status !== 'draft') return put({ ...live.current, phase: 'edit', error: w.common.failed });
      if (!out.draft)
        return put({
          ...live.current,
          phase: 'edit',
          boxProblems: homeFlowBoxProblems(out.problems),
          draft: null,
        });
      tryOut.clear();
      put({
        ...live.current,
        phase: 'review',
        draft: out,
        checked: { name: input.name, body: input.body },
        request: null,
      });
    } catch (e) {
      if (turns.current(id) !== false) put({ ...live.current, phase: 'edit', error: thrownText(e, ctx) });
    }
  }

  function back() {
    const cur = live.current;
    if (cur.phase !== 'review') return;
    turns.step();
    tryOut.clear();
    put({ ...cur, phase: 'edit', draft: null, checked: null, request: null, error: null });
  }

  /** Saves the draft switched off, naming the review the person read whole; nothing without one. */
  async function save(reviewed: string | null) {
    const cur = live.current;
    if (!app || cur.phase !== 'review' || !cur.draft?.draft || !reviewed) return;
    const id = turns.step();
    const request = cur.request ?? newControlRequest();
    put({ ...cur, phase: 'saving', request, error: null });
    try {
      const out = await ask(app, { action: 'save', draft: cur.draft.draft, reviewed, request });
      const ok = turns.current(id);
      if (ok === null) return unavailable(w.common.uncertain);
      if (!ok) return;
      if (out.status === 'saved' && out.saved.kind === 'flow')
        return put({ ...live.current, phase: 'saved', receipt: out, request: null });
      if (out.status !== 'refused')
        return put({ ...live.current, phase: 'review', error: w.common.uncertain });
      refusedSave(out);
    } catch (e) {
      // No answer: it may have saved. The same request id answers as the first time when tried again.
      if (turns.current(id) !== false) {
        const code = homeAppError(e)?.code;
        if (code === 'unreachable') return unavailable(w.common.uncertain);
        put({ ...live.current, phase: 'review', error: thrownText(e, ctx, true) });
      }
    } finally {
      invalidate(qc);
    }
  }

  function refusedSave(out: HomeFlowRefused) {
    const cur = live.current;
    const error = homeFlowRefusalText(out, ctx);
    switch (out.why) {
      case 'review_changed':
        // Read the review again; the save waits for it.
        return put({ ...cur, phase: 'review', error, request: null, reviewChanged: cur.reviewChanged + 1 });
      case 'problems':
      case 'not_found':
        return put({
          ...cur,
          phase: 'edit',
          error,
          draft: null,
          checked: null,
          request: null,
          boxProblems: homeFlowBoxProblems(out.problems),
        });
      case 'stale':
      case 'not_flow':
        return put({ ...cur, phase: 'edit', error, draft: null, checked: null, request: null, reopen: true });
      default:
        return put({ ...cur, phase: 'review', error, request: null });
    }
  }

  async function undo() {
    const cur = live.current;
    const receipt = cur.receipt;
    if (!app || cur.phase !== 'saved' || !receipt || receipt.saved.kind !== 'flow') return;
    const id = turns.step();
    put({ ...cur, phase: 'undoing', error: null });
    try {
      const out = await ask(app, { action: 'undo', undo: receipt.undo, revision: receipt.saved.revision });
      if (!turns.current(id)) return;
      if (out.status !== 'undone')
        return put({
          ...live.current,
          phase: 'saved',
          error: out.status === 'refused' ? homeFlowRefusalText(out, ctx) : w.common.failed,
        });
      put({ ...live.current, phase: 'undone', receipt: null });
    } catch (e) {
      if (turns.current(id)) put({ ...live.current, phase: 'saved', error: thrownText(e, ctx, true) });
    } finally {
      invalidate(qc);
    }
  }

  function close() {
    turns.end();
    tryOut.clear();
    put(closedFlow());
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the names come with the scripts read and the words.
  const compare: HomeFlowCompare | null = useMemo(() => {
    if (!s.checked) return null;
    const after = homeFlowLines({ name: s.checked.name, ...s.checked.body }, ctx);
    const before = s.base ? homeFlowLines({ name: s.base.name, ...s.base.body }, ctx) : null;
    return homeFlowCompare(before, after);
  }, [s.checked, s.base, scripts.lookup, context.locale, context.choices]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the names come with the scripts read and the words.
  const outputs: HomeFlowOutputsView | null = useMemo(() => {
    if (!s.draft?.draft) return null;
    const before = s.base ? homeFlowOutputsOf(s.base.body, ctx) : null;
    return homeFlowOutputsView({ writes: s.draft.writes, scenes: s.draft.scenes }, before, ctx);
  }, [s.draft, s.base, scripts.lookup, context.locale, context.choices]);

  const dryRun: HomeFlowDryRunView | null =
    tryOut.state.state === 'ready'
      ? homeFlowDryRunView(tryOut.state.dryRun, s.checked?.body ?? s.base?.body ?? null, ctx)
      : null;

  return {
    words: w,
    phase: s.phase,
    base: s.base,
    form: s.form,
    editing: s.phase === 'edit',
    busy: s.phase === 'loading' || s.phase === 'checking' || s.phase === 'saving' || s.phase === 'undoing',
    /** Problems show once the person asked Home to check, and the Home box's own always. */
    problems: s.tried || s.boxProblems.length ? problems : [],
    canCheck: s.phase === 'edit' && !scripts.loading,
    scriptsLoading: scripts.loading,
    scripts: scripts.lookup,
    context: ctx,
    draft: s.draft?.draft ?? null,
    expires: s.draft?.expires ?? null,
    draftScripts: s.draft?.scripts ?? [],
    compare,
    outputs,
    error: s.error,
    reopen: s.reopen && s.base ? () => void openEdit((s.base as FlowDetail).rule) : null,
    reviewChanged: s.reviewChanged,
    receipt: s.receipt,
    undoUntil: s.receipt?.undoUntil ?? null,
    savedRule: s.receipt?.saved.kind === 'flow' ? s.receipt.saved.rule : null,
    again: s.receipt?.again ?? false,
    tryState: tryOut.state,
    dryRun,
    tryNow() {
      const cur = live.current;
      if (cur.phase === 'review' && cur.draft?.draft)
        void tryOut.tryNow({ of: 'draft', draft: cur.draft.draft });
    },
    openNew,
    openEdit,
    change,
    check,
    back,
    save,
    undo,
    close,
  };
}
export type HomeFlowEditor = ReturnType<typeof useHomeFlowEditor>;

/* A script ------------------------------------------------------------------------------------------------------- */

export type HomeScriptEditorPhase =
  | 'closed'
  | 'loading'
  | 'edit'
  | 'saving'
  | 'saved'
  | 'undoing'
  | 'undone'
  | 'unavailable';

interface ScriptEditorState {
  phase: HomeScriptEditorPhase;
  base: HomeFlowScriptPage | null;
  form: HomeScriptForm;
  tried: boolean;
  request: string | null;
  saved: HomeScriptFields | null;
  receipt: HomeFlowSaved | null;
  error: string | null;
  reopen: boolean;
}

const closedScript = (): ScriptEditorState => ({
  phase: 'closed',
  base: null,
  form: homeScriptNewForm(),
  tried: false,
  request: null,
  saved: null,
  receipt: null,
  error: null,
  reopen: false,
});

/**
 * Making or changing a reusable script. A script sends nothing by itself, so it is saved without a review: the flows
 * that call it are reviewed when they take its new version. While saved flows use it, how it takes runs stays.
 */
export function useHomeScriptEditor(app: HomeAppApi | null, context: HomeFlowsContext) {
  const qc = useQueryClient();
  const turns = useTurns(app);
  const [s, put, live] = useLive<ScriptEditorState>(closedScript());
  const w = homeFlowsWords(context.locale);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session or Home box starts again.
  useEffect(() => () => turns.end(), [app]);

  const local = homeScriptInput(s.form, context);
  const callers = s.base ? s.base.usedBy.length + s.base.usedByMore : 0;
  const ruleName = (id: string) =>
    s.base?.usedBy.find((u) => u.rule === id)?.name ?? context.rule?.(id) ?? null;
  const ctx: HomeFlowsContext = { ...context, rule: ruleName };

  function unavailable(error: string) {
    put({ ...live.current, phase: 'unavailable', error });
  }

  function openNew() {
    if (!turns.begin()) return put({ ...closedScript(), phase: 'unavailable', error: w.common.disconnected });
    put({ ...closedScript(), phase: 'edit' });
  }

  async function openEdit(script: string) {
    if (!app || !turns.begin())
      return put({ ...closedScript(), phase: 'unavailable', error: w.common.disconnected });
    const id = turns.step();
    put({ ...closedScript(), phase: 'loading' });
    try {
      const out = await ask(app, { action: 'script', script });
      const ok = turns.current(id);
      if (ok === null) return unavailable(w.common.disconnected);
      if (!ok) return;
      if (out.status !== 'script')
        return unavailable(out.status === 'refused' ? homeFlowRefusalText(out, ctx) : w.common.failed);
      put({ ...closedScript(), phase: 'edit', base: out, form: homeScriptFormOf(out.script) });
    } catch (e) {
      if (turns.current(id) !== false) unavailable(thrownText(e, ctx));
    }
  }

  function change(form: HomeScriptForm) {
    const cur = live.current;
    if (cur.phase !== 'edit') return;
    put({ ...cur, form, error: null, request: null });
  }

  async function save() {
    const cur = live.current;
    if (!app || cur.phase !== 'edit') return;
    const input = homeScriptInput(cur.form, ctx);
    if (!input.ok) return put({ ...cur, tried: true });
    const id = turns.step();
    const request = cur.request ?? newControlRequest();
    put({ ...cur, phase: 'saving', tried: true, request, error: null });
    try {
      const base = cur.base?.script;
      const out = await ask(app, {
        action: 'script.save',
        ...(base ? { script: base.script, revision: base.revision } : {}),
        ...input.fields,
        request,
      } as RulesFlowsInput);
      const ok = turns.current(id);
      if (ok === null) return unavailable(w.common.uncertain);
      if (!ok) return;
      if (out.status === 'saved' && out.saved.kind === 'script')
        return put({ ...live.current, phase: 'saved', receipt: out, saved: input.fields, request: null });
      put({
        ...live.current,
        phase: 'edit',
        request: null,
        error: out.status === 'refused' ? homeFlowRefusalText(out, ctx) : w.common.failed,
        reopen: out.status === 'refused' && (out.why === 'stale' || out.why === 'not_found'),
      });
    } catch (e) {
      if (turns.current(id) !== false)
        put({ ...live.current, phase: 'edit', error: thrownText(e, ctx, true) });
    } finally {
      invalidate(qc);
    }
  }

  async function undo() {
    const cur = live.current;
    const receipt = cur.receipt;
    if (!app || cur.phase !== 'saved' || !receipt || receipt.saved.kind !== 'script') return;
    const id = turns.step();
    put({ ...cur, phase: 'undoing', error: null });
    try {
      const out = await ask(app, { action: 'undo', undo: receipt.undo, revision: receipt.saved.revision });
      if (!turns.current(id)) return;
      if (out.status !== 'undone')
        return put({
          ...live.current,
          phase: 'saved',
          error: out.status === 'refused' ? homeFlowRefusalText(out, ctx) : w.common.failed,
        });
      put({ ...live.current, phase: 'undone', receipt: null });
    } catch (e) {
      if (turns.current(id)) put({ ...live.current, phase: 'saved', error: thrownText(e, ctx, true) });
    } finally {
      invalidate(qc);
    }
  }

  function close() {
    turns.end();
    put(closedScript());
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the form is what changes, with the words.
  const compare = useMemo(() => {
    if (!s.base || !local.ok) return null;
    const b = s.base.script;
    return homeFlowCompare(homeFlowLines(b, ctx), homeFlowLines({ ...local.fields }, ctx));
  }, [s.base, s.form, context.locale, context.choices]);

  return {
    words: w,
    phase: s.phase,
    base: s.base,
    form: s.form,
    editing: s.phase === 'edit',
    busy: s.phase === 'loading' || s.phase === 'saving' || s.phase === 'undoing',
    problems: s.tried && !local.ok ? local.problems : [],
    /** While saved flows use it, how it takes runs stays as it is. */
    runsLocked: callers > 0,
    usedBy: s.base?.usedBy ?? [],
    usedByMore: s.base?.usedByMore ?? 0,
    compare: s.base ? compare : null,
    error: s.error,
    reopen: s.reopen && s.base ? () => void openEdit((s.base as HomeFlowScriptPage).script.script) : null,
    receipt: s.receipt,
    undoUntil: s.receipt?.undoUntil ?? null,
    openNew,
    openEdit,
    change,
    save,
    undo,
    close,
  };
}
export type HomeScriptEditor = ReturnType<typeof useHomeScriptEditor>;

/** Removing a script no saved flow uses, and undoing that while the Home box still allows it. */
export function useHomeScriptRemove(app: HomeAppApi | null, context: HomeFlowsContext) {
  const qc = useQueryClient();
  const turns = useTurns(app);
  const [s, put, live] = useLive<{
    phase: 'idle' | 'busy' | 'removed' | 'undone';
    name: string;
    error: string | null;
    /** The script removed and the revision it had, which its undo names. */
    removed: { script: string; revision: number } | null;
    receipt: HomeFlowSaved | null;
  }>({ phase: 'idle', name: '', error: null, removed: null, receipt: null });
  const w = homeFlowsWords(context.locale);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session or Home box starts again.
  useEffect(() => () => turns.end(), [app]);

  async function remove(row: Pick<ScriptRow, 'script' | 'name' | 'revision'>) {
    if (!app || live.current.phase === 'busy') return;
    if (!turns.begin())
      return put({
        phase: 'idle',
        name: row.name,
        error: w.common.disconnected,
        removed: null,
        receipt: null,
      });
    const id = turns.step();
    const request = newControlRequest();
    put({ phase: 'busy', name: row.name, error: null, removed: null, receipt: null });
    try {
      const out = await ask(app, {
        action: 'script.remove',
        script: row.script,
        revision: row.revision,
        request,
      });
      if (!turns.current(id)) return;
      if (out.status !== 'saved' || out.saved.kind !== 'script_removed')
        return put({
          phase: 'idle',
          name: row.name,
          error: out.status === 'refused' ? homeFlowRefusalText(out, context) : w.common.failed,
          removed: null,
          receipt: null,
        });
      put({
        phase: 'removed',
        name: row.name,
        error: null,
        removed: { script: row.script, revision: row.revision },
        receipt: out,
      });
    } catch (e) {
      if (turns.current(id))
        put({
          phase: 'idle',
          name: row.name,
          error: thrownText(e, context, true),
          removed: null,
          receipt: null,
        });
    } finally {
      invalidate(qc);
    }
  }

  async function undo() {
    const cur = live.current;
    if (!app || cur.phase !== 'removed' || !cur.receipt || !cur.removed) return;
    const id = turns.step();
    put({ ...cur, phase: 'busy', error: null });
    try {
      // The removal answered no revision: the undo names the one the script had when it was removed.
      const out = await ask(app, { action: 'undo', undo: cur.receipt.undo, revision: cur.removed.revision });
      if (!turns.current(id)) return;
      if (out.status !== 'undone')
        return put({
          ...cur,
          phase: 'removed',
          error: out.status === 'refused' ? homeFlowRefusalText(out, context) : w.common.failed,
        });
      put({ ...cur, phase: 'undone', error: null, receipt: null });
    } catch (e) {
      if (turns.current(id)) put({ ...cur, phase: 'removed', error: thrownText(e, context) });
    } finally {
      invalidate(qc);
    }
  }

  return {
    phase: s.phase,
    error: s.error,
    line:
      s.phase === 'removed'
        ? fillWords(w.scripts.removed, { name: s.name })
        : s.phase === 'undone'
          ? w.script.undone
          : null,
    undoUntil: s.receipt?.undoUntil ?? null,
    remove,
    undo,
    clear() {
      turns.end();
      put({ phase: 'idle', name: '', error: null, removed: null, receipt: null });
    },
  };
}
