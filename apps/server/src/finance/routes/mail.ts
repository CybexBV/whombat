/**
 * Finance's mail routes (docs/architecture/finance.md, "Mail intake"): the folders Finance reads invoices from. Owner
 * only (`financeRoute`), and only the owner's own mail connections; their sign-in stays sealed with the connection as
 * it is. A new folder is checked with the provider before it is saved, and the intake reads it right after. A test run
 * reads a mailbox for settings not saved yet and keeps nothing (`../mail/trial`).
 */
import { api } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { financeMailSources } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeMailBackfill, financeMailSourceRemove, financeMailSourceUpsert } from '../commands/mail';
import { financeMailIntakeFor } from '../mail/intake';
import { folderChoice, foldersOf } from '../mail/mailbox';
import { listMailSources, mailSourceOf, ownerMailConnection } from '../mail/sources';
import { financeMailTrialsFor } from '../mail/trial';
import { financeRoute } from '../module';

const F = api.finance;

export const financeMailRoutes: RouteDef[] = [
  financeRoute(F.mailSourcesList, async ({ access, services }) => ({
    sources: await listMailSources(services.db, access.burrow.id),
  })),

  financeRoute(F.mailSourcesFolders, async ({ access, services, query }) => {
    const conn = await ownerMailConnection(services.db, access.burrow.id, query.connectionId);
    return { folders: (await foldersOf(services, conn)).slice(0, 1000).map(folderChoice) };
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
      folderName = folderChoice(folder).name;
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

  financeRoute(F.mailSourcesTrial, async ({ services, access, body }) => ({
    trialId: await financeMailTrialsFor(services).start(access.burrow.id, body),
  })),

  financeRoute(F.mailSourcesTrialGet, async ({ services, access, params }) => {
    const trial = financeMailTrialsFor(services).view(access.burrow.id, params.trialId);
    if (!trial) throw notFound('Test run');
    return { trial };
  }),

  financeRoute(F.mailSourcesTrialStop, async ({ services, access, params }) => {
    if (!financeMailTrialsFor(services).stop(access.burrow.id, params.trialId)) throw notFound('Test run');
    return { ok: true as const };
  }),
];
