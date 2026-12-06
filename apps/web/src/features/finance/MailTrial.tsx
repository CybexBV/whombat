/**
 * A mailbox's test run in the Mailbox dialog (session minor 35): progress while the box reads the newest mail the way
 * Finance would, then what Finance would do with each file, and that nothing was saved. The dialog keeps its settings
 * meanwhile; the panel's “Looks right” is the dialog's own submit, so adding or saving works as it always does.
 */
import { useFinanceMailTrial } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceMailTrial, FinanceMailTrialItem } from '@whombat/core';
import { FINANCE_MAIL_TRIAL_MAILS } from '@whombat/core/contracts';
import { useState } from 'react';
import { cx } from '../../components/cx';
import type { WebMessageKey } from '../../i18n/provider';
import { type FinanceFormat, useFinanceFormat } from './format';
import styles from './MailTrial.module.css';
import {
  TRIAL_ROWS_SHOWN,
  type TrialGroup,
  trialDocuments,
  trialGroups,
  trialProgress,
  trialReasonKey,
  trialRowKeys,
  trialRowName,
} from './mailTrialModel';
import type { ChipTone } from './model';
import { fin, Notice, Refusal, StatusChip } from './parts';

const TONE = {
  in: 'ok',
  ask: 'warn',
  left_alone: 'off',
  known: 'plain',
  not_taken: 'warn',
} as const satisfies Record<FinanceMailTrialItem['outcome'], ChipTone>;

/** The words under the Test run button: what it does, before anyone presses it. */
export function MailTrialHint() {
  const { t } = useFinanceFormat();
  return <p className={fin.hint}>{t('fin.trial.hint', { n: FINANCE_MAIL_TRIAL_MAILS })}</p>;
}

/** The Test run button, at the start of the dialog's buttons. */
export function MailTrialButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useFinanceFormat();
  return (
    <button
      type="button"
      className={cx(fin.btn, styles.testButton)}
      disabled={disabled}
      onClick={onClick}
      data-mail-trial-start
    >
      {t('fin.trial.button')}
    </button>
  );
}

export function MailTrialPanel({
  burrow,
  trialId,
  admins,
  folderNames,
  from,
  adding,
  pending,
  onStop,
  onBack,
}: {
  burrow: string;
  trialId: string;
  admins: readonly FinanceAdministration[];
  /** The folders read, as the dialog names them. */
  folderNames: readonly string[];
  /** The day the source reads mail from. */
  from: string;
  /** Adding a mailbox (else changing one). */
  adding: boolean;
  /** The dialog's save is going. */
  pending: boolean;
  onStop: () => void;
  onBack: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const run = useFinanceMailTrial(burrow, trialId);
  const trial = run.data?.trial;

  if (!trial)
    return (
      <div className={styles.panel} data-mail-trial="starting">
        {run.error ? (
          <>
            <Refusal error={run.error} />
            <p className={styles.quiet}>{t('fin.trial.gone')}</p>
          </>
        ) : (
          <Progress label={t('fin.trial.looking')} count={null} share={0} />
        )}
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onBack}>
            {t('fin.trial.change')}
          </button>
        </div>
      </div>
    );

  if (trial.status === 'reading')
    return (
      <div className={styles.panel} data-mail-trial="reading">
        <Progress
          label={trial.mails === null ? t('fin.trial.looking') : t('fin.trial.reading')}
          count={
            trial.mails === null ? null : t('fin.trial.readOf', { read: trial.read, mails: trial.mails })
          }
          share={trialProgress(trial)}
        />
        <Counts trial={trial} fmt={fmt} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onStop}>
            {t('fin.trial.stop')}
          </button>
        </div>
      </div>
    );

  if (trial.status === 'failed')
    return (
      <div className={styles.panel} data-mail-trial="failed">
        <Notice warn>{t(`fin.trial.problem.${trial.problem ?? 'unavailable'}`)}</Notice>
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onBack}>
            {t('fin.trial.change')}
          </button>
        </div>
      </div>
    );

  return (
    <div className={styles.panel} data-mail-trial={trial.status}>
      <Lead trial={trial} folderNames={folderNames} fmt={fmt} />
      <Counts trial={trial} fmt={fmt} />
      {trialGroups(trial).map((g) => (
        <Group key={g.outcome} group={g} admins={admins} fmt={fmt} />
      ))}
      {trial.more > 0 ? <p className={styles.quiet}>{fmt.tp('fin.trial.notListed', trial.more)}</p> : null}
      {trial.withoutDocuments > 0 && trialDocuments(trial) > 0 ? (
        <p className={styles.quiet}>{fmt.tp('fin.trial.noDocMails', trial.withoutDocuments)}</p>
      ) : null}
      <Notice>
        {adding ? t('fin.trial.saved.add', { date: fmt.day(from) }) : t('fin.trial.saved.edit')}
      </Notice>
      <div className={fin.modalActions}>
        <button type="button" className={cx(fin.btn, styles.testButton)} onClick={onBack}>
          {t('fin.trial.change')}
        </button>
        <button type="submit" className={cx(fin.btn, fin.primary)} disabled={pending}>
          {pending ? t('fin.saving') : t(adding ? 'fin.trial.accept.add' : 'fin.trial.accept.edit')}
        </button>
      </div>
    </div>
  );
}

function Progress({ label, count, share }: { label: string; count: string | null; share: number }) {
  return (
    <div className={styles.panel}>
      <div className={styles.runLine}>
        {label}
        {count ? <span>{count}</span> : null}
      </div>
      <div
        className={styles.track}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
      >
        <i style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
    </div>
  );
}

/** What it read, from when to when, and how many had a document; or that it stopped, or found nothing. */
function Lead({
  trial,
  folderNames,
  fmt,
}: {
  trial: FinanceMailTrial;
  folderNames: readonly string[];
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const folders = folderNames.join(', ');
  if (!trial.mails) return <p className={styles.lead}>{t('fin.trial.none', { folders })}</p>;
  const from = trial.oldest ? fmt.dayShort(trial.oldest) : '';
  const to = trial.newest ? fmt.dayShort(trial.newest) : '';
  const when = from === to ? from : `${from} – ${to}`;
  const documents = trialDocuments(trial);
  return (
    <p className={styles.lead}>
      {trial.status === 'stopped'
        ? t('fin.trial.stopped', { read: trial.read, mails: trial.mails, folders, when })
        : tp('fin.trial.lead', trial.read, { folders, when })}{' '}
      {documents > 0 ? tp('fin.trial.withDocs', documents) : t('fin.trial.noDocs')}
    </p>
  );
}

function Counts({ trial, fmt }: { trial: FinanceMailTrial; fmt: FinanceFormat }) {
  const groups = trialGroups(trial);
  if (groups.length === 0) return null;
  return (
    <div className={styles.chips}>
      {groups.map((g) => (
        <StatusChip key={g.outcome} tone={TONE[g.outcome]}>
          {fmt.tp(`fin.trial.count.${g.outcome}`, g.count)}
        </StatusChip>
      ))}
    </div>
  );
}

function Group({
  group,
  admins,
  fmt,
}: {
  group: TrialGroup;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? group.items : group.items.slice(0, TRIAL_ROWS_SHOWN);
  const hidden = group.items.length - shown.length;
  const keys = trialRowKeys(shown);
  const byBusiness =
    group.outcome === 'in'
      ? admins
          .map((a) => ({
            id: a.id,
            name: a.name,
            count: group.items.filter((item) => item.administrationIds[0] === a.id).length,
          }))
          .filter((entry) => entry.count > 0)
      : [];
  return (
    <section className={styles.group} data-trial-group={group.outcome}>
      <h3>
        {fmt.t(`fin.trial.group.${group.outcome}`)} <span>{group.count}</span>
      </h3>
      {byBusiness.length > 0 ? (
        <section
          className={styles.chips}
          data-trial-by-business=""
          aria-label={fmt.t('fin.trial.byBusiness')}
        >
          {byBusiness.map((entry) => (
            <StatusChip key={entry.id} tone="ok">
              {fmt.t('fin.trial.perBusiness', { business: entry.name, n: entry.count })}
            </StatusChip>
          ))}
        </section>
      ) : null}
      <ul className={styles.rows}>
        {shown.map((item, i) => (
          <Row key={keys[i]} item={item} admins={admins} fmt={fmt} />
        ))}
      </ul>
      {hidden > 0 ? (
        <button type="button" className={styles.more} onClick={() => setAll(true)}>
          {fmt.tp('fin.trial.more', hidden)}
        </button>
      ) : null}
    </section>
  );
}

function Row({
  item,
  admins,
  fmt,
}: {
  item: FinanceMailTrialItem;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const invoice = item.outcome === 'in' || item.outcome === 'ask' || item.outcome === 'known';
  const meta = (
    invoice && (item.invoiceNumber || item.issueDate)
      ? [item.invoiceNumber, item.issueDate ? fmt.dayShort(item.issueDate) : null, item.fileName]
      : [item.fileName, item.receivedAt ? fmt.dayShort(item.receivedAt) : null]
  )
    .filter(Boolean)
    .join(' · ');
  const why = trialReasonKey(item);
  const business =
    item.outcome === 'in' ? admins.find((a) => a.id === item.administrationIds[0])?.name : undefined;
  const amount = item.total !== null && invoice ? fmt.money(item.total, item.currency) : null;
  return (
    <li className={styles.row} data-trial-outcome={item.outcome} data-trial-reason={item.reason ?? undefined}>
      <span className={styles.name}>{trialRowName(item)}</span>
      {amount || business || item.outcome === 'ask' ? (
        <span className={styles.side}>
          {amount ? <span className={styles.amount}>{amount}</span> : null}
          {business ? <span className={styles.to}>{t('fin.trial.to', { name: business })}</span> : null}
          {item.outcome === 'ask' ? <span className={styles.asks}>{t('fin.trial.asks')}</span> : null}
        </span>
      ) : null}
      {why ? <span className={styles.why}>{t(why as WebMessageKey)}</span> : null}
      {meta ? <span className={styles.meta}>{meta}</span> : null}
    </li>
  );
}
