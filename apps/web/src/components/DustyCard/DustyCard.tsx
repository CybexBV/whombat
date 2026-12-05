/**
 * The agent's card (docs/decisions/painted-dusty.md): a painted picture of the agent, as its Whombat's agent looks,
 * looking after that kind of thing, 360 × 170 or the column's width if that is narrower; `small` (240 wide) on a chat
 * card or an Inbox item about that thing. The `screen` card draws the service's own mark on its blank screen.
 * Decorative: the words beside it say what it is.
 */

import type { AvatarLook } from '@whombat/avatars';
import { CARD_HEIGHT, CARD_SCREEN, CARD_WIDTH, type DustyCardId } from '@whombat/avatars/cards';
import { cardFilesFor, cardSrcSetFor } from '@whombat/avatars/look-art';
import { useAgentLook } from '@whombat/avatars/look-context';
import { BrandMark } from '@whombat/brand/react';
import type { ThingCard } from '@whombat/client';
import { cx } from '../cx';
import styles from './DustyCard.module.css';

/** The client's choice is one of the avatars' cards (a compile-time check that the two lists agree). */
const asCard = (card: ThingCard['card']): DustyCardId => card;

/** Where the screen is, as percentages of the card. */
const SCREEN_STYLE = {
  left: `${CARD_SCREEN.left * 100}%`,
  top: `${CARD_SCREEN.top * 100}%`,
  width: `${CARD_SCREEN.width * 100}%`,
  height: `${CARD_SCREEN.height * 100}%`,
};

export function DustyCard({
  card,
  look,
  small = false,
  className,
}: {
  card: ThingCard | null;
  /** Which character looks after the thing. Default: the nearest look around it, else Dusty. */
  look?: AvatarLook | null;
  small?: boolean;
  className?: string;
}) {
  const around = useAgentLook();
  if (!card) return null;
  const id = asCard(card.card);
  const shown = look ?? around;
  return (
    <div
      className={cx(styles.card, small && styles.small, className)}
      data-dusty-card={id}
      data-look={shown}
      aria-hidden="true"
    >
      <img
        className={styles.picture}
        src={cardFilesFor(id, shown).x2}
        srcSet={cardSrcSetFor(id, shown)}
        width={CARD_WIDTH}
        height={CARD_HEIGHT}
        loading="lazy"
        decoding="async"
        alt=""
      />
      {card.card === 'screen' ? (
        <div className={styles.screen} style={SCREEN_STYLE}>
          <BrandMark mark={card.mark} size={48} className={styles.mark} />
        </div>
      ) : null}
    </div>
  );
}
