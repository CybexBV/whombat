/**
 * What each light takes now (Home API 2.32, `rules.lighting` `options`), for the automation editors: read page by page,
 * only for owners and admins of a Home box at 2.32, in their own session. Until every light is read, or where they
 * can't all be, nothing new is offered (`NO_LIGHT_OPTIONS`): a fade or lowest level a rule already has stays as it is,
 * for the Home box's review to check.
 */
import { useQuery } from '@tanstack/react-query';
import type { LightOptionsRow } from '@whombat/home-api/v2';
import { useMemo } from 'react';
import {
  type HomeLightOptions,
  homeLightingSpoken,
  homeLightOptions,
  NO_LIGHT_OPTIONS,
} from '../homeBox/lightSteps';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';

/** At most this many pages of 64 lights: a home with more is read as not wholly known, so nothing new is offered. */
const LIGHT_OPTION_PAGES = 16;

export const HOME_LIGHT_OPTIONS_KEY = homeAppQueryKey('rules.lighting', { action: 'options' });

/** Every light's options, page by page; null when the Home box answered something else or there were too many. */
export async function homeLightOptionRows(app: HomeAppApi): Promise<LightOptionsRow[] | null> {
  const rows: LightOptionsRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < LIGHT_OPTION_PAGES; page++) {
    const out = await app.call('rules.lighting', { action: 'options', ...(after ? { after } : {}) });
    if (out.status !== 'options') return null;
    rows.push(...out.lights);
    if (!out.next) return rows;
    after = out.next;
  }
  return null;
}

/**
 * What each light takes, for an editor that may change automations (`enabled`: an owner or admin). A Home box before
 * 2.32 is never asked; a failed or partial read offers nothing new.
 */
export function useHomeLightOptions(
  app: HomeAppApi | null,
  minor: number | null | undefined,
  enabled: boolean,
): HomeLightOptions {
  const on = !!app && enabled && homeLightingSpoken(minor);
  const read = useQuery<LightOptionsRow[] | null>({
    queryKey: HOME_LIGHT_OPTIONS_KEY,
    queryFn: () => (app ? homeLightOptionRows(app) : Promise.resolve(null)),
    enabled: on,
    retry: false,
    staleTime: 60_000,
  });
  const rows = on && read.isSuccess ? read.data : null;
  return useMemo(() => (rows ? homeLightOptions(rows) : NO_LIGHT_OPTIONS), [rows]);
}
