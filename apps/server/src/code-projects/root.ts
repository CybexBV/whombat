/**
 * The Projects place on the runtime's root socket: All projects and one project's page as the owner's app reads them,
 * so support can see what the place shows on a box without asking the owner.
 */
import { CodeProjectId } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { burrows } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import type { Services } from '../services';
import { t3BurrowIds } from './inventory';
import { codeProjectsView, codeProjectView } from './view';

interface RootAnswer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): RootAnswer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): RootAnswer => ({
  status,
  body: { error: { code, message } },
});

/** Answers `GET /code-projects` and `GET /code-projects/<cdp_…>` (`?burrowId=` when the box has several). */
export async function codeProjectRootAnswer(
  services: Services,
  method: string,
  rest: readonly string[],
  search: URLSearchParams,
): Promise<RootAnswer> {
  if (rest.length > 1) return problem(404, 'not_found', 'No such path.');
  if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
  const named = search.get('burrowId');
  const found = named ? [named] : await t3BurrowIds(services.db);
  const [burrowId, other] = found;
  if (!burrowId) return problem(404, 'not_found', 'No burrow on this box has T3 Code connected.');
  if (other) return problem(400, 'bad_request', 'Several burrows have T3 Code: name one (burrowId).');
  const [burrow] = await services.db.select().from(burrows).where(eq(burrows.id, burrowId)).limit(1);
  if (!burrow) return problem(404, 'not_found', 'There is no such burrow.');
  const principal = await thePerson(services.db, burrowId);
  if (!principal) return problem(404, 'not_found', 'The burrow has no owner to read it as.');
  const viewer = { burrow, principal };
  const [id] = rest;
  if (!id) return ok(await codeProjectsView(services, viewer));
  const codeProjectId = CodeProjectId.safeParse(decodeURIComponent(id));
  if (!codeProjectId.success) return problem(400, 'bad_request', 'Give a code project id (cdp_…).');
  return ok(await codeProjectView(services, viewer, codeProjectId.data));
}
