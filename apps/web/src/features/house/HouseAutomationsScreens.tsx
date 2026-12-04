/**
 * Owner-only House settings screens for automation helpers and named sequences on the web:
 * list helpers with live values, operate switches/numbers/timers/choices/text/date-times, view weekly
 * schedule blocks, and browse named sequences with their indented steps.
 */
import {
  formatHouseHelperValue,
  formatHouseScheduleBlocks,
  helperDatetimeForHtmlInput,
  houseAutomationsScreensAvailable,
  houseAutomationsWords,
  houseHelperErrorText,
  houseSequenceStepLines,
  normalizeHelperDatetimeInput,
} from '@whombat/client/house';
import { useHouseHelperOperate, useHouseHelpers, useHouseSequences } from '@whombat/client/house/react';
import { useSessionProtocol } from '@whombat/client/react';
import type { HouseHelperId, HouseHelperOperation, HouseHelperView } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import later from './HouseLater.module.css';

/** Sub-views of House settings owned by this module. */
export type HouseAutomationsSub = 'helpers' | 'sequences' | 'sequenceDetail';

const AUTOMATIONS_SUBS: ReadonlySet<string> = new Set<HouseAutomationsSub>([
  'helpers',
  'sequences',
  'sequenceDetail',
]);

export function isHouseAutomationsSub(sub: string): sub is HouseAutomationsSub {
  return AUTOMATIONS_SUBS.has(sub);
}

/** Where Back goes from an automations sub-view: sequence detail to the list, lists to settings start. */
export function houseAutomationsParent(sub: string): 'main' | 'sequences' {
  if (sub === 'sequenceDetail') return 'sequences';
  return 'main';
}

/** Settings rows for Helpers and Sequences on the first page of House settings (owner-only). */
export function HouseAutomationsSettingsRows({
  burrow,
  onOpen,
}: {
  burrow: string;
  onOpen: (sub: 'helpers' | 'sequences') => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const protocol = useSessionProtocol();
  const available = houseAutomationsScreensAvailable({ protocol, owner: true });
  const helpers = useHouseHelpers(burrow, { enabled: available });
  const sequences = useHouseSequences(burrow, { enabled: available });
  if (!available) return null;

  const w = houseAutomationsWords(locale).settings;
  const helperCount = helpers.data?.helpers.length ?? 0;
  const sequenceCount = sequences.data?.sequences.length ?? 0;

  return (
    <>
      <h3>{w.section}</h3>
      <div className={styles.ctl} data-house-settings-automations="helpers">
        <div className={styles.ctlTx}>
          <b>{w.helpersRow}</b>
          <small>
            {helpers.data ? (helperCount > 0 ? w.helpersCount(helperCount) : w.helpersNone) : w.helpersLine}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            aria-label={`${w.open}: ${w.helpersRow}`}
            onClick={() => onOpen('helpers')}
          >
            {w.open}
          </button>
        </div>
      </div>
      <div className={styles.ctl} data-house-settings-automations="sequences">
        <div className={styles.ctlTx}>
          <b>{w.sequencesRow}</b>
          <small>
            {sequences.data
              ? sequenceCount > 0
                ? w.sequencesCount(sequenceCount)
                : w.sequencesNone
              : w.sequencesLine}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            aria-label={`${w.open}: ${w.sequencesRow}`}
            onClick={() => onOpen('sequences')}
          >
            {w.open}
          </button>
        </div>
      </div>
    </>
  );
}

function HelperRow({
  item,
  locale,
  busy,
  onOperate,
}: {
  item: HouseHelperView;
  locale: string;
  busy: boolean;
  onOperate: (helperId: HouseHelperId, name: string, operation: HouseHelperOperation) => void;
}) {
  const w = houseAutomationsWords(locale).helpers;
  const c = w.controls;
  const { definition: def, state } = item;
  const kindLabel = w.kinds[def.kind];
  const valueText = formatHouseHelperValue(def, state, locale, Date.now());

  const [textDraft, setTextDraft] = useState(state.kind === 'text' ? state.value : '');
  const [dateDraft, setDateDraft] = useState(
    def.kind === 'datetime' && state.kind === 'datetime'
      ? helperDatetimeForHtmlInput(def.mode, state.value)
      : '',
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (state.kind === 'text') setTextDraft(state.value);
  }, [state]);

  useEffect(() => {
    if (def.kind === 'datetime' && state.kind === 'datetime') {
      setDateDraft(helperDatetimeForHtmlInput(def.mode, state.value));
    }
  }, [def, state]);

  if (def.kind === 'mode' && state.kind === 'mode') {
    return (
      <div className={styles.ctl} data-helper-id={def.id}>
        <div className={styles.ctlTx}>
          <b>{def.name}</b>
          <small>{`${kindLabel} · ${valueText}`}</small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={styles.sw}
            role="switch"
            aria-checked={state.on}
            aria-label={def.name}
            disabled={busy}
            onClick={() => onOperate(def.id, def.name, { op: state.on ? 'mode_off' : 'mode_on' })}
          />
        </div>
      </div>
    );
  }

  if (def.kind === 'number' && state.kind === 'number') {
    const canDec = state.value > def.min;
    const canInc = state.value < def.max;
    const canReset = state.value !== def.initial;
    return (
      <div className={cx(styles.ctl, later.ctlWrap)} data-helper-id={def.id}>
        <div className={styles.ctlTx}>
          <b>{def.name}</b>
          <small>{`${kindLabel} · ${interpolate(c.range, { min: def.min, max: def.max })}`}</small>
        </div>
        <div className={styles.ctlEnd}>
          <div className={styles.stepper}>
            <button
              type="button"
              aria-label={interpolate(c.lower, { name: def.name })}
              disabled={busy || !canDec}
              onClick={() => onOperate(def.id, def.name, { op: 'number_decrement' })}
            >
              −
            </button>
            <b>{valueText}</b>
            <button
              type="button"
              aria-label={interpolate(c.higher, { name: def.name })}
              disabled={busy || !canInc}
              onClick={() => onOperate(def.id, def.name, { op: 'number_increment' })}
            >
              +
            </button>
          </div>
          {canReset ? (
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              disabled={busy}
              onClick={() => onOperate(def.id, def.name, { op: 'number_set', value: def.initial })}
            >
              {c.reset}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (def.kind === 'timer' && state.kind === 'timer') {
    return (
      <div className={cx(styles.ctl, later.ctlWrap)} data-helper-id={def.id}>
        <div className={styles.ctlTx}>
          <b>{def.name}</b>
          <small>{`${kindLabel} · ${valueText}`}</small>
        </div>
        <div className={cx(styles.ctlEnd, later.sceneActions)}>
          {state.status === 'idle' ? (
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
              disabled={busy}
              onClick={() => onOperate(def.id, def.name, { op: 'timer_start' })}
            >
              {c.start}
            </button>
          ) : null}
          {state.status === 'running' ? (
            <>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                onClick={() => onOperate(def.id, def.name, { op: 'timer_pause' })}
              >
                {c.pause}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                onClick={() => onOperate(def.id, def.name, { op: 'timer_cancel' })}
              >
                {c.cancel}
              </button>
            </>
          ) : null}
          {state.status === 'paused' ? (
            <>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                disabled={busy}
                onClick={() => onOperate(def.id, def.name, { op: 'timer_resume' })}
              >
                {c.resume}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                onClick={() => onOperate(def.id, def.name, { op: 'timer_cancel' })}
              >
                {c.cancel}
              </button>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  if (def.kind === 'select' && state.kind === 'select') {
    return (
      <div className={cx(styles.ctl, later.ctlWrap)} data-helper-id={def.id}>
        <div className={styles.ctlTx}>
          <b>{def.name}</b>
          <small>{`${kindLabel} · ${valueText}`}</small>
        </div>
        <div className={later.helperControls}>
          {def.options.length <= 4 ? (
            <fieldset className={styles.pick} aria-label={def.name} style={{ border: 0 }}>
              {def.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={state.option === opt}
                  disabled={busy}
                  onClick={() => {
                    if (opt !== state.option) {
                      onOperate(def.id, def.name, { op: 'select_option', option: opt });
                    }
                  }}
                >
                  {opt}
                </button>
              ))}
            </fieldset>
          ) : (
            <select
              className={styles.select}
              aria-label={def.name}
              value={state.option}
              disabled={busy}
              onChange={(e) => onOperate(def.id, def.name, { op: 'select_option', option: e.target.value })}
            >
              {def.options.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
    );
  }

  if (def.kind === 'text' && state.kind === 'text') {
    const dirty = textDraft !== state.value;
    const valid = textDraft.length >= def.minLength && textDraft.length <= def.maxLength;
    return (
      <div className={cx(styles.ctl, later.ctlWrap)} data-helper-id={def.id}>
        <div className={styles.ctlTx}>
          <b>{def.name}</b>
          <small>{`${kindLabel} · ${valueText}`}</small>
        </div>
        <div className={later.helperFormRow}>
          <input
            type="text"
            className={styles.input}
            aria-label={def.name}
            maxLength={def.maxLength}
            value={textDraft}
            disabled={busy}
            onChange={(e) => {
              setTextDraft(e.target.value);
              setLocalError(null);
            }}
          />
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
            disabled={busy || !dirty}
            onClick={() => {
              if (!valid) {
                setLocalError(interpolate(c.invalidTextLength, { min: def.minLength, max: def.maxLength }));
                return;
              }
              setLocalError(null);
              onOperate(def.id, def.name, { op: 'text_set', value: textDraft });
            }}
          >
            {c.save}
          </button>
        </div>
        {localError ? (
          <p className={styles.errorNote} role="alert">
            {localError}
          </p>
        ) : null}
      </div>
    );
  }

  if (def.kind === 'datetime' && state.kind === 'datetime') {
    const inputType = def.mode === 'time' ? 'time' : def.mode === 'date' ? 'date' : 'datetime-local';
    const currentInput = helperDatetimeForHtmlInput(def.mode, state.value);
    const dirty = dateDraft !== currentInput;
    return (
      <div className={cx(styles.ctl, later.ctlWrap)} data-helper-id={def.id}>
        <div className={styles.ctlTx}>
          <b>{def.name}</b>
          <small>{`${kindLabel} · ${valueText}`}</small>
        </div>
        <div className={later.helperFormRow}>
          <input
            type={inputType}
            className={styles.input}
            aria-label={def.name}
            value={dateDraft}
            disabled={busy}
            onChange={(e) => {
              setDateDraft(e.target.value);
              setLocalError(null);
            }}
          />
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
            disabled={busy || !dirty || !dateDraft.trim()}
            onClick={() => {
              const normalized = normalizeHelperDatetimeInput(def.mode, dateDraft);
              if (!normalized) {
                setLocalError(c.invalidDatetime);
                return;
              }
              setLocalError(null);
              onOperate(def.id, def.name, { op: 'datetime_set', value: normalized });
            }}
          >
            {c.save}
          </button>
        </div>
        {localError ? (
          <p className={styles.errorNote} role="alert">
            {localError}
          </p>
        ) : null}
      </div>
    );
  }

  // Weekly schedule helper: live active/off status and read-only weekly time blocks.
  const blockLines = def.kind === 'schedule' ? formatHouseScheduleBlocks(def.blocks, locale) : [];
  return (
    <div className={cx(styles.ctl, later.ctlWrap)} data-helper-id={def.id}>
      <div className={styles.ctlTx}>
        <b>{def.name}</b>
        <small>{`${kindLabel} · ${valueText}`}</small>
      </div>
      <div className={later.helperBlocks}>
        <div className={styles.chips}>
          {blockLines.map((line) => (
            <span key={line} className={styles.chip}>
              {line}
            </span>
          ))}
        </div>
        <p className={later.helperScheduleNote}>{c.scheduleReadOnly}</p>
      </div>
    </div>
  );
}

/** Helpers list screen: inspect live values and operate every helper kind. */
export function HouseHelpersSubView({
  burrow,
  onToast,
}: {
  burrow: string;
  onToast: (message: string) => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseAutomationsWords(locale).helpers;
  const query = useHouseHelpers(burrow);
  const operate = useHouseHelperOperate(burrow);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleOperate = async (helperId: HouseHelperId, name: string, operation: HouseHelperOperation) => {
    setBusyId(helperId);
    setErrorMsg(null);
    try {
      await operate.mutateAsync({ helperId, operation });
      onToast(interpolate(w.controls.saved, { name }));
    } catch (err) {
      setErrorMsg(houseHelperErrorText(err, locale));
    } finally {
      setBusyId(null);
    }
  };

  const helpers = query.data?.helpers ?? [];

  return (
    <section aria-label={w.title}>
      <h3>{w.title}</h3>
      <p className={later.subHint}>{w.intro}</p>
      {errorMsg ? (
        <p className={styles.errorNote} role="alert">
          {errorMsg}
        </p>
      ) : null}
      {query.isPending ? (
        <p className={styles.hint} role="status">
          {w.loading}
        </p>
      ) : query.isError ? (
        <p className={styles.errorNote} role="alert">
          {w.failed}
        </p>
      ) : helpers.length === 0 ? (
        <p className={styles.hint}>{w.empty}</p>
      ) : (
        helpers.map((item) => (
          <HelperRow
            key={item.definition.id}
            item={item}
            locale={locale}
            busy={busyId === item.definition.id}
            onOperate={(id, name, op) => void handleOperate(id, name, op)}
          />
        ))
      )}
    </section>
  );
}

/** Named sequences list screen: pick any sequence to inspect its steps. */
export function HouseSequencesSubView({
  burrow,
  onSelect,
}: {
  burrow: string;
  onSelect: (sequenceId: string) => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseAutomationsWords(locale).sequences;
  const query = useHouseSequences(burrow);
  const sequences = query.data?.sequences ?? [];

  return (
    <section aria-label={w.title}>
      <h3>{w.title}</h3>
      <p className={later.subHint}>{w.intro}</p>
      {query.isPending ? (
        <p className={styles.hint} role="status">
          {w.loading}
        </p>
      ) : query.isError ? (
        <p className={styles.errorNote} role="alert">
          {w.failed}
        </p>
      ) : sequences.length === 0 ? (
        <p className={styles.hint}>{w.empty}</p>
      ) : (
        sequences.map((seq) => (
          <div key={seq.id} className={styles.ctl} data-sequence-id={seq.id}>
            <div className={styles.ctlTx}>
              <b>{seq.name}</b>
              <small>{`${w.stepCount(seq.steps.length)} · ${w.mode[seq.mode]}`}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                aria-label={`${w.view}: ${seq.name}`}
                onClick={() => onSelect(seq.id)}
              >
                {w.view}
              </button>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

/** Named sequence detail screen: shows mode and indented plain-words steps. */
export function HouseSequenceDetailSubView({ burrow, sequenceId }: { burrow: string; sequenceId: string }) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseAutomationsWords(locale).sequences;
  const seqQuery = useHouseSequences(burrow);
  const helpersQuery = useHouseHelpers(burrow);

  if (seqQuery.isPending) {
    return (
      <p className={styles.hint} role="status">
        {w.loading}
      </p>
    );
  }
  if (seqQuery.isError) {
    return (
      <p className={styles.errorNote} role="alert">
        {w.failed}
      </p>
    );
  }

  const sequences = seqQuery.data?.sequences ?? [];
  const sequence = sequences.find((s) => s.id === sequenceId);
  if (!sequence) {
    return <p className={styles.hint}>{w.notFound}</p>;
  }

  const summary = seqQuery.data?.summaries?.[sequence.id];
  const stepLines = houseSequenceStepLines(sequence, summary, locale, {
    helpers: helpersQuery.data?.helpers,
    sequences,
  });

  return (
    <section aria-label={sequence.name}>
      <h3>{sequence.name}</h3>
      <p className={later.subHint}>{`${w.stepCount(sequence.steps.length)} · ${w.mode[sequence.mode]}`}</p>
      <h3>{w.stepsHeading}</h3>
      {stepLines.length === 0 ? (
        <p className={styles.hint}>{w.noSteps}</p>
      ) : (
        <ul className={styles.moveLines}>
          {stepLines.map((line, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two steps may read the same
              key={`${line.text}-${i}`}
              className={line.depth > 0 ? styles.moveLineInner : undefined}
              style={line.depth > 0 ? { marginInlineStart: `${Math.min(line.depth, 4) * 18}px` } : undefined}
            >
              {line.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
