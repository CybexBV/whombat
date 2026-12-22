/** What the energy card and the setup page share: the place they read, the chip and the fields of a form. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type EnergyField,
  type EnergyForm,
  type EnergyPart,
  type EnergyPlace,
  type EnergySetup,
  type EnergySetupView,
  type EnergyTone,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import type { HomeEnergySetupPlace, HomeEnergySetupState } from '@whombat/client/home-box-app/react';
import { Lightbulb } from 'lucide-react';
import { type ReactNode, useId, useMemo, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import type { HomeBoxHere } from '../homeBoxApp/context';
import s from './HomeEnergySetup.module.css';

const onVisible = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};
/** The page is in the window's front tab: only then does anything ask the box again and again. */
const useInSight = () => useSyncExternalStore(onVisible, () => document.visibilityState !== 'hidden');

export function useEnergySetupPlace(here: HomeBoxHere | null, o: HomeViewOptions): HomeEnergySetupPlace {
  const state = here?.state ?? null;
  const inSight = useInSight();
  return useMemo(
    () => ({
      app: here?.app ?? null,
      version: here?.version ?? null,
      role: here?.role ?? null,
      route: state?.phase === 'open' ? state.route : null,
      connected: state?.phase === 'open',
      o,
      inSight,
    }),
    [here?.app, here?.version, here?.role, state, o, inSight],
  );
}

export function EnergyChip({ text, tone }: { text: string; tone: EnergyTone }) {
  return (
    <span className={cx(s.chip, tone !== 'plain' && s[tone])} data-energy-tone={tone}>
      {text}
    </span>
  );
}

/** One question. Nothing is filled in beforehand; what Home thinks stands under it, to take over with one tap. */
export function EnergyFieldRow({
  at,
  field,
  form,
  onChange,
  guess = null,
  wrong,
  locale,
}: {
  /** Where the field is on the page, to put the cursor in it from elsewhere. */
  at: string;
  field: EnergyField;
  form: EnergyForm;
  onChange: (key: string, value: string) => void;
  guess?: { value: string; label: string } | null;
  wrong: string | null;
  locale: string | null | undefined;
}) {
  const id = useId();
  const value = form[field.key] ?? '';
  const set = (next: string) => onChange(field.key, next);
  const described = [field.hint ? `${id}-hint` : null, wrong ? `${id}-wrong` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={s.field} data-energy-at={`${at}:${field.key}`}>
      {field.kind === 'choice' ? (
        <>
          <span className={s.fieldName} aria-hidden="true">
            {field.label}
          </span>
          <SegmentedControl
            variant="soft"
            role="radiogroup"
            label={field.label}
            options={field.choices}
            value={value}
            onChange={set}
            describedBy={described || undefined}
          />
        </>
      ) : (
        <>
          <label htmlFor={id}>{field.label}</label>
          <span className={s.entry}>
            <input
              id={id}
              type={field.kind === 'time' ? 'time' : 'text'}
              inputMode={field.kind === 'time' ? undefined : 'decimal'}
              autoComplete="off"
              value={value}
              aria-invalid={wrong ? true : undefined}
              aria-describedby={described || undefined}
              placeholder={
                field.kind === 'number' ? homeEnergySetupWords(locale).equipment.notYet : undefined
              }
              onChange={(e) => set(e.target.value)}
            />
            {field.unit ? <span>{field.unit}</span> : null}
          </span>
          {field.taps.length ? (
            // biome-ignore lint/a11y/useSemanticElements: shortcuts for the field above, not a set of fields
            <div className={s.taps} role="group" aria-label={field.label}>
              {field.taps.map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={value === String(n)}
                  onClick={() => set(String(n))}
                >
                  {n} {field.unit}
                </button>
              ))}
            </div>
          ) : null}
        </>
      )}
      {guess ? (
        <button type="button" className={s.guess} onClick={() => set(guess.value)}>
          <Icon icon={Lightbulb} size={14} />
          {guess.label}
        </button>
      ) : null}
      {wrong ? (
        <p className={s.wrong} id={`${id}-wrong`} role="alert">
          {wrong}
        </p>
      ) : null}
      {field.hint ? <small id={`${id}-hint`}>{field.hint}</small> : null}
    </div>
  );
}

export function EnergySaid({ children, wrong = false }: { children: ReactNode; wrong?: boolean }) {
  return children ? (
    <p className={wrong ? s.wrong : s.quiet} role={wrong ? 'alert' : 'status'}>
      {children}
    </p>
  ) : null;
}

export interface EnergyPartProps {
  place: HomeEnergySetupPlace;
  state: HomeEnergySetupState;
  setup: EnergySetup;
  view: EnergySetupView;
  o: HomeViewOptions;
  go: (to: EnergyPlace) => void;
}

export function PartHead({ part, title, lead }: { part: EnergyPart; title: string; lead?: string }) {
  return (
    <header>
      <h2 tabIndex={-1} data-energy-at={part}>
        {title}
      </h2>
      {lead ? <p>{lead}</p> : null}
    </header>
  );
}

/** What went wrong with a switch, where it was pressed. */
export function SwitchProblem({ state, at }: { state: HomeEnergySetupState; at: string }) {
  return state.problem?.at === at ? <EnergySaid wrong>{state.problem.text}</EnergySaid> : null;
}
