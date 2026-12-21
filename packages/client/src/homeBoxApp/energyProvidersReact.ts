/** A supplier edit is private to one open contract editor and its sealed session. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Day,
  ENERGY_CONTRACT_VERSIONS_MAX,
  type EnergyContractOutput,
  type EnergyProviderSelection,
  EnergyProviderSetOutput,
  EnergyProvidersOutput,
  energyProvidersAnswer,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import { homeShiftDay } from './energy';
import { HOME_ENERGY_NEXT_PLAN_DAYS, homeEnergyContractOn, homeEnergyNextPlan } from './energyContract';
import { homeEnergyPricesWords } from './energyPrices';
import {
  type HomeEnergyProviderDraft,
  type HomeEnergyProviderField,
  homeEnergyProviderDraft,
} from './energyProviderForm';
import {
  type HomeEnergyProviderList,
  homeEnergyProviderEnd,
  homeEnergyProviderListView,
  homeEnergyProviderWords,
  homeEnergySavedPlan,
  readHomeEnergyProviders,
} from './energyProviders';
import { homeEnergyProviderView, homeEnergySavedRates } from './energyProviderView';
import { homeAppQueryKey } from './reactBase';

interface Options {
  box: string;
  visit: number;
  supported: boolean;
  today: string;
  locale?: string | null;
  settings: EnergyContractOutput | null;
  dirty: boolean;
  fetching: boolean;
  active: () => boolean;
  beginManual: (date: string) => void;
}

interface Editor {
  date: string;
  search: string;
  continuation?: { supplier: string; effectiveFrom: string; planUntil: string | null };
  restore: boolean;
  advanced: boolean;
  picked: {
    draft: HomeEnergyProviderDraft;
    list: HomeEnergyProviderList;
    settings: EnergyContractOutput;
  } | null;
  review: EnergyProviderSelection | null;
}

function browse(date: string, restore = false): Editor {
  return { date, search: '', restore, advanced: false, picked: null, review: null };
}

// A null version can be a future supplier or a scheduled end. The first page carries the full
// saved selection. Reuse today's complete catalogue only when the two revisions agree.
function useUpcomingPlan(api: HomeAppApi | null, o: Options, list: HomeEnergyProviderList | null) {
  const { box, visit, today, settings, locale } = o;
  const through = list?.plans.length ? homeShiftDay(today, HOME_ENERGY_NEXT_PLAN_DAYS) : null;
  const day =
    through &&
    settings?.versions.find((v) => !v.contract && v.effectiveFrom > today && v.effectiveFrom <= through)
      ?.effectiveFrom;
  const read = useQuery({
    queryKey: homeAppQueryKey('energy.providers', { box, visit, day, selectionOnly: true }),
    queryFn: async () => {
      if (!api || !day || !o.active()) throw new Error('No Home session');
      const page = EnergyProvidersOutput.parse(await api.call('energy.providers', { day }));
      if (!o.active() || !energyProvidersAnswer({ day }, page)) throw new Error('Unexpected supplier page');
      return { revision: page.revision, selection: page.selection };
    },
    enabled: !!day,
    gcTime: 0,
    staleTime: 0,
    networkMode: 'always',
    retry: false,
  });
  if (!list || !settings || !day || read.isFetching || read.error || read.data?.revision !== list.revision)
    return null;
  return homeEnergyNextPlan(
    settings,
    {
      selection: read.data.selection,
      plans: list.plans,
      taxes: list.taxes,
    },
    today,
    locale,
  );
}

export function useHomeEnergyProviderEditor(api: HomeAppApi | null, o: Options) {
  const { box, visit, today, locale, settings, supported } = o;
  const words = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const qc = useQueryClient();
  const [editor, setEditor] = useState<Editor | null>(null);
  const latest = useRef<Editor | null>(null);
  const pending = useRef<number | null>(null);
  const [result, setResult] = useState<
    'idle' | 'saving' | 'saved' | 'lost' | 'changed' | { refused: unknown }
  >('idle');
  useLayoutEffect(() => {
    if (pending.current !== visit) pending.current = null;
    latest.current = null;
    setEditor(null);
    setResult('idle');
  }, [visit]);
  useEffect(() => {
    if (o.dirty) setResult('idle');
  }, [o.dirty]);
  const available = !!(supported && settings && api);
  const open = available && !!editor;
  const date = open ? editor.date : today;
  const day = date.trim();
  const search = open ? editor.search : '';
  const continuation = open ? editor.continuation : undefined;
  const supplier = search === continuation?.supplier ? search : undefined;
  const replaces = !!settings?.versions.some((v) => v.effectiveFrom === day);
  const scheduled = settings?.versions.find((v) => v.effectiveFrom > day)?.effectiveFrom ?? null;
  const valid = Day.safeParse(day).success;
  const key = homeAppQueryKey('energy.providers', { box, visit, day });
  const contractKey = homeAppQueryKey('energy.contract', { box, visit });
  const read = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => {
      if (!api) throw new Error('No Home session');
      return readHomeEnergyProviders(api, day, () => !signal.aborted && o.active());
    },
    enabled: available && valid,
    gcTime: 0,
    staleTime: 0,
    networkMode: 'always',
    retry: false,
  });
  const list = available && valid && !read.error ? (read.data ?? null) : null;
  const slot = settings && valid ? homeEnergyContractOn(settings, day) : null;
  const followUp = useMemo(
    () => (settings && list ? homeEnergyNextPlan(settings, list, today, locale) : null),
    [settings, list, today, locale],
  );
  // A change can arrive while opening the next date. Never turn this shortcut into a replacement.
  const occupied =
    continuation &&
    (slot?.contract !== null ||
      slot.effectiveFrom !== continuation.effectiveFrom ||
      (list && list.selection?.effectiveFrom !== continuation.effectiveFrom));
  const changed =
    continuation &&
    list &&
    (followUp?.date !== day ||
      followUp.supplier !== continuation.supplier ||
      followUp.planUntil !== continuation.planUntil);
  const blocked = occupied || changed;
  const dateError = !valid
    ? c.badDate
    : occupied
      ? words.alreadyScheduled
      : settings && !replaces && settings.versions.length >= ENERGY_CONTRACT_VERSIONS_MAX
        ? c.full
        : changed
          ? words.changed
          : null;
  const options = useMemo(
    () => (list ? homeEnergyProviderListView(list, search, locale, supplier) : null),
    [list, search, locale, supplier],
  );
  const picked = open ? editor.picked : null;
  const stale =
    !!picked && (list !== picked.list || settings !== picked.settings || picked.draft.today !== today);
  const view = useMemo(
    () =>
      picked && !stale
        ? homeEnergyProviderView(picked.draft, editor?.advanced ?? false, locale, !!editor?.review)
        : null,
    [picked, stale, editor?.advanced, locale, editor?.review],
  );
  const saving = open && result === 'saving';
  const reviewing = !!(view && editor?.review);
  const busy = saving || o.fetching || read.isFetching;
  const canBegin = available && !open && !o.dirty && !o.fetching;
  const canManual = open && !dateError && !reviewing && !saving && (!continuation || !!list);
  const canReview = open && !!view?.selection && !!view.preview && !reviewing && !dateError && !busy;
  const canConfirm = reviewing && !dateError && !busy;
  const current = () => o.active() && pending.current !== visit && latest.current === editor;

  // React Query can receive a settings change between the last render and a button press.
  function cacheMatches() {
    return (
      [key, contractKey].every((k) => {
        const state = qc.getQueryState(k);
        return state?.status === 'success' && !state.isInvalidated && state.fetchStatus === 'idle';
      }) &&
      qc.getQueryData(key) === list &&
      qc.getQueryData(contractKey) === settings
    );
  }
  const unchanged = () => current() && cacheMatches();

  const replace = useCallback((next: Editor | null) => {
    latest.current = next;
    setEditor(next);
    setResult('idle');
  }, []);

  // Resolve only the requested historical entry. A null manual slot alone can't tell us whether it ended.
  useEffect(() => {
    if (!editor?.restore || !list || !settings || latest.current !== editor || read.isFetching || o.fetching)
      return;
    const saved = homeEnergySavedPlan(list);
    const draft = saved && homeEnergyProviderDraft(list, saved.plan.id, locale, today, scheduled);
    replace({ ...editor, restore: false, picked: draft ? { draft, list, settings } : null });
  }, [editor, list, settings, locale, today, scheduled, replace, read.isFetching, o.fetching]);

  function select(id: string) {
    if (!open || !editor || !list || !settings || reviewing || !unchanged()) return;
    if (blocked || !options?.results.some((plan) => plan.id === id)) return;
    const draft = homeEnergyProviderDraft(list, id, locale, today, scheduled);
    if (!draft) return;
    replace({ ...browse(date), search, continuation, picked: { draft, list, settings } });
  }

  function change(key: HomeEnergyProviderField['key'], value: string | boolean) {
    if (!editor || !picked || reviewing || !current()) return;
    const field = view?.fields.find((f) => f.key === key);
    if (
      !field ||
      field.value === value ||
      typeof field.value !== typeof value ||
      (field.kind === 'choice' && !field.options.some((option) => option.value === value))
    )
      return;
    const draft = { ...picked.draft, form: { ...picked.draft.form, [key]: value } };
    if (key === 'customImport' || key === 'importMarkupPerKwh') draft.form.checkedOffer = false;
    if (key === 'solar' || key === 'battery') draft.form.maxExportKw = '';
    replace({ ...editor, picked: { ...picked, draft } });
  }

  async function confirm(): Promise<boolean> {
    if (!api || !editor?.review || !canConfirm || !unchanged()) return false;
    pending.current = visit;
    setResult('saving');
    let sent = false;
    try {
      // Check the schedule again just before adding a follow-up, even if a live message is delayed.
      if (continuation) {
        const fresh = await api.call('energy.contract', {});
        if (!o.active()) return false;
        if (!cacheMatches() || JSON.stringify(fresh.versions) !== JSON.stringify(settings?.versions)) {
          replace({ ...browse(day), continuation, search });
          setResult('changed');
          return false;
        }
      }
      sent = true;
      const answer = EnergyProviderSetOutput.parse(
        await api.call('energy.provider.set', {
          confirmed: true,
          ...(!replaces ? { requireEmptyDate: true as const } : {}),
          selection: editor.review,
        }),
      );
      if (!o.active()) return false;
      if (JSON.stringify(answer.selection) !== JSON.stringify(editor.review))
        throw new Error('Different terms');
      replace(null);
      setResult('saved');
      return true;
    } catch (error) {
      if (o.active()) {
        // A lost reply might have committed. Start again from a read, never resend this review.
        replace({ ...browse(day), continuation, search });
        const code = homeAppError(error)?.code;
        setResult(
          sent && (!code || code === 'unreachable' || code === 'tunnel') ? 'lost' : { refused: error },
        );
      }
      return false;
    } finally {
      if (pending.current === visit) pending.current = null;
      void qc.invalidateQueries({ queryKey: contractKey });
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('energy.providers', { box, visit }) });
      void qc.resetQueries({ queryKey: homeAppQueryKey('energy.prices', { box }) });
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('energy') });
    }
  }

  function error() {
    if (!available) return null;
    if (read.error) return homeAppErrorText(read.error, { locale });
    if (stale || result === 'changed') return words.changed;
    if (result === 'lost') return c.lost;
    if (typeof result === 'object')
      return homeAppError(result.refused)?.code === 'invalid_input'
        ? words.changed
        : homeAppErrorText(result.refused, { locale });
    return null;
  }

  const activeNext = open ? null : followUp;
  const upcomingNext = useUpcomingPlan(api, o, !open && !activeNext ? list : null);
  const next = busy ? null : (activeNext ?? upcomingNext);
  const saved = list?.selection;
  const currentRates = [
    options?.current,
    saved && !open && list.appliedTax
      ? homeEnergyProviderEnd(
          { plan: saved.plan, tax: list.appliedTax },
          saved.autoTax,
          list.taxes,
          scheduled,
          locale,
        )
      : null,
    open && list && saved?.effectiveFrom === day && !homeEnergySavedPlan(list)
      ? homeEnergySavedRates(saved, locale)
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const provider = {
    words,
    supported,
    open,
    date,
    dateError: open ? dateError : null,
    replaces: replaces && !blocked,
    search,
    saving,
    reviewing,
    canBegin,
    canManual,
    canReview,
    canConfirm,
    saved: available && !o.dirty && result === 'saved',
    loading: available && valid && read.isFetching,
    error: error(),
    status: options?.status ?? null,
    current: currentRates || (open && list && slot?.contract === null ? c.ended : null),
    nextPlan: next?.label ?? null,
    results: blocked ? [] : (options?.results ?? []),
    empty: blocked ? null : (options?.empty ?? null),
    selected: view?.selected ?? null,
    summary: view?.summary ?? '',
    details: view?.details ?? [],
    sources: view?.sources ?? [],
    notes: view?.notes ?? [],
    preview: view?.preview ?? null,
    fields: view?.fields ?? [],
    problem: view?.problem ?? null,
    advanced: open && editor.advanced,
    hasAdvanced: view?.hasAdvanced ?? false,
    begin(date?: string) {
      if (canBegin && current()) replace(browse(date ?? today, date !== undefined));
    },
    beginNext() {
      if (next && canBegin && unchanged())
        replace({ ...browse(next.date), search: next.supplier, continuation: next });
    },
    cancel() {
      if (open && current()) replace(null);
    },
    setDate(date: string) {
      if (open && !reviewing && current() && date !== editor.date) replace(browse(date));
    },
    setSearch(search: string) {
      if (open && !reviewing && current()) replace({ ...browse(date), search, continuation });
    },
    select,
    clear() {
      if (open && !reviewing && current()) replace({ ...browse(date), search, continuation });
    },
    manual() {
      if (!canManual || !current() || (continuation && !unchanged())) return;
      replace(null);
      o.beginManual(day);
    },
    change,
    toggleAdvanced() {
      if (open && !reviewing && current()) replace({ ...editor, advanced: !editor.advanced });
    },
    review() {
      if (editor && canReview && view?.selection && unchanged())
        replace({ ...editor, review: view.selection });
    },
    back() {
      if (editor && reviewing && current()) replace({ ...editor, review: null });
    },
    confirm,
    refresh() {
      if (available && valid && current()) void read.refetch();
    },
  };
  return { provider, list };
}

export type HomeEnergyProviderState = ReturnType<typeof useHomeEnergyProviderEditor>['provider'];
