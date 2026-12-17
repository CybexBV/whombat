/**
 * The open Home box as the phone's climate, water and charging parts read it (Home API 2.33,
 * `docs/contracts/home-workflows.md`): who asks, by which route, and in which session, so a control's lost answer or
 * an open sheet never outlives the session it was made in.
 */
import type { HomeApiVersion, HomeAppApi, HomeRole, HomeRoute } from '@whombat/client/home-box-app';
import { useMemo } from 'react';
import type { HomeBoxHere } from './here';

export interface HomeWorkflowsPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/** The workflows parts' view of a Home box; null on a Whombat's own Home. */
export function useHomeWorkflowsPlace(here: HomeBoxHere | null): HomeWorkflowsPlace | null {
  const state = here?.state;
  const open = state?.phase === 'open' ? state : null;
  const session = open ? `${open.you?.person ?? ''}|${open.you?.role ?? ''}|${open.route}` : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            box: here.box,
            version: open?.api ?? here.version ?? null,
            role: here.role,
            route: open?.route ?? null,
            connected: open !== null,
            session,
          }
        : null,
    [here, open, session],
  );
}
