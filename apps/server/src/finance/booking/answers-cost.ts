/**
 * The cost answers on a money-out bank line, *Receipt lost* and *No receipt for this kind* (session minor 68): the
 * accounts the owner picks from (cost accounts open on the line's day, never a balance account), the one to start with
 * (where this party's bookings usually go, else the category Whombat's list of suppliers gives it), and the account a
 * draft books on. The double
 * check on costs (`pairs.ts`) holds such a draft like any cost booking, so a receipt or invoice of the same party with
 * its amount is never counted twice. Shared by `finance.bankAnswers` and `finance.bankAnswer`.
 */
import { type BankAnswerChoice, COST_ANSWER_ACCOUNTS_MAX } from '@whombat/core';
import {
  type CostAnswer,
  type CostAnswerChartAccount,
  choiceAccountIn,
  costAnswerAccounts,
  likelyCostOf,
  normalizeIban,
} from '@whombat/core/finance';
import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeCounterparties } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { normalizeCounterpartyName } from '../counterparties';

type Reader = Db | Tx;

/** What a cost answer can book on for one bank line. */
export interface CostAnswerSetup {
  accounts: CostAnswerChartAccount[];
  /** Where this party's bookings usually go, when that is one of `accounts`. */
  preferred: CostAnswerChartAccount | null;
  /**
   * Without one, the account of the category Whombat's list gives this supplier (hosting for a domain registrar), when
   * the chart has it among `accounts`. Only shown to start at: an answer that names no account never books on it.
   */
  guess: CostAnswerChartAccount | null;
}

/**
 * The one counterparty the line points to (its IBAN, else, when nobody holds that IBAN or the line has none, its name
 * exactly as compared) and the account its bookings in this business usually go to. Two counterparties holding the
 * IBAN or the name point nowhere.
 */
export async function usualAccountCode(
  db: Reader,
  burrowId: string,
  adminId: string,
  line: { counterpartyIban: string | null; counterpartyName: string | null },
): Promise<string | null> {
  const iban = normalizeIban(line.counterpartyIban);
  const name = line.counterpartyName?.trim() ? normalizeCounterpartyName(line.counterpartyName) : '';
  // A shop's receipts often carry no IBAN, and a supplier may pay from a new account: the name follows the IBAN.
  const ways: SQL[] = [
    ...(iban ? [sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`] : []),
    ...(name ? [eq(financeCounterparties.nameNorm, name)] : []),
  ];
  for (const by of ways) {
    const rows = await db
      .select({ defaults: financeCounterparties.defaultAccountCode })
      .from(financeCounterparties)
      .where(and(eq(financeCounterparties.burrowId, burrowId), by))
      .orderBy(asc(financeCounterparties.id))
      .limit(2);
    if (rows.length === 0) continue;
    return rows.length === 1 ? (rows[0]?.defaults[adminId] ?? null) : null;
  }
  return null;
}

/** The accounts a cost answer offers for `line` and the one to start with. */
export async function readCostAnswerSetup(
  db: Reader,
  burrowId: string,
  adminId: string,
  line: {
    bookingDate: string;
    counterpartyIban: string | null;
    counterpartyName: string | null;
    /** The bank's words, where a card payment names its shop; a booking that only checks the account leaves them out. */
    description?: string | null;
  },
  chart: readonly CostAnswerChartAccount[],
): Promise<CostAnswerSetup> {
  const usual = await usualAccountCode(db, burrowId, adminId, line);
  const accounts = costAnswerAccounts(chart, line.bookingDate);
  const preferred = accounts.find((a) => a.code === usual) ?? null;
  const likely = preferred
    ? null
    : likelyCostOf({ counterpartyName: line.counterpartyName, description: line.description ?? null });
  return { accounts, preferred, guess: likely ? choiceAccountIn(accounts, likely) : null };
}

/**
 * The choice `finance.bankAnswers` shows for a cost answer: every account a cost answer may book on, so the owner can
 * pick any of them, with the one to start with among them. Past the contract's bound, which no chart reaches, the one to
 * start with stays and the last others give way.
 */
export function costAnswerChoice(answer: CostAnswer, setup: CostAnswerSetup): BankAnswerChoice {
  const start = setup.preferred ?? setup.guess;
  let shown = setup.accounts;
  if (shown.length > COST_ANSWER_ACCOUNTS_MAX) {
    shown = shown.slice(0, COST_ANSWER_ACCOUNTS_MAX);
    if (start && !shown.includes(start)) shown = [...shown.slice(0, -1), start];
  }
  return {
    answer,
    available: setup.accounts.length > 0,
    accountCode: start?.code ?? null,
    accountName: start?.name.slice(0, 200) ?? null,
    accounts: shown.map((a) => ({ code: a.code, name: a.name.slice(0, 200) })),
  };
}

/**
 * The account a cost answer books on: the owner's pick, else where this party's bookings usually go. Never Whombat's
 * guess on its own: the owner's press names that account.
 */
export function costAnswerAccount(
  setup: CostAnswerSetup,
  picked: string | undefined,
): CostAnswerChartAccount {
  if (picked === undefined) {
    if (setup.preferred) return setup.preferred;
    throw badRequest('Choose the account this cost goes to.');
  }
  const account = setup.accounts.find((a) => a.code === picked);
  if (!account) throw badRequest('That account can’t take a cost on this day. Choose another.');
  return account;
}
