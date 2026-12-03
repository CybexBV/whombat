/**
 * Keeping the box's ECB rates (docs/architecture/finance.md, “ECB rates”). Only on a box with Finance on, and only for
 * the currencies documents still waiting in its euro businesses are in (`fxCurrenciesInUse`): with none, nothing is
 * asked. A currency the box hasn't asked for yet gets its whole history once (one request); then all of them together
 * once a day after the ECB published (`publicationDay`), from a week before the last day the box has, so a late quote
 * is caught; a currency the ECB answered it doesn't quote is asked again after a week. What comes back is stored by
 * Finance's signer (`finance_store_fx_rates`), in chunks, the currency's state with the last one; when anything was
 * stored, the ready documents that waited for a rate are drafted (`draftStrandedDossiers`).
 *
 * The round runs every hour for every box with Finance on, and soon after booking found a ready document it couldn't
 * draft for want of a rate (its `ratesWanted` hand-off, `fxRefreshSoon`, at most once in ten minutes a box). A failed
 * request stores nothing and is tried again at the next round.
 */
import { addDays } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { draftStrandedDossiers } from '../booking/dossiers';
import { dayIn } from '../dates';
import { onFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeEnabled } from '../module';
import { financeSigner } from '../principal';
import { askEcb, type EcbRow } from './ecb';
import {
  FX_STORE_CHUNK,
  type FxCurrencyRow,
  financeStoreFxRates,
  fxCurrenciesInUse,
  fxCurrencyStates,
} from './rates';

/** Where and when the ECB publishes: around 16:00 CET on working days; the box counts a day as out from 17:00. */
export const ECB_TIME_ZONE = 'Europe/Berlin';
export const ECB_OUT_AT_HOUR = 17;
/** A currency the ECB said it doesn't quote is asked again after this long. */
export const FX_MISSING_RETRY_MS = 7 * 24 * 3_600_000;
/** The least time between two rounds that booking asks for, per box. */
export const FX_SOON_MS = 10 * 60_000;

/**
 * The last day whose rates were out at `at`: that day from 17:00 in Frankfurt, else the day before. A quote is stored
 * for every working day up to it once the box asked after it.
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

/** What one round asks: each new currency's history, and the daily rates of the known ones since a day. */
export interface FxPlan {
  history: string[];
  daily: { currencies: string[]; since: string | null } | null;
}

/** Which currencies to ask the ECB for now. Pure. */
export function fxPlan(
  inUse: readonly string[],
  states: ReadonlyMap<string, FxCurrencyRow>,
  now: Date,
): FxPlan {
  const history: string[] = [];
  const daily: string[] = [];
  let since: string | null = null;
  const out = publicationDay(now);
  for (const currency of inUse) {
    const state = states.get(currency);
    if (!state) history.push(currency);
    else if (state.state === 'missing') {
      if (now.getTime() - state.checkedAt.getTime() >= FX_MISSING_RETRY_MS) history.push(currency);
    } else if (publicationDay(state.checkedAt) < out) {
      daily.push(currency);
      const from = state.coveredThrough ? addDays(state.coveredThrough, -7) : null;
      if (from && (since === null || from < since)) since = from;
    }
  }
  return { history, daily: daily.length > 0 ? { currencies: daily, since } : null };
}

/** Stores rows and, with the last chunk, what is now known of `currencies`. Returns false when a commit was refused. */
async function store(
  services: Services,
  burrowId: string,
  rows: readonly EcbRow[],
  currencies: { currency: string; state: 'known' | 'missing'; coveredThrough: string | null }[],
): Promise<boolean> {
  const actorId = await financeSigner(services, burrowId);
  const chunks: EcbRow[][] = [];
  for (let i = 0; i < rows.length; i += FX_STORE_CHUNK) chunks.push(rows.slice(i, i + FX_STORE_CHUNK));
  if (chunks.length === 0) chunks.push([]);
  for (const [i, quotes] of chunks.entries()) {
    const out = await services.pipeline.commit(
      financeStoreFxRates,
      { quotes, currencies: i === chunks.length - 1 ? currencies : [] },
      { burrowId, actorId },
    );
    if (out.status !== 'ok') return false;
  }
  return true;
}

/** The newest day `rows` have of `currency`, or null. */
const newestOf = (rows: readonly EcbRow[], currency: string): string | null =>
  rows.reduce<string | null>((d, r) => (r.currency === currency && (!d || r.day > d) ? r.day : d), null);

/** One round for one box. Returns how many quotes it stored. */
export async function refreshFxRates(services: Services, burrowId: string): Promise<number> {
  if (!(await financeEnabled(services.db, burrowId))) return 0;
  const inUse = await fxCurrenciesInUse(services.db, burrowId);
  if (inUse.length === 0) return 0;
  const now = services.clock();
  const plan = fxPlan(inUse, await fxCurrencyStates(services.db, burrowId), now);
  const out = publicationDay(now);
  const covered = (rows: readonly EcbRow[], currency: string) => {
    const newest = newestOf(rows, currency);
    return newest && newest > out ? newest : out;
  };
  let stored = 0;
  let changed = false;
  for (const currency of plan.history) {
    const answer = await askEcb(services, [currency]);
    if (answer.kind === 'failed') {
      services.log.warn(
        { currency, why: answer.why },
        'finance: the ECB couldn’t be asked for a rate history',
      );
      continue;
    }
    const state = answer.found
      ? { currency, state: 'known' as const, coveredThrough: covered(answer.rows, currency) }
      : { currency, state: 'missing' as const, coveredThrough: null };
    if (await store(services, burrowId, answer.rows, [state])) {
      stored += answer.rows.length;
      changed ||= answer.found;
    }
  }
  if (plan.daily) {
    const answer = await askEcb(services, plan.daily.currencies, plan.daily.since);
    if (answer.kind === 'failed')
      services.log.warn({ why: answer.why }, 'finance: the ECB couldn’t be asked for today’s rates');
    else {
      const states = plan.daily.currencies.map((currency) => ({
        currency,
        state: 'known' as const,
        coveredThrough: covered(answer.rows, currency),
      }));
      if (await store(services, burrowId, answer.rows, states)) {
        stored += answer.rows.length;
        changed = true;
      }
    }
  }
  if (changed) await draftStrandedDossiers(services, burrowId);
  return stored;
}

const lastAsked = new WeakMap<Services, Map<string, number>>();

/** Booking found a ready document it couldn't draft for want of a rate: a round for that box soon. */
export function fxRefreshSoon(services: Services, burrowId: string): void {
  const asked = lastAsked.get(services) ?? new Map<string, number>();
  lastAsked.set(services, asked);
  const now = services.clock().getTime();
  if (now - (asked.get(burrowId) ?? Number.NEGATIVE_INFINITY) < FX_SOON_MS) return;
  asked.set(burrowId, now);
  services.background.serial(`finance-fx:${burrowId}`, 'finance exchange rates', () =>
    refreshFxRates(services, burrowId).catch((err) =>
      services.log.warn({ err: loggedError(err) }, 'finance: exchange rates not refreshed'),
    ),
  );
}

/** The hourly round: every box with Finance on, one after another. */
export async function refreshAllFxRates(services: Services): Promise<number> {
  const boxes = await services.db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(eq(financeModule.enabled, true));
  let stored = 0;
  for (const { burrowId } of boxes) {
    try {
      stored += await refreshFxRates(services, burrowId);
    } catch (err) {
      services.log.warn({ err: loggedError(err) }, 'finance: exchange rates not refreshed');
    }
  }
  return stored;
}

/** Listens for booking's `ratesWanted`. Returns what stops it, for tests. */
export function listenForRatesWanted(): () => void {
  return onFinanceHook('ratesWanted', async (services, event) => {
    fxRefreshSoon(services, event.burrowId);
  });
}
