/** An administration's chart as imports need it: accounts by code, and the ones that play a role they book on. */
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeAccounts } from '../../db/schema/index';
import type { AccountRow } from '../views';

export interface ImportChart {
  byCode: ReadonlyMap<string, AccountRow>;
  accounts: readonly AccountRow[];
  /** The opening-balance account a chunk of balances is balanced on. */
  opening: AccountRow | null;
  receivables: AccountRow | null;
  payables: AccountRow | null;
}

export async function chartOf(db: Db, adminId: string): Promise<ImportChart> {
  const accounts = await db.select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId));
  const role = (r: string) => accounts.find((a) => a.role === r) ?? null;
  return {
    byCode: new Map(accounts.map((a) => [a.code, a])),
    accounts,
    opening: role('opening_balance'),
    receivables: role('receivables'),
    payables: role('payables'),
  };
}
