/**
 * Suppliers and customers (docs/architecture/finance.md): one row per business, shared by the burrow's
 * administrations, found again by the strongest thing a document or a bank line says about it: its VAT id, then its
 * registration id, then an IBAN, then its name as compared (lower case, accents, punctuation and legal-form words left
 * out). What a later sighting adds (a VAT id, an IBAN the row didn't have) is kept on the row it found; nothing it
 * already has is overwritten. A row whose own VAT id or registration id differs from the one the sighting gives is
 * another business, whatever else they share: the sighting doesn't match it, adds nothing to it, and is kept as a
 * business of its own (without an IBAN another business already has).
 */
import { newId } from '@whombat/core';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { financeCounterparties } from '../db/schema/index';

export type CounterpartyRow = typeof financeCounterparties.$inferSelect;
type Reader = Pick<Db | Tx, 'select'>;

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

async function oldest(tx: Reader, where: ReturnType<typeof and>): Promise<CounterpartyRow | null> {
  const [row] = await tx
    .select()
    .from(financeCounterparties)
    .where(where)
    .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id))
    .limit(1);
  return row ?? null;
}

/** Whether a row's own VAT id or registration id says it is another business than the sighting's. */
function conflicts(row: CounterpartyRow, vatId: string | null, registrationId: string | null): boolean {
  return (
    (vatId !== null && row.vatId !== null && row.vatId !== vatId) ||
    (registrationId !== null && row.registrationId !== null && row.registrationId !== registrationId)
  );
}

/**
 * The counterparty these facts point to (see the header for the order), or none; `conflict` when the first one they
 * point to is another business by its own identifiers.
 */
export async function matchCounterparty(
  tx: Reader,
  burrowId: string,
  facts: CounterpartyFacts,
): Promise<{ row: CounterpartyRow | null; conflict: boolean }> {
  const mine = eq(financeCounterparties.burrowId, burrowId);
  const vatId = facts.vatId ? normalizeTaxId(facts.vatId) : null;
  const registrationId = facts.registrationId ? normalizeTaxId(facts.registrationId) : null;
  const iban = facts.iban ? normalizeIban(facts.iban) : null;
  const nameNorm = normalizeCounterpartyName(facts.name);
  const tiers = [
    vatId ? eq(financeCounterparties.vatId, vatId) : null,
    registrationId ? eq(financeCounterparties.registrationId, registrationId) : null,
    iban ? sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb` : null,
    nameNorm ? eq(financeCounterparties.nameNorm, nameNorm) : null,
  ];
  for (const tier of tiers) {
    if (!tier) continue;
    const row = await oldest(tx, and(mine, tier));
    if (row)
      return conflicts(row, vatId, registrationId) ? { row: null, conflict: true } : { row, conflict: false };
  }
  return { row: null, conflict: false };
}

/** The counterparty these facts point to, if one is there and isn't another business by its own identifiers. */
export async function findCounterparty(
  tx: Reader,
  burrowId: string,
  facts: CounterpartyFacts,
): Promise<CounterpartyRow | null> {
  return (await matchCounterparty(tx, burrowId, facts)).row;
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
  const { row: found, conflict } = await matchCounterparty(tx, burrowId, facts);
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
  // Another business by its identifiers keeps the IBAN it has: this one is kept without it until the owner says.
  const ibanTaken =
    conflict && iban
      ? (await oldest(
          tx,
          and(
            eq(financeCounterparties.burrowId, burrowId),
            sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`,
          ),
        )) !== null
      : false;
  const [counterparty] = await tx
    .insert(financeCounterparties)
    .values({
      id: newId('financeCounterparty'),
      burrowId,
      name: facts.name.trim().slice(0, 200),
      nameNorm: normalizeCounterpartyName(facts.name),
      vatId,
      registrationId,
      ibans: iban && !ibanTaken ? [iban] : [],
      country: facts.country ?? null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .returning();
  if (!counterparty) throw new Error('counterparty not stored');
  return { counterparty, created: true };
}
