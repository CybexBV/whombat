/** A standing figure in the agent's `look` (Whombat only): the friend's own, or Dusty's where the friend has none. */
import type { FigureName } from '@whombat/avatars/figures';
import { type AvatarLook, friendOf } from '@whombat/avatars/looks';
import type { ImageSourcePropType } from 'react-native';
import { FIGURE_FILES } from './figureFiles';
import { LOOK_FIGURE_FILES } from './lookFiles';

/** A figure as the agent's `look` stands in it: the friend's own, or Dusty's where the friend has none (the welcome). */
export function figureFileFor(figure: FigureName, look?: AvatarLook | null): ImageSourcePropType {
  const friend = friendOf(look);
  return (friend ? LOOK_FIGURE_FILES[friend][figure] : undefined) ?? FIGURE_FILES[figure];
}
