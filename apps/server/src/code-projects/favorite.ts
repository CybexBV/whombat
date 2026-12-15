/**
 * A starred project (docs/decisions/projects-place.md): All projects never folds it with the quiet ones, and it comes
 * before the other calm ones. Only the person stars a project; it is their list to keep.
 */
import { FavoriteCodeProjectBody } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { codeProjects } from '../db/schema/index';
import { forbidden, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';

export const favoriteCodeProject = defineCommand({
  name: 'code_project.favorite',
  schema: FavoriteCodeProjectBody.extend({ codeProjectId: z.string().min(1).max(80) }),
  async apply(tx, ctx, input): Promise<{ favorite: boolean }> {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you star your projects.');
    const [row] = await tx
      .select()
      .from(codeProjects)
      .where(and(eq(codeProjects.burrowId, ctx.burrow.id), eq(codeProjects.id, input.codeProjectId)))
      .limit(1)
      .for('update');
    if (!row) throw notFound('Project');
    // Starring it again keeps when it was first starred.
    if (input.favorite === (row.favoriteAt !== null)) return { favorite: input.favorite };
    await tx
      .update(codeProjects)
      .set({ favoriteAt: input.favorite ? ctx.now : null, updatedAt: ctx.now })
      .where(eq(codeProjects.id, row.id));
    await ctx.emit({
      type: 'code_project.favorite_changed',
      kind: 'System',
      text: null,
      where: null,
      payload: { codeProjectId: row.id, favorite: input.favorite },
    });
    return { favorite: input.favorite };
  },
});

/** Stars a project for the person, or takes the star off. */
export async function setFavorite(
  services: Services,
  ctx: { burrowId: string; personId: string },
  codeProjectId: string,
  favorite: boolean,
): Promise<{ ok: true; favorite: boolean }> {
  const result = ok(
    await services.pipeline.commit(
      favoriteCodeProject,
      { codeProjectId, favorite },
      { burrowId: ctx.burrowId, actorId: ctx.personId },
    ),
  );
  return { ok: true, favorite: result.favorite };
}
