/**
 * Dated VAT scheme periods editor for Settings → Finance → one business.
 * Styled in the same list + inline editor pattern as `FormerNames` in `BusinessForm.tsx`:
 * each period shows its scheme (`standard`, `kor`, `exempt`) and start/end dates, with Edit and Remove controls
 * and an inline form to add or adjust a period without overlapping dates.
 */
import type { FinanceDate, VatScheme, VatSchemePeriod } from '@whombat/core';
import { validateVatSchemes } from '@whombat/core/finance';
import { useState } from 'react';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { fin } from './parts';

const SCHEMES: readonly VatScheme[] = ['standard', 'kor', 'exempt'];

type EditorState = {
  /** Index being edited, or null when adding a new period. */
  index: number | null;
  scheme: VatScheme;
  startsOn: string;
  endsOn: string;
};

type SchemeError = 'invalid_date' | 'end_before_start' | 'overlap' | 'future';

function errorKey(error: SchemeError) {
  if (error === 'end_before_start') return 'fin.biz.vatSchemeEndBeforeStart' as const;
  if (error === 'overlap') return 'fin.biz.vatSchemeOverlap' as const;
  if (error === 'future') return 'fin.biz.vatSchemeFuture' as const;
  return 'fin.biz.vatSchemeInvalidDate' as const;
}

export function VatSchemesField({
  schemes,
  defaultStartDate,
  bounds,
  fmt,
  onChange,
}: {
  schemes: readonly VatSchemePeriod[];
  defaultStartDate: string;
  /** Today and the books' first day: no period starts or ends after the later of the two, as the box refuses it. */
  bounds?: { today: FinanceDate; startDate: FinanceDate | null };
  fmt: FinanceFormat;
  onChange: (next: VatSchemePeriod[]) => void;
}) {
  const { t } = fmt;
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [error, setError] = useState<SchemeError | null>(null);

  const openAdd = () => {
    setError(null);
    setEditor({
      index: null,
      scheme: 'kor',
      startsOn: schemes.length === 0 ? defaultStartDate : '',
      endsOn: '',
    });
  };

  const openEdit = (index: number) => {
    const row = schemes[index];
    if (!row) return;
    setError(null);
    setEditor({
      index,
      scheme: row.scheme,
      startsOn: row.startsOn,
      endsOn: row.endsOn ?? '',
    });
  };

  const commitEditor = () => {
    if (!editor?.startsOn) return;
    const candidate: VatSchemePeriod = {
      scheme: editor.scheme,
      startsOn: editor.startsOn,
      endsOn: editor.endsOn ? editor.endsOn : null,
    };
    const next =
      editor.index === null
        ? [...schemes, candidate]
        : schemes.map((p, i) => (i === editor.index ? candidate : p));
    const checked = validateVatSchemes(next, bounds);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(null);
    setEditor(null);
    onChange(checked.periods);
  };

  return (
    <div className={cx(fin.fld, fin.full)} data-business-vat-schemes="">
      <span className={fin.fldLabel}>{t('fin.biz.vatSchemes')}</span>
      {schemes.map((p, i) =>
        editor?.index === i ? (
          <div key={`${p.startsOn}-${p.scheme}`} className={fin.inline} data-vat-scheme-editor={i}>
            <SchemeEditorInputs
              editor={editor}
              fmt={fmt}
              submitLabel={t('fin.save')}
              onChange={(patch) => {
                setError(null);
                setEditor((cur) => (cur ? { ...cur, ...patch } : cur));
              }}
              onSubmit={commitEditor}
              onCancel={() => {
                setError(null);
                setEditor(null);
              }}
            />
          </div>
        ) : (
          <div
            key={`${p.startsOn}-${p.scheme}`}
            className={fin.former}
            data-vat-scheme-row={i}
            data-vat-scheme={p.scheme}
          >
            <div className={fin.tx}>
              <b>{t(`fin.biz.vatScheme.${p.scheme}`)}</b>
              <small>
                {p.endsOn
                  ? t('fin.biz.vatSchemeRange', { from: fmt.day(p.startsOn), to: fmt.day(p.endsOn) })
                  : t('fin.biz.vatSchemeFrom', { from: fmt.day(p.startsOn) })}
              </small>
            </div>
            <div className={fin.lineActs}>
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                data-vat-scheme-edit={i}
                onClick={() => openEdit(i)}
              >
                {t('fin.edit')}
              </button>
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                data-vat-scheme-remove={i}
                onClick={() => {
                  setError(null);
                  setEditor(null);
                  onChange(schemes.filter((_, j) => j !== i));
                }}
              >
                {t('fin.remove')}
              </button>
            </div>
          </div>
        ),
      )}
      {editor && editor.index === null ? (
        <div className={fin.inline} data-vat-scheme-editor="new">
          <SchemeEditorInputs
            editor={editor}
            fmt={fmt}
            submitLabel={t('fin.biz.vatSchemeAdd')}
            onChange={(patch) => {
              setError(null);
              setEditor((cur) => (cur ? { ...cur, ...patch } : cur));
            }}
            onSubmit={commitEditor}
            onCancel={() => {
              setError(null);
              setEditor(null);
            }}
          />
        </div>
      ) : editor === null ? (
        <button
          type="button"
          className={cx(fin.linkish, fin.linkGap)}
          data-vat-scheme-add=""
          onClick={openAdd}
        >
          {t('fin.biz.vatSchemeAdd')}
        </button>
      ) : null}
      {error ? (
        <p className={fin.formError} role="alert" data-vat-scheme-error={error}>
          {t(errorKey(error))}
        </p>
      ) : null}
      <div className={fin.hint}>{t('fin.biz.vatSchemesHint')}</div>
    </div>
  );
}

function SchemeEditorInputs({
  editor,
  fmt,
  submitLabel,
  onChange,
  onSubmit,
  onCancel,
}: {
  editor: EditorState;
  fmt: FinanceFormat;
  submitLabel: string;
  onChange: (patch: Partial<Omit<EditorState, 'index'>>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { t } = fmt;
  return (
    <>
      <select
        className={cx(fin.inp, fin.dateNarrow)}
        aria-label={t('fin.biz.vatSchemePick')}
        value={editor.scheme}
        onChange={(e) => onChange({ scheme: e.target.value as VatScheme })}
      >
        {SCHEMES.map((s) => (
          <option key={s} value={s}>
            {t(`fin.biz.vatScheme.${s}`)}
          </option>
        ))}
      </select>
      <input
        className={cx(fin.inp, fin.dateNarrow)}
        type="date"
        aria-label={t('fin.biz.vatSchemeStart')}
        value={editor.startsOn}
        onChange={(e) => onChange({ startsOn: e.target.value })}
      />
      <input
        className={cx(fin.inp, fin.dateNarrow)}
        type="date"
        aria-label={t('fin.biz.vatSchemeEnd')}
        value={editor.endsOn}
        onChange={(e) => onChange({ endsOn: e.target.value })}
      />
      <button
        type="button"
        className={cx(fin.btn, fin.small)}
        data-vat-scheme-commit=""
        disabled={!editor.startsOn}
        onClick={onSubmit}
      >
        {submitLabel}
      </button>
      <button type="button" className={cx(fin.btn, fin.small)} onClick={onCancel}>
        {t('fin.cancel')}
      </button>
    </>
  );
}
