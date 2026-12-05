/**
 * A booked payment of one supplier's or customer's invoices teaches Whombat the account the money went to or came
 * from (docs/architecture/finance.md, Counterparties): the bank line's IBAN joins that counterparty's known accounts, so
 * its next payment pairs by the account and not only by name. Never for an account a payment provider collects on for
 * many shops (“Allekabels B.V. via Stichting Mollie Payments”), a batch, one of this Whombat's own accounts, an
 * account another supplier or customer already holds, or a line whose name isn't the party's own as rows compare names
 * (one that only contains it, “Voorbeeld Print Holding” for “Voorbeeld Print”, is another's) or is another party's too
 * (two firms of one name): a payment paired by the invoice number it names may come from someone paying for them.
 */
import { collectedByProvider, isValidIban, legalFormOf, normalizeIban } from '@whombat/core/finance';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeBankAccounts, financeBankLines, financeCounterparties } from '../../db/schema/index';
import { normalizeCounterpartyName } from '../counterparties';
import type { ProposalRow } from '../views';

/** The most IBANs one counterparty keeps (as a document's sighting adds them). */
const IBANS_MAX = 10;

/** Adds the paid line's IBAN to the counterparty of the items a posted payment settled (see the header). */
export async function learnPaymentIban(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  proposal: ProposalRow,
): Promise<void> {
  if (!proposal.bankLineId) return;
  const itemLines = proposal.lines.filter((l) => l.itemRef !== null);
  const parties = new Set(itemLines.map((l) => l.counterpartyId));
  const [counterpartyId] = parties;
  if (itemLines.length === 0 || parties.size !== 1 || !counterpartyId) return;

  const burrowId = ctx.burrow.id;
  const [line] = await tx
    .select({
      iban: financeBankLines.counterpartyIban,
      name: financeBankLines.counterpartyName,
      transactionCount: financeBankLines.transactionCount,
    })
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, proposal.bankLineId), eq(financeBankLines.burrowId, burrowId)));
  const iban = normalizeIban(line?.iban);
  if (!line || !iban || !isValidIban(iban)) return;
  if (collectedByProvider(line.name) || (line.transactionCount ?? 1) > 1) return;

  const held = sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`;
  const [own, holder] = await Promise.all([
    tx
      .select({ id: financeBankAccounts.id })
      .from(financeBankAccounts)
      .where(and(eq(financeBankAccounts.burrowId, burrowId), eq(financeBankAccounts.iban, iban)))
      .limit(1),
    tx
      .select({ id: financeCounterparties.id })
      .from(financeCounterparties)
      .where(and(eq(financeCounterparties.burrowId, burrowId), held))
      .limit(1),
  ]);
  // Known already, as this party's or as someone else's: either way there is nothing to learn.
  if (own.length > 0 || holder.length > 0) return;

  const [party] = await tx
    .select({
      id: financeCounterparties.id,
      name: financeCounterparties.name,
      nameNorm: financeCounterparties.nameNorm,
      ibans: financeCounterparties.ibans,
    })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.id, counterpartyId), eq(financeCounterparties.burrowId, burrowId)))
    .for('update');
  if (!party?.nameNorm || party.ibans.length >= IBANS_MAX) return;
  if (!line.name || normalizeCounterpartyName(line.name) !== party.nameNorm) return;
  // “Voorbeeld Beheer C.V.” is a sister firm of “Voorbeeld Beheer B.V.”, though their names compare the same.
  const lineForm = legalFormOf(line.name);
  const partyForm = legalFormOf(party.name);
  if (lineForm && partyForm && lineForm !== partyForm) return;
  const [namesake] = await tx
    .select({ id: financeCounterparties.id })
    .from(financeCounterparties)
    .where(
      and(
        eq(financeCounterparties.burrowId, burrowId),
        eq(financeCounterparties.nameNorm, party.nameNorm),
        ne(financeCounterparties.id, party.id),
      ),
    )
    .limit(1);
  if (namesake) return;
  await tx
    .update(financeCounterparties)
    .set({ ibans: [...party.ibans, iban], updatedAt: ctx.now })
    .where(eq(financeCounterparties.id, party.id));
}
