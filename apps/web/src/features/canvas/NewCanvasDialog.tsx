import { useQueryClient } from '@tanstack/react-query';
import { ApiError, type CommitResult, problemText } from '@whombat/client';
import { licenceRefusalText } from '@whombat/client/managed';
import { queryKeys } from '@whombat/client/query';
import { useApiMutation, useTheAgent } from '@whombat/client/react';
import { api, type Canvas } from '@whombat/core';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import styles from './NewCanvasDialog.module.css';
import { liveT } from '../../i18n/live';

/** Longest canvas title (`canvases.create`). */
export const CANVAS_TITLE_MAX = 160;

export interface NewCanvasDialogProps {
  burrow: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The new canvas (the list opens it). */
  onCreated: (canvas: Canvas) => void;
}

/**
 * “New canvas” (docs/decisions/essentials-messages.md AP-449): a title (no channel to file it under: one-agent.md
 * OA-04). `canvases.create`, then the canvas opens.
 */
export function NewCanvasDialog({ burrow, open, onOpenChange, onCreated }: NewCanvasDialogProps) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} width="md">
      {open && <NewCanvasForm burrow={burrow} onClose={() => onOpenChange(false)} onCreated={onCreated} />}
    </Modal>
  );
}

function NewCanvasForm({
  burrow,
  onClose,
  onCreated,
}: {
  burrow: string;
  onClose: () => void;
  onCreated: (canvas: Canvas) => void;
}) {
  const { t } = useWebI18n();
  const ids = useId();
  const qc = useQueryClient();
  const { words } = useTheAgent(burrow);
  const create = useApiMutation(api.canvases.create);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const trimmed = title.trim();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || create.isPending) return;
    setError(null);
    try {
      const result = await create.mutateAsync({
        params: { burrow },
        body: { title: trimmed },
      });
      if (result.status !== 'ok') return setError(outcomeText(result));
      void qc.invalidateQueries({ queryKey: queryKeys.scope('canvases.list') });
      onClose();
      onCreated(result.data.canvas);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <div className={styles.heading}>
        <SectionLabel tone="mut">{t('canvas.newKicker')}</SectionLabel>
        <ModalTitle className={styles.title}>{t('canvas.startTitle')}</ModalTitle>
        <ModalDescription className={styles.description}>
          A shared document people and {words.name} write in together. It opens as soon as it’s made.
        </ModalDescription>
      </div>
      <div className={styles.field}>
        <SectionLabel as="label" htmlFor={`${ids}-title`}>
          TITLE
        </SectionLabel>
        <Input
          id={`${ids}-title`}
          size="md"
          value={title}
          placeholder={t('canvas.titlePlaceholder')}
          maxLength={CANVAS_TITLE_MAX}
          autoComplete="off"
          aria-describedby={error ? `${ids}-error` : undefined}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      {error && (
        <p id={`${ids}-error`} className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <ModalClose asChild>
          <Button variant="secondary" size="xl">
            Cancel
          </Button>
        </ModalClose>
        <Button type="submit" variant="primary" size="xl" padX={20} disabled={!trimmed || create.isPending}>
          {create.isPending ? t('canvas.creating') : t('canvas.create')}
        </Button>
      </div>
    </form>
  );
}

function outcomeText(result: Exclude<CommitResult<unknown>, { status: 'ok' }>): string {
  if (result.status === 'pending_approval') return liveT('messages.needsApprovalAsked');
  return liveT('messages.blockedKey', { key: result.keyNeeded.label });
}

function errorText(err: unknown): string {
  const licence = licenceRefusalText(err, currentLocale());
  if (licence) return licence;
  if (err instanceof ApiError) {
    if (err.status === 403) return liveT('actionText.canvas.notAllowed');
    return problemText(err, liveT('actionText.canvas.createFailed'), currentLocale());
  }
  return liveT('actionText.canvas.createFailed');
}
