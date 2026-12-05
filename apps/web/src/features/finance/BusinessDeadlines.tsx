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
  FinanceAdministrationChange,
  FinanceDeadlineItem,
  FinanceObligation,
  OfficialFiler,
  PeriodKey,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  allowedVatPeriods,
  defaultAnnualPeriodFor,
  isAllowedDeadlineYear,
  isInPeriod,
  noticeVatPeriods,
  periodRange,
  vatHistoryFrom,
  vatPeriodOf,
} from '@whombat/core/finance';
import { CalendarClock, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './BusinessDeadlines.module.css';
import { deadlinePeriodLabel, type FinanceFormat } from './format';
import { fin, Refusal, today } from './parts';

const f = api.finance;
const FILERS: readonly OfficialFiler[] = ['accountant', 'whombat', 'other'];

export function BusinessDeadlines({
  burrow,
  admin,
  changes,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  changes?: readonly FinanceAdministrationChange[] | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const read = useFinanceDeadlines({ params: { burrow }, query: { administrationId: admin.id } });
  const setDeadline = useFinanceChange(burrow, f.deadlinesSet);
  const setFiler = useFinanceChange(burrow, f.deadlineFilerSet);
  const business = read.data?.businesses.find((b) => b.administrationId === admin.id);
  const currentDay = read.data?.today ?? today();
  // The periods of the cadence and filing in force for each: the box's list, read from the business's whole dated
  // history as it checks a save; without it, from the settings changes this screen has.
  const vatPeriodOptions = business?.vatPeriods
    ? noticeVatPeriods(business.vatPeriods, currentDay)
    : allowedVatPeriods({ ...admin, ...vatHistoryFrom(changes ?? []) }, currentDay);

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
      {read.isError && !business ? (
        <div className={css.body} role="alert" data-deadlines-error="">
          <p className={fin.formError}>{t('fin.loadFailed')}</p>
        </div>
      ) : business ? (
        <div className={css.body}>
          {business.obligations.map((ob) => (
            <ObligationSection
              key={ob.kind}
              admin={admin}
              obligation={ob}
              deadlines={business.deadlines.filter((d) => d.kind === ob.kind)}
              vatPeriodOptions={ob.kind === 'vat' ? vatPeriodOptions : []}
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

function defaultPeriodFor(
  kind: DeadlineKind,
  admin: FinanceAdministration,
  todayDay: string,
  vatPeriodOptions: readonly PeriodKey[],
): PeriodKey {
  if (kind === 'vat') {
    // The return period today is in (one at most: a cadence starts where none overlaps), else the newest one begun
    // (the last return before KOR), else the first to come (books that start later).
    const cur = vatPeriodOptions.find((p) => isInPeriod(todayDay, p));
    const begun = vatPeriodOptions.filter((p) => periodRange(p).from <= todayDay);
    return cur ?? begun.at(-1) ?? vatPeriodOptions[0] ?? vatPeriodOf(todayDay, admin.vatPeriod);
  }
  if (kind === 'handover') {
    const cap = admin.endedOn && admin.endedOn < todayDay ? admin.endedOn : todayDay;
    return vatPeriodOf(cap, admin.vatPeriod);
  }
  if (kind === 'ib') return defaultAnnualPeriodFor(todayDay, 1, admin.startDate, admin.endedOn);
  return defaultAnnualPeriodFor(todayDay, admin.fiscalYearStartMonth, admin.startDate, admin.endedOn);
}

function notApplicableReason(kind: DeadlineKind, admin: FinanceAdministration, fmt: FinanceFormat): string {
  const { t } = fmt;
  if (kind === 'vat') {
    if (admin.endedOn && today() > admin.endedOn) {
      return t('fin.dl.vatNoneStopped', { date: fmt.day(admin.endedOn) });
    }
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
  vatPeriodOptions,
  todayDay,
  busy,
  onSaveDeadline,
  onChangeFiler,
  fmt,
}: {
  admin: FinanceAdministration;
  obligation: FinanceObligation;
  deadlines: FinanceDeadlineItem[];
  vatPeriodOptions: readonly PeriodKey[];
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
  const [editing, setEditing] = useState<Editing | null>(null);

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
      period: defaultPeriodFor(obligation.kind, admin, todayDay, vatPeriodOptions),
      dueDate: '',
      note: '',
      savedDate: '',
      savedNote: '',
      periodEditable: true,
      standard: false,
    });

  // Start empty for a standard VAT row so saving unchanged never converts a standard date into a notice date. A row
  // with a standard date saves with the date left empty: the standard date stays, and its note can be changed or
  // cleared.
  const openEdit = (d: FinanceDeadlineItem) =>
    setEditing({
      period: d.period,
      dueDate: d.noticeDueDate ?? '',
      note: d.note ?? '',
      savedDate: d.noticeDueDate ?? '',
      savedNote: d.note ?? '',
      periodEditable: false,
      standard: d.standardDueDate !== null,
    });

  const periodLabel = (d: FinanceDeadlineItem) =>
    deadlinePeriodLabel(d.kind, d.period, admin.fiscalYearStartMonth, fmt.period);

  const removeRow = (d: FinanceDeadlineItem) =>
    onSaveDeadline({
      kind: d.kind,
      period: d.period,
      dueDate: null,
      note: null,
      done: false,
    });

  // A VAT date can be added for the return periods the box lists, also once the obligation stopped: a notice for the
  // last return before KOR.
  const addOrEdit = editing ? (
    <DeadlineEditor
      kind={obligation.kind}
      isAnnual={isAnnual}
      vatPeriodOptions={vatPeriodOptions}
      editing={editing}
      busy={busy}
      onChange={setEditing}
      onSave={() => {
        const period = editing.period.trim();
        const dueDate = editing.dueDate.trim();
        if (!period || (!dueDate && !editing.standard)) return;
        const note = editing.note.trim();
        onSaveDeadline(
          {
            kind: obligation.kind,
            period,
            dueDate: dueDate || null,
            note: note || null,
          },
          () => setEditing(null),
        );
      }}
      onCancel={() => setEditing(null)}
      fmt={fmt}
    />
  ) : obligation.kind !== 'vat' || vatPeriodOptions.length > 0 ? (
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
  ) : null;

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

      {obligation.applicability === 'not_applicable' || obligation.applicability === 'unconfirmed' ? (
        <>
          <p className={css.rule}>
            {obligation.applicability === 'not_applicable'
              ? notApplicableReason(obligation.kind, admin, fmt)
              : t('fin.dl.unconfirmedHint')}
          </p>
          {deadlines.length > 0 ? (
            <div className={css.list}>
              {deadlines.map((d) => (
                <div
                  key={`${d.kind}:${d.period}`}
                  className={css.itemRow}
                  data-deadline-row={`${d.kind}:${d.period}`}
                >
                  <div className={css.itemMain}>
                    <div className={css.itemTop}>
                      <b>{periodLabel(d)}</b>
                      {/* A return done before the obligation stopped keeps its date; a row with none, its notice's. */}
                      {d.dueDate ? (
                        <span data-deadline-due={d.dueDate}>{fmt.day(d.dueDate)}</span>
                      ) : d.noticeDueDate ? (
                        <span className={fin.mutd}>{fmt.day(d.noticeDueDate)}</span>
                      ) : null}
                      {d.doneAt ? (
                        <span className={css.badge} data-deadline-done="">
                          {t('fin.dl.done')}
                        </span>
                      ) : null}
                    </div>
                    {d.note ? <div className={css.itemMeta}>{d.note}</div> : null}
                  </div>
                  {d.id !== null ? (
                    <div className={css.acts}>
                      <button
                        type="button"
                        className={fin.linkish}
                        disabled={busy}
                        data-deadline-clear={`${d.kind}:${d.period}`}
                        onClick={() => removeRow(d)}
                      >
                        {t('fin.dl.removeDate')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
          {obligation.kind === 'vat' ? addOrEdit : null}
        </>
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
                      <b>{periodLabel(d)}</b>
                      {d.dueDate ? (
                        <span className={d.overdue ? fin.warnText : undefined} data-deadline-due={d.dueDate}>
                          {fmt.day(d.dueDate)}
                        </span>
                      ) : d.noticeDueDate ? (
                        <span className={fin.mutd}>{fmt.day(d.noticeDueDate)}</span>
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
                    {d.standardDueDate !== null || d.dueDate !== null ? (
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
                    ) : null}
                    {d.standardDueDate !== null && d.noticeDueDate !== null ? (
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
                          })
                        }
                      >
                        {t('fin.dl.useStandard')}
                      </button>
                    ) : d.id !== null && (d.standardDueDate === null || d.dueDate === null) ? (
                      <button
                        type="button"
                        className={fin.linkish}
                        disabled={busy}
                        data-deadline-clear={`${d.kind}:${d.period}`}
                        onClick={() => removeRow(d)}
                      >
                        {t('fin.dl.removeDate')}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>

          {addOrEdit}
        </>
      )}
    </div>
  );
}

/**
 * The date being entered or changed: `standard` when the row has a standard date to fall back on, with what the row
 * had when it was opened (`savedDate`, `savedNote`).
 */
interface Editing {
  period: string;
  dueDate: string;
  note: string;
  savedDate: string;
  savedNote: string;
  periodEditable: boolean;
  standard: boolean;
}

function DeadlineEditor({
  kind,
  isAnnual,
  vatPeriodOptions,
  editing,
  busy,
  onChange,
  onSave,
  onCancel,
  fmt,
}: {
  kind: DeadlineKind;
  isAnnual: boolean;
  vatPeriodOptions: readonly PeriodKey[];
  editing: Editing;
  busy: boolean;
  onChange: (next: Editing) => void;
  onSave: () => void;
  onCancel: () => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const periodId = useId();
  const dateId = useId();
  const noteId = useId();
  const useVatPicker = kind === 'vat' && editing.periodEditable;
  const trimmedPeriod = editing.period.trim();
  const trimmedDate = editing.dueDate.trim();
  const validPeriod = useVatPicker
    ? vatPeriodOptions.includes(trimmedPeriod)
    : (isAnnual ? /^\d{4}$/.test(trimmedPeriod) : /^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]))?$/.test(trimmedPeriod)) &&
      isAllowedDeadlineYear(Number(trimmedPeriod.slice(0, 4)));
  const validDate =
    (editing.standard && trimmedDate === '') ||
    (/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate) && isAllowedDeadlineYear(Number(trimmedDate.slice(0, 4))));
  // A standard row with no date entered saves only to change its note or drop its notice date: nothing else to save.
  const nothingToSave =
    editing.standard &&
    trimmedDate === '' &&
    editing.savedDate === '' &&
    editing.note.trim() === editing.savedNote.trim();
  const canSave = validPeriod && validDate && !nothingToSave && !busy;

  return (
    <div className={css.editor} data-deadline-editor={kind}>
      <div className={css.editorFields}>
        <div className={css.editorField}>
          <label htmlFor={periodId}>{t(isAnnual ? 'fin.dl.year' : 'fin.dl.period')}</label>
          {useVatPicker ? (
            <select
              id={periodId}
              className={cx(fin.inp, css.periodInp)}
              value={editing.period}
              disabled={busy}
              data-deadline-input="period"
              onChange={(e) => onChange({ ...editing, period: e.target.value })}
            >
              {vatPeriodOptions.map((p) => (
                <option key={p} value={p}>
                  {fmt.period(p)}
                </option>
              ))}
            </select>
          ) : (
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
          )}
        </div>
        <div className={css.editorField}>
          <label htmlFor={dateId}>{t('fin.dl.dueDate')}</label>
          <input
            id={dateId}
            type="date"
            min="1900-01-01"
            max="2999-12-31"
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
