/**
 * Find My on a Mac over sessions (docs/decisions/findmy-connection.md, findmy-follow.md): what was read last, a new
 * read, one person's exact picture, the Mac's map, and following one person. An owner's, as a look at a screen is.
 */
import { api, HOST_FIND_MY_AGAIN_MS, type HostFindMy } from '@whombat/core';
import { outsideCommandScope } from '../commit/scope';
import { ApiError } from '../lib/errors';
import { type RouteDef, route } from '../routes/define';
import { hostsCall } from './errors';
import { findMyFor } from './findmy';
import { findMyBackgroundFor } from './findmy-background';
import { findMyFollowOn } from './findmy-connection';
import { type AlertCtx, guard, shownNameOf } from './routes';
import { serverLabel } from './self';

/**
 * A Find My answer with what its connection says about the Mac: how it is read in the background (null: only while
 * someone looks), and what Follow may do there.
 */
async function withFindMyConnection(ctx: AlertCtx, view: HostFindMy): Promise<HostFindMy> {
  return {
    ...view,
    background: findMyBackgroundFor(ctx.services).about(view.server),
    follow: await findMyFollowOn(ctx.services.db, ctx.access.burrow.id, view.server),
  };
}

export const findMyRoutes: RouteDef[] = [
  // Find My on a Find My connection's page (the Mac it reads): an owner's, as a look is (a read unlocks the Mac and
  // reads its screen). What was read stays in memory only (`findmy.ts`), and none of its steps is signed. Each answer
  // says how the Mac is read without anyone looking (`findmy-background.ts`).
  route(api.hosts.findMy, async (ctx) => {
    await guard(ctx, { manage: true });
    return withFindMyConnection(ctx, findMyFor(ctx.services).view(ctx.params.serverId));
  }),

  route(api.hosts.findMyRefresh, async (ctx) => {
    const g = await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    const label = await shownNameOf(g, serverId);
    // The read runs on after this answer, outside the request's command (its receipt keeps nothing). Whoever asks
    // wants to know where people are now, so only a read of just now answers by itself.
    return withFindMyConnection(
      ctx,
      outsideCommandScope(() =>
        findMyFor(ctx.services).refresh(g.hosts, serverId, g.actor, label, {
          freshMs: HOST_FIND_MY_AGAIN_MS,
        }),
      ),
    );
  }),

  route(api.hosts.findMyExact, async (ctx) => {
    const g = await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    const label = await shownNameOf(g, serverId);
    return withFindMyConnection(
      ctx,
      outsideCommandScope(() =>
        findMyFor(ctx.services).exact(g.hosts, serverId, ctx.body.person, g.actor, label),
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

  route(api.hosts.findMyPicture, async (ctx) => {
    await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    return findMyFor(ctx.services).picture(serverId, ctx.query.person, serverLabel(serverId));
  }),

  // Following one person (`findmy-follow.ts`), where the connection's Follow allows it: read again before every look,
  // so switching it off, another Mac or a removed connection ends it.
  route(api.hosts.findMyFollow, async (ctx) => {
    const g = await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    const label = await shownNameOf(g, serverId);
    const allowed = async () =>
      (await findMyFollowOn(ctx.services.db, ctx.access.burrow.id, serverId)) ?? 'off';
    if ((await allowed()) === 'off')
      throw new ApiError(
        'conflict',
        `Follow is off for Find My on ${label}. You can turn it on in the connection’s settings.`,
        { details: { code: 'find_my_follow_off' } },
      );
    return outsideCommandScope(() =>
      findMyFor(ctx.services).follow(g.hosts, serverId, ctx.body, g.actor, label, allowed),
    );
  }),

  route(api.hosts.findMyFollowing, async (ctx) => {
    await guard(ctx, { manage: true });
    return findMyFor(ctx.services).following(ctx.params.serverId, ctx.query.viewer);
  }),

  route(api.hosts.findMyUnfollow, async (ctx) => {
    await guard(ctx, { manage: true });
    return findMyFor(ctx.services).unfollow(ctx.params.serverId, ctx.body.viewer);
  }),

  route(api.hosts.findMyFollowMap, async (ctx) => {
    await guard(ctx, { manage: true });
    const { serverId } = ctx.params;
    return findMyFor(ctx.services).followMap(serverId, ctx.query.viewer, serverLabel(serverId));
  }),
];
