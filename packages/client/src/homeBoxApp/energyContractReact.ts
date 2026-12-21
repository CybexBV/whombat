/** Energy settings shared by phone and web. Only the paired Home session sees the contract. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeRole } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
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

export function useHomeEnergyContract(api: HomeAppApi | null, o: HomeEnergyContractOptions) {
  const { box, locale } = o;
  const today = o.today ?? homeEnergyPriceDay(Date.now());
  const words = homeEnergyPricesWords(locale).contract;
  const allowed = homeEnergyPricesSpoken(o.version) && (o.role === 'owner' || o.role === 'admin');
  const open = allowed && o.enabled !== false && o.connected && api !== null;
  const qc = useQueryClient();
  const key = homeAppQueryKey('energy.contract', { box });
  const read = useQuery({
    queryKey: key,
    queryFn: () => {
      if (!api) throw new Error('No Home session');
      return api.call('energy.contract', {});
    },
    enabled: open,
    gcTime: 0,
    staleTime: 0,
    networkMode: 'always',
    retry: false,
  });
  const settings = open && !read.error ? read.data : null;
  // A save belongs to the home, person and open editor that sent it. A late reply cannot restore a past draft.
  const visit = useMemo(() => ({ box, api, open }), [box, api, open]);
  const active = useRef<typeof visit | null>(visit);
  const pending = useRef<typeof visit | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'lost' | 'invalid' | { refused: unknown }>(
    'idle',
  );
  useEffect(() => {
    active.current = visit;
    setDraft(null);
    setState('idle');
    if (!open) qc.removeQueries({ queryKey: homeAppQueryKey('energy.contract', { box }) });
    return () => {
      if (active.current === visit) active.current = null;
    };
  }, [visit, open, qc, box]);

  const current = active.current === visit;
  const editing = current && settings ? draft : null;
  const form = settings
    ? (editing?.form ?? homeEnergyContractForm(settings, today, 'switches', locale))
    : null;
  const check = form && settings ? homeEnergyContractFromForm(form, settings.versions, locale) : null;
  const changed = !!editing && settings !== editing.base;
  const saving = current && state === 'saving';
  const dirty = editing !== null;
  const versions = settings ? homeEnergyContractRows(settings, today, locale) : [];
  const replaces =
    form && form.mode !== 'switches' && versions.some((v) => v.effectiveFrom === form.effectiveFrom.trim());
  const canEdit = () => open && active.current === visit && pending.current !== visit;

  function edit(patch: Partial<HomeEnergyContractForm>) {
    if (!settings || !form || !canEdit()) return;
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
    if (!api || !canEdit() || !dirty || changed || !check || read.isFetching) return false;
    if (!check.ok) {
      setState('invalid');
      return false;
    }
    pending.current = visit;
    setState('saving');
    try {
      // Send once, immediately. Never queue a write for when the network returns.
      const saved = await api.call('energy.contract.set', check.input);
      if (active.current !== visit) return false;
      await qc.cancelQueries({ queryKey: key });
      if (active.current !== visit) return false;
      qc.setQueryData(key, saved);
      setDraft(null);
      setState('saved');
      return true;
    } catch (error) {
      if (active.current === visit) {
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
    dirty,
    replaces: !!replaces,
    changed,
    loading: open && read.isPending,
    saving,
    saved: current && state === 'saved',
    canSave: dirty && !changed && !saving && !read.isFetching,
    field: invalid && check && !check.ok ? check.field : null,
    error: problem(),
    edit,
    begin,
    cancel,
    save,
    refresh: () => {
      if (open) void read.refetch();
    },
  };
}

export type HomeEnergyContractState = ReturnType<typeof useHomeEnergyContract>;
