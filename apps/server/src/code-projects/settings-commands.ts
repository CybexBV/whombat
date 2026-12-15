/**
 * A code project's own settings, kept (docs/decisions/projects-place.md): the own-threads switch, and the models,
 * council and finish line it uses over Settings → Software development. Only the person changes them, as Settings; a
 * change the assistant suggests reaches here after their yes.
 */
import {
  hasOverrides,
  type ProjectSoftwareOverrides,
  projectOverridesProblem,
  SaveCodeProjectSettingsBody,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { burrowWhere } from '../commands/burrows';
import { defineCommand } from '../commit/types';
import { codeProjects } from '../db/schema/index';
import { ApiError, forbidden, notFound } from '../lib/errors';
import { namedSetup } from '../software/setup';
import { codeProjectSettingsHash, overridesOfRow } from './settings-overrides';

const EMPTY_COUNCIL = { seats: [], rounds: null, target: null };
const NO_RULES = { pullFirst: true, fullAccess: true, finishLines: [] };

/** Each model with its names as T3 Code gives them now, else as they were kept. */
function namedOverrides(
  overrides: ProjectSoftwareOverrides,
  options: Parameters<typeof namedSetup>[1],
  before: ProjectSoftwareOverrides | null,
): ProjectSoftwareOverrides {
  const named = namedSetup(
    { kinds: overrides.kinds, council: overrides.council ?? EMPTY_COUNCIL, rules: NO_RULES },
    options,
    { kinds: before?.kinds ?? {}, council: before?.council ?? EMPTY_COUNCIL, rules: NO_RULES },
  );
  return {
    kinds: named.kinds,
    council: overrides.council ? named.council : null,
    finishLine: overrides.finishLine,
  };
}

export const saveCodeProjectSettings = defineCommand({
  name: 'code_project.save_settings',
  schema: SaveCodeProjectSettingsBody.extend({
    codeProjectId: z.string().min(1).max(80),
    /** What T3 Code runs now, for the models' names; null while it can't be asked. */
    options: z.array(z.unknown()).nullable().optional(),
  }),
  requiredKey: () => ({
    keyId: 'burrow.manage' as const,
    attempt: 'change a project’s own models, council and finish line',
    where: null,
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you change a project’s settings.');
    const [row] = await tx
      .select()
      .from(codeProjects)
      .where(and(eq(codeProjects.burrowId, ctx.burrow.id), eq(codeProjects.id, input.codeProjectId)))
      .limit(1)
      .for('update');
    if (!row) throw notFound('Project');
    if (input.expectedHash && input.expectedHash !== codeProjectSettingsHash(row))
      throw new ApiError(
        'conflict',
        'The project’s settings changed. Read them again and ask about just the remaining changes.',
      );
    const before = overridesOfRow(row);
    let overrides = before;
    if (input.overrides) {
      const problem = projectOverridesProblem(input.overrides);
      if (problem) throw new ApiError('validation_failed', problem, { fields: { overrides: [problem] } });
      const options = (input.options ?? null) as Parameters<typeof namedSetup>[1];
      const named = namedOverrides(input.overrides, options, before);
      // Nothing of its own is kept as nothing: the project follows Settings.
      overrides = hasOverrides(named) ? named : null;
    }
    const ownThreads = input.ownThreads ?? row.ownThreads;
    await tx
      .update(codeProjects)
      .set({ overrides, ownThreads, updatedAt: ctx.now })
      .where(eq(codeProjects.id, row.id));
    const event = await ctx.emit({
      type: 'code_project.settings_changed',
      kind: 'System',
      text: 'Changed a project’s own settings',
      where: burrowWhere(ctx.services, ctx.burrow.slug),
      // What was set, never a model's or a repository's name: counts and switches only.
      payload: {
        codeProjectId: row.id,
        ownThreads,
        kinds: Object.keys(overrides?.kinds ?? {}).length,
        council: !!overrides?.council,
        finishLine: !!overrides?.finishLine,
      },
    });
    return { codeProjectId: row.id, eventId: event.id };
  },
});
