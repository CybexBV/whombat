/** The Weather page of a Home box's Settings in React (Home API 2.60), for the web and the phone. */
import { useQuery } from '@tanstack/react-query';
import type { WeatherStatus } from '@whombat/home-api/v2';
import { useEffect, useMemo, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { type SourcesHere, useSetupChange, useSourcesSetup } from './connectionsSetupReact';
import { homeAppQueryKey } from './reactBase';
import { type WeatherForm, weatherForm, weatherSettingsOf } from './weatherSetup';

/** The panels' result follows the owner's edits, but not each key. */
export const WEATHER_PREVIEW_MS = 600;

export function useWeatherStatus(here: SourcesHere | null, enabled: boolean) {
  const app = here?.app ?? null;
  return useQuery({
    queryKey: homeAppQueryKey('weather.setup', { action: 'status' }),
    enabled: enabled && !!app,
    retry: (count, error) => !(error instanceof HomeBoxV2Error) && count < 1,
    queryFn: async (): Promise<WeatherStatus> => {
      const out = await (app as HomeAppApi).call('weather.setup', { action: 'status' });
      if (out.status !== 'status') throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
      return out.weather;
    },
  });
}

/**
 * The page's form over what the box has. Each edit asks for a preview after a moment, which is also what is confirmed,
 * so what the owner reads is what is saved.
 */
export function useWeatherSetup(here: SourcesHere, locale?: string | null) {
  const setup = useSourcesSetup(here, 'weather');
  const read = useWeatherStatus(here, setup.ready);
  const status = read.data ?? null;
  const change = useSetupChange(here, 'weather.setup', status?.revision);
  const [edited, setEdited] = useState<WeatherForm | null>(null);
  const saved = useMemo(() => (status ? weatherForm(status.settings, locale) : null), [status, locale]);
  const form = edited ?? saved;
  const made = useMemo(() => (edited ? weatherSettingsOf(edited) : null), [edited]);
  const { ask, clear } = change;
  const { ready } = setup;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an edit asks again
  useEffect(() => {
    if (!made || !('settings' in made) || !ready) return;
    const timer = setTimeout(() => ask({ kind: 'settings', settings: made.settings }), WEATHER_PREVIEW_MS);
    return () => clearTimeout(timer);
  }, [made, ready]);
  const done = !!change.saved && change.change?.kind === 'settings';
  useEffect(() => {
    if (done) setEdited(null);
  }, [done]);
  return {
    ...setup,
    status,
    loading: ready && read.isPending,
    failed: read.isError && !status,
    refresh: () => void read.refetch(),
    form,
    dirty: edited !== null,
    problem: made && 'problem' in made ? made : null,
    change,
    /** The preview on screen is of the form as it is now. */
    current:
      !!made &&
      'settings' in made &&
      change.change?.kind === 'settings' &&
      change.change.settings === made.settings,
    edit(patch: Partial<WeatherForm>) {
      if (!form) return;
      if (change.preview || change.problem || change.saved) clear();
      setEdited({ ...form, ...patch });
    },
    again: () => made && 'settings' in made && ask({ kind: 'settings', settings: made.settings }),
    reset() {
      clear();
      setEdited(null);
    },
    stopOlder: (feed: string) => ask({ kind: 'stopOlder', feed }),
  };
}
export type WeatherSetup = ReturnType<typeof useWeatherSetup>;
