/**
 * All Whombats' Chat (unified-app.md): the Chat list of every Whombat as one, newest first, drawn by the same rows as one
 * Whombat's Chat; each row says its Whombat after its title and acts there. The open thread is the same thread pane,
 * beside the list, its head naming the Whombat; a new chat asks who answers first.
 */

import { useRouterState } from '@tanstack/react-router';
import {
  type InboxFilter,
  inboxCounts,
  inboxFiltered,
  inboxRows,
  type InboxRow as Row,
} from '@whombat/client';
import {
  useChatRooms,
  useChatThreads,
  useHandoffs,
  useTheAgent,
  useThreadUnread,
} from '@whombat/client/react';
import { mergeNewestFirst, unifiedWords } from '@whombat/client/unified';
import { type ChatThread, shortNameOf } from '@whombat/core';
import { ArrowLeft, Check, ChevronDown, SquarePen } from 'lucide-react';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { BoxProviders } from '../../app/providers';
import { useSearchUpdate } from '../../app/routing/navigation';
import sidebarStyles from '../../app/shell/AssistantSidebar.module.css';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { useWebI18n } from '../../i18n/provider';
import { CHAT_WORDS, INBOX_WORDS } from '../../i18n/shared';
import styles from '../chats/ChatRoomScreen.module.css';
import { InboxRow } from '../chats/InboxRow';
import { useInboxSplit } from '../chats/inboxNav';
import { NewChatGreeting } from '../chats/NewChatGreeting';
import { useTopRuntime } from '../chats/runtime/useChatRuntimeTool';
import { useInboxComposer } from '../chats/useInboxComposer';
import { useSettle } from '../chats/useSettle';
import { useThreadMarks } from '../chats/useThreadMarks';
import { rowMenuState, useInboxRowMenu } from '../chats/useThreadMenu';
import { useBurrowContext } from '../messaging/useRoom';
import { useThreadsWithUnsettled } from '../messaging/useSendRecovery';
import { useThreadWork } from '../messaging/useThreadWork';
import { type AllBox, allChatHref, BOX_ATTR, type ReadyBox, useAllWhombats } from './allContext';
import unifiedStyles from './unified.module.css';
import type { BoxReadListener } from './useBoxReads';
import { markAgentOf, WhombatMark, WhombatTag } from './WhombatMark';

/** What one Whombat's Chat gives the list of All Whombats. */
export interface BoxChat {
  /** Its Chat room; null where it has none (a member's Whombat). */
  conversationId: string | null;
  rows: readonly Row[];
  /** When each thread last moved, for the order across Whombats. */
  at: ReadonlyMap<string, string>;
  loading: boolean;
  failed: boolean;
  /** Its list read fine: Settle may show. */
  known: boolean;
  assistant: string;
  retry(): void;
}

interface ThreadAddress {
  rootId: string;
  device: string;
}

/** Settling advances in the merged, filtered list. A thread id alone isn't an address in All. */
export function nextChat(
  shown: readonly { device: string; row: Pick<Row, 'rootId'> }[],
  open: ThreadAddress,
) {
  const at = shown.findIndex(({ device, row }) => device === open.device && row.rootId === open.rootId);
  if (at < 0) return null;
  const next = shown[at + 1] ?? shown[at - 1];
  return next ? { device: next.device, rootId: next.row.rootId } : null;
}

export const AllChatContext = createContext<ReturnType<typeof useMergedChat> | null>(null);

function useAllChat() {
  const chat = useContext(AllChatContext);
  if (!chat) throw new Error('All Chat needs the merged thread list');
  return chat;
}

/**
 * Reads one Whombat's Chat list (inside its `BoxProviders`) the way its own Chat does, and hands it up. Draws nothing.
 */
export function BoxChatRows({
  box,
  openId,
  now,
  onPart,
}: {
  box: ReadyBox;
  /** The thread open on screen, read as it shows. */
  openId: string | null;
  now: number;
  onPart: BoxReadListener<BoxChat>;
}) {
  const burrow = box.burrow;
  const rooms = useChatRooms(burrow);
  const ref = rooms.error ? null : rooms.chat;
  const conversationId = ref?.id ?? null;
  const { tag: uiLocale } = useWebI18n();
  const { words, agent } = useTheAgent(burrow, uiLocale);
  const threads = useChatThreads(burrow, 'chat', {
    conversationId: conversationId ?? undefined,
    enabled: !!ref,
    state: 'open',
  });
  const unread = useThreadUnread(burrow, 'chat', !!ref);
  const { me, lookup, timeZone } = useBurrowContext(burrow);
  const handoffs = useHandoffs(burrow, conversationId ?? undefined);
  const liveWork = useThreadWork(burrow, conversationId ?? undefined);
  const agentId = agent?.id ?? null;
  // A question whose delivery isn't settled keeps its row.
  const listed = useThreadsWithUnsettled(burrow, 'chat', conversationId, threads.threads);
  const rows = useMemo(
    () =>
      inboxRows(listed, unread, {
        me: me?.id,
        agentId,
        agentName: words.name,
        nameOf: (id) => {
          const who = lookup(id);
          return who ? shortNameOf(who) : null;
        },
        now,
        timeZone,
        openRootId: openId,
        locale: uiLocale,
        handoffs,
        live: (rootId) => {
          const work = liveWork(rootId);
          return !!work && work.by !== 't3code';
        },
      }),
    [
      listed,
      unread,
      me?.id,
      agentId,
      words.name,
      lookup,
      now,
      timeZone,
      openId,
      uiLocale,
      handoffs,
      liveWork,
    ],
  );
  const at = useMemo(() => new Map(listed.map((t: ChatThread) => [t.rootId, t.lastAt])), [listed]);
  const loading = rooms.known ? !!ref && threads.isLoading : !rooms.error;
  const failed = !!rooms.error || (!!threads.error && !threads.threads.length);
  const known = !threads.isLoading && !threads.error;
  // The infinite query's refetch is stable. Its convenience wrapper changes every render and
  // would feed an unchanged list back up to the shell forever.
  const retry = threads.read.refetch;
  useLayoutEffect(() => {
    return onPart(box, {
      conversationId,
      rows,
      at,
      loading,
      failed,
      known,
      assistant: words.name,
      retry: () => void retry(),
    });
  }, [box, conversationId, rows, at, loading, failed, known, words.name, retry, onPart]);
  return null;
}

/** The list and the thread pane share this order, including each row's Whombat. */
export function useMergedChat(
  ready: readonly ReadyBox[],
  parts: ReadonlyMap<string, BoxChat>,
  open: ThreadAddress | null,
  preferred: { box: AllBox; unavailable: boolean } | undefined,
) {
  const split = useInboxSplit();
  const updateSearch = useSearchUpdate();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const shown = useMemo(() => {
    const lists = ready.flatMap((b) => {
      const part = parts.get(b.device);
      return part ? [{ device: b.device, items: inboxFiltered(part.rows, filter), part }] : [];
    });
    return mergeNewestFirst(
      lists.map((l) => ({ device: l.device, items: l.items.map((row) => ({ row, at: l.part.at })) })),
      (i) => i.at.get(i.row.rootId) ?? null,
    ).map(({ device, item }) => ({ device, row: item.row }));
  }, [ready, parts, filter]);
  const openThread = useCallback(
    (address: ThreadAddress | null) =>
      void updateSearch((s) => ({
        ...s,
        thread: address?.rootId,
        source: address?.device,
        box: undefined,
        new: undefined,
        focus: undefined,
      })),
    [updateSearch],
  );
  const settled = (address: ThreadAddress) => {
    if (address.device === open?.device && address.rootId === open.rootId)
      openThread(split ? nextChat(shown, address) : null);
  };
  return { ready, parts, preferred, open, shown, filter, setFilter, openThread, settled, split };
}

/** All Whombats' Chat: the list, and the new chat beside it (or in its place) while no thread is open. */
export function AllChatScreen() {
  const { ready, parts, open, shown, filter, setFilter, openThread, settled, split } = useAllChat();
  const { t, tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const updateSearch = useSearchUpdate();
  const byDevice = useMemo(() => new Map(ready.map((b) => [b.device, b])), [ready]);
  const counts = useMemo(() => {
    const sum = { unread: 0, waiting: 0, working: 0, done: 0 };
    for (const part of parts.values()) {
      const c = inboxCounts(part.rows);
      sum.unread += c.unread;
      sum.waiting += c.waiting;
      sum.working += c.working;
      sum.done += c.done;
    }
    return sum;
  }, [parts]);
  const fresh = useRouterState({ select: (s) => !!(s.location.search as Record<string, unknown>).new });
  const [asked, setAsked] = useState(0);
  const startNew = useCallback(() => {
    setAsked((n) => n + 1);
    void updateSearch((s) => ({
      ...s,
      new: 1,
      thread: undefined,
      box: undefined,
      source: undefined,
      focus: undefined,
    }));
  }, [updateSearch]);

  const loading =
    ready.length > 0 && ready.some((b) => parts.get(b.device)?.loading ?? true) && !shown.length;
  const failed = ready.filter((b) => parts.get(b.device)?.failed);
  const title = CHAT_WORDS.chat;
  const empty =
    filter === 'unread'
      ? { title: INBOX_WORDS.nothingNew, hint: INBOX_WORDS.nothingNewHint }
      : filter === 'waiting'
        ? { title: INBOX_WORDS.nothingWaits, hint: null }
        : filter === 'working'
          ? { title: INBOX_WORDS.nothingWorking, hint: null }
          : filter === 'done'
            ? { title: INBOX_WORDS.nothingDone, hint: INBOX_WORDS.nothingDoneHint }
            : { title: INBOX_WORDS.allSettled, hint: INBOX_WORDS.allSettledHint };
  const filters: {
    key: InboxFilter;
    label: string;
    n: number;
    tone?: 'new' | 'waiting' | 'working' | 'done';
  }[] = [
    { key: 'all', label: INBOX_WORDS.all, n: 0 },
    { key: 'waiting', label: INBOX_WORDS.waiting, n: counts.waiting, tone: 'waiting' },
    { key: 'working', label: INBOX_WORDS.working, n: counts.working, tone: 'working' },
    { key: 'done', label: INBOX_WORDS.done, n: counts.done, tone: 'done' },
    { key: 'unread', label: INBOX_WORDS.unread, n: counts.unread, tone: 'new' },
  ];
  const freshShown = split ? !open : fresh;
  const newTitle = CHAT_WORDS.newChat;
  const now = Date.now();

  return (
    <section
      className={styles.room}
      data-screen="chat"
      data-all-whombats=""
      data-split={split || undefined}
      aria-label={title}
    >
      <div className={styles.list} hidden={freshShown && !split}>
        <header className={styles.head}>
          <div className={styles.headRow}>
            <h1>{title}</h1>
            <span className={styles.spacer} />
          </div>
          <div className={styles.filterRow}>
            {/* biome-ignore lint/a11y/useSemanticElements: a group of toggle buttons, as a segmented control */}
            <div className={styles.filters} role="group" aria-label={INBOX_WORDS.show}>
              {filters.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className={styles.filter}
                  aria-pressed={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  data-filter={f.key}
                >
                  {f.label}
                  {f.n > 0 ? (
                    <span className={styles.filterCount} data-tone={f.tone}>
                      {f.n}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        </header>
        <div className={styles.items} data-inbox-scroll="">
          {failed.length ? (
            <p className={unifiedStyles.allNote} role="status">
              {w.unreachable(failed.map((b) => b.name))}
            </p>
          ) : null}
          {loading ? (
            <SkeletonRows count={6} lines={2} className={styles.skeleton} />
          ) : shown.length ? (
            <ul className={styles.rows} aria-label={t('chats.threads')}>
              {shown.map(({ device, row }) => {
                const box = byDevice.get(device);
                const part = parts.get(device);
                if (!box || !part) return null;
                return (
                  <BoxProviders
                    key={`${device}:${row.rootId}`}
                    services={box.services}
                    look={box.look}
                    pipe={false}
                  >
                    <AllChatRow
                      box={box}
                      row={row}
                      conversationId={part.conversationId}
                      selected={open?.rootId === row.rootId && open.device === device}
                      canSettle={part.known && row.settleable}
                      nowMs={now}
                      onOpen={() => openThread({ rootId: row.rootId, device })}
                      onSettled={() => settled({ rootId: row.rootId, device })}
                      onUnreadOpen={() => openThread(null)}
                    />
                  </BoxProviders>
                );
              })}
            </ul>
          ) : failed.length && failed.length === ready.length ? (
            <ErrorNote
              message={t('chats.threadsFailed')}
              onRetry={() => {
                for (const b of failed) parts.get(b.device)?.retry();
              }}
            />
          ) : (
            <div className={styles.empty} data-inbox-empty={filter}>
              <span className={styles.emptyMark} aria-hidden="true">
                <Icon icon={Check} size={18} />
              </span>
              <strong>{empty.title}</strong>
              {empty.hint ? <span>{empty.hint}</span> : null}
            </div>
          )}
        </div>
        <button
          type="button"
          className={styles.newButton}
          aria-label={newTitle}
          aria-pressed={split ? freshShown : undefined}
          title={newTitle}
          onClick={startNew}
          data-new-chat-button=""
        >
          <Icon icon={SquarePen} size={24} />
        </button>
      </div>
      {freshShown ? (
        <div className={styles.fresh} data-new-chat="">
          <div className={styles.freshHead}>
            {split ? null : (
              <a
                href="/all"
                className={styles.backLink}
                aria-label={t('actionText.backTo', { where: title })}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                  event.preventDefault();
                  void updateSearch((s) => ({ ...s, new: undefined }));
                }}
                data-new-chat-back=""
              >
                <Icon icon={ArrowLeft} size={16} />
                <span>{title}</span>
              </a>
            )}
            <h2>{newTitle}</h2>
          </div>
          <AllNewChat
            focusKey={fresh ? asked : undefined}
            onStarted={(rootId, device) => openThread({ rootId, device })}
          />
        </div>
      ) : null}
    </section>
  );
}

/** One row of the list, on its Whombat: its Settle and Mark as unread act there. */
function AllChatRow({
  box,
  row,
  conversationId,
  selected,
  canSettle,
  nowMs,
  onOpen,
  onSettled,
  onUnreadOpen,
}: {
  box: ReadyBox;
  row: Row;
  conversationId: string | null;
  selected: boolean;
  canSettle: boolean;
  nowMs: number;
  onOpen: () => void;
  onSettled: () => void;
  /** Marked unread while open: it closes, so the mark stays. */
  onUnreadOpen: () => void;
}) {
  const { settle } = useSettle(box.burrow);
  const marks = useThreadMarks(box.burrow);
  const onSettle = () => {
    settle('chat', row.rootId);
    onSettled();
  };
  const onMarkUnread = () => {
    if (!conversationId) return;
    marks.markUnread({ conversationId, rootId: row.rootId });
    if (selected) onUnreadOpen();
  };
  const onMarkRead = () => {
    if (conversationId) void marks.markRead({ conversationId, rootId: row.rootId });
  };
  // Its menu acts on its own Whombat, as its toolbar does.
  const threadMenu = useInboxRowMenu(box.burrow, (r) => ({
    settle: canSettle ? onSettle : undefined,
    markRead: r.markable && r.unread > 0 ? onMarkRead : undefined,
    markUnread: r.markable && r.unread === 0 ? onMarkUnread : undefined,
  }));
  return (
    <>
      <InboxRow
        burrow={box.burrow}
        row={{ ...row, href: allChatHref(box.device, undefined, row.rootId) }}
        selected={selected}
        canSettle={canSettle}
        onOpen={onOpen}
        onSettle={onSettle}
        onMarkUnread={onMarkUnread}
        onMarkRead={onMarkRead}
        nowMs={nowMs}
        box={box.device}
        boxName={box.name}
        whombat={<WhombatTag device={box.device} name={box.name} accent={box.accent} />}
        menu={threadMenu.rows}
        {...rowMenuState(threadMenu, row.rootId)}
      />
      {threadMenu.element}
    </>
  );
}

/**
 * The new chat of All Whombats: who answers (the assistant and its Whombat, the one chosen last first), the figure and
 * the box of that Whombat's own new chat. What is asked starts its thread there, which then opens beside the list.
 */
function AllNewChat({
  focusKey,
  onStarted,
}: {
  focusKey: number | undefined;
  onStarted: (rootId: string, device: string) => void;
}) {
  const { setNewChatBox } = useAllWhombats();
  const { parts, ready, preferred } = useAllChat();
  const { tag } = useWebI18n();
  const w = unifiedWords(tag).switcher;
  // Only a Whombat with a Chat room can start one (a member's Whombat has its channels instead).
  const choices = ready.filter((b) => !!parts.get(b.device)?.conversationId);
  const box = preferred ? choices.find((b) => b.device === preferred.box.device) : choices[0];
  // Keep the first available owner steady as other Whombats finish loading.
  useLayoutEffect(() => {
    if (box && !preferred) setNewChatBox(box.device, false);
  }, [box, preferred, setNewChatBox]);
  if (!box) {
    const waiting = preferred?.box ?? ready[0];
    const part = waiting && parts.get(waiting.device);
    const unavailable = waiting && (preferred?.unavailable || (part && !part.loading));
    return (
      <div className={styles.freshBody}>
        <p role="status">{unavailable ? w.unreachable([waiting.name]) : w.connecting}</p>
        {choices.length > 0 && (
          <WhoAnswers
            choices={choices}
            chosen={null}
            assistantOf={(b) => parts.get(b.device)?.assistant ?? b.assistant}
            onChoose={setNewChatBox}
          />
        )}
      </div>
    );
  }
  return (
    <BoxProviders key={box.device} services={box.services} look={box.look} pipe={false}>
      <NewChatHere
        box={box}
        conversationId={parts.get(box.device)?.conversationId ?? null}
        focusKey={focusKey}
        onStarted={(rootId) => onStarted(rootId, box.device)}
        picker={
          choices.length > 1 ? (
            <WhoAnswers
              choices={choices}
              chosen={box.device}
              assistantOf={(b) => parts.get(b.device)?.assistant ?? b.assistant}
              onChoose={setNewChatBox}
            />
          ) : null
        }
      />
    </BoxProviders>
  );
}

function NewChatHere({
  box,
  conversationId,
  focusKey,
  onStarted,
  picker,
}: {
  box: ReadyBox;
  conversationId: string | null;
  focusKey: number | undefined;
  onStarted: (rootId: string) => void;
  picker: ReactNode;
}) {
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const { words, agent } = useTheAgent(box.burrow, uiLocale);
  const top = useTopRuntime(box.burrow, true);
  const reset = top.reset;
  const composer = useInboxComposer({
    burrow: box.burrow,
    conversationId,
    prompts: true,
    placeholder: words.chatPlaceholder,
    onStarted: (rootId) => {
      reset();
      onStarted(rootId);
    },
    runtimeTool: top.tool,
    ...(top.runtime ? { runtime: top.runtime } : {}),
    focusKey,
  });
  const line = picker ? w.newChatHint : words.chatEmpty;
  return (
    <>
      <div className={styles.freshBody}>
        {agent ? <NewChatGreeting says={words.chatEmptySays} line={line} /> : <p>{line}</p>}
      </div>
      <div className={styles.ask} {...{ [BOX_ATTR]: box.device }}>
        {picker ?? (
          <WhombatTag
            name={box.name}
            device={box.device}
            accent={box.accent}
            className={unifiedStyles.singleWho}
          />
        )}
        {composer.element}
      </div>
    </>
  );
}

/** “Dusty on Home ▾” over the new chat's box: who answers, chosen from every Whombat's assistant. */
function WhoAnswers({
  choices,
  chosen,
  assistantOf,
  onChoose,
}: {
  choices: readonly ReadyBox[];
  chosen: string | null;
  assistantOf: (box: ReadyBox) => string;
  onChoose: (device: string) => void;
}) {
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const current = choices.find((b) => b.device === chosen);
  const label = current ? w.agentOn(assistantOf(current), current.name) : w.whoAnswers;
  // Each Whombat's agent with its own look, so “Penny on Finance” shows Penny.
  const agentOf = (b: ReadyBox) => markAgentOf({ assistantName: assistantOf(b), assistantLook: b.look });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={unifiedStyles.who}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={unifiedStyles.whoButton}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={current ? `${w.whoAnswers}: ${label}` : label}
        title={label}
        onClick={() => setOpen((v) => !v)}
        data-who-answers=""
      >
        {current && (
          <WhombatMark
            device={current.device}
            name={current.name}
            accent={current.accent}
            agent={agentOf(current)}
            small
          />
        )}
        <span className={unifiedStyles.whoName}>{label}</span>
        <Icon icon={ChevronDown} size={14} className={sidebarStyles.brandChevron} />
      </button>
      {open ? (
        <div id={menuId} className={unifiedStyles.whoMenu}>
          <h2 className={sidebarStyles.whombatsKicker}>{w.whoAnswers}</h2>
          <ul className={sidebarStyles.whombatsList}>
            {choices.map((b) => {
              const here = b.device === current?.device;
              return (
                <li key={b.device}>
                  <button
                    type="button"
                    className={cx(sidebarStyles.whombat, here && sidebarStyles.whombatHere)}
                    aria-current={here ? 'true' : undefined}
                    data-who={b.device}
                    onClick={() => {
                      setOpen(false);
                      onChoose(b.device);
                    }}
                  >
                    <WhombatMark
                      device={b.device}
                      name={b.name}
                      accent={b.accent}
                      online={b.status === 'open'}
                      agent={agentOf(b)}
                    />
                    <span className={sidebarStyles.whombatText}>
                      <b>{assistantOf(b)}</b>
                      <small>{b.name}</small>
                    </span>
                    {here ? <Icon icon={Check} size={15} className={sidebarStyles.whombatTick} /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
