import {
  type InboxRow as Row,
  renameInput,
  retitleToast,
  threadTitleWords,
  withBurrow,
} from '@whombat/client';
import { applianceLink } from '@whombat/client/managed';
import { useRenameThread, useRetitleThread, useTheAgent, useThreadTitles } from '@whombat/client/react';
import { THREAD_TITLE_MAX } from '@whombat/core';
import { type MouseEvent, type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { type ContextMenuItem, useRowMenu } from '../../app/shell/ContextMenu';
import { useToast } from '../../components/Toast';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { INBOX_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import { useStableCallback } from '../messaging/useStableCallback';

/** A thread as its row's menu needs it, with what the row may do to it now. */
export interface ThreadMenuTarget {
  rootId: string;
  /** The row's own address (`/chat?thread=…`, a channel's). */
  href: string;
  /** What the row calls it now: its title, else its first line. */
  title: string;
  /** A person named it. */
  renamed: boolean;
  settle?: () => void;
  openAgain?: () => void;
  markRead?: () => void;
  markUnread?: () => void;
}

/** Where the menu opens: at the pointer (right-click, the context-menu key) or under a ⋯ button. */
export type ThreadMenuAt = MouseEvent<HTMLElement> | HTMLElement;

/** The name a thread's name field starts with: what the row calls it, as long as a name may be. */
export function renameStart(title: string): string {
  return title.slice(0, THREAD_TITLE_MAX);
}

/**
 * A thread row's menu (Whombat thread-titles.md): Rename and Refresh title where the Whombat gives titles, then Settle
 * or Open again and Mark as unread or read as the row offers them, then Open in new tab and Copy link. It opens on a
 * right-click, the keyboard's context-menu key or Shift+F10, and under the row's ⋯ button; Shift+right-click keeps the
 * browser's own menu. Rename turns the row's title into a field (`renaming`); Refresh title draws it quieter while
 * Whombat makes a new one (`retitling`) and says how it came out. `channel` is the channel's conversation id for a
 * channel's threads.
 */
export function useThreadMenu(burrow: string, channel: string | null = null) {
  const titles = useThreadTitles();
  const { tag: locale } = useWebI18n();
  const w = threadTitleWords(locale);
  const { words } = useTheAgent(burrow);
  const toast = useToast();
  const { managed } = useAppServices();
  const menu = useRowMenu();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [retitling, setRetitling] = useState<ReadonlySet<string>>(() => new Set());
  const rename = useRenameThread(burrow, { locale, onRefused: (text) => toast.show(text) });
  const retitle = useRetitleThread(burrow, {
    onDone: (outcome) => {
      const text = retitleToast(outcome, locale);
      if (text) toast.show(text);
    },
  });

  const busy = useCallback(
    (rootId: string, on: boolean) =>
      setRetitling((now) => {
        if (now.has(rootId) === on) return now;
        const next = new Set(now);
        if (on) next.add(rootId);
        else next.delete(rootId);
        return next;
      }),
    [],
  );

  /** The thread's whole address, as a message's copied link is made (a managed Whombat's names the Whombat). */
  const urlOf = (href: string) => {
    const path = withBurrow(href, burrow);
    return managed
      ? applianceLink(window.location.origin, managed.applianceId, path)
      : `${window.location.origin}${path}`;
  };
  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.show(w.linkCopied);
    } catch {
      toast.show(liveT('actionText.copyLinkFailed', { link }));
    }
  };

  const itemsOf = (t: ThreadMenuTarget): ContextMenuItem[] => {
    const groups: ContextMenuItem[][] = [
      titles
        ? [
            { label: w.rename, onSelect: () => setRenaming(t.rootId) },
            {
              label: w.refresh,
              onSelect: () => {
                busy(t.rootId, true);
                retitle.mutate({ rootId: t.rootId, channel }, { onSettled: () => busy(t.rootId, false) });
              },
            },
          ]
        : [],
      [
        ...(t.settle ? [{ label: SETTLE_WORDS.settle, onSelect: t.settle }] : []),
        ...(t.openAgain ? [{ label: SETTLE_WORDS.openAgain, onSelect: t.openAgain }] : []),
        ...(t.markRead ? [{ label: INBOX_WORDS.markRead, onSelect: t.markRead }] : []),
        ...(t.markUnread ? [{ label: INBOX_WORDS.markUnread, onSelect: t.markUnread }] : []),
      ],
      [
        {
          label: w.openInNewTab,
          onSelect: () => void window.open(new URL(t.href, window.location.href).href, '_blank', 'noopener'),
        },
        { label: w.copyLink, onSelect: () => void copyLink(urlOf(t.href)) },
      ],
    ];
    return groups
      .filter((g) => g.length)
      .flatMap((g, i) => g.map((item, j) => (i > 0 && j === 0 ? { ...item, separated: true } : item)));
  };

  const open = useStableCallback((target: ThreadMenuTarget, at: ThreadMenuAt) => {
    const label = w.actions(target.title);
    if (at instanceof HTMLElement) {
      // The ⋯ sits at the row's right: the menu's right edge under its right edge.
      menu.openFrom(at, target.rootId, label, itemsOf(target), 'end');
      return;
    }
    // The name field keeps the browser's own menu (paste, spelling), and so does Shift with the mouse's right button.
    if ((at.target as HTMLElement).closest('input, textarea')) return;
    const keyboard =
      at.button !== 2 ||
      (at.clientX === 0 && at.clientY === 0) ||
      (at.nativeEvent as { pointerType?: string }).pointerType === '';
    if (at.shiftKey && !keyboard) return;
    menu.open(at, target.rootId, label, itemsOf(target));
  });

  /** Saves what was typed in the name field: nothing when it didn't change, Whombat's title again when emptied. */
  const save = useStableCallback((target: ThreadMenuTarget, typed: string): Promise<string | null> => {
    const next = renameInput(typed);
    const before = renameInput(renameStart(target.title));
    // Emptied: Whombat names it again, which only changes a name a person gave it.
    if (next === null ? target.renamed : next !== before)
      rename.mutate({ rootId: target.rootId, channel, title: next });
    // The lists show the new name at once; a refusal puts the old one back and says why in a toast.
    return Promise.resolve(null);
  });
  const startRename = useStableCallback((rootId: string) => {
    if (titles) setRenaming(rootId);
  });
  const stopRename = useCallback(() => setRenaming(null), []);

  return {
    /** The Whombat gives titles: Rename and Refresh title are offered. */
    titles,
    open,
    /** The thread whose menu is open (its row keeps its hover look meanwhile). */
    menuKey: menu.openKey,
    /** The thread whose title is a name field now. */
    renaming,
    /** The threads Whombat is making a new title for. */
    retitling,
    startRename,
    save,
    stopRename,
    /** Under the name field: what leaving it empty does. */
    hint: w.renameHint(words.name),
    words: w,
    element: menu.element as ReactNode,
  };
}

export type ThreadMenu = ReturnType<typeof useThreadMenu>;

/** What an inbox row may do now, beside its menu's title items. */
export type InboxRowActions = (row: Row) => Pick<ThreadMenuTarget, 'settle' | 'markRead' | 'markUnread'>;

/** The menu's handlers an `InboxRow` takes: the same between renders unless titles or the hint change. */
export interface InboxRowMenu {
  titles: boolean;
  hint: string;
  open: (row: Row, at: ThreadMenuAt) => void;
  startRename: (row: Row) => void;
  save: (row: Row, typed: string) => Promise<string | null>;
  stopRename: () => void;
}

/**
 * A thread menu for a list of inbox rows (Chat, Feedback, a channel, All Whombats): `actions` says what each row may
 * do (as its toolbar offers it). Hand `rows` to every row, and `menuKey`, `renaming` and `retitling` per row.
 */
export function useInboxRowMenu(burrow: string, actions: InboxRowActions, channel: string | null = null) {
  const menu = useThreadMenu(burrow, channel);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const targetOf = (row: Row): ThreadMenuTarget => ({
    rootId: row.rootId,
    href: row.href,
    title: row.title,
    renamed: row.renamed,
    ...actionsRef.current(row),
  });
  const open = useStableCallback((row: Row, at: ThreadMenuAt) => menu.open(targetOf(row), at));
  const save = useStableCallback((row: Row, typed: string) => menu.save(targetOf(row), typed));
  const startRename = useStableCallback((row: Row) => menu.startRename(row.rootId));
  const { titles, hint, stopRename } = menu;
  const rows = useMemo<InboxRowMenu>(
    () => ({ titles, hint, open, startRename, save, stopRename }),
    [titles, hint, open, startRename, save, stopRename],
  );
  return { ...menu, rows };
}

/** What a list of inbox rows asks of each one's menu: the row's own state of it. */
export function rowMenuState(menu: ThreadMenu, rootId: string) {
  return {
    menuOpen: menu.menuKey === rootId,
    renaming: menu.renaming === rootId,
    retitling: menu.retitling.has(rootId),
  };
}
