/**
 * Finance's questions for the owner about a dossier (`finance_questions`): at most one open question per dossier and
 * reason. Documents raise and settle their own reasons; booking's (`paid_by_other`, `unknown_vat`) are left as booking
 * leaves them. A question the person's own change settled is `answered`; one that stopped mattering by itself (a
 * better copy of the invoice arrived, the dossier was marked not an invoice) is `withdrawn`.
 */
import { type JsonObject, newId, type QuestionReason } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeQuestions } from '../../db/schema/index';
import type { DossierRow, QuestionRow } from './views';

/** The reasons documents ask and settle themselves. */
export const DOCUMENT_REASONS = [
  'choose_administration',
  'unreadable',
  'amounts_mismatch',
  'possible_duplicate',
  'check_fields',
  'credit_link',
] as const satisfies readonly QuestionReason[];
export type DocumentReason = (typeof DOCUMENT_REASONS)[number];

const isDocumentReason = (reason: string): reason is DocumentReason =>
  (DOCUMENT_REASONS as readonly string[]).includes(reason);

/** A dossier's open questions, every reason. */
export function openQuestionsOf(tx: Pick<Tx, 'select'>, dossierId: string): Promise<QuestionRow[]> {
  return tx
    .select()
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, dossierId), eq(financeQuestions.status, 'open')));
}

/** How a question that is no longer needed closes: who settled it, and what they said. */
export interface Settled {
  /** The person whose change settled it; null: nobody did, it stopped mattering. */
  by: string | null;
  answer?: JsonObject;
}

/** What `syncQuestions` changed. */
export interface QuestionChanges {
  asked: number;
  closed: QuestionRow[];
}

/**
 * Brings a dossier's own questions in line with `wanted`: each missing reason is asked (at the dossier's version and
 * administration), each open one of documents' reasons that isn't wanted any more is closed as `settled` says. Every
 * open question, booking's too, moves with the dossier to its administration (or staging).
 */
export async function syncQuestions(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit'>,
  dossier: DossierRow,
  wanted: ReadonlySet<DocumentReason>,
  settled: Settled,
): Promise<QuestionChanges> {
  const open = await openQuestionsOf(tx, dossier.id);
  const have = new Set(open.map((q) => q.reason));
  const missing = [...wanted].filter((r) => !have.has(r));
  if (missing.length)
    await tx.insert(financeQuestions).values(
      missing.map((reason) => ({
        id: newId('financeQuestion'),
        burrowId: ctx.burrow.id,
        dossierId: dossier.id,
        adminId: dossier.adminId,
        reason,
        status: 'open' as const,
        dossierVersion: dossier.version,
        createdAt: ctx.now,
      })),
    );
  const stale = open.filter((q) => isDocumentReason(q.reason) && !wanted.has(q.reason));
  const closed = await closeQuestions(tx, ctx, stale, settled);
  const moved = open.filter((q) => !stale.includes(q) && q.adminId !== dossier.adminId);
  if (moved.length)
    await tx
      .update(financeQuestions)
      .set({ adminId: dossier.adminId })
      .where(
        inArray(
          financeQuestions.id,
          moved.map((q) => q.id),
        ),
      );
  return { asked: missing.length, closed };
}

/** Closes these open questions: answered by the person who settled them, else withdrawn. Emits one event each. */
export async function closeQuestions(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'emit'>,
  questions: readonly QuestionRow[],
  settled: Settled,
): Promise<QuestionRow[]> {
  if (questions.length === 0) return [];
  const status = settled.by ? ('answered' as const) : ('withdrawn' as const);
  const rows = await tx
    .update(financeQuestions)
    .set({
      status,
      answer: settled.answer ?? null,
      answeredAt: ctx.now,
      answeredBy: settled.by,
    })
    .where(
      and(
        inArray(
          financeQuestions.id,
          questions.map((q) => q.id),
        ),
        eq(financeQuestions.status, 'open'),
      ),
    )
    .returning();
  for (const q of rows)
    await ctx.emit({
      type: 'finance.question_answered',
      kind: 'System',
      text: null,
      where: null,
      payload: { questionId: q.id, dossierId: q.dossierId, reason: q.reason, status: q.status },
    });
  return rows;
}
