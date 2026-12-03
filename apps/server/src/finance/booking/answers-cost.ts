/**
 * The cost answers on a money-out bank line, *Receipt lost* and *No receipt for this kind* (session minor 52): the
 * accounts the owner picks from (expense accounts and role-less assets that hold no bank account, open on the line's
 * day), the one to start with (where this party's bookings usually go), and the account a draft books on. The double
 * check on costs (`pairs.ts`) holds such a draft like any cost booking, so a receipt or invoice of the same party with
 * its amount is never counted twice. Shared by `finance.bankAnswers` and `finance.bankAnswer`.
 */
import type { BankAnswerChoice } from '@whombat/core';
import {
  type CostAnswer,
  type CostAnswerChartAccount,
  costAnswerAccounts,
  normalizeIban,
} from '@whombat/core/finance';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeBankAccounts, financeCounterparties } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { normalizeCounterpartyName } from '../counterparties';

type Reader = Db | Tx;

/** What a cost answer can book on for one bank line. */
export interface CostAnswerSetup {
  accounts: CostAnswerChartAccount[];
  /** Where this party's bookings usually go, when that is one of `accounts`. */
  preferred: CostAnswerChartAccount | null;
}

/** The ledger accounts the business's bank accounts book on: never a cost. */
async function bankLedgerCodes(db: Reader, adminId: string): Promise<Set<string>> {
  const rows = await db
    .select({ code: financeAccounts.code })
    .from(financeBankAccounts)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(eq(financeBankAccounts.adminId, adminId));
  return new Set(rows.map((r) => r.code));
}

/**
 * The one counterparty the line points to (its IBAN, else its name exactly as compared) and the account its bookings
 * in this business usually go to. Two counterparties holding the IBAN or the name point nowhere.
 */
async function usualAccountCode(
  db: Reader,
  burrowId: string,
  adminId: string,
  line: { counterpartyIban: string | null; counterpartyName: string | null },
): Promise<string | null> {
  const iban = normalizeIban(line.counterpartyIban);
  const name = line.counterpartyName?.trim() ? normalizeCounterpartyName(line.counterpartyName) : '';
  const by = iban
    ? sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`
    : name
      ? eq(financeCounterparties.nameNorm, name)
      : null;
  if (!by) return null;
  const rows = await db
    .select({ defaults: financeCounterparties.defaultAccountCode })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.burrowId, burrowId), by))
    .orderBy(asc(financeCounterparties.id))
    .limit(2);
  return rows.length === 1 ? (rows[0]?.defaults[adminId] ?? null) : null;
}

/** The accounts a cost answer offers for `line` and the one to start with. */
export async function readCostAnswerSetup(
  db: Reader,
  burrowId: string,
  adminId: string,
  line: { bookingDate: string; counterpartyIban: string | null; counterpartyName: string | null },
  chart: readonly CostAnswerChartAccount[],
): Promise<CostAnswerSetup> {
  const [bankCodes, usual] = await Promise.all([
    bankLedgerCodes(db, adminId),
    usualAccountCode(db, burrowId, adminId, line),
  ]);
  const accounts = costAnswerAccounts(chart, line.bookingDate, bankCodes);
  return { accounts, preferred: accounts.find((a) => a.code === usual) ?? null };
}

/** The choice `finance.bankAnswers` shows for a cost answer. */
export function costAnswerChoice(answer: CostAnswer, setup: CostAnswerSetup): BankAnswerChoice {
  return {
    answer,
    available: setup.accounts.length > 0,
    accountCode: setup.preferred?.code ?? null,
    accountName: setup.preferred?.name.slice(0, 200) ?? null,
    accounts: setup.accounts.slice(0, 300).map((a) => ({ code: a.code, name: a.name.slice(0, 200) })),
  };
}

/** The account a cost answer books on: the owner's pick, else where this party's bookings usually go. */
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
