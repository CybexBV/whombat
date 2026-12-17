/**
 * One folder on the Pixel, Download/Whombat: what is in it, a copy of a file to this computer, and a file from this
 * computer into it after the owner confirms. Nothing outside that folder, nothing is deleted or replaced; the engine
 * checks the lock, the line and the page's facts before and after every transfer, and the page is kept current while
 * one runs.
 */
import { formatClock, formatDate } from '@whombat/core/text';
import { Download, FileUp, RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { useWebI18n } from '../../../i18n/provider';
import { saveBlob } from '../../../lib/saveBlob';
import { ConfirmDialog } from '../parts';
import { ErrorNote, Note, PrivateTag, Progress, ToolHead, Working } from './bits';
import type { PixelFileEntry, PixelFileListResult } from './maintenance';
import { sizeOf } from './model';
import styles from './Pixel.module.css';
import type { ToolProps } from './toolProps';
import { useReadOnOpen } from './usePixelSession';

/** Words for the engine's own reasons a name is refused. */
const NAME_WORDS = {
  empty: 'px.files.name.empty',
  too_long: 'px.files.name.long',
  traversal: 'px.files.name.chars',
  hidden_or_dotfile: 'px.files.name.hidden',
  invalid_characters: 'px.files.name.chars',
  reserved_name: 'px.files.name.reserved',
} as const;

type Done = { kind: 'uploaded' | 'downloaded'; name: string };

export function FilesTool({ ctl, engine, timeZone }: ToolProps) {
  const { t, tag } = useWebI18n();
  const [list, setList] = useState<PixelFileListResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const task = ctl.task;

  const load = async () => {
    setError(null);
    try {
      const r = await ctl.run('files_list', (session, signal) => session.maintenance.listFiles({ signal }));
      setList(r);
    } catch (e) {
      setError(e);
    }
  };

  const waiting = useReadOnOpen(ctl, 'files_list', () => void load());

  const download = async (entry: PixelFileEntry) => {
    setError(null);
    setDone(null);
    setMoving(entry.name);
    try {
      const file = await ctl.run('download', (session, signal, progress) =>
        session.maintenance.downloadFile({
          name: entry.name,
          signal,
          onProgress: (p) => progress(p.transferredBytes, p.totalBytes),
        }),
      );
      // Straight to the owner's own downloads; the bytes leave this view's memory with it.
      saveBlob(new Blob([file.bytes as BlobPart]), file.name);
      file.bytes.fill(0);
      setDone({ kind: 'downloaded', name: file.name });
    } catch (e) {
      setError(e);
    } finally {
      setMoving(null);
    }
  };

  const choose = (file: File | null) => {
    setNameError(null);
    setDone(null);
    setError(null);
    if (!file) return;
    const v = engine.validateFileName(file.name);
    if (!v.ok) {
      setNameError(t(NAME_WORDS[v.reason as keyof typeof NAME_WORDS] ?? 'px.files.name.chars'));
      return;
    }
    if (file.size > engine.limits.fileBytes) {
      setNameError(t('px.files.err.tooLarge'));
      return;
    }
    setPicked(file);
  };

  const upload = async () => {
    const file = picked;
    if (!file) return;
    setPicked(null);
    setError(null);
    const v = engine.validateFileName(file.name);
    if (!v.ok) return;
    setMoving(v.name);
    try {
      await ctl.run('upload', (session, signal, progress) =>
        session.maintenance.uploadFile({
          name: v.name,
          data: file,
          confirmed: true,
          signal,
          onProgress: (p) => progress(p.transferredBytes, p.totalBytes),
        }),
      );
      setDone({ kind: 'uploaded', name: v.name });
      setMoving(null);
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setMoving(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const transfer = task && (task.kind === 'upload' || task.kind === 'download') ? task : null;
  const maxSize = sizeOf(engine.limits.fileBytes, tag) ?? '';

  return (
    <section className={styles.tool} aria-labelledby="px-files-title" data-private="">
      <ToolHead
        id="px-files-title"
        title={t('px.files.title')}
        meta={
          <>
            <span className={styles.mono}>Download/Whombat</span> · <PrivateTag />
          </>
        }
      >
        <Button
          size="sm"
          iconStart={<Icon icon={RefreshCw} size={14} />}
          onClick={() => void load()}
          disabled={!!task}
        >
          {t('px.readAgain')}
        </Button>
      </ToolHead>

      <div className={styles.uploadRow}>
        <input
          ref={inputRef}
          id="px-upload"
          type="file"
          className={styles.srOnly}
          onChange={(e) => choose(e.target.files?.[0] ?? null)}
          disabled={!!task}
        />
        <Button
          iconStart={<Icon icon={FileUp} size={15} />}
          onClick={() => inputRef.current?.click()}
          disabled={!!task}
        >
          {t('px.files.choose')}
        </Button>
        <span className={styles.quietInline}>{t('px.files.limit', { size: maxSize })}</span>
      </div>
      {nameError ? <Note tone="bad">{nameError}</Note> : null}

      {transfer ? (
        <div className={styles.transfer}>
          <div className={styles.transferTop}>
            <span>
              {transfer.kind === 'upload'
                ? t('px.files.uploading', { name: moving ?? '' })
                : t('px.files.downloading', { name: moving ?? '' })}
            </span>
            <Button size="sm" variant="ghost" onClick={ctl.cancelTask}>
              {t('px.cancel')}
            </Button>
          </div>
          <Progress
            done={transfer.progress?.done ?? 0}
            total={transfer.progress?.total ?? 1}
            label={t('px.files.progress')}
          />
        </div>
      ) : null}
      {task?.kind === 'files_list' || (waiting && !list) ? <Working>{t('px.files.reading')}</Working> : null}
      <ErrorNote error={error} />
      {done ? (
        <Note tone="ok">
          {done.kind === 'uploaded'
            ? t('px.files.uploaded', { name: done.name })
            : t('px.files.downloaded', { name: done.name })}
        </Note>
      ) : null}

      {list ? (
        list.exists && list.entries.length ? (
          <ul className={styles.fileList}>
            {list.entries.map((f) => (
              <li key={f.name} className={styles.fileRow}>
                <div className={styles.fileName}>
                  <b>{f.name}</b>
                  <small>
                    {sizeOf(f.sizeBytes, tag)} · {formatDate(f.mtimeMs, timeZone, {}, tag)}{' '}
                    {formatClock(f.mtimeMs, timeZone)}
                  </small>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  iconStart={<Icon icon={Download} size={14} />}
                  onClick={() => void download(f)}
                  disabled={!!task || f.exceedsSizeLimit}
                  aria-label={t('px.files.downloadName', { name: f.name })}
                >
                  {t('px.files.download')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.quiet}>{list.exists ? t('px.files.empty') : t('px.files.noFolder')}</p>
        )
      ) : null}
      {list?.truncated || (list?.skippedCount ?? 0) > 0 ? (
        <p className={styles.quiet}>{t('px.files.some', { shown: list?.entries.length ?? 0 })}</p>
      ) : null}

      <ConfirmDialog
        open={!!picked}
        title={t('px.files.confirmTitle', { name: picked?.name ?? '' })}
        body={t('px.files.confirmBody', { size: sizeOf(picked?.size ?? 0, tag) ?? '' })}
        confirm={t('px.files.confirm')}
        onConfirm={() => void upload()}
        onClose={() => {
          setPicked(null);
          if (inputRef.current) inputRef.current.value = '';
        }}
      />
    </section>
  );
}
