/**
 * The open Home box as the phone's alarm parts read it (Home API 2.34, `docs/contracts/home-alarm.md`): who asks, with
 * which role, by which route and in which session, so a sheet, a draft or a review goes the moment any of them changes.
 */
import type { HomeApiVersion, HomeAppApi, HomeRole, HomeRoute } from '@whombat/client/home-box-app';
import { useMemo } from 'react';
import type { HomeBoxHere } from './here';

export interface HomeAlarmPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  /** The open session's own role, else the role last known. */
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person; null while none is open. */
  person: string | null;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/** The alarm parts' view of a Home box; null on a Whombat's own Home. */
export function useHomeAlarmPlace(here: HomeBoxHere | null): HomeAlarmPlace | null {
  const state = here?.state;
  const open = state?.phase === 'open' ? state : null;
  const role = open?.you?.role ?? here?.role ?? null;
  const person = open?.you?.person ?? null;
  const session = open ? `${person ?? ''}|${open.you?.role ?? ''}|${open.route}` : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            box: here.box,
            version: open?.api ?? here.version ?? null,
            role,
            route: open?.route ?? null,
            connected: open !== null,
            person,
            session,
          }
        : null,
    [here, open, role, person, session],
  );
}
