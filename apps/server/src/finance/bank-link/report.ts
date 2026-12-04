/**
 * The bank link as support reads it through the runtime's root socket (`../../managed/root-socket.ts`): where each link
 * and account stands, why a read last waited for an account (its reason, how far apart the balance and the lines were,
 * and when), what the last read stored, and the counts the first month of the link needs (`counts.ts`). Counts,
 * states, reasons and days only: never an amount, a name, an IBAN or a credential. Reads only.
 */
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeBankLinks } from '../../db/schema/index';
import { bankLinkMonths } from './counts';
import { bankLinkViewsWithRows } from './views';

export async function bankLinkReport(db: Db, burrowId: string, now: Date) {
  const [views, rows, months] = await Promise.all([
    bankLinkViewsWithRows(db, burrowId, now),
    db
      .select({ id: financeBankLinks.id, lastStored: financeBankLinks.lastStored })
      .from(financeBankLinks)
      .where(eq(financeBankLinks.burrowId, burrowId))
      .orderBy(asc(financeBankLinks.createdAt)),
    bankLinkMonths(db, burrowId),
  ]);
  const stored = new Map(rows.map((r) => [r.id, r.lastStored]));
  return {
    links: views.map(({ view: l, rows: accounts }) => ({
      id: l.id,
      provider: l.provider,
      problem: l.problem,
      createdAt: l.createdAt,
      lastReadAt: l.lastReadAt,
      nextReadAt: l.nextReadAt,
      lastStored: stored.get(l.id) ?? null,
      accounts: l.accounts.map((a, i) => ({
        inBooks: a.bankAccountId !== null,
        bankAccountId: a.bankAccountId,
        subtype: a.subtype,
        status: a.status,
        behind: a.behind,
        behindSince: a.behindSince,
        consent: a.consent,
        consentEndsAt: a.consentEndsAt,
        through: a.through,
        wait: accounts[i]?.lastWait ?? null,
      })),
    })),
    months,
  };
}
