/**
 * Setting up one of the house's own integrations in House settings: any step an integration sends (fields, a button to
 * press, a code, a file, a pairing window, a choice, the question whether to set it up again), the waiting in between
 * and the end. Leaving the sheet or this view cancels the setup (the hook tells the box).
 */

import { BrandMark } from '@whombat/brand/react';
import { blobChunkSource } from '@whombat/client';
import {
  type FormValue,
  fieldLabel,
  fileLimits,
  fileProblem,
  formAnswer,
  formatCountdown,
  formProblems,
  houseNativeWords,
  houseSetupText,
  initialFormValues,
  integrationMark,
  integrationName,
  optionLabel,
  pinInput,
  pinReady,
  secondsLeft,
  setupDoneText,
  setupProblemLines,
  stepText,
} from '@whombat/client/house-native';
import {
  type BeginHouseSetup,
  type HouseSetupProblem,
  useHouseNativeAddToHouse,
  useHouseNativeSetup,
} from '@whombat/client/house-native/react';
import type { HouseIntegrationId, HouseSetupAnswer, HouseSetupStep, HouseSetupWords } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';

/** A setup from its first step to done, inside House settings or House setup. `onBack` closes it (cancelled, refused or finished). */
export function HouseSetupFlow({
  burrow,
  begin,
  onBack,
  onOpenInstance,
  addToHouse: shouldAddToHouse = true,
  onDone,
}: {
  burrow: string;
  begin: BeginHouseSetup;
  onBack: () => void;
  onOpenInstance?: (instanceId: string) => void;
  /** False during initial House setup before a house exists, so finishing does not call `house.settings`. */
  addToHouse?: boolean;
  /** Called once when the setup reaches `done`. */
  onDone?: (result: {
    instanceId: string;
    title: string;
    inHouse: boolean;
    sourceId: string | null;
  }) => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseNativeWords(locale);
  const setup = useHouseNativeSetup(burrow, { addToHouse: shouldAddToHouse });
  const addToHouse = useHouseNativeAddToHouse(burrow);
  const [inHouseNow, setInHouseNow] = useState(false);
  const view = setup.view;
  const start = useRef(setup.begin);
  start.current = setup.begin;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const notifiedInstance = useRef<string | null>(null);
  // Idle after it was under way means cancelled or declined: the flow closes.
  const wasActive = useRef(false);
  if (view.phase !== 'idle') wasActive.current = true;

  useEffect(() => {
    // Strict mode mounts twice; the hook cancels the first setup when it unmounts, so this starts one again.
    notifiedInstance.current = null;
    void start.current(begin);
  }, [begin]);

  useEffect(() => {
    if (wasActive.current && view.phase === 'idle') onBack();
  }, [view.phase, onBack]);

  useEffect(() => {
    if (view.phase !== 'done' || !doneRef.current) return;
    if (notifiedInstance.current === view.instanceId) return;
    notifiedInstance.current = view.instanceId;
    doneRef.current({
      instanceId: view.instanceId,
      title: view.title,
      inHouse: view.inHouse,
      sourceId: view.sourceId ?? null,
    });
  }, [view]);

  const name = integrationName(begin.integration);

  return (
    <section aria-label={name}>
      <div className={styles.nativeHead}>
        <span className={styles.nativeMark}>
          <BrandMark mark={integrationMark(begin.integration)} size={22} />
        </span>
        <h3 className={styles.nativeTitle}>{begin.found?.name ?? name}</h3>
      </div>

      {view.phase === 'idle' || view.phase === 'starting' ? (
        <div className={styles.nativeWait} role="status">
          <b>{view.phase === 'starting' && view.startingService ? w.addSource.starting : w.setup.working}</b>
          {view.phase === 'starting' && view.startingService ? (
            <small>{w.addSource.startingLine}</small>
          ) : null}
        </div>
      ) : view.phase === 'step' ? (
        <HouseSetupStepCard
          key={`${view.setupId}:${view.step.kind}:${view.step.stepKey}`}
          integration={begin.integration}
          step={view.step}
          words={view.words}
          problem={view.problem}
          busy={view.busy}
          locale={locale}
          onAnswer={(answer) => void setup.answer(answer)}
          onFile={(file) => void setup.sendFile(blobChunkSource(file))}
          onCancel={() => setup.cancel()}
        />
      ) : view.phase === 'done' ? (
        (() => {
          const inHouse = view.inHouse || inHouseNow;
          const text = setupDoneText({ title: view.title, inHouse }, view.purpose, locale);
          return (
            <div className={styles.nativeDone} role="status">
              <b>{text.title}</b>
              <p>{text.line}</p>
              <div className={styles.rowEnd}>
                {shouldAddToHouse && !inHouse ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={addToHouse.isPending}
                    onClick={async () => {
                      await addToHouse.mutateAsync({ instanceId: view.instanceId }).catch(() => false);
                      setInHouseNow(true);
                    }}
                  >
                    {w.setup.addToHouse}
                  </button>
                ) : null}
                {onOpenInstance ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => onOpenInstance(view.instanceId)}
                  >
                    {w.setup.openIntegration}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                  onClick={onBack}
                >
                  {w.setup.done}
                </button>
              </div>
            </div>
          );
        })()
      ) : (
        <SetupFailed
          view={view}
          locale={locale}
          onTryAgain={() => void setup.begin(begin)}
          onClose={onBack}
        />
      )}
    </section>
  );
}

function SetupFailed({
  view,
  locale,
  onTryAgain,
  onClose,
}: {
  view: Extract<ReturnType<typeof useHouseNativeSetup>['view'], { phase: 'failed' }>;
  locale: string;
  onTryAgain: () => void;
  onClose: () => void;
}) {
  const w = houseNativeWords(locale);
  const lines =
    view.why === 'gate'
      ? { text: w.addSource.gateClosed, hint: null, detail: null }
      : view.why === 'expired'
        ? { text: w.setup.expired, hint: null, detail: null }
        : view.problem
          ? setupProblemLines(view.problem, locale, view.words)
          : { text: w.setup.failed, hint: null, detail: view.message };
  return (
    <div className={styles.nativeDone} role="alert">
      <p className={styles.nativeProblem}>{lines.text}</p>
      {lines.hint ? <p className={styles.hint}>{lines.hint}</p> : null}
      <MoreDetail detail={lines.detail} label={w.setup.moreDetail} />
      <div className={styles.rowEnd}>
        <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={onClose}>
          {w.setup.close}
        </button>
        {view.why !== 'gate' ? (
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
            onClick={onTryAgain}
          >
            {w.setup.tryAgain}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The device's or integration's own words, folded away (they are English and only sometimes useful). */
export function MoreDetail({ detail, label }: { detail: string | null; label: string }) {
  if (!detail) return null;
  return (
    <details className={styles.nativeDetail}>
      <summary>{label}</summary>
      <p>{detail}</p>
    </details>
  );
}

/** Ticks once a second while `on`, for the countdowns. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return now;
}

export interface HouseSetupStepCardProps {
  integration: HouseIntegrationId;
  step: HouseSetupStep;
  words: HouseSetupWords | null;
  problem: HouseSetupProblem | null;
  busy: { since: number; progress: number | null } | null;
  locale: string;
  onAnswer: (answer: HouseSetupAnswer) => void;
  onFile: (file: File) => void;
  onCancel: () => void;
}

/** One step of any integration's setup, with Continue and Cancel. */
export function HouseSetupStepCard(props: HouseSetupStepCardProps) {
  const { integration, step, words, problem, busy, locale, onAnswer, onFile, onCancel } = props;
  const w = houseNativeWords(locale).setup;
  const formId = useId();
  const [values, setValues] = useState<Record<string, FormValue>>(() =>
    step.kind === 'form' ? initialFormValues(step.fields) : {},
  );
  const [tried, setTried] = useState(false);
  const [pin, setPin] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(step.kind === 'choose' ? step.choices.filter((c) => c.chosen).map((c) => c.key) : []),
  );
  const waits = step.kind === 'press_button' || step.kind === 'pairing_window';
  const now = useNow(Boolean(busy) && waits);

  const problems = step.kind === 'form' ? formProblems(step.fields, values) : {};
  const fileIssue = step.kind === 'file' && file ? fileProblem(file, step) : null;
  const canContinue =
    !busy &&
    (step.kind === 'form'
      ? !tried || Object.keys(problems).length === 0
      : step.kind === 'pin'
        ? pinReady(step, pin)
        : step.kind === 'file'
          ? Boolean(file) && !fileIssue
          : true);

  const submit = () => {
    if (busy) return;
    switch (step.kind) {
      case 'form':
        setTried(true);
        if (Object.keys(problems).length > 0) return;
        onAnswer(formAnswer(step.fields, values));
        return;
      case 'press_button':
        onAnswer({ kind: 'pressed' });
        return;
      case 'pairing_window':
        onAnswer({ kind: 'pairing_open' });
        return;
      case 'pin':
        if (pinReady(step, pin)) onAnswer({ kind: 'pin', pin });
        return;
      case 'file':
        if (file && !fileIssue) onFile(file);
        return;
      case 'choose':
        onAnswer({ kind: 'choose', keys: step.choices.filter((c) => chosen.has(c.key)).map((c) => c.key) });
        return;
      case 'confirm':
        onAnswer({ kind: 'confirm', confirmed: true });
        return;
    }
  };

  const shownProblem = problem ? setupProblemLines(problem, locale, words) : null;
  // A field that already shows the same advice under itself keeps it there only.
  const fieldHints = new Set(step.kind === 'form' ? step.fields.map((f) => f.hintKey).filter(Boolean) : []);
  const problemLines =
    shownProblem && problem?.hintKey && fieldHints.has(problem.hintKey)
      ? { ...shownProblem, hint: null }
      : shownProblem;
  const continueLabel =
    step.kind === 'pairing_window' ? w.startPairing : step.kind === 'confirm' ? w.confirmYes : w.continue;

  return (
    <form
      id={formId}
      className={styles.nativeStep}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className={styles.nativeLead}>{stepText(step, integration, locale, words)}</p>

      {problemLines ? (
        <div className={styles.nativeProblemBox} role="alert">
          <p className={styles.nativeProblem}>{problemLines.text}</p>
          {problemLines.hint ? <p className={styles.hint}>{problemLines.hint}</p> : null}
          <MoreDetail detail={problemLines.detail} label={w.moreDetail} />
        </div>
      ) : null}

      {step.kind === 'form'
        ? step.fields.map((field) => (
            <SetupField
              key={field.key}
              field={field}
              value={values[field.key] ?? ''}
              problem={tried ? (problems[field.key] ?? null) : null}
              disabled={Boolean(busy)}
              locale={locale}
              words={words}
              onChange={(v) => setValues((prev) => ({ ...prev, [field.key]: v }))}
            />
          ))
        : null}

      {step.kind === 'pin' ? (
        <label className={styles.fieldCol}>
          <span className={styles.fieldLabel}>{w.code}</span>
          <input
            className={cx(styles.input, styles.nativeCode)}
            value={pin}
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={step.length}
            autoComplete="one-time-code"
            spellCheck={false}
            disabled={Boolean(busy)}
            onChange={(e) => setPin(pinInput(step, e.target.value))}
          />
          <small className={styles.nativeFieldHint}>{interpolate(w.codeHint, { length: step.length })}</small>
        </label>
      ) : null}

      {step.kind === 'file' ? (
        <SetupFilePicker
          step={step}
          file={file}
          issue={fileIssue}
          progress={busy?.progress ?? null}
          disabled={Boolean(busy)}
          locale={locale}
          onPick={setFile}
        />
      ) : null}

      {step.kind === 'choose' ? (
        <SetupChoices
          step={step}
          chosen={chosen}
          disabled={Boolean(busy)}
          locale={locale}
          onChange={setChosen}
        />
      ) : null}

      {waits && busy ? (
        <div className={styles.nativeWait} role="status">
          <b>{step.kind === 'press_button' ? w.waitingButton : w.listening}</b>
          <small>
            {interpolate(w.waitLeft, { time: formatCountdown(secondsLeft(busy.since, step.seconds, now)) })}
          </small>
        </div>
      ) : null}
      {busy && !waits && step.kind !== 'file' ? (
        <p className={styles.hint} role="status">
          {w.working}
        </p>
      ) : null}

      <div className={cx(styles.rowEnd, styles.nativeActions)}>
        {step.kind === 'confirm' ? (
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={Boolean(busy)}
            onClick={() => onAnswer({ kind: 'confirm', confirmed: false })}
          >
            {w.confirmNo}
          </button>
        ) : (
          <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={onCancel}>
            {w.cancel}
          </button>
        )}
        <button
          type="submit"
          className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
          disabled={!canContinue}
        >
          {continueLabel}
        </button>
      </div>
      <p className={styles.nativeFoot}>{w.leaveCancels}</p>
    </form>
  );
}

function SetupField({
  field,
  value,
  problem,
  disabled,
  locale,
  words,
  onChange,
}: {
  field: Extract<HouseSetupStep, { kind: 'form' }>['fields'][number];
  value: FormValue;
  problem: 'required' | 'number' | null;
  disabled: boolean;
  locale: string;
  words: HouseSetupWords | null;
  onChange: (value: FormValue) => void;
}) {
  const w = houseNativeWords(locale).setup;
  const id = useId();
  const label = fieldLabel(field, locale, words);
  const hint = houseSetupText(field.hintKey, locale, words);
  const [copied, setCopied] = useState(false);
  const hintId = hint ? `${id}-hint` : undefined;
  const problemId = problem ? `${id}-problem` : undefined;
  const describedBy = [hintId, problemId].filter(Boolean).join(' ') || undefined;

  if (field.readOnly) {
    const shown = String(field.value ?? value ?? '');
    return (
      <div className={styles.fieldCol}>
        <span className={styles.fieldLabel} id={`${id}-label`}>
          {label}
        </span>
        <div className={styles.fieldRow}>
          <output className={styles.nativeCopyValue} aria-labelledby={`${id}-label`}>
            {shown}
          </output>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            onClick={() => {
              void navigator.clipboard?.writeText(shown).then(
                () => setCopied(true),
                () => undefined,
              );
            }}
          >
            {copied ? w.copied : w.copy}
          </button>
        </div>
        {hint ? <small className={styles.nativeFieldHint}>{hint}</small> : null}
      </div>
    );
  }

  if (field.kind === 'toggle') {
    return (
      <div className={cx(styles.ctl, styles.nativeToggle)}>
        <div className={styles.ctlTx}>
          <b id={`${id}-label`}>{label}</b>
          {hint ? <small id={hintId}>{hint}</small> : null}
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            role="switch"
            className={styles.sw}
            aria-checked={value === true}
            aria-labelledby={`${id}-label`}
            aria-describedby={hintId}
            disabled={disabled}
            onClick={() => onChange(value !== true)}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.fieldCol}>
      <label className={styles.fieldLabel} htmlFor={id}>
        {label}
      </label>
      {field.kind === 'select' ? (
        <select
          id={id}
          className={cx(styles.select, styles.nativeSelect)}
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        >
          {(field.options ?? []).map((opt) => (
            <option key={opt} value={opt}>
              {optionLabel(field, opt, locale, words)}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className={styles.input}
          type={field.kind === 'secret' ? 'password' : 'text'}
          inputMode={field.kind === 'number' ? 'decimal' : field.kind === 'host' ? 'url' : undefined}
          autoComplete={field.kind === 'secret' ? 'new-password' : 'off'}
          spellCheck={false}
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          required={!field.optional}
          aria-invalid={problem ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {hint ? (
        <small className={styles.nativeFieldHint} id={hintId}>
          {hint}
        </small>
      ) : null}
      {problem ? (
        <small className={styles.nativeFieldProblem} id={problemId}>
          {problem === 'number' ? w.notANumber : w.required}
        </small>
      ) : null}
    </div>
  );
}

function SetupFilePicker({
  step,
  file,
  issue,
  progress,
  disabled,
  locale,
  onPick,
}: {
  step: Extract<HouseSetupStep, { kind: 'file' }>;
  file: File | null;
  issue: ReturnType<typeof fileProblem>;
  progress: number | null;
  disabled: boolean;
  locale: string;
  onPick: (file: File | null) => void;
}) {
  const w = houseNativeWords(locale).setup;
  const limits = fileLimits(step, locale);
  return (
    <div className={styles.fieldCol}>
      <div className={styles.fieldRow}>
        <label className={cx(styles.btn, styles.btnSm, styles.nativeFileBtn)}>
          {w.pickFile}
          <input
            type="file"
            className={styles.nativeFileInput}
            accept={step.accept.join(',')}
            disabled={disabled}
            onChange={(e) => onPick(e.target.files?.[0] ?? null)}
          />
        </label>
        {file ? <span className={styles.val}>{file.name}</span> : null}
      </div>
      <small className={styles.nativeFieldHint}>{interpolate(w.fileTypes, limits)}</small>
      {issue ? (
        <small className={styles.nativeFieldProblem} role="alert">
          {issue === 'empty'
            ? w.fileEmpty
            : issue === 'too_large'
              ? interpolate(w.fileTooLarge, { size: limits.size })
              : interpolate(w.fileWrongType, { types: limits.types })}
        </small>
      ) : null}
      {progress !== null ? (
        <p className={styles.hint} role="status">
          {interpolate(w.sending, { percent: `${Math.round(progress * 100)}%` })}
        </p>
      ) : null}
    </div>
  );
}

function SetupChoices({
  step,
  chosen,
  disabled,
  locale,
  onChange,
}: {
  step: Extract<HouseSetupStep, { kind: 'choose' }>;
  chosen: ReadonlySet<string>;
  disabled: boolean;
  locale: string;
  onChange: (next: ReadonlySet<string>) => void;
}) {
  const w = houseNativeWords(locale).setup;
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle
      ? step.choices.filter(
          (c) => c.name.toLowerCase().includes(needle) || c.key.toLowerCase().includes(needle),
        )
      : step.choices;
  }, [q, step.choices]);
  const set = (keys: Iterable<string>, on: boolean) => {
    const next = new Set(chosen);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    onChange(next);
  };
  return (
    <div className={styles.fieldCol}>
      {step.choices.length > 8 ? (
        <input
          type="search"
          className={styles.input}
          value={q}
          placeholder={w.search}
          aria-label={w.search}
          onChange={(e) => setQ(e.target.value)}
        />
      ) : null}
      <div className={cx(styles.fieldRow, styles.nativeChooseBar)}>
        <small className={styles.nativeFieldHint}>
          {interpolate(w.chosen, { chosen: chosen.size, total: step.choices.length })}
        </small>
        <span className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={disabled}
            onClick={() =>
              set(
                shown.map((c) => c.key),
                true,
              )
            }
          >
            {w.chooseAll}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={disabled}
            onClick={() =>
              set(
                shown.map((c) => c.key),
                false,
              )
            }
          >
            {w.chooseNone}
          </button>
        </span>
      </div>
      <ul className={styles.nativeChoices}>
        {shown.map((c) => (
          <li key={c.key}>
            <label>
              <input
                type="checkbox"
                checked={chosen.has(c.key)}
                disabled={disabled}
                onChange={(e) => set([c.key], e.target.checked)}
              />
              <span>{c.name}</span>
              <small className={styles.val}>{c.key}</small>
            </label>
          </li>
        ))}
      </ul>
      {shown.length === 0 ? <p className={styles.hint}>{w.noMatch}</p> : null}
    </div>
  );
}
