/**
 * Adding or changing a mail source (docs/architecture/finance.md, "Mail intake"), the one way the owner's Mail dialog
 * and root on the box (`managed/root-socket.ts`) both do it: only the owner's own mail connections, a folder new to the
 * source checked with the provider and named as the provider names it, saved by the caller's commit, and read by the
 * intake right after.
 */
import type { FinanceMailSource, FinanceMailSourceUpsertBody } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { financeMailSources } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import type { Services } from '../../services';
import type { financeMailSourceUpsert } from '../commands/mail';
import { financeMailIntakeFor } from './intake';
import { folderChoice, foldersOf } from './mailbox';
import { mailSourceOf, ownerMailConnection } from './sources';

/** What a source is saved with. A folder new to the source takes the provider's name, so the name may be left out. */
export type MailSourceSave = Omit<FinanceMailSourceUpsertBody, 'folderName'> & { folderName?: string };

type UpsertInput = z.input<(typeof financeMailSourceUpsert)['schema']>;

/**
 * Saves a source through `commit` (the route's as the signed-in owner, root's as the owner) and starts reading it.
 * Throws not found for a connection that isn't the owner's, a source of another burrow or a folder the provider doesn't
 * list.
 */
export async function saveMailSource(
  services: Services,
  burrowId: string,
  body: MailSourceSave,
  commit: (input: UpsertInput) => Promise<{ id: string }>,
): Promise<FinanceMailSource> {
  const conn = await ownerMailConnection(services.db, burrowId, body.connectionId);
  const [existing] = body.id
    ? await services.db
        .select()
        .from(financeMailSources)
        .where(and(eq(financeMailSources.id, body.id), eq(financeMailSources.burrowId, burrowId)))
    : [];
  if (body.id && !existing) throw notFound('Mail source');
  // A folder new to this source is checked with the provider, and its name is the provider's own.
  let folderName = existing?.folderName ?? body.folderName ?? body.folderId;
  if (!existing || existing.connectionId !== body.connectionId || existing.folderId !== body.folderId) {
    const folder = (await foldersOf(services, conn)).find((f) => f.id === body.folderId);
    if (!folder) throw notFound('Mail folder');
    folderName = folderChoice(folder).name;
  }
  const row = await commit({ ...body, folderName, provider: conn.provider });
  financeMailIntakeFor(services).nudge(row.id);
  return mailSourceOf(services.db, burrowId, row.id);
}
