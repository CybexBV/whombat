/**
 * Where the device is: an address, or the link out of the browser's bar. What can't be an address on the home network
 * says why under the field, and what was typed stays.
 */
import {
  type HomeAddressProblem,
  homeAddressFrom,
  homeAddressProblemText,
} from '@whombat/client/home-box-app';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Input } from '../../../components/Input';
import { useWebI18n } from '../../../i18n/provider';
import s from './Connect.module.css';
import { useConnectFrame, useConnectWords } from './frame';

export function AddressField({
  label,
  initial = '',
  primary = true,
  disabled = false,
  focus = false,
  onAddress,
  children,
}: {
  label?: string | undefined;
  initial?: string | undefined;
  primary?: boolean;
  disabled?: boolean | undefined;
  /** The person just asked for it. */
  focus?: boolean;
  onAddress: (address: string) => void;
  /** What else says how to reach it, such as a port. */
  children?: ReactNode;
}) {
  const { tag } = useWebI18n();
  const w = useConnectWords();
  const frame = useConnectFrame();
  const [text, setText] = useState(initial);
  const [problem, setProblem] = useState<HomeAddressProblem | null>(null);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const offer = frame?.setAddressField;
  useEffect(() => {
    offer?.(() => {
      input.current?.focus();
      input.current?.scrollIntoView?.({ block: 'center' });
    });
    return () => offer?.(null);
  }, [offer]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it appears
  useEffect(() => {
    if (focus) input.current?.focus();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const read = homeAddressFrom(text);
    if ('problem' in read) {
      setProblem(read.problem);
      input.current?.focus();
      return;
    }
    setText(read.address);
    onAddress(read.address);
  };
  const where = frame?.story?.where;
  const says = problem ? homeAddressProblemText(problem, tag) : where;
  return (
    <form className={s.field} onSubmit={submit} autoComplete="off" data-connect-address="">
      <label htmlFor={id}>{label ?? frame?.page?.addressLabel ?? w.address.labelPlain}</label>
      <div className={s.entry}>
        <Input
          id={id}
          ref={input}
          value={text}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          inputMode="url"
          placeholder="192.168.1.20"
          invalid={!!problem}
          disabled={disabled}
          aria-describedby={says ? `${id}-says` : undefined}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setProblem(null);
          }}
        />
        <ButtonSubmit primary={primary} disabled={disabled}>
          {w.button.connect}
        </ButtonSubmit>
      </div>
      {says ? (
        <p
          id={`${id}-says`}
          role={problem ? 'alert' : undefined}
          className={problem ? s.bad : cx(s.small, s.mut)}
        >
          {says}
        </p>
      ) : null}
      {children}
    </form>
  );
}

function ButtonSubmit({
  children,
  primary,
  disabled,
}: {
  children: string;
  primary: boolean;
  disabled: boolean;
}) {
  return (
    <button type="submit" className={cx(s.button, primary && s.primary)} disabled={disabled}>
      {children}
    </button>
  );
}
