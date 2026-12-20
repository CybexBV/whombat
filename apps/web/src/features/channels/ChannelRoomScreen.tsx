import { useRouterState } from '@tanstack/react-router';
import {
  channelAudience,
  channelLabel,
  chatWords,
  type InboxFilter,
  inboxCounts,
  inboxFiltered,
  inboxRows,
  memberInboxRows,
  membersWords,
  nextRootAfter,
  presentPeople,
  type InboxRow as Row,
  sortChannels,
} from '@whombat/client';
import {
  useChannelAccess,
  useChannelNotifyChoice,
  useChannelPeople,
  useChannels,
  useChannelThreads,
  useChannelUnread,
  useMyRole,
  useSettleChannelThread,
  useTheAgent,
} from '@whombat/client/react';
import { channelGroupWords } from '@whombat/client/unified';
import { type Channel, type ChannelPerson, type ChatThread, shortNameOf } from '@whombat/core';
import { Check, ChevronRight, Hash, Lock, Plus, Settings, SquarePen, Users } from 'lucide-react';
import {
  type MouseEvent,
  type MutableRefObject,
  memo,
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNavigateHref, useSearchUpdate } from '../../app/routing/navigation';
import type { RoomSearch } from '../../app/routing/search';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { useWebI18n } from '../../i18n/provider';
import { INBOX_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import chatStyles from '../chats/ChatRoomScreen.module.css';
import { InboxRow } from '../chats/InboxRow';
import { useInboxSplit } from '../chats/inboxNav';
import iconStyles from '../chats/ThreadIcon.module.css';
import { useThreadMarks } from '../chats/useThreadMarks';
import { rowMenuState, useInboxRowMenu } from '../chats/useThreadMenu';
import { RoomStatus } from '../messaging/ConversationRoom';
import roomStyles from '../messaging/ConversationRoom.module.css';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import { useFileDrop } from '../messaging/useFileDrop';
import { useNow } from '../messaging/useRoom';
import { useThreadsWithUnsettled } from '../messaging/useSendRecovery';
import { useStableCallback } from '../messaging/useStableCallback';
import { ALL_CHAT_PATH, allChatHref, type WhombatSource } from '../unified/allContext';
import { WhombatMark, WhombatTag } from '../unified/WhombatMark';
import { ChannelSettingsDialog, NewChannelDialog } from './ChannelDialogs';
import { ChannelNotifyButton } from './ChannelNotifyButton';
import styles from './ChannelRoomScreen.module.css';
import { useChannelComposer } from './useChannelComposer';
import { useChannelPeopleHere } from './useChannelPeopleHere';

/** A channel's address, and a thread of it. */
export function channelHref(id: string, rootId?: string, device?: string): string {
  if (device) return allChatHref(device, id, rootId);
  return rootId ? `/channels/${id}?thread=${encodeURIComponent(rootId)}` : `/channels/${id}`;
}

/** How many faces the head shows before “N in room”. */
const FACES = 6;
const MORE_WITHIN_PX = 240;

/** Who answers in a channel, for the line under its box: by the viewer's access and the channel's setting. */
export function channelHint(
  t: ReturnType<typeof useWebI18n>['t'],
  assistant: string,
  listens: Channel['assistantListens'],
  access: 'talk' | 'ask' | 'work' | null,
): string {
  if (access === 'talk') return t('mc.channels.hintTalk', { assistant });
  return listens === 'all'
    ? t('mc.channels.hintAll', { assistant })
    : t('mc.channels.hintMention', { assistant });
}

/** The owner's name among a channel's people (“Waiting for Mara”, “Mara hasn't made a channel yet”). */
export function ownerOf(people: readonly ChannelPerson[]): ChannelPerson | undefined {
  return people.find((p) => p.kind === 'person' && p.role === 'owner');
}

/**
 * A channel (docs/app/decisions/members-channels.md; Whombat members-channels.md): its open threads as Chat's are, with
 * All and Unread and Settled at their end. The head is the mock's channel head: `# name`, its topic, the faces of the
 * people there and “N in room”, and for the owner Channel settings. As in Chat, on a wide screen the open thread
 * (`?thread=`) sits beside the list, and while none is open the new thread does, with the box that starts one; a
 * narrower screen has that box under the threads. Without a channel (`channelId` null) it says there is none yet, and
 * offers the owner New channel.
 */
export function ChannelRoomScreen({
  burrow,
  channelId,
  source,
}: {
  burrow: string;
  channelId: string | null;
  source?: WhombatSource;
}) {
  const { t, tag } = useWebI18n();
  const role = useMyRole(burrow);
  const owner = role.known && role.role === 'owner';
  // The owner and admins make channels and set them up; a member only reads and writes in them.
  const manage = owner || (role.known && role.admin);
  const list = useChannels(burrow);
  const channels = useMemo(() => sortChannels(list.data?.channels ?? []), [list.data]);
  const channel = channelId ? (channels.find((c) => c.id === channelId) ?? null) : null;
  const { data: peopleData } = useChannelPeople(burrow);
  const people = peopleData?.people ?? [];
  const { words } = useTheAgent(burrow);
  const navigateHref = useNavigateHref();
  const [newOpen, setNewOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const newDialog = manage ? (
    <NewChannelDialog
      burrow={burrow}
      open={newOpen}
      onOpenChange={setNewOpen}
      first={channels.length === 0}
      onCreated={(c) => {
        setNewOpen(false);
        navigateHref(channelHref(c.id, undefined, source?.device));
      }}
    />
  ) : null;

  if (!list.data)
    return list.error ? (
      <RoomStatus screen="channel" title={t('mc.channels.none')} message={t('mc.channels.couldntLoad')} />
    ) : (
      <RoomStatus screen="channel" />
    );

  if (!channel) {
    const ownerName = ownerOf(people)?.shortName ?? '';
    const none = channels.length === 0;
    return (
      <section className={styles.none} data-screen="channel" data-channels-none="">
        <span className={styles.noneMark} aria-hidden="true">
          <Icon icon={Hash} size={22} />
        </span>
        <h1 className={styles.noneTitle}>{none ? t('mc.channels.none') : t('mc.channels.gone')}</h1>
        {none ? (
          <p className={styles.noneLine}>
            {owner ? t('mc.channels.noneOwner') : t('mc.channels.noneMember', { owner: ownerName })}
          </p>
        ) : null}
        {manage ? (
          <Button
            variant="primary"
            size="lg"
            iconStart={<Icon icon={Plus} size={16} />}
            onClick={() => setNewOpen(true)}
            data-new-channel-button=""
          >
            {t('mc.channels.new')}
          </Button>
        ) : null}
        {newDialog}
      </section>
    );
  }

  return (
    <>
      <ChannelRoom
        key={channel.id}
        burrow={burrow}
        channel={channel}
        source={source}
        people={people}
        owner={owner}
        manage={manage}
        access={role.role === 'member' ? role.access : null}
        assistant={words.name}
        locale={tag}
        onSettings={() => setSettingsOpen(true)}
      />
      {manage ? (
        <ChannelSettingsDialog
          burrow={burrow}
          channel={settingsOpen ? channel : null}
          whombat={source && <WhombatTag device={source.device} name={source.name} accent={source.accent} />}
          onClose={() => setSettingsOpen(false)}
          onArchived={() => {
            setSettingsOpen(false);
            navigateHref(source ? ALL_CHAT_PATH : '/channels', { replace: true });
          }}
        />
      ) : null}
      {newDialog}
    </>
  );
}

/** Isolated channel new-thread composer so typing never re-renders the channel's thread list. */
const ChannelAskComposer = memo(function ChannelAskComposer({
  burrow,
  conversationId,
  placeholder,
  destination,
  hint,
  onStarted,
  pickFilesRef,
  pendingDropRef,
}: {
  burrow: string;
  conversationId: string;
  placeholder: string;
  destination: string | undefined;
  hint: string;
  onStarted: (rootId: string) => void;
  pickFilesRef: MutableRefObject<((files: File[]) => void) | null>;
  pendingDropRef: MutableRefObject<File[]>;
}) {
  const composer = useChannelComposer({
    burrow,
    conversationId,
    placeholder,
    destination,
    onStarted,
  });
  useLayoutEffect(() => {
    pickFilesRef.current = composer.pickFiles;
    return () => {
      pickFilesRef.current = null;
    };
  }, [pickFilesRef, composer.pickFiles]);
  useEffect(() => {
    if (!composer.pickFiles || pendingDropRef.current.length === 0) return;
    const queued = pendingDropRef.current.splice(0);
    composer.pickFiles(queued);
  }, [pendingDropRef, composer.pickFiles]);
  return (
    <>
      {composer.element}
      <p className={styles.hint} data-channel-hint="">
        {hint}
      </p>
    </>
  );
});

function ChannelRoom({
  burrow,
  channel,
  source,
  people,
  owner,
  manage,
  access,
  assistant,
  locale,
  onSettings,
}: {
  burrow: string;
  channel: Channel;
  source: WhombatSource | undefined;
  people: readonly ChannelPerson[];
  owner: boolean;
  /** The owner or an admin: the channel's settings and its people. */
  manage: boolean;
  access: 'talk' | 'ask' | 'work' | null;
  assistant: string;
  locale: string | undefined;
  onSettings: () => void;
}) {
  const { t } = useWebI18n();
  const conversationId = channel.id;
  const threads = useChannelThreads(burrow, conversationId, { state: 'open' });
  const chatRows = useMemo(
    () => threads.threads.map((th) => ({ ...th, room: 'chat' }) as ChatThread),
    [threads.threads],
  );
  const listed = useThreadsWithUnsettled(burrow, 'chat', conversationId, chatRows);
  const unread = useChannelUnread(burrow, conversationId);
  const { me, lookup, timeZone, principals } = useChannelPeopleHere(burrow);
  const agentId = principals.find((p) => p.kind === 'agent')?.id ?? null;
  const search = useRouterState({ select: (s) => s.location.search }) as RoomSearch;
  const updateSearch = useSearchUpdate();
  const openId = search.thread ?? null;
  const now = useNow(60_000);
  const split = useInboxSplit();
  const known = !threads.isLoading && !threads.error;
  const name = channelLabel(channel.name, locale);
  // Removed members keep their name on what they wrote, but aren't among the people here any more.
  const present = useMemo(() => presentPeople(people), [people]);
  // Who sees it, on a Whombat that says so: its head's faces and how many.
  const knowsAccess = useChannelAccess();
  // What the viewer hears about it, on a Whombat that lets each person choose.
  const bell = useChannelNotifyChoice() ? <ChannelNotifyButton burrow={burrow} channel={channel} /> : null;
  const audience = useMemo(() => channelAudience(channel, people), [channel, people]);
  const ownerName = ownerOf(people)?.shortName ?? '';

  const rows = useMemo(() => {
    const all = inboxRows(listed, unread, {
      me: me?.id,
      agentId,
      agentName: assistant,
      nameOf: (id) => {
        const who = lookup(id);
        return who ? shortNameOf(who) : null;
      },
      now,
      timeZone,
      openRootId: openId,
      locale,
    }).map((r) => ({ ...r, href: channelHref(conversationId, r.rootId, source?.device) }));
    // What waits in a channel waits for the owner, who alone answers its cards: a member's rows say so. Whether a
    // thread may settle stays as it really is.
    return owner ? all : memberInboxRows(all, ownerName, locale);
  }, [
    listed,
    owner,
    ownerName,
    unread,
    me?.id,
    agentId,
    assistant,
    lookup,
    now,
    timeZone,
    openId,
    locale,
    conversationId,
    source?.device,
  ]);
  const authorOf = useMemo(() => new Map(listed.map((th) => [th.rootId, th.authorId])), [listed]);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const shown = useMemo(() => inboxFiltered(rows, filter), [rows, filter]);
  const counts = useMemo(() => inboxCounts(rows), [rows]);

  const openThread = useCallback(
    (rootId: string | null) =>
      void updateSearch((s) => ({
        ...s,
        thread: rootId ?? undefined,
        focus: undefined,
        settled: undefined,
        new: undefined,
      })),
    [updateSearch],
  );
  const settle = useSettleChannelThread(burrow);
  const marks = useThreadMarks(burrow, { channel: true });
  const rowOpen = useStableCallback((row: Row, _event: MouseEvent<HTMLAnchorElement>) =>
    openThread(row.rootId),
  );
  const rowSettle = useStableCallback((row: Row) => {
    const next = nextRootAfter(shown, row.rootId);
    settle.mutate({ conversationId, rootId: row.rootId, settled: true });
    if (row.rootId === openId) openThread(split ? next : null);
  });
  const rowUnread = useStableCallback((row: Row) => {
    marks.markUnread({ conversationId, rootId: row.rootId });
    if (row.rootId === openId) openThread(null);
  });
  const rowRead = useStableCallback((row: Row) => marks.markRead({ conversationId, rootId: row.rootId }));
  const threadMenu = useInboxRowMenu(
    burrow,
    (row) => ({
      settle: known && row.settleable ? () => rowSettle(row) : undefined,
      markRead: row.markable && row.unread > 0 ? () => rowRead(row) : undefined,
      markUnread: row.markable && row.unread === 0 ? () => rowUnread(row) : undefined,
    }),
    conversationId,
  );

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (
      threads.hasMore &&
      !threads.loadingMore &&
      el.scrollHeight - el.scrollTop - el.clientHeight < MORE_WITHIN_PX
    )
      threads.loadMore();
  };

  const pickFilesRef = useRef<((files: File[]) => void) | null>(null);
  const pendingDropRef = useRef<File[]>([]);
  const onDropFiles = useCallback(
    (files: File[]) => {
      if (pickFilesRef.current) {
        pickFilesRef.current(files);
        return;
      }
      pendingDropRef.current.push(...files);
      openThread(null);
    },
    [openThread],
  );
  const drop = useFileDrop(onDropFiles);
  const onStarted = useCallback((rootId: string) => openThread(rootId), [openThread]);
  const hint = channelHint(t, assistant, channel.assistantListens, access);
  const placeholder = t('mc.channels.message', { name: channel.name });
  const faces = present.slice(0, FACES);
  // The new thread shows beside the list while no thread is open, as Chat's new chat does.
  const freshShown = split && !openId;
  const newTitle = chatWords(locale).newThread;
  const ask = (
    <ChannelAskComposer
      burrow={burrow}
      conversationId={conversationId}
      placeholder={placeholder}
      destination={source && channelGroupWords(locale).channelOn(channel.name, source.name)}
      hint={hint}
      onStarted={onStarted}
      pickFilesRef={pickFilesRef}
      pendingDropRef={pendingDropRef}
    />
  );
  const filters: { key: InboxFilter; label: string; n: number; tone?: 'new' }[] = [
    { key: 'all', label: INBOX_WORDS.all, n: 0 },
    { key: 'unread', label: INBOX_WORDS.unread, n: counts.unread, tone: 'new' },
  ];

  return (
    <section
      className={chatStyles.room}
      data-screen="channel"
      data-box={source?.device}
      data-split={split || undefined}
      aria-label={name}
      {...drop.handlers}
    >
      {drop.dragging && (
        <div className={roomStyles.dropZone} aria-hidden="true">
          <p>{t('common.dropToAttach')}</p>
        </div>
      )}
      <div className={cx(chatStyles.list, styles.list)}>
        <div className={styles.top}>
          {knowsAccess ? (
            <AccessHead
              channel={channel}
              source={source}
              audience={audience}
              lookup={lookup}
              manage={manage}
              locale={locale}
              bell={bell}
              onSettings={onSettings}
            />
          ) : (
            <header className={styles.head} data-channel-head="">
              <ChannelTitle channel={channel} source={source} />
              {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of faces, not a form's fieldset */}
              <div className={styles.faces} role="group" aria-label={t('mc.channels.people')}>
                {faces.map((p) => (
                  <span key={p.id} className={styles.face} title={p.name}>
                    <PrincipalAvatar principal={lookup(p.id)} size={28} labelled />
                  </span>
                ))}
                <span className={styles.count}>{t('mc.channels.inRoom', { n: present.length })}</span>
              </div>
              {bell}
              {manage ? (
                <button
                  type="button"
                  className={styles.headButton}
                  onClick={onSettings}
                  aria-label={t('mc.channels.settings')}
                  title={t('mc.channels.settings')}
                  data-channel-settings-button=""
                >
                  <Icon icon={Settings} size={16} />
                </button>
              ) : null}
            </header>
          )}
          <div className={chatStyles.filterRow}>
            {/* biome-ignore lint/a11y/useSemanticElements: a group of toggle buttons, as a segmented control */}
            <div className={chatStyles.filters} role="group" aria-label={INBOX_WORDS.show}>
              {filters.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className={chatStyles.filter}
                  aria-pressed={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  data-filter={f.key}
                >
                  {f.label}
                  {f.n > 0 ? (
                    <span className={chatStyles.filterCount} data-tone={f.tone}>
                      {f.n}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={chatStyles.settled}
              aria-pressed={!!search.settled}
              onClick={() =>
                void updateSearch((s) => ({
                  ...s,
                  settled: s.settled ? undefined : 1,
                  thread: undefined,
                  focus: undefined,
                }))
              }
              data-settled-button=""
            >
              {SETTLE_WORDS.settled}
              <Icon icon={ChevronRight} size={14} />
            </button>
          </div>
        </div>
        <div className={chatStyles.items} onScroll={onScroll} data-inbox-scroll="">
          {threads.isLoading ? (
            <SkeletonRows count={6} lines={2} className={chatStyles.skeleton} />
          ) : threads.error && !threads.threads.length ? (
            <ErrorNote message={t('chats.threadsFailed')} onRetry={threads.refetch} />
          ) : shown.length ? (
            <ul className={chatStyles.rows} aria-label={t('mc.channels.threads', { name: channel.name })}>
              {shown.map((row) => {
                const author = lookup(authorOf.get(row.rootId) ?? '');
                return (
                  <InboxRow
                    key={row.rootId}
                    burrow={burrow}
                    row={row}
                    {...(source && { box: source.device, boxName: source.name })}
                    selected={row.rootId === openId}
                    canSettle={known && row.settleable}
                    onOpen={rowOpen}
                    onSettle={rowSettle}
                    onMarkUnread={rowUnread}
                    onMarkRead={rowRead}
                    nowMs={now.valueOf()}
                    menu={threadMenu.rows}
                    {...rowMenuState(threadMenu, row.rootId)}
                    icon={
                      <span className={iconStyles.icon} style={{ width: 40, height: 40 }} aria-hidden="true">
                        <PrincipalAvatar principal={author} size={40} />
                        {row.unread > 0 ? <span className={iconStyles.fresh} /> : null}
                      </span>
                    }
                  />
                );
              })}
            </ul>
          ) : (
            <div className={chatStyles.empty} data-inbox-empty={filter}>
              {filter === 'unread' ? (
                <>
                  <span className={chatStyles.emptyMark} aria-hidden="true">
                    <Icon icon={Check} size={18} />
                  </span>
                  <strong>{INBOX_WORDS.nothingNew}</strong>
                  <span>{INBOX_WORDS.nothingNewHint}</span>
                </>
              ) : (
                <span>{threads.settledCount ? INBOX_WORDS.allSettled : t('mc.channels.empty')}</span>
              )}
            </div>
          )}
          {threads.loadingMore ? <p className={chatStyles.more}>{t('common.loading')}</p> : null}
        </div>
        {threadMenu.element}
        {split ? (
          // After the rows it floats over, so a screen reader and Tab reach it after the list.
          <button
            type="button"
            className={chatStyles.newButton}
            aria-label={newTitle}
            aria-pressed={freshShown}
            title={newTitle}
            onClick={() => openThread(null)}
            data-new-thread-button=""
          >
            <Icon icon={SquarePen} size={24} />
          </button>
        ) : (
          <div className={styles.ask}>{ask}</div>
        )}
      </div>
      {freshShown ? (
        <div className={chatStyles.fresh} data-new-thread="">
          <div className={chatStyles.freshHead}>
            <h2>{newTitle}</h2>
          </div>
          <div className={chatStyles.freshBody}>
            <p>{t('mc.channels.freshLine', { name: channel.name })}</p>
          </div>
          <div className={chatStyles.ask}>{ask}</div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * A channel's head on a Whombat that says who sees it: `# name` and its topic, the People button for the owner and
 * admins (it opens the channel's settings), and under it who sees it: Everyone, or a lock with how many, and their
 * faces.
 */
function AccessHead({
  channel,
  source,
  audience,
  lookup,
  manage,
  locale,
  bell,
  onSettings,
}: {
  channel: Channel;
  source: WhombatSource | undefined;
  audience: readonly ChannelPerson[];
  lookup: ReturnType<typeof useChannelPeopleHere>['lookup'];
  manage: boolean;
  locale: string | undefined;
  /** What the viewer hears about it (`ChannelNotifyButton`), when the Whombat lets them choose. */
  bell: ReactNode;
  onSettings: () => void;
}) {
  const { t } = useWebI18n();
  const w = membersWords(locale);
  const everyone = channel.visibility === 'everyone';
  const n = audience.length;
  // The owner and admins picked these people; a member reads how many are in the room.
  const who = everyone
    ? w.visibility.everyone.label
    : manage
      ? w.pickedCount(n, { count: n })
      : t('mc.channels.inRoom', { n });
  return (
    <>
      <header className={styles.head} data-channel-head="">
        <ChannelTitle channel={channel} source={source} />
        {bell || manage ? (
          <div className={styles.headActions}>
            {bell}
            {manage ? (
              <Button
                variant="secondary"
                size="sm"
                iconStart={<Icon icon={Users} size={16} />}
                onClick={onSettings}
                aria-label={t('mc.channels.whoSeesOf', { name: channel.name })}
                data-channel-settings-button=""
              >
                {t('mc.channels.peopleButton')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>
      <div className={styles.who} data-channel-who={channel.visibility}>
        <span className={styles.chip}>
          <Icon icon={everyone ? Users : Lock} size={14} />
          {who}
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of faces, not a form's fieldset */}
        <div className={styles.faces} role="group" aria-label={t('mc.channels.people')}>
          {audience.slice(0, FACES).map((p) => (
            <span key={p.id} className={styles.face} title={p.name}>
              <PrincipalAvatar principal={lookup(p.id)} size={28} labelled />
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

function ChannelTitle({ channel, source }: { channel: Channel; source: WhombatSource | undefined }) {
  return (
    <div className={styles.headMain}>
      <div className={styles.channelTitle}>
        {source && <WhombatMark device={source.device} name={source.name} accent={source.accent} />}
        <div className={styles.headMain}>
          <h1 className={styles.title} title={channel.name}>
            <span className={styles.hash} aria-hidden="true">
              #
            </span>
            <span className={styles.srOnly}># </span>
            {channel.name}
          </h1>
          {source && (
            <span className={styles.source} title={source.name}>
              {source.name}
            </span>
          )}
        </div>
      </div>
      {channel.topic ? <span className={styles.topic}>{channel.topic}</span> : null}
    </div>
  );
}
