/**
 * Dusty's cards (docs/decisions/painted-dusty.md): a painted picture of Dusty looking after one kind of thing, shown on
 * that thing's page. Pure and self-contained, so the web, the phones and the client's choice of card all read it.
 */

/**
 * The cards: one per kind of thing (`screen` is the tablet whose blank screen shows a service's mark), and `asking`, Dusty
 * showing his notebook above a request for the person's OK.
 */
export const DUSTY_CARDS = ['nas', 'rack', 'minipc', 'tower', 'mac', 'screen', 'asking'] as const;
export type DustyCardId = (typeof DUSTY_CARDS)[number];

export function isDustyCard(value: string): value is DustyCardId {
  return (DUSTY_CARDS as readonly string[]).includes(value);
}

/** Every card is 36:17 (its master is 828 × 391; the apps' files 720 × 340 and 1080 × 510). */
export const CARD_RATIO = 36 / 17;

/** The card's size on the web, in px; a narrower column shrinks it at the same ratio. */
export const CARD_WIDTH = 360;
export const CARD_HEIGHT = 170;

/** A rectangle as fractions of the card's width (`left`, `width`) and height (`top`, `height`). */
export interface CardRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The blank screen of the `screen` card, where a service's mark is drawn: in the 828 × 391 master the pixels from
 * x 593 to 778 and y 184 to 302 (docs/design-handoff/dusty/manifest.json).
 */
export const CARD_SCREEN: CardRect = {
  left: 593 / 828,
  top: 184 / 391,
  width: (779 - 593) / 828,
  height: (303 - 184) / 391,
};

/** How tall a mark is drawn, as a part of the screen's height: big enough to read, with room around it. */
export const CARD_MARK_SCALE = 0.52;

/** Where the mark goes on a card `width` px wide: the screen in px and the mark's square size, rounded to whole px. */
export function cardScreenBox(width: number): CardRect & { mark: number } {
  const height = width / CARD_RATIO;
  const box = {
    left: CARD_SCREEN.left * width,
    top: CARD_SCREEN.top * height,
    width: CARD_SCREEN.width * width,
    height: CARD_SCREEN.height * height,
  };
  return { ...box, mark: Math.max(1, Math.round(box.height * CARD_MARK_SCALE)) };
}
