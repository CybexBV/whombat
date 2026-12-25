/**
 * REST and session ops for the person's prompts (`api.prompts.*`, docs/decisions/prompts.md). Writes go through the
 * commit pipeline; T3 Code is asked outside any transaction (its projects, and what it runs for a prompt's AI).
 */
import {
  api,
  type PromptAi,
  type PromptPartsResponse,
  type PromptProjectsResponse,
  type PromptsChangedResponse,
  type UsePromptResponse,
} from '@whombat/core';
import { forbidden, notFound } from '../lib/errors';
import { commitAs } from '../routes/burrows';
import { type RouteDef, route } from '../routes/define';
import type { Services } from '../services';
import { t3Providers } from '../t3code/capabilities';
import { knownProjects } from '../t3code/project-repo';
import { chosenAi, managedT3Connection } from '../t3code/providers';
import type { PromptLaunchAi } from './brief';
import {
  createPrompt,
  listPrompts,
  removePrompt,
  restorePrompts,
  runCodePrompt,
  savePrompt,
  usePrompt,
} from './commands';
import { claimPartsLook, lookAtParts, partsRow, partsView } from './parts';

const personOnly = (kind: string) => {
  if (kind !== 'person') throw forbidden('Only you keep your prompts.');
};

/** The list with its words can be too large for the answer to a change: the apps read it again instead. */
const LIST_LEFT_OUT: PromptsChangedResponse = { prompts: [], listLeftOut: true };

/** Resolves a prompt's or `/code`'s AI choice against what T3 Code runs now. */
async function resolveLaunchAi(
  services: Services,
  burrowId: string,
  ai: PromptAi | null,
): Promise<PromptLaunchAi> {
  if (!ai) return { kind: 'default' };
  const { providers } = await t3Providers(services, burrowId, [ai]);
  const chosen = providers ? chosenAi(providers, ai) : null;
  return chosen
    ? {
        kind: 'chosen',
        modelSelection: { instanceId: chosen.provider, model: chosen.model, options: chosen.options },
      }
    : { kind: 'unavailable', ai };
}

/** The projects a prompt can run on, by title; null with the reason when T3 Code can't be asked. */
export async function promptProjects(services: Services, burrowId: string): Promise<PromptProjectsResponse> {
  const connection = await managedT3Connection(services.db, burrowId);
  if (!connection) return { projects: null, t3: 'not_connected' };
  try {
    // Kept a minute: the picker opens at once but stays current.
    const found = await knownProjects(services, connection);
    const projects = found
      .map((p) => ({
        id: p.id.slice(0, 200),
        title: p.title.slice(0, 200),
        folder: p.root ? p.root.slice(0, 400) : null,
      }))
      .sort((a, b) => a.title.localeCompare(b.title));
    return { projects, t3: 'ready' };
  } catch {
    return { projects: null, t3: 'unreachable' };
  }
}

export const promptRoutes: RouteDef[] = [
  route(api.prompts.list, async ({ services, access }) => {
    personOnly(access.principal.kind);
    const [prompts, connection] = await Promise.all([
      listPrompts(services.db, access.burrow.id),
      managedT3Connection(services.db, access.burrow.id),
    ]);
    return { prompts, t3Connected: connection !== null, goOn: true, sameAi: true };
  }),
  route(api.prompts.create, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    return { prompt: await commitAs(ctx, createPrompt, ctx.body) };
  }),
  route(api.prompts.save, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    return { prompt: await commitAs(ctx, savePrompt, { ...ctx.body, promptId: ctx.params.promptId }) };
  }),
  route(api.prompts.remove, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    await commitAs(ctx, removePrompt, { promptId: ctx.params.promptId });
    return LIST_LEFT_OUT;
  }),
  route(api.prompts.restore, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    await commitAs(ctx, restorePrompts, {});
    return LIST_LEFT_OUT;
  }),
  route(api.prompts.projects, async ({ services, access }) => {
    personOnly(access.principal.kind);
    return promptProjects(services, access.burrow.id);
  }),
  route(api.prompts.parts, async ({ services, access, query }) => {
    personOnly(access.principal.kind);
    const connection = await managedT3Connection(services.db, access.burrow.id);
    const row = await partsRow(services.db, access.burrow.id, query.projectId);
    return partsView(row, services.clock(), connection ? 'ready' : 'not_connected');
  }),
  route(api.prompts.lookAtParts, async (ctx): Promise<PromptPartsResponse> => {
    personOnly(ctx.access.principal.kind);
    const { services } = ctx;
    const burrowId = ctx.access.burrow.id;
    const connection = await managedT3Connection(services.db, burrowId);
    if (!connection)
      return partsView(
        await partsRow(services.db, burrowId, ctx.body.projectId),
        services.clock(),
        'not_connected',
      );
    let project: { id: string; title: string } | undefined;
    try {
      const found = (await knownProjects(services, connection)).find((p) => p.id === ctx.body.projectId);
      project = found && { id: found.id, title: found.title };
    } catch {
      const row = await partsRow(services.db, burrowId, ctx.body.projectId);
      return partsView(row, services.clock(), 'unreachable');
    }
    if (!project) throw notFound('Project');
    const claimed = await commitAs(ctx, claimPartsLook, ctx.body);
    const since = claimed.since;
    // The look takes a minute or two: the apps read `prompts.parts` until it is done.
    if (since)
      void lookAtParts(services, connection, {
        burrowId,
        personId: ctx.access.principal.id,
        project,
        since,
      }).catch((err: unknown) =>
        services.log.warn({ err: String(err) }, 'prompts: recording a look at a project’s parts failed'),
      );
    return claimed.view;
  }),
  route(api.prompts.use, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    const prompt = (await listPrompts(ctx.services.db, ctx.access.burrow.id)).find(
      (p) => p.id === ctx.params.promptId,
    );
    // An explicit `ai` in the body overrides the prompt's own (null = T3 Code's default); absent keeps the prompt's.
    const chosen = ctx.body.ai !== undefined ? ctx.body.ai : (prompt?.ai ?? null);
    const ai = await resolveLaunchAi(ctx.services, ctx.access.burrow.id, chosen);
    const used = await commitAs(ctx, usePrompt, {
      promptId: ctx.params.promptId,
      conversationId: ctx.body.conversationId,
      ...(ctx.body.rootId ? { rootId: ctx.body.rootId } : {}),
      project: ctx.body.project,
      ai,
      ...(ctx.body.ownIt !== undefined ? { ownIt: ctx.body.ownIt } : {}),
      ...(ctx.body.merge !== undefined ? { merge: ctx.body.merge } : {}),
      ...(ctx.body.answer ? { answer: ctx.body.answer } : {}),
      ...(ctx.body.focus ? { focus: ctx.body.focus } : {}),
      ...(ctx.body.goOn ? { goOn: true } : {}),
      ...(ctx.body.sameAi ? { sameAi: true } : {}),
    });
    return used as UsePromptResponse;
  }),
  route(api.prompts.run, async (ctx) => {
    personOnly(ctx.access.principal.kind);
    const ai = await resolveLaunchAi(ctx.services, ctx.access.burrow.id, ctx.body.ai ?? null);
    const used = await commitAs(ctx, runCodePrompt, {
      conversationId: ctx.body.conversationId,
      ...(ctx.body.rootId ? { rootId: ctx.body.rootId } : {}),
      project: ctx.body.project,
      ...(ctx.body.title ? { title: ctx.body.title } : {}),
      text: ctx.body.text,
      ownIt: ctx.body.ownIt ?? false,
      merge: ctx.body.merge ?? false,
      ai,
      ...(ctx.body.focus ? { focus: ctx.body.focus } : {}),
      ...(ctx.body.goOn ? { goOn: true } : {}),
      ...(ctx.body.sameAi ? { sameAi: true } : {}),
    });
    return used as UsePromptResponse;
  }),
];
