/**
 * Supporting sections of the web T3 Code live handoff card: the remote Activity drawer, the inline Message composer
 * (with file attachments and steer / queue / restart modes), and the ended-job Receipt and folded Answer.
 */
import { jobAnswer, jobReceipt } from '@whombat/client';
import { useHandoffActivity, useJobActions } from '@whombat/client/react';
import type { Handoff } from '@whombat/core';
import { Check, FileCode2, Paperclip, Terminal, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { JOB_WORDS } from '../../i18n/clientWords';
import { outcomeText, refusalText } from '../conversations/refusal';
import styles from './JobView.module.css';
import { RichText } from './RichText';
import { useUploads } from './useUploads';

export function ActivityDrawer({
  burrow,
  conversationId,
  handoff,
}: {
  burrow: string;
  conversationId: string;
  handoff: Handoff;
}) {
  const { data, isPending } = useHandoffActivity(burrow, conversationId, handoff.id, true);
  const items = useMemo(() => {
    if (data?.items.length) return data.items;
    return handoff.steps.map((s, i) => ({
      id: `step-${i}`,
      position: i,
      kind: 'other' as const,
      text: s.text,
      detail: s.detail,
      status: s.done ? ('done' as const) : ('running' as const),
      at: null,
      by: null,
    }));
  }, [data, handoff.steps]);

  return (
    <div className={styles.activity} data-job-activity="">
      <div className={styles.partHead}>
        <span className={styles.partTitle}>{JOB_WORDS.activity.title}</span>
        {data && data.total > 0 && <span className={styles.partCount}>{data.total}</span>}
      </div>
      {isPending && !items.length ? (
        <p className={styles.activityHint}>{JOB_WORDS.activity.loading}</p>
      ) : !items.length ? (
        <p className={styles.activityHint}>{JOB_WORDS.activity.empty}</p>
      ) : (
        <ul className={styles.activityList}>
          {items.slice(-20).map((item) => (
            <li key={item.id} className={styles.activityRow} data-status={item.status} data-kind={item.kind}>
              <span className={styles.activityMark} aria-hidden="true">
                {item.status === 'running' || item.status === 'waiting' ? (
                  <span className={styles.helperPulse} />
                ) : item.status === 'failed' ? (
                  <Icon icon={X} size={11} />
                ) : item.kind === 'command' ? (
                  <Icon icon={Terminal} size={11} />
                ) : item.kind === 'file' ? (
                  <Icon icon={FileCode2} size={11} />
                ) : (
                  <Icon icon={Check} size={11} />
                )}
              </span>
              <div className={styles.activityBody}>
                <span className={styles.activityText}>{item.text}</span>
                {item.detail && <code className={styles.activityDetail}>{item.detail}</code>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MessageComposer({
  burrow,
  conversationId,
  handoffId,
  mode,
  onModeChange,
  onClose,
}: {
  burrow: string;
  conversationId: string;
  handoffId: string;
  mode: 'steer' | 'queue' | 'restart';
  onModeChange: (mode: 'steer' | 'queue' | 'restart') => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { send } = useJobActions(burrow, conversationId);
  const uploads = useUploads(burrow, conversationId, `handoff:${handoffId}`);
  const toast = useToast();

  const close = () => {
    setText('');
    onClose();
  };

  const canSend =
    (text.trim().length > 0 || uploads.readyIds.length > 0) && !uploads.uploading && !send.isPending;

  const submit = async () => {
    const t = text.trim();
    if (!canSend) return;
    const attachmentIds = uploads.readyIds;
    try {
      const r = await send.mutateAsync({
        handoffId,
        text: t,
        mode,
        ...(attachmentIds.length ? { attachmentIds } : {}),
      });
      if (r.status !== 'ok') {
        toast.show(outcomeText(r));
        return;
      }
      if (attachmentIds.length) uploads.clearSent(attachmentIds);
      toast.show(
        mode === 'steer'
          ? JOB_WORDS.message.sentNow
          : mode === 'restart'
            ? JOB_WORDS.message.sentRestart
            : JOB_WORDS.message.sentNext,
      );
      close();
    } catch (err) {
      toast.show(refusalText(err, JOB_WORDS.message.failed));
    }
  };

  const hint =
    mode === 'steer'
      ? JOB_WORDS.message.nowHint
      : mode === 'restart'
        ? JOB_WORDS.message.restartHint
        : JOB_WORDS.message.nextHint;

  const submitLabel =
    mode === 'steer'
      ? JOB_WORDS.message.now
      : mode === 'restart'
        ? JOB_WORDS.message.restart
        : JOB_WORDS.message.next;

  return (
    <form
      className={styles.message}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-job-message=""
    >
      <textarea
        ref={input}
        // biome-ignore lint/a11y/noAutofocus: the person pressed Message to type directly
        autoFocus
        className={styles.messageInput}
        rows={2}
        value={text}
        placeholder={JOB_WORDS.message.placeholder}
        aria-label={JOB_WORDS.message.open}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      {uploads.attachments.length > 0 && (
        <div className={styles.uploadChips}>
          {uploads.attachments.map((u) => (
            <span key={u.localId} className={styles.uploadChip} data-state={u.state}>
              <span className={styles.uploadName}>{u.name}</span>
              <button
                type="button"
                className={styles.uploadRemove}
                aria-label={JOB_WORDS.message.close}
                onClick={() => uploads.remove(u.localId)}
              >
                <Icon icon={X} size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className={styles.messageActions}>
        <input
          ref={fileInput}
          type="file"
          multiple
          className={styles.srOnly}
          onChange={(e) => {
            const files = e.target.files ? [...e.target.files] : [];
            if (files.length) uploads.pick(files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className={styles.attachBtn}
          aria-label={JOB_WORDS.message.attach}
          title={JOB_WORDS.message.attach}
          onClick={() => fileInput.current?.click()}
        >
          <Icon icon={Paperclip} size={14} />
        </button>
        <fieldset className={styles.modes}>
          <legend className={styles.srOnly}>{JOB_WORDS.message.open}</legend>
          {(['steer', 'queue', 'restart'] as const).map((m) => (
            <label key={m} className={styles.mode} data-on={mode === m ? '' : undefined}>
              <input
                type="radio"
                name={`job-mode-${handoffId}`}
                value={m}
                checked={mode === m}
                onChange={() => onModeChange(m)}
                className={styles.srOnly}
              />
              {m === 'steer'
                ? JOB_WORDS.message.now
                : m === 'restart'
                  ? JOB_WORDS.message.restart
                  : JOB_WORDS.message.next}
            </label>
          ))}
        </fieldset>
        <span className={styles.modeHint}>{hint}</span>
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          {JOB_WORDS.message.close}
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={!canSend}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function Receipt({ handoff }: { handoff: Handoff }) {
  const r = jobReceipt(handoff);
  if (!r) return null;
  return (
    <div className={styles.receipt} data-tone={r.tone} data-job-receipt="">
      <div className={styles.receiptHead}>
        <span className={styles.receiptMark} aria-hidden="true">
          {r.tone === 'bad' ? <Icon icon={X} size={12} /> : <Icon icon={Check} size={12} />}
        </span>
        <strong className={styles.receiptTitle}>{r.title}</strong>
      </div>
      {r.summary && <p className={styles.receiptSummary}>{r.summary}</p>}
      {r.lines.length > 0 && (
        <ul className={styles.receiptLines}>
          {r.lines.map((l) => (
            <li
              key={l.key}
              data-tone={l.tone ?? undefined}
              className={l.key === 'model' ? styles.mono : undefined}
            >
              {l.url ? (
                <a href={l.url} target="_blank" rel="noopener noreferrer">
                  {l.text}
                </a>
              ) : (
                l.text
              )}
            </li>
          ))}
        </ul>
      )}
      {r.screenshot && (
        <img
          className={styles.shot}
          src={r.screenshot.url}
          alt={r.screenshot.alt || JOB_WORDS.receipt.screenshot}
        />
      )}
      {/* A new run's answer starts folded again. */}
      <Answer key={`${handoff.id}:${handoff.endedAt}`} handoff={handoff} />
    </div>
  );
}

/**
 * T3 Code's whole answer, folded under the receipt until the person opens it, as a council member's on its row: read in
 * the thread, with a link to T3 Code when the thread keeps only its start.
 */
function Answer({ handoff }: { handoff: Handoff }) {
  const answer = jobAnswer(handoff);
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!answer) return null;
  return (
    <div className={styles.answerPart} data-job-answer={open ? 'open' : 'folded'}>
      <button
        type="button"
        className={styles.answerToggle}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? JOB_WORDS.answer.hide : JOB_WORDS.answer.read}
      </button>
      {open && (
        <div id={id} className={styles.answer}>
          <RichText text={answer.text} className={styles.answerText} />
          {answer.cut && answer.url && (
            <a className={styles.answerRest} href={answer.url} target="_blank" rel="noopener noreferrer">
              {JOB_WORDS.answer.rest}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
