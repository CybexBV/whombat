/**
 * The dashboards' own addresses under a Home box: Manage dashboards (`dashboards`), Bring in from Home Assistant
 * (`dashboards/bring-in`), one dashboard (`dashboards/<id>`, its page in `?page=`) and its editor
 * (`dashboards/<id>/edit`). A Home box below Home API 2.14 has none of them, so they go back to Home's start.
 */
import { Navigate, useSearch } from '@tanstack/react-router';
import { useHouseholdOptions } from '../homeBox/householdParts';
import { useHomeBase } from '../homeBoxApp/context';
import { HomeDashboardPage, useDashboardsHere } from './HomeDashboard';
import { HomeDashboardEdit } from './HomeDashboardEdit';
import { HomeDashboardsBringIn, HomeDashboardsManage } from './HomeDashboardsManage';

export type HomeDashboardsView =
  | { kind: 'manage' }
  | { kind: 'bringIn' }
  | { kind: 'dashboard'; id: string }
  | { kind: 'edit'; id: string };

export function HomeDashboardsScreen({ view }: { view: HomeDashboardsView }) {
  const here = useDashboardsHere();
  const base = useHomeBase();
  const o = useHouseholdOptions();
  const search = useSearch({ strict: false }) as { page?: string };
  if (!here) return <Navigate to={base as never} replace />;
  switch (view.kind) {
    case 'manage':
      return <HomeDashboardsManage here={here} o={o} />;
    case 'bringIn':
      return <HomeDashboardsBringIn here={here} o={o} />;
    case 'edit':
      return <HomeDashboardEdit key={view.id} here={here} id={view.id} pageKey={search.page ?? null} o={o} />;
    case 'dashboard':
      return (
        <HomeDashboardPage
          key={view.id}
          here={here}
          id={view.id}
          pageKey={search.page ?? null}
          o={o}
          asStart={false}
          fallback={null}
        />
      );
  }
}
