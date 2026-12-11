/**
 * One Whombat's part of Search across All Whombats on the phone (docs/decisions/multi-box.md): inside that Whombat's
 * providers (its own, or its `ForeignScope`), its own search of its chats for the words, the servers and connections
 * it knows that match them, and its assistant's answer once the person asks it. What acts (asking, posting an answer)
 * goes through that Whombat's own client, so it can only happen there.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useHomeOverview, useSearch, useWhombat } from '@whombat/client/react';
import type { BoxSearchRead } from '@whombat/client/unified';
import { type AgentLook, agentLookOf, type SearchAnswer } from '@whombat/core';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { type SearchEntry, searchEntries, searchMatches } from '../data/search';
import { useAgentWords, useTheAgentHere } from '../data/useAgent';
import { useI18n } from '../i18n';
import { type ScopeValue, useScopeValue } from './scope';

/** What one Whombat found, and what the page can ask of it. */
export interface BoxSearch extends BoxSearchRead<SearchEntry> {
  /** Its assistant: “Dusty”. */
  agent: string;
  look: AgentLook | null;
  /** Its assistant's answer for the words, as the Whombat last said it; null until someone asks. */
  answer: SearchAnswer | null;
  /** Its providers for what opens from its rows; null on the open Whombat. */
  scope: ScopeValue | null;
  /** Asks its assistant; the answer, or null when it couldn't take the question. Rejects with the refusal. */
  ask(q: string): Promise<SearchAnswer | null>;
  /** Posts its answer to a conversation there. */
  post(answerId: string, conversationId: string): Promise<void>;
  retry(): void;
}

export type ReportSearch = (device: string, value: BoxSearch | null) => void;

const QUERY_TYPE = 'all' as const;

/** Reads one Whombat's search for `q` and reports it up. Draws nothing. */
export function BoxSearchReader({ device, q, report }: { device: string; q: string; report: ReportSearch }) {
  const scope = useScopeValue(device);
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const words = useAgentWords();
  const agentHere = useTheAgentHere();
  const look = agentHere ? agentLookOf(agentHere) : null;
  const { client, queries } = useWhombat();
  const qc = useQueryClient();
  const typed = q.trim();
  const search = useSearch(
    { params: { burrow: slug }, query: { q: typed, type: QUERY_TYPE } },
    { enabled: !!typed && !!slug, retry: false },
  );
  const overview = useHomeOverview({ params: { burrow: slug } }, { retry: false });
  const things = useMemo(() => {
    if (!typed) return [];
    const all = searchEntries({
      threads: [],
      things: overview.data?.things,
      settings: [],
      assistant: words.Name,
      locale: rawLocale,
    }).filter((e) => e.group === 'things');
    return searchMatches(all, typed, rawLocale).flatMap((g) => g.rows);
  }, [typed, overview.data?.things, words.Name, rawLocale]);

  const latest = useRef({ slug, client, queries, qc, search });
  latest.current = { slug, client, queries, qc, search };
  const ask = useCallback(async (question: string): Promise<SearchAnswer | null> => {
    const { slug: burrow, client: c, queries: qs, qc: cache } = latest.current;
    const res = await c.search.ask({ params: { burrow }, body: { q: question } });
    if (res.status !== 'ok') return null;
    // The answer comes on as its Whombat's live updates patch this search's cache: it starts there.
    const { queryKey } = qs.search.query({ params: { burrow }, query: { q: question, type: QUERY_TYPE } });
    cache.setQueryData(queryKey, (prev) => (prev ? { ...prev, answer: res.data.answer } : prev));
    return res.data.answer;
  }, []);
  const post = useCallback(async (answerId: string, conversationId: string) => {
    const { slug: burrow, client: c } = latest.current;
    await c.search.postAnswer({ params: { burrow, answerId }, body: { conversationId } });
  }, []);
  const retry = useCallback(() => {
    void latest.current.search.refetch();
  }, []);

  const results = search.data?.results;
  const answer = search.data?.answer ?? null;
  const loading = !!typed && search.isPending && !search.error;
  const failed = !!typed && !!search.error && !search.data;
  const value = useMemo<BoxSearch>(
    () => ({
      device,
      q: typed,
      results: typed ? (results ?? []) : [],
      things,
      loading,
      failed,
      agent: words.Name,
      look,
      answer,
      scope,
      ask,
      post,
      retry,
    }),
    [device, typed, results, things, loading, failed, words.Name, look, answer, scope, ask, post, retry],
  );
  useEffect(() => report(device, value), [device, report, value]);
  useEffect(() => () => report(device, null), [device, report]);
  return null;
}
