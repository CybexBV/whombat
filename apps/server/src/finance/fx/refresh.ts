/**
 * Keeping the box's ECB rates (docs/architecture/finance.md, “ECB rates”). Only on a box with Finance on, and only for
 * the currencies invoices still waiting in its euro businesses are in (`fxCurrenciesInUse`): with none, nothing is
 * asked. A currency the box hasn't asked for yet gets its whole history once; then, while the last day the ECB
 * published on (`dueDay`) isn't covered yet, the known ones from a week before the last day they are complete through,
 * so a late quote is caught: together while that reaches back a month at most (`FX_JOINED_DAYS`), alone further back.
 * Every stretch is asked in pages small enough for an open-data answer (`askEcbStretch`). A currency the ECB answered
 * it doesn't quote is asked again after a week.
 *
 * A day counts as covered (`coveredThrough`) only when the answer holds that day's quote, or it is a day the ECB
 * publishes nothing on (`ecbPublishes`): a working day an answer skipped, at its end or between two quotes, leaves the
 * rest open, its invoices wait, and the next round asks again. A weekend or TARGET holiday never makes the box ask:
 * nothing is due on it. An answer that can't be read, holds no rows or failed stores nothing. What comes back is stored
 * by Finance's signer (`finance_store_fx_rates`), in chunks, the currency's state with the last one; when anything was
 * stored, the ready documents that waited for a rate are drafted (`draftStrandedDossiers`).
 *
 * The round runs every hour for every box with Finance on, and soon after booking found a ready invoice it couldn't
 * draft for want of an ECB rate (its `ratesWanted` hand-off, `fxRefreshSoon`, at most once in ten minutes per box and
 * currency). Both take turns per box (`fxRound`), and before each request the round checks again that Finance is on
 * and the currency is still wanted.
 */
import { addDays, ECB_RATE_MAX_AGE_DAYS, ecbPublishes } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { draftStrandedDossiers } from '../booking/dossiers';
import { dayIn } from '../dates';
import { onFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeEnabled } from '../module';
import { financeSigner } from '../principal';
import { askEcbStretch, ECB_FIRST_DAY, type EcbRow } from './ecb';
import {
  FX_STORE_CHUNK,
  type FxCurrencyRow,
  financeStoreFxRates,
  fxCurrenciesInUse,
  fxCurrencyStates,
} from './rates';

/** Where and when the ECB publishes: around 16:00 CET on working days; the box counts a day as due from 17:00. */
export const ECB_TIME_ZONE = 'Europe/Berlin';
export const ECB_OUT_AT_HOUR = 17;
/** A currency the ECB said it doesn't quote is asked again after this long. */
export const FX_MISSING_RETRY_MS = 7 * 24 * 3_600_000;
/** The least time between two rounds that booking asks for, per box and currency. */
export const FX_SOON_MS = 10 * 60_000;
/**
 * A known currency whose request starts at most this many days before the due day is asked together with the others;
 * one further behind (complete through more than 24 days back, as its request starts a week before that) on its own.
 */
export const FX_JOINED_DAYS = 31;

/**
 * The last day whose rates are due at `at`: that day from 17:00 in Frankfurt, else the day before. Due, not out: the
 * day counts as covered only once an answer holds it.
 */
export function publicationDay(at: Date): string {
  const today = dayIn(at, ECB_TIME_ZONE);
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: ECB_TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(
      at,
    ),
  );
  return hour >= ECB_OUT_AT_HOUR ? today : addDays(today, -1);
}

/** The last day on or before `day` the ECB publishes on: the newest one whose quote can be due. Pure. */
export function dueDay(day: string): string {
  let due = day;
  while (!ecbPublishes(due)) due = addDays(due, -1);
  return due;
}

/**
 * How far a currency's quotes are complete after an answer that holds its quotes of `days`: from what was known already
 * (on a first answer, from its last quote before the week before its newest one, so every working day of that week is
 * looked at) on through every day the ECB publishes nothing on and every day with a quote, never past `out`: a quote of
 * a day not due yet (today's before 17:00) counts for nothing. A working day without one stops it, wherever it is: it
 * stays open and the next round asks again. Only a day more than a week older than the answer's newest quote is passed
 * over: the ECB went on without it, so it published nothing for the currency that day, and the round stops asking for
 * it (an invoice of that day still takes no earlier rate, core's `pickEcbRate`, and keeps the owner's question). Null
 * when there is neither. Pure.
 */
export function coveredThrough(known: string | null, days: readonly string[], out: string): string | null {
  const have = new Set(days.filter((d) => d <= out));
  const sorted = [...have].sort();
  const newest = sorted.at(-1) ?? null;
  const settled = newest ? addDays(newest, -ECB_RATE_MAX_AGE_DAYS) : null;
  const before = settled ? sorted.filter((d) => d < settled).at(-1) : undefined;
  let day = known ?? before ?? sorted[0] ?? null;
  if (!day) return null;
  while (day < out) {
    const next: string = addDays(day, 1);
    if (ecbPublishes(next) && !have.has(next) && !(settled && next < settled)) break;
    day = next;
  }
  return day;
}

/** What one round asks: each new currency's history, and the known ones' recent rates in groups from a day. */
export interface FxPlan {
  history: string[];
  daily: { currencies: string[]; since: string }[];
}

/** Which currencies to ask the ECB for now. Pure. */
export function fxPlan(
  inUse: readonly string[],
  states: ReadonlyMap<string, FxCurrencyRow>,
  now: Date,
): FxPlan {
  const history: string[] = [];
  const near: { currency: string; since: string }[] = [];
  const far: { currencies: string[]; since: string }[] = [];
  // The newest day whose quote is due: on a weekend or holiday the working day before, so those never ask.
  const due = dueDay(publicationDay(now));
  for (const currency of inUse) {
    const state = states.get(currency);
    if (!state || (state.state === 'known' && !state.coveredThrough)) history.push(currency);
    else if (state.state === 'missing') {
      if (now.getTime() - state.checkedAt.getTime() >= FX_MISSING_RETRY_MS) history.push(currency);
    } else if (state.coveredThrough && state.coveredThrough < due) {
      // A day is due: asked every round until an answer holds it. One more than a week behind (the ECB stopped quoting
      // it) only once a day.
      const stopped = state.coveredThrough < addDays(due, -ECB_RATE_MAX_AGE_DAYS);
      if (stopped && dueDay(publicationDay(state.checkedAt)) >= due) continue;
      const since = addDays(state.coveredThrough, -7);
      if (since >= addDays(due, -FX_JOINED_DAYS)) near.push({ currency, since });
      else far.push({ currencies: [currency], since });
    }
  }
  const daily =
    near.length > 0
      ? [
          {
            currencies: near.map((n) => n.currency),
            since: near.reduce((min, n) => (n.since < min ? n.since : min), near[0]?.since as string),
          },
        ]
      : [];
  return { history, daily: [...daily, ...far] };
}

type StoredState = { currency: string; state: 'known' | 'missing'; coveredThrough: string | null };

/** Stores rows and, with the last chunk, what is now known of `currencies`. Returns false when a commit was refused. */
async function store(
  services: Services,
  burrowId: string,
  askedAt: Date,
  rows: readonly EcbRow[],
  currencies: StoredState[],
): Promise<boolean> {
  const actorId = await financeSigner(services, burrowId);
  // One row a day per currency: a day two pages both named is stored once.
  const unique = [...new Map(rows.map((r) => [`${r.currency} ${r.day}`, r])).values()];
  const chunks: EcbRow[][] = [];
  for (let i = 0; i < unique.length; i += FX_STORE_CHUNK) chunks.push(unique.slice(i, i + FX_STORE_CHUNK));
  if (chunks.length === 0) chunks.push([]);
  for (const [i, quotes] of chunks.entries()) {
    const out = await services.pipeline.commit(
      financeStoreFxRates,
      {
        askedAt: askedAt.toISOString(),
        quotes,
        currencies: i === chunks.length - 1 ? currencies : [],
      },
      { burrowId, actorId },
    );
    if (out.status !== 'ok') return false;
  }
  return true;
}

/** The days `rows` have a quote of `currency` on. */
const daysOf = (rows: readonly EcbRow[], currency: string): string[] =>
  rows.flatMap((r) => (r.currency === currency ? [r.day] : []));

/** One round for one box, right now (`fxRound` takes turns). Returns how many quotes it stored. */
export async function refreshFxRates(services: Services, burrowId: string): Promise<number> {
  if (!(await financeEnabled(services.db, burrowId))) return 0;
  const inUse = await fxCurrenciesInUse(services.db, burrowId);
  if (inUse.length === 0) return 0;
  const now = services.clock();
  const states = await fxCurrencyStates(services.db, burrowId);
  const plan = fxPlan(inUse, states, now);
  const out = publicationDay(now);
  const today = dayIn(now, ECB_TIME_ZONE);
  // Before each request: Finance still on, and one of the currencies still wanted. Off ends the round.
  let off = false;
  const wanted = (currencies: readonly string[]) => async () => {
    if (!(await financeEnabled(services.db, burrowId))) {
      off = true;
      return false;
    }
    const still = await fxCurrenciesInUse(services.db, burrowId);
    return currencies.some((c) => still.includes(c));
  };
  let stored = 0;
  let changed = false;

  for (const currency of plan.history) {
    if (off) break;
    const askedAt = services.clock();
    const answer = await askEcbStretch(
      services,
      [currency],
      { from: ECB_FIRST_DAY, to: today },
      wanted([currency]),
    );
    if (answer.kind === 'stopped') continue;
    if (answer.kind === 'failed' || (answer.found && answer.rows.length === 0)) {
      services.log.warn(
        { currency, why: answer.kind === 'failed' ? answer.why : 'no rows' },
        'finance: the ECB couldn’t be asked for a rate history',
      );
      continue;
    }
    const state: StoredState = answer.found
      ? {
          currency,
          state: 'known',
          coveredThrough: coveredThrough(null, daysOf(answer.rows, currency), out),
        }
      : { currency, state: 'missing', coveredThrough: null };
    if (await store(services, burrowId, askedAt, answer.rows, [state])) {
      stored += answer.rows.length;
      changed ||= answer.found;
    }
  }

  for (const group of plan.daily) {
    if (off) break;
    const askedAt = services.clock();
    const answer = await askEcbStretch(
      services,
      group.currencies,
      { from: group.since, to: today },
      wanted(group.currencies),
    );
    if (answer.kind === 'stopped') continue;
    if (answer.kind === 'failed' || answer.rows.length === 0) {
      services.log.warn(
        { currencies: group.currencies, why: answer.kind === 'failed' ? answer.why : 'no rows' },
        'finance: the ECB couldn’t be asked for the latest rates',
      );
      continue;
    }
    const known = group.currencies.map(
      (currency): StoredState => ({
        currency,
        state: 'known',
        coveredThrough: coveredThrough(
          states.get(currency)?.coveredThrough ?? null,
          daysOf(answer.rows, currency),
          out,
        ),
      }),
    );
    if (await store(services, burrowId, askedAt, answer.rows, known)) {
      stored += answer.rows.length;
      changed = true;
    }
  }
  if (changed && !off) await draftStrandedDossiers(services, burrowId);
  return stored;
}

const rounds = new WeakMap<Services, Map<string, Promise<number>>>();

/**
 * One round for a box once any round of that box still running has finished: the hourly round and the soon round take
 * turns, so neither asks what the other is asking and a late answer never lands after a newer one.
 */
export function fxRound(services: Services, burrowId: string): Promise<number> {
  const chains = rounds.get(services) ?? new Map<string, Promise<number>>();
  rounds.set(services, chains);
  const before = chains.get(burrowId) ?? Promise.resolve(0);
  const round = before.catch(() => 0).then(() => refreshFxRates(services, burrowId));
  chains.set(burrowId, round);
  round
    .finally(() => {
      if (chains.get(burrowId) === round) chains.delete(burrowId);
    })
    .catch(() => {});
  return round;
}

const lastAsked = new WeakMap<Services, Map<string, number>>();

/**
 * Booking found ready invoices in `currencies` it couldn't draft for want of an ECB rate: a round for that box soon, unless
 * each of those currencies had one in the last ten minutes. A second currency's first invoice never waits for the hour.
 */
export function fxRefreshSoon(services: Services, burrowId: string, currencies: readonly string[]): void {
  const asked = lastAsked.get(services) ?? new Map<string, number>();
  lastAsked.set(services, asked);
  const now = services.clock().getTime();
  const keys = (currencies.length > 0 ? currencies : ['']).map((c) => `${burrowId}:${c}`);
  if (keys.every((k) => now - (asked.get(k) ?? Number.NEGATIVE_INFINITY) < FX_SOON_MS)) return;
  for (const k of keys) asked.set(k, now);
  services.background.run('finance exchange rates', () =>
    fxRound(services, burrowId).catch((err) =>
      services.log.warn({ err: loggedError(err) }, 'finance: exchange rates not refreshed'),
    ),
  );
}

/** The hourly round: every box with Finance on, one after another, each in its turn (`fxRound`). */
export async function refreshAllFxRates(services: Services): Promise<number> {
  const boxes = await services.db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(eq(financeModule.enabled, true));
  let stored = 0;
  for (const { burrowId } of boxes) {
    try {
      stored += await fxRound(services, burrowId);
    } catch (err) {
      services.log.warn({ err: loggedError(err) }, 'finance: exchange rates not refreshed');
    }
  }
  return stored;
}

/** Listens for booking's `ratesWanted`. Returns what stops it, for tests. */
export function listenForRatesWanted(): () => void {
  return onFinanceHook('ratesWanted', async (services, event) => {
    fxRefreshSoon(services, event.burrowId, event.currencies);
  });
}
