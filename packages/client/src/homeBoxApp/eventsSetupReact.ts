/** What can start a routine, in React (Home API 2.60), for the web and the phone. A webhook's key is never cached. */
import { useQuery } from '@tanstack/react-query';
import type { EventSetupRow, HomeCallOutput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { type SourcesHere, useSetupChange, useSourcesSetup } from './connectionsSetupReact';
import type { PresenceSetupRow } from './eventsSetup';
import { homeAppQueryKey } from './reactBase';

export const EVENTS_LISTEN_MS = 2_000;
type Out = HomeCallOutput<'events.setup'>;
type Listening = Extract<Out, { status: 'listening' }>;

export interface EventsList {
  revision: number;
  sources: EventSetupRow[];
  presence: PresenceSetupRow[];
  prices: Extract<Out, { status: 'list' }>['prices'];
}

export function useEventsSetup(here: SourcesHere | null) {
  const setup = useSourcesSetup(here, 'events');
  const app = here?.app ?? null;
  const read = useQuery({
    queryKey: homeAppQueryKey('events.setup', { action: 'list' }),
    enabled: setup.ready && !!app,
    retry: (count, error) => !(error instanceof HomeBoxV2Error) && count < 1,
    queryFn: async (): Promise<EventsList> => {
      const pages: Extract<Out, { status: 'list' }>[] = [];
      let after: string | undefined;
      // 32 of each of the four kinds, 32 a page.
      while (pages.length < 5) {
        const input = { action: 'list' as const, ...(after && { after }) };
        const out: Out = await (app as HomeAppApi).call('events.setup', input);
        if (out.status !== 'list') throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
        pages.push(out);
        if (!out.next) break;
        after = out.next;
      }
      const { revision, presence, prices } = pages[0] as (typeof pages)[number];
      return { revision, presence, prices, sources: pages.flatMap((p) => p.sources) };
    },
  });
  const change = useSetupChange(here, 'events.setup', read.data?.revision);
  return {
    ...setup,
    list: read.data ?? null,
    loading: setup.ready && read.isPending,
    failed: read.isError && !read.data,
    refresh: () => void read.refetch(),
    change,
  };
}
export type EventsSetup = ReturnType<typeof useEventsSetup>;

/** Listens for one source's next message, which starts no routine. Asks until something came or the minute is over. */
export function useEventListen(here: SourcesHere | null, source: string | null) {
  const app = useRef<HomeAppApi | null>(null);
  app.current = here?.app ?? null;
  const [state, set] = useState<{ is: 'idle' | 'ended' | 'failed' } | { is: 'on'; answer: Listening | null }>(
    {
      is: 'idle',
    },
  );
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const turn = useRef(0);
  const stop = useCallback(() => {
    turn.current++;
    clearTimeout(timer.current);
    set({ is: 'idle' });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another source is another question
  useEffect(
    () => () => {
      turn.current++;
      clearTimeout(timer.current);
    },
    [source],
  );
  const start = useCallback(() => {
    if (!source) return;
    const mine = ++turn.current;
    clearTimeout(timer.current);
    set({ is: 'on', answer: null });
    const ask = async () => {
      let out: Out | null = null;
      try {
        out = (await app.current?.call('events.setup', { action: 'listen', source })) ?? null;
      } catch {
        out = null;
      }
      if (mine !== turn.current) return;
      if (out?.status !== 'listening') return set({ is: 'failed' });
      if (!out.heard && !out.refused && Date.parse(out.until) <= Date.now()) return set({ is: 'ended' });
      set({ is: 'on', answer: out });
      if (!out.heard) timer.current = setTimeout(() => void ask(), EVENTS_LISTEN_MS);
    };
    void ask();
  }, [source]);
  return { state, start, stop };
}
