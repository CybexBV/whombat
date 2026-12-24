import { SETTLED_PAGE, settledMeta, type ThreadRow, threadIconFields, threadRows } from '@whombat/client';
import { useChatPreferences, useChatRooms, useChatThreads } from '@whombat/client/react';
import type { ChatRoom } from '@whombat/core';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { CHAT_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import { useBurrowContext, useNow } from '../messaging/useRoom';
import styles from './SettledPane.module.css';
import { SettledRow } from './SettledRow';
import { SubjectChip } from './SubjectChip';
import { ThreadIcon } from './ThreadIcon';
import { useSettle } from './useSettle';
import { useThreadMenu } from './useThreadMenu';

/**
 * A room's settled threads (Whombat chat-settle.md CHS-10; app chat-settle.md AP-6153, AP-6250, AP-6252): the head's
 * “Settled”, in the right pane, since the room itself shows only open threads. The latest settled first, ten at a time
 * with “Show more”. Each row is the icon it has in the list (its repository's, the thing it is about, else the
 * assistant's face), its name, its subject chip and how it settled; hovering it offers ↶ Open again, which puts
 * it back in the room, and a right-click its menu (Rename, Refresh title, Open again…). A row opens its thread in the
 * same place.
 */
export function SettledPane({
  burrow,
  room,
  onOpen,
  onClose,
}: {
  burrow: string;
  room: ChatRoom;
  onOpen: (rootId: string) => void;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const { timeZone } = useBurrowContext(burrow);
  const now = useNow(60_000);
  const rooms = useChatRooms(burrow);
  const ref = rooms[room];
  const shelf = useChatThreads(burrow, room, {
    conversationId: ref?.id,
    enabled: rooms.known && !!ref,
    state: 'settled',
    limit: SETTLED_PAGE,
  });
  const { settleQuietDays } = useChatPreferences(burrow);
  const { openAgain } = useSettle(burrow);
  const menu = useThreadMenu(burrow);

  const iconOf = new Map(shelf.threads.map((t) => [t.rootId, threadIconFields(t)]));
  const renamed = new Set(shelf.threads.filter((t) => t.title?.by === 'person').map((t) => t.rootId));
  const row = (r: ThreadRow) => {
    const icon = iconOf.get(r.rootId);
    return (
      <SettledRow
        key={r.rootId}
        target={{
          rootId: r.rootId,
          href: r.href,
          title: r.text || 'A thread',
          renamed: renamed.has(r.rootId),
          openAgain: () => openAgain(room, r.rootId),
        }}
        menu={menu}
        icon={icon ? <ThreadIcon burrow={burrow} row={icon} size={32} /> : null}
        chip={r.subject && <SubjectChip burrow={burrow} subject={r.subject} link={false} />}
        meta={r.settled ? settledMeta(r.settled, now, timeZone, settleQuietDays) : r.when}
        onOpen={onOpen}
      />
    );
  };

  return (
    <div className={styles.pane} data-screen="settled">
      <div className={styles.head}>
        <div className={styles.heading}>
          <h2 className={styles.title}>{SETTLE_WORDS.settled}</h2>
          <span className={styles.context}>{CHAT_WORDS[room]}</span>
        </div>
        <IconButton label={t('chat.closeSettled')} onClick={onClose}>
          <Icon name="close" size={16} />
        </IconButton>
      </div>
      <div className={styles.body}>
        {shelf.error && !shelf.threads.length ? (
          <ErrorNote message={t('chats.settledFailed')} onRetry={shelf.refetch} />
        ) : !rooms.known || shelf.isLoading ? (
          <SkeletonRows count={5} avatarSize={28} lines={2} />
        ) : !shelf.threads.length ? (
          <p className={styles.empty}>{SETTLE_WORDS.noneSettled}</p>
        ) : (
          <>
            <ul className={styles.list} aria-label={`${SETTLE_WORDS.settled} in ${CHAT_WORDS[room]}`}>
              {threadRows(shelf.threads, now, timeZone).map(row)}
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
