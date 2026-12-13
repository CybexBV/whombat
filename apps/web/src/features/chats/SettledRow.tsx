import { THREAD_TITLE_MAX } from '@whombat/core';
import { Undo2 } from 'lucide-react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { InlineRename } from '../../components/InlineRename';
import { SETTLE_WORDS } from '../../i18n/shared';
import styles from './SettledPane.module.css';
import { renameStart, type ThreadMenu, type ThreadMenuTarget } from './useThreadMenu';

/**
 * One settled thread of a room's or a channel's Settled: a link to its thread with who or what
 * it is about, its name and how it settled, and ↶ Open again while it is hovered or focused. A right-click, the
 * keyboard's context-menu key or Shift+F10 opens its menu (`useThreadMenu`: Rename, Refresh title, Open again, Open in
 * new tab, Copy link); Rename and F2 turn its name into a name field in place.
 */
export function SettledRow({
  target,
  menu,
  icon,
  chip,
  meta,
  onOpen,
}: {
  /** The thread, with `openAgain`. */
  target: ThreadMenuTarget & { openAgain: () => void };
  menu: ThreadMenu;
  icon: ReactNode;
  /** After its name (Chat's subject chip). */
  chip?: ReactNode;
  /** Under its name: how and when it settled. */
  meta: ReactNode;
  onOpen: (rootId: string) => void;
}) {
  const { rootId } = target;
  const renaming = menu.renaming === rootId;
  const retitling = menu.retitling.has(rootId);
  // The name field closes (saved, or Esc): the focus goes back to the row when it was in the field.
  const endRename = () => {
    const field = document.activeElement;
    const back = !!field && field.tagName === 'INPUT' && !!field.closest(`[data-settled-item="${rootId}"]`);
    menu.stopRename();
    if (back)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-thread-row="${CSS.escape(rootId)}"]`)?.focus(),
      );
  };
  const body = (
    <>
      {icon}
      <span>
        <span className={styles.text}>
          {renaming ? (
            <InlineRename
              value={renameStart(target.title)}
              maxLength={THREAD_TITLE_MAX}
              label={menu.words.renameLabel}
              hint={menu.hint}
              onSave={(typed) => menu.save(target, typed)}
              onClose={endRename}
              className={styles.wordsField}
            />
          ) : (
            <span
              className={cx(styles.words, retitling && styles.retitling)}
              title={retitling ? menu.words.refreshing : undefined}
            >
              {target.title}
            </span>
          )}
          {chip}
        </span>
        <span className={styles.meta}>{meta}</span>
      </span>
    </>
  );
  return (
    <li className={styles.item} data-settled-item={rootId}>
      {renaming ? (
        // While it is renamed the row isn't a link: a click in the field mustn't open the thread.
        <div className={styles.row}>{body}</div>
      ) : (
        <a
          href={target.href}
          className={cx(styles.row, menu.menuKey === rootId && styles.menuOpen)}
          aria-busy={retitling || undefined}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            onOpen(rootId);
          }}
          onContextMenu={(event) => menu.open(target, event)}
          onKeyDown={(event: KeyboardEvent<HTMLAnchorElement>) => {
            if (event.key !== 'F2' || event.altKey || event.ctrlKey || event.metaKey || !menu.titles) return;
            event.preventDefault();
            menu.startRename(rootId);
          }}
          data-thread-row={rootId}
        >
          {body}
        </a>
      )}
      {renaming ? null : (
        <button
          type="button"
          className={styles.act}
          aria-label={SETTLE_WORDS.openAgain}
          title={SETTLE_WORDS.openAgain}
          onClick={target.openAgain}
          data-thread-open-again=""
        >
          <Icon icon={Undo2} size={15} />
        </button>
      )}
    </li>
  );
}
