/**
 * A Home box's helpers and its events from outside in React (Home API 2.21, `rules.workshop`), for the Automations tab
 * on the web and the phone: every helper with what it reads now, a form to add or change one, setting one by hand,
 * removing one, the owner's choice of which automations hear each event source and which of its fields they read, and
 * Undo for the last save. Everything goes to the Home box in the person's own session; an Undo is offered only in the
 * session that saved and only until the Home box's own deadline.
 *
 * From 2.29 the helpers go through `rules.helpers`, which also keeps counters and numbers without a unit, and the hook
 * reads what the last Bring in did with each helper it found, those that need a person first. Undo is still the
 * workshop's ticket. While the session is away nothing is sent: what Home said last stays readable, and the hook says so.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EVENT_SOURCE_RULES_MAX,
  type EventSourceRow,
  eventSourceShownAt,
  type HomeRole,
  type ImportedHelperRow,
  type RulesHelperSetTo,
  type RulesHelpersOutput,
  type RulesWorkshopOutput,
  rulesHelpersAvailable,
  WORKSHOP_HELPERS_MAX,
  workshopKeepsSpec,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppErrorText } from './api';
import { homeAppQueryKey } from './reactBase';
import { importedHelperView, importedSummaryView } from './rulesHelpers';
import { useHomeRules } from './rulesReact';
import { fillWords } from './words';
import {
  type HelperDraft,
  type HelperDraftKinds,
  type HelperDraftProblem,
  type HelperKind,
  type HelperValueChoice,
  type HomeHelperRow,
  helperAboutText,
  helperCounterActs,
  helperDerivedCandidates,
  helperDraftKind,
  helperDraftNamed,
  helperDraftOf,
  helperDraftOp,
  helperDraftSpec,
  helperHand,
  helperKindsOf,
  helperProblemText,
  helperReadingText,
  helperTimerActions,
  helperTimerLeft,
  helperValues,
  homeWorkshopHelpersWords,
  homeWorkshopMayPermit,
  newHelperDraft,
  payloadFieldText,
  type SourcePermissionsDraft,
  sourceLastText,
  sourcePermissionsChanged,
  sourcePermissionsDraft,
  toggleSourceField,
  toggleSourceRule,
  workshopHelpersClock,
} from './workshopHelpers';

type Out = RulesWorkshopOutput | RulesHelpersOutput;
type Refused = Extract<Out, { status: 'refused' }>;
type Saved = Extract<Out, { status: 'saved' }>;
type ImportedPage = Extract<RulesHelpersOutput, { status: 'imported' }>;

/**
 * The keys of the lists in the Home box's cache; `changed: rules` reads `rules.workshop` and `rules.helpers` again. A
 * Home box at 2.29 lists its helpers through `rules.helpers`, which has every kind, an older one through the workshop.
 */
export const HOME_WORKSHOP_HELPERS_KEY = homeAppQueryKey('rules.workshop', { action: 'helpers' });
export const HOME_WORKSHOP_SOURCES_KEY = homeAppQueryKey('rules.workshop', { action: 'sources' });
export const HOME_RULES_HELPERS_KEY = homeAppQueryKey('rules.helpers', { action: 'helpers' });
/** What the last Bring in did with each helper, every row or only those that need a person. */
export function homeImportedHelpersKey(attention: boolean) {
  return homeAppQueryKey('rules.helpers', { action: 'imported', attention });
}

/** 128 helpers at 50 a page, and event sources at 32 a page: more pages than that means the Home box changed. */
const HELPER_PAGES = 4;
const SOURCE_PAGES = 8;

/** Refusals of the Home box are answers: a read tries once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

class WorkshopAnswer extends Error {}

async function readHelpers(app: HomeAppApi, kinds: HelperDraftKinds): Promise<HomeHelperRow[]> {
  const rows: HomeHelperRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < HELPER_PAGES; page++) {
    const input = { action: 'helpers', ...(after ? { after } : {}) } as const;
    const out =
      kinds === 'rules' ? await app.call('rules.helpers', input) : await app.call('rules.workshop', input);
    if (out.status !== 'helpers') throw new WorkshopAnswer(out.status);
    rows.push(...out.helpers);
    if (!out.next) break;
    after = out.next;
  }
  return rows;
}

/**
 * Every page of the workshop's event sources. A camera row counts only at the minor that knows it (2.31): an app that
 * doesn't know the agreed minor never shows one, so it can't change who hears a camera.
 */
async function readSources(app: HomeAppApi, minor: number): Promise<EventSourceRow[]> {
  const rows: EventSourceRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < SOURCE_PAGES; page++) {
    const out = await app.call('rules.workshop', { action: 'sources', ...(after ? { after } : {}) });
    if (out.status !== 'sources') throw new WorkshopAnswer(out.status);
    rows.push(...out.sources.filter((s) => eventSourceShownAt(s.kind, minor)));
    if (!out.next) break;
    after = out.next;
  }
  return rows;
}

export interface HomeWorkshopHelpersOptions {
  /** The page's language tag, as it is (`en`, `nl`). */
  locale: string;
  role: HomeRole | null;
  /** The home's values a combined value may read (`helperValueChoicesOf`), named as the editors name them. */
  values?: readonly HelperValueChoice[];
  enabled?: boolean;
  /** The Home box's time zone when it is known, so events say their time as the runs do. */
  timeZone?: string;
  /**
   * The minor of Home API 2 the session agreed. From 2.29 helpers go through `rules.helpers` and Bring in's outcomes are
   * read; below (or unknown) everything stays the workshop's.
   */
  minor?: number | null;
  /** The session is away now: nothing is sent, and what was read stays. */
  offline?: boolean;
}

export interface WorkshopNotice {
  tone: 'done' | 'problem';
  text: string;
}

interface UndoOffer {
  undo: string;
  until: string;
  /** Whether the session that saved is still the one open. */
  valid: (() => boolean) | null;
}

/** The person's own helpers and event permissions on one Home box, with every call and the words to draw them. */
export function useHomeWorkshopHelpers(app: HomeAppApi | null, options: HomeWorkshopHelpersOptions) {
  const { locale, role, timeZone } = options;
  const enabled = app !== null && (options.enabled ?? true);
  const offline = options.offline === true;
  const kinds: HelperDraftKinds = rulesHelpersAvailable(options.minor ?? 0) ? 'rules' : 'workshop';
  const spoken = kinds === 'rules';
  const helpersKey = spoken ? HOME_RULES_HELPERS_KEY : HOME_WORKSHOP_HELPERS_KEY;
  const words = homeWorkshopHelpersWords(locale);
  const qc = useQueryClient();
  const helpersQ = useQuery({
    queryKey: helpersKey,
    queryFn: () => readHelpers(app as HomeAppApi, kinds),
    enabled,
    retry: retryReadOnce,
  });
  const [attentionOnly, setAttentionOnly] = useState(false);
  const importedQ = useInfiniteQuery({
    queryKey: homeImportedHelpersKey(attentionOnly),
    queryFn: async ({ pageParam }): Promise<ImportedPage> => {
      const out = await (app as HomeAppApi).call('rules.helpers', {
        action: 'imported',
        ...(attentionOnly ? { attention: true as const } : {}),
        ...(pageParam ? { after: pageParam } : {}),
      });
      if (out.status !== 'imported') throw new WorkshopAnswer(out.status);
      return out;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: enabled && spoken,
    retry: retryReadOnce,
  });
  const sourcesQ = useQuery({
    queryKey: HOME_WORKSHOP_SOURCES_KEY,
    queryFn: () => readSources(app as HomeAppApi, options.minor ?? 0),
    enabled,
    retry: retryReadOnce,
  });
  const rulesQ = useHomeRules(app, { enabled });
  const mayPermit = homeWorkshopMayPermit(role);

  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<WorkshopNotice | null>(null);
  const [editor, setEditor] = useState<{ draft: HelperDraft; tried: boolean } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<SourcePermissionsDraft | null>(null);
  const [offer, setOffer] = useState<UndoOffer | null>(null);
  const [now, setNow] = useState(Date.now);
  // The helper an imported row asked to change: its form opens once the list has it.
  const [opening, setOpening] = useState<string | null>(null);
  // Each write is one turn; an answer that comes after the hook moved on (another write, a new session) is dropped.
  const turn = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A new session or Home box starts clean: nothing half-edited or undoable carries over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the session's calls define the lifetime of every draft.
  useEffect(() => {
    turn.current++;
    setBusy(null);
    setEditor(null);
    setRemoving(null);
    setPermissions(null);
    setOffer(null);
    setNotice(null);
    setOpening(null);
  }, [app]);
  // A session gone away sends nothing: an open form or question stays, but its buttons wait (`readOnly`).
  const readOnly = offline;

  const rows = helpersQ.data ?? [];
  const sources = sourcesQ.data ?? [];
  const ruleNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const r of rulesQ.data?.rules ?? []) names.set(r.rule, r.name);
    return names;
  }, [rulesQ.data]);
  const values = useMemo(() => [...(options.values ?? []), ...helperValues(rows)], [options.values, rows]);
  const valueName = (id: string) => values.find((v) => v.id === id)?.name ?? id;

  // The clock moves while a timer runs or an Undo waits; a timer that ran out reads the list again once.
  const running = rows.some(
    (r) => r.spec.kind === 'timer' && r.endsAt && r.reading?.kind === 'state' && r.reading.state === 'active',
  );
  useEffect(() => {
    if (!running && !offer) return;
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, [running, offer]);
  const ranOut = useRef(new Set<string>());
  useEffect(() => {
    for (const r of rows) {
      if (!r.endsAt || r.reading?.kind !== 'state' || r.reading.state !== 'active') continue;
      const key = `${r.helper}:${r.endsAt}`;
      if (Date.parse(r.endsAt) <= now && !ranOut.current.has(key)) {
        ranOut.current.add(key);
        void qc.invalidateQueries({ queryKey: helpersKey });
      }
    }
  }, [rows, now, qc, helpersKey]);
  useEffect(() => {
    if (offer && (Date.parse(offer.until) <= now || (offer.valid && !offer.valid()))) setOffer(null);
  }, [offer, now]);

  function refusedText(out: Refused): string {
    const names = out.usedBy.map((r) => r.name).join(', ');
    return fillWords(words.refused[out.why], { max: String(WORKSHOP_HELPERS_MAX), names });
  }
  function readAgain(what: 'helpers' | 'sources' | 'both') {
    // The editor keeps a separate projection for each role without text or payloads.
    if (what !== 'sources') {
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.workshop', { editor: 'helpers' }) });
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.helpers', { editor: 'helpers' }) });
    }
    if (what !== 'helpers')
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.workshop', { editor: 'sources' }) });
    if (what !== 'sources') {
      void qc.invalidateQueries({ queryKey: helpersKey });
      // A save, a removal or an Undo may change what keeps an imported helper's automations from taking over.
      if (spoken)
        void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.helpers', { action: 'imported' }) });
    }
    if (what !== 'helpers') void qc.invalidateQueries({ queryKey: HOME_WORKSHOP_SOURCES_KEY });
  }

  /** One write: busy while it runs, its answer only if nothing moved on meanwhile, the list read again after. */
  async function write(
    key: string,
    send: (app: HomeAppApi) => Promise<Out>,
    after: 'helpers' | 'sources',
    done: (out: Out) => void,
  ): Promise<void> {
    if (!app || busy || readOnly) return;
    const id = ++turn.current;
    const valid = app.reviewSession?.() ?? null;
    setBusy(key);
    setNotice(null);
    try {
      const out = await send(app);
      if (!mounted.current || id !== turn.current) return;
      if (out.status === 'refused') {
        setNotice({ tone: 'problem', text: refusedText(out) });
        if (out.why === 'not_found' || out.why === 'conflict') readAgain(after);
        return;
      }
      if (out.status === 'saved') setOffer(offerOf(out, valid));
      done(out);
    } catch (e) {
      if (mounted.current && id === turn.current)
        setNotice({ tone: 'problem', text: homeAppErrorText(e, { locale }) });
    } finally {
      if (mounted.current && id === turn.current) setBusy(null);
      readAgain(after);
    }
  }
  function offerOf(out: Saved, valid: (() => boolean) | null): UndoOffer {
    return { undo: out.undo, until: out.undoUntil, valid };
  }

  const taken = rows.map((r) => r.helper);
  const checked = editor ? helperDraftSpec(editor.draft, taken, kinds) : null;
  const problems: HelperDraftProblem[] = editor?.tried && checked && !checked.ok ? checked.problems : [];

  function startNew(kind: HelperKind = 'toggle') {
    if (busy || readOnly || rows.length >= WORKSHOP_HELPERS_MAX) return;
    setRemoving(null);
    setNotice(null);
    setEditor({ draft: newHelperDraft(kind), tried: false });
  }
  function startEdit(helper: string) {
    const row = rows.find((r) => r.helper === helper);
    if (busy || readOnly || !row) return;
    setRemoving(null);
    setNotice(null);
    setEditor({ draft: helperDraftOf(row), tried: false });
  }
  function change(patch: Partial<HelperDraft>) {
    setEditor((e) => {
      if (!e) return e;
      let draft = e.draft;
      if (patch.name !== undefined) draft = helperDraftNamed(draft, patch.name, taken);
      if (patch.kind !== undefined && patch.kind !== draft.kind) draft = helperDraftKind(draft, patch.kind);
      if (patch.op !== undefined && patch.op !== draft.op) draft = helperDraftOp(draft, patch.op);
      const { name: _n, kind: _k, op: _o, ...rest } = patch;
      if (rest.helper !== undefined && draft.revision === null) draft = { ...draft, wordChosen: true };
      if (rest.helper !== undefined && draft.revision !== null) delete rest.helper;
      return { ...e, draft: { ...draft, ...rest } };
    });
  }
  async function save() {
    if (!editor) return;
    const spec = helperDraftSpec(editor.draft, taken, kinds);
    if (!spec.ok) {
      setEditor({ ...editor, tried: true });
      return;
    }
    const name = spec.name;
    const kept = spec.spec;
    const input = {
      action: 'helper.save',
      helper: spec.helper,
      revision: editor.draft.revision,
      name,
    } as const;
    await write(
      'save',
      (a) => {
        if (spoken) return a.call('rules.helpers', { ...input, spec: kept });
        // Below 2.29 the form never offers a counter or a number without a unit; this only keeps the types honest.
        if (!workshopKeepsSpec(kept)) throw new WorkshopAnswer('invalid');
        return a.call('rules.workshop', { ...input, spec: kept });
      },
      'helpers',
      () => {
        setEditor(null);
        setNotice({ tone: 'done', text: fillWords(words.done.helper, { name }) });
      },
    );
  }
  function cancelEdit() {
    if (busy === 'save') return;
    setEditor(null);
  }

  function askRemove(helper: string) {
    if (busy || readOnly) return;
    setEditor(null);
    setNotice(null);
    setRemoving(helper);
  }
  async function confirmRemove() {
    const row = rows.find((r) => r.helper === removing);
    if (!row) return setRemoving(null);
    const input = { action: 'helper.remove', helper: row.helper, revision: row.revision } as const;
    await write(
      'remove',
      (a) => (spoken ? a.call('rules.helpers', input) : a.call('rules.workshop', input)),
      'helpers',
      () => {
        setRemoving(null);
        setNotice({ tone: 'done', text: fillWords(words.done.removed, { name: row.name }) });
      },
    );
  }

  /** Sets a helper by hand. A lost answer is asked again once with the same request, which Home answers as the first. */
  async function set(helper: string, to: RulesHelperSetTo) {
    if (!app || busy || readOnly) return;
    // A counter's change exists only from 2.29; an older Home box never lists a counter.
    if (!spoken && to.kind === 'counter') return;
    const id = ++turn.current;
    const request = newControlRequest();
    const send = (): Promise<Out> => {
      if (spoken) return app.call('rules.helpers', { action: 'helper.set', helper, request, to });
      if (to.kind === 'counter') throw new WorkshopAnswer('not_found');
      return app.call('rules.workshop', { action: 'helper.set', helper, request, to });
    };
    setBusy(`set:${helper}`);
    setNotice(null);
    try {
      let out: Out;
      try {
        out = await send();
      } catch (e) {
        if (e instanceof HomeBoxV2Error) throw e;
        out = await send();
      }
      if (!mounted.current || id !== turn.current) return;
      if (out.status === 'refused') {
        setNotice({ tone: 'problem', text: refusedText(out) });
        return;
      }
      if (out.status === 'helper') {
        const next: HomeHelperRow = out.helper;
        qc.setQueryData<HomeHelperRow[]>(helpersKey, (old) =>
          old?.map((r) => (r.helper === next.helper ? next : r)),
        );
      }
    } catch (e) {
      if (mounted.current && id === turn.current)
        setNotice({ tone: 'problem', text: homeAppErrorText(e, { locale }) });
      readAgain('helpers');
    } finally {
      if (mounted.current && id === turn.current) setBusy(null);
    }
  }

  function editPermissions(source: string) {
    const row = sources.find((s) => s.source === source);
    if (!mayPermit || busy || readOnly || !row) return;
    setNotice(null);
    setPermissions(sourcePermissionsDraft(row));
  }
  function toggleRule(rule: string) {
    setPermissions((d) => (d ? toggleSourceRule(d, rule) : d));
  }
  function toggleField(field: string) {
    setPermissions((d) => {
      const row = d && sources.find((s) => s.source === d.source);
      return d && row ? toggleSourceField(d, row, field) : d;
    });
  }
  async function savePermissions() {
    const d = permissions;
    const row = d && sources.find((s) => s.source === d.source);
    if (!mayPermit || !d || !row) return;
    if (!sourcePermissionsChanged(d, row)) return setPermissions(null);
    await write(
      `perm:${d.source}`,
      (a) =>
        a.call('rules.workshop', {
          action: 'source.permissions.set',
          source: d.source,
          revision: d.revision,
          rules: d.rules,
          fields: d.fields,
        }),
      'sources',
      () => {
        setPermissions(null);
        setNotice({ tone: 'done', text: fillWords(words.done.permissions, { name: row.name }) });
      },
    );
  }

  async function undo() {
    const o = offer;
    if (!app || !o || busy || readOnly) return;
    if (o.valid && !o.valid()) return setOffer(null);
    const id = ++turn.current;
    setBusy('undo');
    setNotice(null);
    try {
      const out = await app.call('rules.workshop', { action: 'undo', undo: o.undo });
      if (!mounted.current || id !== turn.current) return;
      setOffer(null);
      if (out.status === 'undone') setNotice({ tone: 'done', text: words.done.undone });
      else if (out.status === 'refused') setNotice({ tone: 'problem', text: refusedText(out) });
    } catch (e) {
      if (mounted.current && id === turn.current)
        setNotice({ tone: 'problem', text: homeAppErrorText(e, { locale }) });
    } finally {
      if (mounted.current && id === turn.current) setBusy(null);
      readAgain('both');
    }
  }

  // An imported row's Change opens the helper's form, once the list has it (it may still be on its way after a save).
  // biome-ignore lint/correctness/useExhaustiveDependencies: startEdit reads this render's rows, which are listed.
  useEffect(() => {
    if (!opening || busy) return;
    if (rows.some((r) => r.helper === opening)) startEdit(opening);
    setOpening(null);
  }, [opening, rows, busy]);

  const importedPages = importedQ.data?.pages ?? [];
  const importedFirst = importedPages[0] ?? null;
  const importedRows: ImportedHelperRow[] = [];
  {
    const seen = new Set<string>();
    for (const page of importedPages)
      for (const row of page.rows)
        if (!seen.has(row.ref)) {
          seen.add(row.ref);
          importedRows.push(row);
        }
  }
  const ruleName = (rule: string) => ruleNames.get(rule) ?? null;

  const draft = editor?.draft ?? null;
  const usedNames = (row: HomeHelperRow) => {
    const names = row.usedBy.map((r) => ruleNames.get(r) ?? words.sources.gone);
    return row.usedByMore ? [...names, `+${row.usedByMore}`] : names;
  };
  const removingRow = rows.find((r) => r.helper === removing) ?? null;
  const allRules = (rulesQ.data?.rules ?? []).map((r) => ({ rule: r.rule, name: r.name }));

  return {
    words,
    locale,
    mayPermit,
    busy,
    notice,
    dismissNotice: () => setNotice(null),
    /** The Home box keeps counters and numbers without a unit and says what Bring in did (2.29). */
    spoken,
    /** The session is away: nothing can be sent until it is back. */
    offline: readOnly ? words.offline : null,
    helpers: {
      loading: helpersQ.isPending && enabled,
      error: helpersQ.isError ? homeAppErrorText(helpersQ.error, { locale }) : null,
      retry: () => void helpersQ.refetch(),
      full: rows.length >= WORKSHOP_HELPERS_MAX,
      fullText: fillWords(words.full, { max: String(WORKSHOP_HELPERS_MAX) }),
      rows: rows.map((row) => {
        const used = row.usedBy.length + row.usedByMore;
        const reading = row.reading;
        return {
          row,
          helper: row.helper,
          name: row.name,
          kind: row.spec.kind,
          kindName: words.kinds[row.spec.kind],
          about: helperAboutText(row, words, valueName, locale),
          reading: helperReadingText(row, words, now, locale),
          /** For a switch: on now (null: unknown). */
          on: reading?.kind === 'on' ? reading.on : null,
          /** For a counter: which of its buttons do something now. */
          counter: helperCounterActs(row),
          /** Made or kept by a Bring in (2.29). */
          fromBringIn: !!row.imported,
          problem: helperProblemText(row, words, valueName),
          used: used ? words.usedBy(used) : words.unused,
          usedNames: usedNames(row),
          hand: helperHand(row),
          timer: row.spec.kind === 'timer' ? helperTimerActions(row) : [],
          left: helperTimerLeft(row, now),
          busy: busy === `set:${row.helper}`,
        };
      }),
    },
    editor: draft
      ? {
          draft,
          isNew: draft.revision === null,
          /** The kinds a new helper may be on this Home box, and whether a number may have no unit. */
          kinds: helperKindsOf(kinds),
          unitless: spoken,
          problems,
          problemText: (p: HelperDraftProblem) => words.form.problems[p],
          busy: busy === 'save',
          candidates: draft.kind === 'derived' ? helperDerivedCandidates(values, draft.op, draft.helper) : [],
        }
      : null,
    startNew,
    startEdit,
    change,
    save,
    cancelEdit,
    removing: removingRow
      ? {
          helper: removingRow.helper,
          name: removingRow.name,
          /** Automations still use it: Home refuses until they don't, so the question isn't asked. */
          used: removingRow.usedBy.length + removingRow.usedByMore > 0,
          text:
            removingRow.usedBy.length + removingRow.usedByMore > 0
              ? fillWords(words.remove.used, {
                  name: removingRow.name,
                  names: usedNames(removingRow).join(', '),
                })
              : fillWords(words.remove.ask, { name: removingRow.name }),
          busy: busy === 'remove',
        }
      : null,
    askRemove,
    confirmRemove,
    keep: () => setRemoving(null),
    set,
    sources: {
      loading: sourcesQ.isPending && enabled,
      error: sourcesQ.isError ? homeAppErrorText(sourcesQ.error, { locale }) : null,
      retry: () => void sourcesQ.refetch(),
      rows: sources.map((row) => ({
        row,
        source: row.source,
        name: row.name,
        kindName: words.sources.kinds[row.kind],
        stateName: words.sources.state[row.state],
        last: sourceLastText(row, words, now, locale, timeZone),
        rules: row.rules.map((r) => ({ rule: r.rule, name: ruleNames.get(r.rule) ?? r.name })),
        fields: row.fields.map((f) => ({
          field: f.field.field,
          name: f.field.name,
          about: payloadFieldText(f.field, words, locale, row.kind),
          exposed: f.exposed,
        })),
        busy: busy === `perm:${row.source}`,
      })),
    },
    permissions: permissions
      ? {
          ...permissions,
          rulesToChoose: [
            ...allRules,
            // A rule the source names that the list hasn't (yet) stays choosable, so saving never drops it unseen.
            ...(sources.find((s) => s.source === permissions.source)?.rules ?? [])
              .filter((r) => !ruleNames.has(r.rule))
              .map((r) => ({ rule: r.rule, name: r.name })),
          ],
          atMost: permissions.rules.length >= EVENT_SOURCE_RULES_MAX,
          atMostText: fillWords(words.sources.maxRules, { max: String(EVENT_SOURCE_RULES_MAX) }),
          changed: (() => {
            const row = sources.find((s) => s.source === permissions.source);
            return row ? sourcePermissionsChanged(permissions, row) : false;
          })(),
          busy: busy === `perm:${permissions.source}`,
        }
      : null,
    editPermissions,
    toggleRule,
    toggleField,
    savePermissions,
    cancelPermissions: () => setPermissions(null),
    imported: spoken
      ? {
          loading: importedQ.isPending && enabled,
          error: importedQ.isError ? homeAppErrorText(importedQ.error, { locale }) : null,
          retry: () => void importedQ.refetch(),
          summary: importedFirst
            ? importedSummaryView(importedFirst.summary, words, { locale, timeZone })
            : null,
          rows: importedRows.map((row) =>
            importedHelperView(row, words, { ruleName, helpers: taken, locale }),
          ),
          attentionOnly,
          // Both read again from the Home box: while the session is away the list stays as it was read.
          setAttentionOnly: (on: boolean) => {
            if (!readOnly) setAttentionOnly(on);
          },
          more: importedQ.hasNextPage && !importedQ.isFetchingNextPage,
          loadingMore: importedQ.isFetchingNextPage,
          loadMore: () => {
            if (!readOnly) void importedQ.fetchNextPage();
          },
          /** Opens the form of the home's helper an imported row names. */
          change: (helper: string) => {
            if (busy || readOnly) return;
            setOpening(helper);
          },
        }
      : null,
    undo: offer
      ? {
          until: fillWords(words.undo.until, { time: workshopHelpersClock(offer.until, locale, timeZone) }),
          busy: busy === 'undo',
          run: undo,
          dismiss: () => setOffer(null),
        }
      : null,
  };
}

export type HomeWorkshopHelpersView = ReturnType<typeof useHomeWorkshopHelpers>;
