/**
 * The bar's tabs on this phone now: the viewer's (a member has Chat and Settings), All Whombats' when it is on, and
 * Projects only while the open Whombat has software development on and answers the Projects place
 * (docs/decisions/projects.md). Our bar, iOS's own bar, the navigator, Places and Search read the same answer.
 */
import { useCodeProjects, useSessionProtocol } from '@whombat/client/react';
import { useMemo } from 'react';
import { useAllOn } from '../all/host';
import { tabsIn } from '../all/model';
import { useBurrowBase } from '../data/BurrowProvider';
import { projectsAsked, projectsTabOn } from '../data/codeProjects';
import { tabsFor } from '../data/memberApp';
import { useRole } from '../data/role';
import { type Tab, withProjects } from '../data/shell';

/** Whether Projects is one of the bar's tabs (and a place in Places and Search). */
export function useProjectsOn(): boolean {
  const { slug } = useBurrowBase();
  const owner = useRole().role === 'owner';
  const all = useAllOn();
  const protocol = useSessionProtocol();
  // The bar's read stays fresh a minute; the Projects pages read the same list again while they are open.
  const list = useCodeProjects(projectsAsked({ owner, all, protocol }) ? slug : null);
  return projectsTabOn({ owner, all, protocol, on: list.data?.on });
}

/** The bar's tabs in their order. */
export function useBarTabs(): readonly Tab[] {
  const { role } = useRole();
  const all = useAllOn();
  const projects = useProjectsOn();
  return useMemo(() => withProjects(tabsIn(all, tabsFor(role)), projects), [all, role, projects]);
}
