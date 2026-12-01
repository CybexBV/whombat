/**
 * Suppliers and customers (docs/architecture/finance.md): one row per business, shared by the burrow's
 * administrations, found again by the strongest thing a document or a bank line says about it: its VAT id, then its
 * registration id, then an IBAN, then its name as compared (lower case, accents, punctuation and legal-form words left
 * out). What a later sighting adds (a VAT id, an IBAN the row didn't have) is kept on the row it found; nothing it
 * already has is overwritten.
 */
import { newId } from '@whombat/core';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import { financeCounterparties } from '../db/schema/index';

export type CounterpartyRow = typeof financeCounterparties.$inferSelect;

/** Words for a legal form, which say nothing about which business it is. */
const LEGAL_FORMS = new Set([
  'bv',
  'nv',
  'vof',
  'cv',
  'bvba',
  'vzw',
  'ltd',
  'limited',
  'llc',
  'llp',
  'inc',
  'corp',
  'plc',
  'gmbh',
  'ag',
  'kg',
  'ug',
  'sa',
  'sas',
  'sarl',
  'srl',
  'spa',
  'ab',
  'as',
  'oy',
  'eenmanszaak',
]);

/** A business's name as compared: `Acme Supplies B.V.` and `ACME supplies bv` are the same. */
export function normalizeCounterpartyName(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const kept = words.filter((w) => !LEGAL_FORMS.has(w));
  // A name that is only a legal form keeps its words.
  return (kept.length > 0 ? kept : words).join(' ');
}

/** A VAT id or a registration id as compared: capitals, without spaces, dots or dashes. */
export function normalizeTaxId(value: string): string {
  return value.toUpperCase().replace(/[\s.-]/g, '');
}

/** An IBAN as stored: capitals, without spaces. */
export function normalizeIban(value: string): string {
  return value.toUpperCase().replace(/\s/g, '');
}

export interface CounterpartyFacts {
  name: string;
  vatId?: string | null;
  registrationId?: string | null;
  iban?: string | null;
  country?: string | null;
}

/** The most IBANs one counterparty keeps. */
const IBANS_MAX = 10;

async function oldest(tx: Tx, where: ReturnType<typeof and>): Promise<CounterpartyRow | null> {
  const [row] = await tx
    .select()
    .from(financeCounterparties)
    .where(where)
    .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id))
    .limit(1);
  return row ?? null;
}

/** The counterparty these facts point to, if one is there (see the header for the order). */
export async function findCounterparty(
  tx: Tx,
  burrowId: string,
  facts: CounterpartyFacts,
): Promise<CounterpartyRow | null> {
  const mine = eq(financeCounterparties.burrowId, burrowId);
  const vatId = facts.vatId ? normalizeTaxId(facts.vatId) : null;
  if (vatId) {
    const row = await oldest(tx, and(mine, eq(financeCounterparties.vatId, vatId)));
    if (row) return row;
  }
  const registrationId = facts.registrationId ? normalizeTaxId(facts.registrationId) : null;
  if (registrationId) {
    const row = await oldest(tx, and(mine, eq(financeCounterparties.registrationId, registrationId)));
    if (row) return row;
  }
  const iban = facts.iban ? normalizeIban(facts.iban) : null;
  if (iban) {
    const row = await oldest(
      tx,
      and(mine, sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`),
    );
    if (row) return row;
  }
  const nameNorm = normalizeCounterpartyName(facts.name);
  if (!nameNorm) return null;
  return oldest(tx, and(mine, eq(financeCounterparties.nameNorm, nameNorm)));
}

/** Finds the counterparty these facts point to, adding what it didn't know yet, or makes one. */
export async function findOrCreateCounterparty(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  facts: CounterpartyFacts,
): Promise<{ counterparty: CounterpartyRow; created: boolean }> {
  const burrowId = ctx.burrow.id;
  const vatId = facts.vatId ? normalizeTaxId(facts.vatId) : null;
  const registrationId = facts.registrationId ? normalizeTaxId(facts.registrationId) : null;
  const iban = facts.iban ? normalizeIban(facts.iban) : null;
  const found = await findCounterparty(tx, burrowId, facts);
  if (found) {
    const ibans =
      iban && !found.ibans.includes(iban) && found.ibans.length < IBANS_MAX
        ? [...found.ibans, iban]
        : found.ibans;
    const adds = {
      ...(vatId && !found.vatId ? { vatId } : {}),
      ...(registrationId && !found.registrationId ? { registrationId } : {}),
      ...(facts.country && !found.country ? { country: facts.country } : {}),
      ...(ibans !== found.ibans ? { ibans } : {}),
    };
    if (Object.keys(adds).length === 0) return { counterparty: found, created: false };
    const [updated] = await tx
      .update(financeCounterparties)
      .set({ ...adds, updatedAt: ctx.now })
      .where(eq(financeCounterparties.id, found.id))
      .returning();
    return { counterparty: updated ?? found, created: false };
  }
  const [counterparty] = await tx
    .insert(financeCounterparties)
    .values({
      id: newId('financeCounterparty'),
      burrowId,
      name: facts.name.trim().slice(0, 200),
      nameNorm: normalizeCounterpartyName(facts.name),
      vatId,
      registrationId,
      ibans: iban ? [iban] : [],
      country: facts.country ?? null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .returning();
  if (!counterparty) throw new Error('counterparty not stored');
  return { counterparty, created: true };
}
