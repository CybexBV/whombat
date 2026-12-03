/**
 * Finance's bank link routes (docs/architecture/finance.md, “The bank link”): the owner's own read-only Ponto
 * integration. Owner only (`financeRoute`). Credentials are tried with the provider before anything is kept: refused
 * ones, and ones whose token could start payments, are refused and forgotten. Kept ones are sealed under the link's id
 * here, before the commit, so no command input, log or event holds them; they never come back.
 */
import { api, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { financeBankLinks } from '../../db/schema/index';
import { ApiError, notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeDir } from '../archive';
import { financeBankLinkRemove, financeBankLinkSave } from '../bank-link/commands';
import { BankLinkError } from '../bank-link/ponto';
import { openReader, sealCredentials } from '../bank-link/provider';
import { financeBankLinkReaderFor } from '../bank-link/reader';
import { bankLinkView, bankLinkViews } from '../bank-link/views';
import { diskEncrypted } from '../disk';
import { financeError, financeRoute } from '../module';

const F = api.finance;

async function existing(db: Parameters<typeof bankLinkView>[0], burrowId: string, linkId: string) {
  const [row] = await db
    .select({ id: financeBankLinks.id })
    .from(financeBankLinks)
    .where(and(eq(financeBankLinks.id, linkId), eq(financeBankLinks.burrowId, burrowId)));
  if (!row) throw notFound('Bank link');
  return row;
}

export const financeBankLinkRoutes: RouteDef[] = [
  financeRoute(F.bankLinks, async ({ access, services }) => ({
    links: await bankLinkViews(services.db, access.burrow.id, services.clock()),
    diskEncrypted: await diskEncrypted(financeDir(services.config)),
  })),

  financeRoute(F.bankLinkSave, async (ctx) => {
    const { services, access, body } = ctx;
    if (body.linkId) await existing(services.db, access.burrow.id, body.linkId);
    const credentials = { clientId: body.clientId, clientSecret: body.clientSecret };
    try {
      await openReader(services, body.provider, credentials);
    } catch (err) {
      if (!(err instanceof BankLinkError)) throw err;
      if (err.code === 'can_pay')
        throw financeError(
          'bank_link_can_pay',
          'This integration may also start payments. Make one that can only read your accounts.',
        );
      if (err.code === 'refused')
        throw financeError('bank_link_refused', 'Ponto didn’t accept this client ID and secret.');
      throw new ApiError('unavailable', 'Ponto didn’t answer. Try again in a moment.');
    }
    const linkId = body.linkId ?? newId('financeBankLink');
    await commitAs(ctx, financeBankLinkSave, {
      linkId,
      provider: body.provider,
      ...sealCredentials(services, linkId, credentials),
      clientIdEnd: body.clientId.slice(-4),
      replace: Boolean(body.linkId),
    });
    financeBankLinkReaderFor(services).nudge(linkId);
    const view = await bankLinkView(services.db, access.burrow.id, linkId, services.clock());
    if (!view) throw notFound('Bank link');
    return view;
  }),

  financeRoute(F.bankLinkRead, async ({ services, access, params }) => {
    await existing(services.db, access.burrow.id, params.linkId);
    financeBankLinkReaderFor(services).nudge(params.linkId);
    const view = await bankLinkView(services.db, access.burrow.id, params.linkId, services.clock());
    if (!view) throw notFound('Bank link');
    return view;
  }),

  financeRoute(F.bankLinkRemove, async (ctx) => {
    await commitAs(ctx, financeBankLinkRemove, { linkId: ctx.params.linkId });
    return { ok: true as const };
  }),
];
