/**
 * Dusty's cards as the phone bundles them (painted-dusty.md). The 720 × 340 `@2x` file is already sharp across phone
 * screen densities without upscaling the 828 × 391 master. Metro needs each `require` literal.
 */
import type { DustyCardId } from '@whombat/avatars/cards';
import { type AvatarLook, friendOf } from '@whombat/avatars/looks';
import type { ImageSourcePropType } from 'react-native';
import { LOOK_CARD_FILES } from './lookFiles';

export const CARD_FILES: Record<DustyCardId, ImageSourcePropType> = {
  nas: require('@whombat/avatars/art/cards/nas@2x.webp') as ImageSourcePropType,
  rack: require('@whombat/avatars/art/cards/rack@2x.webp') as ImageSourcePropType,
  minipc: require('@whombat/avatars/art/cards/minipc@2x.webp') as ImageSourcePropType,
  tower: require('@whombat/avatars/art/cards/tower@2x.webp') as ImageSourcePropType,
  mac: require('@whombat/avatars/art/cards/mac@2x.webp') as ImageSourcePropType,
  screen: require('@whombat/avatars/art/cards/screen@2x.webp') as ImageSourcePropType,
  asking: require('@whombat/avatars/art/cards/asking@2x.webp') as ImageSourcePropType,
};

/** A card with the agent's `look` looking after the thing: the friend's own, or Dusty's where the friend has none yet. */
export function cardFileFor(card: DustyCardId, look?: AvatarLook | null): ImageSourcePropType {
  const friend = friendOf(look);
  return (friend ? LOOK_CARD_FILES[friend][card] : undefined) ?? CARD_FILES[card];
}
