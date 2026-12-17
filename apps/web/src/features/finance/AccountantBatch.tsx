/**
 * A ZIP from the accountant's portal, under review (Whombat finance.md, “The accountant's documents”): nothing of it is
 * kept until the owner presses Add. Each folder shows the business it seems to be and what that stands on (a VAT, RSIN
 * or KVK number in its files, or only its name), with a choice of business and whether to add it; a person's own
 * folder is left out and says so. Each file shows what it seems to be, its period, whether it is here already and its
 * problems, and can be left out on its own; one that can't be added (here already, unsafe, too large, a second copy, or
 * not read at all) can't be ticked. Save keeps the choices for later, Add adds the chosen files, Drop keeps nothing;
 * each carries the version the owner saw.
 */
import {
  type BatchChoices,
  batchChoicesChanged,
  batchCounts,
  batchDecideBody,
  entryAddable,
  entryChoice,
  entryName,
  folderChoice,
  folderEntries,
  NO_BATCH_CHOICES,
} from '@whombat/client/finance';
import {
  useFinanceAccountantBatch,
  useFinanceAccountantBatchDecide,
} from '@whombat/client/finance/accountant-react';
import {
  type AccountantBatchFolder,
  FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES,
  FINANCE_ACCOUNTANT_ZIP_MAX_UNPACKED,
  type FinanceAccountantBatch,
  type FinanceAdministration,
} from '@whombat/core';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './Accountant.module.css';
import { accountantFormat, kindWords, periodWords } from './accountantWords';
import type { FinanceFormat } from './format';
import { BusinessSelect, EmptyCard, FinanceModal, fin, Notice, Refusal, StatusChip } from './parts';

export function AccountantBatchReview({
  burrow,
  admins,
  batchId,
  fmt,
  onBack,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  batchId: string;
  fmt: FinanceFormat;
  onBack: () => void;
}) {
  const { t, tp } = fmt;
  const read = useFinanceAccountantBatch(burrow, batchId);
  const decide = useFinanceAccountantBatchDecide(burrow);
  const [choices, setChoices] = useState<BatchChoices>(NO_BATCH_CHOICES);
  // The box's answer to a press, until the read catches up: the choices it saved show at once.
  const [answer, setAnswer] = useState<FinanceAccountantBatch | null>(null);
  const [saved, setSaved] = useState(false);
  const [dropping, setDropping] = useState(false);
  const back = (
    <button type="button" className={fin.back} onClick={onBack} data-accountant-back="">
      <Icon icon={ChevronLeft} size={16} />
      {t('fin.acd.back')}
    </button>
  );
  const toList = (
    <button type="button" className={cx(fin.btn, fin.small)} onClick={onBack}>
      {t('fin.acd.b.toList')}
    </button>
  );
  if (read.error && !read.data)
    return (
      <div>
        {back}
        <EmptyCard title={t('fin.acd.b.gone')}>{toList}</EmptyCard>
      </div>
    );
  if (!read.data) return <div>{back}</div>;
  const fresh = read.data.batch;
  const batch = answer && answer.version > fresh.version ? answer : fresh;
  const counts = batchCounts(batch, choices);
  const changed = batchChoicesChanged(batch, choices);
  const press = (decision: 'save' | 'add' | 'drop') => {
    setSaved(false);
    decide.mutate(
      { params: { batchId: batch.id }, body: batchDecideBody(batch, choices, decision) },
      {
        onSuccess: (res) => {
          setAnswer(res.batch);
          setChoices(NO_BATCH_CHOICES);
          setDropping(false);
          if (decision === 'save') setSaved(true);
        },
      },
    );
  };
  const setFolder = (
    folder: AccountantBatchFolder,
    next: { administrationId: string | null; include: boolean },
  ) => setChoices((c) => ({ ...c, folders: { ...c.folders, [folder.key]: next } }));
  const setEntry = (path: string, include: boolean) =>
    setChoices((c) => ({ ...c, entries: { ...c.entries, [path]: include } }));
  const review = batch.status === 'review';
  const sub = [
    batch.name,
    fmt.size(batch.size),
    review ? t('fin.acd.b.until', { date: fmt.day(batch.expiresAt.slice(0, 10)) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div data-accountant-batch={batch.id} data-batch-status={batch.status}>
      {back}
      <div className={fin.top}>
        <h1 className={cx(fin.title, fin.titleSmall)}>{t('fin.acd.b.title')}</h1>
        {review ? (
          <div className={fin.acts}>
            <button
              type="button"
              className={fin.btn}
              onClick={() => setDropping(true)}
              data-batch-press="drop"
            >
              {t('fin.acd.b.drop')}
            </button>
            <button
              type="button"
              className={fin.btn}
              disabled={!changed || decide.isPending}
              onClick={() => press('save')}
              data-batch-press="save"
            >
              {t('fin.acd.b.save')}
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              disabled={counts.adds === 0 || decide.isPending}
              onClick={() => press('add')}
              data-batch-press="add"
            >
              {counts.adds ? tp('fin.acd.b.add', counts.adds) : t('fin.acd.b.addNone')}
            </button>
          </div>
        ) : null}
      </div>
      <p className={fin.sub}>{sub}</p>
      <div className={fin.body}>
        {review ? <p className={fin.txt}>{t('fin.acd.b.line')}</p> : null}
        <BatchState batch={batch} fmt={fmt} toList={toList} />
        {!dropping ? <Refusal error={decide.error} /> : null}
        {saved && !changed ? (
          <p className={fin.stateLine} role="status">
            {t('fin.acd.b.saved')}
          </p>
        ) : null}
        {review ? (
          <>
            <p className={css.counts} data-batch-counts={`${counts.adds}/${counts.known}/${counts.leftOut}`}>
              <span>
                <b>{tp('fin.acd.b.files', counts.files)}</b>
              </span>
              <span>{tp('fin.acd.b.adds', counts.adds)}</span>
              {counts.known ? <span>{tp('fin.acd.b.known', counts.known)}</span> : null}
              <span>{tp('fin.acd.b.leftOut', counts.leftOut)}</span>
            </p>
            {batch.folders.map((folder) => (
              <FolderCard
                key={folder.key}
                batch={batch}
                folder={folder}
                admins={admins}
                choices={choices}
                fmt={fmt}
                onFolder={(next) => setFolder(folder, next)}
                onEntry={setEntry}
              />
            ))}
          </>
        ) : null}
      </div>
      {dropping ? (
        <FinanceModal title={t('fin.acd.b.dropTitle')} onClose={() => setDropping(false)}>
          <form
            className={fin.modalBody}
            onSubmit={(e) => {
              e.preventDefault();
              press('drop');
            }}
          >
            <p className={fin.txt}>{t('fin.acd.b.dropLine')}</p>
            <Refusal error={decide.error} />
            <div className={fin.modalActions}>
              <button type="button" className={fin.btn} onClick={() => setDropping(false)}>
                {t('fin.cancel')}
              </button>
              <button type="submit" className={cx(fin.btn, fin.primary)} disabled={decide.isPending}>
                {t('fin.acd.b.drop')}
              </button>
            </div>
          </form>
        </FinanceModal>
      ) : null}
    </div>
  );
}

/** What became of the ZIP, when it isn't waiting for the owner. */
function BatchState({
  batch,
  fmt,
  toList,
}: {
  batch: FinanceAccountantBatch;
  fmt: FinanceFormat;
  toList: ReactNode;
}) {
  const { t, tp } = fmt;
  const withList = (text: string, warn = false) => (
    <Notice warn={warn}>
      <span className={css.noteRow}>
        <span>{text}</span>
        {toList}
      </span>
    </Notice>
  );
  switch (batch.status) {
    case 'review':
      return null;
    case 'reading':
      return <Notice>{t('fin.acd.b.reading')}</Notice>;
    case 'adding':
      return <Notice>{tp('fin.acd.b.adding', batch.counts.included)}</Notice>;
    case 'added':
      return withList(tp('fin.acd.b.added', batch.counts.added));
    case 'dropped':
      return withList(t('fin.acd.b.dropped'));
    case 'expired':
      return withList(t('fin.acd.b.expired'), true);
    case 'refused': {
      const problem = batch.problem;
      const why = problem
        ? t(`fin.acd.b.problem.${problem.code}`, {
            max:
              problem.code === 'too_many_files'
                ? fmt.count(FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES)
                : fmt.size(FINANCE_ACCOUNTANT_ZIP_MAX_UNPACKED),
          })
        : '';
      const at = problem?.at ? t('fin.acd.b.problemAt', { at: problem.at }) : '';
      return withList([t('fin.acd.b.refused'), why, at].filter(Boolean).join(' '), true);
    }
  }
}

/** One folder of the ZIP: its business, whether it goes in, and its files. */
function FolderCard({
  batch,
  folder,
  admins,
  choices,
  fmt,
  onFolder,
  onEntry,
}: {
  batch: FinanceAccountantBatch;
  folder: AccountantBatchFolder;
  admins: readonly FinanceAdministration[];
  choices: BatchChoices;
  fmt: FinanceFormat;
  onFolder: (next: { administrationId: string | null; include: boolean }) => void;
  onEntry: (path: string, include: boolean) => void;
}) {
  const { t, tp } = fmt;
  const words = accountantFormat(fmt);
  const [open, setOpen] = useState(false);
  const choice = folderChoice(folder, choices);
  const entries = folderEntries(batch, folder.key);
  const label = folder.label || folder.key;
  const matched = folder.matchedBy ? t(`fin.acd.b.matched.${folder.matchedBy}`) : t('fin.acd.b.matched.none');
  const line = [
    tp('fin.acd.b.files', folder.files),
    folder.years.length ? [...folder.years].sort((a, b) => a - b).join(', ') : null,
    folder.privatePerson ? null : matched,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section
      className={fin.card}
      data-batch-folder={folder.key}
      data-private={folder.privatePerson ? '' : undefined}
      data-included={choice.include ? '' : undefined}
    >
      <div className={cx(fin.ch, css.folderHead)}>
        <div>
          <h3>{label}</h3>
          <small>{line}</small>
        </div>
        <div className={css.folderPick}>
          <BusinessSelect
            admins={admins}
            value={choice.administrationId ?? undefined}
            allLabel={t('fin.acd.b.leaveOut')}
            label={t('fin.acd.b.business', { folder: label })}
            onChange={(id) => onFolder({ administrationId: id ?? null, include: !!id })}
          />
          <label className={css.check}>
            <input
              type="checkbox"
              checked={choice.include}
              disabled={!choice.administrationId}
              onChange={(e) =>
                onFolder({ administrationId: choice.administrationId, include: e.target.checked })
              }
              data-batch-folder-in={folder.key}
            />
            {t('fin.acd.b.folderIn', { folder: label })}
          </label>
        </div>
      </div>
      {folder.privatePerson ? (
        <div className={css.folderNote} data-batch-private="">
          <StatusChip tone="warn">{t('fin.acd.b.private')}</StatusChip>
          <span>{t('fin.acd.b.privateLine')}</span>
        </div>
      ) : null}
      {folder.matchedBy === 'name' && !folder.privatePerson ? (
        <div className={css.folderNote}>
          <StatusChip tone="warn">{matched}</StatusChip>
        </div>
      ) : null}
      {folder.conflicts ? (
        <div className={css.folderNote}>
          <StatusChip tone="warn">{tp('fin.acd.b.conflicts', folder.conflicts)}</StatusChip>
        </div>
      ) : null}
      {entries.length ? (
        <div className={css.away}>
          <button
            type="button"
            className={css.toggle}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            data-batch-files={folder.key}
          >
            <Icon icon={ChevronRight} size={14} />
            {open ? t('fin.acd.b.hideFiles') : tp('fin.acd.b.showFiles', entries.length)}
          </button>
        </div>
      ) : null}
      {open ? (
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th>
                  <span className={fin.srOnly}>{t('fin.acd.b.folderIn', { folder: label })}</span>
                </th>
                <th>{t('fin.acd.b.col.file')}</th>
                <th>{t('fin.acd.b.col.kind')}</th>
                <th>{t('fin.acd.b.col.period')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const addable = entryAddable(e);
                const own = addable && entryChoice(e, choices);
                const name = entryName(e.path);
                const goes = choice.include && own;
                return (
                  <tr key={e.path} className={goes ? undefined : css.left} data-batch-entry={e.path}>
                    <td className={fin.code}>
                      <label className={css.check}>
                        <input
                          type="checkbox"
                          checked={own}
                          disabled={!choice.include || !addable}
                          onChange={(ev) => onEntry(e.path, ev.target.checked)}
                          aria-label={t('fin.acd.b.fileIn', { name })}
                        />
                      </label>
                    </td>
                    <td className={css.pathCell}>
                      {name}
                      {name !== e.path ? <small>{e.path}</small> : null}
                    </td>
                    <td>{kindWords(e.kind, words)}</td>
                    <td>
                      {periodWords({ periodKey: null, fiscalYear: null, period: e.period }, words) ||
                        t('fin.none')}
                    </td>
                    <td className={fin.right}>
                      <span className={css.chips}>
                        {e.known ? <StatusChip tone="off">{t('fin.acd.b.isKnown')}</StatusChip> : null}
                        {e.problems.map((p, i) => (
                          <StatusChip key={`${p.code}:${p.at ?? i}`} tone="warn">
                            {t(`fin.acd.problem.${p.code}`)}
                          </StatusChip>
                        ))}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
