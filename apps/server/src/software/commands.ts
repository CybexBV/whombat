/**
 * Settings → Software development's writes (docs/decisions/software.md): the switch, which carries projects with it,
 * and the setup. Only the person changes them; a change the assistant suggests reaches here after their yes.
 */
import {
  projectsOn,
  SaveSoftwareBody,
  SetSoftwareOnBody,
  softwareOn,
  softwareSetupProblem,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { burrowWhere, publishBurrow } from '../commands/burrows';
import { defineCommand } from '../commit/types';
import { councilConnection } from '../council/run';
import { burrows } from '../db/schema/index';
import { ApiError, forbidden } from '../lib/errors';
import { betaOnlyAllowed, updateChannelOf } from '../managed/update-channel';
import { namedSetup, setupHash, softwareSetupOf } from './setup';

const manage = (attempt: string) => ({ keyId: 'burrow.manage' as const, attempt, where: null });

function personOnly(kind: string) {
  if (kind !== 'person') throw forbidden('Only you set up software development.');
}

/** What the switch says while T3 Code isn't connected. */
export const SOFTWARE_NEEDS_T3_TEXT =
  'Software development needs T3 Code: connect it in Settings → Connections first.';

/**
 * Software development on or off. On needs a working T3 Code connection and turns projects on where they may run (a
 * Whombat that gets Beta updates); off turns projects off too, so every project pauses as it is and nothing is lost.
 */
export const setSoftwareOn = defineCommand({
  name: 'software.set_on',
  schema: SetSoftwareOnBody,
  requiredKey: () => manage('turn software development on or off'),
  async apply(tx, ctx, input) {
    personOnly(ctx.actor.kind);
    if (input.on === softwareOn(ctx.burrow))
      return { burrowId: ctx.burrow.id, eventId: null as string | null };
    if (input.on && !(await councilConnection(tx, ctx.burrow.id)))
      throw new ApiError('conflict', SOFTWARE_NEEDS_T3_TEXT, { details: { code: 'not_connected' } });
    const projects = input.on
      ? projectsOn(ctx.burrow) ||
        betaOnlyAllowed(await updateChannelOf(ctx.services), ctx.services.config.NODE_ENV)
      : false;
    const [row] = await tx
      .update(burrows)
      .set({ software: input.on, projects })
      .where(eq(burrows.id, ctx.burrow.id))
      .returning();
    const event = await ctx.emit({
      type: 'burrow.software_changed',
      kind: 'System',
      text: input.on ? 'Turned software development on' : 'Turned software development off',
      where: burrowWhere(ctx.services, ctx.burrow.slug),
      payload: { software: input.on, projects },
    });
    if (row) {
      ctx.burrow = row;
      await publishBurrow(ctx, row, event.id);
    }
    return { burrowId: ctx.burrow.id, eventId: event.id };
  },
});

/** Keeps the setup, each model with its names as T3 Code gives them now (the route reads them). */
export const saveSoftware = defineCommand({
  name: 'software.save',
  schema: SaveSoftwareBody.extend({
    /** What T3 Code runs now, for the models' names; null while it can't be asked. */
    options: z.array(z.unknown()).nullable().optional(),
  }),
  requiredKey: () => manage('change which AI builds and reviews coding work'),
  async apply(tx, ctx, input) {
    personOnly(ctx.actor.kind);
    const problem = softwareSetupProblem(input.setup);
    if (problem) throw new ApiError('validation_failed', problem, { fields: { setup: [problem] } });
    const before = softwareSetupOf(ctx.burrow);
    if (input.expectedSetupHash && input.expectedSetupHash !== setupHash(before))
      throw new ApiError(
        'conflict',
        'Software settings changed. Read them again and ask about just the remaining changes.',
      );
    const options = (input.options ?? null) as Parameters<typeof namedSetup>[1];
    const setup = { ...namedSetup(input.setup, options, before), updatedAt: ctx.now.toISOString() };
    await tx.update(burrows).set({ softwareSetup: setup }).where(eq(burrows.id, ctx.burrow.id));
    const event = await ctx.emit({
      type: 'burrow.software_setup_changed',
      kind: 'System',
      text: 'Changed which AI builds and reviews coding work',
      where: burrowWhere(ctx.services, ctx.burrow.slug),
      // What was set, never a repository's name: counts only.
      payload: {
        kinds: Object.keys(input.setup.kinds).length,
        councilSeats: input.setup.council.seats.length,
        finishLines: input.setup.rules.finishLines.length,
      },
    });
    return { setup, eventId: event.id };
  },
});
