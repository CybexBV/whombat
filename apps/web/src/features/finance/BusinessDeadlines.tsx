/**
 * Settings → Finance → one business → Tax and filing dates (item 13):
 * Shows what applies to this business, who files each obligation, and by when.
 * VAT and accountant handover dates come first; IB, VPB and KVK follow with their verified Dutch rules.
 * Whombat computes only standard Dutch VAT dates (treating weekends as not moving; owner-entered notice dates win)
 * and never files anything (shadow only).
 */
import { useFinanceChange, useFinanceDeadlines } from '@whombat/client/finance/react';
import type {
  DeadlineKind,
  FinanceAdministration,
  FinanceDeadlineItem,
  FinanceObligation,
  OfficialFiler,
  PeriodKey,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { defaultAnnualPeriodFor, vatPeriodOf } from '@whombat/core/finance';
import { CalendarClock, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './BusinessDeadlines.module.css';
import type { FinanceFormat } from './format';
import { fin, Refusal, today } from './parts';

const f = api.finance;
const FILERS: readonly OfficialFiler[] = ['accountant', 'whombat', 'other'];

export function BusinessDeadlines({
  burrow,
  admin,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const read = useFinanceDeadlines({ params: { burrow }, query: { administrationId: admin.id } });
  const setDeadline = useFinanceChange(burrow, f.deadlinesSet);
  const setFiler = useFinanceChange(burrow, f.deadlineFilerSet);
  const business = read.data?.businesses.find((b) => b.administrationId === admin.id);
  const currentDay = read.data?.today ?? today();

  return (
    <section className={cx(fin.card, fin.cardGap)} data-finance-deadlines="">
      <div className={fin.ch}>
        <span className={fin.ic}>
          <Icon icon={CalendarClock} size={18} />
        </span>
        <div>
          <h3>{t('fin.dl.title')}</h3>
          <small>{t('fin.dl.subtitle')}</small>
        </div>
      </div>
      <Refusal error={setDeadline.error ?? setFiler.error} />
      {business ? (
        <div className={css.body}>
          {business.obligations.map((ob) => (
            <ObligationSection
              key={ob.kind}
              admin={admin}
              obligation={ob}
              deadlines={business.deadlines.filter((d) => d.kind === ob.kind)}
              todayDay={currentDay}
              busy={setDeadline.isPending || setFiler.isPending}
              onSaveDeadline={(body, onOk) =>
                setDeadline.mutate(
                  { params: { administrationId: admin.id }, body },
                  { onSuccess: () => onOk?.() },
                )
              }
              onChangeFiler={(filer) =>
                setFiler.mutate({
                  params: { administrationId: admin.id },
                  body: { kind: ob.kind, filer },
                })
              }
              fmt={fmt}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function defaultPeriodFor(kind: DeadlineKind, admin: FinanceAdministration, todayDay: string): PeriodKey {
  if (kind === 'vat' || kind === 'handover') return vatPeriodOf(todayDay, admin.vatPeriod);
  return defaultAnnualPeriodFor(todayDay, admin.fiscalYearStartMonth, admin.startDate);
}

function notApplicableReason(
  kind: DeadlineKind,
  admin: FinanceAdministration,
  t: FinanceFormat['t'],
): string {
  if (kind === 'vat') {
    if (admin.baseCurrency !== 'EUR') return t('fin.dl.vatNoneCurrency');
    if (admin.vatFiling === 'kor') return t('fin.dl.vatNoneKor');
    if (admin.vatFiling === 'exempt') return t('fin.dl.vatNoneExempt');
    if (admin.vatFiling === 'unity') return t('fin.dl.vatNoneUnity');
  }
  if (kind === 'ib' && admin.formKind === 'bv') return t('fin.dl.ibNotBv');
  if (kind === 'vpb' && admin.formKind === 'eenmanszaak') return t('fin.dl.vpbNotEz');
  if (kind === 'kvk' && admin.formKind === 'eenmanszaak') return t('fin.dl.kvkNotEz');
  return t('fin.dl.notApplicable');
}

function ObligationSection({
  admin,
  obligation,
  deadlines,
  todayDay,
  busy,
  onSaveDeadline,
  onChangeFiler,
  fmt,
}: {
  admin: FinanceAdministration;
  obligation: FinanceObligation;
  deadlines: FinanceDeadlineItem[];
  todayDay: string;
  busy: boolean;
  onSaveDeadline: (
    body: {
      kind: DeadlineKind;
      period: PeriodKey;
      dueDate?: string | null;
      note?: string | null;
      done?: boolean;
    },
    onOk?: () => void,
  ) => void;
  onChangeFiler: (filer: OfficialFiler | null) => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const filerSelectId = useId();
  const [editing, setEditing] = useState<{
    period: string;
    dueDate: string;
    note: string;
    periodEditable: boolean;
  } | null>(null);

  const isAnnual = obligation.kind === 'ib' || obligation.kind === 'vpb' || obligation.kind === 'kvk';
  const showDates = obligation.applicability === 'applies' || obligation.applicability === 'optional';
  const applicabilityLabel =
    obligation.applicability === 'applies'
      ? t('fin.dl.applies')
      : obligation.applicability === 'optional'
        ? t('fin.dl.optional')
        : obligation.applicability === 'unconfirmed'
          ? t('fin.dl.unconfirmed')
          : t('fin.dl.notApplicable');

  const openNew = () =>
    setEditing({
      period: defaultPeriodFor(obligation.kind, admin, todayDay),
      dueDate: '',
      note: '',
      periodEditable: true,
    });

  const openEdit = (d: FinanceDeadlineItem) =>
    setEditing({
      period: d.period,
      dueDate: d.noticeDueDate ?? d.dueDate ?? '',
      note: d.note ?? '',
      periodEditable: false,
    });

  return (
    <div
      className={css.obligation}
      data-deadline-kind={obligation.kind}
      data-applicability={obligation.applicability}
    >
      <div className={css.obHead}>
        <div className={css.obTitle}>
          <b>{t(`fin.dl.kind.${obligation.kind}`)}</b>
          <span
            className={cx(
              css.badge,
              (obligation.applicability === 'not_applicable' || obligation.applicability === 'unconfirmed') &&
                css.badgeMuted,
            )}
          >
            {applicabilityLabel}
          </span>
        </div>
        {showDates && obligation.kind !== 'handover' ? (
          <div className={css.filerWrap}>
            <label htmlFor={filerSelectId}>{t('fin.dl.whoFiles')}</label>
            <select
              id={filerSelectId}
              className={cx(fin.inp, css.filerSelect)}
              value={obligation.filerCustom ? obligation.filer : 'default'}
              disabled={busy}
              data-deadline-filer={obligation.kind}
              onChange={(e) => {
                const v = e.target.value;
                onChangeFiler(v === 'default' ? null : (v as OfficialFiler));
              }}
            >
              <option value="default">
                {t('fin.dl.filerDefault', { filer: t(`fin.filer.${admin.officialFiler}`) })}
              </option>
              {FILERS.map((filer) => (
                <option key={filer} value={filer}>
                  {t(`fin.filer.${filer}`)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {obligation.applicability === 'not_applicable' ? (
        <p className={css.rule}>{notApplicableReason(obligation.kind, admin, t)}</p>
      ) : obligation.applicability === 'unconfirmed' ? (
        <p className={css.rule}>{t('fin.dl.unconfirmedHint')}</p>
      ) : (
        <>
          <p className={css.rule} data-deadline-rule={obligation.kind}>
            {t(`fin.dl.rule.${obligation.kind}`)}
          </p>
          <div className={css.list}>
            {deadlines.length === 0 ? (
              <p className={css.rule}>{t('fin.dl.noDateYet')}</p>
            ) : (
              deadlines.map((d) => (
                <div
                  key={`${d.kind}:${d.period}`}
                  className={css.itemRow}
                  data-deadline-row={`${d.kind}:${d.period}`}
                >
                  <div className={css.itemMain}>
                    <div className={css.itemTop}>
                      <b>{fmt.period(d.period)}</b>
                      {d.dueDate ? (
                        <span className={d.overdue ? fin.warnText : undefined} data-deadline-due={d.dueDate}>
                          {fmt.day(d.dueDate)}
                        </span>
                      ) : null}
                      {d.dateSource !== 'none' ? (
                        <span className={css.badge} data-deadline-source={d.dateSource}>
                          {t(`fin.dl.source.${d.dateSource}`)}
                        </span>
                      ) : null}
                      {d.doneAt ? (
                        <span className={css.badge} data-deadline-done="">
                          {t('fin.dl.done')}
                        </span>
                      ) : null}
                    </div>
                    {d.standardDueDate && d.dateSource === 'notice' && d.standardDueDate !== d.dueDate ? (
                      <div className={css.itemMeta}>
                        {t('fin.dl.standardWas', { day: fmt.day(d.standardDueDate) })}
                      </div>
                    ) : null}
                    {d.weekend && d.kind === 'vat' && d.payByDate && !d.doneAt ? (
                      <div className={css.itemWarn} data-deadline-weekend="">
                        {t('fin.dl.weekendHint', { payBy: fmt.day(d.payByDate) })}
                      </div>
                    ) : null}
                    {d.note ? <div className={css.itemMeta}>{d.note}</div> : null}
                  </div>
                  <div className={css.acts}>
                    {d.dueDate ? (
                      <button
                        type="button"
                        className={cx(fin.btn, fin.small)}
                        disabled={busy}
                        data-deadline-toggle-done={`${d.kind}:${d.period}`}
                        onClick={() =>
                          onSaveDeadline({ kind: d.kind, period: d.period, done: d.doneAt === null })
                        }
                      >
                        {d.doneAt ? t('fin.dl.reopen') : t('fin.dl.markDone')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={cx(fin.btn, fin.small)}
                      disabled={busy}
                      data-deadline-edit={`${d.kind}:${d.period}`}
                      onClick={() => openEdit(d)}
                    >
                      {d.kind === 'vat' && d.dateSource === 'standard'
                        ? t('fin.dl.enterNotice')
                        : t('fin.dl.changeDate')}
                    </button>
                    {d.noticeDueDate !== null ? (
                      <button
                        type="button"
                        className={fin.linkish}
                        disabled={busy}
                        data-deadline-clear={`${d.kind}:${d.period}`}
                        onClick={() =>
                          onSaveDeadline({
                            kind: d.kind,
                            period: d.period,
                            dueDate: null,
                            note: null,
                            ...(d.standardDueDate ? {} : { done: false }),
                          })
                        }
                      >
                        {d.standardDueDate ? t('fin.dl.useStandard') : t('fin.dl.removeDate')}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>

          {editing ? (
            <DeadlineEditor
              kind={obligation.kind}
              isAnnual={isAnnual}
              editing={editing}
              busy={busy}
              onChange={setEditing}
              onSave={() => {
                const period = editing.period.trim();
                const dueDate = editing.dueDate.trim();
                if (!period || !dueDate) return;
                const note = editing.note.trim();
                onSaveDeadline(
                  {
                    kind: obligation.kind,
                    period,
                    dueDate,
                    note: note || null,
                  },
                  () => setEditing(null),
                );
              }}
              onCancel={() => setEditing(null)}
              fmt={fmt}
            />
          ) : (
            <div>
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                disabled={busy}
                data-deadline-add={obligation.kind}
                onClick={openNew}
              >
                <Icon icon={Plus} size={15} />
                {t('fin.dl.addDate')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function DeadlineEditor({
  kind,
  isAnnual,
  editing,
  busy,
  onChange,
  onSave,
  onCancel,
  fmt,
}: {
  kind: DeadlineKind;
  isAnnual: boolean;
  editing: { period: string; dueDate: string; note: string; periodEditable: boolean };
  busy: boolean;
  onChange: (next: { period: string; dueDate: string; note: string; periodEditable: boolean }) => void;
  onSave: () => void;
  onCancel: () => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const periodId = useId();
  const dateId = useId();
  const noteId = useId();
  const validPeriod = isAnnual
    ? /^\d{4}$/.test(editing.period.trim())
    : /^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]))?$/.test(editing.period.trim());
  const canSave = validPeriod && /^\d{4}-\d{2}-\d{2}$/.test(editing.dueDate.trim()) && !busy;

  return (
    <div className={css.editor} data-deadline-editor={kind}>
      <div className={css.editorFields}>
        <div className={css.editorField}>
          <label htmlFor={periodId}>{t(isAnnual ? 'fin.dl.year' : 'fin.dl.period')}</label>
          <input
            id={periodId}
            className={cx(fin.inp, fin.inpMono, css.periodInp)}
            value={editing.period}
            disabled={!editing.periodEditable || busy}
            placeholder={isAnnual ? '2026' : '2026-Q4'}
            maxLength={10}
            data-deadline-input="period"
            onChange={(e) => onChange({ ...editing, period: e.target.value.toUpperCase() })}
          />
        </div>
        <div className={css.editorField}>
          <label htmlFor={dateId}>{t('fin.dl.dueDate')}</label>
          <input
            id={dateId}
            type="date"
            className={cx(fin.inp, fin.dateNarrow)}
            value={editing.dueDate}
            disabled={busy}
            data-deadline-input="dueDate"
            onChange={(e) => onChange({ ...editing, dueDate: e.target.value })}
          />
        </div>
        <div className={cx(css.editorField, css.noteInp)}>
          <label htmlFor={noteId}>{t('fin.dl.note')}</label>
          <input
            id={noteId}
            className={fin.inp}
            value={editing.note}
            disabled={busy}
            maxLength={200}
            placeholder={t('fin.dl.notePlaceholder')}
            data-deadline-input="note"
            onChange={(e) => onChange({ ...editing, note: e.target.value })}
          />
        </div>
      </div>
      <div className={css.acts}>
        <button
          type="button"
          className={cx(fin.btn, fin.small, fin.primary)}
          disabled={!canSave}
          data-deadline-save=""
          onClick={onSave}
        >
          {t('fin.save')}
        </button>
        <button type="button" className={cx(fin.btn, fin.small)} disabled={busy} onClick={onCancel}>
          {t('fin.cancel')}
        </button>
      </div>
    </div>
  );
}
