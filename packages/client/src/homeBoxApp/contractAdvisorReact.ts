import { ContractAdvisorOutput, ENERGY_PRICE_SOURCE, energyProviderCovers } from '@whombat/home-api/v2';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { HomeAppApi } from './api';
import { advisorInput, type Comparison, comparison, comparisonResults, type Quote } from './contractAdvisor';
import { contractAdvisorWords } from './contractAdvisorWords';
import { homeEnergyPriceDate } from './energyPrices';
import {
  type HomeEnergyProviderList,
  homeEnergyPlanRow,
  homeEnergyProviderAmounts,
  homeEnergyProviderWords,
} from './energyProviders';
import { fillWords } from './words';

interface Options {
  today: string;
  locale?: string | null | undefined;
  visit: number;
  supported: boolean;
  live: () => boolean;
  list: HomeEnergyProviderList | null;
}

type Control =
  | {
      kind: 'field';
      label: string;
      value: string;
      edit: (value: string) => void;
      input: 'date' | 'text' | 'decimal';
    }
  | { kind: 'button'; label: string; run: () => void; selected?: boolean }
  | { kind: 'note'; label: string }
  | { kind: 'link'; label: string; url: string };
type Group = { title: string; controls: Control[] };
function groups(d: Comparison, set: (next: Comparison) => void, { today, list, locale }: Options) {
  const w = contractAdvisorWords(locale);
  const p = homeEnergyProviderWords(locale);
  const result: Group[] = [];
  let controls: Control[] = [];
  const section = (title: string) => {
    controls = [];
    result.push({ title, controls });
  };
  const action = (label: string, run: () => void, selected?: boolean) =>
    controls.push({ kind: 'button', label, run, ...(selected !== undefined && { selected }) });
  const note = (label: string) => controls.push({ kind: 'note', label });
  const link = (label: string, url: string) => controls.push({ kind: 'link', label, url });
  const field = (
    label: string,
    value: string,
    edit: (v: string) => void,
    input: 'date' | 'text' | 'decimal' = 'decimal',
  ) => controls.push({ kind: 'field', label, value, edit, input });
  const number = (key: Exclude<keyof Comparison, 'offers' | 'solarOnly' | 'battery' | 'ev'>) =>
    field(
      w[key],
      d[key],
      (v) => set({ ...d, [key]: v }),
      key === 'from' || key === 'until' ? 'date' : 'decimal',
    );
  const toggle = (key: 'solarOnly' | 'battery' | 'ev') =>
    action(w[key], () => set({ ...d, [key]: !d[key] }), d[key]);
  section(w.question);
  note(w.intro);
  number('from');
  number('until');
  if (!d.from.endsWith('-01-01')) number('priorImport');
  if (d.offers.some((o) => o.plan?.exportRule === 'zonneplan')) {
    if (!d.from.endsWith('-01-01')) number('priorExport');
    toggle('solarOnly');
  }
  note(w.hint);
  const available = list?.plans.filter((plan) => energyProviderCovers(plan, today)) ?? [];
  d.offers.forEach((o, i) => {
    const choose = (q: Quote) => set({ ...d, offers: d.offers.map((old, j) => (j === i ? q : old)) });
    const edit = (patch: Quote) => choose({ ...o, ...patch });
    const amount = (key: 'supply' | 'markup' | 'monthly' | 'bonus' | 'exportCredit' | 'exportCharge') =>
      field(w[key], o[key] ?? '', (v) => {
        if (key === 'bonus') {
          const next = { ...o, bonus: v };
          delete next.eligible;
          choose(next);
        } else edit({ [key]: v });
      });
    section(i ? fillWords(w.offer, { n: String(i + 1) }) : w.first);
    if (!o.kind) {
      action(w.fixed, () => choose({ kind: 'fixed' }));
      field(w.search, o.search ?? '', (search) => edit({ search, show: 5 }), 'text');
      const matches = available.filter((plan) =>
        `${plan.supplier} ${plan.plan}`.toLowerCase().includes(o.search?.trim().toLowerCase() ?? ''),
      );
      const limit = o.show ?? 5;
      for (const plan of matches.slice(0, limit)) {
        const row = homeEnergyPlanRow(plan, locale);
        action(`${row.title} · ${row.subtitle}`, () =>
          choose({
            kind: 'catalogue',
            plan,
            revision: list?.revision ?? undefined,
            settlement: plan.settlement === 'choose' ? undefined : plan.settlement,
          }),
        );
      }
      if (limit < matches.length) action(w.more, () => edit({ show: limit + 10 }));
      if (!matches.length) note(w.none);
    } else {
      action(w.change, () => choose({}));
      const plan = o.plan;
      if (plan) {
        const row = homeEnergyPlanRow(plan, locale);
        note(`${row.title} · ${row.subtitle}`);
        link(fillWords(w.source, { day: homeEnergyPriceDate(plan.checked, locale) }), plan.source);
        if (plan.feeSource && plan.feeLicense && plan.offerDate) {
          note(fillWords(p.offerDate, { date: homeEnergyPriceDate(plan.offerDate, locale) }));
          link(p.feeCredit, plan.feeSource);
          link('energieprijzen-nl · CC BY 4.0', plan.feeLicense);
        }
        if (plan.settlement === 'choose')
          for (const settlement of ['hour', 'quarter'] as const)
            action(w[settlement], () => edit({ settlement }), o.settlement === settlement);
        if (plan.importFee === null) amount('markup');
        else
          note(
            fillWords(w.fee, {
              rate: homeEnergyProviderAmounts(locale).amount(plan.importFee, plan.importVatIncluded),
            }),
          );
      } else {
        field(w.name, o.name ?? '', (name) => edit({ name }), 'text');
        amount('supply');
      }
      amount('monthly');
      if (!plan || plan.exportRule === 'manual') {
        amount('exportCredit');
        amount('exportCharge');
      }
      amount('bonus');
      if (o.bonus?.trim() && Number(o.bonus.replace(',', '.')) > 0) {
        action(w.eligible, () => edit({ eligible: true }), o.eligible === true);
        action(w.excluded, () => edit({ eligible: false }), o.eligible === false);
      }
    }
    if (d.offers.length > 2)
      action(w.remove, () => set({ ...d, offers: d.offers.filter((_, j) => i !== j) }));
  });
  if (d.offers.length < 6) action(w.add, () => set({ ...d, offers: [...d.offers, {}] }));
  section(w.simulate);
  note(w.extra);
  toggle('battery');
  if (d.battery) {
    number('capacity');
    number('power');
    number('efficiency');
  }
  toggle('ev');
  if (d.ev) {
    number('daily');
    number('evPower');
    number('startHour');
    number('endHour');
  }
  if (d.offers.some((o) => o.plan)) {
    link(ENERGY_PRICE_SOURCE.attribution, ENERGY_PRICE_SOURCE.url);
    link(ENERGY_PRICE_SOURCE.license, ENERGY_PRICE_SOURCE.licenseUrl);
  }
  return result;
}

export function useContractAdvisor(api: HomeAppApi | null, o: Options) {
  const words = contractAdvisorWords(o.locale);
  const [draft, setDraft] = useState<Comparison | null>(null);
  const [output, setOutput] = useState<ContractAdvisorOutput | null>(null);
  const [error, setError] = useState<'invalid' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const token = useRef(0);
  const visit = useRef(o.visit);
  const close = useCallback(() => {
    token.current++;
    setDraft(null);
    setOutput(null);
    setError(null);
    setBusy(false);
  }, []);
  useLayoutEffect(() => {
    visit.current = o.supported ? o.visit : -1;
    close();
    return () => {
      token.current++;
    };
  }, [o.visit, o.supported, close]);
  const supported = o.supported && !!api;
  const open = !!draft && supported && visit.current === o.visit;
  async function run() {
    if (!draft || !api || !open || busy || !o.live()) return;
    const input = advisorInput(draft, o.today);
    if (!input) {
      setError('invalid');
      return;
    }
    const request = ++token.current;
    const active = () => token.current === request && o.live();
    setBusy(true);
    setError(null);
    try {
      const answer = ContractAdvisorOutput.parse(await api.call('energy.advisor', input));
      if (
        answer.from !== input.from ||
        answer.until !== input.until ||
        answer.results.length !== input.offers.length
      )
        throw new Error('Unexpected comparison');
      if (active()) setOutput(answer);
    } catch {
      if (active()) setError('failed');
    } finally {
      if (active()) setBusy(false);
    }
  }
  return {
    words,
    supported,
    open,
    busy,
    error: error && words[error],
    close,
    run,
    begin: () => {
      if (supported && o.live()) setDraft(comparison(o.today));
    },
    back: () => setOutput(null),
    groups:
      open && !output
        ? groups(
            draft,
            (next) => {
              if (!busy) {
                setDraft(next);
                setError(null);
              }
            },
            o,
          )
        : [],
    result: open && output ? comparisonResults(output, o.locale) : null,
  };
}
export type ContractAdvisorState = ReturnType<typeof useContractAdvisor>;
