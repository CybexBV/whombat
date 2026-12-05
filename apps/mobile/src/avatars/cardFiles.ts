/**
 * Dusty's cards as the phone bundles them (painted-dusty.md). Metro reads `@3x` as a scale and bundles each card's 2×
 * and 3× files together, so a phone shows the one for its screen: sharp at the page's full width. Metro needs each
 * `require` literal.
 */
import type { DustyCardId } from '@whombat/avatars/cards';
import { type AvatarLook, friendOf } from '@whombat/avatars/looks';
import type { ImageSourcePropType } from 'react-native';
import { LOOK_CARD_FILES } from './lookFiles';

export const CARD_FILES: Record<DustyCardId, ImageSourcePropType> = {
  nas: require('@whombat/avatars/art/cards/nas@3x.webp') as ImageSourcePropType,
  rack: require('@whombat/avatars/art/cards/rack@3x.webp') as ImageSourcePropType,
  minipc: require('@whombat/avatars/art/cards/minipc@3x.webp') as ImageSourcePropType,
  tower: require('@whombat/avatars/art/cards/tower@3x.webp') as ImageSourcePropType,
  mac: require('@whombat/avatars/art/cards/mac@3x.webp') as ImageSourcePropType,
  screen: require('@whombat/avatars/art/cards/screen@3x.webp') as ImageSourcePropType,
  asking: require('@whombat/avatars/art/cards/asking@3x.webp') as ImageSourcePropType,
};

/** A card with the agent's `look` looking after the thing: the friend's own, or Dusty's where the friend has none yet. */
export function cardFileFor(card: DustyCardId, look?: AvatarLook | null): ImageSourcePropType {
  const friend = friendOf(look);
  return (friend ? LOOK_CARD_FILES[friend][card] : undefined) ?? CARD_FILES[card];
}
