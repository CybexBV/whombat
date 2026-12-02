/**
 * Finance's mail routes (docs/architecture/finance.md, "Mail intake"): the folders Finance reads invoices from. Owner
 * only (`financeRoute`), and only the owner's own mail connections; their sign-in stays sealed with the connection as
 * it is. A new folder is checked with the provider before it is saved, and the intake reads it right after.
 */
import { api } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { folderMailReader } from '../../connectors/folder-mail';
import { ConnectionUnavailableError, type MailFolder } from '../../connectors/types';
import { financeMailSources } from '../../db/schema/index';
import { ApiError, notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import type { Services } from '../../services';
import { financeMailBackfill, financeMailSourceRemove, financeMailSourceUpsert } from '../commands/mail';
import { loggedError } from '../log';
import { financeMailIntakeFor } from '../mail/intake';
import { type ConnectionRow, listMailSources, mailSourceOf, ownerMailConnection } from '../mail/sources';
import { financeError, financeRoute } from '../module';

const F = api.finance;

/** The folders or labels of one of the owner's mail connections, as the provider lists them now. */
async function foldersOf(services: Services, conn: ConnectionRow): Promise<MailFolder[]> {
  const reader = folderMailReader(services, conn.provider);
  if (!reader)
    throw financeError('not_built', 'Finance can’t read this kind of mailbox yet.', {
      provider: conn.provider,
    });
  try {
    const token = await services.google.tokens.accessFor(conn.accountId, conn.provider);
    return await reader.mailFolders(token);
  } catch (err) {
    if (err instanceof ConnectionUnavailableError)
      throw new ApiError('sign_in_required', 'Sign in to this mailbox again in Settings → Connections.', {
        details: { reason: err.reason },
      });
    if (err instanceof ApiError) throw err;
    services.log.warn({ err: loggedError(err) }, 'finance mail: folders unread');
    throw new ApiError(
      'unavailable',
      'This mailbox’s folders can’t be read right now. Try again in a moment.',
    );
  }
}

const choice = (f: MailFolder): MailFolder => ({ id: f.id.slice(0, 300), name: f.name.slice(0, 200) });

export const financeMailRoutes: RouteDef[] = [
  financeRoute(F.mailSourcesList, async ({ access, services }) => ({
    sources: await listMailSources(services.db, access.burrow.id),
  })),

  financeRoute(F.mailSourcesFolders, async ({ access, services, query }) => {
    const conn = await ownerMailConnection(services.db, access.burrow.id, query.connectionId);
    return { folders: (await foldersOf(services, conn)).slice(0, 1000).map(choice) };
  }),

  financeRoute(F.mailSourcesUpsert, async (ctx) => {
    const { services, access, body } = ctx;
    const conn = await ownerMailConnection(services.db, access.burrow.id, body.connectionId);
    const [existing] = body.id
      ? await services.db
          .select()
          .from(financeMailSources)
          .where(and(eq(financeMailSources.id, body.id), eq(financeMailSources.burrowId, access.burrow.id)))
      : [];
    if (body.id && !existing) throw notFound('Mail source');
    // A folder new to this source is checked with the provider, and its name is the provider's own.
    let folderName = existing?.folderName ?? body.folderName;
    if (!existing || existing.connectionId !== body.connectionId || existing.folderId !== body.folderId) {
      const folder = (await foldersOf(services, conn)).find((f) => f.id === body.folderId);
      if (!folder) throw notFound('Mail folder');
      folderName = choice(folder).name;
    }
    const row = await commitAs(ctx, financeMailSourceUpsert, {
      ...body,
      folderName,
      provider: conn.provider,
    });
    financeMailIntakeFor(services).nudge(row.id);
    return { source: await mailSourceOf(services.db, access.burrow.id, row.id) };
  }),

  financeRoute(F.mailSourcesRemove, async (ctx) => {
    await commitAs(ctx, financeMailSourceRemove, { sourceId: ctx.params.mailSourceId });
    return { ok: true as const };
  }),

  financeRoute(F.mailSourcesBackfill, async (ctx) => {
    const row = await commitAs(ctx, financeMailBackfill, {
      sourceId: ctx.params.mailSourceId,
      from: ctx.body.from,
    });
    financeMailIntakeFor(ctx.services).nudge(row.id);
    return { source: await mailSourceOf(ctx.services.db, ctx.access.burrow.id, row.id) };
  }),
];
