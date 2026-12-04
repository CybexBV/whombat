/**
 * Finance's bank link routes (docs/architecture/finance.md, “The bank link”): the owner's own read-only Ponto
 * integration. Owner only (`financeRoute`). A new link only on a box in the pilot (`../bank-link/pilot.ts`), and never
 * a second one with the same client ID. Credentials are tried with the provider before anything is kept: refused ones,
 * and ones whose token could start payments, are refused and forgotten. Kept ones are sealed under the link's id here,
 * before the commit, so no command input, log or event holds them; they never come back.
 */
import { api, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { financeBankLinks } from '../../db/schema/index';
import { ApiError, notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import type { Services } from '../../services';
import {
  financeBankLinkAccountRemove,
  financeBankLinkRemove,
  financeBankLinkSave,
} from '../bank-link/commands';
import { bankLinkPilot } from '../bank-link/pilot';
import { BankLinkError } from '../bank-link/ponto';
import { openCredentials, openReader, sealCredentials } from '../bank-link/provider';
import { financeBankLinkReaderFor } from '../bank-link/reader';
import { bankLinkView, bankLinkViews } from '../bank-link/views';
import { allEncrypted } from '../disk';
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

/** Whether another link of the box was made with this client ID (one integration, one link). */
async function linkedAlready(services: Services, burrowId: string, clientId: string, except?: string) {
  const rows = await services.db
    .select({
      id: financeBankLinks.id,
      clientIdEnc: financeBankLinks.clientIdEnc,
      clientSecretEnc: financeBankLinks.clientSecretEnc,
    })
    .from(financeBankLinks)
    .where(eq(financeBankLinks.burrowId, burrowId));
  return rows.some((r) => {
    if (r.id === except) return false;
    try {
      return openCredentials(services, r).clientId === clientId;
    } catch {
      return false;
    }
  });
}

export const financeBankLinkRoutes: RouteDef[] = [
  financeRoute(F.bankLinks, async ({ access, services }) => ({
    links: await bankLinkViews(services.db, access.burrow.id, services.clock()),
    // The storage that holds the sealed credentials (the database) and the key that opens them.
    diskEncrypted: await allEncrypted(services.config.WHOMBAT_SECRETS_STORAGE),
    pilot: await bankLinkPilot(services.db, access.burrow.id),
  })),

  financeRoute(F.bankLinkSave, async (ctx) => {
    const { services, access, body } = ctx;
    if (body.linkId) await existing(services.db, access.burrow.id, body.linkId);
    else if (!(await bankLinkPilot(services.db, access.burrow.id)))
      throw financeError('bank_link_pilot_off', 'Linking a bank isn’t open on this Whombat yet.');
    if (await linkedAlready(services, access.burrow.id, body.clientId, body.linkId))
      throw financeError('bank_link_twice', 'This Ponto integration is linked already.');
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
    financeBankLinkReaderFor(services).nudge(linkId, true);
    const view = await bankLinkView(services.db, access.burrow.id, linkId, services.clock());
    if (!view) throw notFound('Bank link');
    return view;
  }),

  financeRoute(F.bankLinkRead, async ({ services, access, params }) => {
    await existing(services.db, access.burrow.id, params.linkId);
    financeBankLinkReaderFor(services).nudge(params.linkId, true);
    const view = await bankLinkView(services.db, access.burrow.id, params.linkId, services.clock());
    if (!view) throw notFound('Bank link');
    return view;
  }),

  financeRoute(F.bankLinkRemove, async (ctx) => {
    await commitAs(ctx, financeBankLinkRemove, { linkId: ctx.params.linkId });
    return { ok: true as const };
  }),

  financeRoute(F.bankLinkAccountRemove, async (ctx) => {
    const { services, access, params } = ctx;
    await commitAs(ctx, financeBankLinkAccountRemove, {
      linkId: params.linkId,
      bankAccountId: params.bankAccountId,
    });
    const view = await bankLinkView(services.db, access.burrow.id, params.linkId, services.clock());
    if (!view) throw notFound('Bank link');
    return view;
  }),
];
