import type { CardFrame as CardFrameData, CardMark } from '@whombat/client';
import { formatClock } from '@whombat/core';
import { ArrowUpRight, Check, ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { CARD_FRAME_WORDS } from '../../i18n/clientWords';
import { RichText } from '../messaging/RichText';
import styles from './Card.module.css';
import f from './CardFrame.module.css';
import { useCardTimeZone } from './cardLook';

/** Where cards start folded: a phone's width (the body opens in place with Show more). */
const FOLDS_AT = '(max-width: 640px)';

function startsFolded(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.(FOLDS_AT).matches;
  } catch {
    return false;
  }
}

/**
 * The status line's mark, by shape (colour never says it alone): a filled dot waiting for the person, an open ring at
 * work, the branch arrow handed over, a tick done, a square stopped, a ring with a bar where it didn't finish, a hollow
 * circle not started.
 */
export function CardStatusMark({ mark }: { mark: CardMark }) {
  if (mark === 'handedOver') return <Icon icon={ArrowUpRight} size={13} className={f.markIcon} />;
  if (mark === 'done') return <Icon icon={Check} size={13} className={f.markIcon} />;
  return <span className={f.mark} data-mark={mark} aria-hidden="true" />;
}

export interface CardFrameProps {
  /** `data-card` of the section (“plan”, “run”). */
  card: string;
  frame: CardFrameData;
  /** Show “ · Run” after the status word; a plan's title says what it is. */
  showKind?: boolean;
  /** What always shows between the sentence and the buttons (a run's bar). */
  content?: ReactNode;
  /** The main button first, then at most two others, always in this place under the sentence. */
  actions?: ReactNode;
  /** What opens in place under the actions (a plan's steps); folded at a phone's width at first. */
  body?: ReactNode;
  /** Every technical word, under one Details at the card's end. */
  details?: ReactNode;
  className?: string;
  /** Extra attributes of the section (`data-stage`, `data-status`). */
  data?: Record<`data-${string}`, string | undefined>;
}

/**
 * One layout for the cards in a thread (docs/decisions/chat-threads-cards.md): a status line (mark, word, time), a plain
 * title, a headline and one sentence, the main button with at most two others in a fixed place, what opens in place
 * (folded on a phone, with Show more / Show less), and the technical words under one Details.
 */
export function CardFrame({
  card,
  frame,
  showKind = true,
  content,
  actions,
  body,
  details,
  className,
  data,
}: CardFrameProps) {
  const timeZone = useCardTimeZone();
  const bodyId = useId();
  const detailsId = useId();
  const [folded, setFolded] = useState(startsFolded);
  const [open, setOpen] = useState(false);
  return (
    <section
      className={cx(styles.card, f.card, className)}
      aria-label={frame.label}
      data-card={card}
      data-mark={frame.mark}
      data-folded={(!!body && folded) || undefined}
      {...data}
    >
      <div className={f.status}>
        <CardStatusMark mark={frame.mark} />
        <span className={f.word} data-mark={frame.mark}>
          {frame.word}
          {showKind && <span className={f.kind}> · {frame.kind}</span>}
        </span>
        {frame.at && (
          <time className={f.time} dateTime={frame.at}>
            {formatClock(frame.at, timeZone)}
          </time>
        )}
      </div>
      <h3 className={f.title}>{frame.title}</h3>
      {frame.headline && <p className={f.headline}>{frame.headline}</p>}
      {frame.sentence && (
        <RichText text={frame.sentence} className={cx(f.sentence, !!body && folded && f.clamp)} />
      )}
      {content}
      {actions && <div className={f.actions}>{actions}</div>}
      {body && (
        <>
          <button
            type="button"
            className={f.fold}
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => setFolded((v) => !v)}
            data-card-fold=""
          >
            <Icon icon={ChevronDown} size={14} className={cx(f.chevron, !folded && f.chevronOpen)} />
            {folded ? CARD_FRAME_WORDS.showMore : CARD_FRAME_WORDS.showLess}
          </button>
          <div id={bodyId} className={f.body} hidden={folded}>
            {!folded && body}
          </div>
        </>
      )}
      {details && (!body || !folded) && (
        <div className={f.details} data-card-details="" data-open={open || undefined}>
          <div className={f.footRow}>
            <button
              type="button"
              className={f.summary}
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen(!open)}
            >
              <Icon icon={ChevronDown} size={14} className={cx(f.chevron, open && f.chevronOpen)} />
              {CARD_FRAME_WORDS.details}
            </button>
          </div>
          <div id={detailsId} className={f.detailsBody} hidden={!open}>
            {open && details}
          </div>
        </div>
      )}
    </section>
  );
}

/** A card's button: the main one filled, the others outlined; 44px tall at a phone's width. */
export function FrameButton({
  main = false,
  className,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { main?: boolean }) {
  return <button type="button" className={cx(f.button, main ? f.main : f.other, className)} {...rest} />;
}

export { f as frameStyles };
