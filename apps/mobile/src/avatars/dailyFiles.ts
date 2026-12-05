/**
 * Dusty's daily paintings (the empty Inbox's), as the phone bundles them: like `FIGURE_FILES`, Metro bundles each
 * painting's 2× and 3× files together and the phone shows the one for its screen. Metro needs each `require` literal.
 */
import type { DailyFigure } from '@whombat/avatars/daily';
import { type AvatarLook, friendOf } from '@whombat/avatars/looks';
import type { ImageSourcePropType } from 'react-native';
import { LOOK_DAILY_FILES } from './lookFiles';

export const DAILY_FILES: Record<DailyFigure, ImageSourcePropType> = {
  fishing: require('@whombat/avatars/art/daily/fishing@3x.webp') as ImageSourcePropType,
  juggling: require('@whombat/avatars/art/daily/juggling@3x.webp') as ImageSourcePropType,
  banjo: require('@whombat/avatars/art/daily/banjo@3x.webp') as ImageSourcePropType,
  kite: require('@whombat/avatars/art/daily/kite@3x.webp') as ImageSourcePropType,
  campfire: require('@whombat/avatars/art/daily/campfire@3x.webp') as ImageSourcePropType,
  telescope: require('@whombat/avatars/art/daily/telescope@3x.webp') as ImageSourcePropType,
  easel: require('@whombat/avatars/art/daily/easel@3x.webp') as ImageSourcePropType,
  knitting: require('@whombat/avatars/art/daily/knitting@3x.webp') as ImageSourcePropType,
  skateboard: require('@whombat/avatars/art/daily/skateboard@3x.webp') as ImageSourcePropType,
  carrot: require('@whombat/avatars/art/daily/carrot@3x.webp') as ImageSourcePropType,
  baking: require('@whombat/avatars/art/daily/baking@3x.webp') as ImageSourcePropType,
  yoga: require('@whombat/avatars/art/daily/yoga@3x.webp') as ImageSourcePropType,
  dancing: require('@whombat/avatars/art/daily/dancing@3x.webp') as ImageSourcePropType,
  deckchair: require('@whombat/avatars/art/daily/deckchair@3x.webp') as ImageSourcePropType,
  bubbles: require('@whombat/avatars/art/daily/bubbles@3x.webp') as ImageSourcePropType,
  plane: require('@whombat/avatars/art/daily/plane@3x.webp') as ImageSourcePropType,
  unicycle: require('@whombat/avatars/art/daily/unicycle@3x.webp') as ImageSourcePropType,
  birdhouse: require('@whombat/avatars/art/daily/birdhouse@3x.webp') as ImageSourcePropType,
  birdie: require('@whombat/avatars/art/daily/birdie@3x.webp') as ImageSourcePropType,
  hoop: require('@whombat/avatars/art/daily/hoop@3x.webp') as ImageSourcePropType,
  snowman: require('@whombat/avatars/art/daily/snowman@3x.webp') as ImageSourcePropType,
  sandcastle: require('@whombat/avatars/art/daily/sandcastle@3x.webp') as ImageSourcePropType,
  leaves: require('@whombat/avatars/art/daily/leaves@3x.webp') as ImageSourcePropType,
  pumpkin: require('@whombat/avatars/art/daily/pumpkin@3x.webp') as ImageSourcePropType,
};

/** A daily painting as the agent's `look` does it: the friend's own, or Dusty's where the friend has none yet. */
export function dailyFileFor(name: DailyFigure, look?: AvatarLook | null): ImageSourcePropType {
  const friend = friendOf(look);
  return (friend ? LOOK_DAILY_FILES[friend][name] : undefined) ?? DAILY_FILES[name];
}
