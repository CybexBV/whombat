/**
 * The room-first page's sheets (docs/design-handoff/home-room): a review before a light's choice is sent, Good night's
 * preview (it sends nothing) and its results for this visit's press. Each is a named dialog that keeps focus inside;
 * Escape and Cancel give focus back to the button that opened it, and a finished action hands it to the page's title.
 */
import * as Dialog from '@radix-ui/react-dialog';
import type {
  RoomGlyph,
  RoomNightPreview,
  RoomNightResults,
  RoomReportLine,
  RoomReviewView,
  RoomTone,
  RoomWords,
} from '@whombat/client/home-box-app';
import {
  ClockPlus,
  Lamp,
  LampCeiling,
  LampDesk,
  LampFloor,
  Lightbulb,
  type LucideIcon,
  MoonStar,
  Play,
  Power,
  RefreshCw,
  X,
} from 'lucide-react';
import { type ReactNode, type RefObject, useId, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import s from './HomeRoomPilot.module.css';

export const LIGHT_GLYPHS: Record<RoomGlyph, LucideIcon> = {
  floor: LampFloor,
  ceiling: LampCeiling,
  desk: LampDesk,
  bulb: Lightbulb,
};

/** A round mark with a glyph, coloured by its tone. */
export function Mark({ icon, tone, className }: { icon: LucideIcon; tone?: RoomTone; className?: string }) {
  return (
    <span
      className={cx(
        s.mark,
        tone === 'lit' && s.lit,
        tone === 'ok' && s.ok,
        tone === 'warn' && s.warn,
        className,
      )}
      aria-hidden="true"
    >
      <Icon icon={icon} size={21} />
    </span>
  );
}

export function Button({
  children,
  icon,
  primary,
  className,
  label,
  onClick,
  disabled,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  primary?: boolean;
  className?: string;
  label?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={cx(s.button, primary && s.primary, className)}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {icon ? <Icon icon={icon} size={18} className={s.icon} /> : null}
      {children}
    </button>
  );
}

/**
 * One sheet. `after` is where focus goes when it closes after an action (the page's title); without it, focus returns to
 * the button that opened it.
 */
export function RoomSheet({
  open,
  onClose,
  icon,
  title,
  sub,
  children,
  actions,
  after,
  words,
}: {
  open: boolean;
  onClose: () => void;
  icon: LucideIcon;
  title: string;
  sub: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  after: RefObject<HTMLElement | null>;
  words: RoomWords;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const subId = useId();
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay}>
          <Dialog.Content
            className={s.sheet}
            aria-describedby={subId}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              titleRef.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target = after.current?.isConnected ? after.current : opener.current;
              after.current = null;
              if (target?.isConnected) target.focus();
              opener.current = null;
            }}
          >
            <div className={s.sheetBody}>
              <div className={s.line}>
                <Mark icon={icon} className={s.sheetMark} />
                <Dialog.Close className={cx(s.bare, s.close)} aria-label={words.act.close}>
                  <Icon icon={X} size={22} />
                </Dialog.Close>
              </div>
              <Dialog.Title ref={titleRef} tabIndex={-1} className={s.sheetTitle}>
                {title}
              </Dialog.Title>
              <p id={subId} className={s.sheetSub}>
                {sub}
              </p>
              {children}
              <div className={s.actions} data-sheet-actions="">
                {actions}
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ReportLines({ lines }: { lines: readonly RoomReportLine[] }) {
  return (
    <div className={s.report}>
      {lines.map((l) => (
        <div key={l.target} className={s.device} data-target={l.target}>
          <Mark icon={LIGHT_GLYPHS[l.glyph] ?? Lamp} tone={l.tone} />
          <div className={s.name}>
            <b>{l.name}</b>
            <small className={s.small}>{l.detail}</small>
          </div>
          <strong className={cx(l.tone === 'ok' && s.ok, (l.tone === 'warn' || l.tone === 'lit') && s.warn)}>
            {l.value}
          </strong>
        </div>
      ))}
    </div>
  );
}

const REVIEW_ICONS = { set: Power, resume: Play, extend: ClockPlus } as const;

/** What a choice would change, in Home's own words and times; only Confirm sends it. */
export function ReviewSheet({
  open,
  kind,
  view,
  busy,
  words,
  after,
  onClose,
  onConfirm,
  icon,
  rows,
  confirmLabel,
}: {
  open: boolean;
  kind: keyof typeof REVIEW_ICONS;
  view: RoomReviewView;
  busy: boolean;
  words: RoomWords;
  after: RefObject<HTMLElement | null>;
  onClose: () => void;
  onConfirm: () => void;
  /** The mark in place of the kind's own: a held blind's, or its Stop's. */
  icon?: LucideIcon | undefined;
  /** What the review names in place of the ends: an Ask me connector setting and its exact choice. */
  rows?: readonly (readonly [string, string])[] | undefined;
  /** Confirm's name for a screen reader, when its own word isn't enough: it starts with that word. */
  confirmLabel?: string | undefined;
}) {
  return (
    <RoomSheet
      open={open}
      onClose={onClose}
      icon={icon ?? REVIEW_ICONS[kind]}
      title={view.title}
      sub={view.sub}
      words={words}
      after={after}
      actions={
        <>
          <Button onClick={onClose}>{words.act.cancel}</Button>
          <Button primary label={confirmLabel} onClick={onConfirm} disabled={busy}>
            {view.confirm}
          </Button>
        </>
      }
    >
      <dl className={s.dl}>
        {(
          rows ?? [
            [words.review.resumes, view.current],
            [words.review.after, view.proposed],
          ]
        ).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={s.dd}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className={s.hint}>{view.hint}</p>
    </RoomSheet>
  );
}

/** Good night's preview: what it would ask of each light. Only Turn off lights sends anything. */
export function NightPreviewSheet({
  open,
  preview,
  busy,
  words,
  after,
  onClose,
  onStart,
}: {
  open: boolean;
  preview: RoomNightPreview;
  busy: boolean;
  words: RoomWords;
  after: RefObject<HTMLElement | null>;
  onClose: () => void;
  onStart: () => void;
}) {
  return (
    <RoomSheet
      open={open}
      onClose={onClose}
      icon={MoonStar}
      title={words.night.title}
      sub={preview.message}
      words={words}
      after={after}
      actions={
        preview.canStart ? (
          <>
            <Button onClick={onClose}>{words.act.cancel}</Button>
            <Button primary icon={MoonStar} onClick={onStart} disabled={busy}>
              {words.night.start}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{words.act.done}</Button>
        )
      }
    >
      <ReportLines lines={preview.lines} />
      <p className={s.hint}>{preview.hint}</p>
    </RoomSheet>
  );
}

/** This visit's press: each light's own result, kept apart from what it reads now. Check again only reads. */
export function NightResultsSheet({
  open,
  results,
  status,
  busy,
  words,
  after,
  onClose,
  onCheck,
}: {
  open: boolean;
  results: RoomNightResults;
  /** What the last Check again found, announced in place. */
  status: string | null;
  busy: boolean;
  words: RoomWords;
  after: RefObject<HTMLElement | null>;
  onClose: () => void;
  onCheck: () => void;
}) {
  return (
    <RoomSheet
      open={open}
      onClose={onClose}
      icon={MoonStar}
      title={words.night.title}
      sub={results.summary}
      words={words}
      after={after}
      actions={
        <>
          <Button primary={results.complete} onClick={onClose}>
            {words.act.done}
          </Button>
          {results.complete ? null : (
            <Button primary icon={RefreshCw} onClick={onCheck} disabled={busy}>
              {words.act.check}
            </Button>
          )}
        </>
      }
    >
      <div className={s.eyebrow}>{results.when}</div>
      <ReportLines lines={results.lines} />
      {results.changed.map((line) => (
        <p key={line} className={s.hint}>
          {line}
        </p>
      ))}
      {results.complete ? null : (
        <p className={s.hint} role="status">
          {status ?? words.night.checkOnly}
        </p>
      )}
    </RoomSheet>
  );
}
