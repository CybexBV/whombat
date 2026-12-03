/**
 * Closing a month while the bank link may still bring lines into it (docs/decisions/finance.md): a linked account of
 * the business whose last settled day is before the month's end can still get late lines on those days, which a
 * closed month would refuse. Closing then asks the owner to confirm first; it never stops them.
 */
import type { FinanceDate } from '@whombat/core';
import { and, eq, inArray, max } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeBankAccounts, financeBankLinkAccounts, financeBankStatements } from '../../db/schema/index';

const latest = (...days: (string | null | undefined)[]) =>
  days.reduce<string | null>((a, d) => (d && (a === null || d > a) ? d : a), null);

/**
 * The earliest day the business's linked accounts are in up to, when one of them is before `endsOn` (null when one
 * has no day yet); undefined when none is. An account is in up to its link's last settled day, the day the link
 * started from, or the last statement in the books for it, whichever is latest.
 */
export async function linkBehindMonth(
  tx: Tx,
  burrowId: string,
  adminId: string,
  endsOn: string,
): Promise<FinanceDate | null | undefined> {
  const books = await tx
    .select({
      id: financeBankAccounts.id,
      iban: financeBankAccounts.iban,
      currency: financeBankAccounts.currency,
    })
    .from(financeBankAccounts)
    .where(and(eq(financeBankAccounts.burrowId, burrowId), eq(financeBankAccounts.adminId, adminId)));
  if (books.length === 0) return undefined;
  const linked = await tx
    .select({
      iban: financeBankLinkAccounts.iban,
      currency: financeBankLinkAccounts.currency,
      status: financeBankLinkAccounts.status,
      through: financeBankLinkAccounts.through,
      startDay: financeBankLinkAccounts.startDay,
    })
    .from(financeBankLinkAccounts)
    .where(
      and(
        eq(financeBankLinkAccounts.burrowId, burrowId),
        inArray(
          financeBankLinkAccounts.iban,
          books.map((b) => b.iban),
        ),
      ),
    );
  const ends = await tx
    .select({ bankAccountId: financeBankStatements.bankAccountId, to: max(financeBankStatements.toDate) })
    .from(financeBankStatements)
    .where(
      inArray(
        financeBankStatements.bankAccountId,
        books.map((b) => b.id),
      ),
    )
    .groupBy(financeBankStatements.bankAccountId);
  const lastStatement = new Map(ends.map((e) => [e.bankAccountId, e.to]));
  let earliest: FinanceDate | null | undefined;
  for (const a of linked) {
    const bank = books.find((b) => b.iban === a.iban && b.currency === a.currency);
    if (!bank || a.status === 'not_in_books') continue;
    const upTo = latest(a.through, a.startDay, lastStatement.get(bank.id)) as FinanceDate | null;
    if (upTo !== null && upTo >= endsOn) continue;
    earliest =
      earliest === undefined
        ? upTo
        : earliest === null || upTo === null
          ? null
          : upTo < earliest
            ? upTo
            : earliest;
  }
  return earliest;
}
