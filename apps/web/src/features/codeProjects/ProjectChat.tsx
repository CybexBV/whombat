/**
 * The assistant beside a project's page (Whombat docs/decisions/projects-place.md): one chat per project, drawn with
 * Chat's own message list, threads and composer. A thread of it opens in the panel (`?thread=`, where an Inbox question
 * asked there opens), with its way back to the chat. Before the first message there is no chat yet: its first message
 * (or a chip, Talk about it, a start in the drawer) makes it (`codeProjects.chat`).
 */
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@whombat/client/query';
import { useConversation, useWhombat } from '@whombat/client/react';
import type { CodeProjectRef } from '@whombat/core';
import { ArrowUp } from 'lucide-react';
import { forwardRef, type ReactNode, useImperativeHandle, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { ConversationRoom } from '../messaging/ConversationRoom';
import { draftKey, writeDraft } from '../messaging/drafts';
import { ThreadPane } from '../messaging/ThreadPane';
import styles from './ProjectChat.module.css';
import { AssistantFace, pressFailed, usePlaceWords } from './parts';

/** What the page asks of the chat: words in its box, ready to finish and send, or a message sent at once. */
export interface ProjectChatHandle {
  draft: (text: string) => void;
  send: (text: string) => void;
}

export interface ProjectChatProps {
  burrow: string;
  project: CodeProjectRef;
  /** The project chat; null until its first message. */
  conversationId: string | null;
  /** The chat, made on first use. */
  ensureChat: () => Promise<string>;
  /** A thread of the chat open in the panel. */
  thread: string | null;
  onCloseThread: () => void;
  /** `/` in the box: the Start something drawer. */
  onPrompts: () => void;
}

/** How long the page waits for the chat's box to be drawn before it puts the cursor there. */
const FOCUS_TRIES = 30;

export const ProjectChat = forwardRef<ProjectChatHandle, ProjectChatProps>(function ProjectChat(
  { burrow, project, conversationId, ensureChat, thread, onCloseThread, onPrompts },
  ref,
) {
  const w = usePlaceWords(burrow);
  const { t } = w;
  const toast = useToast();
  const { client } = useWhombat();
  const qc = useQueryClient();
  const panel = useRef<HTMLElement>(null);
  const [sending, setSending] = useState(false);

  /** The cursor in the chat's box, once it is drawn (a chat just made mounts its room first). */
  const focusBox = () => {
    let tries = 0;
    const go = () => {
      const box = panel.current?.querySelector<HTMLTextAreaElement>('[data-composer] textarea, textarea');
      if (box) {
        box.focus();
        const end = box.value.length;
        box.setSelectionRange(end, end);
        return;
      }
      if (++tries < FOCUS_TRIES) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
  };

  const draft = async (text: string) => {
    try {
      const id = conversationId ?? (await ensureChat());
      writeDraft(draftKey(burrow, id), text);
      if (thread) onCloseThread();
      focusBox();
    } catch (err) {
      toast.show(pressFailed(err, t('cp.chat.failed')));
    }
  };

  const send = async (text: string) => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    try {
      const id = conversationId ?? (await ensureChat());
      const r = await client.messages.send({
        params: { burrow, conversationId: id },
        body: { text: words },
      });
      if (r.status !== 'ok') throw Object.assign(new Error(r.status), { outcome: r });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('messages.list') });
      if (thread) onCloseThread();
    } catch (err) {
      toast.show(pressFailed(err, t('cp.chat.failed')));
    } finally {
      setSending(false);
    }
  };

  useImperativeHandle(ref, () => ({
    draft: (text) => void draft(text),
    send: (text) => void send(text),
  }));

  const chips = (
    <div className={styles.chips}>
      <button type="button" className={styles.chip} onClick={() => void send(t('cp.chip.status'))}>
        {t('cp.chip.status')}
      </button>
      <button type="button" className={styles.chip} onClick={() => void draft(t('cp.chip.ideaDraft'))}>
        {t('cp.chip.idea')}
      </button>
      <button type="button" className={styles.chip} onClick={() => void draft(t('cp.chip.jobDraft'))}>
        {t('cp.chip.job')}
      </button>
    </div>
  );

  let body: ReactNode;
  if (thread) {
    body = (
      <div className={styles.thread}>
        <ThreadPane
          key={thread}
          burrow={burrow}
          threadId={thread}
          onClose={onCloseThread}
          back={{
            label: w.assistant,
            href: `/projects/${encodeURIComponent(project.id)}`,
            onBack: onCloseThread,
          }}
        />
      </div>
    );
  } else if (conversationId) {
    body = (
      <Room
        burrow={burrow}
        project={project}
        conversationId={conversationId}
        chips={chips}
        onPrompts={onPrompts}
      />
    );
  } else {
    body = (
      <>
        <div className={styles.empty}>
          <p>{t('cp.chat.empty', { name: project.name })}</p>
        </div>
        {chips}
        <FirstMessage
          placeholder={t('cp.chat.placeholder')}
          label={t('cp.chat.message')}
          sendLabel={t('cp.chat.send')}
          promptsLabel={t('cp.chat.prompts')}
          busy={sending}
          onSend={(text) => send(text)}
          onPrompts={onPrompts}
        />
      </>
    );
  }

  return (
    <aside
      ref={panel}
      className={styles.pm}
      aria-label={t('cp.chat.label', { name: project.name })}
      data-project-chat={conversationId ?? ''}
    >
      {thread ? null : (
        <div className={styles.pmh}>
          <AssistantFace burrow={burrow} size={30} />
          <div className={styles.who}>
            <div className={styles.n}>{w.assistant}</div>
            <div className={styles.r}>{t('cp.chat.role', { name: project.name })}</div>
          </div>
        </div>
      )}
      {body}
    </aside>
  );
});

/**
 * The chat as Chat draws a conversation: its messages, a thread per reply, and its box, where `/` opens the Start
 * something drawer for this project in place of Chat's `/` list.
 */
function Room({
  burrow,
  project,
  conversationId,
  chips,
  onPrompts,
}: {
  burrow: string;
  project: CodeProjectRef;
  conversationId: string;
  chips: ReactNode;
  onPrompts: () => void;
}) {
  const { t } = usePlaceWords(burrow);
  const conv = useConversation({ params: { burrow, conversationId } });
  if (!conv.data) {
    return (
      <div className={styles.empty} aria-busy={conv.isLoading || undefined}>
        {conv.error ? <p>{t('cp.chat.failed')}</p> : null}
      </div>
    );
  }
  return (
    <div className={styles.room}>
      <ConversationRoom
        burrow={burrow}
        detail={conv.data}
        screen="project-chat"
        kind="dm"
        look="chat"
        header={null}
        placeholder={t('cp.chat.placeholder')}
        label={t('cp.chat.label', { name: project.name })}
        renderEmpty={() => <p className={styles.emptyLine}>{t('cp.chat.empty', { name: project.name })}</p>}
        footer={chips}
        slash={{ label: t('cp.chat.prompts'), onOpen: onPrompts }}
        compactComposer
      />
    </div>
  );
}

/** The box before the chat exists: its first message makes the chat. */
function FirstMessage({
  placeholder,
  label,
  sendLabel,
  promptsLabel,
  busy,
  onSend,
  onPrompts,
}: {
  placeholder: string;
  label: string;
  sendLabel: string;
  promptsLabel: string;
  busy: boolean;
  onSend: (text: string) => Promise<void>;
  onPrompts: () => void;
}) {
  const [text, setText] = useState('');
  const submit = async () => {
    const words = text.trim();
    if (!words || busy) return;
    await onSend(words);
    setText('');
  };
  return (
    <form
      className={styles.comp}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <button
        type="button"
        className={styles.slash}
        aria-label={promptsLabel}
        title={promptsLabel}
        onClick={onPrompts}
      >
        /
      </button>
      <textarea
        className={styles.input}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => {
          // `/` on its own opens the prompts, as Chat's box does.
          if (e.target.value === '/') {
            onPrompts();
            return;
          }
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button type="submit" className={styles.send} aria-label={sendLabel} disabled={!text.trim() || busy}>
        <Icon icon={ArrowUp} size={15} />
      </button>
    </form>
  );
}
