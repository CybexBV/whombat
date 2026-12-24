/**
 * A channel's settled threads in the right pane (docs/app/decisions/members-channels.md), as Chat's Settled: the latest
 * first, ten at a time, each with who started it, its name and when it settled, ↶ Open again and its menu on a
 * right-click.
 */
import { channelLabel, SETTLED_PAGE, type ThreadRow, threadRows } from '@whombat/client';
import { useChannels, useChannelThreads, useSettleChannelThread } from '@whombat/client/react';
import type { ChatThread } from '@whombat/core';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { SETTLE_WORDS } from '../../i18n/shared';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import styles from '../chats/SettledPane.module.css';
import { SettledRow } from '../chats/SettledRow';
import { useThreadMenu } from '../chats/useThreadMenu';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import { useNow } from '../messaging/useRoom';
import type { WhombatSource } from '../unified/allContext';
import { WhombatTag } from '../unified/WhombatMark';
import { channelHref } from './ChannelRoomScreen';
import { useChannelPeopleHere } from './useChannelPeopleHere';

export function ChannelSettledPane({
  burrow,
  channel: channelId,
  source,
  onOpen,
  onClose,
}: {
  burrow: string;
  channel: string;
  source?: WhombatSource;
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
  const renamed = new Set(shelf.threads.filter((th) => th.title?.by === 'person').map((th) => th.rootId));
  const menu = useThreadMenu(burrow, channelId);
  const rows = threadRows(
    shelf.threads.map((th) => ({ ...th, room: 'chat' }) as ChatThread),
    now,
    timeZone,
  );

  const row = (r: ThreadRow) => (
    <SettledRow
      key={r.rootId}
      target={{
        rootId: r.rootId,
        href: channelHref(channelId, r.rootId, source?.device),
        title: r.text || 'A thread',
        renamed: renamed.has(r.rootId),
        openAgain: () => settle.mutate({ conversationId: channelId, rootId: r.rootId, settled: false }),
      }}
      menu={menu}
      icon={<PrincipalAvatar principal={lookup(authorOf.get(r.rootId) ?? '')} size={32} />}
      meta={r.when}
      onOpen={onOpen}
    />
  );

  return (
    <div className={styles.pane} data-screen="settled">
      <div className={styles.head}>
        <div className={styles.heading}>
          <h2 className={styles.title}>{SETTLE_WORDS.settled}</h2>
          <span className={styles.context}>{name}</span>
          {source && <WhombatTag device={source.device} name={source.name} accent={source.accent} />}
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
                ref={pressWhenSeen}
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
      {menu.element}
    </div>
  );
}
