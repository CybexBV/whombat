/**
 * Unified Search across All Whombats (`/all/search`, `⌘K` / `Ctrl+K`): searches chats across every reachable Whombat
 * (merged by timestamp newest-first, since scores aren't comparable across boxes) and combines client-side Things
 * (`servers` and `connections`) from each Whombat's `home.overview` without duplicating Settings or Places. Asking an
 * assistant runs only on one explicitly selected Whombat, never fanned out across the fleet.
 */

import { useRouterState } from '@tanstack/react-router';
import { AgentLookProvider } from '@whombat/avatars/look-context';
import { BrandMark } from '@whombat/brand/react';
import { appPath } from '@whombat/client';
import { licenceRefusalText } from '@whombat/client/managed';
import { useBootstrap, useHomeOverview, useTheAgent } from '@whombat/client/react';
import { unifiedWords } from '@whombat/client/unified';
import {
  type AgentLook,
  type AnswerAction,
  agentLookOf,
  DEFAULT_AGENT_LOOK,
  DEFAULT_AGENT_NAME,
  type Principal,
  type SearchAnswer,
  type SearchResult,
} from '@whombat/core';
import { ChevronRight, Search as SearchIcon, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BoxProviders } from '../../app/providers';
import { useSearchUpdate } from '../../app/routing/navigation';
import { Button, IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { SEARCH_WORDS } from '../../i18n/shared';
import { AnswerCard } from '../search/AnswerCard';
import { SearchResultRow } from '../search/SearchResultRow';
import styles from '../search/SearchScreen.module.css';
import { type CatalogEntry, matchCatalog, searchCatalog } from '../search/searchCatalog';
import { THING_ICONS } from '../things/thingIcons';
import { BOX_ATTR, isReady, type ReadyBox, useAllWhombats } from './allContext';
import unifiedStyles from './unified.module.css';
import { WhombatTag } from './WhombatMark';

interface BoxSearchState {
  device: string;
  agentName: string;
  /** Its agent's look, as its bootstrap says it. */
  look: AgentLook;
  principals: ReadonlyMap<string, Principal>;
  results: readonly SearchResult[];
  things: readonly CatalogEntry[];
  loading: boolean;
  failed: boolean;
}

/** Runs debounced search and thing-catalog matching for one reachable Whombat while `/all/search` is open. */
function BoxSearchReader({
  box,
  q,
  onState,
}: {
  box: ReadyBox;
  q: string;
  onState: (next: BoxSearchState) => void;
}) {
  const { data: bootstrap } = useBootstrap({ params: { burrow: box.burrow } });
  const { data: home } = useHomeOverview({ params: { burrow: box.burrow } }, { retry: false });
  const { words, agent } = useTheAgent(box.burrow);
  const look = agentLookOf(agent);
  const principals = useMemo(() => {
    const map = new Map<string, Principal>();
    for (const p of bootstrap?.principals ?? []) map.set(p.id, p);
    return map;
  }, [bootstrap]);
  const thingsCatalog = useMemo(
    () =>
      searchCatalog({
        things: home?.things,
        agent: words.name,
        here: { managed: true, looksAhead: false, finance: false, software: false },
        news: false,
      }).filter((e) => e.group === 'things'),
    [home?.things, words.name],
  );
  const matchedThings = useMemo(() => matchCatalog(thingsCatalog, q), [thingsCatalog, q]);

  const [results, setResults] = useState<readonly SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const seqRef = useRef(0);

  useEffect(() => {
    const trimmed = q.trim();
    const seq = ++seqRef.current;
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    let live = true;
    setLoading(true);
    setFailed(false);
    void box.services.client.search
      .query({ params: { burrow: box.burrow }, query: { q: trimmed, type: 'all' } })
      .then(
        (res) => {
          if (!live || seq !== seqRef.current) return;
          setResults(res.results);
          setLoading(false);
        },
        () => {
          if (!live || seq !== seqRef.current) return;
          setResults([]);
          setLoading(false);
          setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [box.services.client, box.burrow, q]);

  useEffect(() => {
    onState({
      device: box.device,
      agentName: words.name,
      look,
      principals,
      results,
      things: matchedThings,
      loading,
      failed,
    });
  }, [box.device, words.name, look, principals, results, matchedThings, loading, failed, onState]);

  return null;
}

export function AllSearchScreen() {
  const all = useAllWhombats();
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const toast = useToast();
  const ids = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const updateSearch = useSearchUpdate();
  const rawSearch = useRouterState({ select: (s) => s.location.search }) as { q?: unknown };
  const q = typeof rawSearch.q === 'string' ? rawSearch.q : '';
  const [text, setText] = useState(q);

  useEffect(() => setText(q), [q]);
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (text === q) return;
    const timer = setTimeout(() => {
      void updateSearch((prev) => ({ ...prev, q: text || undefined }));
    }, 250);
    return () => clearTimeout(timer);
  }, [text, q, updateSearch]);

  const ready = useMemo(() => all.boxes.filter(isReady), [all.boxes]);
  const byDevice = useMemo(() => new Map(ready.map((b) => [b.device, b])), [ready]);
  const [reads, setReads] = useState<ReadonlyMap<string, BoxSearchState>>(new Map());
  const onBoxState = useCallback((next: BoxSearchState) => {
    setReads((prev) => {
      if (prev.get(next.device) === next) return prev;
      const copy = new Map(prev);
      copy.set(next.device, next);
      return copy;
    });
  }, []);

  // Single-Whombat Ask target: defaults to the user's preferred new-chat Whombat, never fanned out.
  const [askDevice, setAskDevice] = useState<string>(() => all.newChatBox);
  const askBox = byDevice.get(askDevice) ?? ready[0] ?? null;
  // Each Whombat's agent by its own name and look; its default name only until its Whombat said it.
  const agentNameOf = (b: ReadyBox) => reads.get(b.device)?.agentName || b.assistant || DEFAULT_AGENT_NAME;
  const lookOf = (b: ReadyBox) => reads.get(b.device)?.look ?? b.look ?? DEFAULT_AGENT_LOOK;
  const askAgentName = askBox ? agentNameOf(askBox) : DEFAULT_AGENT_NAME;
  const [asking, setAsking] = useState(false);
  const [askedAnswer, setAskedAnswer] = useState<{
    q: string;
    device: string;
    agentName: string;
    answer: SearchAnswer;
  } | null>(null);

  const runAsk = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || !askBox || asking) return;
      setAsking(true);
      try {
        const res = await askBox.services.client.search.ask({
          params: { burrow: askBox.burrow },
          body: { q: trimmed },
        });
        if (res.status === 'ok' && res.data.answer.status !== 'none') {
          setAskedAnswer({
            q: trimmed,
            device: askBox.device,
            agentName: askAgentName,
            answer: res.data.answer,
          });
        }
      } catch (err) {
        const licence = licenceRefusalText(err, uiLocale);
        if (licence) toast.show(licence);
      } finally {
        setAsking(false);
      }
    },
    [askBox, askAgentName, asking, toast, uiLocale],
  );

  // Merge chat results newest-first across all reachable boxes.
  const mergedChats = useMemo(() => {
    const out: { box: ReadyBox; result: SearchResult; author: Principal | undefined; ts: number }[] = [];
    for (const box of ready) {
      const st = reads.get(box.device);
      if (!st) continue;
      for (const result of st.results) {
        const parsed = Date.parse(result.createdAt);
        out.push({
          box,
          result,
          author: st.principals.get(result.authorId),
          ts: Number.isNaN(parsed) ? 0 : parsed,
        });
      }
    }
    out.sort((a, b) => b.ts - a.ts);
    return out;
  }, [ready, reads]);

  // Merge Things (servers & connections) across all reachable boxes.
  const mergedThings = useMemo(() => {
    const out: { box: ReadyBox; entry: CatalogEntry }[] = [];
    for (const box of ready) {
      const st = reads.get(box.device);
      if (!st) continue;
      for (const entry of st.things) out.push({ box, entry });
    }
    return out;
  }, [ready, reads]);

  const typed = q.trim();
  const anyLoading = Boolean(typed) && ready.some((b) => reads.get(b.device)?.loading);
  const unreachable = ready
    .filter((b) => reads.get(b.device)?.failed)
    .map((b) => b.name)
    .concat(all.boxes.filter((b) => !isReady(b) && b.status !== 'connecting').map((b) => b.name));
  const note = w.unreachable(unreachable);
  const total = mergedChats.length + mergedThings.length;
  const activeAnswer = askedAnswer && askedAnswer.q === typed ? askedAnswer : null;
  const answerBox = activeAnswer ? byDevice.get(activeAnswer.device) : undefined;

  const handleAnswerAction = (action: AnswerAction) => {
    if (!activeAnswer || !answerBox) return;
    if (action.kind === 'post') {
      void answerBox.services.client.search.postAnswer({
        params: { burrow: answerBox.burrow, answerId: activeAnswer.answer.id },
        body: { conversationId: action.conversationId },
      });
    } else {
      all.unified.open(answerBox.device, appPath(action.link));
    }
  };

  const setQuery = (next: string) => {
    setText(next);
    void updateSearch((prev) => ({ ...prev, q: next || undefined }));
    inputRef.current?.focus();
  };

  return (
    <div className={styles.scroll} data-screen="all-search" data-all-whombats="">
      {ready.map((b) => (
        <BoxProviders key={b.device} services={b.services} look={b.look} pipe={false}>
          <BoxSearchReader box={b} q={q} onState={onBoxState} />
        </BoxProviders>
      ))}
      <div className={styles.page}>
        <div>
          <h1 id={`${ids}-title`} className={styles.title} tabIndex={-1}>
            {w.allSearchTitle}
          </h1>
          <p className={styles.intro}>{w.allSearchIntro}</p>
        </div>
        {note ? (
          <p className={unifiedStyles.allNote} role="status">
            {note}
          </p>
        ) : null}
        <search>
          <form
            className={styles.field}
            onSubmit={(e) => {
              e.preventDefault();
              if (text !== q) void updateSearch((prev) => ({ ...prev, q: text || undefined }));
            }}
          >
            <label className={styles.fieldLabel}>
              <Icon icon={SearchIcon} size={20} className={styles.fieldIcon} />
              <span className={styles.srOnly}>{SEARCH_WORDS.field}</span>
              <input
                ref={inputRef}
                data-search-input
                className={styles.input}
                autoComplete="off"
                enterKeyHint="search"
                value={text}
                aria-controls={`${ids}-results`}
                onChange={(e) => setText(e.target.value)}
                placeholder={SEARCH_WORDS.field}
              />
            </label>
            {text ? (
              <IconButton
                label={SEARCH_WORDS.clear}
                className={styles.clearField}
                onClick={() => setQuery('')}
              >
                <Icon icon={X} size={18} />
              </IconButton>
            ) : null}
          </form>
        </search>
        <p className={styles.meta} role="status" aria-live="polite">
          {!typed
            ? ''
            : anyLoading
              ? SEARCH_WORDS.searching
              : total === 0
                ? SEARCH_WORDS.noResults
                : SEARCH_WORDS.results(total)}
        </p>

        <div id={`${ids}-results`} className={styles.groups}>
          {activeAnswer && answerBox ? (
            <AnswerCard
              answer={activeAnswer.answer}
              agentName={`${activeAnswer.agentName} · ${answerBox.name}`}
              look={lookOf(answerBox)}
              onAction={handleAnswerAction}
              citationHref={(n) => {
                const id = activeAnswer.answer.citations.find((c) => c.n === n)?.resultId;
                const hit = reads.get(answerBox.device)?.results.find((r) => r.id === id);
                return hit ? appPath(hit.link) : null;
              }}
              onNavigate={(href) => all.unified.open(answerBox.device, href)}
            />
          ) : null}

          {!typed ? (
            <section className={styles.state} aria-labelledby={`${ids}-empty`}>
              <Icon icon={SearchIcon} size={30} className={styles.stateIcon} />
              <h2 id={`${ids}-empty`} className={styles.stateTitle}>
                {SEARCH_WORDS.emptyTitle}
              </h2>
              <p className={styles.stateBody}>{w.allSearchIntro}</p>
            </section>
          ) : anyLoading && total === 0 ? (
            <SkeletonRows count={4} lines={2} />
          ) : !anyLoading && total === 0 && !activeAnswer ? (
            <section className={styles.state} aria-labelledby={`${ids}-none`}>
              <h2 id={`${ids}-none`} className={styles.stateTitle}>
                {SEARCH_WORDS.noResultsTitle(typed)}
              </h2>
              <p className={styles.stateBody}>{SEARCH_WORDS.noResultsBody}</p>
              <Button
                variant="secondary"
                size="md"
                className={styles.stateButton}
                onClick={() => setQuery('')}
              >
                {SEARCH_WORDS.clear}
              </Button>
            </section>
          ) : (
            <>
              {mergedChats.length > 0 ? (
                <section className={styles.group} aria-labelledby={`${ids}-chats`} data-search-group="chats">
                  <h2 id={`${ids}-chats`} className={styles.groupTitle}>
                    {SEARCH_WORDS.groups.chats}
                  </h2>
                  <div className={styles.list}>
                    {mergedChats.map(({ box, result, author }) => (
                      <div
                        key={`${box.device}:${result.id}`}
                        className={styles.chatRow}
                        {...{ [BOX_ATTR]: box.device }}
                      >
                        {/* The row's author may be that Whombat's agent: its own look. */}
                        <AgentLookProvider value={lookOf(box)}>
                          <SearchResultRow
                            result={result}
                            author={author}
                            whombat={<WhombatTag name={box.name} accent={box.accent} />}
                            onOpen={() => all.unified.open(box.device, appPath(result.link))}
                          />
                        </AgentLookProvider>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {mergedThings.length > 0 ? (
                <section
                  className={styles.group}
                  aria-labelledby={`${ids}-things`}
                  data-search-group="things"
                >
                  <h2 id={`${ids}-things`} className={styles.groupTitle}>
                    {SEARCH_WORDS.groups.things}
                  </h2>
                  <div className={styles.list}>
                    {mergedThings.map(({ box, entry }) => (
                      <a
                        key={`${box.device}:${entry.key}`}
                        href={entry.href}
                        className={styles.row}
                        {...{ [BOX_ATTR]: box.device }}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                          event.preventDefault();
                          all.unified.open(box.device, entry.href);
                        }}
                      >
                        <span className={styles.rowMark} aria-hidden="true">
                          {entry.icon.kind === 'mark' ? (
                            <BrandMark mark={entry.icon.mark} size={20} />
                          ) : entry.icon.kind === 'glyph' ? (
                            <Icon icon={THING_ICONS[entry.icon.glyph]} size={20} />
                          ) : null}
                        </span>
                        <span className={styles.rowText}>
                          <strong className={styles.rowTitle}>{entry.title}</strong>
                          <small className={styles.rowLine}>{entry.line}</small>
                        </span>
                        <WhombatTag
                          name={box.name}
                          accent={box.accent}
                          className={unifiedStyles.catalogTag}
                        />
                        <Icon icon={ChevronRight} size={16} className={styles.rowChevron} />
                      </a>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}

          {typed && askBox ? (
            <div className={unifiedStyles.allAskBar} data-all-search-ask="">
              <label className={unifiedStyles.allAskPick}>
                <span>{w.whoAnswers}</span>
                <select
                  className={unifiedStyles.allAskSelect}
                  value={askBox.device}
                  onChange={(e) => setAskDevice(e.target.value)}
                >
                  {ready.map((b) => (
                    <option key={b.device} value={b.device}>
                      {w.agentOn(agentNameOf(b), b.name)}
                    </option>
                  ))}
                </select>
              </label>
              <Button variant="secondary" size="sm" disabled={asking} onClick={() => void runAsk(typed)}>
                {w.allSearchAsk(askAgentName, askBox.name)}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
