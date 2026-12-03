/**
 * A document's payment, as its page shows it (`finance.dossiersGet`, docs/architecture/finance.md): the bank line whose
 * draft or booking settles the dossier's open item, else the one bank line still to book that pays it by core's
 * `paysInvoice` (To do's `related`), with that line's draft or booked proposal. Exactly one, or none. Reads only.
 */
import type { FinanceBankLine, FinanceProposal } from '@whombat/core';
import { relatedPayment, type TodoInvoiceFacts } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeAccounts,
  financeBankLines,
  financeCounterparties,
  financeProposals,
} from '../../db/schema/index';
import { ownAccountIbansMap, ownBankAccounts } from '../bank/own-accounts';
import { toFinanceBankLine } from '../bank/views';
import { type DossierRow, isSetAside, SALES_KINDS } from '../documents/views';
import { dossierItemRef } from './facts';
import { withProblems } from './proposals';

/** How many bank lines of the same amount are weighed at most; more than one fitting is no answer anyway. */
const CANDIDATES = 50;

export async function dossierPayment(
  db: Db,
  dossier: DossierRow,
  protocolMinor?: number,
): Promise<{ bankLine: FinanceBankLine; proposal: FinanceProposal | null } | null> {
  if (!dossier.adminId) return null;
  const f = dossier.fields;
  // Open items exist only on receivables and payables accounts: ignore any stale `itemRef` left on another account.
  const itemAccounts = await db
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, dossier.adminId),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    );
  const itemCodes = new Set(itemAccounts.map((a) => a.code));
  // The item its live draft or unreversed booking in this business opened (or will open): never a reversed posting or
  // another business's.
  const own = await db
    .select({ lines: financeProposals.lines })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.dossierId, dossier.id),
        eq(financeProposals.adminId, dossier.adminId),
        or(
          eq(financeProposals.status, 'draft'),
          and(
            eq(financeProposals.status, 'posted'),
            isNotNull(financeProposals.entryId),
            sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
          ),
        ),
      ),
    );
  const refs = new Set(
    own.flatMap((p) =>
      p.lines.flatMap((l) => (l.itemRef && itemCodes.has(l.accountCode) ? [l.itemRef] : [])),
    ),
  );
  const named = await dossierItemRef(db, dossier);
  if (named) refs.add(named);
  if (refs.size > 0 && itemCodes.size > 0) {
    const settling = await db
      .select({ line: financeBankLines, proposal: financeProposals })
      .from(financeBankLines)
      .innerJoin(financeProposals, eq(financeProposals.id, financeBankLines.proposalId))
      .where(
        and(
          eq(financeBankLines.burrowId, dossier.burrowId),
          eq(financeBankLines.adminId, dossier.adminId),
          inArray(financeBankLines.status, ['proposed', 'booked']),
          inArray(financeProposals.status, ['draft', 'posted']),
          sql`exists (select 1 from jsonb_array_elements(${financeProposals.lines}) l
            where l->>'itemRef' in (${sql.join(
              [...refs].map((r) => sql`${r}`),
              sql`, `,
            )})
              and l->>'accountCode' in (${sql.join(
                [...itemCodes].map((c) => sql`${c}`),
                sql`, `,
              )}))`,
        ),
      )
      .limit(2);
    const [only] = settling;
    if (only && settling.length === 1)
      return {
        bankLine: toFinanceBankLine(only.line, protocolMinor),
        proposal: (await withProblems(db, [only.proposal], protocolMinor))[0] ?? null,
      };
    if (settling.length > 1) return null;
  }
  // Nothing settles it yet: the one bank line still to book that pays it.
  const total = f.totalGross ?? f.amountDue;
  if (total === null || total === 0 || !f.currency) return null;
  const [party] = dossier.counterpartyId
    ? await db
        .select({ name: financeCounterparties.name, ibans: financeCounterparties.ibans })
        .from(financeCounterparties)
        .where(eq(financeCounterparties.id, dossier.counterpartyId))
    : [];
  const invoice: TodoInvoiceFacts = {
    id: dossier.id,
    administrationId: dossier.adminId,
    kind: dossier.kind as TodoInvoiceFacts['kind'],
    status: dossier.status as TodoInvoiceFacts['status'],
    totalGross: total,
    currency: f.currency,
    invoiceNumber: f.invoiceNumber,
    counterpartyName: party?.name ?? (SALES_KINDS.has(dossier.kind) ? f.buyer.name : f.supplier.name),
    counterpartyIbans: party?.ibans ?? [],
    paymentReference: f.paymentReference,
    setAside: isSetAside(dossier),
  };
  const [lines, ownAccounts] = await Promise.all([
    db
      .select()
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.burrowId, dossier.burrowId),
          eq(financeBankLines.adminId, dossier.adminId),
          eq(financeBankLines.status, 'new'),
          isNull(financeBankLines.proposalId),
          sql`abs(${financeBankLines.amount}) = ${Math.abs(total)}`,
          sql`upper(${financeBankLines.currency}) = ${f.currency.toUpperCase()}`,
        ),
      )
      .limit(CANDIDATES),
    ownBankAccounts(db, [dossier.adminId]),
  ]);
  const views = lines.map((l) => toFinanceBankLine(l, protocolMinor));
  const pays = relatedPayment(invoice, views, ownAccountIbansMap(ownAccounts, dossier.adminId));
  const line = pays ? views.find((l) => l.id === pays) : undefined;
  return line ? { bankLine: line, proposal: null } : null;
}
