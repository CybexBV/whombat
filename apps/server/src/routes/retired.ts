/**
 * Session ops of parts Whombat no longer has: Projects and the Projects place, Software development, Whombat's own
 * council, the checklist cards that handed tasks to T3 Code, and Find My's pictures of the Mac's screen. Older apps still
 * call them, so each keeps its name:
 * a read answers an empty or switched-off page its contract accepts, a change refuses in plain words in the person's
 * language, and a change that only switches something off (or forgets it) changes nothing, since it is off already.
 */
import { api, type CodeProjectRef, dayOf, defaultSoftwareSetup, emptyOverrides } from '@whombat/core';
import type { RequestAuth } from '../auth/request';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { accountLocale, burrowLocale } from '../i18n/locale';
import { conflict } from '../lib/errors';
import { burrowView } from '../read/views';
import type { Services } from '../services';
import { type RouteDef, route } from './define';

/** The language of the person who asked. */
async function localeOf(services: Services, auth: RequestAuth): Promise<string | null> {
  return auth.account ? accountLocale(services, auth.account.id).catch(() => null) : burrowLocale(services);
}

/** A refusal in the language of the person who asked. */
async function refusal(services: Services, auth: RequestAuth, key: ServerMessageKey) {
  return conflict(tServer(await localeOf(services, auth), key));
}

const refuse =
  (key: ServerMessageKey) =>
  async ({ services, auth }: { services: Services; auth: RequestAuth }): Promise<never> => {
    throw await refusal(services, auth, key);
  };

const zeros = { today: 0, week: 0 };

/** Today's numbers of a place with no projects: all nought, nothing read from GitHub. */
function noNumbers(services: Services, timeZone: string) {
  return {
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
  };
}

const noSettle = { today: 0, log: [], quiet: [], listOnly: true };

/** The project an older app asks about, as a name and nothing else: Whombat keeps none any more. */
function goneProject(codeProjectId: string, locale: string | null): CodeProjectRef {
  return {
    id: codeProjectId as CodeProjectRef['id'],
    t3ProjectId: codeProjectId,
    name: tServer(locale, 'retired.projectName'),
    repo: null,
    beta: false,
    url: null,
    alsoIn: [],
  };
}

export const retiredRoutes: RouteDef[] = [
  // Whombat's own council.
  route(api.councils.goAhead, refuse('retired.council')),
  route(api.councils.stop, refuse('retired.council')),
  route(api.councils.saveSetup, refuse('retired.council')),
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
  route(api.software.setOn, async ({ body, services, access, auth }) => {
    if (body.on) throw await refusal(services, auth, 'retired.software');
    return { burrow: await burrowView(services.db, access.burrow), eventId: null };
  }),
  route(api.software.save, refuse('retired.software')),
  route(api.burrows.setProjects, async ({ body, services, access, auth }) => {
    if (body.projects) throw await refusal(services, auth, 'retired.projects');
    return { burrow: await burrowView(services.db, access.burrow), eventId: null };
  }),

  // The Projects place: no projects, nothing to number, and a project asked for by its id is empty.
  route(api.codeProjects.list, async ({ services, access }) => ({
    on: false,
    t3: 'not_connected' as const,
    line: null,
    today: noNumbers(services, access.burrow.timeZone),
    projects: [],
    settle: noSettle,
  })),
  route(api.codeProjects.get, async ({ params, services, access, auth }) => {
    const locale = await localeOf(services, auth);
    return {
      t3: 'not_connected' as const,
      project: goneProject(params.codeProjectId, locale),
      line: tServer(locale, 'retired.projects'),
      today: noNumbers(services, access.burrow.timeZone),
      needsYou: { inbox: [], asks: [] },
      work: { dusty: [], handed: [], own: [], ownMore: 0, chat: [] },
      ideas: [],
      done: [],
      settle: noSettle,
      chat: { conversationId: null },
      ownThreads: false,
      ownSettings: false,
    };
  }),
  route(api.codeProjects.settings, async ({ params, services, auth }) => ({
    project: goneProject(params.codeProjectId, await localeOf(services, auth)),
    ownThreads: false,
    overrides: emptyOverrides(),
    setup: { ...defaultSoftwareSetup(), updatedAt: null },
    options: null,
    t3: 'not_connected' as const,
  })),
  route(api.codeProjects.tile, async ({ params, query }) => ({ tile: params.tile, range: query.range })),
  // What changed since the person last looked: nothing. It only reads, though an app sends it as a visit.
  route(api.codeProjects.visit, async ({ services }) => {
    const at = services.clock().toISOString();
    return { since: at, at, updates: [] };
  }),
  route(api.codeProjects.hand, refuse('retired.projects')),
  route(api.codeProjects.answer, refuse('retired.projects')),
  route(api.codeProjects.settle, refuse('retired.projects')),
  route(api.codeProjects.morning, refuse('retired.projects')),
  route(api.codeProjects.schedule, refuse('retired.projects')),
  route(api.codeProjects.manage, refuse('retired.projects')),
  route(api.codeProjects.favorite, refuse('retired.projects')),
  route(api.codeProjects.chat, refuse('retired.projects')),
  route(api.codeProjects.saveSettings, refuse('retired.projects')),
  route(api.conversations.projectControl, refuse('retired.projects')),

  // The checklist cards' buttons; `delegations.models` stays, for the prompts' AI menus.
  route(api.delegations.pick, refuse('retired.checklist')),
  route(api.delegations.start, refuse('retired.checklist')),
  route(api.delegations.setAi, refuse('retired.checklist')),
  route(api.delegations.stopTask, refuse('retired.checklist')),
  route(api.delegations.stop, refuse('retired.checklist')),

  // “Show exactly” in Find My (docs/decisions/findmy-follow.md).
  route(api.hosts.findMyExact, refuse('retired.findMyPicture')),
  route(api.hosts.findMyPicture, refuse('retired.findMyPicture')),
];
