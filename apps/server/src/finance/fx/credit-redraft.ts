/**
 * A credit note follows its invoice's rate (docs/architecture/finance.md, “ECB rates”). When an invoice in another
 * currency is booked, drafted again (at the owner's rate, or by Whombat after a correction), or its draft changes, the
 * draft of a credit note linked to it that follows its rate (`creditRateNow`) and holds another one, or another ECB
 * day, follows again: Whombat's own draft goes and the credit note is planned again (booking drafts it at the rate the
 * invoice holds now, or the owner is asked when that would credit more than is still open, or for a rate when the
 * invoice was booked holding none); one the owner or the assistant edited (an account, a description, its VAT) is
 * converted at that rate and day (core's `linesAtFxRate`), keeping the edit, and stays as it is when it can't be
 * converted exactly or there is no rate to convert it at, which approval and the live check then refuse until the
 * owner gives it one. A rate a person gave the credit note stays theirs.
 */
import { linesAtFxRate } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAccounts, financeDossiers, financeProposals } from '../../db/schema/index';
import { dayIn } from '../dates';
import { saveDossier } from '../documents/save';
import { publishFinanceChanged } from '../module';
import type { ProposalRow } from '../views';
import { creditRateNow } from './credit-check';
import type { HeldRate } from './held';
import { booksCurrencyOf } from './rates';

export async function redraftLinkedCredits(
  tx: Tx,
  ctx: ApplyContext,
  invoiceId: string | null,
  ownerId: string,
): Promise<void> {
  if (!invoiceId) return;
  const notes = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.relatedDossierId, invoiceId),
        eq(financeDossiers.status, 'proposed'),
        inArray(financeDossiers.kind, ['purchase_credit_note', 'sales_credit_note']),
      ),
    )
    .for('update');
  for (const note of notes) {
    const live = await tx
      .select()
      .from(financeProposals)
      .where(
        and(eq(financeProposals.dossierId, note.id), inArray(financeProposals.status, ['draft', 'approved'])),
      )
      .for('update');
    const [draft] = live;
    if (live.length !== 1 || draft?.status !== 'draft') continue;
    const now = await creditRateNow(tx, note, draft);
    if (!now) continue;
    if (draft.madeBy !== 'rule') {
      if (now !== 'none') await convertAt(tx, ctx, draft, now, ownerId);
      continue;
    }
    await tx
      .update(financeProposals)
      .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
      .where(eq(financeProposals.id, draft.id));
    // Planned as it stands: `ready` again, and booking drafts it, unless the credit now asks about its link, or waits
    // for the owner's rate.
    await saveDossier(
      tx,
      ctx,
      { ...note, version: note.version + 1 },
      {
        ownerId,
        plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
        settled: { by: null },
        from: note.adminId,
      },
    );
    publishFinanceChanged(ctx, ownerId, note.adminId, ['proposals']);
  }
}

/**
 * An edited draft of a credit note at its invoice's rate now: every line in its currency converted again, the rest as
 * the owner left it. Left as it is when it can't be converted exactly (an amount changed in euros).
 */
async function convertAt(
  tx: Tx,
  ctx: ApplyContext,
  draft: ProposalRow,
  rate: HeldRate,
  ownerId: string,
): Promise<void> {
  const accounts = await tx
    .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, draft.adminId));
  const out = linesAtFxRate(draft.lines, rate.rate, {
    baseCurrency: (await booksCurrencyOf(tx, draft.adminId)) ?? 'EUR',
    roundingCode: accounts.find((a) => a.role === 'rounding')?.code ?? null,
    source: rate.source,
    accounts,
  });
  if (!out.ok) return;
  const [saved] = await tx
    .update(financeProposals)
    .set({
      lines: out.lines,
      fxDate: rate.source === 'ecb' ? rate.date : null,
      version: draft.version + 1,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, draft.id))
    .returning();
  if (!saved) return;
  await ctx.emit({
    type: 'finance.proposal_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: saved.adminId,
      proposalId: saved.id,
      version: saved.version,
      kind: saved.kind,
      madeBy: saved.madeBy,
      lineCount: saved.lines.length,
    },
  });
  publishFinanceChanged(ctx, ownerId, saved.adminId, ['proposals']);
}
