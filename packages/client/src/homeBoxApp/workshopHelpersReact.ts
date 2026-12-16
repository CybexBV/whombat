/**
 * A Home box's helpers and its events from outside in React (Home API 2.21, `rules.workshop`), for the Automations tab
 * on the web and the phone: every helper with what it reads now, a form to add or change one, setting one by hand,
 * removing one, the owner's choice of which automations hear each event source and which of its fields they read, and
 * Undo for the last save. Everything goes to the Home box in the person's own session; an Undo is offered only in the
 * session that saved and only until the Home box's own deadline.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EVENT_SOURCE_RULES_MAX,
  type EventSourceRow,
  type HelperRow,
  type HelperSetTo,
  type HomeRole,
  type RulesWorkshopInput,
  type RulesWorkshopOutput,
  WORKSHOP_HELPERS_MAX,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppErrorText } from './api';
import { homeAppQueryKey } from './react';
import { useHomeRules } from './rulesReact';
import { fillWords } from './words';
import {
  type HelperDraft,
  type HelperDraftProblem,
  type HelperKind,
  type HelperValueChoice,
  helperAboutText,
  helperDerivedCandidates,
  helperDraftKind,
  helperDraftNamed,
  helperDraftOf,
  helperDraftOp,
  helperDraftSpec,
  helperHand,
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

type Out = RulesWorkshopOutput;
type Refused = Extract<Out, { status: 'refused' }>;
type Saved = Extract<Out, { status: 'saved' }>;

/** The keys of the two lists in the Home box's cache; `changed: rules` reads `rules.workshop` again. */
export const HOME_WORKSHOP_HELPERS_KEY = homeAppQueryKey('rules.workshop', { action: 'helpers' });
export const HOME_WORKSHOP_SOURCES_KEY = homeAppQueryKey('rules.workshop', { action: 'sources' });

/** 128 helpers at 50 a page, and event sources at 32 a page: more pages than that means the Home box changed. */
const HELPER_PAGES = 4;
const SOURCE_PAGES = 8;

/** Refusals of the Home box are answers: a read tries once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

class WorkshopAnswer extends Error {}

async function readHelpers(app: HomeAppApi): Promise<HelperRow[]> {
  const rows: HelperRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < HELPER_PAGES; page++) {
    const out = await app.call('rules.workshop', { action: 'helpers', ...(after ? { after } : {}) });
    if (out.status !== 'helpers') throw new WorkshopAnswer(out.status);
    rows.push(...out.helpers);
    if (!out.next) break;
    after = out.next;
  }
  return rows;
}

async function readSources(app: HomeAppApi): Promise<EventSourceRow[]> {
  const rows: EventSourceRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < SOURCE_PAGES; page++) {
    const out = await app.call('rules.workshop', { action: 'sources', ...(after ? { after } : {}) });
    if (out.status !== 'sources') throw new WorkshopAnswer(out.status);
    rows.push(...out.sources);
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
  const words = homeWorkshopHelpersWords(locale);
  const qc = useQueryClient();
  const helpersQ = useQuery({
    queryKey: HOME_WORKSHOP_HELPERS_KEY,
    queryFn: () => readHelpers(app as HomeAppApi),
    enabled,
    retry: retryReadOnce,
  });
  const sourcesQ = useQuery({
    queryKey: HOME_WORKSHOP_SOURCES_KEY,
    queryFn: () => readSources(app as HomeAppApi),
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
  }, [app]);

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
        void qc.invalidateQueries({ queryKey: HOME_WORKSHOP_HELPERS_KEY });
      }
    }
  }, [rows, now, qc]);
  useEffect(() => {
    if (offer && (Date.parse(offer.until) <= now || (offer.valid && !offer.valid()))) setOffer(null);
  }, [offer, now]);

  function refusedText(out: Refused): string {
    const names = out.usedBy.map((r) => r.name).join(', ');
    return fillWords(words.refused[out.why], { max: String(WORKSHOP_HELPERS_MAX), names });
  }
  function readAgain(what: 'helpers' | 'sources' | 'both') {
    // The editor keeps a separate projection for each role without text or payloads.
    if (what !== 'sources')
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.workshop', { editor: 'helpers' }) });
    if (what !== 'helpers')
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules.workshop', { editor: 'sources' }) });
    if (what !== 'sources') void qc.invalidateQueries({ queryKey: HOME_WORKSHOP_HELPERS_KEY });
    if (what !== 'helpers') void qc.invalidateQueries({ queryKey: HOME_WORKSHOP_SOURCES_KEY });
  }

  /** One write: busy while it runs, its answer only if nothing moved on meanwhile, the list read again after. */
  async function write(
    key: string,
    input: RulesWorkshopInput,
    after: 'helpers' | 'sources',
    done: (out: Out) => void,
  ): Promise<void> {
    if (!app || busy) return;
    const id = ++turn.current;
    const valid = app.reviewSession?.() ?? null;
    setBusy(key);
    setNotice(null);
    try {
      const out = await app.call('rules.workshop', input);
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
  const checked = editor ? helperDraftSpec(editor.draft, taken) : null;
  const problems: HelperDraftProblem[] = editor?.tried && checked && !checked.ok ? checked.problems : [];

  function startNew(kind: HelperKind = 'toggle') {
    if (busy || rows.length >= WORKSHOP_HELPERS_MAX) return;
    setRemoving(null);
    setNotice(null);
    setEditor({ draft: newHelperDraft(kind), tried: false });
  }
  function startEdit(helper: string) {
    const row = rows.find((r) => r.helper === helper);
    if (busy || !row) return;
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
    const spec = helperDraftSpec(editor.draft, taken);
    if (!spec.ok) {
      setEditor({ ...editor, tried: true });
      return;
    }
    const name = spec.name;
    await write(
      'save',
      { action: 'helper.save', helper: spec.helper, revision: editor.draft.revision, name, spec: spec.spec },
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
    if (busy) return;
    setEditor(null);
    setNotice(null);
    setRemoving(helper);
  }
  async function confirmRemove() {
    const row = rows.find((r) => r.helper === removing);
    if (!row) return setRemoving(null);
    await write(
      'remove',
      { action: 'helper.remove', helper: row.helper, revision: row.revision },
      'helpers',
      () => {
        setRemoving(null);
        setNotice({ tone: 'done', text: fillWords(words.done.removed, { name: row.name }) });
      },
    );
  }

  /** Sets a helper by hand. A lost answer is asked again once with the same request, which Home answers as the first. */
  async function set(helper: string, to: HelperSetTo) {
    if (!app || busy) return;
    const id = ++turn.current;
    const request = newControlRequest();
    const input: RulesWorkshopInput = { action: 'helper.set', helper, request, to };
    setBusy(`set:${helper}`);
    setNotice(null);
    try {
      let out: Out;
      try {
        out = await app.call('rules.workshop', input);
      } catch (e) {
        if (e instanceof HomeBoxV2Error) throw e;
        out = await app.call('rules.workshop', input);
      }
      if (!mounted.current || id !== turn.current) return;
      if (out.status === 'refused') {
        setNotice({ tone: 'problem', text: refusedText(out) });
        return;
      }
      if (out.status === 'helper')
        qc.setQueryData<HelperRow[]>(HOME_WORKSHOP_HELPERS_KEY, (old) =>
          old?.map((r) => (r.helper === out.helper.helper ? out.helper : r)),
        );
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
    if (!mayPermit || busy || !row) return;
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
      {
        action: 'source.permissions.set',
        source: d.source,
        revision: d.revision,
        rules: d.rules,
        fields: d.fields,
      },
      'sources',
      () => {
        setPermissions(null);
        setNotice({ tone: 'done', text: fillWords(words.done.permissions, { name: row.name }) });
      },
    );
  }

  async function undo() {
    const o = offer;
    if (!app || !o || busy) return;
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

  const draft = editor?.draft ?? null;
  const usedNames = (row: HelperRow) => {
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
          about: payloadFieldText(f.field, words, locale),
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
