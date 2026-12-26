import { formatLocaleOf } from '@whombat/core/i18n';
import {
  ContractAdvisorInput,
  type ContractAdvisorOutput,
  type EnergyProviderPlan,
} from '@whombat/home-api/v2';
import { contractAdvisorWords } from './contractAdvisorWords';
import { homeShiftDay } from './energy';
import { fillWords } from './words';

export type Quote = {
  kind?: 'fixed' | 'catalogue';
  plan?: EnergyProviderPlan;
  revision?: number;
  settlement?: 'quarter' | 'hour';
  eligible?: boolean;
  search?: string;
  show?: number;
} & Partial<
  Record<'name' | 'supply' | 'markup' | 'monthly' | 'bonus' | 'exportCredit' | 'exportCharge', string>
>;
export interface Comparison {
  offers: Quote[];
  from: string;
  until: string;
  priorImport: string;
  priorExport: string;
  solarOnly: boolean;
  battery: boolean;
  capacity: string;
  power: string;
  efficiency: string;
  ev: boolean;
  daily: string;
  evPower: string;
  startHour: string;
  endHour: string;
}

export function comparison(today: string): Comparison {
  const until = homeShiftDay(today, -1);
  const from = homeShiftDay(today, -7);
  return {
    offers: [{}, {}],
    from: from.slice(0, 4) === until.slice(0, 4) ? from : `${until.slice(0, 4)}-01-01`,
    until,
    priorImport: '',
    priorExport: '',
    solarOnly: false,
    battery: false,
    capacity: '',
    power: '',
    efficiency: '',
    ev: false,
    daily: '',
    evPower: '',
    startHour: '',
    endHour: '',
  };
}

function numberOf(raw?: string) {
  const value = raw?.trim().replace(',', '.');
  if (!value) return undefined;
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : Number.NaN;
}

export function advisorInput(d: Comparison, today: string) {
  if (d.until >= today || d.from < '2000-01-01') return null;
  const solar = d.offers.some((o) => o.plan?.exportRule === 'zonneplan');
  const opening = !d.from.endsWith('-01-01');
  const parsed = ContractAdvisorInput.safeParse({
    from: d.from,
    until: d.until,
    priorImport: opening ? numberOf(d.priorImport) : undefined,
    priorExport: opening && solar ? numberOf(d.priorExport) : undefined,
    solarOnly: solar && d.solarOnly ? true : undefined,
    battery: d.battery
      ? { capacity: numberOf(d.capacity), power: numberOf(d.power), efficiency: numberOf(d.efficiency) }
      : undefined,
    ev: d.ev
      ? {
          daily: numberOf(d.daily),
          power: numberOf(d.evPower),
          startHour: numberOf(d.startHour),
          endHour: numberOf(d.endHour),
        }
      : undefined,
    offers: d.offers.map((o) => {
      const bonus = numberOf(o.bonus);
      return {
        terms:
          o.kind === 'catalogue'
            ? {
                kind: o.kind,
                id: o.plan?.id,
                revision: o.revision,
                settlement: o.settlement,
                markup: numberOf(o.markup),
              }
            : { kind: o.kind, name: o.name, supply: numberOf(o.supply) },
        monthly: numberOf(o.monthly),
        bonus: bonus === undefined ? undefined : { amount: bonus, eligible: o.eligible },
        exportCredit: numberOf(o.exportCredit),
        exportCharge: numberOf(o.exportCharge),
      };
    }),
  });
  return parsed.success ? parsed.data : null;
}

export function comparisonResults(data: ContractAdvisorOutput, locale?: string | null) {
  const w = contractAdvisorWords(locale);
  const currency = new Intl.NumberFormat(formatLocaleOf(locale), { style: 'currency', currency: 'EUR' });
  const amount = new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 2 });
  const money = (x: number) => currency.format(Math.abs(x) < 0.005 ? 0 : x);
  const cents = (x: number) => Math.round(x * 100);
  type Scenario = ContractAdvisorOutput['results'][number]['measured'];
  function difference(s: Scenario, against: Scenario | undefined, name: string) {
    if (!s.bill || !against?.bill) return '';
    const delta = cents(s.bill.total) - cents(against.bill.total);
    return fillWords(delta < 0 ? w.saving : delta > 0 ? w.extraCost : w.equal, {
      value: money(Math.abs(delta) / 100),
      name,
    });
  }
  const first = data.results[0];
  function explanation(s: Scenario) {
    const reference = first?.measured.bill;
    const b = s.bill;
    if (!b || !reference || cents(reference.total) <= cents(b.total)) return '';
    const parts = [
      { part: w.buy, delta: reference.supply - b.supply },
      { part: w.vat, delta: reference.vat - b.vat },
      { part: w.fixedCost, delta: reference.monthly - b.monthly },
      { part: w.feePaid, delta: reference.exportCharge - b.exportCharge },
      { part: w.sold, delta: b.exportCredit - reference.exportCredit },
      { part: w.paid, delta: b.bonus - reference.bonus },
    ];
    const best = parts.reduce((a, b) => (a.delta >= b.delta ? a : b));
    return cents(best.delta) > 0 ? fillWords(w.driver, { part: best.part, value: money(best.delta) }) : '';
  }
  const rows = data.results
    .map((r, index) => {
      const b = r.measured.bill;
      const label = `${fillWords(w.offer, { n: String(index + 1) })} · ${r.name}`;
      const details = b
        ? [
            [w.imported, `${amount.format(b.imported)} kWh`],
            [w.exported, `${amount.format(b.exported)} kWh`],
            [w.buy, money(b.supply)],
            [w.tax, money(b.tax)],
            [w.vat, money(b.vat)],
            [w.fixedCost, money(b.monthly)],
            [w.feePaid, money(b.exportCharge)],
            [w.sold, money(-b.exportCredit)],
            [w.paid, money(-b.bonus)],
          ].map(([label, value]) => `${label} · ${value}`)
        : r.measured.issues.map((i) => w.missing[i]);
      const simulations: string[] = [];
      function simulation(title: string, s?: Scenario, note?: string) {
        if (!s) return;
        simulations.push(
          [title, s.bill ? money(s.bill.total) : s.issues.map((i) => w.missing[i]).join(' '), note]
            .filter(Boolean)
            .join(' · '),
        );
      }
      simulation(w.storage, r.battery, r.battery && difference(r.battery, r.measured, w.measured));
      simulation(
        w.batteryGrid,
        r.batteryGrid,
        r.batteryGrid && difference(r.batteryGrid, r.measured, w.measured),
      );
      simulation(w.immediate, r.evImmediate);
      simulation(w.smart, r.evSmart, r.evSmart && difference(r.evSmart, r.evImmediate, w.immediate));
      return {
        index,
        label,
        total: b ? money(b.total) : null,
        cost: b ? cents(b.total) : Infinity,
        details,
        simulations,
        explanation: explanation(r.measured),
        savings: index && first ? difference(r.measured, first.measured, first.name) : '',
      };
    })
    .sort((a, b) => a.cost - b.cost);
  const [best, second] = rows;
  const summary =
    !best?.total || !second?.total
      ? w.insufficient
      : best.cost === second.cost
        ? w.tie
        : fillWords(w.cheapest, { name: best.label });
  const coverage = fillWords(w.coverage, {
    measured: String(data.measured),
    expected: String(data.expected),
    priced: String(data.priced),
  });
  return {
    summary,
    rows,
    coverage,
    provisional: data.unconfirmedBand,
    period: `${data.from} – ${data.until}`,
  };
}
