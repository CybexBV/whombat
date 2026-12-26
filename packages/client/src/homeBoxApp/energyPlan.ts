/** The forecast on both Energy screens. A period says what Home expects, never what actually ran. */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { HomeEnergyPeriod, HomeEnergyPlan } from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ENERGY_PLAN_WORDS } from '../i18n/messages/homeEnergyPlan';
import { homeEnergyCost } from './energy';
import { HOME_PRICE_QUARTER_MS } from './energyPrices';
import { energyPower } from './energySetup';
import { fillWords } from './words';

export const homeEnergyPlanWords = (locale?: string | null) => clientTree(locale, HOME_ENERGY_PLAN_WORDS);

/** Compare the cents people see. Negative totals are credits and a more expensive plan stays more expensive. */
function costs(plan: HomeEnergyPlan, locale?: string | null) {
  const w = homeEnergyPlanWords(locale);
  const { baselineEur, plannedEur } = plan;
  const delta =
    plannedEur === null || baselineEur === null
      ? null
      : Math.round(plannedEur * 100) - Math.round(baselineEur * 100);
  return {
    planned: plannedEur === null ? w.unknown : homeEnergyCost(plannedEur, locale),
    baseline: baselineEur === null ? w.unknown : homeEnergyCost(baselineEur, locale),
    higher: delta !== null && delta > 0,
    difference:
      delta === null
        ? w.noComparison
        : delta === 0
          ? w.same
          : fillWords(delta < 0 ? w.less : w.more, { amount: homeEnergyCost(Math.abs(delta) / 100, locale) }),
  };
}

/** Other equipment may run at the same time. Join touching slots only if every fact in the row stays true. */
function grouped(periods: HomeEnergyPeriod[]) {
  const rows: HomeEnergyPeriod[] = [];
  const last = new Map<HomeEnergyPeriod['kind'], HomeEnergyPeriod>();
  for (const p of [...periods].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const prev = last.get(p.kind);
    if (
      prev &&
      Date.parse(prev.end) === Date.parse(p.start) &&
      prev.action === p.action &&
      prev.powerW === p.powerW &&
      prev.reason === p.reason
    ) {
      prev.end = p.end;
    } else {
      const row = { ...p };
      rows.push(row);
      last.set(row.kind, row);
    }
  }
  return rows;
}

function clock(o: HomeViewOptions) {
  const locale = formatLocaleOf(o.locale);
  // A missing or unrecognised home zone must never silently turn into the phone's clock while travelling.
  let timeZone = o.timeZone ?? 'UTC';
  try {
    new Intl.DateTimeFormat(locale, { timeZone });
  } catch {
    timeZone = 'UTC';
  }
  const date = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const timeOptions = { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  const time = new Intl.DateTimeFormat(locale, timeOptions);
  // Some phone runtimes only support named zones.
  let zoned: Intl.DateTimeFormat;
  try {
    zoned = new Intl.DateTimeFormat(locale, { ...timeOptions, timeZoneName: 'shortOffset' });
  } catch {
    zoned = new Intl.DateTimeFormat(locale, { ...timeOptions, timeZoneName: 'short' });
  }
  const hour = 3_600_000;
  // When clocks go back, either occurrence of a repeated hour needs its offset, even in a short plan.
  const at = (ms: number) => {
    const label = time.format(ms);
    const repeated = [hour, hour / 2, 2 * hour].some(
      (shift) => time.format(ms - shift) === label || time.format(ms + shift) === label,
    );
    return repeated ? zoned.format(ms) : label;
  };
  const day = (iso: string) => date.format(Date.parse(iso));
  const stamp = (iso: string) => `${day(iso)} ${at(Date.parse(iso))}`;
  const range = (start: string, end: string) =>
    `${at(Date.parse(start))} – ${day(start) === day(end) ? at(Date.parse(end)) : stamp(end)}`;
  return { timeZone, day, stamp, range };
}

/** Prices and available equipment can change each quarter, even when the horizon is much longer. */
export function homeEnergyPlanTiming(plan: HomeEnergyPlan, now: number) {
  const asOf = Date.parse(plan.asOf);
  const until = plan.until ? Date.parse(plan.until) : Infinity;
  const staleAt = asOf + HOME_PRICE_QUARTER_MS;
  const ended = now >= until;
  const stale = now >= staleAt || asOf > now + 60_000;
  return { ended, stale, next: Math.min(now < staleAt ? staleAt : Infinity, until) };
}

export function homeEnergyPlanView(plan: HomeEnergyPlan, o: HomeViewOptions = {}) {
  const w = homeEnergyPlanWords(o.locale);
  const { timeZone, day, stamp, range } = clock(o);
  const unavailable = plan.state === 'unavailable';
  const horizon = plan.until
    ? `${day(plan.asOf)} ${range(plan.asOf, plan.until)}`
    : [fillWords(w.asOf, { time: stamp(plan.asOf) }), unavailable ? null : w.noEnd]
        .filter(Boolean)
        .join(' · ');
  const periods = unavailable ? [] : grouped(plan.periods);
  const rows = periods.map((p, index) => {
    const previous = periods[index - 1];
    return {
      key: `${p.kind}-${p.start}-${index}`,
      day: previous && day(previous.start) === day(p.start) ? null : day(p.start),
      range: range(p.start, p.end),
      kind: p.kind,
      title: `${w.kind[p.kind]} · ${w.action[p.action]}`,
      power: p.powerW === null ? null : energyPower(p.powerW, o.locale),
      reason: p.reason,
    };
  });
  return {
    state: plan.state,
    horizon: `${horizon} · ${timeZone}`,
    costs: unavailable ? null : costs(plan, o.locale),
    reasons: [...new Set(plan.reasons)],
    rows,
  };
}
