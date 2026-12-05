import {
  buildUnifiedChat,
  type UnifiedChatRow,
  unifiedReplyPlaceholder,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import { ArrowLeft, MessageSquarePlus, Send } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './unified.module.css';
import { accentClassName, WhombatPill } from './WhombatPill';

export interface UnifiedChatMessage {
  id: string;
  author: string;
  text: string;
  at: string;
  isAgent?: boolean;
}

function initialOf(name: string): string {
  const ch = name.trim().charAt(0);
  return ch ? ch.toUpperCase() : '?';
}

function formatMsgClock(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export interface UnifiedChatScreenProps {
  boxes: readonly WhombatPoolSnapshot[];
  onOpenWhombat: (device: string, targetPath?: string) => void;
  /** Loads recent messages for a selected conversation from that Whombat's session. */
  loadMessages?: (row: UnifiedChatRow) => Promise<UnifiedChatMessage[]>;
  /** Sends a reply directly to the selected Whombat's conversation. */
  sendMessage?: (row: UnifiedChatRow, text: string) => Promise<void>;
  /** Starts a new chat on the explicitly chosen Whombat. */
  onStartNewChat?: (device: string, targetPath?: string) => void;
}

function conversationPath(row: UnifiedChatRow): string | undefined {
  const slug = row.whombat.burrowSlug;
  if (!slug) return undefined;
  if (row.conversation.kind === 'channel') {
    return `/${encodeURIComponent(slug)}/channels/${encodeURIComponent(row.conversation.id)}`;
  }
  const link = row.conversation.link;
  if (link.type === 'chat') return `/${encodeURIComponent(slug)}/chats/${encodeURIComponent(link.id)}`;
  if (link.type === 'pr') {
    const repo = link.repo ? `?repo=${encodeURIComponent(link.repo)}` : '';
    return `/${encodeURIComponent(slug)}/pr/${link.number}${repo}`;
  }
  if (link.type === 'dm' && link.room === 'feedback') return `/${encodeURIComponent(slug)}/feedback`;
  return `/${encodeURIComponent(slug)}/chat`;
}

/**
 * Unified Chat across every Whombat: merges open conversations sorted by recent activity, tags every row and
 * thread header with a coloured Whombat pill, keeps drafts, loaded messages and pending sends strictly scoped
 * to each (device, conversation) pair so a live reorder or filter change can never send a draft to the wrong
 * Whombat, and refreshes the active thread on live updates.
 */
export function UnifiedChatScreen({
  boxes,
  onOpenWhombat,
  loadMessages,
  sendMessage,
  onStartNewChat,
}: UnifiedChatScreenProps) {
  const { locale } = useWebI18n();
  const words = unifiedWords(locale);
  const w = words.chat;
  const [filterDeviceId, setFilterDeviceId] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<'list' | 'thread'>('list');
  const [messagesByKey, setMessagesByKey] = useState<Record<string, UnifiedChatMessage[]>>({});
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({});
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [errorByKey, setErrorByKey] = useState<Record<string, string | null>>({});
  const [pickingNewChat, setPickingNewChat] = useState(false);

  const allModel = buildUnifiedChat(boxes, { filterDeviceId: null, locale });
  const model = filterDeviceId ? buildUnifiedChat(boxes, { filterDeviceId, locale }) : allModel;

  // Keep the user's explicitly selected conversation pinned even if live updates reorder the list or a filter
  // temporarily hides that row — preventing a draft from ever redirecting to another Whombat.
  const selectedInAll = selectedKey ? (allModel.rows.find((r) => r.key === selectedKey) ?? null) : null;
  const activeRow = selectedInAll ?? model.rows[0] ?? null;
  const activeKey = activeRow?.key ?? null;
  const activeBoxUpdatedAt = activeRow
    ? (boxes.find((b) => b.device === activeRow.whombat.device)?.updatedAt ?? null)
    : null;
  const activeSortAt = activeRow?.sortAt ?? null;

  const activeRowRef = useRef(activeRow);
  activeRowRef.current = activeRow;
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  // Pin initial default selection explicitly once rows arrive so later reorders cannot shift the target.
  useEffect(() => {
    if (selectedKey === null && activeKey !== null) {
      setSelectedKey(activeKey);
    }
  }, [selectedKey, activeKey]);

  // Load and live-refresh messages whenever the active thread changes or its Whombat updates.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `activeSortAt` and `activeBoxUpdatedAt` trigger live thread refreshes.
  useEffect(() => {
    const targetRow = activeRowRef.current;
    if (!activeKey || !targetRow || !loadMessages) return;
    let cancelled = false;
    void loadMessages(targetRow)
      .then((list) => {
        if (cancelled) return;
        setMessagesByKey((prev) => ({ ...prev, [targetRow.key]: list }));
        setErrorByKey((prev) => (prev[targetRow.key] ? { ...prev, [targetRow.key]: null } : prev));
      })
      .catch(() => {
        if (cancelled) return;
        setErrorByKey((prev) => ({ ...prev, [targetRow.key]: w.loadFailed }));
      });
    return () => {
      cancelled = true;
    };
  }, [activeKey, activeSortAt, activeBoxUpdatedAt, loadMessages, w.loadFailed]);

  const draft = activeKey ? (draftsByKey[activeKey] ?? '') : '';
  const messages = activeKey ? (messagesByKey[activeKey] ?? []) : [];
  const activeError = activeKey ? (errorByKey[activeKey] ?? null) : null;
  const sendingHere = activeKey !== null && sendingKey === activeKey;

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    const targetRow = activeRow;
    if (!targetRow || !sendMessage) return;
    const targetKey = targetRow.key;
    const text = (draftsByKey[targetKey] ?? '').trim();
    if (!text || sendingKey === targetKey) return;
    setSendingKey(targetKey);
    setErrorByKey((prev) => ({ ...prev, [targetKey]: null }));
    try {
      await sendMessage(targetRow, text);
      // Clear only the draft belonging to the conversation that was actually sent to.
      setDraftsByKey((prev) => ({ ...prev, [targetKey]: '' }));
      if (loadMessages) {
        const refreshed = await loadMessages(targetRow).catch(() => null);
        if (refreshed) {
          setMessagesByKey((prev) => ({ ...prev, [targetKey]: refreshed }));
        }
      }
    } catch {
      setErrorByKey((prev) => ({ ...prev, [targetKey]: w.sendFailed }));
    } finally {
      setSendingKey((cur) => (cur === targetKey ? null : cur));
    }
  };

  return (
    <div className={styles.chatLayout} data-mobile-pane={mobilePane}>
      <aside className={styles.chatSidebar}>
        <div className={styles.chatSidebarHead}>
          <div className={styles.chatSidebarTop}>
            <h1 className={styles.chatSidebarHeading}>{words.rail.chat}</h1>
            {onStartNewChat && boxes.length > 0 && (
              <Button variant="secondary" size="sm" onClick={() => setPickingNewChat((prev) => !prev)}>
                <MessageSquarePlus size={14} aria-hidden="true" />
                {w.newChat}
              </Button>
            )}
          </div>

          {pickingNewChat && onStartNewChat && (
            <div className={styles.newChatPicker}>
              <span className={styles.chatMeta}>{w.chooseWhombat}</span>
              <div className={styles.newChatPickerList}>
                {boxes.map((box) => (
                  <button
                    key={box.device}
                    type="button"
                    className={cx(styles.chip, accentClassName(box.accent))}
                    onClick={() => {
                      setPickingNewChat(false);
                      const chatPath = box.burrowSlug
                        ? `/${encodeURIComponent(box.burrowSlug)}/chat`
                        : undefined;
                      onStartNewChat(box.device, chatPath);
                    }}
                  >
                    <span className={styles.chipDot} aria-hidden="true" />
                    <span>{box.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className={styles.chips} role="tablist" aria-label={w.title}>
            {model.chips.map((chip) => (
              <button
                key={chip.device ?? 'all'}
                type="button"
                role="tab"
                aria-selected={chip.selected}
                className={cx(
                  styles.chip,
                  chip.accent && accentClassName(chip.accent),
                  chip.selected && styles.chipSelected,
                )}
                onClick={() => setFilterDeviceId(chip.device)}
              >
                {chip.accent && <span className={styles.chipDot} aria-hidden="true" />}
                <span>{chip.label}</span>
                {chip.count > 0 && <span className={styles.tabCount}>{chip.count}</span>}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.chatList}>
          {model.rows.length === 0 ? (
            <div className={styles.emptyState}>{model.emptyText}</div>
          ) : (
            model.rows.map((row) => {
              const selected = activeRow?.key === row.key;
              return (
                <button
                  key={row.key}
                  type="button"
                  className={cx(styles.chatRow, selected && styles.chatRowActive)}
                  onClick={() => {
                    setSelectedKey(row.key);
                    setMobilePane('thread');
                  }}
                  aria-current={selected ? 'true' : undefined}
                >
                  <div className={styles.chatRowTop}>
                    <WhombatPill
                      name={row.whombat.name}
                      purpose={row.whombat.purpose}
                      accent={row.whombat.accent}
                      compact
                    />
                    {row.conversation.unread > 0 && (
                      <span className={styles.tabCount}>{row.conversation.unread}</span>
                    )}
                  </div>
                  <span className={styles.chatRoomName}>{row.roomLabel}</span>
                  {row.step && <span className={styles.chatMeta}>{row.step}</span>}
                </button>
              );
            })
          )}
        </div>
      </aside>

      <section className={styles.chatPane}>
        {!activeRow ? (
          <div className={styles.pageWrap}>
            <div className={styles.emptyState}>{w.selectThread}</div>
          </div>
        ) : (
          <>
            <header className={styles.chatPaneHead}>
              <div className={styles.chatPaneTitle}>
                <span className={styles.chatMobileBack}>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setMobilePane('list')}
                    aria-label={words.purpose.backToList}
                  >
                    <ArrowLeft size={15} aria-hidden="true" />
                    {words.purpose.backToList}
                  </Button>
                </span>
                <WhombatPill
                  name={activeRow.whombat.name}
                  purpose={activeRow.whombat.purpose}
                  accent={activeRow.whombat.accent}
                />
                <span>·</span>
                <span>{activeRow.roomLabel}</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onOpenWhombat(activeRow.whombat.device, conversationPath(activeRow))}
              >
                {w.openInWhombat(activeRow.whombat.name)}
              </Button>
            </header>

            <div className={styles.chatMessages}>
              {activeError && (
                <p className={styles.inlineError} role="alert">
                  {activeError}
                </p>
              )}
              {messages.map((msg) => {
                const isAgent =
                  msg.isAgent ??
                  (Boolean(activeRow.assistantName) &&
                    msg.author.toLowerCase() === activeRow.assistantName?.toLowerCase());
                const clock = formatMsgClock(msg.at);
                return (
                  <div key={msg.id} className={styles.chatMsg}>
                    <span
                      className={cx(
                        styles.chatMsgAvatar,
                        isAgent && styles.chatMsgAvatarAgent,
                        isAgent && accentClassName(activeRow.whombat.accent),
                      )}
                      aria-hidden="true"
                    >
                      {initialOf(msg.author)}
                    </span>
                    <div className={styles.chatMsgBody}>
                      <div className={styles.chatMsgMeta}>
                        <span className={styles.chatMsgAuthor}>{msg.author}</span>
                        {clock && <span className={styles.chatMsgTime}>{clock}</span>}
                      </div>
                      <p className={styles.chatMsgText}>{msg.text}</p>
                    </div>
                  </div>
                );
              })}
            </div>

            {sendMessage && activeKey && (
              <form className={styles.composerForm} onSubmit={(e) => void handleSend(e)}>
                <input
                  type="text"
                  className={styles.composerInput}
                  value={draft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setDraftsByKey((prev) => ({ ...prev, [activeKey]: nextVal }));
                  }}
                  placeholder={unifiedReplyPlaceholder(activeRow, locale)}
                  aria-label={unifiedReplyPlaceholder(activeRow, locale)}
                  disabled={sendingHere}
                />
                <Button variant="primary" size="sm" type="submit" disabled={sendingHere || !draft.trim()}>
                  <Send size={14} aria-hidden="true" />
                  {sendingHere ? w.sending : w.send}
                </Button>
              </form>
            )}
          </>
        )}
      </section>
    </div>
  );
}
