/** The fields, choices and outcomes that connecting something, Weather and routine triggers share on the web. */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type ConnectionRow,
  type ConnectionsWords,
  connectionDay,
  connectionIdentityText,
  connectionsWords,
  connectionUndoText,
  fillWords,
  fingerprintGroups,
} from '@whombat/client/home-box-app';
import type { LoginFieldsHook } from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck, Fingerprint, Undo2 } from 'lucide-react';
import {
  type ComponentPropsWithoutRef,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { Button, Notice } from '../homeBox/householdParts';
import { LinkButton } from './connect/frame';
import s from './HomeConnections.module.css';

type FieldProps = { label: string; hint?: string | null | undefined; error?: string | null | undefined };

export function TextField({
  label,
  hint,
  error,
  ...input
}: FieldProps & ComponentPropsWithoutRef<typeof Input>) {
  const id = useId();
  const says = error || hint;
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        autoComplete="off"
        spellCheck={false}
        invalid={!!error}
        aria-describedby={says ? `${id}-says` : undefined}
        {...input}
      />
      {says ? (
        <span id={`${id}-says`} className={error ? s.error : s.hint} role={error ? 'alert' : undefined}>
          {says}
        </span>
      ) : null}
    </div>
  );
}

export function SelectField({
  label,
  hint,
  children,
  ...select
}: FieldProps & ComponentPropsWithoutRef<'select'>) {
  const id = useId();
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <select id={id} aria-describedby={hint ? `${id}-says` : undefined} {...select}>
        {children}
      </select>
      {hint ? (
        <span id={`${id}-says`} className={s.hint}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function Tick({
  label,
  hint,
  checked,
  onChange,
  disabled,
  data,
}: {
  label: ReactNode;
  hint?: string | null | undefined;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean | undefined;
  data?: string | undefined;
}) {
  return (
    <label className={s.tick} data-home-tick={data}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span>
        {label}
        {hint ? <small>{hint}</small> : null}
      </span>
    </label>
  );
}

export function Ticks<T extends string>({
  label,
  all,
  names,
  chosen,
  error,
  onChange,
}: {
  label: string;
  error?: string | null | undefined;
  all: readonly T[];
  names: (one: T) => string;
  chosen: readonly T[];
  onChange: (one: T, on: boolean) => void;
}) {
  if (!all.length) return null;
  return (
    <fieldset className={s.group}>
      <legend className={s.legend}>{label}</legend>
      <div className={s.ticks}>
        {all.map((one) => (
          <Tick
            key={one}
            label={names(one)}
            checked={chosen.includes(one)}
            onChange={(on) => onChange(one, on)}
          />
        ))}
      </div>
      {error ? (
        <span role="alert" className={s.error}>
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}

export function Options<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string; hint?: string | null; disabled?: boolean }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className={cx(s.group, s.options)}>
      <legend className={s.legend}>{label}</legend>
      {options.map((o) => (
        <label key={o.value} className={s.option} data-home-option={o.value}>
          <input
            type="radio"
            name={name}
            checked={value === o.value}
            disabled={o.disabled}
            onChange={() => onChange(o.value)}
          />
          <span>
            <b>{o.label}</b>
            {o.hint ? <small>{o.hint}</small> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Never offered to a password manager, never filled by one, and shown only while the person asks. */
export function SecretField({
  label,
  hint,
  error,
  login,
  w,
  disabled,
}: FieldProps & { login: LoginFieldsHook; w: ConnectionsWords; disabled?: boolean }) {
  const id = useId();
  const says = error || hint;
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <div className={s.secret}>
        <Input
          id={id}
          type={login.shown ? 'text' : 'password'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          data-1p-ignore=""
          data-lpignore="true"
          invalid={!!error}
          disabled={disabled}
          aria-describedby={says ? `${id}-says` : undefined}
          value={login.secret}
          onChange={(event) => login.setSecret(event.currentTarget.value)}
        />
        <Button
          onClick={() => login.show(!login.shown)}
          label={`${login.shown ? w.login.hide : w.login.show} · ${label}`}
        >
          {login.shown ? w.login.hide : w.login.show}
        </Button>
      </div>
      {says ? (
        <span id={`${id}-says`} className={error ? s.error : s.hint} role={error ? 'alert' : undefined}>
          {says}
        </span>
      ) : null}
    </div>
  );
}

/** Runs `hide` when the page goes out of sight, before the browser can keep a picture of it. */
export function useHidden(hide: () => void) {
  const now = useRef(hide);
  now.current = hide;
  useLayoutEffect(() => {
    const visibility = () => {
      if (document.hidden) now.current();
    };
    const leaving = () => now.current();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leaving);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leaving);
    };
  }, []);
}

/** Why nothing can be asked now, in the words of the shared list; null when it can. */
export function AccessNotice({
  access,
  w,
}: {
  access: keyof ConnectionsWords['access'] | 'ready';
  w: ConnectionsWords;
}) {
  if (access === 'ready') return null;
  return (
    <Notice icon={CircleAlert} role="status" data={`setup-${access}`}>
      {w.access[access]}
    </Notice>
  );
}

/** Who answered, for the owner to check before a login goes there; old and new side by side when they differ. */
export function Identities({
  sides,
  w,
  o,
}: {
  sides: readonly { key: string; label: string | null; identity: NonNullable<ConnectionRow['identity']> }[];
  w: ConnectionsWords;
  o: HomeViewOptions;
}) {
  // Two certificates often carry the same name and date: only their fingerprints tell them apart.
  const [shown, show] = useState(sides.length > 1);
  return (
    <>
      <div className={s.identities}>
        {sides.map((side) => (
          <div key={side.key} className={s.identity} data-home-identity={side.key}>
            {side.label ? <span className={s.hint}>{side.label}</span> : null}
            <b>{connectionIdentityText(side.identity, w)}</b>
            {side.identity.kind === 'certificate' ? (
              <>
                <span className={s.hint}>
                  {fillWords(w.identity.until, { date: connectionDay(side.identity.until, o) })}
                </span>
                {shown ? (
                  <p className={s.fingerprint}>{fingerprintGroups(side.identity.fingerprint).join(' ')}</p>
                ) : null}
              </>
            ) : null}
          </div>
        ))}
      </div>
      {sides.some((x) => x.identity.kind === 'certificate') ? (
        <div>
          <LinkButton icon={Fingerprint} aria-expanded={shown} onClick={() => show(!shown)}>
            {shown ? w.identity.hide : w.identity.show}
          </LinkButton>
          {shown ? <p className={s.hint}>{w.identity.compare}</p> : null}
        </div>
      ) : null}
    </>
  );
}

/** What a change came to: a problem, or saved with Undo while the box still takes it. */
export function ChangeOutcome({
  change,
  problem,
  saved,
  o,
}: {
  change: {
    busy: string | null;
    problem: { is: string } | null;
    saved: { undo: string | null; undoUntil: string | null } | null;
    undone: boolean;
    confirm: () => unknown;
    undo: () => unknown;
  };
  problem: string | null;
  saved: string;
  o: HomeViewOptions;
}) {
  const w = connectionsWords(o.locale);
  if (problem)
    return (
      <Notice
        icon={CircleAlert}
        tone="warn"
        role="status"
        data="setup-problem"
        action={
          change.problem?.is === 'lost' ? (
            <Button primary disabled={!!change.busy} onClick={() => void change.confirm()}>
              {w.lostTry}
            </Button>
          ) : undefined
        }
      >
        {problem}
      </Notice>
    );
  if (!change.saved) return null;
  return (
    <Notice
      icon={CircleCheck}
      role="status"
      data="setup-saved"
      action={
        change.saved.undo && !change.undone ? (
          <Button icon={Undo2} disabled={!!change.busy} onClick={() => void change.undo()}>
            {w.undo}
          </Button>
        ) : undefined
      }
    >
      {change.undone ? w.undone : saved}
      {change.saved.undoUntil && !change.undone ? (
        <small className={s.hint}> {connectionUndoText(change.saved.undoUntil, o)}</small>
      ) : null}
    </Notice>
  );
}

/** Focus goes to a step's title, so a screen reader starts at its top and never on a button that saves. */
export function useStepFocus(step: string) {
  const title = useRef<HTMLSpanElement>(null);
  const before = useRef(step);
  useEffect(() => {
    if (before.current !== step) title.current?.focus();
    before.current = step;
  }, [step]);
  return title;
}
