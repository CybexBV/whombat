/**
 * The same answer for a supplier's other invoices (docs/architecture/finance.md, “Dossiers, routing and questions”).
 * Once the owner answers “Which business?” for one invoice, the answer's own command lists the other invoices from that
 * supplier that still wait for the same question and may take that answer (`withSameSupplierOffer`), read from the row
 * it just saved. Only for what the owner bought from that supplier: a sale's answer offers nothing. The owner's yes sends
 * that offer back (`finance_same_supplier`): while the answer still holds on the answered invoice, for the supplier
 * offered, each listed one that still waits, at the version the offer read when it carried versions, gets what
 * answering it alone does, oldest first, except that *Private* never marks the supplier: that stays the owner's own
 * answer to one invoice. One read again or edited since is left as it is and offered again as it is now; *Private*
 * only with the versions (an app from before them is offered none). Nothing the offer didn't list, and nothing
 * remembered as a rule: without the owner's yes nothing happens.
 */
import {
  FINANCE_SAME_SUPPLIER_MAX,
  FinanceCounterpartyId,
  type FinanceDossier,
  FinanceDossierId,
  type FinanceRouting,
  type FinanceSameSupplier,
  FinanceSameSupplierAnswer,
  type FinanceSameSupplierDone,
} from '@whombat/core';
import { FINANCE_DOCUMENT_GUESSES_MINOR, FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, isNull, ne, not, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CommandDef } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeCounterparties, financeDossiers, financeQuestions } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { financeCommand, financeError } from '../module';
import { financeActOnDossier, financeRouteDossier, lockDossier, putAsidePrivate } from './commands';
import { type DossierRow, isSetAside } from './views';

type Reader = Pick<Db | Tx, 'select'>;

/**
 * What a supplier sells the owner: invoices, credit notes and receipts, and a document whose kind wasn't told (read as
 * its sender's, as *Private* reads it). Only these offer the same answer and take it: the ask is about a supplier's
 * bills, and a sale's answer says nothing about a purchase from that party.
 */
export const BOUGHT = ['purchase_invoice', 'purchase_credit_note', 'receipt', 'other'];
const bought = (kind: string) => BOUGHT.includes(kind);

/** Statuses that never wait for a business: booked, a copy of another, or no invoice. */
export const SETTLED = ['booked', 'duplicate', 'not_invoice'];

/** Routing reasons where nothing on the invoice points to any business, as on a private supplier's bills. */
const NAMES_NONE = ['no_evidence', 'not_ours'];

/** Whose invoices an offer is about: the answered one's supplier, and the answer it got. */
interface Offered {
  burrowId: string;
  sourceId: string;
  counterpartyId: string;
  answer: FinanceSameSupplierAnswer;
}

/** Whether a session at `minor` hears of the other invoices and may answer them alike. */
export const readsSameSupplier = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_SAME_SUPPLIER_MINOR;

/**
 * An offer as a session at `minor` reads it: without the invoices' versions before they came, and then none for
 * *Private*, whose yes needs them (that app would set aside an invoice read again since, as it was before).
 */
export function sameSupplierFor(
  offer: FinanceSameSupplier,
  minor: number | undefined,
): FinanceSameSupplier | null {
  if (minor === undefined || minor >= FINANCE_DOCUMENT_GUESSES_MINOR) return offer;
  if (offer.answer.to === 'private') return null;
  const { versions: _versions, ...older } = offer;
  return older;
}

/** What a yes did, as a session at `minor` reads it. */
export function sameSupplierDoneFor(done: FinanceSameSupplierDone, minor: number | undefined) {
  if (!done.next) return done;
  const next = sameSupplierFor(done.next, minor);
  return next ? { ...done, next } : { done: done.done, left: done.left };
}

/** A dossier whose “Which business?” question is open, or answered: someone already chose for it. */
export const businessQuestion = (status: 'open' | 'answered') =>
  sql`exists (select 1 from ${financeQuestions} q where q.dossier_id = ${financeDossiers.id}
    and q.reason = 'choose_administration' and q.status = ${status})`;

/**
 * Whether an invoice's own evidence lets it take the answer: a business only when its routing names none, or names
 * that one among others; private only when it names no business at all (one that names a business, even weakly, is
 * the businesses' to sort out, as for a private supplier's next invoices).
 */
function fitsAnswer(routing: FinanceRouting | null, answer: FinanceSameSupplierAnswer): boolean {
  if (answer.to === 'private') return NAMES_NONE.includes(routing?.reason ?? '');
  const candidates = routing?.candidates ?? [];
  return candidates.length === 0 || candidates.includes(answer.administrationId);
}

/** `fitsAnswer` in the query. */
function fitsAnswerWhere(answer: FinanceSameSupplierAnswer) {
  const routing = financeDossiers.routing;
  if (answer.to === 'private') return sql`${routing}->>'reason' in ('no_evidence', 'not_ours')`;
  return sql`(jsonb_array_length(coalesce(${routing}->'candidates', '[]'::jsonb)) = 0
    or ${routing}->'candidates' @> jsonb_build_array(${answer.administrationId}::text))`;
}

/**
 * The supplier's other invoices that wait for “Which business?” as nobody answered it yet: in no business with routing
 * asking, not set aside, private, a copy or booked; no business chosen for them before (an answered question: the
 * owner who brought a private invoice back meant it), nothing the assistant filled in, which routing never acts on, and
 * nothing on them that points elsewhere than the answer.
 */
function waitingLike(o: Offered) {
  return and(
    eq(financeDossiers.burrowId, o.burrowId),
    eq(financeDossiers.counterpartyId, o.counterpartyId),
    ne(financeDossiers.id, o.sourceId),
    inArray(financeDossiers.kind, BOUGHT),
    isNull(financeDossiers.adminId),
    isNull(financeDossiers.setAsideAt),
    isNull(financeDossiers.privateAt),
    isNull(financeDossiers.duplicateOf),
    notInArray(financeDossiers.status, SETTLED),
    sql`${financeDossiers.routing}->>'decision' = 'ask'`,
    fitsAnswerWhere(o.answer),
    businessQuestion('open'),
    not(businessQuestion('answered')),
    sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' = 'assistant')`,
  );
}

/** Whether a dossier still waits as `waitingLike` chose it, read again under its lock. */
function stillWaits(row: DossierRow, o: Offered): boolean {
  return (
    row.counterpartyId === o.counterpartyId &&
    bought(row.kind) &&
    row.adminId === null &&
    row.setAsideAt === null &&
    row.privateAt === null &&
    row.duplicateOf === null &&
    !SETTLED.includes(row.status) &&
    row.routing?.decision === 'ask' &&
    fitsAnswer(row.routing, o.answer)
  );
}

/**
 * Whether the answer is still in effect on the answered invoice, for the supplier the offer named, and it is still one
 * the owner bought: a business while it is a live invoice in that business by the person's own choice (not set aside,
 * no copy, not private); private while it is put aside as private. Otherwise the offer repeats an answer the owner has
 * since taken back. A receipt that became its waiting invoice's copy as it was answered (the invoice took its place and
 * business) offers nothing: such pairs settle as their mail arrives, and the owner's next answer offers again.
 */
function inEffect(source: DossierRow, o: Omit<Offered, 'burrowId' | 'sourceId'>): boolean {
  if (source.counterpartyId !== o.counterpartyId || !bought(source.kind)) return false;
  if (o.answer.to === 'private') return source.privateAt !== null && isSetAside(source);
  return (
    source.adminId === o.answer.administrationId &&
    source.routing?.decision === 'assigned' &&
    source.routing.rule === 'person' &&
    source.status !== 'not_invoice' &&
    source.status !== 'duplicate' &&
    source.duplicateOf === null &&
    source.setAsideAt === null &&
    source.privateAt === null
  );
}

/** The offer for what waits like `o`: how many in all, and the oldest `max` of them. */
async function offerFor(db: Reader, o: Offered, max: number): Promise<FinanceSameSupplier | null> {
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(financeDossiers)
    .where(waitingLike(o));
  if (!count?.n) return null;
  const rows = await db
    .select({ id: financeDossiers.id, version: financeDossiers.version })
    .from(financeDossiers)
    .where(waitingLike(o))
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(max);
  if (rows.length === 0) return null;
  const [party] = await db
    .select({ name: financeCounterparties.name })
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, o.counterpartyId));
  return {
    counterpartyId: o.counterpartyId,
    name: party?.name || null,
    answer: o.answer,
    dossierIds: rows.map((r) => r.id),
    versions: rows.map((r) => r.version),
    waiting: Math.max(count.n, rows.length),
  };
}

/** Whether the dossier waits for “Which business?” now: read before an answer, so only that answer offers more. */
async function waitsForBusiness(db: Reader, burrowId: string, dossierId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        eq(financeDossiers.id, dossierId),
        businessQuestion('open'),
      ),
    );
  return !!row;
}

/**
 * After the owner's `answer` to one invoice: the others from its supplier that wait for the same question, if any, and
 * only while the answer is in effect on it. Read in the answer's own transaction, so it counts for the supplier the
 * answer saved.
 */
export async function sameSupplierOffer(
  db: Reader,
  burrowId: string,
  dossierId: string,
  answer: FinanceSameSupplierAnswer,
  max = FINANCE_SAME_SUPPLIER_MAX,
): Promise<FinanceSameSupplier | null> {
  const [source] = await db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.burrowId, burrowId), eq(financeDossiers.id, dossierId)));
  if (!source?.counterpartyId) return null;
  const offered = { burrowId, sourceId: source.id, counterpartyId: source.counterpartyId, answer };
  return inEffect(source, offered) ? offerFor(db, offered, max) : null;
}

/** An answer to one invoice, and the offer for its supplier's others when it answered “Which business?”. */
export interface AnsweredWithOffer {
  dossier: FinanceDossier;
  sameSupplier: FinanceSameSupplier | null;
}

/**
 * `command` (an answer to one invoice) that also makes the offer, in its own transaction under the write lock: whether
 * the invoice waited for “Which business?” is read before the answer and the offer after it, from the row it saved, so
 * no other change comes in between. It is the same command to the pipeline (its name, input and key), so it records,
 * asks and refuses as the answer alone does. `answerOf` says which answer an input gives, or null when it gives none.
 */
export function withSameSupplierOffer<S extends z.ZodType>(
  command: CommandDef<S, FinanceDossier>,
  answerOf: (input: z.output<S>) => { dossierId: string; answer: FinanceSameSupplierAnswer } | null,
): CommandDef<S, AnsweredWithOffer> {
  return {
    name: command.name,
    schema: command.schema,
    ...(command.requiredKey ? { requiredKey: command.requiredKey } : {}),
    async apply(tx, ctx, input) {
      const given = answerOf(input);
      const asked = given ? await waitsForBusiness(tx, ctx.burrow.id, given.dossierId) : false;
      const dossier = await command.apply(tx, ctx, input);
      const sameSupplier =
        given && asked ? await sameSupplierOffer(tx, ctx.burrow.id, given.dossierId, given.answer) : null;
      return { dossier, sameSupplier };
    },
  };
}

/** The owner's choice of a business for one invoice, with the offer for the supplier's others. */
export const financeRouteDossierOffering = withSameSupplierOffer(financeRouteDossier, (input) => ({
  dossierId: input.dossierId,
  answer: { to: 'business', administrationId: input.administrationId },
}));

/** What the owner does with one invoice; calling it private is an answer to “Which business?” too (for none). */
export const financeActOnDossierOffering = withSameSupplierOffer(financeActOnDossier, (input) =>
  input.act.action === 'private' ? { dossierId: input.dossierId, answer: { to: 'private' } } : null,
);

export const financeSameSupplier = financeCommand({
  name: 'finance_same_supplier',
  schema: z.object({
    dossierId: FinanceDossierId,
    counterpartyId: FinanceCounterpartyId,
    answer: FinanceSameSupplierAnswer,
    dossierIds: z.array(FinanceDossierId).min(1).max(FINANCE_SAME_SUPPLIER_MAX),
    /** The version of each of `dossierIds` as the offer read them; an older app sends none. */
    versions: z.array(z.number().int().min(1)).min(1).max(FINANCE_SAME_SUPPLIER_MAX).optional(),
    /** A smaller bound for the next offer, for tests. */
    max: z.number().int().min(1).max(FINANCE_SAME_SUPPLIER_MAX).optional(),
  }),
  // Only the owner's own yes: the assistant answers one invoice at a time, on its card.
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceSameSupplierDone> {
    const source = await lockDossier(tx, ctx, input.dossierId);
    // An offer left on screen after the answer was taken back, or the supplier changed, elsewhere would give the wrong
    // invoices an answer the owner no longer gives: they answer again and get a fresh offer.
    if (!inEffect(source, input))
      throw financeError('not_ready', 'This invoice changed since you answered it. Answer it again first.', {
        reason: 'same_supplier_changed',
      });
    // Setting invoices aside takes them out of the books unseen: only at the versions the owner saw them at. An app from
    // before the versions sends none, also for an offer it showed before the update.
    if (input.answer.to === 'private' && !input.versions)
      throw financeError('stale', 'Nothing was set aside: answer these invoices one at a time.', {
        reason: 'same_supplier_unseen',
      });
    const offered: Offered = {
      burrowId: ctx.burrow.id,
      sourceId: source.id,
      counterpartyId: input.counterpartyId,
      answer: input.answer,
    };
    // Chosen under the box's write lock, among those the offer listed: one placed, set aside or booked since is simply
    // not among them, and one that arrived since waits for its own yes.
    const rows = await tx
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(and(inArray(financeDossiers.id, input.dossierIds), waitingLike(offered)))
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
    // The version each was offered at: one read again or edited since stays as it is, and the next offer shows it as
    // it is now, so nothing is answered that the owner didn't see.
    const shown = input.versions ? new Map(input.dossierIds.map((id, i) => [id, input.versions?.[i]])) : null;
    if (shown && input.versions?.length !== input.dossierIds.length)
      throw badRequest('One version for each invoice.');
    let done = 0;
    for (const { id } of rows) {
      const row = await lockDossier(tx, ctx, id);
      // Answering one may change another (a credit note linked to its invoice): only one still waiting is answered.
      if (!stillWaits(row, offered) || (shown && row.version !== shown.get(id))) continue;
      // Each as the owner's own answer to it alone, with what it settles and starts. *Private* puts it aside and never
      // marks the supplier: the owner may have taken that back since the offer, and only their own answer to one
      // invoice says it.
      if (input.answer.to === 'business')
        await financeRouteDossier.apply(tx, ctx, {
          dossierId: id,
          expectedVersion: row.version,
          administrationId: input.answer.administrationId,
        });
      else await putAsidePrivate(tx, ctx, row, ownerId, { markSupplier: false });
      done++;
    }
    const next = await offerFor(tx, offered, input.max ?? FINANCE_SAME_SUPPLIER_MAX);
    return next ? { done, left: next.waiting, next } : { done, left: 0 };
  },
});
