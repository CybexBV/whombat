/**
 * What T3 Code can run for the person (`api.delegations.models`): its AI programs and their models, efforts and fast
 * tiers, for the AI menus of `/code`, a prompt and an automation's T3 Code step. The person's own question.
 */
import { api } from '@whombat/core';
import { forbidden } from '../lib/errors';
import { type RouteDef, route } from '../routes/define';
import { t3Providers } from './capabilities';
import { providerOptions } from './providers';

export const t3CodeRoutes: RouteDef[] = [
  route(api.delegations.models, async (ctx) => {
    if (ctx.access.principal.kind !== 'person') throw forbidden('Only you decide on this card.');
    const { providers, t3 } = await t3Providers(ctx.services, ctx.access.burrow.id);
    return { options: providers ? providerOptions(providers) : null, t3 };
  }),
];
