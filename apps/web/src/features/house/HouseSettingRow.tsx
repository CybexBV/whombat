/**
 * A device's setting in a room sheet or More detail: a choice picked like the thermostat's Mode (Change, then the
 * options), or a number typed within its range and put on its step. Only the owner gets settings from the box, and
 * a press-only button never shows here. A refusal is said on the row itself.
 */
import {
  checkHouseSettingNumber,
  formatHouseError,
  formatHouseSettingRange,
  formatHouseSettingValue,
  type HouseSetting,
  houseControlsWords,
  houseRefusal,
  houseSetting,
  houseSettingAction,
  houseSettingDraft,
} from '@whombat/client/house';
import { useHouseAct } from '@whombat/client/house/react';
import type { ProjectedHouseCapability } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type FormEvent, useId, useState } from 'react';
import { cx } from '../../components/cx';
import styles from './House.module.css';

export function HouseSettingRow({
  burrow,
  deviceId,
  cap,
  label,
  locale,
  disabled = false,
}: {
  burrow: string;
  deviceId: string;
  cap: ProjectedHouseCapability;
  label: string;
  locale: string;
  /** The room's source isn't answering: the value shows, nothing changes. */
  disabled?: boolean;
}) {
  const w = houseControlsWords(locale);
  const id = useId();
  const act = useHouseAct(burrow);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<string | number | null>(null);
  const setting = houseSetting(cap);
  if (!setting) return null;
  const canChange = cap.canAct && cap.available && !cap.state.stale && !disabled;
  const busy = act.isPending;
  // What it shows while a change is on its way: the value sent, as the setting would say it.
  const shown: HouseSetting =
    sent === null
      ? setting
      : setting.kind === 'select'
        ? { ...setting, value: String(sent) }
        : { ...setting, value: Number(sent) };
  const range = setting.kind === 'number' ? formatHouseSettingRange(setting, locale) : null;

  const send = async (value: string | number) => {
    setProblem(null);
    setSent(value);
    try {
      const res = await act.mutateAsync({
        deviceId,
        capabilityId: cap.id,
        action: houseSettingAction(value),
      });
      if (res.outcome !== 'done') {
        setProblem(
          formatHouseError(
            res.errorCode ?? (res.outcome === 'not_confirmed' ? 'not_confirmed' : 'failed'),
            locale,
          ),
        );
      }
    } catch (err) {
      const ref = houseRefusal(err);
      setProblem(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
    } finally {
      setSent(null);
    }
  };

  const submitNumber = (e: FormEvent) => {
    e.preventDefault();
    if (setting.kind !== 'number') return;
    const checked = checkHouseSettingNumber(draft, setting, locale);
    if (!checked.ok) {
      setProblem(checked.problem);
      return;
    }
    setEditing(false);
    void send(checked.value);
  };

  return (
    <>
      <div className={styles.ctl} data-house-setting={setting.kind}>
        <div className={styles.ctlTx}>
          <b>{label}</b>
          <small>{[formatHouseSettingValue(shown, locale), range].filter(Boolean).join(' · ')}</small>
          {problem ? (
            <small className={styles.settingProblem} id={`${id}-problem`} role="alert">
              {problem}
            </small>
          ) : null}
        </div>
        {canChange ? (
          <div className={styles.ctlEnd}>
            {editing && setting.kind === 'select' ? (
              <select
                className={styles.select}
                aria-label={interpolate(w.chooseLabel, { name: label })}
                value={setting.value ?? ''}
                // biome-ignore lint/a11y/noAutofocus: opened by the person's own Change, as the Mode picker
                autoFocus
                onBlur={() => setEditing(false)}
                onChange={(e) => {
                  setEditing(false);
                  if (e.target.value && e.target.value !== setting.value) void send(e.target.value);
                }}
              >
                {setting.value === null ? <option value="">{w.notKnown}</option> : null}
                {setting.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : editing ? null : (
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                onClick={() => {
                  setProblem(null);
                  if (setting.kind === 'number') setDraft(houseSettingDraft(setting));
                  setEditing(true);
                }}
              >
                {w.change}
              </button>
            )}
          </div>
        ) : null}
      </div>
      {editing && canChange && setting.kind === 'number' ? (
        <form className={cx(styles.fieldRow, styles.settingForm)} onSubmit={submitNumber} noValidate>
          <input
            className={cx(styles.input, styles.settingInput)}
            inputMode="decimal"
            aria-label={interpolate(w.numberLabel, { name: label })}
            aria-invalid={problem ? true : undefined}
            {...(problem ? { 'aria-describedby': `${id}-problem` } : {})}
            value={draft}
            // biome-ignore lint/a11y/noAutofocus: opened by the person's own Change
            autoFocus
            onChange={(e) => {
              setDraft(e.target.value);
              if (problem) setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditing(false);
                setProblem(null);
              }
            }}
          />
          {setting.unit ? <span className={styles.val}>{setting.unit}</span> : null}
          <button type="submit" className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}>
            {w.set}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            onClick={() => {
              setEditing(false);
              setProblem(null);
            }}
          >
            {w.cancel}
          </button>
        </form>
      ) : null}
    </>
  );
}
