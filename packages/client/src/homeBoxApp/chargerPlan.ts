/**
 * The Plan tab in words: how much, ready by when, and what the energy manager would do with that. The hours and the
 * costs are the Home box's own (`charger.plan`); here they only become sentences. Where Home doesn't steer the
 * charger they are advice, and no sentence says that Home will start anything.
 */
import { CHARGER_GOAL_KWH_MAX } from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { chargerHoursText } from './chargerCharts';
import {
  type ChargerFigure,
  type ChargerGoal,
  type ChargerPlan,
  chargerGoalKwh,
  chargerKw,
  chargerKwh,
  chargerPlanDone,
  chargerText,
  homeChargerWords,
} from './chargerView';
import { homeEnergyCost } from './energy';
import { fillWords } from './words';

/** What the steppers start from until someone set a goal. */
export const CHARGER_FIRST_GOAL: ChargerGoal = { kWh: 20, readyBy: '07:00' };

const AMOUNT_STEP = 5;
const READY_STEP_MINUTES = 30;

/** A bit more or less, on whole fives. Null at the end of the range. */
export function chargerAmountStep(kWh: number, by: -1 | 1): number | null {
  const next =
    by > 0
      ? (Math.floor(kWh / AMOUNT_STEP + 1e-9) + 1) * AMOUNT_STEP
      : (Math.ceil(kWh / AMOUNT_STEP - 1e-9) - 1) * AMOUNT_STEP;
  return next < AMOUNT_STEP || next > CHARGER_GOAL_KWH_MAX ? null : next;
}

/** Half an hour earlier or later, on whole halves, around the clock. */
export function chargerReadyStep(readyBy: string, by: -1 | 1): string {
  const [h = 0, m = 0] = readyBy.split(':').map(Number);
  const at = (h * 60 + m) / READY_STEP_MINUTES;
  const day = (24 * 60) / READY_STEP_MINUTES;
  const next = ((by > 0 ? Math.floor(at + 1e-9) + 1 : Math.ceil(at - 1e-9) - 1) + day) % day;
  const minutes = next * READY_STEP_MINUTES;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export const chargerSameGoal = (a: ChargerGoal | null, b: ChargerGoal | null): boolean =>
  a?.kWh === b?.kWh && a?.readyBy === b?.readyBy;

export interface ChargerPlanWords {
  readyBy: string;
  /** today or tomorrow. */
  day: string;
  amount: ChargerFigure;
  /** How long that takes, or how much of it is in the car already. */
  amountSub: string | null;
  sum: { tone: 'ok' | 'warn' | 'plain'; text: string } | null;
}

/** `advice`: nobody but the reader will start this charge. */
export function chargerPlanWords(
  goal: ChargerGoal,
  plan: ChargerPlan | null,
  o: HomeViewOptions & { now: Date; advice: boolean; looking?: boolean },
): ChargerPlanWords {
  const w = homeChargerWords(o.locale).plan;
  const loc = o.locale;
  const sub = () => {
    if (!plan) return null;
    if (plan.done > 0.05) return fillWords(w.already, { kwh: chargerText(chargerKwh(plan.done, loc)) });
    if (plan.watts <= 0) return null;
    const hours = goal.kWh / (plan.watts / 1000);
    const count = Math.round(hours * 10) / 10;
    return w.hoursAt(count, {
      count: formatHomeNumber(count, Number.isInteger(count) ? 0 : 1, loc),
      power: chargerText(chargerKw(plan.watts, loc)),
    });
  };
  return {
    readyBy: goal.readyBy,
    day: goal.readyBy > homeClock(o.now, o) ? w.today : w.tomorrow,
    amount: chargerGoalKwh(goal.kWh, loc),
    amountSub: sub(),
    sum: plan ? sumOf(plan, o) : { tone: 'plain', text: o.looking ? w.looking : w.noPlan },
  };
}

/** What would be in the car, in kWh, after the plan's hours. Below the goal, the time is too short for it. */
export function chargerPlanReach(plan: ChargerPlan): number {
  const hours = plan.hours.reduce((sum, h) => sum + (Date.parse(h.end) - Date.parse(h.start)) / 3_600_000, 0);
  return plan.done + hours * (plan.watts / 1000);
}

function sumOf(plan: ChargerPlan, o: HomeViewOptions & { now: Date; advice: boolean }) {
  const w = homeChargerWords(o.locale).plan;
  const euro = (n: number) => homeEnergyCost(n, o.locale);
  if (chargerPlanDone(plan)) return { tone: 'ok' as const, text: w.enough };
  const hours = plan.hours.length ? chargerHoursText(plan, o) : null;
  const picked = !hours
    ? null
    : plan.cost === null
      ? fillWords(o.advice ? w.adviceHours : w.sumHours, { hours })
      : fillWords(o.advice ? w.advice : w.sum, { hours, cost: euro(plan.cost) });
  const time = homeClock(plan.readyBy, o);
  if (!plan.fits) {
    const reach = chargerPlanReach(plan);
    if (reach < plan.goal.kWh - 0.05) {
      const kwh = chargerText(
        reach >= 10 ? chargerGoalKwh(Math.floor(reach), o.locale) : chargerKwh(reach, o.locale),
      );
      return {
        tone: 'warn' as const,
        text: o.advice
          ? fillWords(w.adviceTooSoon, { time, kwh })
          : `${fillWords(w.tooSoon, { time, kwh })} ${w.tooSoonStarts}`,
      };
    }
    return {
      tone: 'warn' as const,
      // These are the last hours that still fit, not the cheapest: no advice for someone who picks them by hand.
      text: o.advice
        ? fillWords(w.adviceLatest, { time })
        : [fillWords(w.latest, { time }), picked].filter(Boolean).join(' '),
    };
  }
  const save =
    plan.cost !== null && plan.nowCost !== null && plan.nowCost - plan.cost > 0.05
      ? fillWords(w.save, { cost: euro(plan.nowCost - plan.cost) })
      : null;
  return { tone: 'ok' as const, text: [picked, save].filter(Boolean).join(' ') };
}
