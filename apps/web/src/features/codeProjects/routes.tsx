/**
 * The Projects place's addresses (Whombat docs/decisions/projects-place.md): every T3 Code project with Dusty as its
 * product manager (`projects`), one project's page with its chat beside it (`projects/<cdp_…>`, `?thread=<msg_…>`,
 * `?start=1` for Start something), and its settings over that page (`projects/<cdp_…>/settings`).
 */
import { type AnyRoute, createRoute, notFound, useParams, useSearch } from '@tanstack/react-router';
import { CodeProjectScreen, CodeProjectsScreen, withScreens } from '../../app/routing/lazyScreens';
import { useOpenBurrow } from '../../app/routing/openBurrow';
import { validateProjectSearch, validProjectId } from './search';

type ProjectSearch = ReturnType<typeof validateProjectSearch>;

/** The page's project and search, read loosely: these routes hang under a parent the caller gives. */
function useProjectPlace(): { id: string; search: ProjectSearch } {
  const { id } = useParams({ strict: false }) as { id: string };
  return { id, search: useSearch({ strict: false }) as ProjectSearch };
}

const projectParams = {
  parse: (p: { id: string }) => {
    if (!validProjectId(p.id)) throw notFound();
    return { id: p.id };
  },
  stringify: (p: { id: string }) => ({ id: p.id }),
};

export function codeProjectRoutes<P extends AnyRoute>(parent: () => P) {
  const projectsRoute = createRoute({
    getParentRoute: parent,
    path: 'projects',
    component: withScreens([CodeProjectsScreen], function ProjectsRoute() {
      const burrow = useOpenBurrow();
      return <CodeProjectsScreen burrow={burrow} />;
    }),
  });

  const projectRoute = createRoute({
    getParentRoute: parent,
    path: 'projects/$id',
    params: projectParams,
    validateSearch: validateProjectSearch,
    component: withScreens([CodeProjectScreen], function ProjectRoute() {
      const burrow = useOpenBurrow();
      const { id, search } = useProjectPlace();
      const { thread, start } = search;
      return (
        <CodeProjectScreen burrow={burrow} id={id} settings={false} thread={thread ?? null} start={!!start} />
      );
    }),
  });

  const projectSettingsRoute = createRoute({
    getParentRoute: parent,
    path: 'projects/$id/settings',
    params: projectParams,
    validateSearch: validateProjectSearch,
    component: withScreens([CodeProjectScreen], function ProjectSettingsRoute() {
      const burrow = useOpenBurrow();
      const { id, search } = useProjectPlace();
      const { thread } = search;
      return <CodeProjectScreen burrow={burrow} id={id} settings thread={thread ?? null} start={false} />;
    }),
  });

  return [projectsRoute, projectRoute, projectSettingsRoute] as const;
}
