/**
 * The pieces the assistant's pages of Settings share: the card at the top, a group of rows under its label, a row that
 * opens an editor (or another page), a row with a switch, and the editor that takes the page's place until Cancel or
 * Save. An editor is a step on the same page: its own title, a way back, and Cancel and Save at its foot.
 */
import { Link } from '@tanstack/react-router';
import { Check, ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Toggle } from '../../../components/Toggle';
import s from './Assist.module.css';

/** The card at the top of a page: a picture or mark, a title, a line, and its one button. */
export function Hero({
  picture,
  title,
  line,
  action,
  character = false,
  data,
}: {
  picture: ReactNode;
  title: ReactNode;
  line?: ReactNode;
  action?: ReactNode;
  /** The assistant's own picture on its tint, standing on the card's foot. */
  character?: boolean;
  data?: string;
}) {
  return (
    <div className={cx(s.hero, character && s.character)} data-assist-hero={data ?? ''}>
      {picture}
      <div className={s.heroText}>
        <p className={s.heroTitle}>{title}</p>
        {line}
      </div>
      {action}
    </div>
  );
}

/** A group of rows under its small label; `id` is a place a link can land on (`#model`). */
export function Group({
  label,
  id,
  children,
  data,
}: {
  label?: string;
  id?: string;
  children: ReactNode;
  data?: string;
}) {
  const labelId = useId();
  return (
    <section
      id={id}
      className={s.stack}
      aria-labelledby={label ? labelId : undefined}
      data-assist-group={data ?? ''}
    >
      {label ? (
        <h2 id={labelId} className={s.label}>
          {label}
        </h2>
      ) : null}
      <div className={s.group}>{children}</div>
    </section>
  );
}

interface RowProps {
  icon: LucideIcon;
  title: ReactNode;
  line?: ReactNode;
  /** What sits at the row's end instead of a chevron (a value, a button). */
  end?: ReactNode;
  data?: string;
  ariaLabel?: string;
}

function RowBody({ icon, title, line, end, chevron }: RowProps & { chevron: boolean }) {
  return (
    <>
      <Icon icon={icon} size={20} className={s.icon} />
      <span className={s.rowText}>
        {title}
        {line ? <span className={s.rowLine}>{line}</span> : null}
      </span>
      {end}
      {chevron ? <Icon icon={ChevronRight} size={17} className={s.chevron} /> : null}
    </>
  );
}

/** A row that opens an editor on this page. */
export function ButtonRow({ onOpen, opens, ...row }: RowProps & { onOpen: () => void; opens: string }) {
  return (
    <button
      type="button"
      className={s.row}
      onClick={onOpen}
      data-assist-opens={opens}
      aria-label={row.ariaLabel}
    >
      <RowBody {...row} chevron={!row.end} />
    </button>
  );
}

/** A row that goes to another page or detail page of Settings, or another place in the app. */
export function LinkRow({
  search,
  to = '/settings',
  ...row
}: RowProps & { search?: Record<string, string>; to?: string }) {
  return (
    <Link
      to={to}
      search={search as never}
      className={s.row}
      data-settings-detail={row.data}
      aria-label={row.ariaLabel}
    >
      <RowBody {...row} chevron />
    </Link>
  );
}

/** A row that only says something. */
export function InfoRow(row: RowProps) {
  return (
    <div className={s.row} data-assist-row={row.data ?? ''}>
      <RowBody {...row} chevron={false} />
    </div>
  );
}

/** A row with a switch: the row's title names it. */
export function SwitchRow({
  icon,
  title,
  line,
  checked,
  onChange,
  disabled,
}: {
  icon: LucideIcon;
  title: string;
  line?: ReactNode;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={s.row}>
      <Icon icon={icon} size={20} className={s.icon} />
      <span className={s.rowText}>
        <label htmlFor={id}>{title}</label>
        {line ? <span className={s.rowLine}>{line}</span> : null}
      </span>
      <Toggle id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

/** Words under a row (a link that undoes something). */
export function RowMore({ children }: { children: ReactNode }) {
  return <div className={cx(s.rowMore, s.rowLine)}>{children}</div>;
}

/** One choice in an editor: a radio drawn as a row, ticked when picked. */
export function Option({
  name,
  value,
  checked,
  onPick,
  label,
  picture,
  extra,
  disabled,
  data,
  describedBy,
}: {
  name: string;
  value: string;
  checked: boolean;
  onPick: () => void;
  label: ReactNode;
  picture?: ReactNode;
  extra?: ReactNode;
  disabled?: boolean;
  data?: Record<string, string>;
  describedBy?: string;
}) {
  return (
    <label className={s.option} data-selected={checked} {...data}>
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onPick}
        aria-describedby={describedBy}
      />
      {picture}
      <span className={s.optionText}>
        {label}
        {extra}
      </span>
      {checked ? <Icon icon={Check} size={19} className={s.tick} /> : null}
    </label>
  );
}

/** Choices as one group of rows. */
export function Options({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.group} role="radiogroup" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * An editor on the page: Back to the page above its title (focused when it opens), the fields, and Cancel and Save at
 * its foot. Save is the form's submit, so Enter in a field saves.
 */
export function Editor({
  title,
  backLabel,
  onCancel,
  onSubmit,
  canSave,
  saving,
  savingLabel,
  cancelLabel,
  saveLabel,
  notice,
  children,
  data,
}: {
  title: string;
  backLabel: string;
  onCancel: () => void;
  onSubmit: () => void;
  canSave: boolean;
  saving: boolean;
  savingLabel: string;
  cancelLabel: string;
  saveLabel: string;
  notice?: string | null;
  children: ReactNode;
  data: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => heading.current?.focus({ preventScroll: false }), []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSave && !saving) onSubmit();
  };
  return (
    <form
      className={s.editor}
      onSubmit={submit}
      aria-labelledby={titleId}
      noValidate
      data-assist-editor={data}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !saving) {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <button type="button" className={s.back} onClick={onCancel}>
        <Icon icon={ChevronLeft} size={17} />
        {backLabel}
      </button>
      <h2 id={titleId} ref={heading} tabIndex={-1} className={s.editorTitle}>
        {title}
      </h2>
      {children}
      {notice ? (
        <p className={s.notice} aria-live="polite">
          {notice}
        </p>
      ) : null}
      <div className={s.actions}>
        <button type="button" className={s.btn} onClick={onCancel} disabled={saving}>
          {cancelLabel}
        </button>
        <button type="submit" className={cx(s.btn, s.primary)} disabled={!canSave || saving}>
          {saving ? savingLabel : saveLabel}
        </button>
      </div>
    </form>
  );
}

/**
 * Which editor is open on a page (none: the overview). Closing one puts focus back on the row or button that opened
 * it, found by its `data-assist-opens`.
 */
export function useEditorView<V extends string>(
  root: RefObject<HTMLElement | null>,
): [V | null, (view: V) => void, () => void] {
  const [view, setView] = useState<V | null>(null);
  const opener = useRef<string | null>(null);
  const restore = useRef(false);
  const open = useCallback((next: V) => {
    opener.current = next;
    setView(next);
  }, []);
  const close = useCallback(() => {
    restore.current = true;
    setView(null);
  }, []);
  useLayoutEffect(() => {
    if (view !== null || !restore.current) return;
    restore.current = false;
    const el = root.current?.querySelector<HTMLElement>(`[data-assist-opens="${opener.current}"]`);
    el?.focus();
  }, [view, root]);
  return [view, open, close];
}

export { s as assistStyles };
