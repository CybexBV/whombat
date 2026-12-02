/**
 * The ledger accounts a business's bank accounts book on. Each one is the bank wherever a draft is checked and the VAT
 * return is counted, whatever role the chart gives it: settings let a bank account book on an asset without a role,
 * and money in the bank is never a sale or a purchase, so a VAT code on it is held back and the return counts it
 * nowhere.
 */
import type { AccountRole } from '@whombat/core';
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankAccounts } from '../../db/schema/index';

type Reader = Db | Tx;

/** The ids of the ledger accounts the bank accounts of these administrations book on. */
export async function bankLedgerAccountIds(db: Reader, adminIds: readonly string[]): Promise<Set<string>> {
  if (adminIds.length === 0) return new Set();
  const rows = await db
    .select({ accountId: financeBankAccounts.accountId })
    .from(financeBankAccounts)
    .where(inArray(financeBankAccounts.adminId, [...new Set(adminIds)]));
  return new Set(rows.map((r) => r.accountId));
}

/** The role an account plays in the checks and the return: the bank when a bank account books on it. */
export function checkedRole<Role extends string | null>(
  account: { id: string; role: Role },
  bankAccounts: ReadonlySet<string>,
): Role | AccountRole {
  return bankAccounts.has(account.id) ? 'bank' : account.role;
}
