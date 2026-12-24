/**
 * Find My on a Mac over sessions (docs/decisions/findmy-connection.md, findmy-follow.md): what was read last, a new read
 * and the Mac's map. An owner's, as a look at a screen is.
 */
import { api, HOST_FIND_MY_AGAIN_MS, type HostFindMy } from '@whombat/core';
import { outsideCommandScope } from '../commit/scope';
import { type RouteDef, route } from '../routes/define';
import { hostsCall } from './errors';
import { findMyFor } from './findmy';
import { findMyBackgroundFor } from './findmy-background';
import { type AlertCtx, guard, shownNameOf } from './routes';

/** A Find My answer with how its connection reads the Mac in the background (null: only while someone looks). */
const withBackground = (ctx: AlertCtx, view: HostFindMy): HostFindMy => ({
  ...view,
  background: findMyBackgroundFor(ctx.services).about(view.server),
});

export const findMyRoutes: RouteDef[] = [
  // Find My on a Find My connection's page (the Mac it reads): an owner's, as a look is (a read unlocks the Mac and
  // reads its screen). What was read stays in memory only (`findmy.ts`), and none of its steps is signed. Each answer
  // says how the Mac is read without anyone looking (`findmy-background.ts`).
  route(api.hosts.findMy, async (ctx) => {
    await guard(ctx, { manage: true });
    return withBackground(ctx, findMyFor(ctx.services).view(ctx.params.serverId));
  }),

  route(api.hosts.findMyRefresh, async (ctx) => {
    const g = await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    const label = await shownNameOf(g, serverId);
    // The read runs on after this answer, outside the request's command (its receipt keeps nothing). Whoever asks
    // wants to know where people are now, so only a read of just now answers by itself.
    return withBackground(
      ctx,
      outsideCommandScope(() =>
        findMyFor(ctx.services).refresh(g.hosts, serverId, g.actor, label, {
          freshMs: HOST_FIND_MY_AGAIN_MS,
        }),
      ),
    );
  }),

  route(api.hosts.findMyMap, async (ctx) => {
    const g = await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    const label = await shownNameOf(g, serverId);
    return hostsCall(() => findMyFor(ctx.services).map(g.hosts, serverId, ctx.query, g.actor, label), {
      server: label,
      op: 'screen',
    });
  }),
];
