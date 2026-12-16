/**
 * The Projects place's endpoints (docs/decisions/projects-place.md): All projects, one project's page, the list behind
 * a tile, handing a thread to Dusty and answering one, settling quiet threads, starring a project, the project chat and
 * the project's own settings. The person's own place: only they read it or change it.
 */
import { api, type CodeTileResponse, dayWindowOf } from '@whombat/core';
import { conflict, forbidden, notFound } from '../lib/errors';
import { ok, type RouteDef, route } from '../routes/define';
import { manageProject } from './board';
import { visitProjects } from './briefing';
import { projectChatOf } from './chat';
import { setFavorite } from './favorite';
import { answerThread, handThread } from './hand';
import { shownCodeProjects } from './inventory';
import { saveProjectMorning } from './morning';
import { tileOf } from './numbers';
import { projectSettingsOf, saveProjectSettings } from './settings';
import { settledList, settleForPerson } from './settle-line';
import { codeProjectRow } from './store';
import {
  betaBoxOf,
  codeProjectsView,
  codeProjectView,
  refreshProjectDecisions,
  repoRefOf,
  repoRefsOf,
} from './view';

const personOnly = (kind: string) => {
  if (kind !== 'person') throw forbidden('Only you see your projects.');
};

export const codeProjectRoutes: RouteDef[] = [
  route(api.codeProjects.list, async ({ services, access }) => {
    personOnly(access.principal.kind);
    return codeProjectsView(services, { burrow: access.burrow, principal: access.principal });
  }),
  route(api.codeProjects.get, async ({ services, access, params }) => {
    personOnly(access.principal.kind);
    return codeProjectView(
      services,
      { burrow: access.burrow, principal: access.principal },
      params.codeProjectId,
    );
  }),
  route(api.codeProjects.visit, async ({ services, access }) => {
    personOnly(access.principal.kind);
    const briefing = ok(
      await services.pipeline.commit(
        visitProjects,
        { beta: await betaBoxOf(services) },
        {
          burrowId: access.burrow.id,
          actorId: access.principal.id,
        },
      ),
    );
    await refreshProjectDecisions(services, access.burrow.id);
    return briefing;
  }),
  route(api.codeProjects.morning, async ({ services, access, body }) => {
    personOnly(access.principal.kind);
    return ok(
      await services.pipeline.commit(saveProjectMorning, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),
  route(api.codeProjects.schedule, async ({ services, access, params, body }) => {
    personOnly(access.principal.kind);
    return ok(
      await services.pipeline.commit(
        manageProject,
        { codeProjectId: params.codeProjectId, body: { action: 'queue' as const, ...body } },
        {
          burrowId: access.burrow.id,
          actorId: access.principal.id,
        },
      ),
    );
  }),
  route(api.codeProjects.manage, async ({ services, access, params, body }) => {
    personOnly(access.principal.kind);
    return ok(
      await services.pipeline.commit(
        manageProject,
        { codeProjectId: params.codeProjectId, body },
        {
          burrowId: access.burrow.id,
          actorId: access.principal.id,
        },
      ),
    );
  }),
  route(api.codeProjects.tile, async ({ services, access, params, query }): Promise<CodeTileResponse> => {
    personOnly(access.principal.kind);
    const burrowId = access.burrow.id;
    const range = query.range ?? 'today';
    const now = services.clock();
    const window = dayWindowOf(now, access.burrow.timeZone);
    const row = query.codeProjectId ? await codeProjectRow(services.db, burrowId, query.codeProjectId) : null;
    if (query.codeProjectId && !row) throw notFound('Project');
    if (params.tile === 'settled') {
      const since = range === 'week' ? window.weekStart : window.todayStart;
      const settled = await settledList(services.db, burrowId, row?.id ?? null, since);
      return { tile: 'settled', range, settled: settled.slice(0, 500) };
    }
    const [repos, betaBox] = await Promise.all([
      row
        ? Promise.resolve([repoRefOf(row)].filter((r) => r !== null))
        : shownCodeProjects(services.db, burrowId).then(repoRefsOf),
      betaBoxOf(services),
    ]);
    return tileOf(services, burrowId, params.tile, repos, {
      now,
      timeZone: window.timeZone,
      range,
      betaBox,
    });
  }),
  route(api.codeProjects.hand, async ({ services, access, params, body }) => {
    personOnly(access.principal.kind);
    const { eventId } = await handThread(
      services,
      { burrowId: access.burrow.id, personId: access.principal.id },
      params.codeProjectId,
      body,
    );
    return { ok: true as const, eventId };
  }),
  route(api.codeProjects.answer, async ({ services, access, params, body }) => {
    personOnly(access.principal.kind);
    await answerThread(
      services,
      { burrowId: access.burrow.id, personId: access.principal.id },
      params.codeProjectId,
      body,
    );
    return { ok: true as const };
  }),
  route(api.codeProjects.settle, async ({ services, access, body }) => {
    personOnly(access.principal.kind);
    return settleForPerson(services, { burrowId: access.burrow.id, personId: access.principal.id }, body);
  }),
  route(api.codeProjects.favorite, async ({ services, access, params, body }) => {
    personOnly(access.principal.kind);
    return setFavorite(
      services,
      { burrowId: access.burrow.id, personId: access.principal.id },
      params.codeProjectId,
      body.favorite,
    );
  }),
  route(api.codeProjects.chat, async ({ services, access, params }) => {
    personOnly(access.principal.kind);
    const ctx = { burrowId: access.burrow.id, personId: access.principal.id };
    const conversationId = await projectChatOf(services, ctx, params.codeProjectId, true);
    if (conversationId) return { conversationId };
    if (!(await codeProjectRow(services.db, ctx.burrowId, params.codeProjectId))) throw notFound('Project');
    throw conflict('The project chat couldn’t be opened. Try again in a moment.');
  }),
  route(api.codeProjects.settings, async ({ services, access, params }) => {
    personOnly(access.principal.kind);
    return projectSettingsOf(services, access.burrow.id, params.codeProjectId);
  }),
  route(api.codeProjects.saveSettings, async ({ services, access, params, body }) => {
    personOnly(access.principal.kind);
    return saveProjectSettings(
      services,
      { burrowId: access.burrow.id, personId: access.principal.id },
      params.codeProjectId,
      body,
    );
  }),
];
