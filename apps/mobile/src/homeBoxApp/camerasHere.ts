/**
 * The open Home box as the phone's camera parts read it (Home API 2.31, `docs/contracts/home-cameras.md`): who asks, by
 * which route, and in which session, so a picture goes the moment any of them changes. A snapshot or a live frame shows
 * from memory alone: its bytes become an inline address the picture view never keeps (`cachePolicy="none"`), never a
 * file.
 */
import { base64 } from '@whombat/client';
import type { HomeApiVersion, HomeAppApi, HomeRole, HomeRoute } from '@whombat/client/home-box-app';
import { useMemo } from 'react';
import type { HomeBoxHere } from './here';

export interface HomeCamerasPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/** The camera parts' view of a Home box; null on a Whombat's own Home. */
export function useHomeCamerasPlace(here: HomeBoxHere | null): HomeCamerasPlace | null {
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

/** A checked JPEG's bytes as an inline address, built only while the picture shows. */
export function homeCameraPictureUri(bytes: Uint8Array): string {
  return `data:image/jpeg;base64,${base64(bytes)}`;
}
