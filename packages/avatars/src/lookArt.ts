/**
 * The friends' figures, daily paintings, cards and ways of talking for the web, each falling back to Dusty's where a
 * friend has none (the welcome and burrow figures, a picture not painted). Apart from `figureUrls.ts` and its
 * neighbours so the box's console, which vendors those, doesn't need the friends' files.
 */

import type { DustyCardId } from './cards';
import { CARD_URLS, type CardFiles } from './cardUrls';
import type { DailyFigure } from './daily';
import { DAILY_URLS } from './dailyUrls';
import type { AnyFigure } from './figures';
import { FIGURE_URLS, type FigureFiles } from './figureUrls';
import { LOOK_CARD_URLS, LOOK_DAILY_URLS, LOOK_FIGURE_URLS, LOOK_VOICE_URLS } from './lookArtUrls';
import { type AvatarLook, friendOf } from './looks';
import { VOICE_URLS, type VoiceFace } from './voiceUrls';

const srcSet = (f: FigureFiles | CardFiles) => `${f.x2} 2x, ${f.x3} 3x`;

/** A figure as `look` stands in it. */
export function figureFilesFor(figure: AnyFigure, look?: AvatarLook | null): FigureFiles {
  const friend = friendOf(look);
  const own =
    friend && figure in LOOK_FIGURE_URLS[friend] ? LOOK_FIGURE_URLS[friend][figure as never] : undefined;
  return own ?? FIGURE_URLS[figure];
}

/** A figure's `srcSet` for `look`: the 600 px tall file for 2× and the 900 px one for 3×. */
export function figureSrcSetFor(figure: AnyFigure, look?: AvatarLook | null): string {
  return srcSet(figureFilesFor(figure, look));
}

/** A daily painting as `look` does it. */
export function dailyFilesFor(name: DailyFigure, look?: AvatarLook | null): FigureFiles {
  const friend = friendOf(look);
  return (friend && LOOK_DAILY_URLS[friend][name]) || DAILY_URLS[name];
}

export function dailySrcSetFor(name: DailyFigure, look?: AvatarLook | null): string {
  return srcSet(dailyFilesFor(name, look));
}

/** A card with `look` looking after the thing (or asking). */
export function cardFilesFor(card: DustyCardId, look?: AvatarLook | null): CardFiles {
  const friend = friendOf(look);
  return (friend && LOOK_CARD_URLS[friend][card]) || CARD_URLS[card];
}

/** A card's `srcSet` for `look`: the 720 px file for 2× and the 1080 px one for 3×. */
export function cardSrcSetFor(card: DustyCardId, look?: AvatarLook | null): string {
  return srcSet(cardFilesFor(card, look));
}

/** `look` dressed for a way of talking (Settings → Agent): a 240 px bust. */
export function voiceUrlFor(face: VoiceFace, look?: AvatarLook | null): string {
  const friend = friendOf(look);
  return (friend && LOOK_VOICE_URLS[friend][face]) || VOICE_URLS[face];
}
