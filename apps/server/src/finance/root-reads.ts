/**
 * Finance reads and projections for the runtime's root socket (`managed/root-socket.ts`): resolves the single Finance
 * burrow, lists or fetches businesses in creation order, and builds mailbox test-run settings from enabled mail
 * sources. Keeps all `finance_*` table queries and row types inside Finance.
 */
import { FINANCE_MAIL_TRIAL_FOLDERS_MAX, FinanceMailTrialBody } from '@whombat/core';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { financeAdministrations, financeMailSources } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { AdministrationRow } from './views';

/** The business fields the runtime's root socket reads and returns. */
export type RootFinanceBusiness = Pick<
  AdministrationRow,
  'id' | 'name' | 'legalName' | 'registrationId' | 'addresses' | 'matchByAddress' | 'version'
>;

export function toRootFinanceBusiness(row: RootFinanceBusiness): RootFinanceBusiness {
  return {
    id: row.id,
    name: row.name,
    legalName: row.legalName,
    registrationId: row.registrationId,
    addresses: row.addresses,
    matchByAddress: row.matchByAddress,
    version: row.version,
  };
}

/** The one burrow that has Finance businesses, for a root-socket request that names none. */
export async function financeBurrowId(db: Db | Tx): Promise<string> {
  const rows = await db
    .selectDistinct({ burrowId: financeAdministrations.burrowId })
    .from(financeAdministrations)
    .limit(2);
  const [only, other] = rows;
  if (!only) throw new ApiError('not_found', 'No burrow on this box has Finance businesses.');
  if (other)
    throw new ApiError('bad_request', 'Several burrows have Finance businesses: name one (burrowId).');
  return only.burrowId;
}

/** The burrow's Finance businesses for the root socket, in the order they were created. */
export async function listFinanceBusinessesForRoot(
  db: Db | Tx,
  burrowId: string,
): Promise<RootFinanceBusiness[]> {
  const rows = await db
    .select({
      id: financeAdministrations.id,
      name: financeAdministrations.name,
      legalName: financeAdministrations.legalName,
      registrationId: financeAdministrations.registrationId,
      addresses: financeAdministrations.addresses,
      matchByAddress: financeAdministrations.matchByAddress,
      version: financeAdministrations.version,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId))
    .orderBy(asc(financeAdministrations.createdAt));
  return rows.map(toRootFinanceBusiness);
}

/** One Finance business of the burrow for the root socket, or null when missing. */
export async function financeBusinessForRoot(
  db: Db | Tx,
  burrowId: string,
  administrationId: string,
): Promise<RootFinanceBusiness | null> {
  const [row] = await db
    .select({
      id: financeAdministrations.id,
      name: financeAdministrations.name,
      legalName: financeAdministrations.legalName,
      registrationId: financeAdministrations.registrationId,
      addresses: financeAdministrations.addresses,
      matchByAddress: financeAdministrations.matchByAddress,
      version: financeAdministrations.version,
    })
    .from(financeAdministrations)
    .where(
      and(eq(financeAdministrations.burrowId, burrowId), eq(financeAdministrations.id, administrationId)),
    );
  return row ? toRootFinanceBusiness(row) : null;
}

/** A test run's settings from the saved mail folders that are on: the mailbox with the most, each with its businesses. */
export async function mailTrialSettingsFromSources(
  db: Db | Tx,
  burrowId: string,
): Promise<FinanceMailTrialBody> {
  const rows = await db
    .select({
      connectionId: financeMailSources.connectionId,
      folderId: financeMailSources.folderId,
      adminIds: financeMailSources.adminIds,
    })
    .from(financeMailSources)
    .where(and(eq(financeMailSources.burrowId, burrowId), eq(financeMailSources.enabled, true)))
    .orderBy(desc(financeMailSources.createdAt));
  const byConnection = new Map<string, typeof rows>();
  for (const r of rows) byConnection.set(r.connectionId, [...(byConnection.get(r.connectionId) ?? []), r]);
  const [connectionId, folders] =
    [...byConnection.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!connectionId || !folders?.length)
    throw new ApiError('not_found', 'This burrow has no saved mail folders.');
  return FinanceMailTrialBody.parse({
    connectionId,
    folders: folders
      .slice(0, FINANCE_MAIL_TRIAL_FOLDERS_MAX)
      .map((f) => ({ folderId: f.folderId, administrationIds: f.adminIds })),
  });
}
