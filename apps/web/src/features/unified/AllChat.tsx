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
  useEffect,
  useId,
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
import { setInboxOrder, useInboxSplit } from '../chats/inboxNav';
import { NewChatGreeting } from '../chats/NewChatGreeting';
import { useTopRuntime } from '../chats/runtime/useChatRuntimeTool';
import { useInboxComposer } from '../chats/useInboxComposer';
import { useSettle } from '../chats/useSettle';
import { useThreadMarks } from '../chats/useThreadMarks';
import { rowMenuState, useInboxRowMenu } from '../chats/useThreadMenu';
import { useBurrowContext } from '../messaging/useRoom';
import { useThreadsWithUnsettled } from '../messaging/useSendRecovery';
import { useThreadWork } from '../messaging/useThreadWork';
import { BOX_ATTR, type ReadyBox, useAllWhombats } from './allContext';
import unifiedStyles from './unified.module.css';
import { markAgentOf, WhombatMark, WhombatTag } from './WhombatMark';

/** What one Whombat's Chat gives the list of All Whombats. */
export interface BoxChat {
  device: string;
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
  /** “Hi John!”, over the new chat's figure. */
  says: string;
  retry(): void;
}

interface AllChatValue {
  parts: ReadonlyMap<string, BoxChat>;
  /** The open thread and its Whombat. */
  open: { rootId: string; device: string } | null;
}

export const AllChatContext = createContext<AllChatValue>({ parts: new Map(), open: null });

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
  onPart: (part: BoxChat) => void;
}) {
  const burrow = box.burrow;
  const rooms = useChatRooms(burrow);
  const ref = rooms.chat;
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
  const retry = threads.refetch;
  useEffect(
    () =>
      onPart({
        device: box.device,
        conversationId,
        rows,
        at,
        loading,
        failed,
        known,
        assistant: words.name,
        says: words.chatEmptySays,
        retry: () => void retry(),
      }),
    [box.device, conversationId, rows, at, loading, failed, known, words, retry, onPart],
  );
  return null;
}

/** All Whombats' Chat: the list, and the new chat beside it (or in its place) while no thread is open. */
export function AllChatScreen() {
  const all = useAllWhombats();
  const { parts, open } = useContext(AllChatContext);
  const { t, tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const split = useInboxSplit();
  const updateSearch = useSearchUpdate();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const ready = useMemo(
    () => all.boxes.filter((b): b is ReadyBox => b.services !== null && b.burrow !== null),
    [all.boxes],
  );
  const byDevice = useMemo(() => new Map(ready.map((b) => [b.device, b])), [ready]);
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
  // The open thread's own Settle opens the one under it in this list.
  useEffect(
    () =>
      setInboxOrder(
        'chat',
        shown.map((r) => r.row.rootId),
      ),
    [shown],
  );
  const fresh = useRouterState({ select: (s) => !!(s.location.search as Record<string, unknown>).new });
  const openThread = useCallback(
    (rootId: string | null, device?: string) =>
      void updateSearch((s) => ({
        ...s,
        thread: rootId ?? undefined,
        box: rootId ? device : undefined,
        new: undefined,
        focus: undefined,
      })),
    [updateSearch],
  );
  const [asked, setAsked] = useState(0);
  const startNew = useCallback(() => {
    setAsked((n) => n + 1);
    void updateSearch((s) => ({ ...s, new: 1, thread: undefined, box: undefined, focus: undefined }));
  }, [updateSearch]);
  const settled = useCallback(
    (row: Row) => {
      if (row.rootId !== open?.rootId) return;
      const at = shown.findIndex((r) => r.row.rootId === row.rootId);
      const next = shown[at + 1] ?? shown[at - 1] ?? null;
      openThread(split && next ? next.row.rootId : null, next?.device);
    },
    [open?.rootId, shown, split, openThread],
  );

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
                      onOpen={() => openThread(row.rootId, device)}
                      onSettled={settled}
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
                aria-label={`Back to ${title}`}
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
            onStarted={(rootId, device) => openThread(rootId, device)}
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
  onSettled: (row: Row) => void;
  /** Marked unread while open: it closes, so the mark stays. */
  onUnreadOpen: () => void;
}) {
  const { settle } = useSettle(box.burrow);
  const marks = useThreadMarks(box.burrow);
  const onSettle = () => {
    settle('chat', row.rootId);
    onSettled(row);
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
        row={row}
        selected={selected}
        canSettle={canSettle}
        onOpen={onOpen}
        onSettle={onSettle}
        onMarkUnread={onMarkUnread}
        onMarkRead={onMarkRead}
        nowMs={nowMs}
        box={box.device}
        whombat={<WhombatTag name={box.name} accent={box.accent} />}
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
  const all = useAllWhombats();
  const { parts } = useContext(AllChatContext);
  // Only a Whombat with a Chat room can start one (a member's Whombat has its channels instead).
  const choices = all.boxes.filter(
    (b): b is ReadyBox => b.services !== null && b.burrow !== null && !!parts.get(b.device)?.conversationId,
  );
  const box = choices.find((b) => b.device === all.newChatBox) ?? choices[0] ?? null;
  if (!box) return <div className={styles.freshBody} />;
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
              onChoose={all.setNewChatBox}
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
        {picker}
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
  chosen: string;
  assistantOf: (box: ReadyBox) => string;
  onChoose: (device: string) => void;
}) {
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const current = choices.find((b) => b.device === chosen) ?? choices[0];
  if (!current) return null;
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
        aria-label={`${w.whoAnswers}: ${w.agentOn(assistantOf(current), current.name)}`}
        onClick={() => setOpen((v) => !v)}
        data-who-answers=""
      >
        <WhombatMark name={current.name} accent={current.accent} agent={agentOf(current)} small />
        {w.agentOn(assistantOf(current), current.name)}
        <Icon icon={ChevronDown} size={14} className={sidebarStyles.brandChevron} />
      </button>
      {open ? (
        <div id={menuId} className={unifiedStyles.whoMenu}>
          <h2 className={sidebarStyles.whombatsKicker}>{w.whoAnswers}</h2>
          <ul className={sidebarStyles.whombatsList}>
            {choices.map((b) => {
              const here = b.device === current.device;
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
