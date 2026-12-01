/**
 * A channel's settled threads in the right pane (docs/app/decisions/members-channels.md), as Chat's Settled: the latest
 * first, ten at a time, each with who started it, its first line and when it settled, and ↶ Open again.
 */
import { channelLabel, SETTLED_PAGE, type ThreadRow, threadRows } from '@whombat/client';
import { useChannels, useChannelThreads, useSettleChannelThread } from '@whombat/client/react';
import type { ChatThread } from '@whombat/core';
import { Undo2 } from 'lucide-react';
import type { MouseEvent } from 'react';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { SETTLE_WORDS } from '../../i18n/shared';
import styles from '../chats/SettledPane.module.css';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import { useNow } from '../messaging/useRoom';
import { channelHref } from './ChannelRoomScreen';
import { useChannelPeopleHere } from './useChannelPeopleHere';

export function ChannelSettledPane({
  burrow,
  channel: channelId,
  onOpen,
  onClose,
}: {
  burrow: string;
  channel: string;
  onOpen: (rootId: string) => void;
  onClose: () => void;
}) {
  const { t, tag } = useWebI18n();
  const { timeZone, lookup } = useChannelPeopleHere(burrow);
  const now = useNow(60_000);
  const { data } = useChannels(burrow);
  const channel = data?.channels.find((c) => c.id === channelId);
  const shelf = useChannelThreads(burrow, channelId, { state: 'settled', limit: SETTLED_PAGE });
  const settle = useSettleChannelThread(burrow);
  const name = channel ? channelLabel(channel.name, tag) : '#';
  const authorOf = new Map(shelf.threads.map((th) => [th.rootId, th.authorId]));
  const open = (rootId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpen(rootId);
  };
  const rows = threadRows(
    shelf.threads.map((th) => ({ ...th, room: 'chat' }) as ChatThread),
    now,
    timeZone,
  );

  const row = (r: ThreadRow) => (
    <li key={r.rootId} className={styles.item}>
      <a
        href={channelHref(channelId, r.rootId)}
        className={styles.row}
        onClick={open(r.rootId)}
        data-thread-row={r.rootId}
      >
        <PrincipalAvatar principal={lookup(authorOf.get(r.rootId) ?? '')} size={32} />
        <span>
          <span className={styles.text}>
            <span className={styles.words}>{r.text || 'A thread'}</span>
          </span>
          <span className={styles.meta}>{r.when}</span>
        </span>
      </a>
      <button
        type="button"
        className={styles.act}
        aria-label={SETTLE_WORDS.openAgain}
        title={SETTLE_WORDS.openAgain}
        onClick={() => settle.mutate({ conversationId: channelId, rootId: r.rootId, settled: false })}
        data-thread-open-again=""
      >
        <Icon icon={Undo2} size={15} />
      </button>
    </li>
  );

  return (
    <div className={styles.pane} data-screen="settled">
      <div className={styles.head}>
        <div className={styles.heading}>
          <h2 className={styles.title}>{SETTLE_WORDS.settled}</h2>
          <span className={styles.context}>{name}</span>
        </div>
        <IconButton label={t('chat.closeSettled')} onClick={onClose}>
          <Icon name="close" size={16} />
        </IconButton>
      </div>
      <div className={styles.body}>
        {shelf.error && !shelf.threads.length ? (
          <ErrorNote message={t('chats.settledFailed')} onRetry={shelf.refetch} />
        ) : shelf.isLoading ? (
          <SkeletonRows count={5} avatarSize={28} lines={2} />
        ) : !shelf.threads.length ? (
          <p className={styles.empty}>{SETTLE_WORDS.noneSettled}</p>
        ) : (
          <>
            <ul className={styles.list} aria-label={`${SETTLE_WORDS.settled}, ${name}`}>
              {rows.map(row)}
            </ul>
            {shelf.hasMore && (
              <button
                type="button"
                className={styles.showMore}
                disabled={shelf.loadingMore}
                onClick={shelf.loadMore}
              >
                {shelf.loadingMore ? liveT('common.loading') : SETTLE_WORDS.showMore}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
