/**
 * Session ops of parts Whombat no longer has: Projects and the Projects place, Software development, Whombat's own
 * council and the checklist cards that handed tasks to T3 Code. Older apps still call them, so each keeps its name:
 * a read answers an empty or switched-off page, a change refuses in plain words, and asking for the state there already
 * is (off, nothing saved) changes nothing.
 */
import { api, dayOf, defaultSoftwareSetup } from '@whombat/core';
import { conflict, notFound } from '../lib/errors';
import { burrowView } from '../read/views';
import { type RouteDef, route } from './define';

const PROJECTS_GONE = 'Projects are no longer part of Whombat. Ask in Chat, or use /code for a saved prompt.';
const SOFTWARE_GONE =
  'Software development is no longer part of Whombat: T3 Code picks the AI, or the prompt names one.';
const COUNCIL_GONE = 'Whombat’s own council is gone. Ask T3 Code’s council skill in T3 Code instead.';
const CHECKLIST_GONE = 'Checklist cards are gone. Ask in Chat and the assistant hands the work to T3 Code.';

const refuse = (message: string) => async (): Promise<never> => {
  throw conflict(message);
};

const zeros = { today: 0, week: 0 };

export const retiredRoutes: RouteDef[] = [
  // Whombat's own council.
  route(api.councils.goAhead, refuse(COUNCIL_GONE)),
  route(api.councils.stop, refuse(COUNCIL_GONE)),
  route(api.councils.saveSetup, refuse(COUNCIL_GONE)),
  route(api.councils.setup, async () => ({
    setup: null,
    automatic: [],
    options: null,
    t3: 'not_connected' as const,
  })),
  // Nothing is kept, which is what forgetting asks for.
  route(api.councils.resetSetup, async () => ({ setup: null })),

  // Software development: always off.
  route(api.software.get, async () => ({
    on: false,
    projects: false,
    projectsAllowed: false,
    setup: { ...defaultSoftwareSetup(), updatedAt: null },
    options: null,
    t3: 'not_connected' as const,
    missing: [],
    council: [],
    repos: [],
  })),
  route(api.software.setOn, async ({ body, services, access }) => {
    if (body.on) throw conflict(SOFTWARE_GONE);
    return { burrow: await burrowView(services.db, access.burrow), eventId: null };
  }),
  route(api.software.save, refuse(SOFTWARE_GONE)),
  route(api.burrows.setProjects, async ({ body, services, access }) => {
    if (body.projects) throw conflict(PROJECTS_GONE);
    return { burrow: await burrowView(services.db, access.burrow), eventId: null };
  }),

  // The Projects place: no projects, nothing to number.
  route(api.codeProjects.list, async ({ services, access }) => {
    const { timeZone } = access.burrow;
    return {
      on: false,
      t3: 'not_connected' as const,
      line: null,
      today: {
        day: dayOf(services.clock(), timeZone),
        timeZone,
        landed: { ...zeros, byPr: 0 },
        fixes: zeros,
        features: zeros,
        pending: 0,
        issues: zeros,
        beta: null,
        settled: zeros,
        github: false,
        asOf: null,
      },
      projects: [],
      settle: { today: 0, log: [], quiet: [], listOnly: true },
    };
  }),
  route(api.codeProjects.get, async () => {
    throw notFound('Project');
  }),
  route(api.codeProjects.settings, async () => {
    throw notFound('Project');
  }),
  route(api.codeProjects.tile, async ({ params, query }) => ({ tile: params.tile, range: query.range })),
  route(api.codeProjects.visit, async ({ services }) => {
    const at = services.clock().toISOString();
    return { since: at, at, updates: [] };
  }),
  route(api.codeProjects.hand, refuse(PROJECTS_GONE)),
  route(api.codeProjects.answer, refuse(PROJECTS_GONE)),
  route(api.codeProjects.settle, refuse(PROJECTS_GONE)),
  route(api.codeProjects.morning, refuse(PROJECTS_GONE)),
  route(api.codeProjects.schedule, refuse(PROJECTS_GONE)),
  route(api.codeProjects.manage, refuse(PROJECTS_GONE)),
  route(api.codeProjects.favorite, refuse(PROJECTS_GONE)),
  route(api.codeProjects.chat, refuse(PROJECTS_GONE)),
  route(api.codeProjects.saveSettings, refuse(PROJECTS_GONE)),
  route(api.conversations.projectControl, refuse(PROJECTS_GONE)),

  // The checklist cards' buttons; `delegations.models` stays, for the prompts' AI menus.
  route(api.delegations.pick, refuse(CHECKLIST_GONE)),
  route(api.delegations.start, refuse(CHECKLIST_GONE)),
  route(api.delegations.setAi, refuse(CHECKLIST_GONE)),
  route(api.delegations.stopTask, refuse(CHECKLIST_GONE)),
  route(api.delegations.stop, refuse(CHECKLIST_GONE)),
];
