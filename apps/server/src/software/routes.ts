/**
 * Settings → Software development (docs/decisions/software.md): read with what T3 Code can run now, switched, kept.
 * The person's own: the assistant reads it, and its suggestions reach here only after their yes.
 */
import { api, type SoftwareResponse } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { providerOptions, seatSetupOf, t3CouncilSeats } from '../council/members';
import { councilConnection } from '../council/run';
import { lastT3Council, t3Providers } from '../council/setups';
import { burrows } from '../db/schema/index';
import { forbidden, notFound } from '../lib/errors';
import { betaOnlyAllowed, updateChannelOf } from '../managed/update-channel';
import { burrowView } from '../read/views';
import { commitAs } from '../routes/burrows';
import { type RouteDef, route } from '../routes/define';
import type { Services } from '../services';
import { knownProjects } from '../t3code/project-repo';
import { saveSoftware, setSoftwareOn } from './commands';
import { missingModels, softwareSetupOf } from './setup';

const personOnly = (kind: string) => {
  if (kind !== 'person') throw forbidden('Only you set up software development.');
};

/** The page as the person reads it. */
export async function softwareView(services: Services, burrowId: string): Promise<SoftwareResponse> {
  const [row] = await services.db
    .select({ software: burrows.software, projects: burrows.projects, softwareSetup: burrows.softwareSetup })
    .from(burrows)
    .where(eq(burrows.id, burrowId))
    .limit(1);
  if (!row) throw notFound('This Whombat is gone.');
  const [t3, sat, connection, channel] = await Promise.all([
    t3Providers(services, burrowId),
    lastT3Council(services.db, burrowId),
    councilConnection(services.db, burrowId),
    updateChannelOf(services),
  ]);
  const setup = softwareSetupOf(row);
  const options = t3.providers ? providerOptions(t3.providers) : null;
  const auto = t3.providers ? t3CouncilSeats(t3.providers, sat) : null;
  let repos: string[] = [];
  if (connection)
    try {
      repos = [
        ...new Set((await knownProjects(services, connection)).flatMap((p) => (p.repo ? [p.repo] : []))),
      ]
        .sort()
        .slice(0, 100);
    } catch {
      repos = [];
    }
  return {
    on: row.software === true,
    projects: row.projects === true,
    projectsAllowed: row.projects === true || betaOnlyAllowed(channel, services.config.NODE_ENV),
    setup,
    options,
    t3: t3.t3,
    missing: missingModels(setup, options),
    council: auto?.ok ? auto.seats.map(seatSetupOf) : [],
    repos,
  };
}

export const softwareRoutes: RouteDef[] = [
  route(api.software.get, async ({ services, access }) => {
    personOnly(access.principal.kind);
    return softwareView(services, access.burrow.id);
  }),
  route(api.software.setOn, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    const { eventId } = await commitAs(ctx, setSoftwareOn, ctx.body);
    const [row] = await ctx.services.db.select().from(burrows).where(eq(burrows.id, ctx.access.burrow.id));
    if (!row) throw notFound('This Whombat is gone.');
    return { burrow: await burrowView(ctx.services.db, row), eventId };
  }),
  route(api.software.save, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    const { providers } = await t3Providers(ctx.services, ctx.access.burrow.id);
    const options = providers ? providerOptions(providers) : null;
    return commitAs(ctx, saveSoftware, { ...ctx.body, options });
  }),
];
