/**
 * Reports → For your accountant → From your accountant (Whombat finance.md, “The accountant's documents”): a business's
 * documents from its accountant per fiscal year, each filing with its versions, copies, approvals and receipts, the
 * files not sorted yet, what Finance found comparing them with the books, and adding more. The address keeps where the
 * owner is (`?year=`, `?file=` for one file's page, `?batch=` for a ZIP's review), so a reload or a link lands there.
 *
 * Files waiting for their business are counted here, never shown with their content: the owner chooses their business
 * in a dialog that lists their names, each opening its own page or removed from there. Files that need AI say so, with
 * the way to switch it on in Settings.
 */

import { Link } from '@tanstack/react-router';
import {
  accountantFiles,
  accountantYears,
  businessesFor,
  canReadWithAi,
  groupMain,
  groupOthers,
  isOwnPapers,
  sortFindings,
} from '@whombat/client/finance';
import {
  useFinanceAccountant,
  useFinanceAccountantFileAct,
  useFinanceAccountantHeld,
} from '@whombat/client/finance/accountant-react';
import { useFinanceAiReadingModels } from '@whombat/client/finance/react';
import type { FinanceAccountantFile, FinanceAccountantGroup, FinanceAdministration } from '@whombat/core';
import { ChevronRight, FileText } from 'lucide-react';
import { useCallback, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './Accountant.module.css';
import { AccountantBatchReview } from './AccountantBatch';
import { AccountantFilePage, Confirm } from './AccountantFile';
import { AccountantFindingsCard } from './AccountantFindings';
import { FileButton, FileChips } from './AccountantParts';
import { AccountantDrop, useWaitingZips, WaitingZipNote } from './AccountantUpload';
import { accountantFormat, fileLine, groupTitle } from './accountantWords';
import { selectedAiModel, whereLineSpec } from './aiReadingModel';
import type { FinanceFormat } from './format';
import {
  BusinessSelect,
  EmptyCard,
  FinanceModal,
  fin,
  Notice,
  PlainSelect,
  Refusal,
  useRefusalWords,
} from './parts';
import type { FinanceSearch } from './search';

type Props = {
  burrow: string;
  admins: FinanceAdministration[];
  admin: FinanceAdministration;
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  fmt: FinanceFormat;
};

export function AccountantDocuments(props: Props) {
  const { burrow, admins, search, onSearch, fmt } = props;
  const toList = () => onSearch({ ...search, file: undefined, batch: undefined });
  const openFile = (fileId: string) => onSearch({ ...search, file: fileId, batch: undefined });
  if (search.file)
    return (
      <AccountantFilePage
        key={search.file}
        burrow={burrow}
        admins={admins}
        fileId={search.file}
        fmt={fmt}
        onBack={toList}
        onOpenFile={openFile}
      />
    );
  if (search.batch)
    return (
      <AccountantBatchReview
        key={search.batch}
        burrow={burrow}
        admins={admins}
        batchId={search.batch}
        fmt={fmt}
        onBack={toList}
      />
    );
  return <AccountantList {...props} onOpenFile={openFile} />;
}

function AccountantList({
  burrow,
  admins,
  admin,
  search,
  onSearch,
  fmt,
  onOpenFile,
}: Props & { onOpenFile: (fileId: string) => void }) {
  const { t, tp } = fmt;
  const list = useFinanceAccountant(burrow, admin.id, search.year);
  const zips = useWaitingZips(burrow);
  const refused = useRefusalWords();
  const [held, setHeld] = useState(false);
  const openBatch = (id: string) => onSearch({ ...search, batch: id, file: undefined });
  const { forget } = zips;
  const forgetZip = useCallback((id: string) => forget(id), [forget]);
  const data = list.data;
  // The box's open reviews, so a ZIP sent from another device shows too; this device's own come first.
  const waitingZips = [
    ...zips.zips,
    ...(data?.reviews ?? [])
      .filter((r) => !zips.zips.some((z) => z.id === r.id))
      .map((r) => ({ id: r.id, name: r.name })),
  ];
  const years = data ? accountantYears(data) : [];
  const files = data ? accountantFiles(data) : [];
  const yearChoices = [
    { value: '', label: t('fin.acd.allYears') },
    ...[...new Set([...(data?.years ?? []), ...(search.year ? [search.year] : [])])]
      .sort((a, b) => b - a)
      .map((y) => ({ value: String(y), label: String(y) })),
  ];
  const needAi = files.filter(
    (f) => (f.readState === 'waits_for_ai' || f.readState === 'unread') && !isOwnPapers(f),
  );
  const waiting = data
    ? files.filter((f) => f.readState === 'waits_for_ai' && canReadWithAi(f, data.aiReading))
    : [];
  const findings = data ? sortFindings(data.findings) : [];

  return (
    <>
      <div className={css.head}>
        <p className={fin.stateLine} data-accountant-count={files.length}>
          {data ? tp('fin.acd.count', files.length) : null}
        </p>
        <PlainSelect
          label={t('fin.acd.year')}
          value={search.year ? String(search.year) : ''}
          onChange={(v) => onSearch({ ...search, year: v ? Number(v) : undefined })}
          options={yearChoices}
        />
      </div>
      <AccountantDrop
        burrow={burrow}
        administrationId={admin.id}
        fmt={fmt}
        onZip={(zip) => {
          zips.remember(zip);
          openBatch(zip.id);
        }}
      />
      <div className={css.notes}>
        {waitingZips.map((zip) => (
          <WaitingZipNote
            key={zip.id}
            burrow={burrow}
            zip={zip}
            fmt={fmt}
            onReview={() => openBatch(zip.id)}
            onGone={() => forgetZip(zip.id)}
          />
        ))}
        {data?.heldElsewhere ? (
          <Notice warn>
            <span className={css.noteRow} data-accountant-held={data.heldElsewhere}>
              <span>{tp('fin.acd.held', data.heldElsewhere)}</span>
              <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setHeld(true)}>
                {t('fin.acd.heldShow')}
              </button>
            </span>
          </Notice>
        ) : null}
        {data && !data.aiReading && needAi.length ? (
          <Notice warn>
            <span className={css.noteRow} data-accountant-ai="off">
              <span>{tp('fin.acd.ai.off', needAi.length, { business: admin.legalName })}</span>
              <Link to="/settings" search={{ tab: 'finance' } as never} className={fin.linkish}>
                {t('fin.acd.ai.openSettings')}
              </Link>
            </span>
          </Notice>
        ) : null}
        {data?.aiReading && waiting.length ? (
          <AiWaits burrow={burrow} admin={admin} files={waiting} fmt={fmt} />
        ) : null}
      </div>
      {list.error && !data ? <EmptyCard title={refused(list.error)} /> : null}
      {findings.length ? (
        <AccountantFindingsCard burrow={burrow} findings={findings} fmt={fmt} onOpenFile={onOpenFile} />
      ) : null}
      {years.map((y) => (
        <YearCard
          key={y.year ?? 'none'}
          year={y.year}
          groups={y.groups}
          loose={y.loose}
          fmt={fmt}
          onOpenFile={onOpenFile}
        />
      ))}
      {data && !files.length ? (
        search.year ? (
          <EmptyCard title={t('fin.acd.emptyYear', { year: search.year })} />
        ) : (
          <EmptyCard title={t('fin.acd.emptyTitle')} line={t('fin.acd.emptyLine')} />
        )
      ) : null}
      {held ? (
        <HeldDialog
          burrow={burrow}
          admins={admins}
          fmt={fmt}
          onClose={() => setHeld(false)}
          onOpenFile={(fileId) => {
            setHeld(false);
            onOpenFile(fileId);
          }}
        />
      ) : null}
    </>
  );
}

/** AI may read this business's documents and some wait for it: where it reads them, and reading them all now. */
function AiWaits({
  burrow,
  admin,
  files,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  files: readonly FinanceAccountantFile[];
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const models = useFinanceAiReadingModels({ params: { burrow } });
  const act = useFinanceAccountantFileAct(burrow);
  const [busy, setBusy] = useState(false);
  const pick = models.data
    ? selectedAiModel(admin, models.data.models, models.data.defaultProvider, models.data.defaultModel)
    : null;
  const where = pick ? whereLineSpec(pick.label, pick.choice?.where ?? null) : null;
  const readAll = async () => {
    setBusy(true);
    try {
      // One at a time, each with the version the owner saw: a file that changed meanwhile is left as it is.
      for (const file of files)
        await act
          .mutateAsync({
            params: { fileId: file.id },
            body: { expectedVersion: file.version, action: { type: 'read_with_ai' } },
          })
          .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Notice>
      <span className={css.noteRow} data-accountant-ai="waits">
        <span>
          {tp('fin.acd.ai.waits', files.length)}
          {where ? <small className={css.where}>{t(where.key, where.values)}</small> : null}
          <small className={css.where}>{t('fin.acd.ai.never')}</small>
        </span>
        <button
          type="button"
          className={cx(fin.btn, fin.small)}
          disabled={busy}
          onClick={() => void readAll()}
          data-accountant-read-all=""
        >
          {busy ? t('fin.acd.ai.reading') : tp('fin.acd.ai.readAll', files.length)}
        </button>
      </span>
    </Notice>
  );
}

/** A fiscal year's documents: one row per filing, its other files below it when opened, then the files not sorted. */
function YearCard({
  year,
  groups,
  loose,
  fmt,
  onOpenFile,
}: {
  year: number | null;
  groups: readonly FinanceAccountantGroup[];
  loose: readonly FinanceAccountantFile[];
  fmt: FinanceFormat;
  onOpenFile: (fileId: string) => void;
}) {
  const { t, tp } = fmt;
  const count = groups.reduce((n, g) => n + g.files.length, 0) + loose.length;
  return (
    <section className={fin.card} data-accountant-year={year ?? 'none'}>
      <div className={fin.ch}>
        <div>
          <h3>{year ?? t('fin.acd.noYear')}</h3>
          <small>{tp('fin.acd.count', count)}</small>
        </div>
      </div>
      {groups.map((g, i) => (
        <GroupRow key={g.id} group={g} first={i === 0} fmt={fmt} onOpenFile={onOpenFile} />
      ))}
      {loose.length ? (
        <>
          <div className={cx(fin.row, groups.length === 0 && fin.first)}>
            <div className={fin.tx}>
              <span className={fin.label}>{t('fin.acd.loose')}</span>
              <small>{t('fin.acd.looseLine')}</small>
            </div>
          </div>
          <ul className={css.files} data-accountant-loose={loose.length}>
            {loose.map((f) => (
              <li key={f.id}>
                <FileButton file={f} flat fmt={fmt} onOpen={onOpenFile} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function GroupRow({
  group,
  first,
  fmt,
  onOpenFile,
}: {
  group: FinanceAccountantGroup;
  first: boolean;
  fmt: FinanceFormat;
  onOpenFile: (fileId: string) => void;
}) {
  const { t, tp } = fmt;
  const words = accountantFormat(fmt);
  const [open, setOpen] = useState(false);
  const main = groupMain(group);
  const others = groupOthers(group);
  const title = groupTitle(group, main, words);
  return (
    <>
      <div className={cx(fin.row, css.groupRow, first && fin.first)} data-accountant-group={group.id}>
        <button
          type="button"
          className={css.open}
          disabled={!main}
          onClick={() => main && onOpenFile(main.id)}
          data-accountant-open={main?.id}
        >
          <span className={fin.ic}>
            <Icon icon={FileText} size={17} />
          </span>
          <span className={fin.tx}>
            <b>{title}</b>
            {main ? <small>{main.name}</small> : null}
          </span>
        </button>
        {main ? <FileChips file={main} fmt={fmt} /> : null}
        {others.length ? (
          <button
            type="button"
            className={css.toggle}
            aria-expanded={open}
            aria-label={
              open ? t('fin.acd.hideFiles', { name: title }) : t('fin.acd.showFiles', { name: title })
            }
            onClick={() => setOpen((o) => !o)}
            data-accountant-toggle={group.id}
          >
            <span aria-hidden="true">{tp('fin.acd.files', others.length)}</span>
            <Icon icon={ChevronRight} size={14} />
          </button>
        ) : null}
      </div>
      {open ? (
        <ul className={css.files} data-accountant-files={group.id}>
          {others.map((f) => (
            <li key={f.id}>
              <FileButton file={f} fmt={fmt} onOpen={onOpenFile} role />
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/**
 * The files that wait for their business, by name only, each with a choice of business, its page and a way to remove
 * it: a person's own papers on a box without an eenmanszaak have no business to go to, and would otherwise wait here
 * for good.
 */
function HeldDialog({
  burrow,
  admins,
  fmt,
  onClose,
  onOpenFile,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
  onClose: () => void;
  onOpenFile: (fileId: string) => void;
}) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  const held = useFinanceAccountantHeld(burrow, true);
  const act = useFinanceAccountantFileAct(burrow);
  const [removing, setRemoving] = useState<FinanceAccountantFile | null>(null);
  const files = held.data?.files ?? [];
  // Removing asks first, as on the file's own page; the list comes back after, without it.
  if (removing)
    return (
      <Confirm
        title={t('fin.acd.removeTitle')}
        line={t('fin.acd.removeLine')}
        yes={t('fin.acd.act.remove')}
        fmt={fmt}
        busy={act.isPending}
        error={act.error}
        onClose={() => {
          act.reset();
          setRemoving(null);
        }}
        onYes={() =>
          act.mutate(
            {
              params: { fileId: removing.id },
              body: { expectedVersion: removing.version, action: { type: 'remove' } },
            },
            { onSuccess: () => setRemoving(null) },
          )
        }
      />
    );
  return (
    <FinanceModal title={t('fin.acd.heldTitle')} onClose={onClose} width="lg">
      <div className={fin.modalBody} data-accountant-held-dialog="">
        <p className={fin.txt}>{t('fin.acd.heldLine')}</p>
        {held.data && !files.length ? <p className={fin.hint}>{t('fin.acd.heldNone')}</p> : null}
        <ul className={css.heldList}>
          {files.map((f) => {
            // A person's own papers go only in an eenmanszaak: without one there is nothing to pick.
            const choices = businessesFor(f, admins);
            return (
              <li key={f.id} className={css.noteRow} data-accountant-held-file={f.id}>
                <button
                  type="button"
                  className={css.open}
                  onClick={() => onOpenFile(f.id)}
                  data-accountant-held-open={f.id}
                >
                  <span className={css.fileText}>
                    <b id={`acd-held-${f.id}`}>{f.name}</b>
                    <small>{fileLine(f, words)}</small>
                  </span>
                </button>
                {choices.length ? (
                  <BusinessSelect
                    admins={choices}
                    value={f.administrationId ?? undefined}
                    allLabel={t('fin.acd.choose')}
                    label={t('fin.acd.heldPick', { name: f.name })}
                    onChange={(id) =>
                      id &&
                      act.mutate({
                        params: { fileId: f.id },
                        body: {
                          expectedVersion: f.version,
                          action: { type: 'assign', administrationId: id },
                        },
                      })
                    }
                  />
                ) : null}
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  aria-describedby={`acd-held-${f.id}`}
                  onClick={() => {
                    act.reset();
                    setRemoving(f);
                  }}
                  data-accountant-held-remove={f.id}
                >
                  {t('fin.acd.act.remove')}
                </button>
              </li>
            );
          })}
        </ul>
        <Refusal error={act.error} />
        <div className={fin.modalActions}>
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}
