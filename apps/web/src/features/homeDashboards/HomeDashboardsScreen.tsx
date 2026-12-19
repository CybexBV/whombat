/**
 * The dashboards' own addresses under a Home box: Manage dashboards (`dashboards`), one dashboard (`dashboards/<id>`,
 * its page in `?page=`) and its editor (`dashboards/<id>/edit`). A Home box below Home API 2.14 has none of them, so
 * they go back to Home's start. The page that copied a Home Assistant dashboard is gone (HOM-287): the router sends an
 * old link to it (`dashboards/bring-in`) to Manage dashboards.
 */
import { Navigate, useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { HomeHeldReviewHost } from '../homeBox/homeControls';
import { useHouseholdOptions } from '../homeBox/householdParts';
import { type HomeBoxHere, useHomeBase } from '../homeBoxApp/context';
import { HomeDashboardPage, useDashboardsHere } from './HomeDashboard';
import { HomeDashboardEdit } from './HomeDashboardEdit';
import s from './HomeDashboards.module.css';
import { HomeDashboardsManage } from './HomeDashboardsManage';

export type HomeDashboardsView =
  | { kind: 'manage' }
  | { kind: 'dashboard'; id: string }
  | { kind: 'edit'; id: string };

export function HomeDashboardsScreen({ view }: { view: HomeDashboardsView }) {
  const here = useDashboardsHere();
  const base = useHomeBase();
  const o = useHouseholdOptions();
  const search = useSearch({ strict: false }) as { page?: string };
  if (!here) return <Navigate to={base as never} replace />;
  // The shell's frame doesn't scroll: Home's start has its section's scroller, these addresses this one.
  return (
    <div className={s.scroll} data-dash-scroll="">
      <DashboardsView view={view} here={here} o={o} pageKey={search.page ?? null} />
    </div>
  );
}

function DashboardsView({
  view,
  here,
  o,
  pageKey,
}: {
  view: HomeDashboardsView;
  here: HomeBoxHere;
  o: HomeViewOptions;
  pageKey: string | null;
}) {
  switch (view.kind) {
    case 'manage':
      return <HomeDashboardsManage here={here} o={o} />;
    case 'edit':
      return <HomeDashboardEdit key={view.id} here={here} id={view.id} pageKey={pageKey} o={o} />;
    case 'dashboard':
      // Home's start has its section's review; away from it the dashboard shows Home's review of a held control or an
      // Ask me setting tapped on any of its pages (Home API 2.46), and another dashboard closes it unsent.
      return (
        <HomeHeldReviewHost key={view.id} o={o}>
          <HomeDashboardPage
            here={here}
            id={view.id}
            pageKey={pageKey}
            o={o}
            asStart={false}
            fallback={null}
          />
        </HomeHeldReviewHost>
      );
  }
}
