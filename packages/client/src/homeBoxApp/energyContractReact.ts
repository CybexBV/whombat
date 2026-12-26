/** Energy settings shared by phone and web. Only the paired Home session sees the contract. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HOME_CONTRACT_ADVISOR_MINOR, type HomeRole } from '@whombat/home-api/v2';
import { useLayoutEffect, useRef, useState } from 'react';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import { useContractAdvisor } from './contractAdvisorReact';
import {
  type EnergyContractOutput,
  type HomeEnergyContractForm,
  type HomeEnergyContractMode,
  homeEnergyContractForm,
  homeEnergyContractFromForm,
  homeEnergyContractRows,
} from './energyContract';
import { homeEnergyPriceDay, homeEnergyPricesSpoken, homeEnergyPricesWords } from './energyPrices';
import type { HomeEnergyPricesOptions } from './energyPricesReact';
import { homeEnergyProvidersSpoken } from './energyProviders';
import { useHomeEnergyProviderEditor } from './energyProvidersReact';
import { homeAppQueryKey } from './reactBase';

export interface HomeEnergyContractOptions extends HomeEnergyPricesOptions {
  role: HomeRole | null | undefined;
  /** Closed settings need no private read. */
  enabled?: boolean;
  /** Amsterdam date from the price page's Home clock. */
  today?: string;
}

interface Draft {
  base: EnergyContractOutput;
  form: HomeEnergyContractForm;
}

let nextVisit = 0;

// The same box key and API wrapper can outlive a session or change person. A fresh private query key
// prevents even one frame of the previous contract before the next read finishes.
function useEnergyVisit(api: HomeAppApi | null, o: HomeEnergyContractOptions, allowed: boolean) {
  const { box, role } = o;
  const supported = allowed && homeEnergyProvidersSpoken(o.version);
  const ready = allowed && o.enabled !== false && o.connected && api !== null;
  const bound = ready ? api.reviewSession?.() : null;
  const open = ready && (!api.reviewSession || !!bound);
  const held = useRef<{
    box: string;
    api: HomeAppApi | null;
    role: HomeEnergyContractOptions['role'];
    open: boolean;
    supported: boolean;
    id: number;
    still: () => boolean;
  } | null>(null);
  const previous = held.current;
  if (
    previous &&
    previous.box === box &&
    previous.api === api &&
    previous.role === role &&
    previous.open === open &&
    previous.supported === supported &&
    previous.still()
  )
    return previous;
  held.current = { box, api, role, open, supported, id: ++nextVisit, still: bound ?? (() => true) };
  return held.current;
}

export function useHomeEnergyContract(api: HomeAppApi | null, o: HomeEnergyContractOptions) {
  const { box, locale } = o;
  const today = o.today ?? homeEnergyPriceDay(Date.now());
  const words = homeEnergyPricesWords(locale).contract;
  const allowed = homeEnergyPricesSpoken(o.version) && (o.role === 'owner' || o.role === 'admin');
  const visit = useEnergyVisit(api, o, allowed);
  const { open } = visit;
  const qc = useQueryClient();
  const key = homeAppQueryKey('energy.contract', { box, visit: visit.id });
  const read = useQuery({
    queryKey: key,
    queryFn: () => {
      if (!api || !visit.still()) throw new Error('No Home session');
      return api.call('energy.contract', {});
    },
    enabled: open,
    gcTime: 0,
    staleTime: 0,
    networkMode: 'always',
    retry: false,
  });
  const settings = open && !read.error ? (read.data ?? null) : null;
  // A save belongs to the home, person and open editor that sent it. A late reply cannot restore a past draft.
  const active = useRef<typeof visit | null>(visit);
  const pending = useRef<typeof visit | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'lost' | 'invalid' | { refused: unknown }>(
    'idle',
  );
  useLayoutEffect(() => {
    active.current = visit;
    setDraft(null);
    setState('idle');
    return () => {
      if (active.current === visit) active.current = null;
    };
  }, [visit]);

  const live = () => active.current === visit && visit.still();
  const current = live();
  const editing = current && settings ? draft : null;
  const form = settings
    ? (editing?.form ?? homeEnergyContractForm(settings, today, 'switches', locale))
    : null;
  const check = form && settings ? homeEnergyContractFromForm(form, settings.versions, locale) : null;
  const changed = !!editing && settings !== editing.base;
  const saving = current && state === 'saving';
  const dirty = editing !== null;
  const { provider, list } = useHomeEnergyProviderEditor(api, {
    box,
    visit: visit.id,
    today,
    locale,
    settings,
    supported: visit.supported,
    dirty,
    fetching: read.isFetching,
    active: live,
    beginManual: (date) => begin('set', date),
  });
  const advisor = useContractAdvisor(api, {
    visit: visit.id,
    today,
    locale,
    list,
    live,
    supported:
      open &&
      !!settings &&
      !dirty &&
      !provider.open &&
      o.version?.major === 2 &&
      o.version.minor >= HOME_CONTRACT_ADVISOR_MINOR,
  });
  const versions = settings
    ? homeEnergyContractRows(settings, today, locale, visit.supported ? list : undefined)
    : [];
  const replaces =
    form && form.mode !== 'switches' && versions.some((v) => v.effectiveFrom === form.effectiveFrom.trim());
  const canEdit = () => open && live() && pending.current !== visit && !provider.saving;

  function edit(patch: Partial<HomeEnergyContractForm>) {
    if (!settings || !form || !canEdit() || provider.open) return;
    setDraft((old) => {
      const next = { ...(old?.form ?? form), ...patch };
      if (!next.enabled) next.useForControl = false;
      return { base: old?.base ?? settings, form: next };
    });
    setState('idle');
  }

  /** With a date, reopen that entry. Without one, start from today's contract and keep both switch choices. */
  function begin(mode: HomeEnergyContractMode, date = today) {
    if (!settings || !form || !canEdit()) return;
    const next = homeEnergyContractForm(settings, date, mode, locale);
    setDraft((old) => ({
      base: old?.base ?? settings,
      form: {
        ...next,
        enabled: old?.form.enabled ?? settings.enabled,
        useForControl: old?.form.useForControl ?? settings.useForControl,
      },
    }));
    setState('idle');
  }

  function cancel() {
    if (!canEdit()) return;
    setDraft(null);
    setState('idle');
  }

  async function save(): Promise<boolean> {
    if (!api || !canEdit() || !dirty || changed || !check || read.isFetching || provider.open) return false;
    const cached = qc.getQueryState(key);
    if (cached?.fetchStatus !== 'idle' || cached.isInvalidated || cached.data !== settings) return false;
    if (!check.ok) {
      setState('invalid');
      return false;
    }
    pending.current = visit;
    setState('saving');
    try {
      // Send once, immediately. Never queue a write for when the network returns.
      const saved = await api.call('energy.contract.set', check.input);
      if (!live()) return false;
      await qc.cancelQueries({ queryKey: key });
      if (!live()) return false;
      qc.setQueryData(key, saved);
      setDraft(null);
      setState('saved');
      return true;
    } catch (error) {
      if (live()) {
        const refusal = homeAppError(error);
        setState(
          !refusal || refusal.code === 'unreachable' || refusal.code === 'tunnel'
            ? 'lost'
            : { refused: error },
        );
        void read.refetch();
      }
      return false;
    } finally {
      if (pending.current === visit) pending.current = null;
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('energy.providers', { box, visit: visit.id }) });
      // Even if a reply was lost, rates calculated with yesterday's settings are unsafe to show.
      void qc.resetQueries({ queryKey: homeAppQueryKey('energy.prices', { box }) });
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('energy') });
    }
  }

  const invalid = current && state === 'invalid';
  function problem() {
    if (!allowed || o.enabled === false) return null;
    if (!open) return homeEnergyPricesWords(locale).offline;
    if (read.error) return homeAppErrorText(read.error, { locale });
    if (changed) return words.changed;
    if (invalid && check && !check.ok) return check.problem;
    if (current && typeof state === 'object') return homeAppErrorText(state.refused, { locale });
    return current && state === 'lost' ? words.lost : null;
  }

  return {
    allowed,
    words,
    form,
    versions,
    provider,
    advisor,
    canEnd: versions.some((v) => v.contract || v.provider),
    dirty,
    replaces: !!replaces,
    changed,
    loading: open && read.isPending,
    saving: saving || provider.saving,
    saved: current && state === 'saved' && !provider.saved,
    canSave: dirty && !changed && !saving && !read.isFetching,
    field: invalid && check && !check.ok ? check.field : null,
    error: problem(),
    edit,
    begin(mode: HomeEnergyContractMode, date?: string) {
      if (!provider.open) begin(mode, date);
    },
    cancel,
    save,
    refresh: () => {
      if (open && live()) void read.refetch();
    },
  };
}

export type HomeEnergyContractState = ReturnType<typeof useHomeEnergyContract>;
