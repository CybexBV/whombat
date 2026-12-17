/** A file of the accountant's in a list: its name, what it is, its source and state (Whombat finance.md). */
import type { FinanceAccountantFile } from '@whombat/core';
import { cx } from '../../components/cx';
import css from './Accountant.module.css';
import { accountantFormat, fileLine, readStateTone } from './accountantWords';
import type { FinanceFormat } from './format';
import { Chevron, fin, StatusChip } from './parts';

/** A file's source and reading state, as chips. */
export function FileChips({ file, fmt }: { file: FinanceAccountantFile; fmt: FinanceFormat }) {
  const { t } = fmt;
  return (
    <span className={css.chips}>
      {file.supersededBy ? <StatusChip tone="plain">{t('fin.acd.superseded')}</StatusChip> : null}
      {file.readSource && file.readState === 'read' ? (
        <span
          className={cx(fin.src, file.readSource === 'ai' && fin.srcAi)}
          title={t(`fin.acd.srcTitle.${file.readSource}`)}
          data-read-source={file.readSource}
        >
          {t(`fin.acd.src.${file.readSource}`)}
        </span>
      ) : null}
      <StatusChip tone={readStateTone(file.readState)}>{t(`fin.acd.state.${file.readState}`)}</StatusChip>
    </span>
  );
}

/** A file in a list: its name, what it is, and its state; opens its page. */
export function FileButton({
  file,
  fmt,
  onOpen,
  flat = false,
  role = false,
}: {
  file: FinanceAccountantFile;
  fmt: FinanceFormat;
  onOpen: (fileId: string) => void;
  /** Not under a filing: without the indent. */
  flat?: boolean;
  /** Say its part in its filing first, where that says more than what it is (a copy, an attachment). */
  role?: boolean;
}) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  // Only a copy's or an attachment's part says more than what the file is.
  const part =
    role && (file.role === 'copy' || file.role === 'attachment') ? t(`fin.acd.role.${file.role}`) : null;
  const line = [part, fileLine(file, words)].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      className={cx(css.fileRow, flat && css.flat, file.supersededBy && css.struck)}
      onClick={() => onOpen(file.id)}
      data-accountant-file={file.id}
    >
      <span className={css.fileText}>
        <b>{file.name}</b>
        <small>{line}</small>
      </span>
      <FileChips file={file} fmt={fmt} />
      <Chevron />
    </button>
  );
}
