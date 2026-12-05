/**
 * “Which business?” in bulk (docs/architecture/finance.md, To do). To do puts the questions one answer can settle
 * together in groups (core's `whichBusinessGroups`): documents addressed to the same person who is none of the
 * businesses, else documents from the same supplier. Only documents that wait as nobody answered them yet are grouped,
 * as for the same supplier's offer: bought, in no business with routing asking, not set aside, private, a copy or
 * booked, the question never answered before and nothing the assistant filled in.
 *
 * The owner's answer for a group (`finance_answer_group`) takes the documents To do showed and the owner kept ticked,
 * each at the version shown. Under the box's write lock what waits is read again, and each one that is still the same
 * and still groups under the card's key (also when it is the last one left, the others answered elsewhere) gets what
 * answering it alone gives (`finance_route_dossier`, or *Private*'s putting aside); one that changed, or that waits in
 * another group now, is left as it is and counted. *Private* never marks a supplier for an addressee group (a supplier may bill a business too);
 * for a supplier's group it marks the supplier as the single answer does, once none of its documents waits for the
 * question any more: the owner said *Private* for all of them.
 */
import {
  FINANCE_BUSINESS_GROUP_MAX,
  FINANCE_BUSINESS_GROUPS_MAX,
  FinanceAnswerGroupBody,
  type FinanceAnswerGroupDone,
  type FinanceBusinessGroup,
  type InvoiceParty,
} from '@whombat/core';
import {
  groupName,
  type WhichBusinessWaiting,
  waitingUnderKey,
  whichBusinessGroups,
} from '@whombat/core/finance';
import { FINANCE_BUSINESS_GROUPS_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, isNull, not, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAdministrations, financeCounterparties, financeDossiers } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { financeCommand } from '../module';
import { routingAdministrations } from '../routing/facts';
import type { DossierPayment } from '../todo-pairs';
import { financeRouteDossier, lockDossier, markPrivate, putAsidePrivate } from './commands';
import { BOUGHT, businessQuestion, SETTLED } from './same-supplier';

type Reader = Pick<Db | Tx, 'select'>;

/** The most waiting documents grouping reads, oldest first (To do's own bound). */
const GROUP_SCAN = 5_000;

/** A group's key as To do sends it (the contract's bound), which the owner's answer names it by. */
const shownKey = (key: string) => key.slice(0, 400);

/** Whether a session at `minor` reads To do's groups and a document's `paidFrom`, and may answer a group. */
export const readsBusinessGroups = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_BUSINESS_GROUPS_MINOR;

/** Documents that wait for “Which business?” as nobody answered it yet: what grouping may take. */
function groupable(burrowId: string) {
  return and(
    eq(financeDossiers.burrowId, burrowId),
    inArray(financeDossiers.kind, BOUGHT),
    isNull(financeDossiers.adminId),
    isNull(financeDossiers.setAsideAt),
    isNull(financeDossiers.privateAt),
    isNull(financeDossiers.duplicateOf),
    notInArray(financeDossiers.status, SETTLED),
    sql`${financeDossiers.routing}->>'decision' = 'ask'`,
    businessQuestion('open'),
    not(businessQuestion('answered')),
    sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' = 'assistant')`,
  );
}

const f = financeDossiers.fields;

interface Waiting extends WhichBusinessWaiting {
  version: number;
  supplierName: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  totalGross: number | null;
  currency: string | null;
}

/** A total as stored (minor units as a JSON number), or null when it isn't one. */
function minorAmount(value: string | null): number | null {
  if (value === null || !/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** What waits to be grouped, oldest first, read in the caller's snapshot or transaction. */
async function waitingToGroup(db: Reader, burrowId: string): Promise<Waiting[]> {
  const rows = await db
    .select({
      id: financeDossiers.id,
      version: financeDossiers.version,
      counterpartyId: financeDossiers.counterpartyId,
      party: financeCounterparties.name,
      supplier: sql<string | null>`${f}->'supplier'->>'name'`,
      buyer: sql<InvoiceParty | null>`${f}->'buyer'`,
      invoiceNumber: sql<string | null>`${f}->>'invoiceNumber'`,
      issueDate: sql<string | null>`${f}->>'issueDate'`,
      total: sql<string | null>`coalesce(${f}->>'totalGross', ${f}->>'amountDue')`,
      currency: sql<string | null>`${f}->>'currency'`,
    })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(groupable(burrowId))
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(GROUP_SCAN);
  return rows.map((r) => ({
    dossierId: r.id,
    version: r.version,
    counterpartyId: r.counterpartyId,
    buyer: {
      name: r.buyer?.name ?? null,
      vatId: r.buyer?.vatId ?? null,
      registrationId: r.buyer?.registrationId ?? null,
      address: r.buyer?.address ?? null,
    },
    supplierName: (r.party || r.supplier)?.slice(0, 200) || null,
    invoiceNumber: r.invoiceNumber?.slice(0, 80) || null,
    issueDate: r.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(r.issueDate) ? r.issueDate : null,
    totalGross: minorAmount(r.total),
    currency: r.currency && /^[A-Z]{3}$/.test(r.currency) ? r.currency : null,
  }));
}

/** The groups as core makes them, before the payments are known: To do reads pairs only when there are any. */
export async function businessGroupsOf(db: Reader, burrowId: string) {
  const [waiting, businesses] = await Promise.all([
    waitingToGroup(db, burrowId),
    routingAdministrations(db, burrowId),
  ]);
  return whichBusinessGroups(waiting, businesses).slice(0, FINANCE_BUSINESS_GROUPS_MAX);
}

/** The groups as To do sends them, each document with the business whose account paid it when To do knows. */
export function toBusinessGroups(
  groups: Awaited<ReturnType<typeof businessGroupsOf>>,
  paymentOfDossier: ReadonlyMap<string, DossierPayment>,
): FinanceBusinessGroup[] {
  return groups.map((g) => {
    const name = groupName(g.members.map((m) => (g.by === 'addressee' ? m.buyer.name : m.supplierName)));
    return {
      by: g.by,
      key: shownKey(g.key),
      name: name ? name.slice(0, 200) : null,
      dossiers: g.members.slice(0, FINANCE_BUSINESS_GROUP_MAX).map((m) => ({
        id: m.dossierId,
        version: m.version,
        counterpartyId: m.counterpartyId,
        supplierName: m.supplierName,
        invoiceNumber: m.invoiceNumber,
        issueDate: m.issueDate,
        totalGross: m.totalGross,
        currency: m.currency,
        paidFromAdministrationId: paymentOfDossier.get(m.dossierId)?.administrationId ?? null,
      })),
      waiting: g.members.length,
    };
  });
}

/** The supplier a supplier group's key names; null for an addressee group. */
const supplierOfKey = (by: FinanceAnswerGroupBody['by'], key: string) =>
  by === 'supplier' && key.startsWith('supplier:') ? key.slice('supplier:'.length) : null;

export const financeAnswerGroup = financeCommand({
  name: 'finance_answer_group',
  schema: FinanceAnswerGroupBody,
  // Only the owner's own answer: the assistant answers one invoice at a time, on its card.
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceAnswerGroupDone> {
    const { answer } = input;
    if (answer.to === 'business') {
      const [admin] = await tx
        .select({ id: financeAdministrations.id })
        .from(financeAdministrations)
        .where(
          and(
            eq(financeAdministrations.id, answer.administrationId),
            eq(financeAdministrations.burrowId, ctx.burrow.id),
          ),
        );
      if (!admin) throw notFound('Administration');
    }
    const shown = new Map(input.dossiers.map((d) => [d.id, d.version]));
    // What groups under the card's key now, from what waits: also the one left of a group of two whose other was
    // answered elsewhere. A shown document that waits no more, or that waits in another group since (a new bill to the
    // same person puts a supplier's invoice in that person's group without changing the invoice), counts as changed.
    // Read once, before any answer, as answering one may break the group up for the rest.
    const still = waitingUnderKey(
      await waitingToGroup(tx, ctx.burrow.id),
      await routingAdministrations(tx, ctx.burrow.id),
      input.by,
      (key) => shownKey(key) === input.key,
    ).filter((m) => shown.has(m.dossierId));
    const supplier = supplierOfKey(input.by, input.key);
    let done = 0;
    for (const { dossierId: id } of still) {
      const row = await lockDossier(tx, ctx, id);
      // Answering one may change another (a credit note linked to its invoice, a receipt that gives way): only one
      // that is still as shown is answered.
      if (row.version !== shown.get(id) || row.adminId !== null) continue;
      if (answer.to === 'business')
        await financeRouteDossier.apply(tx, ctx, {
          dossierId: id,
          expectedVersion: row.version,
          administrationId: answer.administrationId,
        });
      else await putAsidePrivate(tx, ctx, row, ownerId, { markSupplier: false });
      done++;
    }
    let supplierPrivate = false;
    if (answer.to === 'private' && supplier && done > 0) {
      // The supplier's whole lot said private: marked as one answer marks it, so its next mail that names none of the
      // businesses is left alone. One still waiting (left out, changed, or arrived since) keeps the supplier unmarked.
      const [left] = await tx
        .select({ id: financeDossiers.id })
        .from(financeDossiers)
        .where(
          and(
            eq(financeDossiers.burrowId, ctx.burrow.id),
            eq(financeDossiers.counterpartyId, supplier),
            businessQuestion('open'),
          ),
        )
        .limit(1);
      if (!left) {
        await markPrivate(tx, ctx, [supplier], true);
        supplierPrivate = true;
      }
    }
    return { done, changed: input.dossiers.length - done, supplierPrivate };
  },
});
