/** A supplier edit is private to one open contract editor and its sealed session. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Day,
  ENERGY_CONTRACT_VERSIONS_MAX,
  type EnergyContractOutput,
  type EnergyProviderSelection,
  EnergyProviderSetOutput,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import { homeEnergyContractOn } from './energyContract';
import { homeEnergyPricesWords } from './energyPrices';
import {
  type HomeEnergyProviderDraft,
  type HomeEnergyProviderField,
  homeEnergyProviderDraft,
} from './energyProviderForm';
import {
  type HomeEnergyProviderList,
  homeEnergyProviderListView,
  homeEnergyProviderWords,
  homeEnergySavedPlan,
  readHomeEnergyProviders,
} from './energyProviders';
import { homeEnergyProviderView } from './energyProviderView';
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

export function useHomeEnergyProviderEditor(api: HomeAppApi | null, o: Options) {
  const { box, visit, today, locale, settings, supported } = o;
  const words = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const qc = useQueryClient();
  const [editor, setEditor] = useState<Editor | null>(null);
  const latest = useRef<Editor | null>(null);
  const pending = useRef<number | null>(null);
  const [result, setResult] = useState<'idle' | 'saving' | 'saved' | 'lost' | { refused: unknown }>('idle');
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
  const replaces = !!settings?.versions.some((v) => v.effectiveFrom === day);
  const valid = Day.safeParse(day).success;
  const dateError = !valid
    ? c.badDate
    : settings && !replaces && settings.versions.length >= ENERGY_CONTRACT_VERSIONS_MAX
      ? c.full
      : null;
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
  const options = useMemo(
    () => (list ? homeEnergyProviderListView(list, search, locale) : null),
    [list, search, locale],
  );
  const picked = open ? editor.picked : null;
  const stale = !!picked && (list !== picked.list || settings !== picked.settings);
  const view = useMemo(
    () => (picked && !stale ? homeEnergyProviderView(picked.draft, editor?.advanced ?? false, locale) : null),
    [picked, stale, editor?.advanced, locale],
  );
  const saving = open && result === 'saving';
  const reviewing = !!(view && editor?.review);
  const busy = saving || o.fetching || read.isFetching;
  const canBegin = available && !open && !o.dirty && !o.fetching;
  const canManual = open && !dateError && !reviewing && !saving;
  const canReview = open && !!view?.selection && !!view.preview && !reviewing && !dateError && !busy;
  const canConfirm = reviewing && !dateError && !busy;
  const current = () => o.active() && pending.current !== visit && latest.current === editor;

  // React Query can receive a settings change between the last render and a button press.
  function unchanged() {
    return (
      current() &&
      [key, contractKey].every((k) => {
        const state = qc.getQueryState(k);
        return state?.status === 'success' && !state.isInvalidated && state.fetchStatus === 'idle';
      }) &&
      qc.getQueryData(key) === list &&
      qc.getQueryData(contractKey) === settings
    );
  }

  const replace = useCallback((next: Editor | null) => {
    latest.current = next;
    setEditor(next);
    setResult('idle');
  }, []);

  // Resolve only the requested historical entry. A null manual slot alone can't tell us whether it ended.
  useEffect(() => {
    if (!editor?.restore || !list || !settings || latest.current !== editor) return;
    const saved = homeEnergySavedPlan(list);
    const draft = saved && homeEnergyProviderDraft(list, saved.plan.id, locale);
    replace({ ...editor, restore: false, picked: draft ? { draft, list, settings } : null });
  }, [editor, list, settings, locale, replace]);

  function select(id: string) {
    if (!open || !editor || !list || !settings || reviewing || !unchanged()) return;
    const draft = homeEnergyProviderDraft(list, id, locale);
    if (!draft) return;
    replace({ ...browse(date), search, picked: { draft, list, settings } });
  }

  function change(key: HomeEnergyProviderField['key'], value: string | boolean) {
    if (!editor || !picked || reviewing || !current()) return;
    const field = view?.fields.find((f) => f.key === key);
    if (
      !field ||
      typeof field.value !== typeof value ||
      (field.kind === 'choice' && !field.options.some((option) => option.value === value))
    )
      return;
    const draft = { ...picked.draft, form: { ...picked.draft.form, [key]: value } };
    replace({ ...editor, picked: { ...picked, draft } });
  }

  async function confirm(): Promise<boolean> {
    if (!api || !editor?.review || !canConfirm || !unchanged()) return false;
    pending.current = visit;
    setResult('saving');
    try {
      const answer = EnergyProviderSetOutput.parse(
        await api.call('energy.provider.set', {
          confirmed: true,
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
        replace(browse(day));
        const code = homeAppError(error)?.code;
        setResult(!code || code === 'unreachable' || code === 'tunnel' ? 'lost' : { refused: error });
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
    if (stale) return words.changed;
    if (result === 'lost') return c.lost;
    if (typeof result === 'object')
      return homeAppError(result.refused)?.code === 'invalid_input'
        ? words.changed
        : homeAppErrorText(result.refused, { locale });
    return null;
  }

  const slot = list && settings ? homeEnergyContractOn(settings, day) : null;
  const provider = {
    words,
    supported,
    open,
    date,
    dateError: open ? dateError : null,
    replaces,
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
    current: options?.current ?? (open && slot?.contract === null ? c.ended : null),
    results: options?.results ?? [],
    empty: options?.empty ?? null,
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
    cancel() {
      if (open && current()) replace(null);
    },
    setDate(date: string) {
      if (open && !reviewing && current()) replace(browse(date));
    },
    setSearch(search: string) {
      if (open && !reviewing && current()) replace({ ...browse(date), search });
    },
    select,
    clear() {
      if (open && !reviewing && current()) replace({ ...browse(date), search });
    },
    manual() {
      if (!canManual || !current()) return;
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
