/**
 * Climate, water and charging in React (Home API 2.33, `docs/contracts/home-workflows.md`): each family's summary and
 * parts read a page at a time and again now and then while they show, the owner's draft with its dry run, save, start
 * and undo, the controls, the owner's grants and payment requests. Works in React DOM and React Native;
 * `workflows.ts` turns it into words.
 *
 * Every answer is checked against the contract before anything shows: an answer that doesn't fit counts as unreadable,
 * never as empty. Reads try once more only when the session failed. Writes go one at a time and are never sent again by
 * themselves: when no answer comes, the person sees that it is unknown whether Home did it, and may ask again with the
 * same request id (Home answers a repeat as the first time) or check.
 */
import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type HeldWorkflowPreview,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type PaymentRequestRow,
  WORKFLOW_KINDS,
  type WorkflowControlRefusal,
  type WorkflowGrantRow,
  type WorkflowIssue,
  type WorkflowKind,
  type WorkflowPaymentRefusal,
  type WorkflowPreview,
  type WorkflowSetupRefusal,
  type WorkflowsControlInput,
  WorkflowsControlOutput,
  type WorkflowsGrantsInput,
  WorkflowsGrantsOutput,
  type WorkflowsInput,
  WorkflowsOutput,
  WorkflowsPaymentsOutput,
  WorkflowsSetupInput,
  WorkflowsSetupOutput,
  type WorkflowsSummary,
  workflowSaveInput,
  workflowsAnswerFits,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';
import { type HomeWorkflowsAccess, homeWorkflowsAccess, type WorkflowGrantRefusal } from './workflows';
import { homeWorkflowRequest } from './workflowsControls';
import {
  type HomeWorkflowSection,
  type HomeWorkflowSetupItem,
  type HomeWorkflowSetupRemove,
  homeWorkflowSections,
} from './workflowsSetup';

/** How often a family's status is read again while it shows and the session is open: steps run every minute or so. */
export const HOME_WORKFLOWS_READ_EVERY_MS = 30_000;
/** At most this many pages of one list: 256 rows at 64 a page; more means Home changed under the list. */
const PAGES_MAX = 4;
/** At most this many pages of one setup section (32 items a page). */
const SECTION_PAGES_MAX = 8;

/** Home answered with something that doesn't fit the contract: it is never shown, and never taken as empty. */
export class HomeWorkflowsUnreadable extends Error {
  readonly call: string;
  constructor(call: string) {
    super(`Home box ${call}: an answer the app can't read`);
    this.name = 'HomeWorkflowsUnreadable';
    this.call = call;
  }
}

/** Home refused a read the owner asked for (grants, payment requests): nothing is listed. */
export class HomeWorkflowsReadRefused extends Error {
  readonly why: WorkflowGrantRefusal | WorkflowPaymentRefusal;
  constructor(why: WorkflowGrantRefusal | WorkflowPaymentRefusal) {
    super(`Home box workflows: ${why}`);
    this.name = 'HomeWorkflowsReadRefused';
    this.why = why;
  }
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals and unreadable answers are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return (
    !(error instanceof HomeBoxV2Error) &&
    !(error instanceof HomeWorkflowsUnreadable) &&
    !(error instanceof HomeWorkflowsReadRefused) &&
    failureCount < 1
  );
}

/** Errors that leave it unknown whether Home did what was asked: no answer, or one the app can't read. */
export function homeWorkflowAnswerLost(error: unknown): boolean {
  if (error instanceof HomeWorkflowsUnreadable) return true;
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/** The query key of one part of one family. */
export function homeWorkflowsKey(kind: WorkflowKind, part: string) {
  return homeAppQueryKey('workflows', { kind, part });
}
/** Every read of every family (a prefix key). */
export const HOME_WORKFLOWS_KEY = homeAppQueryKey('workflows').slice(0, 3);
export const HOME_WORKFLOW_GRANTS_KEY = homeAppQueryKey('workflows.grants', { action: 'list' });
export const HOME_WORKFLOW_PAYMENTS_KEY = homeAppQueryKey('workflows.payments').slice(0, 3);

/** One page of a family's status, checked: the contract's shape, and the family and part that were asked. */
export async function homeWorkflowsRead(api: HomeAppApi, input: WorkflowsInput): Promise<WorkflowsOutput> {
  const out = await api.call('workflows', input);
  const read = WorkflowsOutput.safeParse(out);
  if (!read.success || !workflowsAnswerFits(input, read.data)) throw new HomeWorkflowsUnreadable('workflows');
  return read.data;
}

export interface HomeWorkflowsOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

function useNow(updatedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  // A new answer is told against the clock as it is now.
  useEffect(() => {
    if (updatedAt > 0) setNow(Date.now());
  }, [updatedAt]);
  return [now, setNow] as const;
}

/* Status ------------------------------------------------------------------------------------------------------- */

/**
 * One family's summary, read again every `HOME_WORKFLOWS_READ_EVERY_MS` while it shows and the session is open. While
 * the session is away the last read stays and nothing is asked.
 */
export function useHomeWorkflowsSummary(api: HomeAppApi | null, kind: WorkflowKind, o: HomeWorkflowsOptions) {
  const access = homeWorkflowsAccess(o.version, kind, o);
  const read = api !== null && access.view === 'shown' && o.connected && o.enabled !== false;
  const query = useQuery({
    queryKey: homeWorkflowsKey(kind, 'summary'),
    queryFn: async (): Promise<WorkflowsSummary> => {
      if (!api) throw unreachable();
      return (await homeWorkflowsRead(api, { kind, part: 'summary' })) as WorkflowsSummary;
    },
    enabled: read,
    retry: retryReadOnce,
    refetchInterval: read ? HOME_WORKFLOWS_READ_EVERY_MS : false,
  });
  const [now, setNow] = useNow(query.dataUpdatedAt);
  const summary = query.data ?? null;
  return {
    access,
    summary,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: summary === null ? query.error : null,
    /** The last answer doesn't fit the contract: nothing of it shows. */
    unreadable: query.error instanceof HomeWorkflowsUnreadable,
    reading: query.isFetching,
    readAgain: () => {
      setNow(Date.now());
      void query.refetch();
    },
    now,
  };
}

/** Every family's summary at once, for the Home page's card. */
export function useHomeWorkflowsOverview(api: HomeAppApi | null, o: HomeWorkflowsOptions) {
  const accesses = WORKFLOW_KINDS.map((kind) => homeWorkflowsAccess(o.version, kind, o));
  const read = api !== null && accesses[0]?.view === 'shown' && o.connected && o.enabled !== false;
  const queries = useQueries({
    queries: WORKFLOW_KINDS.map((kind) => ({
      queryKey: homeWorkflowsKey(kind, 'summary'),
      queryFn: async (): Promise<WorkflowsSummary> => {
        if (!api) throw unreachable();
        return (await homeWorkflowsRead(api, { kind, part: 'summary' })) as WorkflowsSummary;
      },
      enabled: read,
      retry: retryReadOnce,
      refetchInterval: read ? HOME_WORKFLOWS_READ_EVERY_MS : false,
    })),
  });
  const updated = Math.max(0, ...queries.map((q) => q.dataUpdatedAt));
  const [now] = useNow(updated);
  return {
    shown: accesses[0]?.view === 'shown',
    families: WORKFLOW_KINDS.map((kind, i) => {
      const q = queries[i];
      return {
        kind,
        access: accesses[i] as HomeWorkflowsAccess,
        summary: q?.data ?? null,
        loading: read && !!q?.isPending && q.fetchStatus !== 'idle',
        error: q?.data ? null : (q?.error ?? null),
      };
    }),
    now,
  };
}

/** Every page of one part of a family, in Home's order, read again while it shows. */
export function useHomeWorkflowsPart(
  api: HomeAppApi | null,
  kind: WorkflowKind,
  part: Exclude<WorkflowsInput['part'], 'summary'>,
  o: HomeWorkflowsOptions,
) {
  const access = homeWorkflowsAccess(o.version, kind, o);
  const read = api !== null && access.view === 'shown' && o.connected && o.enabled !== false;
  const query = useInfiniteQuery({
    queryKey: homeWorkflowsKey(kind, part),
    queryFn: async ({ pageParam }): Promise<WorkflowsOutput> => {
      if (!api) throw unreachable();
      const input = { kind, part, ...(pageParam ? { after: pageParam } : {}) } as WorkflowsInput;
      return homeWorkflowsRead(api, input);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX && 'next' in last ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
    refetchInterval: read ? HOME_WORKFLOWS_READ_EVERY_MS : false,
  });
  const [now, setNow] = useNow(query.dataUpdatedAt);
  const pages = query.data?.pages ?? null;
  return {
    pages,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: pages === null ? query.error : null,
    unreadable: query.error instanceof HomeWorkflowsUnreadable,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => {
      setNow(Date.now());
      void query.refetch();
    },
    now,
  };
}

/* Controls ----------------------------------------------------------------------------------------------------- */

export type HomeWorkflowControlState =
  | { status: 'idle' }
  | { status: 'sending'; key: string }
  /** Done on simulated equipment (`again`: Home had done it already for this request). */
  | {
      status: 'done';
      key: string;
      action: WorkflowsControlInput['action'];
      again: boolean;
      until: string | null;
    }
  | { status: 'refused'; key: string; why: WorkflowControlRefusal }
  /** No answer came: unknown whether Home did it. `input` is kept so the person may ask again with the same id. */
  | { status: 'lost'; key: string; input: WorkflowsControlInput }
  | { status: 'failed'; key: string; error: unknown };

/**
 * The person's controls, one at a time. Every outcome reads the family again. A lost answer keeps the request: Ask
 * again sends the very same one (Home answers it as the first time), nothing else does. A grant Home says the person
 * hasn't is remembered until the family's revision (`revision`, its setup, controls and grants) changes, so the button
 * says so instead of asking again, and opens again once the owner gives a new grant. Another Home box or session
 * forgets everything.
 */
export function useHomeWorkflowControl(
  api: HomeAppApi | null,
  o: { box: string; session: string | null; revision?: number | null },
) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeWorkflowControlState>({ status: 'idle' });
  const [noGrant, setNoGrant] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(false);
  const scope = `${o.box}|${o.session ?? ''}`;
  const scopeRef = useRef(scope);
  useEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    setState({ status: 'idle' });
    setNoGrant(new Set());
  }, [scope]);
  const revision = o.revision ?? null;
  const revisionRef = useRef(revision);
  useEffect(() => {
    if (revisionRef.current === revision) return;
    revisionRef.current = revision;
    setNoGrant((s) => (s.size ? new Set() : s));
  }, [revision]);

  const send = useCallback(
    async (key: string, input: WorkflowsControlInput): Promise<HomeWorkflowControlState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = scopeRef.current;
      inFlight.current = true;
      setState({ status: 'sending', key });
      let next: HomeWorkflowControlState;
      try {
        const out = WorkflowsControlOutput.safeParse(await api.call('workflows.control', input));
        if (!out.success) throw new HomeWorkflowsUnreadable('workflows.control');
        const a = out.data;
        if (a.status === 'done' && (a.request !== input.request || a.action !== input.action))
          throw new HomeWorkflowsUnreadable('workflows.control');
        next =
          a.status === 'done'
            ? { status: 'done', key, action: a.action, again: a.again, until: a.until }
            : { status: 'refused', key, why: a.why };
      } catch (error) {
        next = homeWorkflowAnswerLost(error)
          ? { status: 'lost', key, input }
          : { status: 'failed', key, error };
      } finally {
        inFlight.current = false;
      }
      if (scopeRef.current !== from) return { status: 'idle' };
      if (next.status === 'refused' && next.why === 'no_grant') setNoGrant((s) => new Set(s).add(key));
      void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY });
      setState(next);
      return next;
    },
    [api, qc],
  );

  return {
    state,
    sending: state.status === 'sending',
    /** Sends one control, built by `homeWorkflowControlInput` with a new request id. */
    send,
    /** After a lost answer: the very same request again, only when the person asks. */
    askAgain: useCallback(() => {
      const s = state;
      if (s.status === 'lost') return send(s.key, s.input);
      return Promise.resolve(s);
    }, [state, send]),
    /** Reads the family again to see whether it was done, sending nothing. */
    check: useCallback(() => void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY }), [qc]),
    /** Controls Home refused as not given to the person, by key. */
    noGrant,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
  };
}

/* The owner's setup ------------------------------------------------------------------------------------------- */

export interface HomeWorkflowDraft {
  /** The version the next put, remove or preview names. */
  draft: number;
  /** Where it started; unknown when the app found a draft already open. */
  base: { revision: number; digest: string | null } | null;
  /** Items per section, as Home counted (open, put, remove) or as read. */
  counts: Readonly<Record<string, number>>;
  replaced: boolean;
  /** Filled in by Home from what it found (2.57, 2.58), for the owner to check. */
  found?: boolean;
}

export type HomeWorkflowSetupStep =
  | 'opening'
  | 'reading'
  | 'putting'
  | 'removing'
  | 'previewing'
  | 'saving'
  | 'enabling'
  | 'undoing'
  | 'discarding';

export type HomeWorkflowSetupNote =
  | { status: 'idle' }
  | { status: 'busy'; step: HomeWorkflowSetupStep }
  | {
      status: 'refused';
      step: HomeWorkflowSetupStep;
      why: WorkflowSetupRefusal;
      issues: readonly WorkflowIssue[];
    }
  /** No answer came; for save and enable the request is kept so Ask again sends the same one. */
  | { status: 'lost'; step: HomeWorkflowSetupStep; again: (() => Promise<unknown>) | null }
  | { status: 'failed'; step: HomeWorkflowSetupStep; error: unknown }
  | { status: 'done'; step: HomeWorkflowSetupStep; again?: boolean; restored?: 'previous' | 'none' };

/** A save Home has: switched off, with an undo ticket while it lasts. */
export interface HomeWorkflowSaved {
  revision: number;
  digest: string;
  undo: string;
  undoUntil: string;
}

type Items = Readonly<Record<string, readonly HomeWorkflowSetupItem[]>>;
type SetupAsk = (input: WorkflowsSetupInput) => Promise<WorkflowsSetupOutput>;

/**
 * Every page of one section, at most `SECTION_PAGES_MAX`, with the draft version the pages named; read from the start
 * once more when the draft changed between pages. Anything but items comes back as Home said it.
 */
async function readSectionPages(
  ask: SetupAsk,
  kind: WorkflowKind,
  section: HomeWorkflowSection,
  tries = 0,
): Promise<{ draft: number; items: HomeWorkflowSetupItem[] } | WorkflowsSetupOutput> {
  const all: HomeWorkflowSetupItem[] = [];
  let after: string | null = null;
  let version = 0;
  for (let page = 0; page < SECTION_PAGES_MAX; page++) {
    const out = await ask({
      kind,
      action: 'read',
      section,
      ...(after ? { after } : {}),
    } as WorkflowsSetupInput);
    if (out.status !== 'items') return out;
    if (page > 0 && out.draft !== version) {
      if (tries >= 1) throw new HomeWorkflowsUnreadable('workflows.setup');
      return readSectionPages(ask, kind, section, tries + 1);
    }
    version = out.draft;
    all.push(...(out.items as HomeWorkflowSetupItem[]));
    after = out.next;
    if (!after) break;
  }
  return { draft: version, items: all };
}

/**
 * One family's draft for the owner: open it (from the saved setup or empty) or find the one open on Home, read its
 * sections, put and remove one typed item at a time, check it (the dry run), save what was checked (switched off),
 * start the rehearsal by the digest the owner checked, undo the save, or throw the draft away. Nothing is sent again by
 * itself; a lost save or start keeps its request id for Ask again.
 */
export function useHomeWorkflowSetup(
  api: HomeAppApi | null,
  o: {
    box: string;
    kind: WorkflowKind;
    enabled: boolean;
    /** The minor agreed with the Home box: a section it doesn't know is never asked for. */
    minor?: number;
    now?: () => number;
  },
) {
  const qc = useQueryClient();
  const clock = o.now ?? Date.now;
  const minor = o.minor;
  const sectionsOf = useCallback(
    (kind: WorkflowKind) => homeWorkflowSections(kind, minor === undefined ? {} : { minor }),
    [minor],
  );
  const [draft, setDraft] = useState<HomeWorkflowDraft | null>(null);
  const [items, setItems] = useState<Items>({});
  const [preview, setPreview] = useState<(WorkflowPreview & { box: string }) | null>(null);
  const [saved, setSaved] = useState<HomeWorkflowSaved | null>(null);
  /** The digest the owner checked last and may start the rehearsal with. */
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [note, setNote] = useState<HomeWorkflowSetupNote>({ status: 'idle' });
  const [none, setNone] = useState(false);
  const inFlight = useRef(false);
  const saveRequest = useRef<{ confirm: string; request: string } | null>(null);
  const enableRequest = useRef<{ digest: string; request: string } | null>(null);
  const scope = `${o.box}|${o.kind}`;
  const scopeRef = useRef(scope);
  useEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    setDraft(null);
    setItems({});
    setPreview(null);
    setSaved(null);
    setReviewed(null);
    setNone(false);
    setNote({ status: 'idle' });
    saveRequest.current = null;
    enableRequest.current = null;
  }, [scope]);

  const ask = useCallback(
    async (input: WorkflowsSetupInput): Promise<WorkflowsSetupOutput> => {
      if (!api) throw unreachable();
      if (!WorkflowsSetupInput.safeParse(input).success) throw new HomeWorkflowsUnreadable('workflows.setup');
      const out = WorkflowsSetupOutput.safeParse(await api.call('workflows.setup', input));
      if (!out.success || ('kind' in out.data && out.data.kind !== input.kind))
        throw new HomeWorkflowsUnreadable('workflows.setup');
      return out.data;
    },
    [api],
  );

  /** Runs one step: one at a time, its outcome dropped when the owner went to another box or family meanwhile. */
  const run = useCallback(
    async (
      step: HomeWorkflowSetupStep,
      body: () => Promise<HomeWorkflowSetupNote>,
      lost: (() => Promise<unknown>) | null = null,
    ): Promise<HomeWorkflowSetupNote> => {
      if (!api || !o.enabled || inFlight.current) return { status: 'idle' };
      const from = scopeRef.current;
      inFlight.current = true;
      setNote({ status: 'busy', step });
      let next: HomeWorkflowSetupNote;
      try {
        next = await body();
      } catch (error) {
        next = homeWorkflowAnswerLost(error)
          ? { status: 'lost', step, again: lost }
          : { status: 'failed', step, error };
      } finally {
        inFlight.current = false;
      }
      if (scopeRef.current !== from) return { status: 'idle' };
      setNote(next);
      return next;
    },
    [api, o.enabled],
  );

  const refused = useCallback(
    (
      step: HomeWorkflowSetupStep,
      out: Extract<WorkflowsSetupOutput, { status: 'refused' }>,
    ): HomeWorkflowSetupNote => {
      if (out.why === 'no_draft') {
        setDraft(null);
        setItems({});
      }
      // A dry run that no longer holds is checked again by the owner, never by itself.
      if (
        out.why === 'no_draft' ||
        out.why === 'stale' ||
        out.why === 'expired' ||
        out.why === 'unknown_confirm'
      )
        setPreview(null);
      return { status: 'refused', step, why: out.why, issues: out.issues };
    },
    [],
  );

  const readSection = useCallback(
    (section: HomeWorkflowSection) => readSectionPages(ask, o.kind, section),
    [ask, o.kind],
  );

  const readSections = useCallback(
    async (
      sections: readonly HomeWorkflowSection[],
    ): Promise<HomeWorkflowSetupNote | { draft: number; items: Items }> => {
      const next: Record<string, readonly HomeWorkflowSetupItem[]> = {};
      let version = -1;
      for (const section of sections) {
        const got = await readSection(section);
        if ('status' in got) {
          if (got.status === 'refused') return refused('reading', got);
          throw new HomeWorkflowsUnreadable('workflows.setup');
        }
        next[section] = got.items;
        version = Math.max(version, got.draft);
      }
      return { draft: version, items: next };
    },
    [readSection, refused],
  );

  /** Finds a draft already open on Home: reads every section; says `none` when there is none. */
  const find = useCallback(
    () =>
      run('reading', async () => {
        const got = await readSections(sectionsOf(o.kind));
        if ('status' in got) {
          if (got.status === 'refused' && got.why === 'no_draft') {
            setNone(true);
            return { status: 'idle' };
          }
          return got;
        }
        setNone(false);
        setDraft({
          draft: got.draft,
          base: null,
          counts: Object.fromEntries(Object.entries(got.items).map(([k, v]) => [k, v.length])),
          replaced: false,
        });
        setItems(got.items);
        setPreview(null);
        return { status: 'idle' };
      }),
    [run, readSections, sectionsOf, o.kind],
  );

  const open = useCallback(
    (from: 'saved' | 'empty' | 'found') =>
      run('opening', async () => {
        const out = await ask({ kind: o.kind, action: 'open', from });
        if (out.status === 'refused') return refused('opening', out);
        if (out.status !== 'draft') throw new HomeWorkflowsUnreadable('workflows.setup');
        const counts = Object.fromEntries(out.counts.map((c) => [c.section, c.items]));
        setNone(false);
        setPreview(null);
        setReviewed(null);
        setDraft({
          draft: out.draft,
          base: out.base,
          counts,
          replaced: out.replaced,
          found: from === 'found',
        });
        const filled = sectionsOf(o.kind).filter((s) => (counts[s] ?? 0) > 0);
        const got = await readSections(filled);
        if ('status' in got) return got;
        const all: Record<string, readonly HomeWorkflowSetupItem[]> = {};
        for (const s of sectionsOf(o.kind)) all[s] = got.items[s] ?? [];
        setItems(all);
        if (got.draft > out.draft) setDraft((d) => (d ? { ...d, draft: got.draft } : d));
        return { status: 'done', step: 'opening' };
      }),
    [run, ask, readSections, sectionsOf, refused, o.kind],
  );

  /** After a put or remove: the draft's new version and counts, and the section read again as Home holds it. */
  const changed = useCallback(
    async (
      step: HomeWorkflowSetupStep,
      out: WorkflowsSetupOutput,
      section: HomeWorkflowSection,
    ): Promise<HomeWorkflowSetupNote> => {
      if (out.status === 'refused') return refused(step, out);
      if (out.status !== 'draft') throw new HomeWorkflowsUnreadable('workflows.setup');
      setPreview(null);
      setReviewed(null);
      setDraft((d) => ({
        draft: out.draft,
        base: d?.base ?? out.base,
        found: d?.found ?? false,
        counts: Object.fromEntries(out.counts.map((c) => [c.section, c.items])),
        replaced: false,
      }));
      const got = await readSection(section);
      if ('status' in got) {
        if (got.status === 'refused') return refused('reading', got);
        throw new HomeWorkflowsUnreadable('workflows.setup');
      }
      setItems((all) => ({ ...all, [section]: got.items }));
      return { status: 'done', step };
    },
    [readSection, refused],
  );

  const put = useCallback(
    (put: HomeWorkflowSetupItem) =>
      run('putting', async () => {
        if (!draft) return { status: 'idle' };
        const out = await ask({
          kind: o.kind,
          action: 'put',
          draft: draft.draft,
          put,
        } as WorkflowsSetupInput);
        return changed('putting', out, put.section as HomeWorkflowSection);
      }),
    [run, ask, changed, draft, o.kind],
  );

  const remove = useCallback(
    (remove: HomeWorkflowSetupRemove) =>
      run('removing', async () => {
        if (!draft) return { status: 'idle' };
        const out = await ask({
          kind: o.kind,
          action: 'remove',
          draft: draft.draft,
          remove,
        } as WorkflowsSetupInput);
        return changed('removing', out, remove.section as HomeWorkflowSection);
      }),
    [run, ask, changed, draft, o.kind],
  );

  /** After a lost put or remove: the section read again tells whether the draft moved on. */
  const check = useCallback(
    (section: HomeWorkflowSection | null) =>
      run('reading', async () => {
        void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY });
        if (!section || !draft) return { status: 'idle' };
        const got = await readSection(section);
        if ('status' in got) {
          if (got.status === 'refused') return refused('reading', got);
          throw new HomeWorkflowsUnreadable('workflows.setup');
        }
        setItems((all) => ({ ...all, [section]: got.items }));
        setDraft((d) =>
          d && got.draft !== d.draft
            ? { ...d, draft: got.draft, counts: { ...d.counts, [section]: got.items.length } }
            : d,
        );
        if (got.draft !== draft.draft) setPreview(null);
        return { status: 'idle' };
      }),
    [run, qc, readSection, refused, draft],
  );

  const dryRun = useCallback(
    () =>
      run('previewing', async () => {
        if (!draft) return { status: 'idle' };
        const out = await ask({ kind: o.kind, action: 'preview', draft: draft.draft });
        if (out.status === 'refused') return refused('previewing', out);
        if (out.status !== 'preview' || out.draft !== draft.draft)
          throw new HomeWorkflowsUnreadable('workflows.setup');
        setPreview({ ...out, box: o.box });
        return { status: 'done', step: 'previewing' };
      }),
    [run, ask, refused, draft, o.kind, o.box],
  );

  /** The save the owner may send now: for the dry run they see, while its token holds. */
  const held: HeldWorkflowPreview | null = preview
    ? {
        box: preview.box,
        kind: preview.kind,
        draft: preview.draft,
        digest: preview.digest,
        confirm: preview.confirm,
        expires: preview.expires,
      }
    : null;

  const sendSave = useCallback(
    async (input: Extract<WorkflowsSetupInput, { action: 'save' }>): Promise<HomeWorkflowSetupNote> => {
      const out = await ask(input);
      if (out.status === 'refused') {
        saveRequest.current = null;
        return refused('saving', out);
      }
      if (out.status !== 'saved') throw new HomeWorkflowsUnreadable('workflows.setup');
      saveRequest.current = null;
      setSaved({ revision: out.revision, digest: out.digest, undo: out.undo, undoUntil: out.undoUntil });
      // The owner checked exactly what was saved: they may start its rehearsal.
      setReviewed((r) => (preview && preview.digest === out.digest ? out.digest : r));
      setPreview(null);
      void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY });
      return { status: 'done', step: 'saving', again: out.again };
    },
    [ask, refused, preview, qc],
  );

  const save = useCallback(() => {
    if (!held || !draft) return Promise.resolve<HomeWorkflowSetupNote>({ status: 'idle' });
    const keep =
      saveRequest.current && saveRequest.current.confirm === held.confirm ? saveRequest.current : null;
    const request = keep?.request ?? homeWorkflowRequest();
    const input = workflowSaveInput(
      held,
      { box: o.box, kind: o.kind, draft: draft.draft, digest: held.digest },
      clock(),
      request,
    );
    if (!input) return Promise.resolve<HomeWorkflowSetupNote>({ status: 'idle' });
    saveRequest.current = { confirm: input.confirm, request };
    const again = () =>
      run('saving', () => sendSave(input as Extract<WorkflowsSetupInput, { action: 'save' }>), again);
    return again();
  }, [held, draft, o.box, o.kind, clock, run, sendSave]);

  const enable = useCallback(
    (revision: number, digest: string) => {
      if (reviewed !== digest) return Promise.resolve<HomeWorkflowSetupNote>({ status: 'idle' });
      const keep = enableRequest.current?.digest === digest ? enableRequest.current : null;
      const request = keep?.request ?? homeWorkflowRequest();
      enableRequest.current = { digest, request };
      const input = { kind: o.kind, action: 'enable', revision, digest, request } as const;
      const again = (): Promise<HomeWorkflowSetupNote> =>
        run(
          'enabling',
          async () => {
            const out = await ask(input);
            if (out.status === 'refused') {
              enableRequest.current = null;
              return refused('enabling', out);
            }
            if (out.status !== 'enabled' || out.digest !== digest)
              throw new HomeWorkflowsUnreadable('workflows.setup');
            enableRequest.current = null;
            setSaved(null);
            void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY });
            return { status: 'done', step: 'enabling', again: out.again };
          },
          again,
        );
      return again();
    },
    [reviewed, o.kind, run, ask, refused, qc],
  );

  const undo = useCallback(
    () =>
      run('undoing', async () => {
        if (!saved || clock() >= Date.parse(saved.undoUntil)) return { status: 'idle' };
        const out = await ask({ kind: o.kind, action: 'undo', revision: saved.revision, undo: saved.undo });
        setSaved(null);
        setReviewed(null);
        void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY });
        if (out.status === 'refused') return refused('undoing', out);
        if (out.status !== 'undone') throw new HomeWorkflowsUnreadable('workflows.setup');
        return { status: 'done', step: 'undoing', restored: out.restored };
      }),
    [run, ask, refused, saved, clock, o.kind, qc],
  );

  const discard = useCallback(
    () =>
      run('discarding', async () => {
        if (!draft) return { status: 'idle' };
        const out = await ask({ kind: o.kind, action: 'discard', draft: draft.draft });
        if (out.status === 'refused') return refused('discarding', out);
        if (out.status !== 'discarded') throw new HomeWorkflowsUnreadable('workflows.setup');
        setDraft(null);
        setItems({});
        setPreview(null);
        setNone(true);
        return { status: 'done', step: 'discarding' };
      }),
    [run, ask, refused, draft, o.kind],
  );

  /**
   * The review before starting a saved setup the owner didn't just check: a draft from the saved setup, checked as it
   * is. When its digest is the saved one, the owner may start the rehearsal with it.
   */
  const review = useCallback(
    (savedDigest: string | null) =>
      run('previewing', async () => {
        const opened = await ask({ kind: o.kind, action: 'open', from: 'saved' });
        if (opened.status === 'refused') return refused('opening', opened);
        if (opened.status !== 'draft') throw new HomeWorkflowsUnreadable('workflows.setup');
        const counts = Object.fromEntries(opened.counts.map((c) => [c.section, c.items]));
        setNone(false);
        setDraft({ draft: opened.draft, base: opened.base, counts, replaced: opened.replaced });
        const out = await ask({ kind: o.kind, action: 'preview', draft: opened.draft });
        if (out.status === 'refused') return refused('previewing', out);
        if (out.status !== 'preview') throw new HomeWorkflowsUnreadable('workflows.setup');
        setPreview({ ...out, box: o.box });
        setReviewed(savedDigest !== null && out.digest === savedDigest ? out.digest : null);
        return { status: 'done', step: 'previewing' };
      }),
    [run, ask, refused, o.kind, o.box],
  );

  /** Reads every section of an open draft, as after opening the page again. */
  const readAll = useCallback(
    () =>
      run('reading', async () => {
        const got = await readSections(sectionsOf(o.kind));
        if ('status' in got) return got;
        setItems(got.items);
        setDraft((d) => (d ? { ...d, draft: got.draft } : d));
        return { status: 'idle' };
      }),
    [run, readSections, sectionsOf, o.kind],
  );

  return {
    draft,
    items,
    /** Home has no draft open for this family (found by reading). */
    none,
    preview,
    saved,
    reviewed,
    note,
    busy: note.status === 'busy',
    /** Whether a save may be asked now: a dry run of this very draft with a token still holding. */
    canSave: useMemo(
      () =>
        !!held &&
        !!draft &&
        held.draft === draft.draft &&
        held.confirm !== null &&
        !!held.expires &&
        clock() < Date.parse(held.expires),
      [held, draft, clock],
    ),
    find,
    open,
    readAll,
    put,
    remove,
    /** After a lost put or remove: reads the section again to see whether the draft moved on. */
    recheck: check,
    /** The dry run of the draft as it is now. */
    dryRun,
    save,
    enable,
    undo,
    discard,
    review,
    askAgain: useCallback(() => {
      if (note.status === 'lost' && note.again) return note.again();
      return Promise.resolve(note);
    }, [note]),
    dismiss: useCallback(() => setNote((n) => (n.status === 'busy' ? n : { status: 'idle' })), []),
  };
}

/* The owner's grants ------------------------------------------------------------------------------------------- */

type GrantsPage = Extract<WorkflowsGrantsOutput, { status: 'grants' }>;

/**
 * Every grant, a page at a time (the owner's, on the home network or the box's own Link). When pages name different
 * revisions the grants changed under the list: it's read from the start again, at most a few times in a row.
 */
export function useHomeWorkflowGrants(api: HomeAppApi | null, enabled: boolean) {
  const qc = useQueryClient();
  const read = api !== null && enabled;
  const query = useInfiniteQuery({
    queryKey: HOME_WORKFLOW_GRANTS_KEY,
    queryFn: async ({ pageParam }): Promise<GrantsPage> => {
      if (!api) throw unreachable();
      const out = WorkflowsGrantsOutput.safeParse(
        await api.call(
          'workflows.grants',
          pageParam ? { action: 'list', after: pageParam } : { action: 'list' },
        ),
      );
      if (!out.success) throw new HomeWorkflowsUnreadable('workflows.grants');
      if (out.data.status === 'refused') throw new HomeWorkflowsReadRefused(out.data.why);
      if (out.data.status !== 'grants') throw new HomeWorkflowsUnreadable('workflows.grants');
      return out.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages ?? null;
  const first = pages?.[0]?.revision ?? null;
  const mixed = !!pages && pages.some((p) => p.revision !== first);
  const restarts = useRef(0);
  useEffect(() => {
    if (!mixed || query.isFetching) {
      if (!mixed) restarts.current = 0;
      return;
    }
    if (restarts.current >= 3) return;
    restarts.current += 1;
    void qc.resetQueries({ queryKey: HOME_WORKFLOW_GRANTS_KEY, exact: true });
  }, [mixed, query.isFetching, qc]);
  const grants = useMemo((): readonly WorkflowGrantRow[] | null => {
    if (!pages) return null;
    const seen = new Set<string>();
    return pages.flatMap((p) => p.grants).filter((g) => !seen.has(g.grant) && !!seen.add(g.grant));
  }, [pages]);
  const [now] = useNow(query.dataUpdatedAt);
  return {
    grants,
    revision: mixed ? null : first,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: grants === null ? query.error : null,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => void query.refetch(),
    now,
  };
}

export type HomeWorkflowGrantChange =
  | { status: 'idle' }
  | { status: 'sending'; kind: 'give' | 'revoke'; grant: string | null }
  | { status: 'given'; grant: WorkflowGrantRow }
  | { status: 'revoked'; grant: WorkflowGrantRow }
  | { status: 'refused'; why: WorkflowGrantRefusal }
  /** No answer came: unknown whether it changed. The grants are read again; nothing is sent again by itself. */
  | { status: 'lost' }
  | { status: 'failed'; error: unknown };

/** The owner's changes to grants, one at a time, each at the revision the owner saw; every outcome reads them again. */
export function useHomeWorkflowGrantChange(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeWorkflowGrantChange>({ status: 'idle' });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    setState({ status: 'idle' });
  }, [box]);

  const send = useCallback(
    async (
      kind: 'give' | 'revoke',
      grant: WorkflowGrantRow | null,
      input: WorkflowsGrantsInput,
    ): Promise<HomeWorkflowGrantChange> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = boxRef.current;
      inFlight.current = true;
      setState({ status: 'sending', kind, grant: grant?.grant ?? null });
      let next: HomeWorkflowGrantChange;
      try {
        const out = WorkflowsGrantsOutput.safeParse(await api.call('workflows.grants', input));
        if (!out.success) throw new HomeWorkflowsUnreadable('workflows.grants');
        const a = out.data;
        if (a.status === 'refused') next = { status: 'refused', why: a.why };
        else if (kind === 'give' && a.status === 'granted') next = { status: 'given', grant: a.grant };
        else if (kind === 'revoke' && a.status === 'revoked' && grant) next = { status: 'revoked', grant };
        else throw new HomeWorkflowsUnreadable('workflows.grants');
      } catch (error) {
        next = homeWorkflowAnswerLost(error) ? { status: 'lost' } : { status: 'failed', error };
      } finally {
        inFlight.current = false;
      }
      if (boxRef.current !== from) return { status: 'idle' };
      void qc.invalidateQueries({ queryKey: HOME_WORKFLOW_GRANTS_KEY });
      setState(next);
      return next;
    },
    [api, qc],
  );

  return {
    state,
    sending: state.status === 'sending',
    give: useCallback(
      (input: Extract<WorkflowsGrantsInput, { action: 'set' }>) => send('give', null, input),
      [send],
    ),
    revoke: useCallback(
      (grant: WorkflowGrantRow, revision: number) =>
        send('revoke', grant, { action: 'revoke', revision, grant: grant.grant }),
      [send],
    ),
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
  };
}

/* Payment requests -------------------------------------------------------------------------------------------- */

type PaymentsPage = Extract<WorkflowsPaymentsOutput, { status: 'requests' }>;

/** Which requests the owner lists: the open ones (awaiting review or withheld), the closed ones, or all. */
export type HomeWorkflowPaymentFilter = 'open' | 'closed' | 'all';

const PAYMENT_FILTER: Readonly<
  Record<HomeWorkflowPaymentFilter, readonly PaymentRequestRow['status'][] | null>
> = {
  open: ['awaiting_review', 'withheld'],
  closed: ['settled_outside_home', 'cancelled'],
  all: null,
};

/** The payment requests charging wrote, a page at a time (the owner's, locally). Nothing here pays anything. */
export function useHomeWorkflowPayments(
  api: HomeAppApi | null,
  enabled: boolean,
  filter: HomeWorkflowPaymentFilter,
) {
  const read = api !== null && enabled;
  const statuses = PAYMENT_FILTER[filter];
  const query = useInfiniteQuery({
    queryKey: homeAppQueryKey('workflows.payments', { action: 'list', filter }),
    queryFn: async ({ pageParam }): Promise<PaymentsPage> => {
      if (!api) throw unreachable();
      const out = WorkflowsPaymentsOutput.safeParse(
        await api.call('workflows.payments', {
          action: 'list',
          ...(statuses ? { status: [...statuses] } : {}),
          ...(pageParam ? { after: pageParam } : {}),
        }),
      );
      if (!out.success) throw new HomeWorkflowsUnreadable('workflows.payments');
      if (out.data.status === 'refused') throw new HomeWorkflowsReadRefused(out.data.why);
      if (out.data.status !== 'requests') throw new HomeWorkflowsUnreadable('workflows.payments');
      return out.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages ?? null;
  const requests = useMemo((): readonly PaymentRequestRow[] | null => {
    if (!pages) return null;
    const seen = new Set<string>();
    return pages
      .flatMap((p) => p.requests)
      .filter(
        (r) => (!statuses || statuses.includes(r.status)) && !seen.has(r.request) && !!seen.add(r.request),
      );
  }, [pages, statuses]);
  const [now] = useNow(query.dataUpdatedAt);
  return {
    requests,
    revision: pages?.[pages.length - 1]?.revision ?? null,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: requests === null ? query.error : null,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => void query.refetch(),
    now,
  };
}

export type HomeWorkflowPaymentClose =
  | { status: 'idle' }
  | { status: 'sending'; request: string }
  | { status: 'closed'; row: PaymentRequestRow }
  | { status: 'refused'; why: WorkflowPaymentRefusal }
  | { status: 'lost' }
  | { status: 'failed'; error: unknown };

/** Marks one request settled outside Home or cancelled, one at a time; sends nothing anywhere else. */
export function useHomeWorkflowPaymentClose(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeWorkflowPaymentClose>({ status: 'idle' });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    setState({ status: 'idle' });
  }, [box]);
  const close = useCallback(
    async (
      row: PaymentRequestRow,
      decision: 'settled_outside_home' | 'cancelled',
      revision: number,
    ): Promise<HomeWorkflowPaymentClose> => {
      if (!api || inFlight.current) return { status: 'idle' };
      if (decision === 'settled_outside_home' && row.status !== 'awaiting_review') return { status: 'idle' };
      const from = boxRef.current;
      inFlight.current = true;
      setState({ status: 'sending', request: row.request });
      let next: HomeWorkflowPaymentClose;
      try {
        const out = WorkflowsPaymentsOutput.safeParse(
          await api.call('workflows.payments', { action: 'close', revision, request: row.request, decision }),
        );
        if (!out.success) throw new HomeWorkflowsUnreadable('workflows.payments');
        const a = out.data;
        if (a.status === 'refused') next = { status: 'refused', why: a.why };
        else if (a.status === 'closed' && a.request.request === row.request)
          next = { status: 'closed', row: a.request };
        else throw new HomeWorkflowsUnreadable('workflows.payments');
      } catch (error) {
        next = homeWorkflowAnswerLost(error) ? { status: 'lost' } : { status: 'failed', error };
      } finally {
        inFlight.current = false;
      }
      if (boxRef.current !== from) return { status: 'idle' };
      void qc.invalidateQueries({ queryKey: HOME_WORKFLOW_PAYMENTS_KEY });
      setState(next);
      return next;
    },
    [api, qc],
  );
  return {
    state,
    sending: state.status === 'sending',
    close,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
  };
}
