/**
 * Search across the chosen Whombats. Home names, pages and available rooms stay in this browser.
 */
import { useRouterState } from '@tanstack/react-router';
import { AgentLookProvider } from '@whombat/avatars/look-context';
import { BrandMark } from '@whombat/brand/react';
import { appPath } from '@whombat/client';
import { licenceRefusalText } from '@whombat/client/managed';
import { useBootstrap, useHomeOverview, useSearch, useTheAgent } from '@whombat/client/react';
import {
  allSearchScope,
  allSearchView,
  askDeviceOf,
  type BoxSearchRead,
  type SearchSource,
  unifiedWords,
} from '@whombat/client/unified';
import {
  type AgentLook,
  type AnswerAction,
  agentLookOf,
  DEFAULT_AGENT_LOOK,
  DEFAULT_AGENT_NAME,
  type Principal,
  type SearchAnswer,
} from '@whombat/core';
import { ChevronRight, Search as SearchIcon, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BoxProviders } from '../../app/providers';
import { useSearchUpdate } from '../../app/routing/navigation';
import { Button, IconButton } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { cx } from '../../components/cx';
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
import own from './AllSearch.module.css';
import { ALL_SEARCH_PATH, BOX_ATTR, isReady, type ReadyBox, useAllWhombats } from './allContext';
import { HomeSearchRow, useSearchHomes } from './searchHomes';
import unifiedStyles from './unified.module.css';
import { WhombatMark, WhombatTag } from './WhombatMark';

interface BoxSearchState extends BoxSearchRead<CatalogEntry> {
  agentName: string;
  answer: SearchAnswer | null;
  /** Its agent's look, as its bootstrap says it. */
  look: AgentLook;
  principals: ReadonlyMap<string, Principal>;
}

/** Runs debounced search and thing-catalog matching for one reachable Whombat while `/all/search` is open. */
function BoxSearchReader({
  box,
  q,
  onState,
}: {
  box: ReadyBox;
  q: string;
  onState: (device: string, next: BoxSearchState | null) => void;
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
        here: { managed: true, looksAhead: false, finance: false },
        news: false,
      }).filter((e) => e.group === 'things'),
    [home?.things, words.name],
  );
  const matchedThings = useMemo(() => matchCatalog(thingsCatalog, q), [thingsCatalog, q]);

  const query = useSearch(q ? { params: { burrow: box.burrow }, query: { q, type: 'all' } } : null, {
    retry: false,
  });
  const { data, isPending, isError } = query;
  useEffect(() => {
    onState(box.device, {
      device: box.device,
      agentName: words.name,
      look,
      principals,
      q,
      results: data?.results ?? [],
      answer: data?.answer ?? null,
      things: matchedThings,
      loading: !!q && isPending,
      failed: !!q && isError && !data,
    });
  }, [box.device, words.name, look, principals, q, data, matchedThings, isPending, isError, onState]);
  useEffect(() => () => onState(box.device, null), [box.device, onState]);

  return null;
}

export function AllSearchScreen() {
  // The new address can arrive before this screen unmounts. Its parameters aren't a search across all boxes.
  const search = useRouterState({
    select: (s) => (s.location.pathname === ALL_SEARCH_PATH ? s.location.search : null),
  });
  return search ? <AllSearch search={search} /> : null;
}

function AllSearch({ search }: { search: { q?: unknown; source?: unknown } }) {
  const all = useAllWhombats();
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const toast = useToast();
  const ids = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const updateSearch = useSearchUpdate();
  const { q: rawQuery, source: rawSource } = search;
  const q = typeof rawQuery === 'string' ? rawQuery : '';
  const source = rawSource === undefined ? null : typeof rawSource === 'string' ? rawSource : '';
  const homes = useSearchHomes(source);
  const available = useMemo(() => all.boxes.filter(isReady), [all.boxes]);
  const scope = useMemo(
    () => allSearchScope({ source, whombats: available, homes, locale: uiLocale }),
    [available, homes, source, uiLocale],
  );
  const ready = available.filter((b) => scope.devices.includes(b.device));
  const byDevice = new Map(ready.map((b) => [b.device, b]));
  const homeOnly = scope.selected?.kind === 'home';
  const field = scope.selected && source ? w.searchHere(scope.selected.name) : SEARCH_WORDS.field;
  // Keep Home edits separate even if Back or Forward changes the filter.
  const local = homeOnly || !scope.selected;
  const [draft, setDraft] = useState(local ? '' : q);
  const [homeDraft, setHomeDraft] = useState<string | null>(null);
  const text = local ? (homeDraft ?? q) : draft;
  const setText = local ? setHomeDraft : setDraft;
  const typed = text.trim();
  useEffect(() => {
    if (local) return;
    setDraft(q);
    setHomeDraft(null);
  }, [q, local]);
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (local || text === q) return;
    const timer = setTimeout(() => {
      void updateSearch((prev) => ({ ...prev, q: text || undefined }));
    }, 250);
    return () => clearTimeout(timer);
  }, [text, q, local, updateSearch]);

  const choose = ({ key, kind }: SearchSource) => {
    if (key === source) return;
    if (kind === 'home') setHomeDraft(text);
    void updateSearch((prev) => ({
      ...prev,
      source: key ?? undefined,
      q: kind === 'home' || !scope.selected ? undefined : draft || undefined,
    }));
  };

  const [reads, setReads] = useState<ReadonlyMap<string, BoxSearchState>>(new Map());
  const onBoxState = useCallback((device: string, next: BoxSearchState | null) => {
    setReads((prev) => {
      if ((prev.get(device) ?? null) === next) return prev;
      const copy = new Map(prev);
      if (next) copy.set(device, next);
      else copy.delete(device);
      return copy;
    });
  }, []);

  const [askDevice, setAskDevice] = useState<string | null>(null);
  const askAt = askDeviceOf(scope.devices, askDevice, all.newChatBox);
  const askBox = (askAt && byDevice.get(askAt)) || null;
  // Each Whombat's agent by its own name and look; its default name only until its Whombat said it.
  const agentNameOf = (b: ReadyBox) => reads.get(b.device)?.agentName || b.assistant || DEFAULT_AGENT_NAME;
  const lookOf = (b: ReadyBox) => reads.get(b.device)?.look ?? b.look ?? DEFAULT_AGENT_LOOK;
  const askAgentName = askBox ? agentNameOf(askBox) : DEFAULT_AGENT_NAME;
  const [asking, setAsking] = useState(false);
  const request = useRef(0);
  const [askedAnswer, setAskedAnswer] = useState<{
    q: string;
    device: string;
    agentName: string;
    answer: SearchAnswer;
  } | null>(null);

  // Changing the words or target dismisses the previous answer, including a late reply.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these two values identify the question.
  useEffect(() => {
    request.current++;
    setAsking(false);
    setAskedAnswer(null);
  }, [askAt, typed]);

  const runAsk = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || !askBox || asking) return;
      const current = ++request.current;
      setAsking(true);
      try {
        const res = await askBox.services.client.search.ask({
          params: { burrow: askBox.burrow },
          body: { q: trimmed },
        });
        if (current !== request.current) return;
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
        if (current === request.current && licence) toast.show(licence);
      } finally {
        if (current === request.current) setAsking(false);
      }
    },
    [askBox, askAgentName, asking, toast, uiLocale],
  );

  // Chats newest first across the Whombats and their things in the Whombats' order, each with its Whombat.
  const found = useMemo(
    () =>
      allSearchView({
        q: typed,
        order: scope.devices,
        homes: scope.homes,
        browseHome: homeOnly,
        locale: uiLocale,
        reads,
        keyOf: (entry: CatalogEntry) => entry.key,
      }),
    [typed, scope, homeOnly, uiLocale, reads],
  );
  const mergedChats = found.chats.flatMap(({ device, result, key }) => {
    const box = byDevice.get(device);
    return box ? [{ box, result, key, author: reads.get(device)?.principals.get(result.authorId) }] : [];
  });
  const mergedThings = found.things.flatMap(({ device, thing, key }) => {
    const box = byDevice.get(device);
    return box ? [{ box, entry: thing, key }] : [];
  });

  const anyLoading = !!typed && (found.loading || ready.some((b) => !reads.has(b.device)));
  const unreachable = found.failed
    .flatMap((device) => byDevice.get(device)?.name ?? [])
    .concat(
      all.boxes.filter((b) => source === null && !isReady(b) && b.status !== 'connecting').map((b) => b.name),
    );
  const note = w.unreachable(unreachable);
  const total = found.total;
  const activeAnswer =
    askedAnswer && askedAnswer.device === askAt && askedAnswer.q === typed ? askedAnswer : null;
  const live = activeAnswer && reads.get(activeAnswer.device)?.answer;
  const answer =
    live && live.id === activeAnswer?.answer.id && live.status !== 'none' ? live : activeAnswer?.answer;
  const answerBox = activeAnswer ? byDevice.get(activeAnswer.device) : undefined;

  const handleAnswerAction = (action: AnswerAction) => {
    if (!answer || !answerBox) return;
    if (action.kind === 'post') {
      void answerBox.services.client.search.postAnswer({
        params: { burrow: answerBox.burrow, answerId: answer.id },
        body: { conversationId: action.conversationId },
      });
    } else {
      all.unified.open(answerBox.device, appPath(action.link));
    }
  };

  const setQuery = (next: string) => {
    setText(next);
    if (!local) void updateSearch((prev) => ({ ...prev, q: next || undefined }));
    inputRef.current?.focus();
  };

  return (
    <div className={cx(styles.scroll, own.search)} data-screen="all-search" data-all-whombats="">
      {ready.map((b) => (
        <BoxProviders key={b.device} services={b.services} look={b.look} pipe={false}>
          <BoxSearchReader box={b} q={q.trim()} onState={onBoxState} />
        </BoxProviders>
      ))}
      <div className={styles.page}>
        <div>
          <h1 id={`${ids}-title`} className={styles.title} tabIndex={-1}>
            {source === null && !homes.length ? w.allSearchTitle : SEARCH_WORDS.title}
          </h1>
          <p className={styles.intro}>{scope.intro}</p>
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
              if (!local && text !== q) void updateSearch((prev) => ({ ...prev, q: text || undefined }));
            }}
          >
            <label className={styles.fieldLabel}>
              <Icon icon={SearchIcon} size={20} className={styles.fieldIcon} />
              <span className={styles.srOnly}>{field}</span>
              <input
                ref={inputRef}
                data-search-input
                disabled={!scope.selected}
                className={styles.input}
                autoComplete="off"
                enterKeyHint="search"
                value={text}
                aria-controls={`${ids}-results`}
                onChange={(e) => setText(e.target.value)}
                placeholder={field}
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
          <fieldset className={own.filters}>
            <legend className={styles.srOnly}>{w.searchIn}</legend>
            {scope.filters.map((filter) => (
              <Chip
                key={filter.key ?? 'all'}
                active={filter.key === source}
                className={own.source}
                aria-label={filter.label}
                title={filter.label}
                onClick={() => choose(filter)}
              >
                {filter.kind !== 'all' ? (
                  <WhombatMark
                    device={filter.device}
                    name={filter.name}
                    accent={filter.accent ?? null}
                    home={filter.kind === 'home'}
                    small
                  />
                ) : null}
                <span className={own.name}>{filter.name}</span>
              </Chip>
            ))}
          </fieldset>
        </search>
        <p className={styles.meta} role="status" aria-live="polite">
          {!scope.selected || found.state === 'empty'
            ? ''
            : anyLoading
              ? SEARCH_WORDS.searching
              : total === 0
                ? SEARCH_WORDS.noResults
                : SEARCH_WORDS.results(total)}
        </p>

        <div id={`${ids}-results`} className={styles.groups}>
          {activeAnswer && answerBox && answer ? (
            <AnswerCard
              answer={answer}
              agentName={`${activeAnswer.agentName} · ${answerBox.name}`}
              look={lookOf(answerBox)}
              onAction={handleAnswerAction}
              citationHref={(n) => {
                const id = answer.citations.find((c) => c.n === n)?.resultId;
                const hit = reads.get(answerBox.device)?.results.find((r) => r.id === id);
                return hit ? appPath(hit.link) : null;
              }}
              onNavigate={(href) => all.unified.open(answerBox.device, href)}
            />
          ) : null}

          {!scope.selected ? null : found.state === 'empty' ? (
            <section className={styles.state} aria-labelledby={`${ids}-empty`}>
              <Icon icon={SearchIcon} size={30} className={styles.stateIcon} />
              <h2 id={`${ids}-empty`} className={styles.stateTitle}>
                {SEARCH_WORDS.emptyTitle}
              </h2>
              <p className={styles.stateBody}>{scope.intro}</p>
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
              {found.homes.length ? (
                <section className={styles.group} aria-labelledby={`${ids}-homes`} data-search-group="homes">
                  <h2 id={`${ids}-homes`} className={styles.groupTitle}>
                    {w.searchHomes}
                  </h2>
                  <div className={styles.list}>
                    {found.homes.map((result) => (
                      <HomeSearchRow key={result.key} result={result} />
                    ))}
                  </div>
                </section>
              ) : null}
              {mergedChats.length > 0 ? (
                <section className={styles.group} aria-labelledby={`${ids}-chats`} data-search-group="chats">
                  <h2 id={`${ids}-chats`} className={styles.groupTitle}>
                    {SEARCH_WORDS.groups.chats}
                  </h2>
                  <div className={styles.list}>
                    {mergedChats.map(({ box, result, author, key }) => (
                      <div key={key} className={styles.chatRow} {...{ [BOX_ATTR]: box.device }}>
                        {/* The row's author may be that Whombat's agent: its own look. */}
                        <AgentLookProvider value={lookOf(box)}>
                          <SearchResultRow
                            result={result}
                            author={author}
                            whombat={<WhombatTag device={box.device} name={box.name} accent={box.accent} />}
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
                    {mergedThings.map(({ box, entry, key }) => (
                      <a
                        key={key}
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
                          device={box.device}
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

          {typed && askBox && q.trim() === typed ? (
            <div className={unifiedStyles.allAskBar} data-all-search-ask="">
              {ready.length > 1 ? (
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
              ) : null}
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
