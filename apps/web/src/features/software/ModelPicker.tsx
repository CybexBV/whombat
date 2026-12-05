/**
 * One AI on Settings → Software development: a model (grouped by T3 Code's providers, “Default” or “None” first) and its
 * effort (“Default (High)” first, the model's own). While T3 Code can't be asked, the saved choice reads in words. A
 * saved model T3 Code can't run now stays picked, marked.
 */
import type { CouncilProviderOption, SoftwareModel } from '@whombat/core';
import { X } from 'lucide-react';
import { useId } from 'react';
import { IconButton } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import s from './Software.module.css';
import { effortChoices, modelGroups, modelKey, modelLine, pickModel, providerName } from './softwareModel';

export interface ModelPickerProps {
  /** Its name for assistive technology (“Builder”, “Reviewer 2”). */
  label: string;
  value: SoftwareModel | null;
  /** T3 Code's providers, models and efforts; null while it can't be asked (the choice reads in words). */
  options: readonly CouncilProviderOption[] | null;
  onChange: (next: SoftwareModel | null) => void;
  /** The first choice, for null: “Default” (a builder), “None” (a fallback); absent: the row always has a model. */
  empty?: string;
  /** The server said T3 Code can't run the saved model now. */
  missing?: boolean;
  /** Models another row of the same list has, shown but not pickable. */
  taken?: readonly string[];
  /** Removes the row (a reviewer, a seat). */
  onRemove?: (() => void) | undefined;
  removeLabel?: string;
  disabled?: boolean;
}

export function ModelPicker({
  label,
  value,
  options,
  onChange,
  empty,
  missing = false,
  taken = [],
  onRemove,
  removeLabel,
  disabled = false,
}: ModelPickerProps) {
  const { t } = useWebI18n();
  const ids = useId();
  const note = missing ? (
    <span className={s.missing} id={`${ids}-missing`}>
      {t('sw.missing')}
    </span>
  ) : null;

  if (options === null)
    return (
      <div className={s.picker} data-model-picker="words">
        <span className={cx(s.readOnly, missing && s.muted)}>
          {value ? (
            <>
              <span className={s.provider}>{providerName(value, null)}</span> {modelLine(value, null)}
            </>
          ) : (
            (empty ?? t('sw.default'))
          )}
        </span>
        {note}
      </div>
    );

  const groups = modelGroups(
    options,
    value,
    taken.filter((k) => !value || k !== modelKey(value)),
  );
  const efforts = value
    ? effortChoices(options, value, (effort) =>
        effort ? t('sw.defaultEffort', { effort }) : t('sw.default'),
      )
    : [];
  const describedBy = missing ? `${ids}-missing` : undefined;

  return (
    <div className={s.picker} data-model-picker="">
      <div className={s.pickerRow}>
        <select
          className={s.select}
          aria-label={`${label} · ${t('sw.model')}`}
          aria-describedby={describedBy}
          value={value ? modelKey(value) : ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value ? pickModel(options, e.target.value, value) : null)}
        >
          {empty !== undefined ? <option value="">{empty}</option> : null}
          {groups.map((g) => (
            <optgroup key={g.provider} label={g.provider}>
              {g.choices.map((c) => (
                <option key={c.value} value={c.value} disabled={c.taken}>
                  {c.missing
                    ? `${c.label} ${t('sw.missingMark')}`
                    : c.taken
                      ? `${c.label} ${t('sw.takenMark')}`
                      : c.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {value && efforts.length > 0 ? (
          <select
            className={cx(s.select, s.effort)}
            aria-label={`${label} · ${t('sw.effort')}`}
            value={value.effort ?? ''}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, effort: e.target.value || null })}
          >
            {efforts.map((e) => (
              <option key={e.value} value={e.value}>
                {e.missing ? `${e.label} ${t('sw.missingMark')}` : e.label}
              </option>
            ))}
          </select>
        ) : null}
        {onRemove ? (
          <IconButton
            label={removeLabel ?? label}
            onClick={onRemove}
            disabled={disabled}
            className={s.remove}
          >
            <Icon icon={X} size={14} />
          </IconButton>
        ) : null}
      </div>
      {note}
    </div>
  );
}
