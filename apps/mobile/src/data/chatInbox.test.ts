/**
 * Chat as an inbox on the phone (Whombat chat-inbox.md; app chat-inbox-phone.md): a row's spoken label, its swipes and
 * menu by its state, the filters' empty words, the “New” line in a thread and how
 * tall the message box grows.
 */
import { INBOX_WORDS, type InboxRow, inboxRows, THREAD_TITLE_WORDS } from '@whombat/client';
import type { ChatThread, Message } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  COMPOSER_MESSAGES_MIN,
  COMPOSER_MIN_CAP,
  COMPOSER_MIN_HEIGHT,
  composerAboveMaxHeight,
  composerMaxHeight,
  inboxActions,
  inboxRowLabel,
  inboxSwipe,
  parseInboxAction,
  plusLabel,
  questionCardCompact,
  threadPlaceholderFromList,
  threadReadUpTo,
} from './chatInbox';

const ME = 'prn_mara';
const NEO = 'prn_neo';
const now = new Date('2026-11-14T13:22:00.000Z');

function thread(over: Partial<ChatThread> = {}): ChatThread {
  return {
    conversationId: 'cnv_chat',
    room: 'chat',
    rootId: 'msg_a',
    authorId: ME,
    text: 'Why is pve-02 using so much memory?',
    createdAt: '2026-11-14T09:41:00.000Z',
    replyCount: 1,
    lastAt: '2026-11-14T09:48:00.000Z',
    working: false,
    last: { authorId: NEO, text: 'Shall I cap the cache at 16 GB?', at: '2026-11-14T09:48:00.000Z' },
    ...over,
  };
}

const rowsOf = (threads: ChatThread[], unread: [string, number][] = []) =>
  inboxRows(threads, new Map(unread), {
    me: ME,
    agentId: NEO,
    agentName: 'Neo',
    now,
    timeZone: 'Europe/Amsterdam',
  });

function row(over: Partial<InboxRow> = {}): InboxRow {
  return {
    rootId: 'msg_a',
    href: '/chat?thread=msg_a',
    title: 'Why is pve-02 using so much memory?',
    renamed: false,
    who: 'Neo',
    line: 'Shall I cap the cache at 16 GB?',
    when: '10:48',
    unread: 0,
    waiting: false,
    working: false,
    status: null,
    settleable: true,
    markable: true,
    shownWho: null,
    titleHead: 'Why is pve-02 using so much memory?',
    titleTail: null,
    icon: 'agent',
    repoName: null,
    repoIconUrl: null,
    repoLetter: null,
    subjectKind: null,
    subjectId: null,
    subjectName: null,
    ...over,
  };
}

describe('a row as a screen reader hears it', () => {
  it('names the thread, what is new, that it waits for you, the latest line and the time', () => {
    const [r] = rowsOf([thread({ waiting: true })], [['msg_a', 2]]);
    if (!r) throw new Error('no row');
    const label = inboxRowLabel(r);
    expect(label).toContain('Why is pve-02 using so much memory?');
    expect(label).toContain('2 new messages');
    expect(label).toContain('waiting for you');
    expect(label).toContain('Neo: Shall I cap');
  });

  it('says nothing new on a read row, and “working” while the assistant works', () => {
    const label = inboxRowLabel(row({ working: true, who: null, line: '' }));
    expect(label).not.toContain('new message');
    expect(label).toContain('working');
    expect(label.endsWith('10:48')).toBe(true);
  });

  it('says the repository when the title doesn’t, and the assistant’s name though the row hides it', () => {
    const [r] = rowsOf([thread({ text: 'Hunt for bugs', repo: { fullName: 'acme/shop', name: 'shop' } })]);
    if (!r) throw new Error('no row');
    expect(r.shownWho).toBeNull();
    const label = inboxRowLabel(r);
    expect(label.startsWith('Hunt for bugs, shop,')).toBe(true);
    expect(label).toContain('Neo: Shall I cap');
    expect(inboxRowLabel(row({ title: 'Hunt for bugs · Shop', repoName: 'shop' }))).not.toContain(
      'Shop, shop',
    );
  });

  it('names the message box’s “+” by what it offers', () => {
    expect(plusLabel(['camera', 'photos', 'files'])).toContain('Attach');
    expect(plusLabel(['prompts'])).toBe('Prompts');
    expect(plusLabel(['files', 'prompts'])).toContain('prompt');
  });
});

describe('the swipes and the menu by the row’s state', () => {
  it('settles a row that may settle, marks a read one unread and a new one read, and needs someone else’s message to mark', () => {
    expect(inboxSwipe(row())).toEqual({ settle: true, mark: 'unread' });
    expect(inboxSwipe(row({ unread: 3, settleable: false }))).toEqual({ settle: false, mark: 'read' });
    expect(inboxSwipe(row({ markable: false, settleable: false }))).toEqual({ settle: false, mark: null });
  });

  it('gives the menu the swipes’ actions, then the link and Share where there are', () => {
    const swipe = inboxSwipe(row({ unread: 1 }));
    expect(inboxActions(swipe, { link: true, share: true }).map((a) => a.id)).toEqual([
      'settle',
      'mark_read',
      'copy_link',
      'share',
    ]);
    expect(inboxActions(inboxSwipe(row()), { link: false, share: false }).map((a) => a.title)).toEqual([
      'Settle',
      INBOX_WORDS.markUnread,
    ]);
    expect(parseInboxAction('mark_unread')).toBe('mark_unread');
    expect(parseInboxAction('delete')).toBeNull();
  });

  it('puts Rename and Refresh title first only where the Whombat gives threads titles', () => {
    const swipe = inboxSwipe(row());
    const ids = (titles?: boolean) =>
      inboxActions(swipe, { link: true, share: false, ...(titles !== undefined ? { titles } : {}) }).map(
        (a) => a.id,
      );
    expect(ids(true)).toEqual(['rename', 'retitle', 'settle', 'mark_unread', 'copy_link']);
    expect(ids(false)).toEqual(['settle', 'mark_unread', 'copy_link']);
    expect(ids()).toEqual(['settle', 'mark_unread', 'copy_link']);
    expect(inboxActions(swipe, { link: false, share: false, titles: true }).slice(0, 2)).toEqual([
      { id: 'rename', title: THREAD_TITLE_WORDS.rename },
      { id: 'retitle', title: THREAD_TITLE_WORDS.refresh },
    ]);
    expect(parseInboxAction('rename')).toBe('rename');
    expect(parseInboxAction('retitle')).toBe('retitle');
  });
});

describe('the “New” line in a thread', () => {
  const m = (id: string, authorId: string, deletedAt: string | null = null) =>
    ({ id, authorId, deletedAt }) as Pick<Message, 'id' | 'authorId' | 'deletedAt'>;
  const messages = [m('r', ME), m('a', NEO), m('b', ME), m('c', NEO), m('d', NEO)];

  it('goes after the message before the first new one, counting back over others’ messages', () => {
    expect(threadReadUpTo(messages, 1, ME)).toBe('c');
    expect(threadReadUpTo(messages, 2, ME)).toBe('b');
    expect(threadReadUpTo(messages, 3, ME)).toBe('r');
    // None when nothing is new, or the first new one is the thread's first or not loaded.
    expect(threadReadUpTo(messages, 0, ME)).toBeNull();
    expect(threadReadUpTo([m('r', NEO), m('a', NEO)], 2, ME)).toBeNull();
    expect(threadReadUpTo(messages, 9, ME)).toBeNull();
  });
});

describe('the message box', () => {
  it('grows to 40 % of the screen when room is unknown, never capped under its old 120', () => {
    expect(composerMaxHeight(800)).toBe(320);
    expect(composerMaxHeight(932)).toBe(373);
    expect(composerMaxHeight(240)).toBe(COMPOSER_MIN_CAP);
  });

  it('caps the text field inside the room left above the keyboard and keeps a conversation strip when possible', () => {
    // 751dp phone, 332dp keyboard, 45dp update banner, 60dp header → 268dp inside KeyboardAvoidingView.
    // Plain thread (23dp bar chrome): 245dp hard ceiling → leaves 56dp for messages, 189dp for the text field.
    expect(composerMaxHeight(751, { available: 268, occupied: 23 })).toBe(268 - 23 - COMPOSER_MESSAGES_MIN);
    // With a compact question card (52dp) + bar chrome (23dp): 193dp hard ceiling → 137dp text field + 56dp messages.
    expect(composerMaxHeight(751, { available: 268, occupied: 75 })).toBe(137);
    // With a full question card (155dp) + bar chrome (23dp): only 90dp left → yields the message strip and never overflows.
    expect(composerMaxHeight(751, { available: 268, occupied: 178 })).toBe(90);
    // Very cramped (cards + chips + note leave less than one line): floors at a single line.
    expect(composerMaxHeight(751, { available: 268, occupied: 250 })).toBe(COMPOSER_MIN_HEIGHT);
    // Keyboard down on an 800dp phone: plenty of room, keeps the 40 % screen ceiling.
    expect(composerMaxHeight(800, { available: 694, occupied: 47 })).toBe(320);
  });

  it('keeps popups above the pill short enough to leave the pill above the keyboard', () => {
    expect(composerAboveMaxHeight(null)).toBe(232);
    expect(composerAboveMaxHeight({ available: 600, occupied: 23 })).toBe(232);
    // 268dp above keyboard - 23dp bar chrome - 46dp pill - 8dp gap = 191dp.
    expect(composerAboveMaxHeight({ available: 268, occupied: 23 })).toBe(191);
    // Cramped screen floors at 88dp so at least a row scrolls inside.
    expect(composerAboveMaxHeight({ available: 120, occupied: 50 })).toBe(88);
  });

  it('folds a waiting question card’s chips while typing with the keyboard up, or when space is too tight for one line', () => {
    // Keyboard down: always full, even with a draft.
    expect(
      questionCardCompact({
        keyboardOpen: false,
        hasDraft: true,
        available: 600,
        fullCardHeight: 155,
        otherOccupied: 23,
      }),
    ).toBe(false);
    // Keyboard up, empty draft, room for at least a single line: keep the quick-reply chips.
    expect(
      questionCardCompact({
        keyboardOpen: true,
        hasDraft: false,
        available: 268,
        fullCardHeight: 155,
        otherOccupied: 23,
      }),
    ).toBe(false);
    // Keyboard up and user started typing: fold the chips so the message box has room.
    expect(
      questionCardCompact({
        keyboardOpen: true,
        hasDraft: true,
        available: 268,
        fullCardHeight: 155,
        otherOccupied: 23,
      }),
    ).toBe(true);
    // Keyboard up, empty draft, but attachments + card leave less than one line for the pill: fold the chips.
    expect(
      questionCardCompact({
        keyboardOpen: true,
        hasDraft: false,
        available: 268,
        fullCardHeight: 155,
        otherOccupied: 87,
      }),
    ).toBe(true);
  });
});

describe('a thread’s root while it loads', () => {
  it('comes from the inbox’s list only when its whole first line is there', () => {
    const view = threadPlaceholderFromList([{ pages: [{ threads: [thread()] }] }], 'msg_a');
    expect(view?.root).toMatchObject({
      id: 'msg_a',
      text: 'Why is pve-02 using so much memory?',
      replyCount: 1,
    });
    expect(view?.replies).toEqual([]);
    // Never from a text the list cut short.
    const long = thread({ text: 'x'.repeat(200) });
    expect(threadPlaceholderFromList([{ pages: [{ threads: [long] }] }], 'msg_a')).toBeUndefined();
  });
});
