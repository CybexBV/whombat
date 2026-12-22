/**
 * The price limit of the automation in the editor (Home API 2.60, `events.setup`), for the web and the phone. The limit
 * belongs to the automation but is saved beside it, so a new one is saved first and its limit right after: until both
 * are there the Home box doesn't run it. When the limit doesn't arrive, the editor says so and tries only that again.
 */
import { useQuery } from '@tanstack/react-query';
import { formatLocaleOf } from '@whombat/core/i18n';
import { HOME_SOURCES_SETUP_MINOR, type HomeCallOutput } from '@whombat/home-api/v2';
import { useMemo, useRef, useState } from 'react';
import type { HomeRuleForm } from '../homeBox/ruleForm';
import type { HomeEditorChoices } from '../homeBox/ruleFormChoices';
import {
  HOME_PRICE_WAYS,
  type HomePriceWay,
  homePriceChoices,
  homePriceLimit,
  homeRulePrices,
} from '../homeBox/rulePrice';
import type { HomeAppApi } from './api';
import { connectionsWords } from './connectionsSetup';
import { createSetupChange, type SetupChangeOf } from './connectionsSetupChange';
import { type SourcesHere, useReadSourcesAgain } from './connectionsSetupReact';
import { eventProblemText, eventsSetupWords } from './eventsSetup';
import { useEventsSetup } from './eventsSetupReact';
import { homeAppQueryKey } from './reactBase';

type Limits = { import: number | null; export: number | null };
const NONE: Limits = { import: null, export: null };

/** Whether the open box knows price conditions; an older one never hears of them. */
function spoken(here: SourcesHere | null) {
  const api = here?.state.phase === 'open' ? here.state.api : here?.version;
  return !!api && api.major === 2 && api.minor >= HOME_SOURCES_SETUP_MINOR;
}

/** The editor's choices with the electricity price, where this box and person have it. */
export function useRulePriceChoices(
  here: SourcesHere | null,
  base: HomeEditorChoices | null,
  locale: string | null,
) {
  const setup = useEventsSetup(here?.role === 'owner' ? here : null);
  const known = spoken(here);
  const choices = useMemo(
    () => (base && known ? homePriceChoices(base, eventsSetupWords(locale).price, setup.ready) : base),
    [base, known, locale, setup.ready],
  );
  return { choices, setup };
}

export function useRulePrice(
  here: SourcesHere | null,
  setup: ReturnType<typeof useEventsSetup>,
  rule: string | null,
  form: Pick<HomeRuleForm, 'onlyIf'>,
  locale: string | null,
) {
  const w = eventsSetupWords(locale).price;
  const used = homeRulePrices(form);
  const saved: Limits = setup.list?.prices.find((p) => p.rule === rule) ?? NONE;
  const [typed, setTyped] = useState<Partial<Record<HomePriceWay, string>>>({});
  const show = (n: number | null) =>
    n === null
      ? ''
      : new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 5 })
          .format(n)
          .replace('−', '-');
  const text = (way: HomePriceWay) => typed[way] ?? show(saved[way]);
  const may = setup.ready && !!setup.list;
  const wrong = (way: HomePriceWay) => homePriceLimit(text(way)) === null;

  // Without this the Home box never compares a price, whatever the limit.
  const app = here?.app ?? null;
  const contract = useQuery({
    queryKey: homeAppQueryKey('energy.contract', { asked: 'rule' }),
    queryFn: (): Promise<HomeCallOutput<'energy.contract'>> =>
      (app as HomeAppApi).call('energy.contract', {}),
    enabled: may && used.length > 0 && !!app,
    retry: false,
  });
  const off = contract.data && !(contract.data.enabled && contract.data.useForControl);

  const now = useRef({ app, revision: setup.list?.revision, again: () => {} });
  now.current = { app, revision: setup.list?.revision, again: useReadSourcesAgain('events.setup') };
  const [, redraw] = useState(0);
  const [change] = useState(() =>
    createSetupChange('events.setup', () => now.current.app, {
      revision: async () => {
        if (!now.current.revision) throw new Error('No revision');
        return now.current.revision;
      },
      onState: () => redraw((n) => n + 1),
      onSaved: () => now.current.again(),
    }),
  );
  /** The automation that is saved while its limit isn't yet. */
  const [waiting, setWaiting] = useState<string | null>(null);
  const state = change.state();

  function changeFor(id: string): SetupChangeOf<'events.setup'> | null {
    const limit = { ...NONE };
    for (const way of used) limit[way] = homePriceLimit(text(way));
    const had = rule === id ? saved : NONE;
    if (HOME_PRICE_WAYS.every((way) => limit[way] === had[way])) return null;
    return used.length
      ? { kind: 'price', limit: { rule: id, ...limit } }
      : { kind: 'price.remove', rule: id };
  }
  /** After the automation itself is saved. True when nothing is left to do. */
  async function save(id: string): Promise<boolean> {
    const next = may ? changeFor(id) : null;
    if (!next) return true;
    setWaiting(id);
    // An answer that got lost is asked for again, never sent as a second change.
    if (change.state().problem?.is !== 'lost') await change.preview(next);
    if (change.state().preview || change.state().problem?.is === 'lost') await change.confirm();
    const done = !!change.state().saved;
    if (done) setWaiting(null);
    return done;
  }
  return {
    may,
    text,
    set: (way: HomePriceWay, value: string) => setTyped((t) => ({ ...t, [way]: value })),
    wrong,
    /** Save waits: a condition on the price has no limit yet. */
    blocked: may && used.some(wrong),
    note: !may ? w.owner : off ? w.contract : null,
    busy: !!state.busy,
    save,
    waiting,
    /** What went wrong with the limit, once the automation was saved. */
    failed:
      waiting && state.problem ? eventProblemText(state.problem, eventsSetupWords(locale), locale) : null,
    again:
      state.problem?.is === 'lost' ? connectionsWords(locale).lostTry : connectionsWords(locale).access.retry,
    words: w,
  };
}
export type RulePrice = ReturnType<typeof useRulePrice>;
