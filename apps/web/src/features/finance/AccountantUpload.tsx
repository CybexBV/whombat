/**
 * Adding the accountant's documents (Whombat finance.md, “The accountant's documents”): drop or choose one file, several,
 * or a ZIP from their portal. A file is read into its business by the box; a ZIP is held apart, nothing of it kept, until
 * the owner reviews it, so adding one opens its review. The box lists the ZIPs it is still reading, reviewing or adding
 * (`reviews` in the documents' list), so one sent from any device shows. This device also remembers the ones it sent,
 * so a ZIP shows at once, before the list catches up, until its review is over (added, dropped, refused or expired).
 */
import {
  ACCOUNTANT_UPLOAD_ACCEPT,
  accountantUploadMax,
  batchOver,
  financeRefusal,
} from '@whombat/client/finance';
import { useAccountantUpload, useFinanceAccountantBatch } from '@whombat/client/finance/accountant-react';
import { financeFileSource } from '@whombat/client/finance/photo';
import { FINANCE_ACCOUNTANT_ZIP_MAX_BYTES, FINANCE_DOCUMENT_MAX_BYTES } from '@whombat/core';
import { Plus, Upload } from 'lucide-react';
import { type DragEvent, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './Accountant.module.css';
import type { FinanceFormat } from './format';
import { fin, Notice, useRefusalWords } from './parts';

interface UploadState {
  key: string;
  name: string;
  pct: number;
  state: 'sending' | 'done' | 'duplicate' | 'zip' | 'failed';
  why?: string;
}

/** A ZIP this device sent for review: its review's id and its name. */
export interface WaitingZip {
  id: string;
  name: string;
}

const ZIPS_KEY = 'whombat:finance:accountant-zips:';
/** The most ZIPs remembered: older ones have long expired. */
const ZIPS_MAX = 20;

/** The ZIPs this device sent to a box for review. Storage may be off or full: then nothing is remembered. */
export function readWaitingZips(burrow: string): WaitingZip[] {
  try {
    const raw = window.localStorage.getItem(ZIPS_KEY + burrow);
    const list: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list.filter(
      (z): z is WaitingZip =>
        !!z && typeof z === 'object' && typeof z.id === 'string' && typeof z.name === 'string',
    );
  } catch {
    return [];
  }
}

function writeWaitingZips(burrow: string, list: readonly WaitingZip[]) {
  try {
    window.localStorage.setItem(ZIPS_KEY + burrow, JSON.stringify(list.slice(-ZIPS_MAX)));
  } catch {
    // Remembering a ZIP is a convenience; the review itself is on the box.
  }
}

/** The remembered ZIPs, with a way to add and forget one. */
export function useWaitingZips(burrow: string) {
  const [zips, setZips] = useState<WaitingZip[]>(() => readWaitingZips(burrow));
  useEffect(() => setZips(readWaitingZips(burrow)), [burrow]);
  return {
    zips,
    remember: (zip: WaitingZip) =>
      setZips((list) => {
        const next = [...list.filter((z) => z.id !== zip.id), zip];
        writeWaitingZips(burrow, next);
        return next;
      }),
    forget: (id: string) =>
      setZips((list) => {
        const next = list.filter((z) => z.id !== id);
        writeWaitingZips(burrow, next);
        return next;
      }),
  };
}

/** Drop the accountant's files here, or choose them: each goes to the box, a ZIP to its review. */
export function AccountantDrop({
  burrow,
  administrationId,
  fmt,
  onZip,
}: {
  burrow: string;
  administrationId: string;
  fmt: FinanceFormat;
  /** A ZIP is in, held for review: open its review. */
  onZip: (zip: WaitingZip) => void;
}) {
  const { t } = fmt;
  const { upload } = useAccountantUpload(burrow);
  const refusal = useRefusalWords();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [uploads, setUploads] = useState<UploadState[]>([]);
  const id = useId();

  const set = (key: string, patch: Partial<UploadState>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...patch } : u)));

  const send = (files: readonly File[]) => {
    for (const file of files) {
      const key = `${id}-${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`;
      setUploads((list) => [...list, { key, name: file.name, pct: 0, state: 'sending' }]);
      const max = accountantUploadMax(file);
      if (file.size > max) {
        set(key, { state: 'failed', why: t('fin.acd.up.tooLarge', { size: fmt.size(max) }) });
        continue;
      }
      financeFileSource(file)
        .then((source) =>
          upload(source, {
            administrationId,
            onProgress: (p) => set(key, { pct: p.total ? Math.round((p.sent / p.total) * 100) : 0 }),
          }),
        )
        .then(
          (done) => {
            if (done.kind === 'zip') {
              set(key, { state: 'zip', pct: 100 });
              // The box names the review in its answer or its reservation; without either there is nothing to open.
              if (done.batchId) onZip({ id: done.batchId, name: file.name });
            } else {
              set(key, { state: done.duplicate ? 'duplicate' : 'done', pct: 100 });
            }
          },
          (error) => set(key, { state: 'failed', why: refusal(error) }),
        );
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    send([...e.dataTransfer.files]);
  };

  return (
    <>
      <section
        className={cx(fin.drop, over && fin.dropOver)}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        aria-label={t('fin.acd.drop')}
        data-accountant-drop=""
      >
        <Icon icon={Upload} size={22} />
        <div>
          <b>{over ? t('fin.acd.dropping') : t('fin.acd.drop')}</b>
          <small>
            {t('fin.acd.dropLine', {
              size: fmt.size(FINANCE_DOCUMENT_MAX_BYTES),
              zip: fmt.size(FINANCE_ACCOUNTANT_ZIP_MAX_BYTES),
            })}
          </small>
        </div>
        <button type="button" className={fin.btn} onClick={() => input.current?.click()}>
          <Icon icon={Plus} size={16} />
          {t('fin.acd.add')}
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCOUNTANT_UPLOAD_ACCEPT}
          className={fin.hiddenInput}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            send([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </section>
      {uploads.length ? (
        <ul className={fin.uploads} aria-live="polite">
          {uploads.map((u) => (
            <li key={u.key} className={u.state === 'failed' ? fin.bad : undefined} data-upload={u.state}>
              <span>
                {u.state === 'sending'
                  ? t('fin.acd.up.sending', { name: u.name, pct: u.pct })
                  : u.state === 'done'
                    ? t('fin.acd.up.done', { name: u.name })
                    : u.state === 'duplicate'
                      ? t('fin.acd.up.duplicate', { name: u.name })
                      : u.state === 'zip'
                        ? t('fin.acd.up.zip', { name: u.name })
                        : t('fin.acd.up.failed', { name: u.name, why: u.why ?? '' })}
              </span>
              {u.state !== 'sending' ? (
                <button
                  type="button"
                  className={fin.linkish}
                  onClick={() => setUploads((list) => list.filter((x) => x.key !== u.key))}
                >
                  {t('fin.up.dismiss')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/**
 * A ZIP that isn't done with yet: being read, waiting for review (with a way to it) or being added. Forgotten once its
 * review is over, or the box no longer has it.
 */
export function WaitingZipNote({
  burrow,
  zip,
  fmt,
  onReview,
  onGone,
}: {
  burrow: string;
  zip: WaitingZip;
  fmt: FinanceFormat;
  onReview: () => void;
  onGone: () => void;
}) {
  const { t } = fmt;
  const read = useFinanceAccountantBatch(burrow, zip.id);
  const status = read.data?.batch.status;
  // A read that fails for a moment keeps it; only the box saying it has no such ZIP lets it go.
  const gone = financeRefusal(read.error)?.status === 404;
  const over = gone || (status !== undefined && batchOver(status));
  useEffect(() => {
    if (over) onGone();
  }, [over, onGone]);
  if (status !== 'reading' && status !== 'review' && status !== 'adding') return null;
  const name = read.data?.batch.name ?? zip.name;
  return (
    <Notice>
      <span className={css.noteRow} data-accountant-zip-waits={zip.id} data-batch-status={status}>
        <span>
          {status === 'reading'
            ? t('fin.acd.zipReading', { name })
            : status === 'adding'
              ? t('fin.acd.zipAdding', { name })
              : t('fin.acd.zipWaits', { name })}
        </span>
        {status === 'review' ? (
          <button type="button" className={cx(fin.btn, fin.small)} onClick={onReview}>
            {t('fin.acd.review')}
          </button>
        ) : null}
      </span>
    </Notice>
  );
}
