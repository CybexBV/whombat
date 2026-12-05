/**
 * A supplier's or customer's name follows its documents (docs/architecture/finance.md, suppliers and customers). The
 * name is set from the first document that made the row, and a sighting never overwrites it (`counterparties.ts`), so
 * a first reading that got the name wrong (the bank's name, the buyer's, a name cut at an `&`) kept it after the
 * documents were read again right. The hourly round, first soon after a start, gives each row the name most of its
 * documents give, the newest of them when as many give another; a row no document names keeps its own. Names compare as
 * the row's own matching compares them (`normalizeCounterpartyName`), so a different spelling of the same name changes
 * nothing. Nobody renames a row by hand, so every name is Whombat's to put right.
 */
import { FinanceCounterpartyId } from '@whombat/core';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../db/client';
import { financeCounterparties, financeDossiers, financeModule } from '../db/schema/index';
import type { Services } from '../services';
import { normalizeCounterpartyName } from './counterparties';
import { loggedError } from './log';
import { financeCommand, publishFinanceChanged } from './module';
import { financePrincipal } from './principal';

/** How many rows one round renames at most; the rest wait for the next round. */
export const NAMES_AGAIN_BATCH = 200;

/** A document's say about its other party: the name it gives and when it arrived. */
export interface NameSighting {
  name: string | null;
  at: Date;
}

/**
 * The name `sightings` give a row: the one most of them give (as compared), the newest of those when as many give
 * another, spelled as the newest that gives it spells it. Null when none gives a name. Pure.
 */
export function nameFromDocuments(sightings: readonly NameSighting[]): string | null {
  const groups = new Map<string, { count: number; newest: NameSighting & { name: string } }>();
  for (const s of sightings) {
    const name = s.name?.trim();
    if (!name) continue;
    const norm = normalizeCounterpartyName(name);
    if (!norm) continue;
    const group = groups.get(norm);
    if (!group) groups.set(norm, { count: 1, newest: { name, at: s.at } });
    else {
      group.count += 1;
      if (s.at >= group.newest.at) group.newest = { name, at: s.at };
    }
  }
  let best: { count: number; newest: NameSighting & { name: string } } | null = null;
  for (const group of groups.values()) {
    if (!best || group.count > best.count || (group.count === best.count && group.newest.at > best.newest.at))
      best = group;
  }
  return best ? best.newest.name.slice(0, 200) : null;
}

/** The documents that name a supplier or customer: invoices, credit notes and receipts. */
const NAMING_KINDS = [
  'purchase_invoice',
  'purchase_credit_note',
  'sales_invoice',
  'sales_credit_note',
  'receipt',
] as const;

/**
 * Documents that count: a copy says what its original says (counted once), and a letter that is no invoice or one that
 * couldn't be read names nobody.
 */
const NAMING_STATUSES = ['new', 'needs_review', 'ready', 'proposed', 'booked'] as const;

const f = financeDossiers.fields;

/** What each row's documents say about it, for the rows given (all of the burrow's without), oldest first. Reads only. */
async function sightingsOf(
  db: Pick<Tx, 'select'>,
  burrowId: string,
  counterpartyIds?: readonly string[],
): Promise<Map<string, NameSighting[]>> {
  const rows = await db
    .select({
      counterpartyId: financeDossiers.counterpartyId,
      // The other party's block: the customer on a sale, the supplier on the rest.
      name: sql<string | null>`case when ${financeDossiers.kind} in ('sales_invoice', 'sales_credit_note')
        then ${f}->'buyer'->>'name' else ${f}->'supplier'->>'name' end`,
      createdAt: financeDossiers.createdAt,
    })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        isNotNull(financeDossiers.counterpartyId),
        inArray(financeDossiers.kind, [...NAMING_KINDS]),
        inArray(financeDossiers.status, [...NAMING_STATUSES]),
        counterpartyIds ? inArray(financeDossiers.counterpartyId, [...counterpartyIds]) : undefined,
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
  const out = new Map<string, NameSighting[]>();
  for (const r of rows) {
    if (!r.counterpartyId) continue;
    const list = out.get(r.counterpartyId) ?? [];
    list.push({ name: r.name, at: r.createdAt });
    out.set(r.counterpartyId, list);
  }
  return out;
}

export const financeNameCounterpartyAgain = financeCommand({
  name: 'finance_name_counterparty_again',
  schema: z.object({ counterpartyId: FinanceCounterpartyId }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ changed: boolean }> {
    const [row] = await tx
      .select()
      .from(financeCounterparties)
      .where(
        and(
          eq(financeCounterparties.id, input.counterpartyId),
          eq(financeCounterparties.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!row) return { changed: false };
    const name = nameFromDocuments((await sightingsOf(tx, ctx.burrow.id, [row.id])).get(row.id) ?? []);
    const nameNorm = name ? normalizeCounterpartyName(name) : '';
    if (!name || nameNorm === row.nameNorm) return { changed: false };
    await tx
      .update(financeCounterparties)
      .set({ name, nameNorm, updatedAt: ctx.now })
      .where(eq(financeCounterparties.id, row.id));
    publishFinanceChanged(ctx, ownerId, null, ['dossiers', 'proposals', 'entries', 'bank']);
    return { changed: true };
  },
});

/**
 * Gives every row on a box with Finance on the name its documents give (see the header): reads first, and only a row
 * whose name would change is saved, by its own command signed by Finance's signer; one that fails is logged and tried
 * in a later round.
 */
export async function nameCounterpartiesAgain(
  services: Services,
  signal?: AbortSignal,
  options: { batch?: number } = {},
): Promise<{ changed: number; failed: number }> {
  const done = { changed: 0, failed: 0 };
  const burrowIds = (
    await services.db
      .select({ burrowId: financeModule.burrowId })
      .from(financeModule)
      .where(eq(financeModule.enabled, true))
  ).map((r) => r.burrowId);
  let left = options.batch ?? NAMES_AGAIN_BATCH;
  for (const burrowId of burrowIds) {
    if (signal?.aborted || left <= 0) break;
    const sightings = await sightingsOf(services.db, burrowId);
    if (sightings.size === 0) continue;
    const rows = await services.db
      .select({ id: financeCounterparties.id, nameNorm: financeCounterparties.nameNorm })
      .from(financeCounterparties)
      .where(
        and(
          eq(financeCounterparties.burrowId, burrowId),
          inArray(financeCounterparties.id, [...sightings.keys()]),
        ),
      );
    const wrong = rows.filter((r) => {
      const name = nameFromDocuments(sightings.get(r.id) ?? []);
      return name !== null && normalizeCounterpartyName(name) !== r.nameNorm;
    });
    if (wrong.length === 0) continue;
    const actorId = await financePrincipal.ensure(services, burrowId);
    for (const r of wrong) {
      if (signal?.aborted || left <= 0) break;
      left -= 1;
      try {
        const res = await services.pipeline.commit(
          financeNameCounterpartyAgain,
          { counterpartyId: r.id },
          { burrowId, actorId },
        );
        if (res.status === 'ok' && res.result.changed) done.changed += 1;
      } catch (err) {
        done.failed += 1;
        services.log.warn(
          { err: loggedError(err), counterpartyId: r.id },
          'finance: a name wasn’t put right',
        );
      }
    }
  }
  if (done.changed > 0 || done.failed > 0) services.log.info(done, 'finance: names put right from documents');
  return done;
}
